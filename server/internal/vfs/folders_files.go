package vfs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/storage"
)

// CreateRoomBasicInput 定义创建六类标准协作房间的基础入参（支撑 Stage D2 房间双轨权限与分区验证，Stage D3 扩展全套工作流）。
type CreateRoomBasicInput struct {
	Title            string          `json:"title"`
	Description      string          `json:"description"`
	RoomType         access.RoomType `json:"roomType"`
	QuotaBytes       int64           `json:"quotaBytes,omitempty"`
	hasExplicitQuota bool
}

// UnmarshalJSON 解析创建房间请求体并区分未传 quotaBytes（默认继承 -2）与显式传入 quotaBytes: 0。
func (input *CreateRoomBasicInput) UnmarshalJSON(rawBytes []byte) error {
	var wire struct {
		Title       string          `json:"title"`
		Description string          `json:"description"`
		RoomType    access.RoomType `json:"roomType"`
		QuotaBytes  *int64          `json:"quotaBytes"`
	}
	if err := json.Unmarshal(rawBytes, &wire); err != nil {
		return err
	}
	input.Title = wire.Title
	input.Description = wire.Description
	input.RoomType = wire.RoomType
	if wire.QuotaBytes != nil {
		input.QuotaBytes = *wire.QuotaBytes
		input.hasExplicitQuota = true
	} else {
		input.QuotaBytes = UNLIMITED_OR_DEFAULT_QUOTA
	}
	return nil
}

func (input CreateRoomBasicInput) normalizedQuotaBytes() int64 {
	if !input.hasExplicitQuota && input.QuotaBytes == 0 {
		return UNLIMITED_OR_DEFAULT_QUOTA
	}
	return input.QuotaBytes
}

var nonOfficeMimeTypes = map[string]string{
	".txt":  "text/plain; charset=utf-8",
	".log":  "text/plain; charset=utf-8",
	".md":   "text/markdown; charset=utf-8",
	".csv":  "text/csv; charset=utf-8",
	".json": "application/json",
	".xml":  "application/xml",
	".yaml": "application/yaml",
	".yml":  "application/yaml",
	".html": "text/html; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".ts":   "text/typescript; charset=utf-8",
	".py":   "text/plain; charset=utf-8",
	".go":   "text/plain; charset=utf-8",
	".sql":  "text/plain; charset=utf-8",
	".sh":   "text/plain; charset=utf-8",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".svg":  "image/svg+xml",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
	".mp4":  "video/mp4",
	".webm": "video/webm",
	".mp3":  "audio/mpeg",
	".wav":  "audio/wav",
	".ogg":  "audio/ogg",
	".m4a":  "audio/mp4",
	".zip":  "application/zip",
	".tar":  "application/x-tar",
	".gz":   "application/gzip",
	".7z":   "application/x-7z-compressed",
	".rar":  "application/vnd.rar",
}

const folderNamingShardCount = 64

var folderNamingShards [folderNamingShardCount]sync.Mutex

func lockInProcessFolderNaming(folderID string) func() {
	cleanID := strings.ToLower(strings.TrimSpace(folderID))
	if cleanID == "" {
		return func() {}
	}
	var hashAcc uint32 = 2166136261
	for i := 0; i < len(cleanID); i++ {
		hashAcc ^= uint32(cleanID[i])
		hashAcc *= 16777619
	}
	shardIdx := hashAcc % folderNamingShardCount
	folderNamingShards[shardIdx].Lock()
	return func() {
		folderNamingShards[shardIdx].Unlock()
	}
}

func acquireFolderNamingLockInTx(ctx context.Context, tx pgx.Tx, folderID string) error {
	cleanID := strings.ToLower(strings.TrimSpace(folderID))
	if cleanID == "" || tx == nil {
		return nil
	}
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "vfs:folder_naming:"+cleanID); err != nil {
		return apperr.Internal("vfs.acquireFolderNamingLockInTx lock", err)
	}
	return nil
}

func isUniqueConstraintViolation(err error) bool {
	var pgErr *pgconn.PgError
	return err != nil && errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// CreateSubfolder 在父目录下创建子目录并维护 folder_tree 闭包树、直属计数与级联元数据继承。
func (svc *Service) CreateSubfolder(
	ctx context.Context,
	actor AccessContext,
	parentFolderID string,
	rawTitle string,
	description string,
) (FolderEntry, error) {
	cleanTitle := strings.TrimSpace(rawTitle)
	if cleanTitle == "" {
		return FolderEntry{}, apperr.BadRequest("folder title must not be empty")
	}
	unlockMem := lockInProcessFolderNaming(parentFolderID)
	defer unlockMem()
	var created FolderEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := acquireFolderNamingLockInTx(ctx, tx, parentFolderID); err != nil {
			return err
		}
		parent, err := svc.loadWritableParentForSubfolderInTx(ctx, tx, actor, parentFolderID, cleanTitle)
		if err != nil {
			return err
		}
		effCreatorID := resolveActorOrOwnerUUID(actor.UserID, parent.OwnerID)
		folder, err := insertSubfolderAndClosureInTx(ctx, tx, parent, cleanTitle, strings.TrimSpace(description), effCreatorID)
		if err != nil {
			return err
		}
		if err := inheritCascadeMetadataToEntryInTx(ctx, tx, parent.ID, "folder", folder.ID, effCreatorID); err != nil {
			return err
		}
		role, childCaps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
		if err != nil {
			return err
		}
		folder.EffectiveRole = role
		folder.Capabilities = childCaps
		created = folder
		return nil
	})
	return created, err
}

func (svc *Service) loadWritableParentForSubfolderInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	parentFolderID string,
	cleanTitle string,
) (FolderEntry, error) {
	parent, err := loadFolderByID(ctx, tx, parentFolderID, actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	if err := verifyWritableTargetFolderInTx(ctx, tx, parent); err != nil {
		return FolderEntry{}, err
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, parent, actor)
	if err != nil || !caps.CanCreateContent {
		return FolderEntry{}, apperr.Forbidden("insufficient permissions to create subfolder")
	}
	if err := validateSubfolderAllowedInParent(parent); err != nil {
		return FolderEntry{}, err
	}
	var hasDup bool
	if scanErr := tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM folders WHERE parent_id = $1::uuid AND LOWER(title) = LOWER($2))", parent.ID, cleanTitle).Scan(&hasDup); scanErr == nil && hasDup {
		return FolderEntry{}, apperr.Conflict("a folder with this name already exists in the parent directory")
	}
	return parent, nil
}

func insertSubfolderAndClosureInTx(
	ctx context.Context,
	tx pgx.Tx,
	parent FolderEntry,
	title string,
	description string,
	creatorUserID string,
) (FolderEntry, error) {
	rootRoomID := parent.RootRoomID
	if rootRoomID == "" && isRoomFolderType(parent.FolderType) {
		rootRoomID = parent.ID
	}
	const insertSQL = `
INSERT INTO folders (parent_id, folder_type, root_folder_type, root_room_id, owner_id, title, description, created_by, updated_by)
VALUES ($1::uuid, 'default', $2, NULLIF($3, '')::uuid, $4::uuid, $5, $6, $7::uuid, $7::uuid)
RETURNING id::text, created_at, updated_at`
	folder := FolderEntry{
		ParentID: parent.ID, FolderType: "default", RootFolderType: parent.RootFolderType,
		RootRoomID: rootRoomID, OwnerID: parent.OwnerID, Title: title, Description: description,
	}
	effCreatorID := resolveActorOrOwnerUUID(creatorUserID, parent.OwnerID)
	if err := tx.QueryRow(ctx, insertSQL, parent.ID, parent.RootFolderType, rootRoomID, parent.OwnerID, title, description, effCreatorID).Scan(
		&folder.ID, &folder.CreatedAt, &folder.UpdatedAt,
	); err != nil {
		if isUniqueConstraintViolation(err) {
			return FolderEntry{}, apperr.Conflict("a folder with this name already exists in the parent directory")
		}
		return FolderEntry{}, apperr.Internal("vfs.insertSubfolderAndClosureInTx insert folder", err)
	}
	const closureSQL = `
INSERT INTO folder_tree (parent_id, folder_id, level)
SELECT parent_id, $1::uuid, level + 1 FROM folder_tree WHERE folder_id = $2::uuid
UNION ALL
SELECT $1::uuid, $1::uuid, 0`
	if _, err := tx.Exec(ctx, closureSQL, folder.ID, parent.ID); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertSubfolderAndClosureInTx insert closure", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, parent.ID, 0, 1, 0); err != nil {
		return FolderEntry{}, err
	}
	return folder, nil
}

// CreateRoom 在对应虚拟分区根下创建协作房间、自动授予创建者 room_owner，并为 Public/Forms 房间预建常驻主外链。
func (svc *Service) CreateRoom(
	ctx context.Context,
	actor AccessContext,
	input CreateRoomBasicInput,
) (FolderEntry, error) {
	if !access.ResolvePortalCapabilities(actor.PortalType).CanCreateRooms {
		return FolderEntry{}, apperr.Forbidden("your portal role is not permitted to create rooms")
	}
	cleanTitle := strings.TrimSpace(input.Title)
	if cleanTitle == "" || !isRoomFolderType(string(input.RoomType)) {
		return FolderEntry{}, apperr.BadRequest("valid room title and roomType are required")
	}
	var created FolderEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		effQuota, quotaErr := resolveValidatedCreateRoomQuotaInTx(ctx, tx, actor, input)
		if quotaErr != nil {
			return quotaErr
		}
		bunchKey := resolveRoomParentBunchKey(input.RoomType)
		parentRootID, err := queryBunchFolderID(ctx, tx, bunchKey)
		if err != nil {
			return err
		}
		room, err := insertRoomFolderAndSettingsInTx(ctx, tx, parentRootID, actor.UserID, cleanTitle, strings.TrimSpace(input.Description), input.RoomType, effQuota)
		if err != nil {
			return err
		}
		if _, err := upsertSubjectGrantInTx(ctx, tx, "folder", room.ID, "user", actor.UserID, access.ROLE_ROOM_OWNER, actor.UserID); err != nil {
			return err
		}
		if err := initSpecialRoomSubfoldersInTx(ctx, tx, room, actor.UserID); err != nil {
			return err
		}
		if input.RoomType == access.ROOM_PUBLIC || input.RoomType == access.ROOM_FILLING_FORMS {
			if _, err := handlePrimaryLinkRevocation(ctx, tx, "folder", room.ID, string(input.RoomType), actor.UserID); err != nil {
				return err
			}
		}
		room.EffectiveRole = access.ROLE_ROOM_OWNER
		room.Capabilities = access.EvaluateEntryCapabilities(actor.PortalType, input.RoomType, access.ROLE_ROOM_OWNER, false, false)
		created = room
		return nil
	})
	return created, err
}

func resolveValidatedCreateRoomQuotaInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	input CreateRoomBasicInput,
) (int64, error) {
	effQuota := input.normalizedQuotaBytes()
	if err := validateQuotaValueAllowed(effQuota); err != nil {
		return 0, err
	}
	hasCustomQuota := input.hasExplicitQuota || input.QuotaBytes != 0
	if !hasCustomQuota || access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal {
		return effQuota, nil
	}
	_, defRoomQuota, err := queryPortalStorageLimits(ctx, tx)
	if err != nil {
		return 0, err
	}
	if defRoomQuota >= 0 && (effQuota == UNLIMITED_OR_DEFAULT_QUOTA || effQuota > defRoomQuota) {
		return 0, apperr.Forbidden("only portal administrators can set room quota unlimited or above portal default limit")
	}
	return effQuota, nil
}

func resolveRoomParentBunchKey(roomType access.RoomType) string {
	switch roomType {
	case access.ROOM_AI:
		return "files/aiagents/"
	default:
		return "files/virtualrooms/"
	}
}

func resolveRoomRootFolderType(roomType access.RoomType) string {
	switch roomType {
	case access.ROOM_FILLING_FORMS:
		return "forms_root"
	case access.ROOM_AI:
		return "ai_agents_root"
	default:
		return "virtual_rooms_root"
	}
}

func insertRoomFolderAndSettingsInTx(
	ctx context.Context,
	tx pgx.Tx,
	parentRootID string,
	ownerUserID string,
	title string,
	description string,
	roomType access.RoomType,
	quotaBytes int64,
) (FolderEntry, error) {
	rootType := resolveRoomRootFolderType(roomType)
	const insertSQL = `
INSERT INTO folders (parent_id, folder_type, root_folder_type, owner_id, title, description, created_by, updated_by)
VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6, $4::uuid, $4::uuid)
RETURNING id::text, created_at, updated_at`
	room := FolderEntry{
		ParentID: parentRootID, FolderType: string(roomType), RootFolderType: rootType,
		RootRoomType: string(roomType), OwnerID: ownerUserID, Title: title, Description: description,
	}
	if err := tx.QueryRow(ctx, insertSQL, parentRootID, string(roomType), rootType, ownerUserID, title, description).Scan(
		&room.ID, &room.CreatedAt, &room.UpdatedAt,
	); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertRoomFolderAndSettingsInTx insert room", err)
	}
	if _, err := tx.Exec(ctx, "UPDATE folders SET root_room_id = id WHERE id = $1::uuid", room.ID); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertRoomFolderAndSettingsInTx set root_room_id", err)
	}
	room.RootRoomID = room.ID
	const closureSQL = `
INSERT INTO folder_tree (parent_id, folder_id, level)
SELECT parent_id, $1::uuid, level + 1 FROM folder_tree WHERE folder_id = $2::uuid
UNION ALL SELECT $1::uuid, $1::uuid, 0`
	if _, err := tx.Exec(ctx, closureSQL, room.ID, parentRootID); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertRoomFolderAndSettingsInTx closure", err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO room_settings (room_id, quota_bytes) VALUES ($1::uuid, $2)", room.ID, quotaBytes); err != nil {
		return FolderEntry{}, apperr.Internal("vfs.insertRoomFolderAndSettingsInTx settings", err)
	}
	return room, nil
}

// UploadOrCreateFile 直接将字节流落盘并在目标目录下创建文件或按冲突策略（skip / duplicate / overwrite）处理。
func (svc *Service) UploadOrCreateFile(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	rawFileName string,
	strategy storage.UploadConflictStrategy,
	contentReader io.Reader,
) (FileEntry, error) {
	cleanName, ext, mimeType, compKind, err := parseAndClassifyFileName(rawFileName)
	if err != nil {
		return FileEntry{}, err
	}
	skipped, wasSkipped, maxAllowed, exceedErr, prepErr := svc.prepareDirectStreamUpload(ctx, actor, folderID, cleanName, strategy)
	if prepErr != nil || wasSkipped {
		return skipped, prepErr
	}
	boundedReader := newQuotaBoundedReader(contentReader, maxAllowed, exceedErr)
	storedBlob, unpinBlob, err := svc.blobStore.WriteStreamPinned(boundedReader)
	if err != nil {
		var appErr *apperr.AppError
		if errors.As(err, &appErr) {
			return FileEntry{}, appErr
		}
		return FileEntry{}, apperr.Internal("vfs.UploadOrCreateFile write blob", err)
	}
	created, commitErr := svc.commitStoredBlobToFolder(ctx, actor, folderID, cleanName, ext, mimeType, compKind, strategy, storedBlob)
	unpinBlob()
	if commitErr != nil || created.IsSkipped {
		svc.collectBlobsSafely(ctx, []string{storedBlob.SHA256Hex})
	}
	return created, commitErr
}

func (svc *Service) prepareDirectStreamUpload(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	cleanName string,
	strategy storage.UploadConflictStrategy,
) (FileEntry, bool, int64, error, error) {
	folder, err := loadFolderByID(ctx, svc.pool, folderID, actor.UserID)
	if err != nil {
		return FileEntry{}, false, 0, nil, err
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if err != nil || !caps.CanCreateContent {
		return FileEntry{}, false, 0, nil, apperr.Forbidden("insufficient permissions to write file in folder")
	}
	if err := verifyWritableTargetFolderPrecheck(ctx, svc.pool, folder); err != nil {
		return FileEntry{}, false, 0, nil, err
	}
	if strategy == storage.CONFLICT_SKIP {
		existing, wasSkipped, findErr := svc.trySkipExistingFileForUpload(ctx, actor, folder.ID, cleanName)
		if findErr != nil || wasSkipped {
			return existing, wasSkipped, 0, nil, findErr
		}
	}
	maxAllowed, exceedErr, limErr := svc.resolveDirectUploadStreamLimitWithReserved(ctx, svc.pool, folder)
	if limErr != nil {
		return FileEntry{}, false, 0, nil, limErr
	}
	return FileEntry{}, false, maxAllowed, exceedErr, nil
}

func (svc *Service) trySkipExistingFileForUpload(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	cleanName string,
) (FileEntry, bool, error) {
	existing, hasExisting, findErr := findFileInFolderByTitle(ctx, svc.pool, folderID, cleanName, actor.UserID)
	if findErr != nil || !hasExisting {
		return FileEntry{}, false, findErr
	}
	if role, fileCaps, accErr := svc.ResolveFileAccess(ctx, svc.pool, existing, actor); accErr == nil {
		existing.EffectiveRole = role
		existing.Capabilities = fileCaps
	}
	existing.IsSkipped = true
	return existing, true, nil
}

// CreateBlankDocument 在目标目录下快速初始化空白四组件办公文档（.docx / .xlsx / .pptx / .pdf）。
func (svc *Service) CreateBlankDocument(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	rawFileName string,
	strategy storage.UploadConflictStrategy,
) (FileEntry, error) {
	seedBytes := buildInitialBlankDocumentBytes(rawFileName)
	return svc.UploadOrCreateFile(ctx, actor, folderID, rawFileName, strategy, bytes.NewReader(seedBytes))
}

func resolveActorOrOwnerUUID(actorUserID string, fallbackOwnerID string) string {
	if trimmed := strings.TrimSpace(actorUserID); trimmed != "" {
		return trimmed
	}
	return strings.TrimSpace(fallbackOwnerID)
}

func resolveChunkSessionOwnerKey(actor AccessContext) (string, error) {
	if actor.IsAuthenticated && strings.TrimSpace(actor.UserID) != "" {
		return strings.TrimSpace(actor.UserID), nil
	}
	cleanTok := strings.TrimSpace(actor.LinkToken)
	if cleanTok == "" {
		return "", apperr.Unauthorized("chunk upload requires authenticated user or valid share link")
	}
	digest := sha256.Sum256([]byte("link:" + cleanTok))
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", digest[0:4], digest[4:6], digest[6:8], digest[8:10], digest[10:16]), nil
}

// StartChunkUpload 预检目标目录创建权限与三级配额（叠加在途分片预留容量）后，创建并发安全的分片上传会话。
func (svc *Service) StartChunkUpload(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	fileName string,
	totalSizeBytes int64,
	strategy storage.UploadConflictStrategy,
) (storage.ChunkSessionMeta, error) {
	ownerKey, err := resolveChunkSessionOwnerKey(actor)
	if err != nil {
		return storage.ChunkSessionMeta{}, err
	}
	cleanName, _, _, _, err := parseAndClassifyFileName(fileName)
	if err != nil {
		return storage.ChunkSessionMeta{}, err
	}
	var sessionMeta storage.ChunkSessionMeta
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		folder, loadErr := loadFolderByID(ctx, tx, folderID, actor.UserID)
		if loadErr != nil {
			return loadErr
		}
		if err := verifyWritableTargetFolderInTx(ctx, tx, folder); err != nil {
			return err
		}
		_, caps, accErr := svc.ResolveFolderAccess(ctx, tx, folder, actor)
		if accErr != nil || !caps.CanCreateContent {
			return apperr.Forbidden("insufficient permissions to upload to target folder")
		}
		if quotaErr := svc.precheckChunkConflictAndQuota(ctx, tx, actor, folder, cleanName, totalSizeBytes, strategy); quotaErr != nil {
			return quotaErr
		}
		createdMeta, createErr := svc.chunkMgr.CreateScopedSession(ownerKey, resolveQuotaScopeKey(folder), folderID, fileName, totalSizeBytes, strategy)
		if createErr != nil {
			return createErr
		}
		sessionMeta = createdMeta
		return nil
	})
	return sessionMeta, txErr
}

func (svc *Service) precheckChunkConflictAndQuota(
	ctx context.Context,
	querier db.Querier,
	actor AccessContext,
	folder FolderEntry,
	cleanName string,
	totalSizeBytes int64,
	strategy storage.UploadConflictStrategy,
) error {
	if totalSizeBytes < 0 {
		return apperr.BadRequest("totalSizeBytes must be >= 0")
	}
	if totalSizeBytes > storage.MAX_CHUNK_FILE_BYTES {
		return apperr.BadRequest("totalSizeBytes exceeds maximum 5GB single-file upload limit")
	}
	existing, hasExisting, err := findFileInFolderByTitle(ctx, querier, folder.ID, cleanName, actor.UserID)
	if err != nil {
		return err
	}
	if hasExisting && strategy == storage.CONFLICT_SKIP {
		return nil
	}
	if hasExisting && strategy == storage.CONFLICT_OVERWRITE {
		_, fileCaps, accErr := svc.ResolveFileAccess(ctx, querier, existing, actor)
		if accErr != nil || !fileCaps.CanEditExisting {
			return apperr.Forbidden("insufficient permissions to overwrite existing file")
		}
	}
	return svc.checkChunkQuotaWithReserved(ctx, querier, folder, totalSizeBytes)
}

func (svc *Service) checkChunkQuotaWithReserved(
	ctx context.Context,
	querier db.Querier,
	folder FolderEntry,
	totalSizeBytes int64,
) error {
	tenantQuota, defRoomQuota, err := queryPortalStorageLimits(ctx, querier)
	if err != nil {
		return err
	}
	if err := acquireFolderQuotaLocksIfTx(ctx, querier, folder, tenantQuota); err != nil {
		return err
	}
	var tenantReserved, scopeReserved int64
	if svc.chunkMgr != nil {
		tenantReserved = svc.chunkMgr.ActiveReservedBytesTotal()
		scopeReserved = svc.chunkMgr.ActiveReservedBytesForScope(resolveQuotaScopeKey(folder), folder.ID)
	}
	if err := checkTenantTotalQuota(ctx, querier, tenantQuota, totalSizeBytes+tenantReserved); err != nil {
		return err
	}
	if targetRoomID := resolveTargetRootRoomID(folder); targetRoomID != "" {
		return checkRoomQuota(ctx, querier, targetRoomID, defRoomQuota, totalSizeBytes+scopeReserved)
	}
	if folder.RootFolderType == "user_root" {
		return checkPersonalUserQuota(ctx, querier, folder.OwnerID, totalSizeBytes+scopeReserved)
	}
	return nil
}

// AppendUploadChunk 向进行中的分片会话追加一段数据流。
func (svc *Service) AppendUploadChunk(
	_ context.Context,
	actor AccessContext,
	sessionID string,
	offset int64,
	chunkReader io.Reader,
) (storage.ChunkSessionMeta, error) {
	ownerKey, err := resolveChunkSessionOwnerKey(actor)
	if err != nil {
		return storage.ChunkSessionMeta{}, err
	}
	return svc.chunkMgr.AppendChunk(sessionID, ownerKey, offset, chunkReader)
}

// CompleteChunkUpload 完成分片校验晋升并原子写入数据库文件及版本表。
func (svc *Service) CompleteChunkUpload(ctx context.Context, actor AccessContext, sessionID string) (FileEntry, error) {
	ownerKey, err := resolveChunkSessionOwnerKey(actor)
	if err != nil {
		return FileEntry{}, err
	}
	meta, storedBlob, unpinBlob, err := svc.chunkMgr.FinalizeSessionPinned(sessionID, ownerKey)
	if err != nil {
		return FileEntry{}, err
	}
	cleanName, ext, mimeType, compKind, err := parseAndClassifyFileName(meta.FileName)
	if err != nil {
		unpinBlob()
		svc.collectBlobsSafely(ctx, []string{storedBlob.SHA256Hex})
		return FileEntry{}, err
	}
	created, commitErr := svc.commitStoredBlobToFolder(ctx, actor, meta.TargetFolderID, cleanName, ext, mimeType, compKind, meta.ConflictStrategy, storedBlob)
	unpinBlob()
	if commitErr != nil || created.IsSkipped {
		svc.collectBlobsSafely(ctx, []string{storedBlob.SHA256Hex})
	}
	return created, commitErr
}

// CancelChunkUpload 校验创建者身份（支持登录用户或匿名可写外链发起者）并取消未完成的分片上传会话，清理数据库记录与 .part 文件。
func (svc *Service) CancelChunkUpload(_ context.Context, actor AccessContext, sessionID string) error {
	ownerKey, err := resolveChunkSessionOwnerKey(actor)
	if err != nil {
		return err
	}
	return svc.chunkMgr.AbortSession(strings.TrimSpace(sessionID), ownerKey)
}

func (svc *Service) commitStoredBlobToFolder(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	fileName string,
	ext string,
	mimeType string,
	compKind string,
	strategy storage.UploadConflictStrategy,
	blob storage.StoredBlob,
) (FileEntry, error) {
	unlockMem := lockInProcessFolderNaming(folderID)
	defer unlockMem()
	var result FileEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := acquireFolderNamingLockInTx(ctx, tx, folderID); err != nil {
			return err
		}
		if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, blob.SHA256Hex); err != nil {
			return err
		}
		folder, err := loadFolderByID(ctx, tx, folderID, actor.UserID)
		if err != nil {
			return err
		}
		if err := verifyWritableTargetFolderInTx(ctx, tx, folder); err != nil {
			return err
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
		if err != nil || !caps.CanCreateContent {
			return apperr.Forbidden("insufficient permissions to write file in folder")
		}
		fileOut, err := svc.resolveConflictAndWriteFileInTx(ctx, tx, folder, actor, fileName, ext, mimeType, compKind, strategy, blob)
		if err != nil {
			return err
		}
		if role, fileCaps, accErr := svc.ResolveFileAccess(ctx, tx, fileOut, actor); accErr == nil {
			fileOut.EffectiveRole = role
			fileOut.Capabilities = fileCaps
		}
		result = fileOut
		return nil
	})
	return result, err
}

func (svc *Service) resolveConflictAndWriteFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	folder FolderEntry,
	actor AccessContext,
	fileName string,
	ext string,
	mimeType string,
	compKind string,
	strategy storage.UploadConflictStrategy,
	blob storage.StoredBlob,
) (FileEntry, error) {
	existing, hasExisting, err := findFileInFolderByTitle(ctx, tx, folder.ID, fileName, actor.UserID)
	if err != nil {
		return FileEntry{}, err
	}
	if hasExisting && strategy == storage.CONFLICT_SKIP {
		existing.IsSkipped = true
		return existing, nil
	}
	if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, folder, blob.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	if hasExisting && strategy == storage.CONFLICT_OVERWRITE {
		return svc.validateAndOverwriteFileInTx(ctx, tx, actor, existing, blob)
	}
	finalTitle := fileName
	if hasExisting {
		finalTitle, err = allocateDuplicateFileName(ctx, tx, folder.ID, fileName, ext)
		if err != nil {
			return FileEntry{}, err
		}
	}
	effActorID := resolveActorOrOwnerUUID(actor.UserID, folder.OwnerID)
	created, err := svc.insertFreshFileAndFirstVersionInTx(ctx, tx, folder, effActorID, finalTitle, ext, mimeType, compKind, blob)
	if err != nil {
		return FileEntry{}, err
	}
	if err := inheritCascadeMetadataToEntryInTx(ctx, tx, folder.ID, "file", created.ID, effActorID); err != nil {
		return FileEntry{}, err
	}
	return created, nil
}

func (svc *Service) validateAndOverwriteFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	existing FileEntry,
	blob storage.StoredBlob,
) (FileEntry, error) {
	_, existingCaps, err := svc.ResolveFileAccess(ctx, tx, existing, actor)
	if err != nil || !existingCaps.CanEditExisting {
		return FileEntry{}, apperr.Forbidden("insufficient permissions to overwrite existing file")
	}
	if svc.isFileActivelyCollaborated(existing.ID) {
		return FileEntry{}, apperr.Conflict("cannot overwrite file via REST while active collaborative editing session is open")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, existing.ID, actor.UserID, existingCaps.CanManageRoom); err != nil {
		return FileEntry{}, err
	}
	return svc.overwriteExistingFileVersionInTx(ctx, tx, existing, resolveActorOrOwnerUUID(actor.UserID, existing.OwnerID), blob)
}

func (svc *Service) overwriteExistingFileVersionInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	actorUserID string,
	blob storage.StoredBlob,
) (FileEntry, error) {
	lockedFile, _, err := lockAndLoadFileInTx(ctx, tx, existing.ID, actorUserID)
	if err != nil {
		return FileEntry{}, err
	}
	var blobStore *storage.BlobStorage
	if svc != nil {
		blobStore = svc.blobStore
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, blobStore, blob.SHA256Hex); err != nil {
		return FileEntry{}, err
	}
	effActorID := resolveActorOrOwnerUUID(actorUserID, lockedFile.OwnerID)
	nextVer := lockedFile.CurrentVersion + 1
	nextGroup := lockedFile.VersionGroup + 1
	if _, err := tx.Exec(ctx, "UPDATE file_versions SET is_current = FALSE WHERE file_id = $1::uuid AND is_current = TRUE", lockedFile.ID); err != nil {
		return FileEntry{}, apperr.Internal("vfs.overwriteExistingFileVersionInTx clear old current", err)
	}
	const verSQL = `
INSERT INTO file_versions (file_id, version, version_group, is_current, blob_key, blob_sha256, size_bytes, comment, created_by)
VALUES ($1::uuid, $2, $3, TRUE, $4, $5, $6, 'Uploaded overwrite version', $7::uuid)`
	if _, err := tx.Exec(ctx, verSQL, lockedFile.ID, nextVer, nextGroup, blob.BlobKey, blob.SHA256Hex, blob.SizeBytes, effActorID); err != nil {
		return FileEntry{}, apperr.Internal("vfs.overwriteExistingFileVersionInTx insert version", err)
	}
	if err := purgeCollabOpsBeforeVersionInTx(ctx, tx, lockedFile.ID, nextVer); err != nil {
		return FileEntry{}, err
	}
	return persistOverwrittenFileRowInTx(ctx, tx, lockedFile, nextVer, nextGroup, effActorID, blob)
}

func persistOverwrittenFileRowInTx(
	ctx context.Context,
	tx pgx.Tx,
	lockedFile FileEntry,
	nextVer int,
	nextGroup int,
	effActorID string,
	blob storage.StoredBlob,
) (FileEntry, error) {
	const updSQL = `
UPDATE files SET current_version = $1, version_group = $2, size_bytes = $3, blob_key = $4, blob_sha256 = $5, updated_by = $6::uuid, updated_at = NOW()
WHERE id = $7::uuid RETURNING updated_at`
	updated := lockedFile
	updated.CurrentVersion = nextVer
	updated.VersionGroup = nextGroup
	updated.SizeBytes = blob.SizeBytes
	updated.BlobSHA256 = blob.SHA256Hex
	if err := tx.QueryRow(ctx, updSQL, nextVer, nextGroup, blob.SizeBytes, blob.BlobKey, blob.SHA256Hex, effActorID, lockedFile.ID).Scan(&updated.UpdatedAt); err != nil {
		return FileEntry{}, apperr.Internal("vfs.overwriteExistingFileVersionInTx update file", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, lockedFile.FolderID, 0, 0, blob.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	return updated, nil
}

func (svc *Service) insertFreshFileAndFirstVersionInTx(
	ctx context.Context,
	tx pgx.Tx,
	folder FolderEntry,
	actorUserID string,
	title string,
	ext string,
	mimeType string,
	compKind string,
	blob storage.StoredBlob,
) (FileEntry, error) {
	var blobStore *storage.BlobStorage
	if svc != nil {
		blobStore = svc.blobStore
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, blobStore, blob.SHA256Hex); err != nil {
		return FileEntry{}, err
	}
	effActorID := resolveActorOrOwnerUUID(actorUserID, folder.OwnerID)
	const fileSQL = `
INSERT INTO files (
    folder_id, root_folder_type, root_room_id, owner_id, title, ext, mime_type,
    component_kind, current_version, version_group, size_bytes, blob_key, blob_sha256, created_by, updated_by
) VALUES ($1::uuid, $2, NULLIF($3, '')::uuid, $4::uuid, $5, $6, $7, $8, 1, 1, $9, $10, $11, $12::uuid, $12::uuid)
RETURNING id::text, created_at, updated_at`
	entry := FileEntry{
		FolderID: folder.ID, RootFolderType: folder.RootFolderType, RootRoomID: folder.RootRoomID,
		OwnerID: folder.OwnerID, Title: title, Ext: ext, MimeType: mimeType, ComponentKind: compKind,
		CurrentVersion: 1, VersionGroup: 1, SizeBytes: blob.SizeBytes, BlobSHA256: blob.SHA256Hex,
	}
	if err := tx.QueryRow(ctx, fileSQL,
		folder.ID, folder.RootFolderType, folder.RootRoomID, folder.OwnerID,
		title, ext, mimeType, compKind, blob.SizeBytes, blob.BlobKey, blob.SHA256Hex, effActorID,
	).Scan(&entry.ID, &entry.CreatedAt, &entry.UpdatedAt); err != nil {
		if isUniqueConstraintViolation(err) {
			return FileEntry{}, apperr.Conflict("a file with this name already exists in the folder")
		}
		return FileEntry{}, apperr.Internal("vfs.insertFreshFileAndFirstVersionInTx insert file", err)
	}
	const verSQL = `
INSERT INTO file_versions (file_id, version, version_group, is_current, blob_key, blob_sha256, size_bytes, created_by)
VALUES ($1::uuid, 1, 1, TRUE, $2, $3, $4, $5::uuid)`
	if _, err := tx.Exec(ctx, verSQL, entry.ID, blob.BlobKey, blob.SHA256Hex, blob.SizeBytes, effActorID); err != nil {
		return FileEntry{}, apperr.Internal("vfs.insertFreshFileAndFirstVersionInTx insert version", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, folder.ID, 1, 0, blob.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	return entry, nil
}

func allocateDuplicateFileName(ctx context.Context, tx pgx.Tx, folderID string, baseTitle string, ext string) (string, error) {
	stem := strings.TrimSuffix(baseTitle, ext)
	for suffixIdx := 2; suffixIdx <= 500; suffixIdx++ {
		candidate := fmt.Sprintf("%s (%d)%s", stem, suffixIdx, ext)
		_, hasDup, err := findFileInFolderByTitle(ctx, tx, folderID, candidate, "")
		if err != nil {
			return "", err
		}
		if !hasDup {
			return candidate, nil
		}
	}
	return "", apperr.Conflict("too many duplicate file names in folder")
}

// InspectFolderForDownload 校验调用者对目标目录具备 CanRead && CanDownload 权限，支撑流式目录打包下载。
func (svc *Service) InspectFolderForDownload(ctx context.Context, actor AccessContext, folderID string) (FolderEntry, error) {
	folder, err := loadFolderByID(ctx, svc.pool, folderID, actor.UserID)
	if err != nil {
		return FolderEntry{}, err
	}
	if folder.RootFolderType == "trash_root" {
		return FolderEntry{}, apperr.Forbidden("cannot download folder in trash")
	}
	role, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if err != nil {
		var appErr *apperr.AppError
		if errors.As(err, &appErr) {
			return FolderEntry{}, err
		}
		return FolderEntry{}, apperr.Forbidden("insufficient permissions to read folder")
	}
	if !caps.CanRead {
		return FolderEntry{}, apperr.Forbidden("insufficient permissions to read folder")
	}
	if !caps.CanDownload {
		return FolderEntry{}, apperr.Forbidden("downloading is disabled by room policy, watermark, or external link setting")
	}
	folder.EffectiveRole = role
	folder.Capabilities = caps
	return folder, nil
}

// OpenFileForDownload 校验 CanDownload 权限（支持外链与无密码 recent_by_link 回退）并返回只读文件句柄。
func (svc *Service) OpenFileForDownload(ctx context.Context, actor AccessContext, fileID string) (FileEntry, *os.File, error) {
	return svc.openFileStreamWithMode(ctx, actor, fileID, true)
}

// OpenFileForEditorRead 供受控在线编辑器渲染画布读取正文（校验 CanRead，不要求外部附件下载权限）。
func (svc *Service) OpenFileForEditorRead(ctx context.Context, actor AccessContext, fileID string) (FileEntry, *os.File, error) {
	return svc.openFileStreamWithMode(ctx, actor, fileID, false)
}

// OpenFileForConvertToFolder 校验文档转换落盘权限：同房间内仅需源 CanRead + 目标 CanCreateContent，跨房间/到个人空间强制要求源 CanDownload。
func (svc *Service) OpenFileForConvertToFolder(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	rawDestFolderID string,
) (FileEntry, string, *os.File, error) {
	srcFile, handle, err := svc.openFileStreamWithMode(ctx, actor, fileID, false)
	if err != nil {
		return FileEntry{}, "", nil, err
	}
	destFolderID := strings.TrimSpace(rawDestFolderID)
	if destFolderID == "" {
		destFolderID = srcFile.FolderID
	}
	if checkErr := svc.verifyConvertDestinationAndBoundary(ctx, actor, srcFile, destFolderID); checkErr != nil {
		if closeErr := handle.Close(); closeErr != nil {
			return FileEntry{}, "", nil, checkErr
		}
		return FileEntry{}, "", nil, checkErr
	}
	return srcFile, destFolderID, handle, nil
}

func (svc *Service) verifyConvertDestinationAndBoundary(
	ctx context.Context,
	actor AccessContext,
	srcFile FileEntry,
	destFolderID string,
) error {
	destFolder, err := loadFolderByID(ctx, svc.pool, destFolderID, actor.UserID)
	if err != nil {
		return err
	}
	if err := verifyWritableTargetFolderPrecheck(ctx, svc.pool, destFolder); err != nil {
		return err
	}
	_, destCaps, err := svc.ResolveFolderAccess(ctx, svc.pool, destFolder, actor)
	if err != nil || !destCaps.CanCreateContent {
		return apperr.Forbidden("insufficient permissions to write converted file in target folder")
	}
	destRoomID := resolveTargetRootRoomID(destFolder)
	if srcFile.RootRoomID == "" || srcFile.RootRoomID != destRoomID {
		if !srcFile.Capabilities.CanDownload {
			return apperr.Forbidden("downloading is disabled by room policy, watermark, or external link setting")
		}
	}
	return nil
}

// CreateFileFromTemplate 基于有效模板文件创建新文档：强制保持源扩展名，同房间受控创建仅需 CanRead，跨空间克隆强制要求 CanDownload。
func (svc *Service) CreateFileFromTemplate(
	ctx context.Context,
	actor AccessContext,
	templateFileID string,
	rawTargetFolderID string,
	customTitle string,
) (FileEntry, error) {
	srcEntry, blobKey, err := svc.loadAndResolveTemplateSource(ctx, actor, templateFileID)
	if err != nil {
		return FileEntry{}, err
	}
	destFolder, destCaps, err := svc.resolveTemplateTargetFolder(ctx, actor, rawTargetFolderID)
	if err != nil {
		return FileEntry{}, err
	}
	if !isEligibleTemplateSource(srcEntry, destFolder, destCaps) {
		return FileEntry{}, apperr.Forbidden("source file is not marked as a template")
	}
	destRoomID := resolveTargetRootRoomID(destFolder)
	isSameControlledRoom := srcEntry.RootRoomID != "" && srcEntry.RootRoomID == destRoomID
	if !isSameControlledRoom && !srcEntry.Capabilities.CanDownload {
		return FileEntry{}, apperr.Forbidden("cannot clone download-restricted template across spaces")
	}
	finalName, ext, mimeType, compKind, err := resolveTemplateInstanceFileName(srcEntry, customTitle)
	if err != nil {
		return FileEntry{}, err
	}
	blobRef := buildStoredBlobRef(blobKey, srcEntry.BlobSHA256, srcEntry.SizeBytes)
	return svc.commitStoredBlobToFolder(ctx, actor, destFolder.ID, finalName, ext, mimeType, compKind, storage.CONFLICT_DUPLICATE, blobRef)
}

func (svc *Service) loadAndResolveTemplateSource(ctx context.Context, actor AccessContext, templateFileID string) (FileEntry, string, error) {
	srcEntry, blobKey, err := loadFileWithBlobKey(ctx, svc.pool, templateFileID, actor.UserID)
	if err != nil {
		return FileEntry{}, "", err
	}
	if srcEntry.RootFolderType == "trash_root" {
		return FileEntry{}, "", apperr.Forbidden("cannot create document from template in trash")
	}
	_, role, caps, accErr := svc.resolveFileAccessWithRecentFallback(ctx, srcEntry, actor)
	if accErr != nil || !caps.CanRead {
		return FileEntry{}, "", apperr.Forbidden("insufficient permissions to read template file")
	}
	srcEntry.EffectiveRole = role
	srcEntry.Capabilities = caps
	return srcEntry, blobKey, nil
}

func (svc *Service) resolveTemplateTargetFolder(
	ctx context.Context,
	actor AccessContext,
	rawTargetFolderID string,
) (FolderEntry, access.EntryCapabilities, error) {
	destID := strings.TrimSpace(rawTargetFolderID)
	if destID == "" {
		if !actor.IsAuthenticated || !access.HasPersonalStorage(actor.PortalType) {
			return FolderEntry{}, access.EntryCapabilities{}, apperr.Forbidden("targetFolderId is required for accounts without personal space")
		}
		myRootID, err := queryBunchFolderID(ctx, svc.pool, "files/my/"+actor.UserID)
		if err != nil {
			return FolderEntry{}, access.EntryCapabilities{}, err
		}
		destID = myRootID
	}
	destFolder, err := loadFolderByID(ctx, svc.pool, destID, actor.UserID)
	if err != nil {
		return FolderEntry{}, access.EntryCapabilities{}, err
	}
	if err := verifyWritableTargetFolderPrecheck(ctx, svc.pool, destFolder); err != nil {
		return FolderEntry{}, access.EntryCapabilities{}, err
	}
	_, destCaps, err := svc.ResolveFolderAccess(ctx, svc.pool, destFolder, actor)
	if err != nil || !destCaps.CanCreateContent {
		return FolderEntry{}, access.EntryCapabilities{}, apperr.Forbidden("insufficient permissions to create file in target folder")
	}
	return destFolder, destCaps, nil
}

func isEligibleTemplateSource(srcEntry FileEntry, destFolder FolderEntry, destCaps access.EntryCapabilities) bool {
	if srcEntry.IsTemplate {
		return true
	}
	switch srcEntry.RootFolderType {
	case "default_templates_root", "templates_root", "room_templates_root", "form_templates_root":
		return true
	}
	return srcEntry.FolderID == destFolder.ID && destCaps.CanCreateContent
}

func resolveTemplateInstanceFileName(srcEntry FileEntry, customTitle string) (string, string, string, string, error) {
	srcExt := strings.ToLower(strings.TrimSpace(srcEntry.Ext))
	if srcExt == "" {
		srcExt = strings.ToLower(filepath.Ext(srcEntry.Title))
	}
	if srcExt == "" {
		srcExt = ".bin"
	}
	baseStem := strings.TrimSuffix(srcEntry.Title, filepath.Ext(srcEntry.Title))
	if trimmedCustom := strings.TrimSpace(customTitle); trimmedCustom != "" {
		cleanCustom := strings.TrimSpace(filepath.Base(trimmedCustom))
		if cleanCustom == "" || cleanCustom == "." || cleanCustom == "/" || strings.Contains(cleanCustom, "..") {
			return "", "", "", "", apperr.BadRequest("invalid file title")
		}
		customExt := filepath.Ext(cleanCustom)
		if strings.EqualFold(customExt, srcExt) {
			baseStem = strings.TrimSuffix(cleanCustom, customExt)
		} else if customExt != "" {
			baseStem = strings.TrimSuffix(cleanCustom, customExt)
		} else {
			baseStem = cleanCustom
		}
	}
	if strings.TrimSpace(baseStem) == "" {
		baseStem = "document"
	}
	return parseAndClassifyFileName(strings.TrimSpace(baseStem) + srcExt)
}

func (svc *Service) openFileStreamWithMode(ctx context.Context, actor AccessContext, fileID string, requireDownloadCap bool) (FileEntry, *os.File, error) {
	file, blobKey, err := loadFileWithBlobKey(ctx, svc.pool, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, nil, err
	}
	if file.RootFolderType == "trash_root" {
		return FileEntry{}, nil, apperr.Forbidden("cannot read or download file in trash; restore it from trash first")
	}
	_, role, caps, err := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if err != nil || !caps.CanRead {
		var appErr *apperr.AppError
		if err != nil && errors.As(err, &appErr) {
			return FileEntry{}, nil, err
		}
		return FileEntry{}, nil, apperr.Forbidden("insufficient permissions to read file")
	}
	if requireDownloadCap && !caps.CanDownload {
		return FileEntry{}, nil, apperr.Forbidden("downloading is disabled by room policy, watermark, or external link setting")
	}
	handle, err := svc.blobStore.OpenStream(blobKey)
	if err != nil {
		return FileEntry{}, nil, apperr.Internal("vfs.OpenFileForDownload open blob", err)
	}
	file.EffectiveRole = role
	file.Capabilities = caps
	return file, handle, nil
}

// DeleteFile 执行双轨删除法则：个人分区文件移入个人回收站并记录 origin 原父目录标签；虚拟房间内文件直删并安全回收零引用 Blob。
func (svc *Service) DeleteFile(ctx context.Context, actor AccessContext, fileID string) error {
	if svc.isFileActivelyCollaborated(fileID) {
		return apperr.Conflict("cannot delete file while active collaborative editing session is open")
	}
	var hardDeletedHashes []string
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		hashes, err := svc.deleteFileLockedInTx(ctx, tx, actor, fileID)
		hardDeletedHashes = hashes
		return err
	})
	if txErr == nil {
		svc.collectBlobsSafely(ctx, hardDeletedHashes)
		svc.notifyReevaluateEntrySessions(ctx, "file", fileID, "file_deleted")
	}
	return txErr
}

func (svc *Service) deleteFileLockedInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, fileID string) ([]string, error) {
	file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
	if err != nil || file.RootFolderType == "trash_root" {
		return nil, err
	}
	if err := acquireRoomLifecycleLockInTx(ctx, tx, file.RootRoomID, false); err != nil {
		return nil, err
	}
	_, caps, err := svc.ResolveFileAccess(ctx, tx, file, actor)
	if err != nil || !canActorDeleteSourceEntry(caps, actor.UserID, file.OwnerID, file.RootRoomID, file.RootFolderType) {
		return nil, apperr.Forbidden("insufficient permissions to delete file")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, file.ID, actor.UserID, caps.CanManageRoom || actor.UserID == file.OwnerID); err != nil {
		return nil, err
	}
	totalVerBytes, err := sumAllVersionBytesForFile(ctx, tx, file.ID)
	if err != nil {
		return nil, err
	}
	if file.RootFolderType == "user_root" {
		return nil, movePersonalFileToTrashInTx(ctx, tx, file, totalVerBytes, resolveActorOrOwnerUUID(actor.UserID, file.OwnerID))
	}
	var deletedHashes []string
	if collected, colErr := collectFileBlobHashesInTx(ctx, tx, file.ID); colErr == nil {
		deletedHashes = collected
	}
	if err := purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, nil, []string{file.ID}); err != nil {
		return nil, err
	}
	cmdTag, err := tx.Exec(ctx, "DELETE FROM files WHERE id = $1::uuid AND root_folder_type <> 'trash_root'", file.ID)
	if err != nil {
		return nil, apperr.Internal("vfs.DeleteFile hard delete", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return nil, apperr.NotFound("file not found")
	}
	return deletedHashes, propagateFolderUsageDelta(ctx, tx, file.FolderID, -1, 0, -totalVerBytes)
}

func movePersonalFileToTrashInTx(ctx context.Context, tx pgx.Tx, file FileEntry, totalBytes int64, actorUserID string) error {
	trashRootID, err := queryBunchFolderID(ctx, tx, "files/trash/"+file.OwnerID)
	if err != nil {
		return err
	}
	if err := lockTrashRootFolderInTx(ctx, tx, trashRootID); err != nil {
		return err
	}
	cmdTag, err := tx.Exec(ctx,
		"UPDATE files SET folder_id = $1::uuid, root_folder_type = 'trash_root', updated_at = NOW() WHERE id = $2::uuid AND root_folder_type = 'user_root'",
		trashRootID, file.ID,
	)
	if err != nil {
		return apperr.Internal("vfs.movePersonalFileToTrashInTx move", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return apperr.Conflict("file state changed concurrently during trash move")
	}
	if err := propagateFolderUsageDelta(ctx, tx, file.FolderID, -1, 0, -totalBytes); err != nil {
		return err
	}
	if err := propagateFolderUsageDelta(ctx, tx, trashRootID, 1, 0, totalBytes); err != nil {
		return err
	}
	return attachSystemTagInTx(ctx, tx, file.OwnerID, "origin", file.FolderID, "file", file.ID, actorUserID)
}

// RestoreFileFromTrash 将个人回收站中的文件按指定目录或 origin 标签原位还原，并返回权威 restoredToFallbackRoot 标记。
func (svc *Service) RestoreFileFromTrash(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	explicitTargetIDs ...string,
) (FileEntry, error) {
	explicitTarget := ""
	if len(explicitTargetIDs) > 0 {
		explicitTarget = strings.TrimSpace(explicitTargetIDs[0])
	}
	var restored FileEntry
	var crossedBoundary bool
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
		if err != nil {
			return err
		}
		if file.RootFolderType != "trash_root" || file.OwnerID != actor.UserID {
			return apperr.Forbidden("only owner can restore items from personal trash")
		}
		destFolder, usedFallback, err := svc.loadValidatedFileRestoreTargetInTx(ctx, tx, actor, file, explicitTarget)
		if err != nil {
			return err
		}
		crossedBoundary = hasCrossedSpaceOrOwnerBoundary("", file.OwnerID, destFolder)
		restored, err = applyRestoredFileInTx(ctx, tx, svc, actor, file, destFolder, crossedBoundary)
		if err != nil {
			return err
		}
		restored.RestoredToFallbackRoot = usedFallback
		return nil
	})
	if err == nil && crossedBoundary {
		svc.notifyReevaluateEntrySessions(ctx, "file", restored.ID, "file_restored_cross_boundary")
	}
	return restored, err
}

func (svc *Service) loadValidatedFileRestoreTargetInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	file FileEntry,
	explicitTargetFolderID string,
) (FolderEntry, bool, error) {
	destFolderID, usedFallback, err := resolveRestoreDestinationFolder(ctx, tx, file.ID, file.OwnerID, explicitTargetFolderID)
	if err != nil {
		return FolderEntry{}, false, err
	}
	destFolder, err := loadFolderByID(ctx, tx, destFolderID, actor.UserID)
	if err != nil {
		return FolderEntry{}, false, err
	}
	if destFolder.RootFolderType == "trash_root" {
		return FolderEntry{}, false, apperr.BadRequest("cannot restore file into trash folder")
	}
	if err := verifyWritableTargetFolderInTx(ctx, tx, destFolder); err != nil {
		return FolderEntry{}, false, err
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, destFolder, actor)
	if err != nil || !caps.CanCreateContent {
		return FolderEntry{}, false, apperr.Forbidden("insufficient permissions on target restore folder")
	}
	return destFolder, usedFallback, nil
}

const updateRestoredTrashFileSQL = `
UPDATE files SET folder_id = $1::uuid, title = $2, root_folder_type = $3,
                 root_room_id = NULLIF($4, '')::uuid, owner_id = $5::uuid, updated_at = NOW()
WHERE id = $6::uuid AND root_folder_type = 'trash_root'`

func applyRestoredFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	svc *Service,
	actor AccessContext,
	file FileEntry,
	destFolder FolderEntry,
	crossedBoundary bool,
) (FileEntry, error) {
	if err := acquireFolderNamingLockInTx(ctx, tx, destFolder.ID); err != nil {
		return FileEntry{}, err
	}
	if err := lockTrashRootFolderInTx(ctx, tx, file.FolderID); err != nil {
		return FileEntry{}, err
	}
	totalBytes, err := sumAllVersionBytesForFile(ctx, tx, file.ID)
	if err != nil {
		return FileEntry{}, err
	}
	finalTitle := file.Title
	if _, hasDup, dupErr := findFileInFolderByTitle(ctx, tx, destFolder.ID, finalTitle, actor.UserID); dupErr == nil && hasDup {
		finalTitle, err = allocateDuplicateFileName(ctx, tx, destFolder.ID, file.Title, file.Ext)
		if err != nil {
			return FileEntry{}, err
		}
	}
	targetRoomID := resolveTargetRootRoomID(destFolder)
	cmdTag, err := tx.Exec(ctx, updateRestoredTrashFileSQL, destFolder.ID, finalTitle, destFolder.RootFolderType, targetRoomID, destFolder.OwnerID, file.ID)
	if err != nil {
		return FileEntry{}, apperr.Internal("vfs.RestoreFileFromTrash update", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return FileEntry{}, apperr.Conflict("trash file already restored or modified concurrently")
	}
	if err := propagateFolderUsageDelta(ctx, tx, file.FolderID, -1, 0, -totalBytes); err != nil {
		return FileEntry{}, err
	}
	if err := svc.checkRestoredEntryQuotaInTx(ctx, tx, destFolder, totalBytes); err != nil {
		return FileEntry{}, err
	}
	if err := finalizeRestoredFilePostHooksInTx(ctx, tx, file, destFolder, targetRoomID, totalBytes, actor.UserID, crossedBoundary); err != nil {
		return FileEntry{}, err
	}
	return loadHydratedFileInTx(ctx, tx, svc, file.ID, actor)
}

func finalizeRestoredFilePostHooksInTx(
	ctx context.Context,
	tx pgx.Tx,
	file FileEntry,
	destFolder FolderEntry,
	targetRoomID string,
	totalBytes int64,
	actorUserID string,
	crossedBoundary bool,
) error {
	if err := propagateFolderUsageDelta(ctx, tx, destFolder.ID, 1, 0, totalBytes); err != nil {
		return err
	}
	if crossedBoundary {
		if err := stripCrossBoundaryFileGrantsInTx(ctx, tx, file.ID); err != nil {
			return err
		}
	} else if err := stripPersonalSubjectGrantsForRoomFileInTx(ctx, tx, file.ID, targetRoomID); err != nil {
		return err
	}
	if err := SolidifyCascadeMetadataOnMoveOutInTx(ctx, tx, destFolder.ID, "file", file.ID); err != nil {
		return err
	}
	effActorID := resolveActorOrOwnerUUID(actorUserID, destFolder.OwnerID)
	if err := inheritCascadeMetadataToEntryInTx(ctx, tx, destFolder.ID, "file", file.ID, effActorID); err != nil {
		return err
	}
	return detachSystemTagInTx(ctx, tx, file.OwnerID, "origin", "file", file.ID)
}

func resolveRestoreDestinationFolder(
	ctx context.Context,
	tx pgx.Tx,
	fileID string,
	ownerUserID string,
	explicitTargetFolderID string,
) (string, bool, error) {
	if strings.TrimSpace(explicitTargetFolderID) != "" {
		return strings.TrimSpace(explicitTargetFolderID), false, nil
	}
	originFolderID, err := querySystemTagNameValue(ctx, tx, ownerUserID, "origin", "file", fileID)
	if err != nil {
		return "", false, err
	}
	if originFolderID != "" {
		var isValidNonTrash bool
		const checkSQL = `SELECT EXISTS (SELECT 1 FROM folders WHERE id = $1::uuid AND root_folder_type <> 'trash_root')`
		if scanErr := tx.QueryRow(ctx, checkSQL, originFolderID).Scan(&isValidNonTrash); scanErr == nil && isValidNonTrash {
			return originFolderID, false, nil
		}
	}
	fallbackRootID, err := queryBunchFolderID(ctx, tx, "files/my/"+ownerUserID)
	if err != nil {
		return "", false, err
	}
	return fallbackRootID, true, nil
}

func sumAllVersionBytesForFile(ctx context.Context, querier db.Querier, fileID string) (int64, error) {
	var sumBytes int64
	if err := querier.QueryRow(ctx, "SELECT COALESCE(SUM(size_bytes), 0) FROM file_versions WHERE file_id = $1::uuid", fileID).Scan(&sumBytes); err != nil {
		return 0, apperr.Internal("vfs.sumAllVersionBytesForFile query", err)
	}
	return sumBytes, nil
}

func parseAndClassifyFileName(rawName string) (string, string, string, string, error) {
	clean := strings.TrimSpace(filepath.Base(rawName))
	if clean == "" || clean == "." || clean == "/" || strings.Contains(clean, "..") {
		return "", "", "", "", apperr.BadRequest("invalid file name")
	}
	ext := strings.ToLower(filepath.Ext(clean))
	if ext == "" {
		ext = ".bin"
		clean += ext
	}
	mimeType, compKind := classifyExtension(ext)
	return clean, ext, mimeType, compKind, nil
}

func classifyExtension(ext string) (string, string) {
	switch ext {
	case ".docx":
		return "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "writer"
	case ".doc":
		return "application/msword", "writer"
	case ".odt":
		return "application/vnd.oasis.opendocument.text", "writer"
	case ".rtf":
		return "application/rtf", "writer"
	case ".xlsx":
		return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "et"
	case ".xls":
		return "application/vnd.ms-excel", "et"
	case ".ods":
		return "application/vnd.oasis.opendocument.spreadsheet", "et"
	case ".pptx":
		return "application/vnd.openxmlformats-officedocument.presentationml.presentation", "wpp"
	case ".ppt":
		return "application/vnd.ms-powerpoint", "wpp"
	case ".odp":
		return "application/vnd.oasis.opendocument.presentation", "wpp"
	case ".pdf":
		return "application/pdf", "pdf"
	default:
		if mapped, exists := nonOfficeMimeTypes[ext]; exists {
			return mapped, "binary"
		}
		return "application/octet-stream", "binary"
	}
}
