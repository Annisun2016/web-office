package vfs

import (
	"bytes"
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/storage"
)

const (
	CALLBACK_STATUS_MUST_SAVE = 2
	CALLBACK_STATUS_FORCESAVE = 6
)

// EditorFileContext 汇总打开编辑器所需的全部安全、锁控、配额与水印上下文。
type EditorFileContext struct {
	File                 FileEntry                `json:"file"`
	EffectiveRole        access.ShareRole         `json:"effectiveRole"`
	Capabilities         access.EntryCapabilities `json:"capabilities"`
	CanCreateInFolder    bool                     `json:"canCreateInFolder"`
	IsQuotaExhausted     bool                     `json:"isQuotaExhausted"`
	IsLocked             bool                     `json:"isLocked"`
	LockedByUserID       string                   `json:"lockedByUserId,omitempty"`
	IsCustomFilterLocked bool                     `json:"isCustomFilterLocked"`
	IsAnonymousFormOnly  bool                     `json:"isAnonymousFormOnly"`
	WatermarkText        string                   `json:"watermarkText,omitempty"`
	HasWatermark         bool                     `json:"hasWatermark"`
}

// EditorSaveInput 定义编辑器协同会话自动保存（Forcesave）或退出封存（MustSave）入参。
type EditorSaveInput struct {
	CallbackStatus int    `json:"status"`
	ForcesaveType  int    `json:"forcesaveType"`
	Comment        string `json:"comment"`
	ContentBytes   []byte `json:"-"`
}

// SetFileLock 对标 DocSpace FileTracker 文件锁：事务首步对 files 行 FOR UPDATE 并获取房间生命周期共享锁消除 TOCTOU，解锁时一次性清理全部个人 locked 标签锁。
func (svc *Service) SetFileLock(ctx context.Context, actor AccessContext, fileID string, shouldLock bool) (string, error) {
	if !actor.IsAuthenticated {
		return "", apperr.Unauthorized("authentication required to lock or unlock file")
	}
	var holderID string
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, existingLocker, caps, err := svc.lockAndValidateFileLockTargetInTx(ctx, tx, actor, fileID)
		if err != nil {
			return err
		}
		if shouldLock {
			if existingLocker != "" && existingLocker != actor.UserID {
				return apperr.Conflict("file is already locked by another user")
			}
			holderID = actor.UserID
			return attachSystemTagInTx(ctx, tx, "", "locked", actor.UserID, "file", file.ID, actor.UserID)
		}
		if existingLocker != "" && existingLocker != actor.UserID && !caps.CanManageRoom && actor.UserID != file.OwnerID {
			return apperr.Forbidden("only the lock owner or room manager can unlock this file")
		}
		return clearAllNonSystemFileLocksInTx(ctx, tx, file.ID)
	})
	return holderID, err
}

func (svc *Service) lockAndValidateFileLockTargetInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	fileID string,
) (FileEntry, string, access.EntryCapabilities, error) {
	file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, "", access.EntryCapabilities{}, err
	}
	if file.RootFolderType == "trash_root" {
		return FileEntry{}, "", access.EntryCapabilities{}, apperr.Forbidden("cannot lock or unlock file in trash; restore it first")
	}
	if err := acquireRoomLifecycleLockInTx(ctx, tx, file.RootRoomID, false); err != nil {
		return FileEntry{}, "", access.EntryCapabilities{}, err
	}
	_, caps, err := svc.ResolveFileAccess(ctx, tx, file, actor)
	if err != nil || !caps.CanEditExisting {
		return FileEntry{}, "", access.EntryCapabilities{}, apperr.Forbidden("insufficient permissions to lock or unlock file")
	}
	existingLocker, err := queryFileLockerUserID(ctx, tx, file.ID)
	if err != nil {
		return FileEntry{}, "", access.EntryCapabilities{}, err
	}
	if existingLocker == "system" {
		return FileEntry{}, "", access.EntryCapabilities{}, apperr.Forbidden("completed VDR compliance form is permanently sealed by system")
	}
	return file, existingLocker, caps, nil
}

func clearAllNonSystemFileLocksInTx(ctx context.Context, tx pgx.Tx, fileID string) error {
	const clearLocksSQL = `
DELETE FROM tag_links tl
USING tags t
WHERE tl.tag_id = t.id
  AND t.owner_id IS NULL
  AND t.tag_type = 'locked'
  AND t.name <> 'system'
  AND tl.entry_type = 'file'
  AND tl.entry_id = $1::uuid`
	if _, err := tx.Exec(ctx, clearLocksSQL, fileID); err != nil {
		return apperr.Internal("vfs.clearAllNonSystemFileLocksInTx delete", err)
	}
	return nil
}

// SetCustomFilterLock 为电子表格切换表格筛选隔离模式标记（custom_filter）。
func (svc *Service) SetCustomFilterLock(ctx context.Context, actor AccessContext, fileID string, shouldEnable bool) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
		if err != nil {
			return err
		}
		if err := acquireRoomLifecycleLockInTx(ctx, tx, file.RootRoomID, false); err != nil {
			return err
		}
		_, caps, err := svc.ResolveFileAccess(ctx, tx, file, actor)
		if err != nil || (!caps.CanEditExisting && !caps.CanCustomFilter) {
			return apperr.Forbidden("insufficient permissions to toggle spreadsheet custom filter lock")
		}
		if !shouldEnable {
			return detachSystemTagInTx(ctx, tx, "", "custom_filter", "file", fileID)
		}
		return attachSystemTagInTx(ctx, tx, "", "custom_filter", "enabled", "file", fileID, actor.UserID)
	})
}

func queryFileLockerUserID(ctx context.Context, querier db.Querier, fileID string) (string, error) {
	var lockerName string
	const sqlText = `
SELECT t.name
FROM tag_links tl
JOIN tags t ON t.id = tl.tag_id
WHERE t.owner_id IS NULL AND t.tag_type = 'locked'
  AND tl.entry_type = 'file' AND tl.entry_id = $1::uuid
ORDER BY CASE WHEN t.name = 'system' THEN 0 ELSE 1 END ASC, tl.created_at ASC, t.id ASC
LIMIT 1`
	err := querier.QueryRow(ctx, sqlText, fileID).Scan(&lockerName)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return "", apperr.Internal("vfs.queryFileLockerUserID scan", err)
	}
	return lockerName, nil
}

func verifyNotLockedByOtherInTx(ctx context.Context, querier db.Querier, fileID string, actorUserID string, canBypass bool) error {
	lockerID, err := queryFileLockerUserID(ctx, querier, fileID)
	if err != nil {
		return err
	}
	if lockerID == "system" {
		return apperr.Forbidden("file is permanently sealed by system compliance lock and cannot be modified")
	}
	if lockerID != "" && lockerID != actorUserID && !canBypass {
		return apperr.Forbidden("file is currently locked by another collaborator")
	}
	return nil
}

// VerifyLiveCollabWriteInTx 在协同增量写入事务内原子锁定 files 行并复核文件存活、未进回收站、未归档、账号存活、配额未满、未被他人加锁且仍持有实时可写权限。
func (svc *Service) VerifyLiveCollabWriteInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, fileID string) (int, error) {
	if actor.IsAPIKeyReadOnly {
		return 0, apperr.Forbidden("read-only API key cannot perform collaborative writes")
	}
	file, liveActor, err := lockAndVerifyCollabFileAndActorInTx(ctx, tx, actor, fileID)
	if err != nil {
		return 0, err
	}
	effActor, _, caps, accErr := svc.resolveFileAccessWithRecentFallbackUsingQuerier(ctx, tx, file, liveActor, false)
	if accErr != nil || (!caps.CanEditExisting && !caps.CanReview && !caps.CanFillForms && !caps.CanComment) {
		return 0, apperr.Forbidden("collaborative write permission has been revoked")
	}
	hasVDRRoles, canVDRWrite, vdrErr := evaluateVDRFormTurnAccess(ctx, tx, file.ID, effActor.UserID, caps.CanManageRoom)
	if vdrErr != nil {
		return 0, vdrErr
	}
	if hasVDRRoles && !canVDRWrite {
		return 0, apperr.Forbidden("VDR form workflow step is not active for current collaborator")
	}
	folder, folderErr := loadFolderByID(ctx, tx, file.FolderID, effActor.UserID)
	if folderErr != nil || svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, folder, 1) != nil {
		return 0, apperr.Forbidden("storage quota exhausted or parent folder inaccessible")
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, file.ID, effActor.UserID, false); err != nil {
		return 0, err
	}
	return file.CurrentVersion, nil
}

func lockAndVerifyCollabFileAndActorInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, fileID string) (FileEntry, AccessContext, error) {
	file, _, err := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, actor, apperr.Forbidden("target file no longer exists")
	}
	if err := verifyCollabFileLifecycleWritableInTx(ctx, tx, file); err != nil {
		return FileEntry{}, actor, err
	}
	refreshedActor := actor
	if actor.IsAuthenticated && strings.TrimSpace(actor.UserID) != "" {
		var userStatus, portalTypeStr string
		var userCookieGen int64
		if scanErr := tx.QueryRow(ctx, "SELECT status, portal_type, user_cookie_gen FROM users WHERE id = $1::uuid", actor.UserID).Scan(&userStatus, &portalTypeStr, &userCookieGen); scanErr != nil || userStatus != "active" {
			return FileEntry{}, actor, apperr.Unauthorized("collaborator account is no longer active")
		}
		if strings.TrimSpace(actor.SessionID) != "" {
			var isSessionValid bool
			const liveSessSQL = `
SELECT EXISTS (
    SELECT 1 FROM auth_sessions s
    JOIN portal_settings ps ON ps.singleton_id = 1
    WHERE s.id = $1::uuid AND s.user_id = $2::uuid
      AND s.revoked_at IS NULL AND s.expires_at > NOW()
      AND s.tenant_gen_snapshot = ps.tenant_cookie_gen
      AND s.user_gen_snapshot = $3
)`
			if sessErr := tx.QueryRow(ctx, liveSessSQL, actor.SessionID, actor.UserID, userCookieGen).Scan(&isSessionValid); sessErr != nil || !isSessionValid {
				return FileEntry{}, actor, apperr.Unauthorized("collaborator session has been revoked")
			}
		}
		refreshedActor.PortalType = access.PortalUserType(strings.TrimSpace(portalTypeStr))
	}
	return file, refreshedActor, nil
}

func verifyCollabFileLifecycleWritableInTx(ctx context.Context, tx pgx.Tx, file FileEntry) error {
	if file.RootFolderType == "trash_root" {
		return apperr.Forbidden("file has been moved to trash")
	}
	if file.RootFolderType == "archive_root" || file.RootRoomType == "archive_root" {
		return apperr.Forbidden("room is archived and read-only")
	}
	if file.RootRoomID == "" {
		return nil
	}
	var roomFolderType, roomRootType string
	const roomSQL = `SELECT folder_type, root_folder_type FROM folders WHERE id = $1::uuid`
	if err := tx.QueryRow(ctx, roomSQL, file.RootRoomID).Scan(&roomFolderType, &roomRootType); err != nil {
		return apperr.Forbidden("parent room no longer exists")
	}
	if roomFolderType == "archive_root" || roomRootType == "archive_root" || roomRootType == "trash_root" {
		return apperr.Forbidden("parent room is archived or deleted")
	}
	return nil
}

// InspectFileForEditor 读取文件在当前访问者视角下的完整编辑器安全配置底座。
func (svc *Service) InspectFileForEditor(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	viewerName string,
	viewerEmail string,
	clientIP string,
) (EditorFileContext, error) {
	file, err := loadFileByID(ctx, svc.pool, fileID, actor.UserID)
	if err != nil {
		return EditorFileContext{}, err
	}
	if file.RootFolderType == "trash_root" {
		return EditorFileContext{}, apperr.Forbidden("cannot open file in trash; restore it from trash first")
	}
	effectiveActor, role, caps, err := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if err != nil || !caps.CanRead {
		return EditorFileContext{}, apperr.Forbidden("insufficient permissions to open file in editor")
	}
	hasVDRRoles, canVDRWrite, vdrErr := evaluateVDRFormTurnAccess(ctx, svc.pool, file.ID, effectiveActor.UserID, caps.CanManageRoom)
	if vdrErr != nil {
		return EditorFileContext{}, vdrErr
	}
	if hasVDRRoles && !canVDRWrite {
		caps = downgradeToReadOnlyEditorCaps(caps)
	}
	folder, err := loadFolderByID(ctx, svc.pool, file.FolderID, effectiveActor.UserID)
	if err != nil {
		return EditorFileContext{}, err
	}
	_, folderCaps, folderAccErr := svc.ResolveFolderAccess(ctx, svc.pool, folder, effectiveActor)
	canCreateInFolder := folderAccErr == nil && folderCaps.CanCreateContent
	return svc.buildEditorFileContext(ctx, effectiveActor, file, folder, role, caps, canCreateInFolder, viewerName, viewerEmail, clientIP)
}

func downgradeToReadOnlyEditorCaps(caps access.EntryCapabilities) access.EntryCapabilities {
	caps.CanEditExisting = false
	caps.CanFillForms = false
	caps.CanReview = false
	caps.CanComment = false
	caps.CanCustomFilter = false
	return caps
}

func (svc *Service) resolveFileAccessWithRecentFallback(
	ctx context.Context,
	file FileEntry,
	actor AccessContext,
) (AccessContext, access.ShareRole, access.EntryCapabilities, error) {
	return svc.resolveFileAccessWithRecentFallbackUsingQuerier(ctx, svc.pool, file, actor, true)
}

func (svc *Service) resolveFileAccessWithRecentFallbackUsingQuerier(
	ctx context.Context,
	querier db.Querier,
	file FileEntry,
	actor AccessContext,
	allowPurgeStale bool,
) (AccessContext, access.ShareRole, access.EntryCapabilities, error) {
	role, caps, err := svc.ResolveFileAccess(ctx, querier, file, actor)
	if err == nil && caps.CanRead {
		return actor, role, caps, nil
	}
	if !actor.IsAuthenticated || actor.UserID == "" || strings.TrimSpace(actor.LinkToken) != "" {
		return actor, role, caps, err
	}
	savedToken, tagErr := querySystemTagNameValue(ctx, querier, actor.UserID, "recent_by_link", "file", file.ID)
	if tagErr != nil || savedToken == "" {
		return actor, role, caps, err
	}
	fallbackActor := actor
	fallbackActor.LinkToken = savedToken
	fbRole, fbCaps, fbErr := svc.ResolveFileAccess(ctx, querier, file, fallbackActor)
	if fbErr == nil && fbCaps.CanRead {
		return fallbackActor, fbRole, fbCaps, nil
	}
	if isLinkPasswordRequiredError(fbErr) {
		return actor, role, caps, fbErr
	}
	if allowPurgeStale {
		svc.purgeInvalidRecentByLinkTag(ctx, actor.UserID, file.ID)
	}
	return actor, role, caps, err
}

func isLinkPasswordRequiredError(err error) bool {
	var appErr *apperr.AppError
	return err != nil && errors.As(err, &appErr) && appErr.Code == apperr.CODE_LINK_PASSWORD_REQUIRED
}

func (svc *Service) purgeInvalidRecentByLinkTag(ctx context.Context, userID string, fileID string) {
	if txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		return detachSystemTagInTx(ctx, tx, userID, "recent_by_link", "file", fileID)
	}); txErr != nil {
		return
	}
}

func (svc *Service) buildEditorFileContext(
	ctx context.Context,
	actor AccessContext,
	file FileEntry,
	folder FolderEntry,
	role access.ShareRole,
	caps access.EntryCapabilities,
	canCreateInFolder bool,
	viewerName string,
	viewerEmail string,
	clientIP string,
) (EditorFileContext, error) {
	isQuotaFull := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, svc.pool, folder, 1) != nil
	lockerID, err := queryFileLockerUserID(ctx, svc.pool, file.ID)
	if err != nil {
		return EditorFileContext{}, err
	}
	hasFilterTag, err := hasSystemTag(ctx, svc.pool, "", "custom_filter", "file", file.ID)
	if err != nil {
		return EditorFileContext{}, err
	}
	wmText, hasWm := "", false
	if file.RootRoomID != "" {
		renderedText, renderedHasWm, wmErr := svc.RenderDynamicWatermark(ctx, actor, file.RootRoomID, viewerName, viewerEmail, clientIP, file.ID)
		if wmErr == nil {
			wmText = renderedText
			hasWm = renderedHasWm
		}
	}
	isAnonForm := !actor.IsAuthenticated && (folder.FolderType == string(access.ROOM_FILLING_FORMS) || file.RootRoomType == string(access.ROOM_FILLING_FORMS) || file.IsFormFillingStarted)
	return EditorFileContext{
		File:                 file,
		EffectiveRole:        role,
		Capabilities:         caps,
		CanCreateInFolder:    canCreateInFolder,
		IsQuotaExhausted:     isQuotaFull,
		IsLocked:             lockerID != "",
		LockedByUserID:       lockerID,
		IsCustomFilterLocked: hasFilterTag,
		IsAnonymousFormOnly:  isAnonForm,
		WatermarkText:        wmText,
		HasWatermark:         hasWm,
	}, nil
}

// CommitEditorCallbackSave 对标 DocSpace Callback 2(MustSave) 与 6(Forcesave)：
// Forcesave 同组同用户自动保存原地合并防版本爆炸；MustSave 推进新 version_group；若提交失败则写入 save_crash 兜底。
func (svc *Service) CommitEditorCallbackSave(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	input EditorSaveInput,
) (FileEntry, error) {
	if input.CallbackStatus != CALLBACK_STATUS_FORCESAVE && input.CallbackStatus != CALLBACK_STATUS_MUST_SAVE {
		return FileEntry{}, apperr.BadRequest("callback status must be 2 (MustSave) or 6 (Forcesave)")
	}
	stored, unpinBlob, err := svc.blobStore.WriteStreamPinned(bytes.NewReader(input.ContentBytes))
	if err != nil {
		return FileEntry{}, apperr.Internal("vfs.CommitEditorCallbackSave write blob", err)
	}
	saved, replacedSHA, didCoalesce, txErr := svc.executeEditorSaveTx(ctx, actor, fileID, input, stored)
	unpinBlob()
	if txErr != nil {
		svc.collectBlobsSafely(ctx, []string{stored.SHA256Hex})
		svc.saveCrashIfServerError(fileID, input.ContentBytes, txErr)
		return FileEntry{}, txErr
	}
	if replacedSHA != "" && replacedSHA != stored.SHA256Hex {
		svc.collectBlobsSafely(ctx, []string{replacedSHA})
	}
	if didCoalesce && svc.onAutosaveCoalescedFn != nil {
		svc.onAutosaveCoalescedFn(fileID, saved.CurrentVersion)
	}
	return saved, nil
}

func (svc *Service) executeEditorSaveTx(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	input EditorSaveInput,
	stored storage.StoredBlob,
) (FileEntry, string, bool, error) {
	var saved FileEntry
	var replacedSHA string
	didCoalesce := false
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, _, loadErr := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
		if loadErr != nil {
			return loadErr
		}
		if file.RootFolderType == "trash_root" {
			return apperr.NotFound("file not found")
		}
		if err := acquireRoomLifecycleLockInTx(ctx, tx, file.RootRoomID, false); err != nil {
			return err
		}
		if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, stored.SHA256Hex); err != nil {
			return err
		}
		if err := svc.checkEditorSaveAllowedInTx(ctx, tx, actor, file); err != nil {
			return err
		}
		if file.BlobSHA256 != "" && stored.SHA256Hex == file.BlobSHA256 {
			saved = file
			return nil
		}
		if err := svc.verifyEditorSaveQuotaInTx(ctx, tx, file, actor.UserID, input, stored.SizeBytes); err != nil {
			return err
		}
		updated, merged, oldSHA, verErr := svc.appendCallbackVersionWithPrevSHAInTx(ctx, tx, file, actor.UserID, input, stored.BlobKey, stored.SHA256Hex, stored.SizeBytes)
		if verErr != nil {
			return verErr
		}
		saved = updated
		didCoalesce = merged
		replacedSHA = oldSHA
		return nil
	})
	return saved, replacedSHA, didCoalesce, txErr
}

func (svc *Service) verifyEditorSaveQuotaInTx(
	ctx context.Context,
	tx pgx.Tx,
	file FileEntry,
	actorUserID string,
	input EditorSaveInput,
	newSizeBytes int64,
) error {
	folder, err := loadFolderByID(ctx, tx, file.FolderID, actorUserID)
	if err != nil {
		return err
	}
	creatorID := actorUserID
	if creatorID == "" {
		creatorID = file.OwnerID
	}
	netDelta := newSizeBytes
	effComment := resolveCallbackVersionComment(input)
	if input.CallbackStatus == CALLBACK_STATUS_FORCESAVE && effComment == "autosave" && file.CurrentVersion > 1 {
		if canMerge, prevSize := probeAutosaveMergeSizeInTx(ctx, tx, file, creatorID); canMerge {
			netDelta = newSizeBytes - prevSize
		}
	}
	if netDelta <= 0 {
		return nil
	}
	return svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, folder, netDelta)
}

func probeAutosaveMergeSizeInTx(ctx context.Context, tx pgx.Tx, existing FileEntry, creatorID string) (bool, int64) {
	var curGroup int
	var prevSize int64
	var curCreator, curComment string
	const curSQL = `
SELECT version_group, size_bytes, created_by::text, comment
FROM file_versions WHERE file_id = $1::uuid AND is_current = TRUE LIMIT 1 FOR UPDATE`
	if err := tx.QueryRow(ctx, curSQL, existing.ID).Scan(&curGroup, &prevSize, &curCreator, &curComment); err != nil {
		return false, 0
	}
	isAutosaveRow := curComment == "autosave" || strings.EqualFold(curComment, "forcesave")
	if curGroup != existing.VersionGroup || curCreator != creatorID || !isAutosaveRow {
		return false, 0
	}
	return true, prevSize
}

func (svc *Service) saveCrashIfServerError(fileID string, contentBytes []byte, txErr error) {
	var appErr *apperr.AppError
	if !errors.As(txErr, &appErr) || appErr.StatusCode >= 500 {
		if _, crashErr := svc.blobStore.SaveCrashSnapshot(fileID, contentBytes); crashErr != nil {
			return
		}
	}
}

func (svc *Service) checkEditorSaveAllowedInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, file FileEntry) error {
	effActor, _, caps, err := svc.resolveFileAccessWithRecentFallbackUsingQuerier(ctx, tx, file, actor, false)
	if err != nil || (!caps.CanEditExisting && !caps.CanReview && !caps.CanFillForms && !caps.CanComment) {
		return apperr.Forbidden("insufficient permissions to save collaborative changes")
	}
	hasVDRRoles, canVDRWrite, vdrErr := evaluateVDRFormTurnAccess(ctx, tx, file.ID, effActor.UserID, caps.CanManageRoom)
	if vdrErr != nil {
		return vdrErr
	}
	if hasVDRRoles && !canVDRWrite {
		return apperr.Forbidden("VDR form workflow step is not active for current user or already sealed")
	}
	if !caps.CanEditExisting {
		if err := verifyNonEditorFormSaveTargetInTx(ctx, tx, effActor, file); err != nil {
			return err
		}
	}
	lockerID, err := queryFileLockerUserID(ctx, tx, file.ID)
	if err != nil {
		return err
	}
	if lockerID != "" && lockerID != effActor.UserID {
		return apperr.Forbidden("file is currently locked by another collaborator")
	}
	return nil
}

func verifyNonEditorFormSaveTargetInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, file FileEntry) error {
	var folderType string
	var isInFormProps bool
	const checkSQL = `
SELECT fd.folder_type, EXISTS (SELECT 1 FROM form_properties fp WHERE fp.file_id = $1::uuid)
FROM folders fd WHERE fd.id = $2::uuid`
	if err := tx.QueryRow(ctx, checkSQL, file.ID, file.FolderID).Scan(&folderType, &isInFormProps); err != nil {
		return apperr.Internal("vfs.verifyNonEditorFormSaveTargetInTx query", err)
	}
	if folderType != "in_process_form_folder" && (isInFormProps || folderType == string(access.ROOM_FILLING_FORMS)) {
		return apperr.Forbidden("cannot directly overwrite master form template without edit permission")
	}
	if folderType == "in_process_form_folder" {
		if !actor.IsAuthenticated || actor.UserID == "" {
			return apperr.Forbidden("anonymous visitor cannot overwrite personal form draft")
		}
		var isOwnDraft bool
		const ownSQL = `SELECT EXISTS (SELECT 1 FROM file_links WHERE linked_file_id = $1::uuid AND linked_for_user_id = $2::uuid)`
		if err := tx.QueryRow(ctx, ownSQL, file.ID, actor.UserID).Scan(&isOwnDraft); err != nil || !isOwnDraft {
			return apperr.Forbidden("cannot overwrite another user's form draft")
		}
	}
	return nil
}

func (svc *Service) appendCallbackVersionInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	actorUserID string,
	input EditorSaveInput,
	blobKey string,
	sha256Hex string,
	sizeBytes int64,
) (FileEntry, error) {
	updated, _, _, err := svc.appendCallbackVersionWithPrevSHAInTx(ctx, tx, existing, actorUserID, input, blobKey, sha256Hex, sizeBytes)
	return updated, err
}

func (svc *Service) appendCallbackVersionWithPrevSHAInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	actorUserID string,
	input EditorSaveInput,
	blobKey string,
	sha256Hex string,
	sizeBytes int64,
) (FileEntry, bool, string, error) {
	var blobStore *storage.BlobStorage
	if svc != nil {
		blobStore = svc.blobStore
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, blobStore, sha256Hex); err != nil {
		return FileEntry{}, false, "", err
	}
	creatorID := actorUserID
	if creatorID == "" {
		creatorID = existing.OwnerID
	}
	effComment := resolveCallbackVersionComment(input)
	if input.CallbackStatus == CALLBACK_STATUS_FORCESAVE && effComment == "autosave" && existing.CurrentVersion > 1 {
		coalesced, didMerge, prevSHA, mergeErr := tryCoalesceAutosaveVersionInTx(ctx, tx, existing, creatorID, input.ForcesaveType, blobKey, sha256Hex, sizeBytes)
		if mergeErr != nil || didMerge {
			return coalesced, didMerge, prevSHA, mergeErr
		}
	}
	inserted, err := insertNewCallbackVersionRowInTx(ctx, tx, existing, creatorID, input, effComment, blobKey, sha256Hex, sizeBytes)
	return inserted, false, "", err
}

func resolveCallbackVersionComment(input EditorSaveInput) string {
	trimmed := strings.TrimSpace(input.Comment)
	if input.CallbackStatus == CALLBACK_STATUS_FORCESAVE {
		if trimmed == "" || strings.EqualFold(trimmed, "forcesave") || strings.EqualFold(trimmed, "autosave") {
			return "autosave"
		}
	}
	return trimmed
}

func tryCoalesceAutosaveVersionInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	creatorID string,
	forcesaveType int,
	blobKey string,
	sha256Hex string,
	sizeBytes int64,
) (FileEntry, bool, string, error) {
	var curVer, curGroup int
	var prevSize int64
	var curCreator, curComment, prevSHA string
	const curSQL = `
SELECT version, version_group, size_bytes, created_by::text, comment, blob_sha256
FROM file_versions WHERE file_id = $1::uuid AND is_current = TRUE LIMIT 1 FOR UPDATE`
	if err := tx.QueryRow(ctx, curSQL, existing.ID).Scan(&curVer, &curGroup, &prevSize, &curCreator, &curComment, &prevSHA); err != nil {
		return FileEntry{}, false, "", nil
	}
	isAutosaveRow := curComment == "autosave" || strings.EqualFold(curComment, "forcesave")
	if curGroup != existing.VersionGroup || curCreator != creatorID || !isAutosaveRow {
		return FileEntry{}, false, "", nil
	}
	const updVerSQL = `
UPDATE file_versions
SET blob_key = $1, blob_sha256 = $2, size_bytes = $3, forcesave_type = $4, comment = 'autosave', created_at = NOW()
WHERE file_id = $5::uuid AND version = $6 AND is_current = TRUE`
	cmdTag, err := tx.Exec(ctx, updVerSQL, blobKey, sha256Hex, sizeBytes, forcesaveType, existing.ID, curVer)
	if err != nil {
		return FileEntry{}, false, "", apperr.Internal("vfs.tryCoalesceAutosaveVersionInTx update version", err)
	}
	if cmdTag.RowsAffected() != 1 {
		return FileEntry{}, false, "", nil
	}
	updated, err := finalizeCoalescedFileAndOpsInTx(ctx, tx, existing, creatorID, curVer, forcesaveType, blobKey, sha256Hex, sizeBytes, prevSize)
	if err != nil {
		return FileEntry{}, false, "", err
	}
	return updated, true, prevSHA, nil
}

func finalizeCoalescedFileAndOpsInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	creatorID string,
	curVer int,
	forcesaveType int,
	blobKey string,
	sha256Hex string,
	sizeBytes int64,
	prevSize int64,
) (FileEntry, error) {
	updated := existing
	updated.SizeBytes = sizeBytes
	updated.BlobSHA256 = sha256Hex
	const updFileSQL = `
UPDATE files SET size_bytes = $1, blob_key = $2, blob_sha256 = $3, forcesave_type = $4, updated_by = $5::uuid, updated_at = NOW()
WHERE id = $6::uuid RETURNING updated_at`
	if err := tx.QueryRow(ctx, updFileSQL, sizeBytes, blobKey, sha256Hex, forcesaveType, creatorID, existing.ID).Scan(&updated.UpdatedAt); err != nil {
		return FileEntry{}, apperr.Internal("vfs.tryCoalesceAutosaveVersionInTx update file", err)
	}
	if _, err := tx.Exec(ctx, "DELETE FROM collab_ops_log WHERE file_id = $1::uuid AND base_version <= $2", existing.ID, curVer); err != nil {
		return FileEntry{}, apperr.Internal("vfs.tryCoalesceAutosaveVersionInTx purge stale ops", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, existing.FolderID, 0, 0, sizeBytes-prevSize); err != nil {
		return FileEntry{}, err
	}
	return updated, nil
}

func insertNewCallbackVersionRowInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	creatorID string,
	input EditorSaveInput,
	effComment string,
	blobKey string,
	sha256Hex string,
	sizeBytes int64,
) (FileEntry, error) {
	nextVer := existing.CurrentVersion + 1
	nextGroup := existing.VersionGroup
	if input.CallbackStatus == CALLBACK_STATUS_MUST_SAVE {
		nextGroup = existing.VersionGroup + 1
	}
	if _, err := tx.Exec(ctx, "UPDATE file_versions SET is_current = FALSE WHERE file_id = $1::uuid AND is_current = TRUE", existing.ID); err != nil {
		return FileEntry{}, apperr.Internal("vfs.appendCallbackVersionInTx clear current", err)
	}
	const insSQL = `
INSERT INTO file_versions (file_id, version, version_group, is_current, blob_key, blob_sha256, size_bytes, forcesave_type, comment, created_by)
VALUES ($1::uuid, $2, $3, TRUE, $4, $5, $6, $7, $8, $9::uuid)`
	if _, err := tx.Exec(ctx, insSQL, existing.ID, nextVer, nextGroup, blobKey, sha256Hex, sizeBytes, input.ForcesaveType, effComment, creatorID); err != nil {
		return FileEntry{}, apperr.Internal("vfs.appendCallbackVersionInTx insert version", err)
	}
	if input.CallbackStatus == CALLBACK_STATUS_MUST_SAVE {
		if err := purgeCollabOpsBeforeVersionInTx(ctx, tx, existing.ID, nextVer); err != nil {
			return FileEntry{}, err
		}
	}
	return updateFileHeadForNewVersionInTx(ctx, tx, existing, creatorID, nextVer, nextGroup, input.ForcesaveType, blobKey, sha256Hex, sizeBytes)
}

func purgeCollabOpsBeforeVersionInTx(ctx context.Context, tx pgx.Tx, fileID string, nextVersion int) error {
	if _, err := tx.Exec(ctx, "DELETE FROM collab_ops_log WHERE file_id = $1::uuid AND base_version < $2", fileID, nextVersion); err != nil {
		return apperr.Internal("vfs.purgeCollabOpsBeforeVersionInTx delete", err)
	}
	return nil
}

func updateFileHeadForNewVersionInTx(
	ctx context.Context,
	tx pgx.Tx,
	existing FileEntry,
	creatorID string,
	nextVer int,
	nextGroup int,
	forcesaveType int,
	blobKey string,
	sha256Hex string,
	sizeBytes int64,
) (FileEntry, error) {
	const updSQL = `
UPDATE files SET current_version = $1, version_group = $2, size_bytes = $3, blob_key = $4, blob_sha256 = $5,
                 forcesave_type = $6, updated_by = $7::uuid, updated_at = NOW()
WHERE id = $8::uuid RETURNING updated_at`
	updated := existing
	updated.CurrentVersion = nextVer
	updated.VersionGroup = nextGroup
	updated.SizeBytes = sizeBytes
	updated.BlobSHA256 = sha256Hex
	if err := tx.QueryRow(ctx, updSQL, nextVer, nextGroup, sizeBytes, blobKey, sha256Hex, forcesaveType, creatorID, existing.ID).Scan(&updated.UpdatedAt); err != nil {
		return FileEntry{}, apperr.Internal("vfs.appendCallbackVersionInTx update file", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, existing.FolderID, 0, 0, sizeBytes); err != nil {
		return FileEntry{}, err
	}
	return updated, nil
}

const sealActiveVersionGroupSQL = `
UPDATE files fl
SET version_group = fl.version_group + 1
WHERE fl.id = $1::uuid
  AND EXISTS (
      SELECT 1 FROM file_versions fv
      WHERE fv.file_id = fl.id AND fv.is_current = TRUE AND fv.version_group = fl.version_group
  )`

// SealFileVersionGroup 手动收敛/封存当前文件的修订组（推进 version_group + 1 且不刷新 updated_at），使后续编辑归入全新修订组。
func (svc *Service) SealFileVersionGroup(ctx context.Context, actor AccessContext, fileID string) (FileEntry, error) {
	var updated FileEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, err := svc.loadAndVerifyEditableVersionTargetInTx(ctx, tx, actor, fileID, "insufficient permissions to seal version group")
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, sealActiveVersionGroupSQL, file.ID); err != nil {
			return apperr.Internal("vfs.SealFileVersionGroup update", err)
		}
		updated, err = loadHydratedFileInTx(ctx, tx, svc, file.ID, actor)
		return err
	})
	return updated, err
}

// SealVDRFile 在 VDR 房间内由房间管理员永久合规封存目标文件（推进 version_group + 1 并施加 system 永久只读锁）。
func (svc *Service) SealVDRFile(ctx context.Context, actor AccessContext, fileID string) (FileEntry, error) {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return FileEntry{}, apperr.Unauthorized("authentication required to seal VDR file")
	}
	var sealed FileEntry
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, _, loadErr := lockAndLoadFileInTx(ctx, tx, fileID, actor.UserID)
		if loadErr != nil {
			return loadErr
		}
		if file.RootFolderType == "trash_root" || file.RootFolderType == "archive_root" {
			return apperr.Forbidden("cannot seal file inside trash or archived room")
		}
		if file.RootRoomID == "" || file.RootRoomType != string(access.ROOM_VDR) {
			return apperr.BadRequest("compliance file sealing is restricted to Virtual Data Rooms")
		}
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, file.RootRoomID, true); err != nil {
			return err
		}
		lockerID, lockErr := queryFileLockerUserID(ctx, tx, file.ID)
		if lockErr != nil {
			return lockErr
		}
		if lockerID == "system" {
			sealed = file
			return nil
		}
		if _, execErr := tx.Exec(ctx, "UPDATE files SET version_group = version_group + 1, updated_at = NOW() WHERE id = $1::uuid", file.ID); execErr != nil {
			return apperr.Internal("vfs.SealVDRFile advance version_group", execErr)
		}
		if tagErr := attachSystemTagInTx(ctx, tx, "", "locked", "system", "file", file.ID, actor.UserID); tagErr != nil {
			return tagErr
		}
		var hydrateErr error
		sealed, hydrateErr = loadHydratedFileInTx(ctx, tx, svc, file.ID, actor)
		return hydrateErr
	})
	return sealed, err
}
