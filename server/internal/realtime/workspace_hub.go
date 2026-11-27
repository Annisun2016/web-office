package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/vfs"
)

const (
	WORKSPACE_NUDGE_QUEUE_SIZE = 256
	WORKSPACE_NUDGE_WORKERS    = 4
	WORKSPACE_NUDGE_TIMEOUT    = 5 * time.Second
	WORKSPACE_CLIENT_SEND_BUF  = 64
	WORKSPACE_MAX_READ_BYTES   = 4096
)

// WorkspaceEvent 表示通过 /ws/workspace 推送给可见客户端的工作台实时 Nudge 事件。
type WorkspaceEvent struct {
	Event     string         `json:"event"`
	EntryType string         `json:"entryType,omitempty"`
	EntryID   string         `json:"entryId,omitempty"`
	RoomID    string         `json:"roomId,omitempty"`
	Reason    string         `json:"reason,omitempty"`
	Data      map[string]any `json:"data,omitempty"`
	Timestamp time.Time      `json:"timestamp"`
}

type workspaceOutboundMsg struct {
	payload    []byte
	closeAfter bool
}

type workspaceClient struct {
	conn      *WSConn
	actor     vfs.AccessContext
	sessionID string
	sendCh    chan workspaceOutboundMsg
	stopCh    chan struct{}
	stopOnce  sync.Once
}

type workspacePermCacheKey struct {
	userID            string
	portalType        access.PortalUserType
	sessionID         string
	apiKeyID          string
	linkToken         string
	linkPasswordToken string
	isAuthenticated   bool
	isAPIKeyReadOnly  bool
}

type workspaceAuthCheckKey struct {
	userID    string
	sessionID string
	apiKeyID  string
}

type verifiedSubscriberState struct {
	isValid   bool
	actor     vfs.AccessContext
	sessionID string
}

type workspaceNudgeJob struct {
	event WorkspaceEvent
}

// WorkspaceHub 管理工作台实时通知订阅池，按轻量 CanReadEntry 有界异步过滤投递并支持强制下线与恢复断连。
type WorkspaceHub struct {
	pool        *pgxpool.Pool
	vfsSvc      *vfs.Service
	quota       *ConnQuotaTracker
	clientsMu   sync.RWMutex
	clients     map[*workspaceClient]struct{}
	nudgeQueue  chan workspaceNudgeJob
	workerSem   chan struct{}
	lifecycleMu sync.RWMutex
	epochCtx    context.Context
	epochCancel context.CancelFunc
	workerWG    sync.WaitGroup
}

// NewWorkspaceHub 创建带受控异步广播队列、单客户端异步写泵与并发配额的工作台实时通知总线。
func NewWorkspaceHub(pool *pgxpool.Pool, vfsSvc *vfs.Service) *WorkspaceHub {
	epochCtx, epochCancel := context.WithCancel(context.Background())
	return &WorkspaceHub{
		pool:        pool,
		vfsSvc:      vfsSvc,
		quota:       NewConnQuotaTracker(MAX_WS_CONNS_PER_USER, MAX_WS_CONNS_PER_ANON_IP, MAX_WS_CONNS_GLOBAL),
		clients:     make(map[*workspaceClient]struct{}),
		nudgeQueue:  make(chan workspaceNudgeJob, WORKSPACE_NUDGE_QUEUE_SIZE),
		workerSem:   make(chan struct{}, WORKSPACE_NUDGE_WORKERS),
		epochCtx:    epochCtx,
		epochCancel: epochCancel,
	}
}

// AcquireConnSlot 在 HTTP 升级为 WebSocket 前校验并扣减单用户、单匿名 IP 与全局连接配额。
func (hub *WorkspaceHub) AcquireConnSlot(actor vfs.AccessContext, clientIP string) (func(), error) {
	return hub.quota.Acquire(actor.UserID, actor.IsAuthenticated, clientIP)
}

// ServeSubscriber 注册工作台连接（4KB 上行限流 + 独立异步写泵）并阻塞监听直至客户端断开或收到上下文退出信号。
func (hub *WorkspaceHub) ServeSubscriber(ctx context.Context, conn *WSConn, actor vfs.AccessContext, sessionID string) {
	conn.SetMaxReadBytes(WORKSPACE_MAX_READ_BYTES)
	helloBytes, err := json.Marshal(WorkspaceEvent{
		Event:     "s:connected",
		Timestamp: time.Now().UTC(),
		Data:      map[string]any{"authenticated": actor.IsAuthenticated, "userId": actor.UserID},
	})
	if err != nil {
		conn.Close()
		return
	}
	effSessionID := strings.TrimSpace(sessionID)
	if effSessionID == "" {
		effSessionID = strings.TrimSpace(actor.SessionID)
	}
	client := &workspaceClient{
		conn:      conn,
		actor:     actor,
		sessionID: effSessionID,
		sendCh:    make(chan workspaceOutboundMsg, WORKSPACE_CLIENT_SEND_BUF),
		stopCh:    make(chan struct{}),
	}
	client.sendCh <- workspaceOutboundMsg{payload: helloBytes}
	hub.addClient(client)
	defer hub.removeAndCloseClient(client)
	go hub.runClientWritePump(client)

	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		for {
			if readErr := conn.DiscardNextTextMessage(); readErr != nil {
				return
			}
		}
	}()
	select {
	case <-ctx.Done():
	case <-doneCh:
	case <-client.stopCh:
	}
}

func (hub *WorkspaceHub) runClientWritePump(client *workspaceClient) {
	for {
		select {
		case <-client.stopCh:
			return
		case item := <-client.sendCh:
			if err := client.conn.WriteTextBytes(item.payload); err != nil {
				slog.Debug("workspace write pump failed, evicting client", "err", err)
				hub.removeAndCloseClient(client)
				return
			}
			if item.closeAfter {
				hub.removeAndCloseClient(client)
				return
			}
		}
	}
}

func (hub *WorkspaceHub) enqueueClientFrame(client *workspaceClient, encoded []byte, closeAfter bool) bool {
	if closeAfter {
		hub.detachClientOnly(client)
	}
	select {
	case <-client.stopCh:
		return false
	default:
	}
	select {
	case <-client.stopCh:
		return false
	case client.sendCh <- workspaceOutboundMsg{payload: encoded, closeAfter: closeAfter}:
		return true
	default:
		slog.Debug("workspace subscriber send queue full, evicting slow client", "userId", client.actor.UserID)
		hub.removeAndCloseClient(client)
		return false
	}
}

// PublishEntryNudge 将更新通知非阻塞放入有界队列，由受控异步工作池按轻量 CanReadEntry 过滤推送且不阻塞 HTTP Handler。
func (hub *WorkspaceHub) PublishEntryNudge(
	ctx context.Context,
	eventName string,
	entryType string,
	entryID string,
	extraData map[string]any,
) {
	if ctx != nil && ctx.Err() != nil {
		slog.Debug("publish workspace nudge after request context done", "event", eventName)
	}
	if hub.activeClientCount() == 0 {
		return
	}
	evt := WorkspaceEvent{
		Event:     eventName,
		EntryType: entryType,
		EntryID:   entryID,
		Data:      cloneNudgeExtraData(extraData),
		Timestamp: time.Now().UTC(),
	}
	select {
	case hub.nudgeQueue <- workspaceNudgeJob{event: evt}:
		hub.trySpawnNudgeWorker()
	default:
		slog.Warn("workspace nudge queue saturated, dropping event", "event", eventName, "entryId", entryID)
	}
}

func cloneNudgeExtraData(src map[string]any) map[string]any {
	if len(src) == 0 {
		return nil
	}
	copied := make(map[string]any, len(src))
	for key, val := range src {
		copied[key] = val
	}
	return copied
}

func (hub *WorkspaceHub) trySpawnNudgeWorker() {
	hub.lifecycleMu.RLock()
	defer hub.lifecycleMu.RUnlock()
	runCtx := hub.epochCtx
	select {
	case hub.workerSem <- struct{}{}:
		hub.workerWG.Add(1)
		go hub.runNudgeWorker(runCtx)
	default:
		return
	}
}

func (hub *WorkspaceHub) runNudgeWorker(runCtx context.Context) {
	defer hub.workerWG.Done()
	for {
		hub.drainNudgeJobsUntilEmpty(runCtx)
		<-hub.workerSem
		if runCtx.Err() != nil || len(hub.nudgeQueue) == 0 {
			return
		}
		select {
		case hub.workerSem <- struct{}{}:
			continue
		default:
			return
		}
	}
}

func (hub *WorkspaceHub) drainNudgeJobsUntilEmpty(runCtx context.Context) {
	for {
		select {
		case <-runCtx.Done():
			return
		case job := <-hub.nudgeQueue:
			hub.processSingleNudgeJob(runCtx, job)
		default:
			return
		}
	}
}

func (hub *WorkspaceHub) processSingleNudgeJob(runCtx context.Context, job workspaceNudgeJob) {
	if runCtx.Err() != nil {
		return
	}
	snapshot := hub.snapshotClients()
	if len(snapshot) == 0 {
		return
	}
	encodedEvt, err := json.Marshal(job.event)
	if err != nil {
		return
	}
	evalCtx, cancelEval := context.WithTimeout(runCtx, WORKSPACE_NUDGE_TIMEOUT)
	defer cancelEval()
	permCache := make(map[workspacePermCacheKey]bool, len(snapshot))
	authCache := make(map[workspaceAuthCheckKey]verifiedSubscriberState, len(snapshot))
	for _, sub := range snapshot {
		if evalCtx.Err() != nil {
			return
		}
		state := hub.revalidateSubscriberBeforeBroadcast(evalCtx, sub, authCache)
		if !state.isValid {
			hub.evictInvalidatedSubscriber(sub, "credentials_revoked")
			continue
		}
		cacheKey := buildWorkspacePermCacheKey(state.actor, state.sessionID)
		canRead, cached := permCache[cacheKey]
		if !cached {
			canRead = hub.canSubscriberReadEntry(evalCtx, state.actor, job.event.EntryType, job.event.EntryID)
			permCache[cacheKey] = canRead
		}
		if canRead {
			hub.enqueueClientFrame(sub, encodedEvt, false)
		}
	}
}

func buildWorkspacePermCacheKey(actor vfs.AccessContext, sessionID string) workspacePermCacheKey {
	return workspacePermCacheKey{
		userID:            actor.UserID,
		portalType:        actor.PortalType,
		sessionID:         sessionID,
		apiKeyID:          actor.APIKeyID,
		linkToken:         actor.LinkToken,
		linkPasswordToken: actor.LinkPasswordToken,
		isAuthenticated:   actor.IsAuthenticated,
		isAPIKeyReadOnly:  actor.IsAPIKeyReadOnly,
	}
}

func (hub *WorkspaceHub) revalidateSubscriberBeforeBroadcast(
	ctx context.Context,
	sub *workspaceClient,
	authCache map[workspaceAuthCheckKey]verifiedSubscriberState,
) verifiedSubscriberState {
	effSessionID := strings.TrimSpace(sub.sessionID)
	if effSessionID == "" {
		effSessionID = strings.TrimSpace(sub.actor.SessionID)
	}
	if !sub.actor.IsAuthenticated || strings.TrimSpace(sub.actor.UserID) == "" || hub.pool == nil {
		return verifiedSubscriberState{isValid: true, actor: sub.actor, sessionID: effSessionID}
	}
	checkKey := workspaceAuthCheckKey{
		userID:    sub.actor.UserID,
		sessionID: effSessionID,
		apiKeyID:  strings.TrimSpace(sub.actor.APIKeyID),
	}
	if cached, exists := authCache[checkKey]; exists {
		return cached
	}
	computed := hub.verifySubscriberLiveDBState(ctx, sub.actor, effSessionID)
	authCache[checkKey] = computed
	return computed
}

func (hub *WorkspaceHub) verifySubscriberLiveDBState(
	ctx context.Context,
	baseActor vfs.AccessContext,
	sessionID string,
) verifiedSubscriberState {
	var portalTypeStr, userStatus string
	var currentUserGen, currentTenantGen int64
	var isDevToolsLimited bool
	const userSQL = `
SELECT u.portal_type, u.status, u.user_cookie_gen, ps.tenant_cookie_gen, ps.limit_devtools_to_admins
FROM users u
JOIN portal_settings ps ON ps.singleton_id = 1
WHERE u.id = $1::uuid`
	if err := hub.pool.QueryRow(ctx, userSQL, baseActor.UserID).Scan(
		&portalTypeStr, &userStatus, &currentUserGen, &currentTenantGen, &isDevToolsLimited,
	); err != nil || userStatus != "active" {
		return verifiedSubscriberState{isValid: false}
	}
	liveActor := baseActor
	liveActor.PortalType = access.PortalUserType(strings.TrimSpace(portalTypeStr))
	if sessionID != "" && !hub.isSubscriberSessionActive(ctx, baseActor.UserID, sessionID, currentTenantGen, currentUserGen) {
		return verifiedSubscriberState{isValid: false}
	}
	if strings.TrimSpace(baseActor.APIKeyID) != "" && !hub.isSubscriberAPIKeyActive(ctx, &liveActor, isDevToolsLimited) {
		return verifiedSubscriberState{isValid: false}
	}
	return verifiedSubscriberState{isValid: true, actor: liveActor, sessionID: sessionID}
}

func (hub *WorkspaceHub) isSubscriberSessionActive(
	ctx context.Context,
	userID string,
	sessionID string,
	currentTenantGen int64,
	currentUserGen int64,
) bool {
	var isValid bool
	const sessSQL = `
SELECT EXISTS (
    SELECT 1 FROM auth_sessions
    WHERE id = $1::uuid AND user_id = $2::uuid
      AND revoked_at IS NULL AND expires_at > NOW()
      AND tenant_gen_snapshot = $3 AND user_gen_snapshot = $4
)`
	if err := hub.pool.QueryRow(ctx, sessSQL, sessionID, userID, currentTenantGen, currentUserGen).Scan(&isValid); err != nil {
		return false
	}
	return isValid
}

func (hub *WorkspaceHub) isSubscriberAPIKeyActive(
	ctx context.Context,
	liveActor *vfs.AccessContext,
	isDevToolsLimited bool,
) bool {
	if !access.CanUserCreateAPIKey(liveActor.PortalType, isDevToolsLimited) {
		return false
	}
	var scopes []string
	var isActive bool
	const keySQL = `
SELECT scopes, (is_active AND (expires_at IS NULL OR expires_at > NOW()))
FROM api_keys WHERE id = $1::uuid AND user_id = $2::uuid`
	if err := hub.pool.QueryRow(ctx, keySQL, liveActor.APIKeyID, liveActor.UserID).Scan(&scopes, &isActive); err != nil || !isActive {
		return false
	}
	hasFilesRead := access.HasMatchingScope(scopes, access.SCOPE_FILES_READ)
	hasRoomsRead := access.HasMatchingScope(scopes, access.SCOPE_ROOMS_READ)
	if !hasFilesRead && !hasRoomsRead {
		return false
	}
	liveActor.IsAPIKeyReadOnly = !access.HasMatchingScope(scopes, access.SCOPE_FILES_WRITE)
	return true
}

func (hub *WorkspaceHub) evictInvalidatedSubscriber(sub *workspaceClient, reason string) {
	encoded, err := json.Marshal(WorkspaceEvent{
		Event:     "s:logout-session",
		Reason:    reason,
		Timestamp: time.Now().UTC(),
	})
	if err != nil {
		hub.removeAndCloseClient(sub)
		return
	}
	hub.enqueueClientFrame(sub, encoded, true)
}

func (hub *WorkspaceHub) canSubscriberReadEntry(ctx context.Context, actor vfs.AccessContext, entryType string, entryID string) bool {
	if hub.vfsSvc == nil {
		return false
	}
	return hub.vfsSvc.CanReadEntry(ctx, actor, entryType, entryID)
}

// BroadcastLogoutForUser 向被禁用或全踢的用户下发 s:logout-session 实时指令并断开其工作台连接。
func (hub *WorkspaceHub) BroadcastLogoutForUser(targetUserID string, excludeSessionID string, reason string) {
	hub.dispatchLogoutWhere(reason, func(sub *workspaceClient) bool {
		return sub.actor.UserID == targetUserID && (excludeSessionID == "" || sub.sessionID != excludeSessionID)
	})
}

// BroadcastLogoutBySessionID 精准向被单踢的单个 sessionId 推送 s:logout-session 并关闭连接。
func (hub *WorkspaceHub) BroadcastLogoutBySessionID(targetSessionID string, reason string) {
	hub.dispatchLogoutWhere(reason, func(sub *workspaceClient) bool {
		return sub.sessionID != "" && sub.sessionID == targetSessionID
	})
}

// DisconnectByAPIKeyID 立即踢断使用指定被吊销/停用 API Key 接入的工作台 WebSocket 连接。
func (hub *WorkspaceHub) DisconnectByAPIKeyID(targetAPIKeyID string, reason string) {
	cleanKeyID := strings.TrimSpace(targetAPIKeyID)
	if cleanKeyID == "" {
		return
	}
	hub.dispatchLogoutWhere(reason, func(sub *workspaceClient) bool {
		return sub.actor.APIKeyID == cleanKeyID
	})
}

func (hub *WorkspaceHub) dispatchLogoutWhere(reason string, matchFn func(sub *workspaceClient) bool) {
	encoded, err := json.Marshal(WorkspaceEvent{
		Event:     "s:logout-session",
		Reason:    reason,
		Timestamp: time.Now().UTC(),
	})
	if err != nil {
		return
	}
	for _, sub := range hub.snapshotClients() {
		if matchFn(sub) {
			hub.enqueueClientFrame(sub, encoded, true)
		}
	}
}

// Shutdown 取消并清空积压广播任务、关闭并移除全部活跃工作台 WebSocket 连接，随后重置状态供整库恢复后复用。
func (hub *WorkspaceHub) Shutdown() {
	hub.lifecycleMu.Lock()
	if hub.epochCancel != nil {
		hub.epochCancel()
	}
	if dropped := drainWorkspaceNudgeChannel(hub.nudgeQueue); dropped > 0 {
		slog.Debug("drained pending workspace nudges during shutdown", "dropped", dropped)
	}
	snapshot := hub.snapshotClients()
	for _, sub := range snapshot {
		hub.removeAndCloseClient(sub)
	}
	hub.workerWG.Wait()
	hub.epochCtx, hub.epochCancel = context.WithCancel(context.Background())
	hub.lifecycleMu.Unlock()
}

func drainWorkspaceNudgeChannel(queue chan workspaceNudgeJob) int {
	drained := 0
	for {
		select {
		case <-queue:
			drained++
		default:
			return drained
		}
	}
}

func (hub *WorkspaceHub) activeClientCount() int {
	hub.clientsMu.RLock()
	count := len(hub.clients)
	hub.clientsMu.RUnlock()
	return count
}

func (hub *WorkspaceHub) addClient(client *workspaceClient) {
	hub.clientsMu.Lock()
	defer hub.clientsMu.Unlock()
	hub.clients[client] = struct{}{}
}

func (hub *WorkspaceHub) detachClientOnly(client *workspaceClient) {
	hub.clientsMu.Lock()
	delete(hub.clients, client)
	hub.clientsMu.Unlock()
}

func (hub *WorkspaceHub) removeAndCloseClient(client *workspaceClient) {
	hub.detachClientOnly(client)
	client.stopOnce.Do(func() {
		close(client.stopCh)
	})
	client.conn.Close()
}

func (hub *WorkspaceHub) snapshotClients() []*workspaceClient {
	hub.clientsMu.RLock()
	defer hub.clientsMu.RUnlock()
	out := make([]*workspaceClient, 0, len(hub.clients))
	for client := range hub.clients {
		out = append(out, client)
	}
	return out
}
