package realtime

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/vfs"
)

// EditorPermissions 定义在线协作文档编辑器 10 项核心权限布尔位。
type EditorPermissions struct {
	CanEdit                 bool `json:"edit"`
	CanDownload             bool `json:"download"`
	CanPrint                bool `json:"print"`
	CanCopy                 bool `json:"copy"`
	CanReview               bool `json:"review"`
	CanComment              bool `json:"comment"`
	CanFillForms            bool `json:"fillForms"`
	CanModifyFilter         bool `json:"modifyFilter"`
	CanModifyContentControl bool `json:"modifyContentControl"`
	CanProtect              bool `json:"protect"`
}

// EditorOpenConfig 返回前端四大组件宿主启动在线编辑器所需的完整会话契约。
type EditorOpenConfig struct {
	FileID             string            `json:"fileId"`
	FolderID           string            `json:"folderId"`
	CanCreateInFolder  bool              `json:"canCreateInFolder"`
	Title              string            `json:"title"`
	Ext                string            `json:"ext"`
	MimeType           string            `json:"mimeType"`
	SizeBytes          int64             `json:"sizeBytes"`
	UpdatedAt          time.Time         `json:"updatedAt"`
	ComponentKind      string            `json:"componentKind"`
	CurrentVersion     int               `json:"currentVersion"`
	VersionGroup       int               `json:"versionGroup"`
	DocKey             string            `json:"docKey"`
	DocSubmitKey       string            `json:"docSubmitKey,omitempty"`
	Mode               string            `json:"mode"`
	IsQuotaDegradedRO  bool              `json:"isQuotaDegradedReadOnly"`
	IsLocked           bool              `json:"isLocked"`
	LockedBy           string            `json:"lockedBy,omitempty"`
	IsLockedByOther    bool              `json:"isLockedByOther"`
	IsCustomFilterMode bool              `json:"isCustomFilterMode"`
	WatermarkText      string            `json:"watermarkText,omitempty"`
	Permissions        EditorPermissions `json:"permissions"`
}

// CollabWireMessage 定义 /ws/collab/{fileId} 客户端与服务端双向协同消息协议。
type CollabWireMessage struct {
	Type                string          `json:"type"`
	Event               string          `json:"event,omitempty"`
	FileID              string          `json:"fileId,omitempty"`
	Title               string          `json:"title,omitempty"`
	Ext                 string          `json:"ext,omitempty"`
	Version             int             `json:"version,omitempty"`
	VersionGroup        int             `json:"versionGroup,omitempty"`
	ClientBaseVersion   int             `json:"clientBaseVersion,omitempty"`
	SeqNum              int64           `json:"seqNum,omitempty"`
	AfterSeq            int64           `json:"afterSeq,omitempty"`
	ActorID             string          `json:"actorId,omitempty"`
	ActorLabel          string          `json:"actorLabel,omitempty"`
	OpKind              string          `json:"opKind,omitempty"`
	Payload             json.RawMessage `json:"payload,omitempty"`
	Reason              string             `json:"reason,omitempty"`
	CurrentVersion      int                `json:"currentVersion,omitempty"`
	IsDowngradedToRO    bool               `json:"downgradeToReadOnly,omitempty"`
	Mode                string             `json:"mode,omitempty"`
	WatermarkText       *string            `json:"watermarkText,omitempty"`
	IsCustomFilterMode  *bool              `json:"isCustomFilterMode,omitempty"`
	Permissions         *EditorPermissions `json:"permissions,omitempty"`
	ActiveCollaborators []CollabPeer       `json:"collaborators,omitempty"`
}

// CollabPeer 描述当前在同一文档内的在线协作者摘要。
type CollabPeer struct {
	UserID   string `json:"userId"`
	Label    string `json:"label"`
	CanWrite bool   `json:"canWrite"`
}

const (
	MAX_COLLAB_CURSOR_PAYLOAD_BYTES = 8 * 1024
	MAX_COLLAB_OP_PAYLOAD_BYTES     = 4 * 1024 * 1024
	COLLAB_PEER_SEND_BUF            = 128
	COLLAB_SESSION_LIVENESS_TICK    = 15 * time.Second
)

type collabPolicySnapshot struct {
	mode               string
	canEdit            bool
	canReview          bool
	canFillForms       bool
	canComment         bool
	canDownload        bool
	canPrint           bool
	canCopy            bool
	watermarkText      string
	isCustomFilterMode bool
}

func buildCollabPolicySnapshot(cfg EditorOpenConfig) collabPolicySnapshot {
	return collabPolicySnapshot{
		mode:               cfg.Mode,
		canEdit:            cfg.Permissions.CanEdit,
		canReview:          cfg.Permissions.CanReview,
		canFillForms:       cfg.Permissions.CanFillForms,
		canComment:         cfg.Permissions.CanComment,
		canDownload:        cfg.Permissions.CanDownload,
		canPrint:           cfg.Permissions.CanPrint,
		canCopy:            cfg.Permissions.CanCopy,
		watermarkText:      cfg.WatermarkText,
		isCustomFilterMode: cfg.IsCustomFilterMode,
	}
}

type collabOutboundMsg struct {
	payload    []byte
	closeAfter bool
}

type collabSessionPeer struct {
	conn       *WSConn
	fileID     string
	baseVer    int
	actor      vfs.AccessContext
	actorLabel string
	sendCh     chan collabOutboundMsg
	stopCh     chan struct{}
	stopOnce   sync.Once
	writeMu    sync.RWMutex
	canWrite   bool
	policySnap collabPolicySnapshot
}

type peerStateSnapshot struct {
	actor      vfs.AccessContext
	actorLabel string
	baseVer    int
	canWrite   bool
	policySnap collabPolicySnapshot
}

func (peer *collabSessionPeer) snapshotState() peerStateSnapshot {
	peer.writeMu.RLock()
	defer peer.writeMu.RUnlock()
	return peerStateSnapshot{
		actor:      peer.actor,
		actorLabel: peer.actorLabel,
		baseVer:    peer.baseVer,
		canWrite:   peer.canWrite,
		policySnap: peer.policySnap,
	}
}

func (peer *collabSessionPeer) snapshotActor() vfs.AccessContext {
	peer.writeMu.RLock()
	defer peer.writeMu.RUnlock()
	return peer.actor
}

// CollabHub 实现对标 DocSpace FileTracker 的在线协同会话池、增量持久化与实时升降级引擎。
type CollabHub struct {
	pool    *pgxpool.Pool
	vfsSvc  *vfs.Service
	quota   *ConnQuotaTracker
	roomsMu sync.RWMutex
	rooms   map[string]map[*collabSessionPeer]struct{}
	nextSeq map[string]int64
}

// NewCollabHub 创建在线协同总线并自动将活跃协同检测钩子与自动保存合并重置钩子挂载至 vfs.Service。
func NewCollabHub(pool *pgxpool.Pool, vfsSvc *vfs.Service) *CollabHub {
	hub := &CollabHub{
		pool:    pool,
		vfsSvc:  vfsSvc,
		quota:   NewConnQuotaTracker(MAX_WS_CONNS_PER_USER, MAX_WS_CONNS_PER_ANON_IP, MAX_WS_CONNS_GLOBAL),
		rooms:   make(map[string]map[*collabSessionPeer]struct{}),
		nextSeq: make(map[string]int64),
	}
	if vfsSvc != nil {
		vfsSvc.SetActiveCollabChecker(hub.HasActiveWriters)
		vfsSvc.SetAutosaveCoalescedHook(hub.ResetRoomNextSeq)
		vfsSvc.SetEntrySessionsReevaluator(hub.ReevaluateEntrySessions)
		vfsSvc.SetGlobalSessionsReevaluator(hub.ReevaluateAllSessionsForUser)
	}
	return hub
}

// AcquireConnSlot 在 HTTP 升级为协同 WebSocket 前校验并扣减单用户、单匿名 IP 与全局连接配额。
func (hub *CollabHub) AcquireConnSlot(actor vfs.AccessContext, clientIP string) (func(), error) {
	return hub.quota.Acquire(actor.UserID, actor.IsAuthenticated, clientIP)
}

// BuildEditorOpenConfig 计算稳定 DocKey / 匿名 DocSubmitKey、三级配额满自动只读降级及 10 项 Permissions 布尔位。
func BuildEditorOpenConfig(
	ctx context.Context,
	vfsSvc *vfs.Service,
	actor vfs.AccessContext,
	fileID string,
	viewerName string,
	viewerEmail string,
	clientIP string,
) (EditorOpenConfig, error) {
	meta, err := vfsSvc.InspectFileForEditor(ctx, actor, fileID, viewerName, viewerEmail, clientIP)
	if err != nil {
		return EditorOpenConfig{}, err
	}
	if meta.File.RootFolderType == "trash_root" {
		return EditorOpenConfig{}, apperr.Forbidden("cannot open file in trash; restore it from trash first")
	}
	docKey := computeStableDocKey(meta.File.ID, meta.File.CurrentVersion, meta.File.UpdatedAt.UnixNano())
	submitKey := ""
	if meta.IsAnonymousFormOnly {
		submitKey, err = generateDocSubmitKey(meta.File.ID)
		if err != nil {
			return EditorOpenConfig{}, err
		}
	}
	isLockedByOther := meta.IsLocked && meta.LockedByUserID != actor.UserID
	perms, isQuotaRO, mode := resolveEffectiveOpenPermsAndMode(meta, isLockedByOther, actor.IsAPIKeyReadOnly)
	return assembleEditorOpenConfig(meta, docKey, submitKey, isLockedByOther, perms, isQuotaRO, mode), nil
}

func assembleEditorOpenConfig(
	meta vfs.EditorFileContext,
	docKey string,
	submitKey string,
	isLockedByOther bool,
	perms EditorPermissions,
	isQuotaRO bool,
	mode string,
) EditorOpenConfig {
	return EditorOpenConfig{
		FileID:             meta.File.ID,
		FolderID:           meta.File.FolderID,
		CanCreateInFolder:  meta.CanCreateInFolder,
		Title:              meta.File.Title,
		Ext:                meta.File.Ext,
		MimeType:           meta.File.MimeType,
		SizeBytes:          meta.File.SizeBytes,
		UpdatedAt:          meta.File.UpdatedAt,
		ComponentKind:      meta.File.ComponentKind,
		CurrentVersion:     meta.File.CurrentVersion,
		VersionGroup:       meta.File.VersionGroup,
		DocKey:             docKey,
		DocSubmitKey:       submitKey,
		Mode:               mode,
		IsQuotaDegradedRO:  isQuotaRO,
		IsLocked:           meta.IsLocked,
		LockedBy:           meta.LockedByUserID,
		IsLockedByOther:    isLockedByOther,
		IsCustomFilterMode: meta.EffectiveRole == access.ROLE_CUSTOM_FILTER || meta.IsCustomFilterLocked,
		WatermarkText:      meta.WatermarkText,
		Permissions:        perms,
	}
}

func resolveEffectiveOpenPermsAndMode(
	meta vfs.EditorFileContext,
	isLockedByOther bool,
	isAPIKeyReadOnly bool,
) (EditorPermissions, bool, string) {
	perms, isQuotaRO := deriveTenEditorPermissions(meta, isLockedByOther)
	if isAPIKeyReadOnly {
		enforceReadOnlyEditorPermissions(&perms)
		return perms, isQuotaRO, "view"
	}
	if perms.CanEdit || perms.CanReview || perms.CanFillForms || perms.CanComment {
		return perms, isQuotaRO, "edit"
	}
	return perms, isQuotaRO, "view"
}

func enforceReadOnlyEditorPermissions(perms *EditorPermissions) {
	perms.CanEdit = false
	perms.CanReview = false
	perms.CanComment = false
	perms.CanFillForms = false
	perms.CanModifyFilter = false
	perms.CanModifyContentControl = false
	perms.CanProtect = false
}

func deriveTenEditorPermissions(meta vfs.EditorFileContext, isLockedByOther bool) (EditorPermissions, bool) {
	caps := meta.Capabilities
	wantsWrite := caps.CanEditExisting || caps.CanReview || caps.CanFillForms || caps.CanComment
	isQuotaDegraded := wantsWrite && meta.IsQuotaExhausted
	isWritableAllowed := wantsWrite && !isQuotaDegraded && !isLockedByOther

	canExportOrCopy := caps.CanDownload && !meta.HasWatermark
	canModifyGlobalFilter := isWritableAllowed && caps.CanEditExisting &&
		meta.EffectiveRole != access.ROLE_CUSTOM_FILTER && !meta.IsCustomFilterLocked

	return EditorPermissions{
		CanEdit:                 isWritableAllowed && caps.CanEditExisting,
		CanDownload:             canExportOrCopy,
		CanPrint:                canExportOrCopy,
		CanCopy:                 canExportOrCopy,
		CanReview:               isWritableAllowed && caps.CanReview,
		CanComment:              isWritableAllowed && caps.CanComment,
		CanFillForms:            isWritableAllowed && caps.CanFillForms,
		CanModifyFilter:         canModifyGlobalFilter,
		CanModifyContentControl: isWritableAllowed && caps.CanEditExisting,
		CanProtect:              isWritableAllowed && caps.CanManageACL,
	}, isQuotaDegraded
}

func computeStableDocKey(fileID string, version int, updatedNano int64) string {
	raw := fmt.Sprintf("%s:v%d:%d", fileID, version, updatedNano)
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:16])
}

func generateDocSubmitKey(fileID string) (string, error) {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return "", apperr.Internal("realtime.generateDocSubmitKey rand", err)
	}
	return "sub-" + fileID[:8] + "-" + hex.EncodeToString(buf), nil
}

// HasActiveWriters 判断指定文件当前是否存在至少一个持有写权限的活跃在线协同连接（用于阻断 REST 覆盖/删除）。
func (hub *CollabHub) HasActiveWriters(fileID string) bool {
	hub.roomsMu.RLock()
	defer hub.roomsMu.RUnlock()
	peers, hasRoom := hub.rooms[fileID]
	if !hasRoom {
		return false
	}
	for peer := range peers {
		peer.writeMu.RLock()
		isWriter := peer.canWrite
		peer.writeMu.RUnlock()
		if isWriter {
			return true
		}
	}
	return false
}

// HasOtherActiveWriters 判断除 excludeUserID 外是否仍有其他协作者正处于可写在线编辑态。
func (hub *CollabHub) HasOtherActiveWriters(fileID string, excludeUserID string) bool {
	hub.roomsMu.RLock()
	defer hub.roomsMu.RUnlock()
	peers, hasRoom := hub.rooms[fileID]
	if !hasRoom {
		return false
	}
	for peer := range peers {
		peer.writeMu.RLock()
		isOtherWriter := peer.canWrite && peer.actor.UserID != excludeUserID
		peer.writeMu.RUnlock()
		if isOtherWriter {
			return true
		}
	}
	return false
}

// ServeCollaborator 接入单个文档协同 WebSocket，维护在线名单、增量同步与实时权限校验。
func (hub *CollabHub) ServeCollaborator(
	ctx context.Context,
	conn *WSConn,
	fileID string,
	actor vfs.AccessContext,
	actorLabel string,
	clientIP string,
) {
	openCfg, err := BuildEditorOpenConfig(ctx, hub.vfsSvc, actor, fileID, actorLabel, "", clientIP)
	if err != nil {
		if writeErr := conn.WriteJSON(CollabWireMessage{Type: "collab:error", FileID: fileID, Reason: err.Error()}); writeErr != nil {
			slog.Debug("write collab handshake error failed", "err", writeErr)
		}
		conn.Close()
		return
	}
	peer := &collabSessionPeer{
		conn:       conn,
		fileID:     fileID,
		baseVer:    openCfg.CurrentVersion,
		actor:      actor,
		actorLabel: fallbackPeerLabel(actorLabel, actor.UserID),
		sendCh:     make(chan collabOutboundMsg, COLLAB_PEER_SEND_BUF),
		stopCh:     make(chan struct{}),
		canWrite:   openCfg.Mode == "edit",
		policySnap: buildCollabPolicySnapshot(openCfg),
	}
	hub.joinRoom(peer)
	defer hub.leaveRoom(peer)
	go hub.runPeerWritePump(peer)

	hub.broadcastRoster(fileID)
	hub.runPeerReadLoop(ctx, peer)
}

func (hub *CollabHub) runPeerWritePump(peer *collabSessionPeer) {
	for {
		select {
		case <-peer.stopCh:
			return
		case item := <-peer.sendCh:
			if err := peer.conn.WriteTextBytes(item.payload); err != nil {
				slog.Debug("collab peer write failed, evicting zombie peer", "fileId", peer.fileID, "err", err)
				hub.evictPeer(peer)
				return
			}
			if item.closeAfter {
				hub.evictPeer(peer)
				return
			}
		}
	}
}

func (hub *CollabHub) enqueuePeerMessage(peer *collabSessionPeer, msg CollabWireMessage, closeAfter bool) bool {
	encoded, err := json.Marshal(msg)
	if err != nil {
		return false
	}
	return hub.enqueuePeerRaw(peer, encoded, closeAfter)
}

func (hub *CollabHub) enqueuePeerRaw(peer *collabSessionPeer, encoded []byte, closeAfter bool) bool {
	if closeAfter {
		if hub.detachPeerOnly(peer) {
			hub.broadcastRoster(peer.fileID)
		}
	}
	select {
	case <-peer.stopCh:
		return false
	default:
	}
	select {
	case <-peer.stopCh:
		return false
	case peer.sendCh <- collabOutboundMsg{payload: encoded, closeAfter: closeAfter}:
		return true
	default:
		slog.Debug("collab peer send queue full, evicting slow peer", "fileId", peer.fileID, "userId", peer.snapshotActor().UserID)
		hub.evictPeer(peer)
		return false
	}
}

func (hub *CollabHub) runPeerReadLoop(ctx context.Context, peer *collabSessionPeer) {
	doneCh := make(chan struct{})
	go func() {
		defer close(doneCh)
		for {
			var msg CollabWireMessage
			if err := peer.conn.ReadJSON(&msg); err != nil {
				return
			}
			hub.handleIncomingPeerMessage(ctx, peer, msg)
		}
	}()
	livenessTicker := time.NewTicker(COLLAB_SESSION_LIVENESS_TICK)
	defer livenessTicker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-doneCh:
			return
		case <-peer.stopCh:
			return
		case <-livenessTicker.C:
			if _, _, ok := hub.verifyPeerLiveReadAccess(ctx, peer); !ok {
				return
			}
		}
	}
}

var (
	errStaleClientBaseVersion = errors.New("stale client base version")
	errEvictCollabPeerSession = errors.New("evict unauthorized collab session")
)

type collabEvictSessionError struct {
	appErr *apperr.AppError
}

func (evictErr collabEvictSessionError) Error() string {
	return evictErr.appErr.Error()
}

func (evictErr collabEvictSessionError) Unwrap() error {
	return errEvictCollabPeerSession
}

func wrapCollabEvictError(appErr *apperr.AppError) error {
	return collabEvictSessionError{appErr: appErr}
}

func (hub *CollabHub) handleIncomingPeerMessage(ctx context.Context, peer *collabSessionPeer, msg CollabWireMessage) {
	switch msg.Type {
	case "collab:cursor":
		hub.handlePeerCursorBroadcast(ctx, peer, msg)
	case "collab:sync":
		hub.handlePeerSyncRequest(ctx, peer, msg)
	case "collab:op", "collab:save", "collab:snapshot":
		if len(msg.Payload) > MAX_COLLAB_OP_PAYLOAD_BYTES {
			hub.sendPeerRejection(peer, "collab operation payload exceeds 4MB limit")
			return
		}
		hub.acceptAndBroadcastOp(ctx, peer, msg)
	case "collab:lock", "collab:unlock":
		hub.rejectIfPeerReadOnly(peer)
	}
}

func (hub *CollabHub) verifyPeerLiveReadAccess(ctx context.Context, peer *collabSessionPeer) (vfs.AccessContext, string, bool) {
	evalActor, isActive := hub.refreshPeerActorState(ctx, peer)
	if !isActive {
		hub.dropAndRemovePeer(peer, "session_revoked")
		return vfs.AccessContext{}, "", false
	}
	if hub.vfsSvc != nil && !hub.vfsSvc.CanReadEntry(ctx, evalActor, "file", peer.fileID) {
		hub.dropAndRemovePeer(peer, "file_read_permission_revoked")
		return vfs.AccessContext{}, "", false
	}
	peer.writeMu.Lock()
	peer.actor = evalActor
	label := peer.actorLabel
	peer.writeMu.Unlock()
	return evalActor, label, true
}

func (hub *CollabHub) handlePeerCursorBroadcast(ctx context.Context, peer *collabSessionPeer, msg CollabWireMessage) {
	if len(msg.Payload) > MAX_COLLAB_CURSOR_PAYLOAD_BYTES {
		hub.sendPeerRejection(peer, "collab:cursor payload exceeds 8KB limit")
		return
	}
	evalActor, actorLabel, ok := hub.verifyPeerLiveReadAccess(ctx, peer)
	if !ok {
		return
	}
	msg.FileID = peer.fileID
	msg.ActorID = evalActor.UserID
	msg.ActorLabel = actorLabel
	hub.broadcastSensitiveToFilePeers(ctx, peer.fileID, peer, msg)
}

func isCommentScopedOpKind(opKind string) bool {
	lowerKind := strings.ToLower(strings.TrimSpace(opKind))
	if lowerKind == "" {
		return false
	}
	return strings.Contains(lowerKind, "comment") ||
		strings.Contains(lowerKind, "annotation") ||
		strings.Contains(lowerKind, "postil")
}

func checkOpAllowedByPolicySnapshot(snap collabPolicySnapshot, msgType string, opKind string) (bool, string) {
	if snap.canEdit || snap.canReview || snap.canFillForms {
		return true, ""
	}
	if snap.canComment {
		if msgType == "collab:op" && isCommentScopedOpKind(opKind) {
			return true, ""
		}
		return false, "comment-only collaborator cannot overwrite document body"
	}
	return false, "session is read-only"
}

func (hub *CollabHub) rejectIfPeerReadOnly(peer *collabSessionPeer) bool {
	peer.writeMu.RLock()
	isROKey := peer.actor.IsAPIKeyReadOnly
	canWrite := peer.canWrite
	peer.writeMu.RUnlock()
	if isROKey {
		hub.sendPeerRejection(peer, "read-only API key cannot perform write, save, or lock operations")
		return true
	}
	if !canWrite {
		hub.sendPeerRejection(peer, "session is read-only")
		return true
	}
	return false
}

func (hub *CollabHub) sendPeerRejection(peer *collabSessionPeer, reason string) {
	hub.enqueuePeerMessage(peer, CollabWireMessage{Type: "collab:rejected", FileID: peer.fileID, Reason: reason}, false)
}

func (hub *CollabHub) sendPeerReloadVersion(peer *collabSessionPeer, curVer int, verGroup int) {
	reloadNotice := CollabWireMessage{
		Type: "collab:reload_version", Event: "collab:reload_version",
		FileID: peer.fileID, Version: curVer, CurrentVersion: curVer, VersionGroup: verGroup,
		Reason: "base version conflict: reload latest version required",
	}
	hub.enqueuePeerMessage(peer, reloadNotice, false)
}

func (hub *CollabHub) resolveLatestFileVersionAndGroup(ctx context.Context, peer *collabSessionPeer) (int, int) {
	peer.writeMu.RLock()
	memVer := peer.baseVer
	peer.writeMu.RUnlock()
	if hub.pool == nil {
		return memVer, 0
	}
	var dbVer, verGroup int
	if err := hub.pool.QueryRow(ctx, "SELECT current_version, version_group FROM files WHERE id = $1::uuid", peer.fileID).Scan(&dbVer, &verGroup); err != nil {
		return memVer, 0
	}
	if dbVer > 0 && dbVer != memVer {
		peer.writeMu.Lock()
		if dbVer > peer.baseVer {
			peer.baseVer = dbVer
		}
		peer.writeMu.Unlock()
	}
	if dbVer > 0 {
		return dbVer, verGroup
	}
	return memVer, verGroup
}

func (hub *CollabHub) handlePeerSyncRequest(ctx context.Context, peer *collabSessionPeer, msg CollabWireMessage) {
	if _, _, ok := hub.verifyPeerLiveReadAccess(ctx, peer); !ok {
		return
	}
	clientBaseVer := extractClientBaseVersion(msg)
	curBaseVer, verGroup := hub.resolveLatestFileVersionAndGroup(ctx, peer)
	if clientBaseVer > 0 && curBaseVer != clientBaseVer {
		hub.sendPeerReloadVersion(peer, curBaseVer, verGroup)
		return
	}
	replayedSeq, replayCompleted := hub.replayMissedOpsToPeer(ctx, peer, msg.AfterSeq)
	if !replayCompleted {
		return
	}
	latestSeq := hub.resolveLatestRoomSeqNum(ctx, peer.fileID, curBaseVer, replayedSeq)
	hub.enqueuePeerMessage(peer, CollabWireMessage{
		Type:           "collab:base_version",
		FileID:         peer.fileID,
		Version:        curBaseVer,
		CurrentVersion: curBaseVer,
		VersionGroup:   verGroup,
		SeqNum:         latestSeq,
	}, false)
}

func (hub *CollabHub) resolveLatestRoomSeqNum(ctx context.Context, fileID string, baseVer int, floorSeq int64) int64 {
	hub.roomsMu.RLock()
	memSeq := hub.nextSeq[fileID]
	hub.roomsMu.RUnlock()
	latest := max(floorSeq, memSeq)
	if hub.pool == nil {
		return latest
	}
	var dbMaxSeq int64
	const maxSeqSQL = `SELECT COALESCE(MAX(seq_num), 0) FROM collab_ops_log WHERE file_id = $1::uuid AND base_version = $2`
	if err := hub.pool.QueryRow(ctx, maxSeqSQL, fileID, baseVer).Scan(&dbMaxSeq); err == nil && dbMaxSeq > latest {
		latest = dbMaxSeq
	}
	return latest
}

func (hub *CollabHub) queryFileVersionGroup(ctx context.Context, fileID string) int {
	if hub.pool == nil {
		return 0
	}
	var verGroup int
	if err := hub.pool.QueryRow(ctx, "SELECT version_group FROM files WHERE id = $1::uuid", fileID).Scan(&verGroup); err != nil {
		return 0
	}
	return verGroup
}

func extractClientBaseVersion(msg CollabWireMessage) int {
	if msg.ClientBaseVersion > 0 {
		return msg.ClientBaseVersion
	}
	if len(msg.Payload) > 0 {
		var nested struct {
			ClientBaseVersion int `json:"clientBaseVersion"`
		}
		if json.Unmarshal(msg.Payload, &nested) == nil && nested.ClientBaseVersion > 0 {
			return nested.ClientBaseVersion
		}
	}
	return 0
}

// BroadcastReloadVersion 在历史版本恢复后推进基准版本并通知所有在线连接重载最新文档内容。
func (hub *CollabHub) BroadcastReloadVersion(fileID string, restoredVersion int) {
	if restoredVersion <= 0 {
		return
	}
	verGroup := hub.queryFileVersionGroup(context.Background(), fileID)
	peers := hub.snapshotFilePeers(fileID)
	encoded, err := json.Marshal(CollabWireMessage{
		Type: "collab:reload_version", Event: "collab:reload_version",
		FileID: fileID, Version: restoredVersion, CurrentVersion: restoredVersion, VersionGroup: verGroup,
	})
	if err != nil {
		return
	}
	for _, peer := range peers {
		if _, isAlive := hub.refreshPeerActorState(context.Background(), peer); !isAlive {
			hub.dropAndRemovePeer(peer, "session_revoked")
			continue
		}
		peer.writeMu.Lock()
		peer.baseVer = restoredVersion
		peer.writeMu.Unlock()
		hub.enqueuePeerRaw(peer, encoded, false)
	}
}

// BroadcastFileRenamed 向文档房间内所有在线连接实时推送标题与扩展名变更事件。
func (hub *CollabHub) BroadcastFileRenamed(fileID string, title string, ext string) {
	if strings.TrimSpace(fileID) == "" {
		return
	}
	notice := CollabWireMessage{
		Type:   "collab:file_renamed",
		Event:  "collab:file_renamed",
		FileID: fileID,
		Title:  title,
		Ext:    ext,
	}
	hub.broadcastToFilePeers(fileID, nil, notice)
}

// ResetRoomNextSeq 在自动保存原地合并清理过时增量日志后重置房间内存 nextSeq 并对齐基准版本。
func (hub *CollabHub) ResetRoomNextSeq(fileID string, baseVersion int) {
	hub.roomsMu.Lock()
	hub.nextSeq[fileID] = 0
	hub.roomsMu.Unlock()
	if baseVersion > 0 {
		hub.AdvanceRoomBaseVersion(fileID, baseVersion)
	}
}

// AdvanceRoomBaseVersion 在自动保存或退出保存生成新版本后同步推进房间内所有在线连接的 baseVer，并广播新基准版本号与修订组。
func (hub *CollabHub) AdvanceRoomBaseVersion(fileID string, newVersion int) {
	if newVersion <= 0 {
		return
	}
	verGroup := hub.queryFileVersionGroup(context.Background(), fileID)
	peers := hub.snapshotFilePeers(fileID)
	encoded, err := json.Marshal(CollabWireMessage{
		Type:           "collab:base_version",
		FileID:         fileID,
		Version:        newVersion,
		CurrentVersion: newVersion,
		VersionGroup:   verGroup,
	})
	if err != nil {
		return
	}
	for _, peerItem := range peers {
		if _, isAlive := hub.refreshPeerActorState(context.Background(), peerItem); !isAlive {
			hub.dropAndRemovePeer(peerItem, "session_revoked")
			continue
		}
		peerItem.writeMu.Lock()
		if newVersion > peerItem.baseVer {
			peerItem.baseVer = newVersion
		}
		peerItem.writeMu.Unlock()
		hub.enqueuePeerRaw(peerItem, encoded, false)
	}
}

func enrichCollabPayloadWithCrdtMeta(rawPayload json.RawMessage, fallbackSiteID string) json.RawMessage {
	if len(rawPayload) == 0 {
		return rawPayload
	}
	var obj map[string]any
	if err := json.Unmarshal(rawPayload, &obj); err != nil || obj == nil {
		return rawPayload
	}
	changed := false
	if _, hasTs := obj["crdtTs"]; !hasTs {
		obj["crdtTs"] = time.Now().UnixMilli()
		changed = true
	}
	if _, hasSite := obj["crdtSiteId"]; !hasSite && fallbackSiteID != "" {
		obj["crdtSiteId"] = fallbackSiteID
		changed = true
	}
	if !changed {
		return rawPayload
	}
	encoded, err := json.Marshal(obj)
	if err != nil {
		return rawPayload
	}
	return encoded
}

func (hub *CollabHub) acceptAndBroadcastOp(ctx context.Context, peer *collabSessionPeer, msg CollabWireMessage) {
	if hub.rejectIfPeerReadOnly(peer) {
		return
	}
	peerSnap := peer.snapshotState()
	if opAllowed, rejectReason := checkOpAllowedByPolicySnapshot(peerSnap.policySnap, msg.Type, msg.OpKind); !opAllowed {
		hub.sendPeerRejection(peer, rejectReason)
		return
	}
	evalActor, isActive := hub.refreshPeerActorState(ctx, peer)
	if !isActive {
		peer.writeMu.Lock()
		peer.canWrite = false
		peer.writeMu.Unlock()
		hub.sendPeerRejection(peer, "collaborator session or credential is no longer active")
		hub.dropAndRemovePeer(peer, "session_revoked")
		return
	}
	clientBaseVer := extractClientBaseVersion(msg)
	curBaseVer, verGroup := hub.resolveLatestFileVersionAndGroup(ctx, peer)
	if clientBaseVer > 0 && curBaseVer != clientBaseVer {
		hub.sendPeerReloadVersion(peer, curBaseVer, verGroup)
		return
	}
	enrichedPayload := enrichCollabPayloadWithCrdtMeta(msg.Payload, evalActor.UserID)
	seqNum, appliedVer, err := hub.appendCollabOpLog(ctx, peer.fileID, curBaseVer, clientBaseVer, evalActor, peerSnap.actorLabel, msg.OpKind, enrichedPayload)
	if err != nil {
		hub.handleAppendCollabOpError(ctx, peer, err)
		return
	}
	outMsg := CollabWireMessage{
		Type: "collab:op", FileID: peer.fileID, Version: appliedVer, VersionGroup: msg.VersionGroup,
		SeqNum: seqNum, ActorID: evalActor.UserID, ActorLabel: peerSnap.actorLabel, OpKind: msg.OpKind, Payload: enrichedPayload,
	}
	hub.broadcastSensitiveToFilePeers(ctx, peer.fileID, peer, outMsg)
}

func (hub *CollabHub) handleAppendCollabOpError(ctx context.Context, peer *collabSessionPeer, err error) {
	if errors.Is(err, errStaleClientBaseVersion) {
		latestVer, latestGroup := hub.resolveLatestFileVersionAndGroup(ctx, peer)
		hub.sendPeerReloadVersion(peer, latestVer, latestGroup)
		return
	}
	var evictErr collabEvictSessionError
	if errors.As(err, &evictErr) && evictErr.appErr != nil {
		peer.writeMu.Lock()
		peer.canWrite = false
		peer.writeMu.Unlock()
		hub.sendPeerRejection(peer, evictErr.appErr.Message)
		hub.dropAndRemovePeer(peer, evictErr.appErr.Message)
		return
	}
	var appErr *apperr.AppError
	if errors.As(err, &appErr) && (appErr.Code == apperr.CODE_FORBIDDEN || appErr.Code == apperr.CODE_NOT_FOUND || appErr.Code == apperr.CODE_UNAUTHORIZED) {
		peer.writeMu.Lock()
		wasWriter := peer.canWrite
		peer.canWrite = false
		peer.writeMu.Unlock()
		hub.sendPeerRejection(peer, appErr.Message)
		if wasWriter {
			hub.broadcastRoster(peer.fileID)
		}
		return
	}
	slog.Warn("append collab op log failed", "fileId", peer.fileID, "err", err)
}

func (hub *CollabHub) appendCollabOpLog(
	ctx context.Context,
	fileID string,
	baseVer int,
	clientBaseVer int,
	actor vfs.AccessContext,
	actorLabel string,
	opKind string,
	payload json.RawMessage,
) (int64, int, error) {
	payloadStr := "{}"
	if len(payload) > 0 {
		payloadStr = string(payload)
	}
	var seqNum int64
	effVer := baseVer
	const sqlText = `
INSERT INTO collab_ops_log (file_id, base_version, seq_num, actor_id, actor_label, op_kind, payload_json)
VALUES (
    $1::uuid, $2,
    COALESCE((SELECT MAX(seq_num) FROM collab_ops_log WHERE file_id = $1::uuid AND base_version = $2), 0) + 1,
    NULLIF($3, '')::uuid, $4, $5, $6::jsonb
) RETURNING seq_num`
	txErr := db.WithTx(ctx, hub.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "collab:"+fileID); err != nil {
			return err
		}
		liveVer, err := hub.verifyCollabWriteStateInTx(ctx, tx, fileID, clientBaseVer, actor)
		if err != nil {
			return err
		}
		if liveVer > 0 {
			effVer = liveVer
		}
		return tx.QueryRow(ctx, sqlText, fileID, effVer, actor.UserID, actorLabel, fallbackPeerLabel(opKind, "delta"), payloadStr).Scan(&seqNum)
	})
	if txErr != nil {
		return 0, 0, txErr
	}
	hub.roomsMu.Lock()
	hub.nextSeq[fileID] = seqNum
	hub.roomsMu.Unlock()
	return seqNum, effVer, nil
}

func (hub *CollabHub) verifyCollabWriteStateInTx(
	ctx context.Context,
	tx pgx.Tx,
	fileID string,
	clientBaseVer int,
	actor vfs.AccessContext,
) (int, error) {
	if hub.vfsSvc != nil {
		verifiedVer, vfsErr := hub.vfsSvc.VerifyLiveCollabWriteInTx(ctx, tx, actor, fileID)
		if vfsErr != nil {
			return 0, classifyCollabVerifyError(vfsErr)
		}
		if clientBaseVer > 0 && verifiedVer != clientBaseVer {
			return 0, errStaleClientBaseVersion
		}
		return verifiedVer, nil
	}
	liveVer, err := verifyCollabFileAndActorForUpdateInTx(ctx, tx, fileID, clientBaseVer, actor)
	if err != nil {
		return 0, err
	}
	return liveVer, verifyCollabWriteNotLockedInTx(ctx, tx, fileID, actor.UserID)
}

func classifyCollabVerifyError(vfsErr error) error {
	var appErr *apperr.AppError
	if !errors.As(vfsErr, &appErr) || appErr == nil {
		return vfsErr
	}
	if shouldEvictCollabPeerOnError(appErr) {
		return wrapCollabEvictError(appErr)
	}
	return vfsErr
}

func shouldEvictCollabPeerOnError(appErr *apperr.AppError) bool {
	if appErr.Code == apperr.CODE_UNAUTHORIZED {
		return true
	}
	switch appErr.Message {
	case "target file no longer exists",
		"file has been moved to trash",
		"room is archived and read-only",
		"parent room no longer exists",
		"parent room is archived or deleted":
		return true
	default:
		return false
	}
}

func verifyCollabFileAndActorForUpdateInTx(
	ctx context.Context,
	tx pgx.Tx,
	fileID string,
	clientBaseVer int,
	actor vfs.AccessContext,
) (int, error) {
	if actor.IsAuthenticated && strings.TrimSpace(actor.UserID) != "" {
		var actorStatus string
		if err := tx.QueryRow(ctx, "SELECT status FROM users WHERE id = $1::uuid", actor.UserID).Scan(&actorStatus); err != nil || actorStatus != "active" {
			return 0, wrapCollabEvictError(apperr.Unauthorized("collaborator account is no longer active"))
		}
	}
	var dbCurVer int
	var rootType, roomType, roomRootType string
	const checkSQL = `
SELECT fl.current_version, fl.root_folder_type,
       COALESCE((SELECT rm.folder_type FROM folders rm WHERE rm.id = fl.root_room_id), ''),
       COALESCE((SELECT rm.root_folder_type FROM folders rm WHERE rm.id = fl.root_room_id), '')
FROM files fl WHERE fl.id = $1::uuid FOR UPDATE`
	if err := tx.QueryRow(ctx, checkSQL, fileID).Scan(&dbCurVer, &rootType, &roomType, &roomRootType); err != nil {
		return 0, wrapCollabEvictError(apperr.Forbidden("target file no longer exists"))
	}
	if rootType == "trash_root" || roomRootType == "trash_root" {
		return 0, wrapCollabEvictError(apperr.Forbidden("file has been moved to trash"))
	}
	if rootType == "archive_root" || roomType == "archive_root" || roomRootType == "archive_root" {
		return 0, wrapCollabEvictError(apperr.Forbidden("room is archived and read-only"))
	}
	if clientBaseVer > 0 && dbCurVer != clientBaseVer {
		return 0, errStaleClientBaseVersion
	}
	return dbCurVer, nil
}

func verifyCollabWriteNotLockedInTx(ctx context.Context, tx pgx.Tx, fileID string, actorUserID string) error {
	var lockerID string
	const lockSQL = `
SELECT COALESCE((
    SELECT tg.name FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id
    WHERE tg.owner_id IS NULL AND tg.tag_type = 'locked'
      AND tl.entry_type = 'file' AND tl.entry_id = $1::uuid
    ORDER BY CASE WHEN tg.name = 'system' THEN 0 ELSE 1 END ASC, tl.created_at ASC, tg.id ASC
    LIMIT 1
), '')`
	if err := tx.QueryRow(ctx, lockSQL, fileID).Scan(&lockerID); err != nil {
		return err
	}
	if lockerID != "" && lockerID != actorUserID {
		return apperr.Forbidden("file is locked by another collaborator")
	}
	return nil
}

const COLLAB_REPLAY_PAGE_SIZE = 500

func (hub *CollabHub) replayMissedOpsToPeer(ctx context.Context, peer *collabSessionPeer, afterSeq int64) (int64, bool) {
	if hub.pool == nil {
		return afterSeq, true
	}
	curBaseVer := peer.snapshotState().baseVer
	cursorSeq := afterSeq
	for {
		batch, err := hub.loadMissedOpsPage(ctx, peer.fileID, curBaseVer, cursorSeq)
		if err != nil || len(batch) == 0 {
			return cursorSeq, true
		}
		for _, item := range batch {
			if !hub.enqueuePeerMessage(peer, item, false) {
				return cursorSeq, false
			}
			cursorSeq = item.SeqNum
		}
		if len(batch) < COLLAB_REPLAY_PAGE_SIZE {
			return cursorSeq, true
		}
	}
}

func (hub *CollabHub) loadMissedOpsPage(ctx context.Context, fileID string, baseVer int, afterSeq int64) ([]CollabWireMessage, error) {
	rows, err := hub.pool.Query(ctx, `
SELECT seq_num, COALESCE(actor_id::text, ''), actor_label, op_kind, payload_json
FROM collab_ops_log WHERE file_id = $1::uuid AND base_version = $2 AND seq_num > $3
ORDER BY seq_num ASC LIMIT $4`, fileID, baseVer, afterSeq, COLLAB_REPLAY_PAGE_SIZE)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	batch := make([]CollabWireMessage, 0)
	for rows.Next() {
		item := CollabWireMessage{Type: "collab:op", FileID: fileID, Version: baseVer}
		if scanErr := rows.Scan(&item.SeqNum, &item.ActorID, &item.ActorLabel, &item.OpKind, &item.Payload); scanErr == nil {
			batch = append(batch, item)
		}
	}
	return batch, rows.Err()
}

// ReevaluateEntrySessions 当单文件或所属房间发生加锁/解锁、成员变更或外链调整时，实时重算在线连接权限并推送升降级通知。
func (hub *CollabHub) ReevaluateEntrySessions(ctx context.Context, entryType string, entryID string, reason string) {
	targetFileIDs := hub.collectAffectedFileIDs(ctx, entryType, entryID)
	for _, fid := range targetFileIDs {
		hub.reevaluatePeersInFile(ctx, fid, reason)
	}
}

func (hub *CollabHub) collectAffectedFileIDs(ctx context.Context, entryType string, entryID string) []string {
	if entryType == "file" {
		return []string{entryID}
	}
	activeIDs := hub.snapshotActiveFileIDs()
	if len(activeIDs) == 0 {
		return nil
	}
	rows, err := hub.pool.Query(ctx, `
SELECT fl.id::text FROM files fl
JOIN folder_tree ft ON ft.folder_id = fl.folder_id
WHERE ft.parent_id = $1::uuid`, entryID)
	if err != nil {
		return activeIDs
	}
	defer rows.Close()
	subSet := make(map[string]bool)
	for rows.Next() {
		var idStr string
		if rows.Scan(&idStr) == nil {
			subSet[idStr] = true
		}
	}
	matched := make([]string, 0)
	for _, fid := range activeIDs {
		if subSet[fid] || !hub.doesFileStillExist(ctx, fid) {
			matched = append(matched, fid)
		}
	}
	return matched
}

func (hub *CollabHub) doesFileStillExist(ctx context.Context, fileID string) bool {
	var exists bool
	if err := hub.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM files WHERE id = $1::uuid AND root_folder_type <> 'trash_root')", fileID).Scan(&exists); err != nil {
		return true
	}
	return exists
}

// DisconnectUserSessions 立即踢下线指定用户在全部文档中的在线协同连接。
func (hub *CollabHub) DisconnectUserSessions(userID string, reason string) {
	cleanUID := strings.TrimSpace(userID)
	if cleanUID == "" {
		return
	}
	hub.disconnectMatchingPeers(reason, func(peer *collabSessionPeer) bool {
		return peer.snapshotActor().UserID == cleanUID
	})
}

// DisconnectBySessionID 精确踢断指定登录会话 ID 在全部文档中的活跃协同连接。
func (hub *CollabHub) DisconnectBySessionID(sessionID string, reason string) {
	cleanSID := strings.TrimSpace(sessionID)
	if cleanSID == "" {
		return
	}
	hub.disconnectMatchingPeers(reason, func(peer *collabSessionPeer) bool {
		return peer.snapshotActor().SessionID == cleanSID
	})
}

// DisconnectOtherUserSessions 踢断指定用户除 keepSessionID 外的其他设备会话协同连接。
func (hub *CollabHub) DisconnectOtherUserSessions(userID string, keepSessionID string, reason string) {
	cleanUID := strings.TrimSpace(userID)
	if cleanUID == "" {
		return
	}
	hub.disconnectMatchingPeers(reason, func(peer *collabSessionPeer) bool {
		act := peer.snapshotActor()
		return act.UserID == cleanUID && act.SessionID != "" && act.SessionID != keepSessionID
	})
}

// DisconnectByAPIKeyID 立即踢断使用指定 API Key 接入的全部协同连接。
func (hub *CollabHub) DisconnectByAPIKeyID(apiKeyID string, reason string) {
	cleanKeyID := strings.TrimSpace(apiKeyID)
	if cleanKeyID == "" {
		return
	}
	hub.disconnectMatchingPeers(reason, func(peer *collabSessionPeer) bool {
		return peer.snapshotActor().APIKeyID == cleanKeyID
	})
}

func (hub *CollabHub) disconnectMatchingPeers(reason string, predicate func(peer *collabSessionPeer) bool) {
	for _, fid := range hub.snapshotActiveFileIDs() {
		for _, peer := range hub.snapshotFilePeers(fid) {
			if predicate(peer) {
				hub.dropAndRemovePeer(peer, reason)
			}
		}
	}
}

// ReevaluateAllSessionsForUser 重算指定用户（或 userID 为空时全部在线连接）在所有活跃协同文档中的实时权限。
func (hub *CollabHub) ReevaluateAllSessionsForUser(ctx context.Context, userID string, reason string) {
	cleanUID := strings.TrimSpace(userID)
	for _, fid := range hub.snapshotActiveFileIDs() {
		if cleanUID == "" || hub.fileHasUserPeer(fid, cleanUID) {
			hub.reevaluatePeersInFile(ctx, fid, reason)
		}
	}
}

func (hub *CollabHub) fileHasUserPeer(fileID string, userID string) bool {
	for _, peer := range hub.snapshotFilePeers(fileID) {
		if peer.snapshotActor().UserID == userID {
			return true
		}
	}
	return false
}

func (hub *CollabHub) reevaluatePeersInFile(ctx context.Context, fileID string, reason string) {
	peers := hub.snapshotFilePeers(fileID)
	for _, peer := range peers {
		hub.reevaluateSinglePeer(ctx, peer, fileID, reason)
	}
	hub.broadcastRoster(fileID)
}

func (hub *CollabHub) reevaluateSinglePeer(ctx context.Context, peer *collabSessionPeer, fileID string, reason string) {
	evalActor, isActive := hub.refreshPeerActorState(ctx, peer)
	if !isActive {
		hub.dropAndRemovePeer(peer, reason)
		return
	}
	actorLabel := peer.snapshotState().actorLabel
	cfg, err := BuildEditorOpenConfig(ctx, hub.vfsSvc, evalActor, fileID, actorLabel, "", "")
	if err != nil {
		hub.dropAndRemovePeer(peer, reason)
		return
	}
	stillCanWrite := cfg.Mode == "edit"
	nextSnap := buildCollabPolicySnapshot(cfg)
	peer.writeMu.Lock()
	wasWriter := peer.canWrite
	prevSnap := peer.policySnap
	peer.canWrite = stillCanWrite
	peer.actor = evalActor
	peer.policySnap = nextSnap
	peer.writeMu.Unlock()
	hub.notifyPeerWriteOrPolicyTransition(peer, fileID, reason, wasWriter, stillCanWrite, prevSnap, nextSnap, cfg)
}

func (hub *CollabHub) notifyPeerWriteOrPolicyTransition(
	peer *collabSessionPeer,
	fileID string,
	reason string,
	wasWriter bool,
	stillCanWrite bool,
	prevSnap collabPolicySnapshot,
	nextSnap collabPolicySnapshot,
	cfg EditorOpenConfig,
) {
	wmCopy := cfg.WatermarkText
	customFilterCopy := cfg.IsCustomFilterMode
	permsCopy := cfg.Permissions
	if wasWriter && !stillCanWrite {
		hub.enqueuePeerMessage(peer, CollabWireMessage{
			Type: "collab:drop", FileID: fileID, Reason: reason, IsDowngradedToRO: true,
		}, false)
		hub.enqueuePeerMessage(peer, CollabWireMessage{
			Type: "collab:downgrade", Event: "collab:downgrade", FileID: fileID, Reason: reason,
			IsDowngradedToRO: true, Mode: cfg.Mode, WatermarkText: &wmCopy,
			IsCustomFilterMode: &customFilterCopy, Permissions: &permsCopy,
		}, false)
		return
	}
	if !wasWriter && stillCanWrite {
		hub.enqueuePeerMessage(peer, CollabWireMessage{
			Type: "collab:upgrade", Event: "collab:upgrade", FileID: fileID, Reason: reason,
		}, false)
		return
	}
	if prevSnap != nextSnap {
		hub.enqueuePeerMessage(peer, CollabWireMessage{
			Type: "collab:policy_update", Event: "collab:policy_update", FileID: fileID, Reason: reason,
			Mode: cfg.Mode, WatermarkText: &wmCopy, IsCustomFilterMode: &customFilterCopy, Permissions: &permsCopy,
		}, false)
	}
}

func (hub *CollabHub) refreshPeerActorState(ctx context.Context, peer *collabSessionPeer) (vfs.AccessContext, bool) {
	currentActor := peer.snapshotActor()
	if hub.pool == nil {
		return currentActor, true
	}
	if !currentActor.IsAuthenticated || currentActor.UserID == "" {
		return currentActor, hub.isExternalShareAllowedForGuestPeer(ctx, currentActor)
	}
	var portalTypeStr, userStatus string
	if err := hub.pool.QueryRow(ctx, "SELECT portal_type, status FROM users WHERE id = $1::uuid", currentActor.UserID).Scan(&portalTypeStr, &userStatus); err != nil || userStatus != "active" {
		return currentActor, false
	}
	currentActor.PortalType = access.PortalUserType(strings.TrimSpace(portalTypeStr))
	if currentActor.SessionID != "" && !hub.isAuthSessionStillValid(ctx, currentActor.UserID, currentActor.SessionID) {
		return currentActor, false
	}
	if currentActor.APIKeyID != "" && !hub.refreshAPIKeyPeerState(ctx, &currentActor) {
		return currentActor, false
	}
	return currentActor, true
}

func (hub *CollabHub) isExternalShareAllowedForGuestPeer(ctx context.Context, actor vfs.AccessContext) bool {
	if strings.TrimSpace(actor.LinkToken) == "" {
		return true
	}
	var allowExternal bool
	if err := hub.pool.QueryRow(ctx, "SELECT allow_external_share FROM portal_settings WHERE singleton_id = 1").Scan(&allowExternal); err != nil {
		return true
	}
	return allowExternal
}

func (hub *CollabHub) isAuthSessionStillValid(ctx context.Context, userID string, sessionID string) bool {
	var isValid bool
	const sessSQL = `
SELECT EXISTS (
    SELECT 1 FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    JOIN portal_settings ps ON ps.singleton_id = 1
    WHERE s.id = $1::uuid AND s.user_id = $2::uuid
      AND s.revoked_at IS NULL AND s.expires_at > NOW()
      AND s.tenant_gen_snapshot = ps.tenant_cookie_gen
      AND s.user_gen_snapshot = u.user_cookie_gen
)`
	if err := hub.pool.QueryRow(ctx, sessSQL, sessionID, userID).Scan(&isValid); err != nil {
		return false
	}
	return isValid
}

func (hub *CollabHub) refreshAPIKeyPeerState(ctx context.Context, actor *vfs.AccessContext) bool {
	var scopes []string
	var isActive, isDevToolsLimited bool
	const keySQL = `
SELECT ak.scopes,
       (ak.is_active AND (ak.expires_at IS NULL OR ak.expires_at > NOW())),
       COALESCE((SELECT ps.limit_devtools_to_admins FROM portal_settings ps WHERE ps.singleton_id = 1), FALSE)
FROM api_keys ak WHERE ak.id = $1::uuid AND ak.user_id = $2::uuid`
	if err := hub.pool.QueryRow(ctx, keySQL, actor.APIKeyID, actor.UserID).Scan(&scopes, &isActive, &isDevToolsLimited); err != nil || !isActive {
		return false
	}
	if !access.CanUserCreateAPIKey(actor.PortalType, isDevToolsLimited) {
		return false
	}
	if !access.HasMatchingScope(scopes, access.SCOPE_FILES_READ) {
		return false
	}
	actor.IsAPIKeyReadOnly = !access.HasMatchingScope(scopes, access.SCOPE_FILES_WRITE)
	return true
}

func (hub *CollabHub) dropAndRemovePeer(peer *collabSessionPeer, reason string) {
	hub.enqueuePeerMessage(peer, CollabWireMessage{
		Type: "collab:drop", FileID: peer.fileID, Reason: reason, IsDowngradedToRO: false,
	}, true)
}

// Shutdown 关闭全部活跃协同连接。
func (hub *CollabHub) Shutdown() {
	hub.roomsMu.Lock()
	allPeers := make([]*collabSessionPeer, 0)
	for _, set := range hub.rooms {
		for peer := range set {
			allPeers = append(allPeers, peer)
		}
	}
	hub.rooms = make(map[string]map[*collabSessionPeer]struct{})
	hub.nextSeq = make(map[string]int64)
	hub.roomsMu.Unlock()
	for _, peer := range allPeers {
		peer.stopOnce.Do(func() {
			close(peer.stopCh)
		})
		peer.conn.Close()
	}
}

func (hub *CollabHub) joinRoom(peer *collabSessionPeer) {
	hub.roomsMu.Lock()
	defer hub.roomsMu.Unlock()
	set, hasSet := hub.rooms[peer.fileID]
	if !hasSet {
		set = make(map[*collabSessionPeer]struct{})
		hub.rooms[peer.fileID] = set
	}
	set[peer] = struct{}{}
}

func (hub *CollabHub) detachPeerOnly(peer *collabSessionPeer) bool {
	hub.roomsMu.Lock()
	defer hub.roomsMu.Unlock()
	set, hasSet := hub.rooms[peer.fileID]
	if !hasSet {
		return false
	}
	if _, exists := set[peer]; !exists {
		return false
	}
	delete(set, peer)
	if len(set) == 0 {
		delete(hub.rooms, peer.fileID)
		delete(hub.nextSeq, peer.fileID)
	}
	return true
}

func (hub *CollabHub) evictPeer(peer *collabSessionPeer) {
	wasRemoved := hub.detachPeerOnly(peer)
	peer.stopOnce.Do(func() {
		close(peer.stopCh)
	})
	peer.conn.Close()
	if wasRemoved {
		hub.broadcastRoster(peer.fileID)
	}
}

func (hub *CollabHub) leaveRoom(peer *collabSessionPeer) {
	hub.evictPeer(peer)
}

func (hub *CollabHub) broadcastRoster(fileID string) {
	peers := hub.snapshotFilePeers(fileID)
	if len(peers) == 0 {
		return
	}
	roster := make([]CollabPeer, 0, len(peers))
	for _, item := range peers {
		snap := item.snapshotState()
		roster = append(roster, CollabPeer{UserID: snap.actor.UserID, Label: snap.actorLabel, CanWrite: snap.canWrite})
	}
	hub.broadcastToFilePeers(fileID, nil, CollabWireMessage{Type: "collab:roster", FileID: fileID, ActiveCollaborators: roster})
}

func (hub *CollabHub) broadcastToFilePeers(fileID string, skipPeer *collabSessionPeer, msg CollabWireMessage) {
	encoded, err := json.Marshal(msg)
	if err != nil {
		return
	}
	for _, peer := range hub.snapshotFilePeers(fileID) {
		if peer == skipPeer {
			continue
		}
		hub.enqueuePeerRaw(peer, encoded, false)
	}
}

func (hub *CollabHub) broadcastSensitiveToFilePeers(ctx context.Context, fileID string, skipPeer *collabSessionPeer, msg CollabWireMessage) {
	encoded, err := json.Marshal(msg)
	if err != nil {
		return
	}
	for _, peer := range hub.snapshotFilePeers(fileID) {
		if peer == skipPeer {
			continue
		}
		if _, isAlive := hub.refreshPeerActorState(ctx, peer); !isAlive {
			hub.dropAndRemovePeer(peer, "session_revoked")
			continue
		}
		hub.enqueuePeerRaw(peer, encoded, false)
	}
}

func (hub *CollabHub) snapshotFilePeers(fileID string) []*collabSessionPeer {
	hub.roomsMu.RLock()
	defer hub.roomsMu.RUnlock()
	set := hub.rooms[fileID]
	out := make([]*collabSessionPeer, 0, len(set))
	for peer := range set {
		out = append(out, peer)
	}
	return out
}

func (hub *CollabHub) snapshotActiveFileIDs() []string {
	hub.roomsMu.RLock()
	defer hub.roomsMu.RUnlock()
	ids := make([]string, 0, len(hub.rooms))
	for fid := range hub.rooms {
		ids = append(ids, fid)
	}
	return ids
}

func fallbackPeerLabel(label string, userID string) string {
	trimmed := strings.TrimSpace(label)
	if trimmed != "" {
		return trimmed
	}
	if userID != "" {
		return userID
	}
	return "Guest Collaborator"
}
