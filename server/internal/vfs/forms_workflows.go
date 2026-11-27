package vfs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/xlsxgen"
)

// FormOpenSession 返回打开 FillingFormsRoom 收集表单时的会话模式（登录个人草稿 vs 匿名零草稿内存填写）。
type FormOpenSession struct {
	TemplateFileID string     `json:"templateFileId"`
	IsSubmitOnly   bool       `json:"isSubmitOnly"`
	File           *FileEntry `json:"file,omitempty"`
	DraftFile      *FileEntry `json:"draftFile,omitempty"`
}

// FormSubmissionReceipt 返回表单提交完成后的流水号、归档结果文件与实时汇总 XLSX 文件 ID 及版本号。
type FormSubmissionReceipt struct {
	SubmissionID       string `json:"submissionId"`
	ResultNumber       int    `json:"resultNumber"`
	ResultFileID       string `json:"resultFileId"`
	ResultFileTitle    string `json:"resultFileTitle"`
	SummaryXlsxFileID  string `json:"summaryXlsxFileId,omitempty"`
	SummaryXlsxVersion int    `json:"summaryXlsxVersion,omitempty"`
}

// VDRRoleAssignmentInput 定义 VDR 顺序签批角色分配项。
type VDRRoleAssignmentInput struct {
	RoleName    string `json:"roleName"`
	UserID      string `json:"userId"`
	RoleColor   string `json:"roleColor"`
	SequenceNum int    `json:"sequenceNum"`
}

// VDRRoleStepStatus 描述单个 VDR 表单角色当前的流转状态（Draft / YourTurn / InProgress / Complete）。
type VDRRoleStepStatus struct {
	RoleName    string     `json:"roleName"`
	UserID      string     `json:"userId"`
	RoleColor   string     `json:"roleColor"`
	SequenceNum int        `json:"sequenceNum"`
	State       string     `json:"state"`
	OpenedAt    *time.Time `json:"openedAt,omitempty"`
	SubmittedAt *time.Time `json:"submittedAt,omitempty"`
}

// VDRRoleStepAdvanceOptions 传递 VDR 步骤流转时附带的本步骤表单字段、列顺序及汇总表输出回执。
type VDRRoleStepAdvanceOptions struct {
	Fields             map[string]string
	FieldOrder         []string
	SummaryXlsxFileID  *string
	SummaryXlsxVersion *int
}

type formFillingFlagDoc struct {
	StartFilling bool `json:"startFilling"`
}

type formPropertiesDoc struct {
	FormFilling   *formFillingFlagDoc          `json:"formFilling,omitempty"`
	FieldOrder    []string                     `json:"fieldOrder,omitempty"`
	VDRRoleFields map[string]map[string]string `json:"vdrRoleFields,omitempty"`
}

// VerifyCanInspectFormSubmissions 校验调用者是否允许查看表单全员提交回执：房间内要求 CanManageRoom，个人空间要求登录且 CanEditExisting。
func (svc *Service) VerifyCanInspectFormSubmissions(ctx context.Context, actor AccessContext, fileID string) error {
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		if strings.TrimSpace(actor.LinkToken) == "" {
			return apperr.Unauthorized("authentication required to inspect form submissions")
		}
		return apperr.Forbidden("external link visitors cannot inspect form submissions")
	}
	file, err := loadFileByID(ctx, svc.pool, fileID, actor.UserID)
	if err != nil {
		return err
	}
	if file.RootFolderType == "trash_root" {
		return apperr.Forbidden("cannot inspect form submissions for file in trash")
	}
	_, caps, err := svc.ResolveFileAccess(ctx, svc.pool, file, actor)
	if err != nil {
		return err
	}
	if file.RootRoomID != "" {
		if !caps.CanManageRoom {
			return apperr.Forbidden("only room managers can inspect room form submissions")
		}
		return nil
	}
	if !caps.CanEditExisting {
		return apperr.Forbidden("only form owner or editor can inspect personal form submissions")
	}
	return nil
}

// SetFormStartFilling 开启或暂停 FillingFormsRoom 内模板文件的收集状态（重新开启时自动清理旧个人草稿并回收零引用 Blob）。
func (svc *Service) SetFormStartFilling(ctx context.Context, actor AccessContext, templateFileID string, shouldStart bool, fieldOrders ...[]string) error {
	var purgedHashes, affectedDraftIDs []string
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		var err error
		affectedDraftIDs, purgedHashes, err = svc.applyFormStartFillingInTx(ctx, tx, actor, templateFileID, shouldStart, fieldOrders...)
		return err
	})
	if txErr == nil {
		svc.collectBlobsSafely(ctx, purgedHashes)
		for _, draftID := range affectedDraftIDs {
			svc.notifyReevaluateEntrySessions(ctx, "file", draftID, "form_draft_reset")
		}
		svc.notifyReevaluateEntrySessions(ctx, "file", templateFileID, "form_filling_toggled")
	}
	return txErr
}

func (svc *Service) applyFormStartFillingInTx(ctx context.Context, tx pgx.Tx, actor AccessContext, templateFileID string, shouldStart bool, fieldOrders ...[]string) ([]string, []string, error) {
	tplFile, err := loadFileByID(ctx, tx, templateFileID, actor.UserID)
	if err != nil {
		return nil, nil, err
	}
	if tplFile.RootRoomID == "" {
		return nil, nil, apperr.BadRequest("form collection workflow requires a FillingFormsRoom file")
	}
	if err := svc.verifyRoomManagerInTx(ctx, tx, actor, tplFile.RootRoomID, false); err != nil {
		return nil, nil, err
	}
	var affectedDraftIDs, purgedHashes []string
	if shouldStart {
		if affectedDraftIDs, purgedHashes, err = purgeExistingFormDraftsInTx(ctx, tx, templateFileID); err != nil {
			return nil, nil, err
		}
	} else if existingDrafts, listErr := queryUUIDStringList(ctx, tx, "SELECT linked_file_id::text FROM file_links WHERE source_file_id = $1::uuid", templateFileID); listErr == nil {
		affectedDraftIDs = existingDrafts
	}
	doc, err := loadFormPropertiesDoc(ctx, tx, templateFileID)
	if err != nil {
		return nil, nil, err
	}
	doc.FormFilling = &formFillingFlagDoc{StartFilling: shouldStart}
	if len(fieldOrders) > 0 && len(fieldOrders[0]) > 0 {
		doc.FieldOrder = normalizeFieldOrderList(fieldOrders[0])
	}
	return affectedDraftIDs, purgedHashes, saveFormPropertiesDocInTx(ctx, tx, templateFileID, doc)
}

func loadFormPropertiesDoc(ctx context.Context, querier db.Querier, fileID string) (formPropertiesDoc, error) {
	var rawJSON []byte
	err := querier.QueryRow(ctx, "SELECT data_json FROM form_properties WHERE file_id = $1::uuid", fileID).Scan(&rawJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return formPropertiesDoc{}, nil
	}
	if err != nil {
		return formPropertiesDoc{}, apperr.Internal("vfs.loadFormPropertiesDoc query", err)
	}
	var doc formPropertiesDoc
	if len(rawJSON) > 0 {
		if unmarshalErr := json.Unmarshal(rawJSON, &doc); unmarshalErr != nil {
			return formPropertiesDoc{}, nil
		}
	}
	return doc, nil
}

func saveFormPropertiesDocInTx(ctx context.Context, tx pgx.Tx, fileID string, doc formPropertiesDoc) error {
	encoded, err := json.Marshal(doc)
	if err != nil {
		return apperr.Internal("vfs.saveFormPropertiesDocInTx marshal", err)
	}
	const upsertSQL = `
INSERT INTO form_properties (file_id, data_json, updated_at)
VALUES ($1::uuid, $2::jsonb, NOW())
ON CONFLICT (file_id) DO UPDATE SET data_json = EXCLUDED.data_json, updated_at = NOW()`
	if _, err := tx.Exec(ctx, upsertSQL, fileID, string(encoded)); err != nil {
		return apperr.Internal("vfs.saveFormPropertiesDocInTx upsert", err)
	}
	return nil
}

func copyClonedFormTemplatePropertiesInTx(ctx context.Context, tx pgx.Tx, srcFileID string, destFileID string) error {
	if srcFileID == destFileID {
		return nil
	}
	var rawJSON []byte
	err := tx.QueryRow(ctx, "SELECT data_json FROM form_properties WHERE file_id = $1::uuid", srcFileID).Scan(&rawJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return apperr.Internal("vfs.copyClonedFormTemplatePropertiesInTx query", err)
	}
	var srcDoc formPropertiesDoc
	if len(rawJSON) > 0 {
		if unmarshalErr := json.Unmarshal(rawJSON, &srcDoc); unmarshalErr != nil {
			return nil
		}
	}
	clonedDoc := formPropertiesDoc{
		FormFilling: &formFillingFlagDoc{StartFilling: false},
		FieldOrder:  normalizeFieldOrderList(srcDoc.FieldOrder),
	}
	return saveFormPropertiesDocInTx(ctx, tx, destFileID, clonedDoc)
}

func persistFormFieldOrderInTx(ctx context.Context, tx pgx.Tx, fileID string, rawOrder []string) error {
	cleaned := normalizeFieldOrderList(rawOrder)
	if len(cleaned) == 0 {
		return nil
	}
	doc, err := loadFormPropertiesDoc(ctx, tx, fileID)
	if err != nil {
		return err
	}
	doc.FieldOrder = cleaned
	return saveFormPropertiesDocInTx(ctx, tx, fileID, doc)
}

func normalizeFieldOrderList(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, key := range raw {
		trimmed := strings.TrimSpace(key)
		if trimmed != "" && trimmed != "__fieldOrder" && !seen[trimmed] {
			seen[trimmed] = true
			out = append(out, trimmed)
		}
	}
	return out
}

func purgeExistingFormDraftsInTx(ctx context.Context, tx pgx.Tx, templateFileID string) ([]string, []string, error) {
	draftIDs, err := queryUUIDStringList(ctx, tx, "SELECT linked_file_id::text FROM file_links WHERE source_file_id = $1::uuid", templateFileID)
	if err != nil {
		return nil, nil, err
	}
	var allHashes []string
	for _, draftID := range draftIDs {
		hashes, delErr := deleteDraftFileAndUpdateUsageInTx(ctx, tx, draftID)
		if delErr != nil {
			return nil, nil, delErr
		}
		allHashes = append(allHashes, hashes...)
	}
	return draftIDs, allHashes, nil
}

func deleteDraftFileAndUpdateUsageInTx(ctx context.Context, tx pgx.Tx, draftID string) ([]string, error) {
	var folderID string
	err := tx.QueryRow(ctx, "SELECT folder_id::text FROM files WHERE id = $1::uuid", draftID).Scan(&folderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperr.Internal("vfs.deleteDraftFileAndUpdateUsageInTx query folder", err)
	}
	hashes, hashErr := collectFileBlobHashesInTx(ctx, tx, draftID)
	if hashErr != nil {
		hashes = nil
	}
	totalBytes, err := sumAllVersionBytesForFile(ctx, tx, draftID)
	if err != nil {
		return nil, err
	}
	if err := purgePolymorphicEntryMetadataAndGrantsInTx(ctx, tx, nil, []string{draftID}); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM files WHERE id = $1::uuid", draftID); err != nil {
		return nil, apperr.Internal("vfs.deleteDraftFileAndUpdateUsageInTx delete draft", err)
	}
	return hashes, propagateFolderUsageDelta(ctx, tx, folderID, -1, 0, -totalBytes)
}

// OpenFormForFilling 打开已开始收集的表单：已登录用户克隆/复用 "{姓名} - {原文件名}" 个人草稿，匿名外链返回 IsSubmitOnly=true。
func (svc *Service) OpenFormForFilling(ctx context.Context, actor AccessContext, templateFileID string) (FormOpenSession, error) {
	var sessionOut FormOpenSession
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		tplFile, blobKey, err := loadAndCheckStartedFormInTx(ctx, tx, svc, actor, templateFileID)
		if err != nil {
			return err
		}
		if !actor.IsAuthenticated || actor.UserID == "" {
			if role, caps, accErr := svc.ResolveFileAccess(ctx, tx, tplFile, actor); accErr == nil {
				tplFile.EffectiveRole = role
				tplFile.Capabilities = caps
			}
			sessionOut = FormOpenSession{TemplateFileID: tplFile.ID, IsSubmitOnly: true, File: &tplFile}
			return nil
		}
		draft, err := svc.findOrCreatePersonalFormDraftInTx(ctx, tx, tplFile, blobKey, actor.UserID)
		if err != nil {
			return err
		}
		if role, caps, accErr := svc.ResolveFileAccess(ctx, tx, draft, actor); accErr == nil {
			draft.EffectiveRole = role
			draft.Capabilities = caps
		}
		sessionOut = FormOpenSession{TemplateFileID: tplFile.ID, IsSubmitOnly: false, File: &draft, DraftFile: &draft}
		return nil
	})
	return sessionOut, err
}

func loadAndCheckStartedFormInTx(
	ctx context.Context,
	tx pgx.Tx,
	svc *Service,
	actor AccessContext,
	templateFileID string,
) (FileEntry, string, error) {
	tplFile, blobKey, err := loadFileWithBlobKey(ctx, tx, templateFileID, actor.UserID)
	if err != nil {
		return FileEntry{}, "", err
	}
	_, caps, err := svc.ResolveFileAccess(ctx, tx, tplFile, actor)
	if err != nil || (!caps.CanFillForms && !caps.CanEditExisting) {
		return FileEntry{}, "", apperr.Forbidden("insufficient permissions to fill this form")
	}
	var isStarted bool
	if err := tx.QueryRow(ctx, "SELECT COALESCE((SELECT start_filling FROM form_properties WHERE file_id = $1::uuid), FALSE)", templateFileID).Scan(&isStarted); err != nil {
		return FileEntry{}, "", apperr.Internal("vfs.loadAndCheckStartedFormInTx check start_filling", err)
	}
	if !isStarted {
		return FileEntry{}, "", apperr.Forbidden("form has not started collecting responses yet")
	}
	return tplFile, blobKey, nil
}

func (svc *Service) findOrCreatePersonalFormDraftInTx(
	ctx context.Context,
	tx pgx.Tx,
	tplFile FileEntry,
	tplBlobKey string,
	userID string,
) (FileEntry, error) {
	var existingDraftID string
	err := tx.QueryRow(ctx,
		"SELECT linked_file_id::text FROM file_links WHERE source_file_id = $1::uuid AND linked_for_user_id = $2::uuid",
		tplFile.ID, userID,
	).Scan(&existingDraftID)
	if err == nil {
		return loadFileByID(ctx, tx, existingDraftID, userID)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return FileEntry{}, apperr.Internal("vfs.findOrCreatePersonalFormDraftInTx query link", err)
	}
	inProcessFolder, err := loadRoomSpecialSubfolderInTx(ctx, tx, tplFile.RootRoomID, "in_process_form_folder", userID)
	if err != nil {
		return FileEntry{}, err
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, tplFile.BlobSHA256); err != nil {
		return FileEntry{}, err
	}
	if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, inProcessFolder, tplFile.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	return svc.createAndLinkPersonalDraftFileInTx(ctx, tx, inProcessFolder, tplFile, tplBlobKey, userID)
}

func (svc *Service) createAndLinkPersonalDraftFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	inProcessFolder FolderEntry,
	tplFile FileEntry,
	tplBlobKey string,
	userID string,
) (FileEntry, error) {
	if _, lockErr := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "form_draft_dir:"+inProcessFolder.ID); lockErr != nil {
		return FileEntry{}, apperr.Internal("vfs.createAndLinkPersonalDraftFileInTx lock folder", lockErr)
	}
	userName, err := queryUserDisplayName(ctx, tx, userID)
	if err != nil {
		return FileEntry{}, err
	}
	draftTitle, err := allocatePersonalFormDraftTitleInTx(ctx, tx, inProcessFolder.ID, userName, tplFile.Title, userID)
	if err != nil {
		return FileEntry{}, err
	}
	blobRef := buildStoredBlobRef(tplBlobKey, tplFile.BlobSHA256, tplFile.SizeBytes)
	draftFile, err := svc.insertFreshFileAndFirstVersionInTx(ctx, tx, inProcessFolder, userID, draftTitle, tplFile.Ext, tplFile.MimeType, tplFile.ComponentKind, blobRef)
	if err != nil {
		return FileEntry{}, err
	}
	if err := bindFormTemplateFileRefInTx(ctx, tx, draftFile.ID, tplFile.ID); err != nil {
		return FileEntry{}, err
	}
	draftFile.FormTemplateFileID = tplFile.ID
	if _, err := tx.Exec(ctx,
		"INSERT INTO file_links (source_file_id, linked_file_id, linked_for_user_id) VALUES ($1::uuid, $2::uuid, $3::uuid)",
		tplFile.ID, draftFile.ID, userID,
	); err != nil {
		return FileEntry{}, apperr.Internal("vfs.findOrCreatePersonalFormDraftInTx bind link", err)
	}
	return draftFile, nil
}

func allocatePersonalFormDraftTitleInTx(
	ctx context.Context,
	tx pgx.Tx,
	folderID string,
	userName string,
	templateTitle string,
	userID string,
) (string, error) {
	baseCandidate := fmt.Sprintf("%s - %s", userName, templateTitle)
	_, hasDup, err := findFileInFolderByTitle(ctx, tx, folderID, baseCandidate, "")
	if err != nil {
		return "", err
	}
	if !hasDup {
		return baseCandidate, nil
	}
	for suffixIdx := 2; suffixIdx <= 500; suffixIdx++ {
		candidate := fmt.Sprintf("%s (%d) - %s", userName, suffixIdx, templateTitle)
		_, exists, checkErr := findFileInFolderByTitle(ctx, tx, folderID, candidate, "")
		if checkErr != nil {
			return "", checkErr
		}
		if !exists {
			return candidate, nil
		}
	}
	shortUID := userID
	if len(shortUID) > 8 {
		shortUID = shortUID[:8]
	}
	return fmt.Sprintf("%s (%s) - %s", userName, shortUID, templateTitle), nil
}

func bindFormTemplateFileRefInTx(ctx context.Context, tx pgx.Tx, childFileID string, templateFileID string) error {
	if _, err := tx.Exec(ctx, "UPDATE files SET form_template_file_id = $1::uuid WHERE id = $2::uuid", templateFileID, childFileID); err != nil {
		return apperr.Internal("vfs.bindFormTemplateFileRefInTx update", err)
	}
	return nil
}

type formSubmitArtifactTracker struct {
	unpinFns          []func()
	tempWrittenHashes []string
	purgedDraftHashes []string
	purgedDraftIDs    []string
}

func (tracker *formSubmitArtifactTracker) releasePins() {
	for _, fn := range tracker.unpinFns {
		fn()
	}
}

// SubmitFillingForm 提交已填写表单：强校验顺位与配额后归档至 Done 目录、清理草稿回收孤儿 Blob，并无阻塞更新汇总 .xlsx。
func (svc *Service) SubmitFillingForm(
	ctx context.Context,
	actor AccessContext,
	templateFileID string,
	fields map[string]string,
	submitterLabel string,
	submittedBytes []byte,
	fieldOrders ...[]string,
) (FormSubmissionReceipt, error) {
	var receipt FormSubmissionReceipt
	tracker := &formSubmitArtifactTracker{}
	var preStoredBlob *storage.StoredBlob
	if len(submittedBytes) > 0 {
		stored, unpin, writeErr := svc.blobStore.WriteStreamPinned(bytes.NewReader(submittedBytes))
		if writeErr != nil {
			return FormSubmissionReceipt{}, apperr.Internal("vfs.SubmitFillingForm write submitted blob", writeErr)
		}
		preStoredBlob = &stored
		tracker.unpinFns = append(tracker.unpinFns, unpin)
		tracker.tempWrittenHashes = append(tracker.tempWrittenHashes, stored.SHA256Hex)
	}
	var optionalOrder []string
	if len(fieldOrders) > 0 {
		optionalOrder = fieldOrders[0]
	}
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		var err error
		receipt, err = svc.submitFillingFormInTx(ctx, tx, actor, templateFileID, fields, submitterLabel, preStoredBlob, tracker, optionalOrder)
		return err
	})
	tracker.releasePins()
	if txErr != nil {
		svc.collectBlobsSafely(ctx, tracker.tempWrittenHashes)
		return FormSubmissionReceipt{}, txErr
	}
	svc.collectBlobsSafely(ctx, tracker.purgedDraftHashes)
	for _, draftID := range tracker.purgedDraftIDs {
		svc.notifyReevaluateEntrySessions(ctx, "file", draftID, "form_submitted")
	}
	return receipt, nil
}

func (svc *Service) submitFillingFormInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	templateFileID string,
	fields map[string]string,
	submitterLabel string,
	preStoredBlob *storage.StoredBlob,
	tracker *formSubmitArtifactTracker,
	fieldOrder []string,
) (FormSubmissionReceipt, error) {
	tplFile, tplBlobKey, err := loadAndCheckStartedFormInTx(ctx, tx, svc, actor, templateFileID)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	if err := verifyNotLockedByOtherInTx(ctx, tx, tplFile.ID, actor.UserID, false); err != nil {
		return FormSubmissionReceipt{}, err
	}
	hasRoles, isTurnAllowed, turnErr := evaluateVDRFormTurnAccess(ctx, tx, tplFile.ID, actor.UserID, false)
	if turnErr != nil {
		return FormSubmissionReceipt{}, turnErr
	}
	if hasRoles && !isTurnAllowed {
		return FormSubmissionReceipt{}, apperr.Forbidden("cannot submit form out of assigned VDR role sequence turn")
	}
	if len(fieldOrder) > 0 {
		if err := persistFormFieldOrderInTx(ctx, tx, tplFile.ID, fieldOrder); err != nil {
			return FormSubmissionReceipt{}, err
		}
	}
	doneFolder, err := ensureRoomFormDoneFolderInTx(ctx, tx, tplFile.RootRoomID, tplFile.OwnerID, actor.UserID)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	return svc.archiveAndRecordFormSubmissionInTx(ctx, tx, actor, doneFolder, tplFile, tplBlobKey, fields, submitterLabel, preStoredBlob, tracker)
}

func (svc *Service) archiveAndRecordFormSubmissionInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	doneFolder FolderEntry,
	tplFile FileEntry,
	tplBlobKey string,
	fields map[string]string,
	submitterLabel string,
	preStoredBlob *storage.StoredBlob,
	tracker *formSubmitArtifactTracker,
) (FormSubmissionReceipt, error) {
	nextNum, err := allocateNextFormResultNumberInTx(ctx, tx, tplFile.ID)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	archiveBlob, err := resolveAndPurgeDraftBeforeArchiveInTx(ctx, tx, tplFile, tplBlobKey, actor, preStoredBlob, tracker)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	resFile, err := svc.insertArchivedFormResultFileInTx(ctx, tx, doneFolder, tplFile, nextNum, archiveBlob, actor.UserID)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	subID, err := insertFormSubmissionRowInTx(ctx, tx, tplFile, resFile.ID, nextNum, actor, submitterLabel, fields)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	xlsxID, xlsxVer, err := svc.syncFormSummaryWorkbookInTx(ctx, tx, svc.blobStore, doneFolder, tplFile, tracker)
	if err != nil {
		return FormSubmissionReceipt{}, err
	}
	return FormSubmissionReceipt{
		SubmissionID: subID, ResultNumber: nextNum, ResultFileID: resFile.ID,
		ResultFileTitle: resFile.Title, SummaryXlsxFileID: xlsxID, SummaryXlsxVersion: xlsxVer,
	}, nil
}

func resolveAndPurgeDraftBeforeArchiveInTx(
	ctx context.Context,
	tx pgx.Tx,
	tplFile FileEntry,
	fallbackBlobKey string,
	actor AccessContext,
	preStoredBlob *storage.StoredBlob,
	tracker *formSubmitArtifactTracker,
) (storage.StoredBlob, error) {
	chosenBlob := buildStoredBlobRef(fallbackBlobKey, tplFile.BlobSHA256, tplFile.SizeBytes)
	if preStoredBlob != nil {
		chosenBlob = *preStoredBlob
	} else if actor.IsAuthenticated && actor.UserID != "" {
		if draftBlob, hasDraft := lookupUserDraftBlobRefInTx(ctx, tx, tplFile.ID, actor.UserID); hasDraft {
			chosenBlob = draftBlob
		}
	}
	if actor.IsAuthenticated && actor.UserID != "" {
		draftID, hashes, delErr := deleteUserFormDraftInTx(ctx, tx, tplFile.ID, actor.UserID)
		if delErr != nil {
			return storage.StoredBlob{}, delErr
		}
		if draftID != "" {
			tracker.purgedDraftIDs = append(tracker.purgedDraftIDs, draftID)
		}
		tracker.purgedDraftHashes = append(tracker.purgedDraftHashes, hashes...)
	}
	return chosenBlob, nil
}

func lookupUserDraftBlobRefInTx(ctx context.Context, tx pgx.Tx, templateFileID string, userID string) (storage.StoredBlob, bool) {
	var draftKey, draftSha string
	var draftSize int64
	const draftSQL = `
SELECT f.blob_key, f.blob_sha256, f.size_bytes
FROM file_links fl
JOIN files f ON f.id = fl.linked_file_id
WHERE fl.source_file_id = $1::uuid AND fl.linked_for_user_id = $2::uuid`
	if err := tx.QueryRow(ctx, draftSQL, templateFileID, userID).Scan(&draftKey, &draftSha, &draftSize); err == nil && draftKey != "" {
		return buildStoredBlobRef(draftKey, draftSha, draftSize), true
	}
	return storage.StoredBlob{}, false
}

func (svc *Service) insertArchivedFormResultFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	doneFolder FolderEntry,
	tplFile FileEntry,
	resultNumber int,
	archiveBlob storage.StoredBlob,
	actorUserID string,
) (FileEntry, error) {
	return svc.insertSubmittedFormInstanceFileInTx(ctx, tx, doneFolder, tplFile, resultNumber, archiveBlob, actorUserID)
}

func (svc *Service) insertSubmittedFormInstanceFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	doneFolder FolderEntry,
	tplFile FileEntry,
	resultNumber int,
	archiveBlob storage.StoredBlob,
	actorUserID string,
) (FileEntry, error) {
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, archiveBlob.SHA256Hex); err != nil {
		return FileEntry{}, err
	}
	if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, doneFolder, archiveBlob.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	creatorID := actorUserID
	if creatorID == "" {
		creatorID = tplFile.OwnerID
	}
	stem := strings.TrimSuffix(tplFile.Title, tplFile.Ext)
	dateStr := time.Now().UTC().Format("2006-01-02")
	resTitle := fmt.Sprintf("%d - %s (%s)%s", resultNumber, stem, dateStr, tplFile.Ext)
	resFile, err := svc.insertFreshFileAndFirstVersionInTx(ctx, tx, doneFolder, creatorID, resTitle, tplFile.Ext, tplFile.MimeType, tplFile.ComponentKind, archiveBlob)
	if err != nil {
		return FileEntry{}, err
	}
	if err := bindFormTemplateFileRefInTx(ctx, tx, resFile.ID, tplFile.ID); err != nil {
		return FileEntry{}, err
	}
	return resFile, nil
}

func allocateNextFormResultNumberInTx(ctx context.Context, tx pgx.Tx, templateFileID string) (int, error) {
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", templateFileID); err != nil {
		return 0, apperr.Internal("vfs.allocateNextFormResultNumberInTx lock", err)
	}
	var currentMax int
	if err := tx.QueryRow(ctx,
		"SELECT COALESCE(MAX(result_number), 0) FROM form_submissions WHERE template_file_id = $1::uuid",
		templateFileID,
	).Scan(&currentMax); err != nil {
		return 0, apperr.Internal("vfs.allocateNextFormResultNumberInTx max", err)
	}
	return currentMax + 1, nil
}

func deleteUserFormDraftInTx(ctx context.Context, tx pgx.Tx, templateFileID string, userID string) (string, []string, error) {
	var draftID string
	err := tx.QueryRow(ctx,
		"SELECT linked_file_id::text FROM file_links WHERE source_file_id = $1::uuid AND linked_for_user_id = $2::uuid",
		templateFileID, userID,
	).Scan(&draftID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, apperr.Internal("vfs.deleteUserFormDraftInTx find draft", err)
	}
	hashes, delErr := deleteDraftFileAndUpdateUsageInTx(ctx, tx, draftID)
	return draftID, hashes, delErr
}

func insertFormSubmissionRowInTx(
	ctx context.Context,
	tx pgx.Tx,
	tplFile FileEntry,
	resultFileID string,
	resultNum int,
	actor AccessContext,
	rawLabel string,
	fields map[string]string,
) (string, error) {
	label := strings.TrimSpace(rawLabel)
	if label == "" && actor.IsAuthenticated {
		fetchedName, err := queryUserDisplayName(ctx, tx, actor.UserID)
		if err == nil {
			label = fetchedName
		}
	}
	if label == "" {
		label = "Anonymous Visitor"
	}
	fieldsBytes, err := json.Marshal(fields)
	if err != nil {
		return "", apperr.Internal("vfs.insertFormSubmissionRowInTx marshal fields", err)
	}
	var subID string
	const sqlText = `
INSERT INTO form_submissions (room_id, template_file_id, result_file_id, result_number, submitted_by, submitter_label, fields_json)
VALUES ($1::uuid, $2::uuid, $3::uuid, $4, NULLIF($5, '')::uuid, $6, $7::jsonb)
RETURNING id::text`
	if err := tx.QueryRow(ctx, sqlText,
		tplFile.RootRoomID, tplFile.ID, resultFileID, resultNum, actor.UserID, label, string(fieldsBytes),
	).Scan(&subID); err != nil {
		return "", apperr.Internal("vfs.insertFormSubmissionRowInTx insert", err)
	}
	return subID, nil
}

const MAX_FORM_SUMMARY_ROWS = 5000

func (svc *Service) syncFormSummaryWorkbookInTx(
	ctx context.Context,
	tx pgx.Tx,
	blobStore *storage.BlobStorage,
	doneFolder FolderEntry,
	tplFile FileEntry,
	tracker *formSubmitArtifactTracker,
) (string, int, error) {
	var shouldSaveXlsx bool
	if err := tx.QueryRow(ctx, "SELECT COALESCE(save_form_as_xlsx, TRUE) FROM room_settings WHERE room_id = $1::uuid", tplFile.RootRoomID).Scan(&shouldSaveXlsx); err != nil || !shouldSaveXlsx {
		return "", 0, nil
	}
	tableRows, err := buildFormSubmissionsGrid(ctx, tx, tplFile.ID)
	if err != nil {
		return "", 0, err
	}
	xlsxBytes, err := xlsxgen.BuildSimpleWorkbook("Responses", tableRows)
	if err != nil {
		return "", 0, apperr.Internal("vfs.syncFormSummaryWorkbookInTx build xlsx", err)
	}
	stored, unpin, err := blobStore.WriteStreamPinned(bytes.NewReader(xlsxBytes))
	if err != nil {
		return "", 0, apperr.Internal("vfs.syncFormSummaryWorkbookInTx write blob", err)
	}
	tracker.unpinFns = append(tracker.unpinFns, unpin)
	tracker.tempWrittenHashes = append(tracker.tempWrittenHashes, stored.SHA256Hex)
	xlsxTitle := strings.TrimSuffix(tplFile.Title, tplFile.Ext) + ".xlsx"
	xlsxEntry, err := svc.upsertFormSummaryWorkbookFileInTx(ctx, tx, doneFolder, tplFile.OwnerID, xlsxTitle, stored, tracker)
	if err != nil {
		return "", 0, err
	}
	return xlsxEntry.ID, xlsxEntry.CurrentVersion, nil
}

func (svc *Service) upsertFormSummaryWorkbookFileInTx(
	ctx context.Context,
	tx pgx.Tx,
	doneFolder FolderEntry,
	ownerUserID string,
	xlsxTitle string,
	stored storage.StoredBlob,
	tracker *formSubmitArtifactTracker,
) (FileEntry, error) {
	existing, hasExisting, err := findFileInFolderByTitle(ctx, tx, doneFolder.ID, xlsxTitle, ownerUserID)
	if err != nil {
		return FileEntry{}, err
	}
	if hasExisting {
		return svc.updateFormSummaryWorkbookInPlaceInTx(ctx, tx, doneFolder, existing, ownerUserID, stored, tracker)
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, stored.SHA256Hex); err != nil {
		return FileEntry{}, err
	}
	if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, doneFolder, stored.SizeBytes); err != nil {
		return FileEntry{}, err
	}
	const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	created, err := svc.insertFreshFileAndFirstVersionInTx(ctx, tx, doneFolder, ownerUserID, xlsxTitle, ".xlsx", xlsxMime, "et", stored)
	if err != nil {
		return FileEntry{}, err
	}
	if err := inheritCascadeMetadataToEntryInTx(ctx, tx, doneFolder.ID, "file", created.ID, ownerUserID); err != nil {
		return FileEntry{}, err
	}
	return created, nil
}

func (svc *Service) updateFormSummaryWorkbookInPlaceInTx(
	ctx context.Context,
	tx pgx.Tx,
	doneFolder FolderEntry,
	existing FileEntry,
	ownerUserID string,
	stored storage.StoredBlob,
	tracker *formSubmitArtifactTracker,
) (FileEntry, error) {
	lockedFile, _, err := lockAndLoadFileInTx(ctx, tx, existing.ID, ownerUserID)
	if err != nil {
		return FileEntry{}, err
	}
	if err := verifyAndLockBlobForWriteInTx(ctx, tx, svc.blobStore, stored.SHA256Hex); err != nil {
		return FileEntry{}, err
	}
	prevSize, prevVerSHA := queryCurrentVersionSizeAndHashInTx(ctx, tx, lockedFile)
	sizeDelta := stored.SizeBytes - prevSize
	if sizeDelta > 0 {
		if err := svc.checkStorageQuotaBeforeWriteWithReserved(ctx, tx, doneFolder, sizeDelta); err != nil {
			return FileEntry{}, err
		}
	}
	effOwnerID := resolveActorOrOwnerUUID(ownerUserID, lockedFile.OwnerID)
	updated, err := applyInPlaceSummaryWorkbookSQLInTx(ctx, tx, lockedFile, effOwnerID, stored, sizeDelta)
	if err != nil {
		return FileEntry{}, err
	}
	recordReplacedSummaryBlobs(tracker, lockedFile.BlobSHA256, prevVerSHA, stored.SHA256Hex)
	if svc != nil && svc.onAutosaveCoalescedFn != nil {
		svc.onAutosaveCoalescedFn(updated.ID, updated.CurrentVersion)
	}
	return updated, nil
}

func queryCurrentVersionSizeAndHashInTx(ctx context.Context, tx pgx.Tx, lockedFile FileEntry) (int64, string) {
	var curSize int64
	var curSHA string
	const sqlText = `SELECT size_bytes, blob_sha256 FROM file_versions WHERE file_id = $1::uuid AND is_current = TRUE LIMIT 1`
	if err := tx.QueryRow(ctx, sqlText, lockedFile.ID).Scan(&curSize, &curSHA); err == nil {
		return curSize, curSHA
	}
	return lockedFile.SizeBytes, lockedFile.BlobSHA256
}

func applyInPlaceSummaryWorkbookSQLInTx(
	ctx context.Context,
	tx pgx.Tx,
	lockedFile FileEntry,
	effOwnerID string,
	stored storage.StoredBlob,
	sizeDelta int64,
) (FileEntry, error) {
	const updVerSQL = `
UPDATE file_versions
SET blob_key = $1, blob_sha256 = $2, size_bytes = $3, comment = 'Auto-synced form responses summary', created_by = $4::uuid
WHERE file_id = $5::uuid AND is_current = TRUE`
	cmdTag, err := tx.Exec(ctx, updVerSQL, stored.BlobKey, stored.SHA256Hex, stored.SizeBytes, effOwnerID, lockedFile.ID)
	if err != nil {
		return FileEntry{}, apperr.Internal("vfs.applyInPlaceSummaryWorkbookSQLInTx update version", err)
	}
	if cmdTag.RowsAffected() == 0 {
		const insVerSQL = `
INSERT INTO file_versions (file_id, version, version_group, is_current, blob_key, blob_sha256, size_bytes, comment, created_by)
VALUES ($1::uuid, $2, $3, TRUE, $4, $5, $6, 'Auto-synced form responses summary', $7::uuid)`
		if _, insErr := tx.Exec(ctx, insVerSQL, lockedFile.ID, lockedFile.CurrentVersion, lockedFile.VersionGroup, stored.BlobKey, stored.SHA256Hex, stored.SizeBytes, effOwnerID); insErr != nil {
			return FileEntry{}, apperr.Internal("vfs.applyInPlaceSummaryWorkbookSQLInTx insert fallback version", insErr)
		}
	}
	const updFileSQL = `
UPDATE files SET size_bytes = $1, blob_key = $2, blob_sha256 = $3, updated_by = $4::uuid, updated_at = NOW()
WHERE id = $5::uuid RETURNING updated_at`
	updated := lockedFile
	updated.SizeBytes = stored.SizeBytes
	updated.BlobSHA256 = stored.SHA256Hex
	if err := tx.QueryRow(ctx, updFileSQL, stored.SizeBytes, stored.BlobKey, stored.SHA256Hex, effOwnerID, lockedFile.ID).Scan(&updated.UpdatedAt); err != nil {
		return FileEntry{}, apperr.Internal("vfs.applyInPlaceSummaryWorkbookSQLInTx update file", err)
	}
	if err := propagateFolderUsageDelta(ctx, tx, lockedFile.FolderID, 0, 0, sizeDelta); err != nil {
		return FileEntry{}, err
	}
	return updated, nil
}

func recordReplacedSummaryBlobs(tracker *formSubmitArtifactTracker, prevFileSHA string, prevVerSHA string, newSHA string) {
	if tracker == nil {
		return
	}
	if prevFileSHA != "" && prevFileSHA != newSHA {
		tracker.purgedDraftHashes = append(tracker.purgedDraftHashes, prevFileSHA)
	}
	if prevVerSHA != "" && prevVerSHA != newSHA && prevVerSHA != prevFileSHA {
		tracker.purgedDraftHashes = append(tracker.purgedDraftHashes, prevVerSHA)
	}
}

type formGridRowRec struct {
	num    int
	who    string
	when   string
	fields map[string]string
}

func buildFormSubmissionsGrid(ctx context.Context, tx pgx.Tx, templateFileID string) ([][]string, error) {
	records, fieldKeys, err := querySubmissionGridRecords(ctx, tx, templateFileID)
	if err != nil {
		return nil, err
	}
	grid := make([][]string, 0, len(records)+1)
	header := append([]string{"#", "Submitter", "SubmittedAt"}, fieldKeys...)
	grid = append(grid, header)
	for _, rec := range records {
		line := []string{fmt.Sprintf("%d", rec.num), rec.who, rec.when}
		for _, fieldKey := range fieldKeys {
			line = append(line, rec.fields[fieldKey])
		}
		grid = append(grid, line)
	}
	return grid, nil
}

const queryLimitedFormSubmissionsSQL = `
SELECT result_number, submitter_label, submitted_at, fields_json
FROM (
    SELECT result_number, submitter_label, submitted_at, fields_json
    FROM form_submissions
    WHERE template_file_id = $1::uuid
    ORDER BY result_number DESC
    LIMIT $2
) recent_subs
ORDER BY result_number ASC`

func querySubmissionGridRecords(ctx context.Context, tx pgx.Tx, templateFileID string) ([]formGridRowRec, []string, error) {
	doc, err := loadFormPropertiesDoc(ctx, tx, templateFileID)
	if err != nil {
		return nil, nil, err
	}
	rows, err := tx.Query(ctx, queryLimitedFormSubmissionsSQL, templateFileID, MAX_FORM_SUMMARY_ROWS)
	if err != nil {
		return nil, nil, apperr.Internal("vfs.querySubmissionGridRecords query", err)
	}
	defer rows.Close()

	var records []formGridRowRec
	keySet := make(map[string]bool)
	for rows.Next() {
		var rec formGridRowRec
		var ts time.Time
		var rawJSON []byte
		if scanErr := rows.Scan(&rec.num, &rec.who, &ts, &rawJSON); scanErr != nil {
			return nil, nil, apperr.Internal("vfs.querySubmissionGridRecords scan", scanErr)
		}
		rec.when = ts.UTC().Format(time.RFC3339)
		rec.fields = make(map[string]string)
		if json.Unmarshal(rawJSON, &rec.fields) == nil {
			delete(rec.fields, "__fieldOrder")
			for fieldKey := range rec.fields {
				keySet[fieldKey] = true
			}
		}
		records = append(records, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return records, orderSubmissionFieldColumns(doc.FieldOrder, keySet), nil
}

func orderSubmissionFieldColumns(savedOrder []string, keySet map[string]bool) []string {
	ordered := make([]string, 0, len(savedOrder)+len(keySet))
	seen := make(map[string]bool, len(savedOrder)+len(keySet))
	for _, col := range normalizeFieldOrderList(savedOrder) {
		seen[col] = true
		ordered = append(ordered, col)
	}
	remaining := make([]string, 0, len(keySet))
	for fieldKey := range keySet {
		if !seen[fieldKey] {
			remaining = append(remaining, fieldKey)
		}
	}
	sort.Slice(remaining, func(i int, j int) bool {
		return compareNaturalStrings(remaining[i], remaining[j])
	})
	return append(ordered, remaining...)
}

func compareNaturalStrings(left string, right string) bool {
	idxL, idxR := 0, 0
	for idxL < len(left) && idxR < len(right) {
		if isASCIIDigitByte(left[idxL]) && isASCIIDigitByte(right[idxR]) {
			endL := scanDigitRunEnd(left, idxL)
			endR := scanDigitRunEnd(right, idxR)
			if cmp := compareDigitRuns(left[idxL:endL], right[idxR:endR]); cmp != 0 {
				return cmp < 0
			}
			idxL, idxR = endL, endR
			continue
		}
		lowL, lowR := toLowerASCIIByte(left[idxL]), toLowerASCIIByte(right[idxR])
		if lowL != lowR {
			return lowL < lowR
		}
		if left[idxL] != right[idxR] {
			return left[idxL] < right[idxR]
		}
		idxL++
		idxR++
	}
	return len(left) < len(right)
}

func compareDigitRuns(runL string, runR string) int {
	sigL := strings.TrimLeft(runL, "0")
	sigR := strings.TrimLeft(runR, "0")
	if len(sigL) != len(sigR) {
		if len(sigL) < len(sigR) {
			return -1
		}
		return 1
	}
	if sigL != sigR {
		if sigL < sigR {
			return -1
		}
		return 1
	}
	if len(runL) != len(runR) {
		if len(runL) < len(runR) {
			return -1
		}
		return 1
	}
	return 0
}

func scanDigitRunEnd(str string, start int) int {
	pos := start
	for pos < len(str) && isASCIIDigitByte(str[pos]) {
		pos++
	}
	return pos
}

func isASCIIDigitByte(ch byte) bool {
	return ch >= '0' && ch <= '9'
}

func toLowerASCIIByte(ch byte) byte {
	if ch >= 'A' && ch <= 'Z' {
		return ch + ('a' - 'A')
	}
	return ch
}

type existingVDRRoleRow struct {
	roleName    string
	userID      string
	isSubmitted bool
}

// AssignVDRFormRoles 在 VDR 房间内为表单分配顺序角色签批映射（校验双唯一、十六进制颜色、被指派人存活及填表/编辑权限）。
func (svc *Service) AssignVDRFormRoles(
	ctx context.Context,
	actor AccessContext,
	formFileID string,
	assignments []VDRRoleAssignmentInput,
	fieldOrders ...[]string,
) ([]VDRRoleStepStatus, error) {
	normalized, normErr := normalizeAndValidateVDRRoleAssignments(assignments)
	if normErr != nil {
		return nil, normErr
	}
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		file, err := loadFileByID(ctx, tx, formFileID, actor.UserID)
		if err != nil {
			return err
		}
		if err := svc.verifyRoomManagerInTx(ctx, tx, actor, file.RootRoomID, true); err != nil {
			return err
		}
		lockerID, err := queryFileLockerUserID(ctx, tx, formFileID)
		if err != nil {
			return err
		}
		if lockerID == "system" {
			return apperr.Forbidden("completed VDR compliance form is permanently sealed by system")
		}
		if len(fieldOrders) > 0 && len(fieldOrders[0]) > 0 {
			if err := persistFormFieldOrderInTx(ctx, tx, formFileID, fieldOrders[0]); err != nil {
				return err
			}
		}
		return svc.mergeVDRRoleMappingsInTx(ctx, tx, file, normalized)
	})
	if err != nil {
		return nil, err
	}
	return svc.GetVDRFormRoleStates(ctx, actor, formFileID)
}

func normalizeAndValidateVDRRoleAssignments(assignments []VDRRoleAssignmentInput) ([]VDRRoleAssignmentInput, error) {
	if len(assignments) == 0 {
		return nil, apperr.BadRequest("at least one role assignment is required")
	}
	seenRoles := make(map[string]bool, len(assignments))
	seenUsers := make(map[string]bool, len(assignments))
	normalized := make([]VDRRoleAssignmentInput, 0, len(assignments))
	for _, item := range assignments {
		cleanRole := strings.TrimSpace(item.RoleName)
		cleanUser := strings.TrimSpace(item.UserID)
		if cleanRole == "" || cleanUser == "" {
			return nil, apperr.BadRequest("roleName and userId are required for each VDR role assignment")
		}
		if seenRoles[cleanRole] {
			return nil, apperr.BadRequest("duplicate roleName in VDR form role assignments")
		}
		if seenUsers[cleanUser] {
			return nil, apperr.BadRequest("duplicate userId in VDR form role assignments")
		}
		normColor, colorErr := normalizeVDRRoleHexColor(item.RoleColor)
		if colorErr != nil {
			return nil, colorErr
		}
		seenRoles[cleanRole] = true
		seenUsers[cleanUser] = true
		seqVal := item.SequenceNum
		if seqVal < 1 {
			seqVal = 1
		}
		normalized = append(normalized, VDRRoleAssignmentInput{
			RoleName: cleanRole, UserID: cleanUser, RoleColor: normColor, SequenceNum: seqVal,
		})
	}
	return normalized, nil
}

func normalizeVDRRoleHexColor(rawColor string) (string, error) {
	trimmed := strings.TrimSpace(rawColor)
	if trimmed == "" {
		return "#2563EB", nil
	}
	hexBody := strings.TrimPrefix(trimmed, "#")
	if len(hexBody) != 6 {
		return "", apperr.BadRequest("roleColor must be a 6-digit hexadecimal color (#RRGGBB)")
	}
	for i := 0; i < len(hexBody); i++ {
		ch := hexBody[i]
		isHex := (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
		if !isHex {
			return "", apperr.BadRequest("roleColor must be a 6-digit hexadecimal color (#RRGGBB)")
		}
	}
	return "#" + strings.ToUpper(hexBody), nil
}

func (svc *Service) mergeVDRRoleMappingsInTx(
	ctx context.Context,
	tx pgx.Tx,
	file FileEntry,
	assignments []VDRRoleAssignmentInput,
) error {
	existingRows, err := loadRawVDRRoleRowsInTx(ctx, tx, file.ID)
	if err != nil {
		return err
	}
	incomingKeys, completedRoles, err := validateRoleReassignmentsAgainstCompleted(existingRows, assignments)
	if err != nil {
		return err
	}
	if err := svc.verifyVDRAssigneesEligibleInTx(ctx, tx, file, assignments, completedRoles); err != nil {
		return err
	}
	for _, oldRow := range existingRows {
		key := oldRow.roleName + "\x00" + oldRow.userID
		if !oldRow.isSubmitted && !incomingKeys[key] {
			if _, err := tx.Exec(ctx,
				"DELETE FROM form_role_mappings WHERE form_file_id = $1::uuid AND role_name = $2 AND user_id = $3::uuid AND is_submitted = FALSE",
				file.ID, oldRow.roleName, oldRow.userID,
			); err != nil {
				return apperr.Internal("vfs.mergeVDRRoleMappingsInTx prune pending", err)
			}
		}
	}
	return upsertVDRRoleAssignmentRowsInTx(ctx, tx, file.ID, file.RootRoomID, assignments)
}

func (svc *Service) verifyVDRAssigneesEligibleInTx(
	ctx context.Context,
	tx pgx.Tx,
	file FileEntry,
	assignments []VDRRoleAssignmentInput,
	completedRoles map[string]string,
) error {
	for _, item := range assignments {
		if doneUser, isDone := completedRoles[item.RoleName]; isDone && doneUser == item.UserID {
			continue
		}
		var userStatus, portalTypeStr string
		const checkUserSQL = `SELECT status, portal_type FROM users WHERE id = $1::uuid FOR SHARE`
		if err := tx.QueryRow(ctx, checkUserSQL, item.UserID).Scan(&userStatus, &portalTypeStr); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apperr.BadRequest("assigned user not found")
			}
			return apperr.BadRequest("invalid assigned userId")
		}
		if userStatus != "active" {
			return apperr.BadRequest("cannot assign VDR form role to inactive or terminated user")
		}
		assigneeActor := AccessContext{
			IsAuthenticated: true,
			UserID:          item.UserID,
			PortalType:      access.PortalUserType(strings.TrimSpace(portalTypeStr)),
		}
		_, caps, accErr := svc.ResolveFileAccess(ctx, tx, file, assigneeActor)
		if accErr != nil || (!caps.CanFillForms && !caps.CanEditExisting) {
			return apperr.BadRequest("assigned user lacks form-filling or editing permission on target VDR file")
		}
	}
	return nil
}

func loadRawVDRRoleRowsInTx(ctx context.Context, tx pgx.Tx, formFileID string) ([]existingVDRRoleRow, error) {
	rows, err := tx.Query(ctx,
		"SELECT role_name, user_id::text, is_submitted FROM form_role_mappings WHERE form_file_id = $1::uuid",
		formFileID,
	)
	if err != nil {
		return nil, apperr.Internal("vfs.loadRawVDRRoleRowsInTx query", err)
	}
	defer rows.Close()
	var list []existingVDRRoleRow
	for rows.Next() {
		var rec existingVDRRoleRow
		if scanErr := rows.Scan(&rec.roleName, &rec.userID, &rec.isSubmitted); scanErr != nil {
			return nil, apperr.Internal("vfs.loadRawVDRRoleRowsInTx scan", scanErr)
		}
		list = append(list, rec)
	}
	return list, rows.Err()
}

func validateRoleReassignmentsAgainstCompleted(
	existing []existingVDRRoleRow,
	assignments []VDRRoleAssignmentInput,
) (map[string]bool, map[string]string, error) {
	completedByRole := make(map[string]string)
	for _, row := range existing {
		if row.isSubmitted {
			completedByRole[row.roleName] = row.userID
		}
	}
	incomingKeys := make(map[string]bool, len(assignments))
	for _, item := range assignments {
		cleanRole := strings.TrimSpace(item.RoleName)
		cleanUser := strings.TrimSpace(item.UserID)
		if cleanRole == "" || cleanUser == "" {
			return nil, nil, apperr.BadRequest("roleName and userId are required for each VDR role assignment")
		}
		if doneUser, hasDone := completedByRole[cleanRole]; hasDone && doneUser != cleanUser {
			return nil, nil, apperr.Conflict("cannot reassign an already completed VDR form role step")
		}
		incomingKeys[cleanRole+"\x00"+cleanUser] = true
	}
	return incomingKeys, completedByRole, nil
}

func upsertVDRRoleAssignmentRowsInTx(
	ctx context.Context,
	tx pgx.Tx,
	formFileID string,
	roomID string,
	assignments []VDRRoleAssignmentInput,
) error {
	const upsertSQL = `
INSERT INTO form_role_mappings (form_file_id, room_id, role_name, user_id, role_color, sequence_num)
VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6)
ON CONFLICT (form_file_id, role_name, user_id)
DO UPDATE SET role_color = EXCLUDED.role_color, sequence_num = EXCLUDED.sequence_num`
	for _, item := range assignments {
		if _, err := tx.Exec(ctx, upsertSQL, formFileID, roomID, item.RoleName, item.UserID, item.RoleColor, item.SequenceNum); err != nil {
			return apperr.Internal("vfs.AssignVDRFormRoles upsert", err)
		}
	}
	return nil
}

// GetVDRFormRoleStates 查询 VDR 表单各角色步骤状态（Draft -> YourTurn -> InProgress -> Complete）。
func (svc *Service) GetVDRFormRoleStates(ctx context.Context, actor AccessContext, formFileID string) ([]VDRRoleStepStatus, error) {
	file, err := loadFileByID(ctx, svc.pool, formFileID, actor.UserID)
	if err != nil {
		return nil, err
	}
	_, caps, err := svc.ResolveFileAccess(ctx, svc.pool, file, actor)
	if err != nil || !caps.CanRead {
		return nil, apperr.Forbidden("insufficient permissions to view VDR form roles")
	}
	return computeVDRFormRoleStates(ctx, svc.pool, formFileID)
}

func computeVDRFormRoleStates(ctx context.Context, querier db.Querier, formFileID string) ([]VDRRoleStepStatus, error) {
	rows, err := querier.Query(ctx, `
SELECT role_name, user_id::text, role_color, sequence_num, opened_at, submitted_at, is_submitted
FROM form_role_mappings WHERE form_file_id = $1::uuid ORDER BY sequence_num ASC, role_name ASC`, formFileID)
	if err != nil {
		return nil, apperr.Internal("vfs.computeVDRFormRoleStates query", err)
	}
	defer rows.Close()

	var rawItems []VDRRoleStepStatus
	activeSeq := 0
	for rows.Next() {
		var st VDRRoleStepStatus
		var isSub bool
		if err := rows.Scan(&st.RoleName, &st.UserID, &st.RoleColor, &st.SequenceNum, &st.OpenedAt, &st.SubmittedAt, &isSub); err != nil {
			return nil, apperr.Internal("vfs.computeVDRFormRoleStates scan", err)
		}
		if isSub {
			st.State = "Complete"
		} else if activeSeq == 0 || st.SequenceNum == activeSeq {
			activeSeq = st.SequenceNum
			if st.OpenedAt != nil {
				st.State = "InProgress"
			} else {
				st.State = "YourTurn"
			}
		} else {
			st.State = "Draft"
		}
		rawItems = append(rawItems, st)
	}
	return rawItems, rows.Err()
}

// AdvanceVDRFormRoleStep 由当前轮到的成员标记打开（action="open" -> InProgress）或完成提交（action="submit" -> Complete），并在全部完成封存时归档提交记录与汇总 .xlsx。
func (svc *Service) AdvanceVDRFormRoleStep(
	ctx context.Context,
	actor AccessContext,
	formFileID string,
	roleName string,
	action string,
	opts ...VDRRoleStepAdvanceOptions,
) ([]VDRRoleStepStatus, error) {
	var advOpt VDRRoleStepAdvanceOptions
	if len(opts) > 0 {
		advOpt = opts[0]
	}
	tracker := &formSubmitArtifactTracker{}
	txErr := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		return svc.advanceVDRRoleStepInTx(ctx, tx, actor, formFileID, roleName, action, &advOpt, tracker)
	})
	tracker.releasePins()
	if txErr != nil {
		svc.collectBlobsSafely(ctx, tracker.tempWrittenHashes)
		return nil, txErr
	}
	svc.collectBlobsSafely(ctx, tracker.purgedDraftHashes)
	return svc.GetVDRFormRoleStates(ctx, actor, formFileID)
}

func (svc *Service) advanceVDRRoleStepInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	formFileID string,
	roleName string,
	action string,
	advOpt *VDRRoleStepAdvanceOptions,
	tracker *formSubmitArtifactTracker,
) error {
	if err := svc.lockAndVerifyVDRFormStepAccessInTx(ctx, tx, formFileID, actor); err != nil {
		return err
	}
	states, err := computeVDRFormRoleStates(ctx, tx, formFileID)
	if err != nil {
		return err
	}
	matched := findActorCurrentStep(states, roleName, actor.UserID)
	if matched == nil {
		return apperr.Forbidden("specified VDR form role does not belong to you")
	}
	if matched.State == "Draft" {
		return apperr.Conflict("previous sequence step has not completed yet")
	}
	if matched.State == "Complete" {
		return apperr.Conflict("this VDR form role step is already submitted")
	}
	if err := recordVDRRoleStepFieldsInTx(ctx, tx, formFileID, roleName, advOpt.Fields, advOpt.FieldOrder); err != nil {
		return err
	}
	return svc.persistRoleStepActionInTx(ctx, tx, actor, formFileID, roleName, action, advOpt, tracker)
}

func (svc *Service) lockAndVerifyVDRFormStepAccessInTx(
	ctx context.Context,
	tx pgx.Tx,
	formFileID string,
	actor AccessContext,
) error {
	lockedFile, _, err := lockAndLoadFileInTx(ctx, tx, formFileID, actor.UserID)
	if err != nil {
		return err
	}
	if lockedFile.RootFolderType == "trash_root" || lockedFile.RootFolderType == "archive_root" {
		return apperr.Forbidden("cannot advance VDR form workflow in trash or archived room")
	}
	_, caps, accessErr := svc.ResolveFileAccess(ctx, tx, lockedFile, actor)
	if accessErr != nil || !caps.CanRead || (!caps.CanFillForms && !caps.CanEditExisting) {
		return apperr.Forbidden("insufficient permissions to access or fill this VDR form")
	}
	lockerID, err := queryFileLockerUserID(ctx, tx, formFileID)
	if err != nil {
		return err
	}
	if lockerID == "system" {
		return apperr.Forbidden("completed VDR compliance form is permanently sealed by system")
	}
	return nil
}

func findActorCurrentStep(states []VDRRoleStepStatus, roleName string, userID string) *VDRRoleStepStatus {
	for idx := range states {
		if states[idx].RoleName == roleName && states[idx].UserID == userID {
			return &states[idx]
		}
	}
	return nil
}

func recordVDRRoleStepFieldsInTx(
	ctx context.Context,
	tx pgx.Tx,
	formFileID string,
	roleName string,
	stepFields map[string]string,
	fieldOrder []string,
) error {
	if len(stepFields) == 0 && len(fieldOrder) == 0 {
		return nil
	}
	doc, err := loadFormPropertiesDoc(ctx, tx, formFileID)
	if err != nil {
		return err
	}
	if len(fieldOrder) > 0 {
		doc.FieldOrder = normalizeFieldOrderList(fieldOrder)
	}
	if len(stepFields) > 0 {
		if doc.VDRRoleFields == nil {
			doc.VDRRoleFields = make(map[string]map[string]string)
		}
		roleMap := doc.VDRRoleFields[roleName]
		if roleMap == nil {
			roleMap = make(map[string]string, len(stepFields))
		}
		for key, val := range stepFields {
			roleMap[key] = val
		}
		doc.VDRRoleFields[roleName] = roleMap
	}
	return saveFormPropertiesDocInTx(ctx, tx, formFileID, doc)
}

func (svc *Service) persistRoleStepActionInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	formFileID string,
	roleName string,
	action string,
	advOpt *VDRRoleStepAdvanceOptions,
	tracker *formSubmitArtifactTracker,
) error {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "open":
		_, err := tx.Exec(ctx,
			"UPDATE form_role_mappings SET opened_at = COALESCE(opened_at, NOW()) WHERE form_file_id = $1::uuid AND role_name = $2 AND user_id = $3::uuid",
			formFileID, roleName, actor.UserID,
		)
		return err
	case "submit":
		cmdTag, err := tx.Exec(ctx,
			"UPDATE form_role_mappings SET opened_at = COALESCE(opened_at, NOW()), submitted_at = NOW(), is_submitted = TRUE WHERE form_file_id = $1::uuid AND role_name = $2 AND user_id = $3::uuid AND is_submitted = FALSE",
			formFileID, roleName, actor.UserID,
		)
		if err != nil {
			return apperr.Internal("vfs.persistRoleStepActionInTx submit step", err)
		}
		if cmdTag.RowsAffected() != 1 {
			return apperr.Conflict("this VDR form role step is already submitted")
		}
		return svc.sealAndLockVDRFormIfCompletedInTx(ctx, tx, actor, formFileID, advOpt, tracker)
	default:
		return apperr.BadRequest("action must be 'open' or 'submit'")
	}
}

func (svc *Service) sealAndLockVDRFormIfCompletedInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	formFileID string,
	advOpt *VDRRoleStepAdvanceOptions,
	tracker *formSubmitArtifactTracker,
) error {
	var totalSteps, submittedSteps int
	const countSQL = `
SELECT COUNT(*), COALESCE(SUM(CASE WHEN is_submitted THEN 1 ELSE 0 END), 0)
FROM form_role_mappings WHERE form_file_id = $1::uuid`
	if err := tx.QueryRow(ctx, countSQL, formFileID).Scan(&totalSteps, &submittedSteps); err != nil {
		return apperr.Internal("vfs.sealAndLockVDRFormIfCompletedInTx count", err)
	}
	if totalSteps == 0 || submittedSteps < totalSteps {
		return nil
	}
	if _, err := tx.Exec(ctx, "UPDATE files SET version_group = version_group + 1, updated_at = NOW() WHERE id = $1::uuid", formFileID); err != nil {
		return apperr.Internal("vfs.sealAndLockVDRFormIfCompletedInTx seal version_group", err)
	}
	if err := attachSystemTagInTx(ctx, tx, "", "locked", "system", "file", formFileID, actor.UserID); err != nil {
		return err
	}
	return svc.recordSealedVDRFormSubmissionInTx(ctx, tx, actor, formFileID, advOpt, tracker)
}

func (svc *Service) recordSealedVDRFormSubmissionInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	formFileID string,
	advOpt *VDRRoleStepAdvanceOptions,
	tracker *formSubmitArtifactTracker,
) error {
	formFile, err := loadFileByID(ctx, tx, formFileID, actor.UserID)
	if err != nil {
		return err
	}
	mergedFields, err := collectMergedVDRRoleFieldsInTx(ctx, tx, formFileID)
	if err != nil {
		return err
	}
	nextNum, err := allocateNextFormResultNumberInTx(ctx, tx, formFile.ID)
	if err != nil {
		return err
	}
	if _, err := insertFormSubmissionRowInTx(ctx, tx, formFile, formFile.ID, nextNum, actor, "", mergedFields); err != nil {
		return err
	}
	if svc.blobStore == nil || formFile.RootRoomID == "" {
		return nil
	}
	doneFolder, err := ensureRoomFormDoneFolderInTx(ctx, tx, formFile.RootRoomID, formFile.OwnerID, actor.UserID)
	if err != nil {
		return err
	}
	xlsxID, xlsxVer, err := svc.syncFormSummaryWorkbookInTx(ctx, tx, svc.blobStore, doneFolder, formFile, tracker)
	if err != nil {
		return err
	}
	if advOpt != nil {
		if advOpt.SummaryXlsxFileID != nil {
			*advOpt.SummaryXlsxFileID = xlsxID
		}
		if advOpt.SummaryXlsxVersion != nil {
			*advOpt.SummaryXlsxVersion = xlsxVer
		}
	}
	return nil
}

func collectMergedVDRRoleFieldsInTx(ctx context.Context, tx pgx.Tx, formFileID string) (map[string]string, error) {
	doc, err := loadFormPropertiesDoc(ctx, tx, formFileID)
	if err != nil {
		return nil, err
	}
	states, err := computeVDRFormRoleStates(ctx, tx, formFileID)
	if err != nil {
		return nil, err
	}
	merged := make(map[string]string)
	seenRole := make(map[string]bool, len(states))
	for _, st := range states {
		seenRole[st.RoleName] = true
		for key, val := range doc.VDRRoleFields[st.RoleName] {
			merged[key] = val
		}
	}
	for roleKey, kv := range doc.VDRRoleFields {
		if !seenRole[roleKey] {
			for key, val := range kv {
				merged[key] = val
			}
		}
	}
	return merged, nil
}

func ensureRoomFormDoneFolderInTx(
	ctx context.Context,
	tx pgx.Tx,
	roomID string,
	roomOwnerID string,
	viewerID string,
) (FolderEntry, error) {
	if existing, err := loadRoomSpecialSubfolderInTx(ctx, tx, roomID, "form_done_folder", viewerID); err == nil {
		return existing, nil
	}
	roomFolder, err := loadFolderByID(ctx, tx, roomID, viewerID)
	if err != nil {
		return FolderEntry{}, err
	}
	creatorID := resolveActorOrOwnerUUID(roomOwnerID, roomFolder.OwnerID)
	return insertTypedSystemSubfolderInTx(ctx, tx, roomFolder, "form_done_folder", "Done", creatorID)
}

func evaluateVDRFormTurnAccess(
	ctx context.Context,
	querier db.Querier,
	fileID string,
	actorUserID string,
	canManageRoom bool,
) (bool, bool, error) {
	states, err := computeVDRFormRoleStates(ctx, querier, fileID)
	if err != nil || len(states) == 0 {
		return false, true, err
	}
	allCompleted := true
	isActorCurrentTurn := false
	for _, item := range states {
		if item.State != "Complete" {
			allCompleted = false
		}
		if item.UserID == actorUserID && (item.State == "YourTurn" || item.State == "InProgress") {
			isActorCurrentTurn = true
		}
	}
	if allCompleted {
		return true, false, nil
	}
	return true, isActorCurrentTurn || canManageRoom, nil
}

func loadRoomSpecialSubfolderInTx(ctx context.Context, querier db.Querier, roomID string, specialType string, viewerID string) (FolderEntry, error) {
	var subID string
	if err := querier.QueryRow(ctx,
		"SELECT id::text FROM folders WHERE parent_id = $1::uuid AND folder_type = $2 LIMIT 1",
		roomID, specialType,
	).Scan(&subID); err != nil {
		return FolderEntry{}, apperr.NotFound("special workflow folder not found: " + specialType)
	}
	return loadFolderByID(ctx, querier, subID, viewerID)
}

func queryUserDisplayName(ctx context.Context, querier db.Querier, userID string) (string, error) {
	var name string
	if err := querier.QueryRow(ctx, "SELECT display_name FROM users WHERE id = $1::uuid", userID).Scan(&name); err != nil {
		return "", apperr.NotFound("user not found")
	}
	return name, nil
}
