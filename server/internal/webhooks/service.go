package webhooks

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/security"
)

const (
	SIGNATURE_HEADER_NAME          = "X-DocSpace-Signature-256"
	SIGNATURE_TS_HEADER_NAME       = "X-DocSpace-Signature-256-Ts"
	EVENT_HEADER_NAME              = "X-DocSpace-Event"
	TIMESTAMP_HEADER_NAME          = "X-DocSpace-Timestamp"
	DELIVERY_HEADER_NAME           = "X-DocSpace-Delivery"
	REDACTED_SIGNATURE_VALUE       = "sha256=***"
	REDACTED_TS_SIGNATURE_SUFFIX   = "v1=***"
	WEBHOOK_HTTP_TIMEOUT           = 10 * time.Second
	WEBHOOK_SEM_ACQUIRE_TIMEOUT    = 15 * time.Second
	WEBHOOK_DB_CHECK_TIMEOUT       = 5 * time.Second
	WEBHOOK_SHUTDOWN_DRAIN_TIMEOUT = 10 * time.Second
	WEBHOOK_MAX_REDIRECTS          = 2
	DEFAULT_WEBHOOK_CONCURRENCY    = 16
	DEFAULT_WEBHOOK_QUEUE_CAPACITY = 512
	DEFAULT_WEBHOOK_WORKER_COUNT   = 4
	MAX_RESP_SNIPPET_LEN           = 2048
)

// WebhookRecord 表示单条门户级 Webhook 订阅配置。
type WebhookRecord struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	PayloadURL  string    `json:"payloadUrl"`
	SecretKey   string    `json:"-"`
	HasSecret   bool      `json:"hasSecret"`
	IsSSLVerify bool      `json:"isSslVerify"`
	IsEnabled   bool      `json:"isEnabled"`
	Triggers    []string  `json:"triggers"`
	CreatedBy   string    `json:"createdBy"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// DeliveryRecord 表示一次 Webhook 实际投递或重放的审计日志。
type DeliveryRecord struct {
	ID             int64          `json:"id"`
	WebhookID      string         `json:"webhookId"`
	TriggerName    string         `json:"triggerName"`
	RequestHeaders map[string]any `json:"requestHeaders"`
	RequestBody    map[string]any `json:"requestBody"`
	ResponseStatus int            `json:"responseStatus"`
	ResponseBody   string         `json:"responseBody"`
	DurationMs     int            `json:"durationMs"`
	CreatedAt      time.Time      `json:"createdAt"`
}

// CreateWebhookInput 定义创建门户 Webhook 的入参。
type CreateWebhookInput struct {
	Name        string   `json:"name"`
	PayloadURL  string   `json:"payloadUrl"`
	SecretKey   string   `json:"secretKey"`
	IsSSLVerify bool     `json:"isSslVerify"`
	Triggers    []string `json:"triggers"`
}

// UpdateWebhookInput 定义编辑更新门户 Webhook 的可选入参（支持空串或掩码保留原密钥）。
type UpdateWebhookInput struct {
	Name        string   `json:"name"`
	Title       string   `json:"title"`
	PayloadURL  string   `json:"payloadUrl"`
	SecretKey   string   `json:"secretKey"`
	IsSSLVerify *bool    `json:"isSslVerify,omitempty"`
	IsEnabled   *bool    `json:"isEnabled,omitempty"`
	Triggers    []string `json:"triggers,omitempty"`
}

type queuedWebhookEvent struct {
	epoch       uint64
	triggerName string
	payload     map[string]any
}

// Service 管理门户 Webhooks CRUD、公共防 SSRF 出口校验、有界异步队列 Worker 池、并发独立超时签名投递与日志重放。
type Service struct {
	pool               *pgxpool.Pool
	allowLoopbackTests bool
	deliverySem        chan struct{}
	eventQueue         chan queuedWebhookEvent
	stopCh             chan struct{}
	stopOnce           sync.Once
	isClosed           atomic.Bool
	restoreEpoch       atomic.Uint64
	workerWg           sync.WaitGroup
	inflightMu         sync.Mutex
	inflightCancels    map[string]map[uint64]context.CancelFunc
	nextInflightSeq    uint64
}

// NewService 创建 Webhook 领域服务实例并启动固定容量有界事件队列与后台 Worker 池。
func NewService(pool *pgxpool.Pool, allowLoopbackForTests bool) *Service {
	svc := &Service{
		pool:               pool,
		allowLoopbackTests: allowLoopbackForTests,
		deliverySem:        make(chan struct{}, DEFAULT_WEBHOOK_CONCURRENCY),
		eventQueue:         make(chan queuedWebhookEvent, DEFAULT_WEBHOOK_QUEUE_CAPACITY),
		stopCh:             make(chan struct{}),
		inflightCancels:    make(map[string]map[uint64]context.CancelFunc),
	}
	for i := 0; i < DEFAULT_WEBHOOK_WORKER_COUNT; i++ {
		svc.workerWg.Add(1)
		go svc.runEventQueueWorker()
	}
	return svc
}

// EnqueueEvent 将业务事件非阻塞推入固定容量有界队列，队列已满或服务已关闭时非阻塞丢弃并打印告警日志。
func (svc *Service) EnqueueEvent(triggerName string, payload map[string]any) bool {
	if svc == nil || svc.isClosed.Load() {
		slog.Warn("webhook service closed, dropping event", "trigger", triggerName)
		return false
	}
	payloadCopy := make(map[string]any, len(payload))
	for key, val := range payload {
		payloadCopy[key] = val
	}
	curEpoch := svc.restoreEpoch.Load()
	select {
	case svc.eventQueue <- queuedWebhookEvent{epoch: curEpoch, triggerName: triggerName, payload: payloadCopy}:
		return true
	default:
		slog.Warn("webhook event queue full, dropping event", "trigger", triggerName, "capacity", cap(svc.eventQueue))
		return false
	}
}

// RestoreEpoch 返回当前 Webhook 服务恢复世代号。
func (svc *Service) RestoreEpoch() uint64 {
	if svc == nil {
		return 0
	}
	return svc.restoreEpoch.Load()
}

// DrainAndResetOnRestore 在整库恢复窗口推进世代号、排空恢复前积压队列事件并立即取消所有在途外发请求与跨代写库。
func (svc *Service) DrainAndResetOnRestore() int {
	if svc == nil {
		return 0
	}
	svc.restoreEpoch.Add(1)
	drained := 0
	for {
		select {
		case <-svc.eventQueue:
			drained++
		default:
			svc.cancelAllInflightDeliveries()
			return drained
		}
	}
}

func (svc *Service) cancelAllInflightDeliveries() {
	svc.inflightMu.Lock()
	var cancels []context.CancelFunc
	for hookID, bucket := range svc.inflightCancels {
		for _, cancelFn := range bucket {
			if cancelFn != nil {
				cancels = append(cancels, cancelFn)
			}
		}
		delete(svc.inflightCancels, hookID)
	}
	svc.inflightMu.Unlock()
	for _, cancelFn := range cancels {
		cancelFn()
	}
}

// Shutdown 平滑停止后台 Webhook 队列 Worker 池并排空或超时收敛已在途的事件任务。
func (svc *Service) Shutdown() {
	if svc == nil {
		return
	}
	svc.stopOnce.Do(func() {
		svc.isClosed.Store(true)
		close(svc.stopCh)
	})
	svc.workerWg.Wait()
}

func (svc *Service) runEventQueueWorker() {
	defer svc.workerWg.Done()
	for {
		select {
		case job := <-svc.eventQueue:
			svc.executeQueuedWebhookJob(context.Background(), job)
		case <-svc.stopCh:
			svc.drainRemainingQueueOnStop()
			return
		}
	}
}

func (svc *Service) drainRemainingQueueOnStop() {
	drainCtx, cancelDrain := context.WithTimeout(context.Background(), WEBHOOK_SHUTDOWN_DRAIN_TIMEOUT)
	defer cancelDrain()
	for {
		select {
		case job := <-svc.eventQueue:
			if drainCtx.Err() != nil {
				return
			}
			svc.executeQueuedWebhookJob(drainCtx, job)
		default:
			return
		}
	}
}

func (svc *Service) executeQueuedWebhookJob(ctx context.Context, job queuedWebhookEvent) {
	if svc.pool == nil || job.epoch != svc.restoreEpoch.Load() {
		return
	}
	if _, err := svc.dispatchEventWithEpoch(ctx, svc.deliverySem, job.epoch, job.triggerName, job.payload); err != nil {
		slog.Warn("async queued webhook dispatch failed", "trigger", job.triggerName, "err", err)
	}
}

func (svc *Service) registerInflightCancel(webhookID string, cancelFn context.CancelFunc) uint64 {
	cleanID := strings.TrimSpace(webhookID)
	svc.inflightMu.Lock()
	defer svc.inflightMu.Unlock()
	if svc.inflightCancels == nil {
		svc.inflightCancels = make(map[string]map[uint64]context.CancelFunc)
	}
	svc.nextInflightSeq++
	seq := svc.nextInflightSeq
	bucket, exists := svc.inflightCancels[cleanID]
	if !exists {
		bucket = make(map[uint64]context.CancelFunc)
		svc.inflightCancels[cleanID] = bucket
	}
	bucket[seq] = cancelFn
	return seq
}

func (svc *Service) unregisterInflightCancel(webhookID string, seq uint64) {
	cleanID := strings.TrimSpace(webhookID)
	svc.inflightMu.Lock()
	defer svc.inflightMu.Unlock()
	bucket, exists := svc.inflightCancels[cleanID]
	if !exists {
		return
	}
	delete(bucket, seq)
	if len(bucket) == 0 {
		delete(svc.inflightCancels, cleanID)
	}
}

// CancelInflightDeliveries 立即取消指定 webhookID 当前全部在途外发请求。
func (svc *Service) CancelInflightDeliveries(webhookID string) {
	cleanID := strings.TrimSpace(webhookID)
	if cleanID == "" {
		return
	}
	svc.inflightMu.Lock()
	bucket, exists := svc.inflightCancels[cleanID]
	if exists {
		delete(svc.inflightCancels, cleanID)
	}
	cancels := make([]context.CancelFunc, 0, len(bucket))
	for _, fn := range bucket {
		cancels = append(cancels, fn)
	}
	svc.inflightMu.Unlock()

	for _, fn := range cancels {
		if fn != nil {
			fn()
		}
	}
}

// CreateWebhook 校验管理员身份与目标 URL 防 SSRF 合法性后注册 Webhook。
func (svc *Service) CreateWebhook(
	ctx context.Context,
	callerUserID string,
	callerType access.PortalUserType,
	input CreateWebhookInput,
) (WebhookRecord, error) {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return WebhookRecord{}, apperr.Forbidden("only portal owner or admin can manage webhooks")
	}
	cleanName := strings.TrimSpace(input.Name)
	cleanURL := strings.TrimSpace(input.PayloadURL)
	if cleanName == "" || cleanURL == "" {
		return WebhookRecord{}, apperr.BadRequest("webhook name and payloadUrl are required")
	}
	if err := svc.ValidatePayloadURL(cleanURL); err != nil {
		return WebhookRecord{}, err
	}
	triggers := normalizeTriggers(input.Triggers)
	rec := WebhookRecord{
		Name: cleanName, PayloadURL: cleanURL, SecretKey: input.SecretKey,
		HasSecret: input.SecretKey != "", IsSSLVerify: input.IsSSLVerify,
		IsEnabled: true, Triggers: triggers, CreatedBy: callerUserID,
	}
	const sqlText = `
INSERT INTO webhooks (name, payload_url, secret_key, is_ssl_verify, is_enabled, triggers, created_by)
VALUES ($1, $2, $3, $4, TRUE, $5, $6::uuid)
RETURNING id::text, created_at, updated_at`
	if err := svc.pool.QueryRow(ctx, sqlText, cleanName, cleanURL, input.SecretKey, input.IsSSLVerify, triggers, callerUserID).Scan(
		&rec.ID, &rec.CreatedAt, &rec.UpdatedAt,
	); err != nil {
		return WebhookRecord{}, apperr.Internal("webhooks.CreateWebhook insert", err)
	}
	return rec, nil
}

// ListWebhooks 返回门户全部已配置的 Webhook 列表。
func (svc *Service) ListWebhooks(ctx context.Context, callerType access.PortalUserType) ([]WebhookRecord, error) {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return nil, apperr.Forbidden("only portal owner or admin can list webhooks")
	}
	rows, err := svc.pool.Query(ctx, `
SELECT id::text, name, payload_url, secret_key <> '', is_ssl_verify, is_enabled, triggers, created_by::text, created_at, updated_at
FROM webhooks ORDER BY created_at DESC`)
	if err != nil {
		return nil, apperr.Internal("webhooks.ListWebhooks query", err)
	}
	defer rows.Close()

	hooks := make([]WebhookRecord, 0)
	for rows.Next() {
		var item WebhookRecord
		if err := rows.Scan(
			&item.ID, &item.Name, &item.PayloadURL, &item.HasSecret, &item.IsSSLVerify,
			&item.IsEnabled, &item.Triggers, &item.CreatedBy, &item.CreatedAt, &item.UpdatedAt,
		); err != nil {
			return nil, apperr.Internal("webhooks.ListWebhooks scan", err)
		}
		hooks = append(hooks, item)
	}
	return hooks, rows.Err()
}

// SetWebhookEnabled 启用或停用指定 Webhook；停用时立即取消该订阅所有在途请求。
func (svc *Service) SetWebhookEnabled(
	ctx context.Context,
	callerType access.PortalUserType,
	webhookID string,
	isEnabled bool,
) error {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return apperr.Forbidden("only portal owner or admin can update webhooks")
	}
	if !isEnabled {
		svc.CancelInflightDeliveries(webhookID)
	}
	cmdTag, err := svc.pool.Exec(ctx,
		"UPDATE webhooks SET is_enabled = $1, updated_at = NOW() WHERE id = $2::uuid",
		isEnabled, webhookID,
	)
	if err != nil {
		return apperr.Internal("webhooks.SetWebhookEnabled exec", err)
	}
	if cmdTag.RowsAffected() == 0 {
		return apperr.NotFound("webhook not found")
	}
	if !isEnabled {
		svc.CancelInflightDeliveries(webhookID)
	}
	return nil
}

// UpdateWebhook 更新 Webhook 名称、地址、签名密钥（留空或掩码保留原值）、触发器及启停状态。
func (svc *Service) UpdateWebhook(
	ctx context.Context,
	callerType access.PortalUserType,
	webhookID string,
	input UpdateWebhookInput,
) (WebhookRecord, error) {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return WebhookRecord{}, apperr.Forbidden("only portal owner or admin can update webhooks")
	}
	cleanURL := strings.TrimSpace(input.PayloadURL)
	if cleanURL != "" {
		if err := svc.ValidatePayloadURL(cleanURL); err != nil {
			return WebhookRecord{}, err
		}
	}
	var existingSecret string
	if err := svc.pool.QueryRow(ctx, "SELECT COALESCE(secret_key, '') FROM webhooks WHERE id = $1::uuid", webhookID).Scan(&existingSecret); err != nil {
		return WebhookRecord{}, apperr.NotFound("webhook not found")
	}
	cleanName := strings.TrimSpace(input.Name)
	if cleanName == "" {
		cleanName = strings.TrimSpace(input.Title)
	}
	cleanSecret := sanitizeWebhookSecretUpdate(input.SecretKey, existingSecret)
	var cleanTriggers []string
	if len(input.Triggers) > 0 {
		cleanTriggers = normalizeTriggers(input.Triggers)
	}
	if input.IsEnabled != nil && !*input.IsEnabled {
		svc.CancelInflightDeliveries(webhookID)
	}
	rec, err := svc.persistWebhookPatchRow(ctx, webhookID, cleanName, cleanURL, cleanSecret, input.IsSSLVerify, input.IsEnabled, cleanTriggers)
	if err != nil {
		return WebhookRecord{}, err
	}
	if !rec.IsEnabled {
		svc.CancelInflightDeliveries(webhookID)
	}
	return rec, nil
}

func (svc *Service) persistWebhookPatchRow(
	ctx context.Context,
	webhookID string,
	cleanName string,
	cleanURL string,
	cleanSecret string,
	isSSLVerify *bool,
	isEnabled *bool,
	cleanTriggers []string,
) (WebhookRecord, error) {
	const sqlText = `
UPDATE webhooks
SET name = COALESCE(NULLIF($1, ''), name),
    payload_url = COALESCE(NULLIF($2, ''), payload_url),
    secret_key = CASE WHEN $3 <> '' THEN $3 ELSE secret_key END,
    is_ssl_verify = COALESCE($4, is_ssl_verify),
    is_enabled = COALESCE($5, is_enabled),
    triggers = CASE WHEN array_length($6::text[], 1) > 0 THEN $6::text[] ELSE triggers END,
    updated_at = NOW()
WHERE id = $7::uuid
RETURNING id::text, name, payload_url, secret_key <> '', is_ssl_verify, is_enabled, triggers, created_by::text, created_at, updated_at`
	var rec WebhookRecord
	if err := svc.pool.QueryRow(ctx, sqlText,
		cleanName, cleanURL, cleanSecret, isSSLVerify, isEnabled, cleanTriggers, webhookID,
	).Scan(
		&rec.ID, &rec.Name, &rec.PayloadURL, &rec.HasSecret, &rec.IsSSLVerify,
		&rec.IsEnabled, &rec.Triggers, &rec.CreatedBy, &rec.CreatedAt, &rec.UpdatedAt,
	); err != nil {
		return WebhookRecord{}, apperr.NotFound("webhook not found")
	}
	return rec, nil
}

func sanitizeWebhookSecretUpdate(rawInput string, existingSecret string) string {
	trimmed := strings.TrimSpace(rawInput)
	if trimmed == "" || strings.Contains(trimmed, "••••") || isUniformWebhookMask(trimmed) {
		return ""
	}
	existingMask := maskWebhookSecret(existingSecret)
	if existingMask != "" && trimmed == existingMask {
		return ""
	}
	return trimmed
}

func isUniformWebhookMask(val string) bool {
	allStars := true
	allBullets := true
	for _, ch := range val {
		if ch != '*' {
			allStars = false
		}
		if ch != '•' && ch != '·' {
			allBullets = false
		}
	}
	return allStars || allBullets
}

func maskWebhookSecret(secret string) string {
	clean := strings.TrimSpace(secret)
	if clean == "" {
		return ""
	}
	if len(clean) <= 6 {
		return "••••"
	}
	return clean[:3] + "••••" + clean[len(clean)-4:]
}

// UpdateWebhookState 更新 Webhook 地址、启用状态或触发器列表；当停用时立即中断在途请求。
func (svc *Service) UpdateWebhookState(
	ctx context.Context,
	callerType access.PortalUserType,
	webhookID string,
	payloadURL string,
	isEnabled *bool,
	triggers []string,
) error {
	_, err := svc.UpdateWebhook(ctx, callerType, webhookID, UpdateWebhookInput{
		PayloadURL: payloadURL,
		IsEnabled:  isEnabled,
		Triggers:   triggers,
	})
	return err
}

// DeleteWebhook 删除指定 Webhook 配置并立即取消所有在途投递请求。
func (svc *Service) DeleteWebhook(ctx context.Context, callerType access.PortalUserType, webhookID string) error {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return apperr.Forbidden("only portal owner or admin can delete webhooks")
	}
	svc.CancelInflightDeliveries(webhookID)
	cmdTag, err := svc.pool.Exec(ctx, "DELETE FROM webhooks WHERE id = $1::uuid", webhookID)
	if err != nil {
		return apperr.Internal("webhooks.DeleteWebhook exec", err)
	}
	if cmdTag.RowsAffected() == 0 {
		return apperr.NotFound("webhook not found")
	}
	svc.CancelInflightDeliveries(webhookID)
	return nil
}

// PingWebhook 校验管理员身份及 Webhook 启用状态后立即投递一次带签名的 webhook.ping 探测事件（受信号量槽位控制）。
func (svc *Service) PingWebhook(ctx context.Context, callerType access.PortalUserType, webhookID string) (DeliveryRecord, error) {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return DeliveryRecord{}, apperr.Forbidden("only portal owner or admin can ping webhooks")
	}
	var hook WebhookRecord
	const sqlText = `SELECT id::text, name, payload_url, secret_key, is_ssl_verify, is_enabled FROM webhooks WHERE id = $1::uuid`
	if err := svc.pool.QueryRow(ctx, sqlText, webhookID).Scan(
		&hook.ID, &hook.Name, &hook.PayloadURL, &hook.SecretKey, &hook.IsSSLVerify, &hook.IsEnabled,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return DeliveryRecord{}, apperr.NotFound("webhook not found")
		}
		return DeliveryRecord{}, apperr.Internal("webhooks.PingWebhook query", err)
	}
	if !hook.IsEnabled {
		return DeliveryRecord{}, apperr.Conflict("cannot ping a disabled webhook")
	}
	pingPayload := map[string]any{
		"event":     "webhook.ping",
		"webhookId": hook.ID,
		"name":      hook.Name,
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	}
	return svc.deliverTrackedDirectBounded(ctx, hook, "webhook.ping", pingPayload)
}

// ValidatePayloadURL 委托公共防 SSRF 组件校验目标 Webhook URL 安全性。
func (svc *Service) ValidatePayloadURL(rawURL string) error {
	return validateWebhookURLViaSecurity(rawURL, svc.allowLoopbackTests)
}

// ValidateTargetURLAgainstSSRF 校验目标 URL 必须是 http/https 且解析出的所有 IP 不得落入私网/回环/CGNAT/NAT64/多播网段。
func ValidateTargetURLAgainstSSRF(rawURL string) error {
	return validateWebhookURLViaSecurity(rawURL, false)
}

func validateWebhookURLViaSecurity(rawURL string, allowLoopback bool) error {
	return security.ValidateSafeOutboundURLWithOptions(rawURL, allowLoopback, true)
}

// DispatchEvent 向所有启用且匹配 triggerName 的 Webhook 并发独立超时发送签名事件载荷并落库投递日志。
func (svc *Service) DispatchEvent(ctx context.Context, triggerName string, payload map[string]any) ([]DeliveryRecord, error) {
	return svc.DispatchEventWithSemaphore(ctx, svc.deliverySem, triggerName, payload)
}

// DispatchEventWithSemaphore 按单个 (webhook, event) 获取有界信号量并分配独立 10s 超时并发投递。
func (svc *Service) DispatchEventWithSemaphore(
	ctx context.Context,
	sem chan struct{},
	triggerName string,
	payload map[string]any,
) ([]DeliveryRecord, error) {
	return svc.dispatchEventWithEpoch(ctx, sem, svc.restoreEpoch.Load(), triggerName, payload)
}

func (svc *Service) dispatchEventWithEpoch(
	ctx context.Context,
	sem chan struct{},
	expectedEpoch uint64,
	triggerName string,
	payload map[string]any,
) ([]DeliveryRecord, error) {
	if svc.restoreEpoch.Load() != expectedEpoch {
		return []DeliveryRecord{}, nil
	}
	effectiveSem := sem
	if effectiveSem == nil {
		effectiveSem = svc.deliverySem
	}
	hooks, err := svc.loadMatchingEnabledHooks(ctx, triggerName)
	if err != nil || len(hooks) == 0 || svc.restoreEpoch.Load() != expectedEpoch {
		return []DeliveryRecord{}, err
	}
	bodyBytes, payloadCopy, marshalErr := marshalWebhookPayloadSnapshot(payload)
	if marshalErr != nil {
		return nil, marshalErr
	}
	var mu sync.Mutex
	var waitGrp sync.WaitGroup
	deliveries := make([]DeliveryRecord, 0, len(hooks))
	for _, hookItem := range hooks {
		waitGrp.Add(1)
		go func(targetHook WebhookRecord) {
			defer waitGrp.Done()
			rec, delivered := svc.dispatchSingleHookBounded(ctx, effectiveSem, expectedEpoch, targetHook, triggerName, payloadCopy, bodyBytes)
			if delivered {
				mu.Lock()
				deliveries = append(deliveries, rec)
				mu.Unlock()
			}
		}(hookItem)
	}
	waitGrp.Wait()
	return deliveries, nil
}

func marshalWebhookPayloadSnapshot(payload map[string]any) ([]byte, map[string]any, error) {
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, nil, apperr.Internal("webhooks.DispatchEvent marshal payload", err)
	}
	var snapshot map[string]any
	if unmarshalErr := json.Unmarshal(bodyBytes, &snapshot); unmarshalErr != nil {
		snapshot = map[string]any{}
	}
	return bodyBytes, snapshot, nil
}

func (svc *Service) dispatchSingleHookBounded(
	parentCtx context.Context,
	sem chan struct{},
	expectedEpoch uint64,
	initialHook WebhookRecord,
	triggerName string,
	payloadSnapshot map[string]any,
	bodyBytes []byte,
) (DeliveryRecord, bool) {
	if !acquireDeliverySlot(parentCtx, sem) {
		slog.Warn("webhook concurrency semaphore saturated, skipping hook", "hookId", initialHook.ID, "trigger", triggerName)
		return DeliveryRecord{}, false
	}
	defer releaseDeliverySlot(sem)
	if svc.restoreEpoch.Load() != expectedEpoch {
		return DeliveryRecord{}, false
	}

	hookCtx, cancelHook := context.WithTimeout(parentCtx, WEBHOOK_HTTP_TIMEOUT)
	flightSeq := svc.registerInflightCancel(initialHook.ID, cancelHook)
	defer func() {
		svc.unregisterInflightCancel(initialHook.ID, flightSeq)
		cancelHook()
	}()
	freshHook, isStillEligible := svc.recheckWebhookBeforeSend(hookCtx, initialHook.ID, triggerName)
	if !isStillEligible || hookCtx.Err() != nil || svc.restoreEpoch.Load() != expectedEpoch {
		return DeliveryRecord{}, false
	}
	rec, sendErr := svc.deliverPreparedHook(hookCtx, expectedEpoch, freshHook, triggerName, payloadSnapshot, bodyBytes)
	if svc.restoreEpoch.Load() != expectedEpoch {
		return DeliveryRecord{}, false
	}
	if sendErr != nil {
		slog.Warn("webhook delivery recorded with transport error", "hookId", freshHook.ID, "err", sendErr)
	}
	return rec, true
}

func acquireDeliverySlot(parentCtx context.Context, sem chan struct{}) bool {
	if sem == nil {
		return true
	}
	waitCtx, cancelWait := context.WithTimeout(parentCtx, WEBHOOK_SEM_ACQUIRE_TIMEOUT)
	defer cancelWait()
	select {
	case sem <- struct{}{}:
		return true
	case <-waitCtx.Done():
		return false
	}
}

func releaseDeliverySlot(sem chan struct{}) {
	if sem != nil {
		<-sem
	}
}

func (svc *Service) recheckWebhookBeforeSend(ctx context.Context, webhookID string, triggerName string) (WebhookRecord, bool) {
	checkCtx, cancelCheck := context.WithTimeout(ctx, WEBHOOK_DB_CHECK_TIMEOUT)
	defer cancelCheck()
	var fresh WebhookRecord
	const sqlText = `
SELECT id::text, name, payload_url, secret_key, is_ssl_verify, is_enabled, triggers
FROM webhooks WHERE id = $1::uuid`
	if err := svc.pool.QueryRow(checkCtx, sqlText, webhookID).Scan(
		&fresh.ID, &fresh.Name, &fresh.PayloadURL, &fresh.SecretKey, &fresh.IsSSLVerify, &fresh.IsEnabled, &fresh.Triggers,
	); err != nil || !fresh.IsEnabled {
		return WebhookRecord{}, false
	}
	if triggerName != "webhook.ping" && !matchesTrigger(fresh.Triggers, triggerName) {
		return WebhookRecord{}, false
	}
	return fresh, true
}

// ReplayDelivery 校验目标 Webhook 当前启用状态与事件订阅匹配后，重新生成唯一投递 ID 与当前时间戳重算签名并重放。
func (svc *Service) ReplayDelivery(ctx context.Context, callerType access.PortalUserType, deliveryID int64) (DeliveryRecord, error) {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return DeliveryRecord{}, apperr.Forbidden("only portal owner or admin can replay webhook deliveries")
	}
	var hook WebhookRecord
	var triggerName string
	var bodyRaw []byte
	const sqlText = `
SELECT wd.trigger_name, wd.request_body, w.id::text, w.name, w.payload_url, w.secret_key, w.is_ssl_verify, w.is_enabled, w.triggers
FROM webhook_deliveries wd
JOIN webhooks w ON w.id = wd.webhook_id
WHERE wd.id = $1`
	if err := svc.pool.QueryRow(ctx, sqlText, deliveryID).Scan(
		&triggerName, &bodyRaw, &hook.ID, &hook.Name, &hook.PayloadURL, &hook.SecretKey, &hook.IsSSLVerify, &hook.IsEnabled, &hook.Triggers,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return DeliveryRecord{}, apperr.NotFound("webhook delivery log not found")
		}
		return DeliveryRecord{}, apperr.Internal("webhooks.ReplayDelivery query", err)
	}
	if !hook.IsEnabled {
		return DeliveryRecord{}, apperr.Conflict("cannot replay delivery for a disabled webhook")
	}
	if !matchesTrigger(hook.Triggers, triggerName) {
		return DeliveryRecord{}, apperr.Conflict("webhook is no longer subscribed to event: " + triggerName)
	}
	var bodyMap map[string]any
	if err := json.Unmarshal(bodyRaw, &bodyMap); err != nil {
		return DeliveryRecord{}, apperr.Internal("webhooks.ReplayDelivery unmarshal body", err)
	}
	return svc.deliverTrackedDirectBounded(ctx, hook, triggerName, bodyMap)
}

func (svc *Service) deliverTrackedDirectBounded(
	ctx context.Context,
	hook WebhookRecord,
	triggerName string,
	payload map[string]any,
) (DeliveryRecord, error) {
	if !acquireDeliverySlot(ctx, svc.deliverySem) {
		return DeliveryRecord{}, apperr.Conflict("webhook delivery concurrency limit reached")
	}
	defer releaseDeliverySlot(svc.deliverySem)

	bodyBytes, payloadCopy, err := marshalWebhookPayloadSnapshot(payload)
	if err != nil {
		return DeliveryRecord{}, err
	}
	startEpoch := svc.restoreEpoch.Load()
	hookCtx, cancelHook := context.WithTimeout(ctx, WEBHOOK_HTTP_TIMEOUT)
	flightSeq := svc.registerInflightCancel(hook.ID, cancelHook)
	defer func() {
		svc.unregisterInflightCancel(hook.ID, flightSeq)
		cancelHook()
	}()
	freshHook, isStillEligible := svc.recheckWebhookBeforeSend(hookCtx, hook.ID, triggerName)
	if !isStillEligible || svc.restoreEpoch.Load() != startEpoch {
		return DeliveryRecord{}, apperr.Conflict("webhook has been disabled or unsubscribed from event")
	}
	rec, sendErr := svc.deliverPreparedHook(hookCtx, startEpoch, freshHook, triggerName, payloadCopy, bodyBytes)
	if svc.restoreEpoch.Load() != startEpoch {
		return DeliveryRecord{}, apperr.Conflict("webhook delivery aborted due to snapshot restore")
	}
	if sendErr != nil {
		slog.Warn("direct webhook delivery returned transport error", "hookId", freshHook.ID, "trigger", triggerName, "err", sendErr)
	}
	return rec, nil
}

// ListDeliveries 查询指定 Webhook 的最近投递历史流水。
func (svc *Service) ListDeliveries(ctx context.Context, callerType access.PortalUserType, webhookID string) ([]DeliveryRecord, error) {
	if !access.ResolvePortalCapabilities(callerType).CanManagePortal {
		return nil, apperr.Forbidden("only portal owner or admin can view webhook deliveries")
	}
	rows, err := svc.pool.Query(ctx, `
SELECT id, webhook_id::text, trigger_name, request_headers, request_body, response_status, response_body, duration_ms, created_at
FROM webhook_deliveries WHERE webhook_id = $1::uuid ORDER BY created_at DESC LIMIT 50`, webhookID)
	if err != nil {
		return nil, apperr.Internal("webhooks.ListDeliveries query", err)
	}
	defer rows.Close()

	list := make([]DeliveryRecord, 0)
	for rows.Next() {
		rec, scanErr := scanDeliveryRow(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, rec)
	}
	return list, rows.Err()
}

func scanDeliveryRow(rows pgx.Rows) (DeliveryRecord, error) {
	var rec DeliveryRecord
	var hdrBytes, bodyBytes []byte
	if err := rows.Scan(
		&rec.ID, &rec.WebhookID, &rec.TriggerName, &hdrBytes, &bodyBytes,
		&rec.ResponseStatus, &rec.ResponseBody, &rec.DurationMs, &rec.CreatedAt,
	); err != nil {
		return DeliveryRecord{}, apperr.Internal("webhooks.scanDeliveryRow scan", err)
	}
	if err := json.Unmarshal(hdrBytes, &rec.RequestHeaders); err != nil {
		rec.RequestHeaders = map[string]any{}
	} else {
		rec.RequestHeaders = RedactWebhookHeadersMap(rec.RequestHeaders)
	}
	if err := json.Unmarshal(bodyBytes, &rec.RequestBody); err != nil {
		rec.RequestBody = map[string]any{}
	}
	return rec, nil
}

func (svc *Service) loadMatchingEnabledHooks(ctx context.Context, triggerName string) ([]WebhookRecord, error) {
	queryCtx, cancelQuery := context.WithTimeout(ctx, WEBHOOK_DB_CHECK_TIMEOUT)
	defer cancelQuery()
	rows, err := svc.pool.Query(queryCtx, `
SELECT id::text, name, payload_url, secret_key, is_ssl_verify, triggers
FROM webhooks WHERE is_enabled = TRUE`)
	if err != nil {
		return nil, apperr.Internal("webhooks.loadMatchingEnabledHooks query", err)
	}
	defer rows.Close()

	matched := make([]WebhookRecord, 0)
	for rows.Next() {
		var hook WebhookRecord
		if err := rows.Scan(&hook.ID, &hook.Name, &hook.PayloadURL, &hook.SecretKey, &hook.IsSSLVerify, &hook.Triggers); err != nil {
			return nil, apperr.Internal("webhooks.loadMatchingEnabledHooks scan", err)
		}
		if matchesTrigger(hook.Triggers, triggerName) {
			matched = append(matched, hook)
		}
	}
	return matched, rows.Err()
}

func (svc *Service) deliverPreparedHook(
	reqCtx context.Context,
	expectedEpoch uint64,
	hook WebhookRecord,
	triggerName string,
	payload map[string]any,
	bodyBytes []byte,
) (DeliveryRecord, error) {
	if svc.restoreEpoch.Load() != expectedEpoch {
		return DeliveryRecord{}, apperr.Conflict("webhook delivery aborted due to snapshot restore")
	}
	timestampStr := strconv.FormatInt(time.Now().UTC().Unix(), 10)
	deliveryUUID, idErr := generateWebhookDeliveryUUID()
	if idErr != nil {
		return DeliveryRecord{}, apperr.Internal("webhooks.deliverPreparedHook generate delivery id", idErr)
	}
	wireHeaders := buildSignedHeaders(triggerName, hook.SecretKey, timestampStr, deliveryUUID, bodyBytes)
	statusCode, respSnippet, durationMs, sendErr := executeWebhookHTTPPost(reqCtx, hook, wireHeaders, bodyBytes, svc.allowLoopbackTests)
	if svc.restoreEpoch.Load() != expectedEpoch {
		return DeliveryRecord{}, apperr.Conflict("webhook delivery aborted due to snapshot restore")
	}
	if sendErr != nil && respSnippet == "" {
		respSnippet = sendErr.Error()
	}
	rec := DeliveryRecord{
		WebhookID: hook.ID, TriggerName: triggerName, RequestHeaders: RedactWebhookHeadersMap(wireHeaders),
		RequestBody: payload, ResponseStatus: statusCode, ResponseBody: respSnippet, DurationMs: durationMs,
	}
	return svc.persistWebhookDeliveryRecord(rec, bodyBytes, sendErr)
}

func (svc *Service) persistWebhookDeliveryRecord(rec DeliveryRecord, bodyBytes []byte, sendErr error) (DeliveryRecord, error) {
	hdrJSON, marshalErr := json.Marshal(rec.RequestHeaders)
	if marshalErr != nil {
		hdrJSON = []byte("{}")
	}
	persistCtx, cancelPersist := context.WithTimeout(context.Background(), WEBHOOK_DB_CHECK_TIMEOUT)
	defer cancelPersist()
	const insertSQL = `
INSERT INTO webhook_deliveries (webhook_id, trigger_name, request_headers, request_body, response_status, response_body, duration_ms)
SELECT $1::uuid, $2, $3::jsonb, $4::jsonb, $5, $6, $7
WHERE EXISTS (SELECT 1 FROM webhooks WHERE id = $1::uuid)
RETURNING id, created_at`
	if dbErr := svc.pool.QueryRow(persistCtx, insertSQL,
		rec.WebhookID, rec.TriggerName, string(hdrJSON), string(bodyBytes), rec.ResponseStatus, rec.ResponseBody, rec.DurationMs,
	).Scan(&rec.ID, &rec.CreatedAt); dbErr != nil {
		if errors.Is(dbErr, pgx.ErrNoRows) {
			return rec, sendErr
		}
		return rec, apperr.Internal("webhooks.deliverPreparedHook insert log", dbErr)
	}
	return rec, sendErr
}

func buildSignedHeaders(
	triggerName string,
	secretKey string,
	timestampStr string,
	deliveryID string,
	bodyBytes []byte,
) map[string]any {
	headers := map[string]any{
		"Content-Type":        "application/json",
		EVENT_HEADER_NAME:     triggerName,
		TIMESTAMP_HEADER_NAME: timestampStr,
		DELIVERY_HEADER_NAME:  deliveryID,
	}
	if secretKey != "" {
		headers[SIGNATURE_HEADER_NAME] = ComputeHMACSignature256(secretKey, bodyBytes)
		headers[SIGNATURE_TS_HEADER_NAME] = ComputeTimestampHMACSignature256(secretKey, timestampStr, bodyBytes)
	}
	return headers
}

func generateWebhookDeliveryUUID() (string, error) {
	var rawBytes [16]byte
	if _, err := rand.Read(rawBytes[:]); err != nil {
		return "", err
	}
	rawBytes[6] = (rawBytes[6] & 0x0f) | 0x40
	rawBytes[8] = (rawBytes[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		rawBytes[0:4], rawBytes[4:6], rawBytes[6:8], rawBytes[8:10], rawBytes[10:16],
	), nil
}

// ComputeTimestampHMACSignature256 按 t=<ts>,v1=<hex_hmac_sha256(secret, ts+"."+body)> 计算时间戳绑定防重放签名。
func ComputeTimestampHMACSignature256(secretKey string, timestampStr string, bodyBytes []byte) string {
	mac := hmac.New(sha256.New, []byte(secretKey))
	mac.Write([]byte(timestampStr))
	mac.Write([]byte("."))
	mac.Write(bodyBytes)
	return "t=" + timestampStr + ",v1=" + hex.EncodeToString(mac.Sum(nil))
}

// ComputeDeliveryHMACSignature256 按 timestamp + "." + deliveryID + "." + body 计算防重放 HMAC-SHA256 签名。
func ComputeDeliveryHMACSignature256(secretKey string, timestampStr string, deliveryID string, bodyBytes []byte) string {
	mac := hmac.New(sha256.New, []byte(secretKey))
	mac.Write([]byte(timestampStr))
	mac.Write([]byte("."))
	mac.Write([]byte(deliveryID))
	mac.Write([]byte("."))
	mac.Write(bodyBytes)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// ComputeHMACSignature256 计算纯请求体 sha256=<hex> 摘要（供兼容已有下游使用）。
func ComputeHMACSignature256(secretKey string, bodyBytes []byte) string {
	mac := hmac.New(sha256.New, []byte(secretKey))
	mac.Write(bodyBytes)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// RedactWebhookHeadersMap 返回将全部 X-DocSpace-Signature* 请求头值脱敏掩码后的新请求头映射副本。
func RedactWebhookHeadersMap(headers map[string]any) map[string]any {
	sanitized := make(map[string]any, len(headers))
	for hdrKey, hdrVal := range headers {
		lowerKey := strings.ToLower(strings.TrimSpace(hdrKey))
		if strings.HasPrefix(lowerKey, "x-docspace-signature") {
			sanitized[hdrKey] = maskSignatureHeaderValue(lowerKey, hdrVal)
			continue
		}
		sanitized[hdrKey] = hdrVal
	}
	return sanitized
}

func maskSignatureHeaderValue(lowerHeaderKey string, rawVal any) string {
	strVal, isStr := rawVal.(string)
	trimmed := strings.TrimSpace(strVal)
	if isStr && trimmed == "" {
		return ""
	}
	if lowerHeaderKey == strings.ToLower(SIGNATURE_TS_HEADER_NAME) || strings.HasPrefix(trimmed, "t=") {
		if commaIdx := strings.Index(trimmed, ",v1="); commaIdx > 0 {
			return trimmed[:commaIdx] + "," + REDACTED_TS_SIGNATURE_SUFFIX
		}
		return "t=***," + REDACTED_TS_SIGNATURE_SUFFIX
	}
	return REDACTED_SIGNATURE_VALUE
}

// RedactWebhookHeadersJSON 对 JSON 编码的投递请求头字段执行签名脱敏后重新序列化。
func RedactWebhookHeadersJSON(rawJSON []byte) string {
	if len(rawJSON) == 0 {
		return "{}"
	}
	var parsed map[string]any
	if err := json.Unmarshal(rawJSON, &parsed); err != nil {
		return "{}"
	}
	encoded, err := json.Marshal(RedactWebhookHeadersMap(parsed))
	if err != nil {
		return "{}"
	}
	return string(encoded)
}

func executeWebhookHTTPPost(
	reqCtx context.Context,
	hook WebhookRecord,
	headers map[string]any,
	bodyBytes []byte,
	allowLoopback bool,
) (int, string, int, error) {
	if err := validateWebhookURLViaSecurity(hook.PayloadURL, allowLoopback); err != nil {
		return 0, err.Error(), 0, err
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, hook.PayloadURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return 0, "", 0, err
	}
	for hdrKey, hdrVal := range headers {
		if strVal, isStr := hdrVal.(string); isStr {
			req.Header.Set(hdrKey, strVal)
		}
	}
	client := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:               WEBHOOK_HTTP_TIMEOUT,
		ResponseHeaderTimeout: WEBHOOK_HTTP_TIMEOUT,
		AllowLoopback:         allowLoopback,
		InsecureSkipVerify:    !hook.IsSSLVerify,
		MaxRedirects:          WEBHOOK_MAX_REDIRECTS,
		ExtraStripHeaders:     []string{SIGNATURE_HEADER_NAME, SIGNATURE_TS_HEADER_NAME, TIMESTAMP_HEADER_NAME, DELIVERY_HEADER_NAME},
	})
	startAt := time.Now()
	resp, doErr := client.Do(req)
	elapsedMs := int(time.Since(startAt).Milliseconds())
	if doErr != nil {
		return 0, doErr.Error(), elapsedMs, doErr
	}
	defer func() {
		if closeErr := resp.Body.Close(); closeErr != nil {
			slog.Warn("close webhook response body failed", "err", closeErr)
		}
	}()
	snippetBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, MAX_RESP_SNIPPET_LEN))
	if readErr != nil {
		return resp.StatusCode, readErr.Error(), elapsedMs, readErr
	}
	return resp.StatusCode, string(snippetBytes), elapsedMs, nil
}

func normalizeTriggers(raw []string) []string {
	if len(raw) == 0 {
		return []string{"*"}
	}
	cleaned := make([]string, 0, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(strings.ToLower(item))
		if trimmed != "" {
			cleaned = append(cleaned, trimmed)
		}
	}
	if len(cleaned) == 0 {
		return []string{"*"}
	}
	return cleaned
}

func matchesTrigger(configured []string, eventName string) bool {
	lowerEvent := strings.ToLower(strings.TrimSpace(eventName))
	for _, trig := range configured {
		if trig == "*" || trig == lowerEvent {
			return true
		}
	}
	return false
}
