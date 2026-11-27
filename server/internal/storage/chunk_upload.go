package storage

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/apperr"
)

const (
	MAX_CHUNK_UPLOAD_TTL                       = 24 * time.Hour
	MAX_CHUNK_FILE_BYTES                 int64 = 5 * 1024 * 1024 * 1024
	MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER int   = 12
	MAX_ACTIVE_USER_CHUNKS               int   = MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER
)

// UploadConflictStrategy 定义上传或创建同名文件时的冲突裁决策略。
type UploadConflictStrategy string

const (
	CONFLICT_DUPLICATE UploadConflictStrategy = "duplicate"
	CONFLICT_OVERWRITE UploadConflictStrategy = "overwrite"
	CONFLICT_SKIP      UploadConflictStrategy = "skip"
)

// ChunkSessionMeta 保存单个分片上传会话的上下文参数与实时偏移进度。
type ChunkSessionMeta struct {
	SessionID        string                 `json:"sessionId"`
	OwnerUserID      string                 `json:"ownerUserId"`
	QuotaScopeKey    string                 `json:"-"`
	TargetFolderID   string                 `json:"targetFolderId"`
	FileName         string                 `json:"fileName"`
	TotalSizeBytes   int64                  `json:"totalSizeBytes"`
	ReceivedBytes    int64                  `json:"receivedBytes"`
	ConflictStrategy UploadConflictStrategy `json:"conflictStrategy"`
	TempFilePath     string                 `json:"-"`
	CreatedAt        time.Time              `json:"createdAt"`
	ExpiresAt        time.Time              `json:"expiresAt"`
}

type persistedUploadPayload struct {
	QuotaScopeKey    string                 `json:"quotaScopeKey,omitempty"`
	TargetFolderID   string                 `json:"targetFolderId"`
	FileName         string                 `json:"fileName"`
	TotalSizeBytes   int64                  `json:"totalSizeBytes"`
	ReceivedBytes    int64                  `json:"receivedBytes"`
	ConflictStrategy UploadConflictStrategy `json:"conflictStrategy"`
	TempFilePath     string                 `json:"tempFilePath"`
	ExpiresAt        time.Time              `json:"expiresAt"`
}

type activeChunkSession struct {
	sessionMu   sync.Mutex
	closed      bool
	isPromoting bool
	meta        ChunkSessionMeta
}

// ChunkUploadManager 管理多并发分片上传会话，维护 O(1) 增量预留配额计数并在锁外删除过期 .part 文件。
type ChunkUploadManager struct {
	blobStore          *BlobStorage
	pool               *pgxpool.Pool
	mapMu              sync.Mutex
	dbHydrated         bool
	sessions           map[string]*activeChunkSession
	totalReserved      int64
	reservedByOwner    map[string]int64
	reservedByScope    map[string]int64
	reservedByFolder   map[string]int64
	activeCountByOwner map[string]int
	earliestExpiry     time.Time
}

// NewChunkUploadManager 创建分片上传会话管理器。
func NewChunkUploadManager(blobStore *BlobStorage) *ChunkUploadManager {
	return &ChunkUploadManager{
		blobStore:          blobStore,
		sessions:           make(map[string]*activeChunkSession),
		reservedByOwner:    make(map[string]int64),
		reservedByScope:    make(map[string]int64),
		reservedByFolder:   make(map[string]int64),
		activeCountByOwner: make(map[string]int),
	}
}

// SetDatabasePool 绑定数据库连接池，以持久化记录和清扫未完成分片上传会话。
func (mgr *ChunkUploadManager) SetDatabasePool(pool *pgxpool.Pool) {
	mgr.mapMu.Lock()
	mgr.pool = pool
	mgr.dbHydrated = false
	mgr.mapMu.Unlock()
}

// CreateSession 创建新的分片上传会话，写入数据库记录并在 tmp 目录下预建 {sessionId}.part 文件。
func (mgr *ChunkUploadManager) CreateSession(
	ownerUserID string,
	targetFolderID string,
	fileName string,
	totalSizeBytes int64,
	strategy UploadConflictStrategy,
) (ChunkSessionMeta, error) {
	return mgr.CreateScopedSession(ownerUserID, "", targetFolderID, fileName, totalSizeBytes, strategy)
}

// CreateScopedSession 创建绑定配额作用域标识的分片上传会话，并强制限制单文件上限与单主体并发会话数。
func (mgr *ChunkUploadManager) CreateScopedSession(
	ownerUserID string,
	quotaScopeKey string,
	targetFolderID string,
	fileName string,
	totalSizeBytes int64,
	strategy UploadConflictStrategy,
) (ChunkSessionMeta, error) {
	if totalSizeBytes < 0 {
		return ChunkSessionMeta{}, apperr.BadRequest("totalSizeBytes must be >= 0")
	}
	if totalSizeBytes > MAX_CHUNK_FILE_BYTES {
		return ChunkSessionMeta{}, apperr.BadRequest("totalSizeBytes exceeds maximum 5GB single-file upload limit")
	}
	sessionID, err := generateUploadSessionID()
	if err != nil {
		return ChunkSessionMeta{}, apperr.Internal("storage.CreateSession id", err)
	}
	now := time.Now().UTC()
	tempPath := filepath.Join(mgr.blobStore.TempDir(), sessionID+".part")
	meta := ChunkSessionMeta{
		SessionID: sessionID, OwnerUserID: ownerUserID, QuotaScopeKey: quotaScopeKey,
		TargetFolderID: targetFolderID, FileName: fileName, TotalSizeBytes: totalSizeBytes,
		ConflictStrategy: normalizeStrategy(strategy), TempFilePath: tempPath,
		CreatedAt: now, ExpiresAt: now.Add(MAX_CHUNK_UPLOAD_TTL),
	}
	if err := mgr.reserveSessionSlot(meta, now); err != nil {
		return ChunkSessionMeta{}, err
	}
	if err := mgr.initPartFileAndPersistRow(meta); err != nil {
		mgr.releaseReservedSlot(meta.SessionID)
		removeQuietly(tempPath)
		return ChunkSessionMeta{}, err
	}
	return meta, nil
}

func (mgr *ChunkUploadManager) initPartFileAndPersistRow(meta ChunkSessionMeta) error {
	fileHandle, err := os.OpenFile(meta.TempFilePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, FILE_PERM_MODE)
	if err != nil {
		return apperr.Internal("storage.CreateSession create part file", err)
	}
	if closeErr := fileHandle.Close(); closeErr != nil {
		return apperr.Internal("storage.CreateSession close part file", closeErr)
	}
	return mgr.insertDBSessionRow(meta)
}

func (mgr *ChunkUploadManager) insertDBSessionRow(meta ChunkSessionMeta) error {
	if mgr.pool == nil {
		return nil
	}
	rawJSON, err := json.Marshal(persistedUploadPayload{
		QuotaScopeKey: meta.QuotaScopeKey, TargetFolderID: meta.TargetFolderID, FileName: meta.FileName,
		TotalSizeBytes: meta.TotalSizeBytes, ReceivedBytes: 0, ConflictStrategy: meta.ConflictStrategy,
		TempFilePath: meta.TempFilePath, ExpiresAt: meta.ExpiresAt,
	})
	if err != nil {
		return apperr.Internal("storage.insertDBSessionRow marshal", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	const sqlText = `
INSERT INTO async_operations (owner_id, anon_session_id, op_type, status, progress, payload_json)
VALUES ($1::uuid, $2, 'chunk_upload', 'running', 0, $3::jsonb)`
	if _, execErr := mgr.pool.Exec(ctx, sqlText, meta.OwnerUserID, meta.SessionID, string(rawJSON)); execErr != nil {
		return apperr.Internal("storage.insertDBSessionRow insert", execErr)
	}
	return nil
}

func (mgr *ChunkUploadManager) reserveSessionSlot(meta ChunkSessionMeta, now time.Time) error {
	mgr.mapMu.Lock()
	mgr.hydrateActiveSessionsFromDBLocked(now)
	stalePaths := mgr.purgeExpiredCollectPathsLocked(now)
	if mgr.activeCountByOwner[meta.OwnerUserID] >= MAX_ACTIVE_UPLOAD_SESSIONS_PER_OWNER {
		mgr.mapMu.Unlock()
		removePartFilesOutsideLock(stalePaths)
		return apperr.TooManyRequests("maximum concurrent chunk upload sessions per owner exceeded")
	}
	mgr.attachSessionLocked(&activeChunkSession{meta: meta})
	mgr.mapMu.Unlock()
	removePartFilesOutsideLock(stalePaths)
	return nil
}

func (mgr *ChunkUploadManager) releaseReservedSlot(sessionID string) {
	mgr.mapMu.Lock()
	mgr.detachSessionLocked(sessionID)
	mgr.mapMu.Unlock()
}

func (mgr *ChunkUploadManager) attachSessionLocked(holder *activeChunkSession) {
	if prevHolder, exists := mgr.sessions[holder.meta.SessionID]; exists {
		mgr.subSessionAccountingLocked(prevHolder.meta)
	}
	mgr.sessions[holder.meta.SessionID] = holder
	mgr.addSessionAccountingLocked(holder.meta)
}

func (mgr *ChunkUploadManager) detachSessionLocked(sessionID string) (string, bool) {
	holder, exists := mgr.sessions[sessionID]
	if !exists {
		return "", false
	}
	delete(mgr.sessions, sessionID)
	mgr.subSessionAccountingLocked(holder.meta)
	return holder.meta.TempFilePath, true
}

func (mgr *ChunkUploadManager) addSessionAccountingLocked(meta ChunkSessionMeta) {
	size := max(int64(0), meta.TotalSizeBytes)
	mgr.totalReserved += size
	if meta.OwnerUserID != "" {
		mgr.reservedByOwner[meta.OwnerUserID] += size
		mgr.activeCountByOwner[meta.OwnerUserID]++
	}
	if meta.QuotaScopeKey != "" {
		mgr.reservedByScope[meta.QuotaScopeKey] += size
	} else if meta.TargetFolderID != "" {
		mgr.reservedByFolder[meta.TargetFolderID] += size
	}
	if mgr.earliestExpiry.IsZero() || meta.ExpiresAt.Before(mgr.earliestExpiry) {
		mgr.earliestExpiry = meta.ExpiresAt
	}
}

func (mgr *ChunkUploadManager) subSessionAccountingLocked(meta ChunkSessionMeta) {
	size := max(int64(0), meta.TotalSizeBytes)
	mgr.totalReserved = subtractClampInt64(mgr.totalReserved, size)
	if meta.OwnerUserID != "" {
		decrementInt64MapEntry(mgr.reservedByOwner, meta.OwnerUserID, size)
		remainingCount := mgr.activeCountByOwner[meta.OwnerUserID] - 1
		if remainingCount <= 0 {
			delete(mgr.activeCountByOwner, meta.OwnerUserID)
		} else {
			mgr.activeCountByOwner[meta.OwnerUserID] = remainingCount
		}
	}
	if meta.QuotaScopeKey != "" {
		decrementInt64MapEntry(mgr.reservedByScope, meta.QuotaScopeKey, size)
	} else if meta.TargetFolderID != "" {
		decrementInt64MapEntry(mgr.reservedByFolder, meta.TargetFolderID, size)
	}
	if len(mgr.sessions) == 0 {
		mgr.earliestExpiry = time.Time{}
	}
}

func subtractClampInt64(currentVal int64, deltaVal int64) int64 {
	if currentVal <= deltaVal {
		return 0
	}
	return currentVal - deltaVal
}

func decrementInt64MapEntry(bucketMap map[string]int64, mapKey string, deltaVal int64) {
	nextVal := bucketMap[mapKey] - deltaVal
	if nextVal <= 0 {
		delete(bucketMap, mapKey)
		return
	}
	bucketMap[mapKey] = nextVal
}

func (mgr *ChunkUploadManager) purgeExpiredCollectPathsLocked(now time.Time) []string {
	if len(mgr.sessions) == 0 || (!mgr.earliestExpiry.IsZero() && !now.After(mgr.earliestExpiry)) {
		return nil
	}
	var stalePaths []string
	var nextEarliest time.Time
	for sessionID, holder := range mgr.sessions {
		if now.After(holder.meta.ExpiresAt) {
			if tempPath, removed := mgr.detachSessionLocked(sessionID); removed && tempPath != "" {
				stalePaths = append(stalePaths, tempPath)
			}
			continue
		}
		if nextEarliest.IsZero() || holder.meta.ExpiresAt.Before(nextEarliest) {
			nextEarliest = holder.meta.ExpiresAt
		}
	}
	mgr.earliestExpiry = nextEarliest
	return stalePaths
}

func removePartFilesOutsideLock(filePaths []string) {
	for _, filePath := range filePaths {
		if strings.TrimSpace(filePath) != "" {
			removeQuietly(filePath)
		}
	}
}

func (mgr *ChunkUploadManager) hydrateActiveSessionsFromDBLocked(now time.Time) {
	if mgr.pool == nil || mgr.dbHydrated {
		return
	}
	mgr.dbHydrated = true
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	const sqlText = `
SELECT anon_session_id, COALESCE(owner_id::text, ''), created_at, payload_json
FROM async_operations WHERE op_type = 'chunk_upload'`
	rows, err := mgr.pool.Query(ctx, sqlText)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		mgr.scanHydratedSessionRowLocked(rows, now)
	}
}

func (mgr *ChunkUploadManager) scanHydratedSessionRowLocked(rows interface{ Scan(dest ...any) error }, now time.Time) {
	var sessionID, ownerID string
	var createdAt time.Time
	var rawPayload []byte
	var parsed persistedUploadPayload
	if rows.Scan(&sessionID, &ownerID, &createdAt, &rawPayload) != nil || sessionID == "" {
		return
	}
	if _, exists := mgr.sessions[sessionID]; exists || json.Unmarshal(rawPayload, &parsed) != nil {
		return
	}
	if now.After(parsed.ExpiresAt) {
		return
	}
	mgr.attachSessionLocked(&activeChunkSession{meta: ChunkSessionMeta{
		SessionID: sessionID, OwnerUserID: ownerID, QuotaScopeKey: parsed.QuotaScopeKey,
		TargetFolderID: parsed.TargetFolderID, FileName: parsed.FileName, TotalSizeBytes: parsed.TotalSizeBytes,
		ReceivedBytes: parsed.ReceivedBytes, ConflictStrategy: normalizeStrategy(parsed.ConflictStrategy),
		TempFilePath: parsed.TempFilePath, CreatedAt: createdAt, ExpiresAt: parsed.ExpiresAt,
	}})
}

// ActiveReservedBytesTotal O(1) 返回当前全门户所有活跃未完成分片上传会话预留的总声明字节数。
func (mgr *ChunkUploadManager) ActiveReservedBytesTotal() int64 {
	now := time.Now().UTC()
	mgr.mapMu.Lock()
	mgr.hydrateActiveSessionsFromDBLocked(now)
	stalePaths := mgr.purgeExpiredCollectPathsLocked(now)
	totalBytes := mgr.totalReserved
	mgr.mapMu.Unlock()
	removePartFilesOutsideLock(stalePaths)
	return totalBytes
}

// ActiveReservedBytesForScope O(1) 返回指定配额作用域（如房间或个人分区）下活跃未完成会话预留的总字节数。
func (mgr *ChunkUploadManager) ActiveReservedBytesForScope(quotaScopeKey string, targetFolderID string) int64 {
	now := time.Now().UTC()
	mgr.mapMu.Lock()
	mgr.hydrateActiveSessionsFromDBLocked(now)
	stalePaths := mgr.purgeExpiredCollectPathsLocked(now)
	var reservedBytes int64
	if quotaScopeKey != "" {
		reservedBytes += mgr.reservedByScope[quotaScopeKey]
	}
	if targetFolderID != "" {
		reservedBytes += mgr.reservedByFolder[targetFolderID]
	}
	mgr.mapMu.Unlock()
	removePartFilesOutsideLock(stalePaths)
	return reservedBytes
}

// ActiveReservedBytesByOwner O(1) 返回指定主体当前所有活跃未完成会话预留的总字节数。
func (mgr *ChunkUploadManager) ActiveReservedBytesByOwner(ownerUserID string) int64 {
	now := time.Now().UTC()
	mgr.mapMu.Lock()
	mgr.hydrateActiveSessionsFromDBLocked(now)
	stalePaths := mgr.purgeExpiredCollectPathsLocked(now)
	reservedBytes := mgr.reservedByOwner[ownerUserID]
	mgr.mapMu.Unlock()
	removePartFilesOutsideLock(stalePaths)
	return reservedBytes
}

// AppendChunk 按严格连续偏移向分片会话追加数据块，防止并发乱序覆盖或超出声明体积。
func (mgr *ChunkUploadManager) AppendChunk(
	sessionID string,
	callerUserID string,
	expectedOffset int64,
	chunkReader io.Reader,
) (ChunkSessionMeta, error) {
	holder, err := mgr.lookupOwnedSession(sessionID, callerUserID)
	if err != nil {
		return ChunkSessionMeta{}, err
	}
	holder.sessionMu.Lock()
	defer holder.sessionMu.Unlock()

	if holder.closed || holder.isPromoting {
		return ChunkSessionMeta{}, apperr.NotFound("upload session not found")
	}
	if time.Now().UTC().After(holder.meta.ExpiresAt) {
		mgr.evictLockedSessionResources(sessionID, holder)
		return ChunkSessionMeta{}, apperr.NotFound("upload session not found or expired")
	}
	if holder.meta.ReceivedBytes != expectedOffset {
		return ChunkSessionMeta{}, apperr.Conflict(fmt.Sprintf("chunk offset mismatch: expected %d, got %d", holder.meta.ReceivedBytes, expectedOffset))
	}
	written, err := appendBytesToPartFile(holder.meta.TempFilePath, expectedOffset, holder.meta.TotalSizeBytes-holder.meta.ReceivedBytes, chunkReader)
	if err != nil {
		return ChunkSessionMeta{}, err
	}
	holder.meta.ReceivedBytes += written
	mgr.syncDBSessionProgress(holder.meta)
	return holder.meta, nil
}

func (mgr *ChunkUploadManager) syncDBSessionProgress(meta ChunkSessionMeta) {
	if mgr.pool == nil {
		return
	}
	rawJSON, err := json.Marshal(persistedUploadPayload{
		QuotaScopeKey: meta.QuotaScopeKey, TargetFolderID: meta.TargetFolderID, FileName: meta.FileName,
		TotalSizeBytes: meta.TotalSizeBytes, ReceivedBytes: meta.ReceivedBytes,
		ConflictStrategy: meta.ConflictStrategy, TempFilePath: meta.TempFilePath, ExpiresAt: meta.ExpiresAt,
	})
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	const updSQL = `UPDATE async_operations SET payload_json = $1::jsonb, updated_at = NOW() WHERE op_type = 'chunk_upload' AND anon_session_id = $2`
	if _, execErr := mgr.pool.Exec(ctx, updSQL, string(rawJSON), meta.SessionID); execErr != nil {
		slog.Warn("update chunk_upload session progress failed", "sessionId", meta.SessionID, "err", execErr)
	}
}

func appendBytesToPartFile(partPath string, expectedOffset int64, remainingQuota int64, chunkReader io.Reader) (int64, error) {
	fileHandle, err := os.OpenFile(partPath, os.O_WRONLY, FILE_PERM_MODE)
	if err != nil {
		return 0, apperr.Internal("storage.appendBytesToPartFile open", err)
	}
	if _, seekErr := fileHandle.Seek(expectedOffset, io.SeekStart); seekErr != nil {
		if closeErr := fileHandle.Close(); closeErr != nil {
			slog.Warn("close part file after seek failure", "err", closeErr)
		}
		return 0, apperr.Internal("storage.appendBytesToPartFile seek", seekErr)
	}
	limited := io.LimitReader(chunkReader, remainingQuota+1)
	written, copyErr := io.Copy(fileHandle, limited)
	if copyErr != nil || written > remainingQuota {
		rollbackPartFileToOffset(fileHandle, partPath, expectedOffset)
		if copyErr != nil {
			var maxBytesErr *http.MaxBytesError
			if errors.As(copyErr, &maxBytesErr) {
				return 0, apperr.BadRequest("uploaded chunk exceeds maximum 64MB single-patch limit")
			}
			return 0, apperr.Internal("storage.appendBytesToPartFile copy", copyErr)
		}
		return 0, apperr.BadRequest("uploaded chunk bytes exceed declared totalSizeBytes")
	}
	if closeErr := fileHandle.Close(); closeErr != nil {
		if truncErr := os.Truncate(partPath, expectedOffset); truncErr != nil {
			slog.Warn("truncate part file on close error failed", "err", truncErr)
		}
		return 0, apperr.Internal("storage.appendBytesToPartFile close", closeErr)
	}
	return written, nil
}

func rollbackPartFileToOffset(fileHandle *os.File, partPath string, expectedOffset int64) {
	truncErr := fileHandle.Truncate(expectedOffset)
	if closeErr := fileHandle.Close(); closeErr != nil {
		slog.Warn("close part file during rollback failed", "err", closeErr)
	}
	if truncErr != nil {
		if fallbackErr := os.Truncate(partPath, expectedOffset); fallbackErr != nil {
			slog.Warn("fallback os.Truncate part file failed", "err", fallbackErr)
		}
	}
}

// FinalizeSession 校验全部字节接收完毕，计算完整 SHA-256 并晋升至内容寻址对象池，同时移除上传会话记录。
func (mgr *ChunkUploadManager) FinalizeSession(sessionID string, callerUserID string) (ChunkSessionMeta, StoredBlob, error) {
	meta, stored, unpin, err := mgr.FinalizeSessionPinned(sessionID, callerUserID)
	if err != nil {
		return ChunkSessionMeta{}, StoredBlob{}, err
	}
	unpin()
	return meta, stored, nil
}

// FinalizeSessionPinned 完成分片晋升并保留 in-flight 引用护栏直至写库事务结束；未传齐时保留会话与 .part 供断点续传。
func (mgr *ChunkUploadManager) FinalizeSessionPinned(sessionID string, callerUserID string) (ChunkSessionMeta, StoredBlob, func(), error) {
	holder, err := mgr.lookupOwnedSession(sessionID, callerUserID)
	if err != nil {
		return ChunkSessionMeta{}, StoredBlob{}, nil, err
	}
	holder.sessionMu.Lock()
	defer holder.sessionMu.Unlock()

	if holder.closed || holder.isPromoting {
		return ChunkSessionMeta{}, StoredBlob{}, nil, apperr.NotFound("upload session not found")
	}
	if time.Now().UTC().After(holder.meta.ExpiresAt) {
		mgr.evictLockedSessionResources(sessionID, holder)
		return ChunkSessionMeta{}, StoredBlob{}, nil, apperr.NotFound("upload session not found or expired")
	}
	if holder.meta.ReceivedBytes != holder.meta.TotalSizeBytes {
		return ChunkSessionMeta{}, StoredBlob{}, nil, apperr.BadRequest("cannot finalize incomplete upload session")
	}
	return mgr.promoteCompletedLockedSession(sessionID, holder)
}

func (mgr *ChunkUploadManager) promoteCompletedLockedSession(
	sessionID string,
	holder *activeChunkSession,
) (ChunkSessionMeta, StoredBlob, func(), error) {
	mgr.setSessionPromotingFlag(holder, true)
	sumHex, err := computeFileSHA256(holder.meta.TempFilePath)
	if err != nil {
		mgr.cleanupFailedPromotionSession(sessionID, holder)
		return ChunkSessionMeta{}, StoredBlob{}, nil, apperr.Internal("storage.FinalizeSession hash", err)
	}
	stored, unpin, err := mgr.blobStore.PromoteTempFilePinned(holder.meta.TempFilePath, sumHex, holder.meta.ReceivedBytes)
	if err != nil {
		mgr.cleanupFailedPromotionSession(sessionID, holder)
		return ChunkSessionMeta{}, StoredBlob{}, nil, apperr.Internal("storage.FinalizeSession promote", err)
	}
	holder.closed = true
	mgr.setSessionPromotingFlag(holder, false)
	mgr.evictSessionPointer(sessionID, holder)
	mgr.deleteDBSessionRow(sessionID)
	return holder.meta, stored, unpin, nil
}

func (mgr *ChunkUploadManager) setSessionPromotingFlag(holder *activeChunkSession, flag bool) {
	mgr.mapMu.Lock()
	holder.isPromoting = flag
	mgr.mapMu.Unlock()
}

func (mgr *ChunkUploadManager) cleanupFailedPromotionSession(sessionID string, holder *activeChunkSession) {
	holder.closed = true
	mgr.setSessionPromotingFlag(holder, false)
	mgr.evictSessionPointer(sessionID, holder)
	mgr.deleteDBSessionRow(sessionID)
	removeQuietly(holder.meta.TempFilePath)
}

// ResetInMemorySessions 在整库恢复后清空内存中缓存的未完成分片上传会话，并在释放 mapMu 后移除孤儿 .part 文件。
func (mgr *ChunkUploadManager) ResetInMemorySessions() {
	mgr.mapMu.Lock()
	stalePaths := make([]string, 0, len(mgr.sessions))
	for _, holder := range mgr.sessions {
		if holder.meta.TempFilePath != "" {
			stalePaths = append(stalePaths, holder.meta.TempFilePath)
		}
	}
	mgr.dbHydrated = false
	mgr.sessions = make(map[string]*activeChunkSession)
	mgr.totalReserved = 0
	mgr.reservedByOwner = make(map[string]int64)
	mgr.reservedByScope = make(map[string]int64)
	mgr.reservedByFolder = make(map[string]int64)
	mgr.activeCountByOwner = make(map[string]int)
	mgr.earliestExpiry = time.Time{}
	mgr.mapMu.Unlock()
	removePartFilesOutsideLock(stalePaths)
}

// AbortSession 主动取消上传会话（仅创建者本人可取消），删除数据库会话记录并清理 {sessionId}.part 文件。
func (mgr *ChunkUploadManager) AbortSession(sessionID string, callerUserID string) error {
	holder, err := mgr.lookupOwnedSession(sessionID, callerUserID)
	if err != nil {
		return err
	}
	holder.sessionMu.Lock()
	defer holder.sessionMu.Unlock()
	if holder.closed || holder.isPromoting {
		return apperr.NotFound("upload session not found")
	}
	mgr.evictLockedSessionResources(sessionID, holder)
	return nil
}

func (mgr *ChunkUploadManager) deleteDBSessionRow(sessionID string) {
	if mgr.pool == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := mgr.pool.Exec(ctx, "DELETE FROM async_operations WHERE op_type = 'chunk_upload' AND anon_session_id = $1", sessionID); err != nil {
		slog.Warn("delete chunk_upload row failed", "sessionId", sessionID, "err", err)
	}
}

// CleanupExpiredUploadParts 扫描清理数据库过期上传会话记录及 tmp/*.part 孤儿临时文件。
func (mgr *ChunkUploadManager) CleanupExpiredUploadParts(ctx context.Context, maxAge time.Duration) (int, error) {
	now := time.Now().UTC()
	cutoff := now.Add(-maxAge)
	cleanedCount := mgr.evictExpiredMemoryAndDBSessions(ctx, now, cutoff)
	diskCleaned, err := mgr.sweepOrphanPartFilesOnDisk(ctx, cutoff)
	return cleanedCount + diskCleaned, err
}

func (mgr *ChunkUploadManager) evictExpiredMemoryAndDBSessions(ctx context.Context, now time.Time, cutoff time.Time) int {
	var stalePaths []string
	mgr.mapMu.Lock()
	for sessionID, holder := range mgr.sessions {
		if holder.isPromoting {
			continue
		}
		if now.After(holder.meta.ExpiresAt) || holder.meta.CreatedAt.Before(cutoff) {
			if tempPath, removed := mgr.detachSessionLocked(sessionID); removed && tempPath != "" {
				stalePaths = append(stalePaths, tempPath)
			}
		}
	}
	mgr.mapMu.Unlock()
	removePartFilesOutsideLock(stalePaths)
	removed := len(stalePaths)
	if mgr.pool == nil {
		return removed
	}
	return removed + mgr.deleteExpiredDBUploadRows(ctx, cutoff)
}

func (mgr *ChunkUploadManager) deleteExpiredDBUploadRows(ctx context.Context, cutoff time.Time) int {
	rows, err := mgr.pool.Query(ctx, "DELETE FROM async_operations WHERE op_type = 'chunk_upload' AND created_at < $1 RETURNING payload_json", cutoff)
	if err != nil {
		return 0
	}
	defer rows.Close()
	removed := 0
	for rows.Next() {
		var rawPayload []byte
		var parsed persistedUploadPayload
		if rows.Scan(&rawPayload) == nil && json.Unmarshal(rawPayload, &parsed) == nil && parsed.TempFilePath != "" {
			if !mgr.isPartPathActiveInMemory(parsed.TempFilePath) {
				removeQuietly(parsed.TempFilePath)
				removed++
			}
		}
	}
	return removed
}

func (mgr *ChunkUploadManager) sweepOrphanPartFilesOnDisk(ctx context.Context, cutoff time.Time) (int, error) {
	activePaths := mgr.collectActivePartFilePaths(ctx)
	entries, err := os.ReadDir(mgr.blobStore.TempDir())
	if os.IsNotExist(err) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("storage.CleanupExpiredUploadParts readdir: %w", err)
	}
	removed := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".part") || strings.HasPrefix(entry.Name(), "stream-") {
			continue
		}
		fullPath := filepath.Join(mgr.blobStore.TempDir(), entry.Name())
		info, infoErr := entry.Info()
		if infoErr != nil || !info.ModTime().Before(cutoff) || activePaths[fullPath] {
			continue
		}
		if mgr.isPartPathActiveInMemory(fullPath) {
			continue
		}
		removeQuietly(fullPath)
		removed++
	}
	return removed, nil
}

func (mgr *ChunkUploadManager) isPartPathActiveInMemory(candidatePath string) bool {
	mgr.mapMu.Lock()
	defer mgr.mapMu.Unlock()
	for _, holder := range mgr.sessions {
		if holder.meta.TempFilePath == candidatePath {
			return true
		}
	}
	return false
}

func (mgr *ChunkUploadManager) collectActivePartFilePaths(ctx context.Context) map[string]bool {
	paths := make(map[string]bool)
	mgr.mapMu.Lock()
	for _, holder := range mgr.sessions {
		paths[holder.meta.TempFilePath] = true
	}
	mgr.mapMu.Unlock()
	if mgr.pool == nil {
		return paths
	}
	rows, err := mgr.pool.Query(ctx, "SELECT payload_json FROM async_operations WHERE op_type = 'chunk_upload'")
	if err != nil {
		return paths
	}
	defer rows.Close()
	for rows.Next() {
		var rawPayload []byte
		var parsed persistedUploadPayload
		if rows.Scan(&rawPayload) == nil && json.Unmarshal(rawPayload, &parsed) == nil && parsed.TempFilePath != "" {
			paths[parsed.TempFilePath] = true
		}
	}
	return paths
}

func (mgr *ChunkUploadManager) lookupOwnedSession(sessionID string, callerUserID string) (*activeChunkSession, error) {
	mgr.mapMu.Lock()
	holder, isFound := mgr.sessions[sessionID]
	if !isFound {
		loaded, loadErr := mgr.loadSessionFromDBLocked(sessionID)
		if loadErr != nil {
			mgr.mapMu.Unlock()
			return nil, loadErr
		}
		holder = loaded
	}
	mgr.mapMu.Unlock()
	if time.Now().UTC().After(holder.meta.ExpiresAt) {
		mgr.purgeExpiredSessionHolder(sessionID, holder)
		return nil, apperr.NotFound("upload session not found or expired")
	}
	if holder.meta.OwnerUserID != callerUserID {
		return nil, apperr.Forbidden("upload session belongs to another user")
	}
	return holder, nil
}

func (mgr *ChunkUploadManager) purgeExpiredSessionHolder(sessionID string, holder *activeChunkSession) {
	holder.sessionMu.Lock()
	defer holder.sessionMu.Unlock()
	if holder.closed {
		return
	}
	mgr.evictLockedSessionResources(sessionID, holder)
}

func (mgr *ChunkUploadManager) evictLockedSessionResources(sessionID string, holder *activeChunkSession) {
	holder.closed = true
	mgr.evictSessionPointer(sessionID, holder)
	mgr.deleteDBSessionRow(sessionID)
	removeQuietly(holder.meta.TempFilePath)
}

func (mgr *ChunkUploadManager) evictSessionPointer(sessionID string, holder *activeChunkSession) {
	mgr.mapMu.Lock()
	if current, exists := mgr.sessions[sessionID]; exists && current == holder {
		mgr.detachSessionLocked(sessionID)
	}
	mgr.mapMu.Unlock()
}

func (mgr *ChunkUploadManager) loadSessionFromDBLocked(sessionID string) (*activeChunkSession, error) {
	if mgr.pool == nil {
		return nil, apperr.NotFound("upload session not found")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var ownerID string
	var createdAt time.Time
	var rawPayload []byte
	const sqlText = `
SELECT COALESCE(owner_id::text, ''), created_at, payload_json
FROM async_operations WHERE op_type = 'chunk_upload' AND anon_session_id = $1 LIMIT 1`
	if err := mgr.pool.QueryRow(ctx, sqlText, sessionID).Scan(&ownerID, &createdAt, &rawPayload); err != nil {
		return nil, apperr.NotFound("upload session not found")
	}
	var parsed persistedUploadPayload
	if err := json.Unmarshal(rawPayload, &parsed); err != nil {
		return nil, apperr.NotFound("corrupted upload session payload")
	}
	holder := &activeChunkSession{meta: ChunkSessionMeta{
		SessionID: sessionID, OwnerUserID: ownerID, QuotaScopeKey: parsed.QuotaScopeKey,
		TargetFolderID: parsed.TargetFolderID, FileName: parsed.FileName,
		TotalSizeBytes: parsed.TotalSizeBytes, ReceivedBytes: parsed.ReceivedBytes,
		ConflictStrategy: normalizeStrategy(parsed.ConflictStrategy), TempFilePath: parsed.TempFilePath,
		CreatedAt: createdAt, ExpiresAt: parsed.ExpiresAt,
	}}
	mgr.attachSessionLocked(holder)
	return holder, nil
}

func computeFileSHA256(filePath string) (string, error) {
	handle, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer func() {
		if closeErr := handle.Close(); closeErr != nil {
			slog.Warn("close part file after sha256 failed", "err", closeErr)
		}
	}()
	hasher := sha256.New()
	if _, err := io.Copy(hasher, handle); err != nil {
		return "", err
	}
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

func generateUploadSessionID() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func normalizeStrategy(raw UploadConflictStrategy) UploadConflictStrategy {
	switch raw {
	case CONFLICT_OVERWRITE, CONFLICT_SKIP:
		return raw
	default:
		return CONFLICT_DUPLICATE
	}
}
