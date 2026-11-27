package httpapi_test

import (
	"archive/zip"
	"bytes"
	"compress/zlib"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

const STAGE_R5_SCHEMA = "stage_r5_it"

type r5TestHarness struct {
	testObj    *testing.T
	pool       *pgxpool.Pool
	httpSrv    *httptest.Server
	webhookSvc *webhooks.Service
}

func setupStageR5Harness(testObj *testing.T) *r5TestHarness {
	testObj.Helper()
	pool, scopedDSN := openStageR5Pool(testObj)
	tempRoot := testObj.TempDir()
	blobStore, err := storage.NewBlobStorage(tempRoot)
	if err != nil {
		pool.Close()
		testObj.Fatalf("init blob storage failed: %v", err)
	}
	chunkMgr := storage.NewChunkUploadManager(blobStore)
	cfg := buildTestServerConfig(scopedDSN)
	cfg.StorageRootDir = tempRoot
	authSvc := auth.NewService(pool, cfg.JWTSecret, security.NewBruteForceLimiter())
	vfsSvc := vfs.NewService(pool, blobStore, chunkMgr, cfg.JWTSecret)
	runner := vfs.NewAsyncTaskRunner(context.Background(), vfsSvc)
	wsHub := realtime.NewWorkspaceHub(pool, vfsSvc)
	collabHub := realtime.NewCollabHub(pool, vfsSvc)
	webhookSvc := webhooks.NewService(pool, true)
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, vfsSvc, httpapi.ServerDeps{
		BlobStore: blobStore, OpRunner: runner, WorkspaceHub: wsHub, CollabHub: collabHub, WebhookSvc: webhookSvc,
	})
	ts := httptest.NewServer(apiSrv.Handler())
	registerR5Cleanup(testObj, ts, runner, collabHub, wsHub, pool)
	return &r5TestHarness{testObj: testObj, pool: pool, httpSrv: ts, webhookSvc: webhookSvc}
}

func registerR5Cleanup(
	testObj *testing.T,
	ts *httptest.Server,
	runner *vfs.AsyncTaskRunner,
	collabHub *realtime.CollabHub,
	wsHub *realtime.WorkspaceHub,
	pool *pgxpool.Pool,
) {
	testObj.Cleanup(func() {
		ts.Close()
		runner.Shutdown()
		collabHub.Shutdown()
		wsHub.Shutdown()
		if _, cleanErr := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+STAGE_R5_SCHEMA+" CASCADE"); cleanErr != nil {
			testObj.Logf("cleanup warning: %v", cleanErr)
		}
		pool.Close()
	})
}

func openStageR5Pool(testObj *testing.T) (*pgxpool.Pool, string) {
	testObj.Helper()
	baseDSN := os.Getenv("DOCSPACE_DATABASE_URL")
	if strings.TrimSpace(baseDSN) == "" {
		baseDSN = config.DEFAULT_DATABASE_URL
	}
	ctx := context.Background()
	adminPool, err := db.OpenPool(ctx, baseDSN, 4, 1)
	if err != nil {
		testObj.Fatalf("open admin pool failed: %v", err)
	}
	resetSQL := fmt.Sprintf("DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s;", STAGE_R5_SCHEMA, STAGE_R5_SCHEMA)
	if _, err := adminPool.Exec(ctx, resetSQL); err != nil {
		adminPool.Close()
		testObj.Fatalf("reset schema failed: %v", err)
	}
	adminPool.Close()
	scopedDSN := baseDSN + "&search_path=" + STAGE_R5_SCHEMA + ",public"
	pool, err := db.OpenPool(ctx, scopedDSN, 12, 2)
	if err != nil {
		testObj.Fatalf("open scoped pool failed: %v", err)
	}
	if err := db.RunMigrations(ctx, pool); err != nil {
		pool.Close()
		testObj.Fatalf("run migrations failed: %v", err)
	}
	return pool, scopedDSN
}

func (harness *r5TestHarness) reqWithHeaders(
	method string,
	path string,
	bearer string,
	headers map[string]string,
	body any,
) (int, rawEnvelope) {
	harness.testObj.Helper()
	var bodyReader io.Reader
	if body != nil {
		rawBytes, err := encodePayloadBytes(body)
		if err != nil {
			harness.testObj.Fatalf("encode body failed: %v", err)
		}
		bodyReader = bytes.NewReader(rawBytes)
	}
	req, err := http.NewRequest(method, harness.httpSrv.URL+path, bodyReader)
	if err != nil {
		harness.testObj.Fatalf("new req failed: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for headerKey, headerVal := range headers {
		req.Header.Set(headerKey, headerVal)
	}
	return harness.doAndDecode(req, method, path)
}

func (harness *r5TestHarness) doAndDecode(req *http.Request, method string, path string) (int, rawEnvelope) {
	harness.testObj.Helper()
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		harness.testObj.Fatalf("do request %s %s failed: %v", method, path, err)
	}
	defer closeRespBody(harness.testObj, resp.Body)
	var env rawEnvelope
	if err := decodeEnvelopeStream(resp.Body, &env); err != nil {
		harness.testObj.Fatalf("decode envelope %s %s failed: %v", method, path, err)
	}
	return resp.StatusCode, env
}

func (harness *r5TestHarness) uploadRawBytes(folderID string, fileName string, bearer string, rawBytes []byte) vfs.FileEntry {
	harness.testObj.Helper()
	path := fmt.Sprintf("/api/v1/folders/%s/upload?fileName=%s", folderID, fileName)
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+path, bytes.NewReader(rawBytes))
	if err != nil {
		harness.testObj.Fatalf("new upload req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	req.Header.Set("Content-Type", "application/octet-stream")
	code, env := harness.doAndDecode(req, http.MethodPost, path)
	if code != http.StatusCreated && code != http.StatusOK {
		harness.testObj.Fatalf("upload %s failed: code=%d err=%+v", fileName, code, env.Error)
	}
	return decodeData[vfs.FileEntry](harness.testObj, env)
}

func (harness *r5TestHarness) waitOpDone(bearer string, opID string) vfs.AsyncOperationRecord {
	harness.testObj.Helper()
	deadline := time.Now().Add(6 * time.Second)
	for time.Now().Before(deadline) {
		_, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/ops", bearer, nil, nil)
		ops := decodeData[[]vfs.AsyncOperationRecord](harness.testObj, listEnv)
		for _, item := range ops {
			if item.ID == opID && (item.Status == "completed" || item.Status == "failed") {
				return item
			}
		}
		time.Sleep(60 * time.Millisecond)
	}
	harness.testObj.Fatalf("async op %s timed out", opID)
	return vfs.AsyncOperationRecord{}
}

func TestStageR5DeepHardeningEndToEnd(testObj *testing.T) {
	harness := setupStageR5Harness(testObj)
	_, setupEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/portal/setup", "", nil, auth.WizardSetupInput{
		Email: "owner@r5.local", DisplayName: "Owner R5", Password: "OwnerPass#2026", PortalTitle: "R5 Hardened",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken

	verifyR5SubfolderExternalLinkAncestorAccess(testObj, harness, ownerTok)
	verifyR5BulkMoveCopyCycleRestorePurgeAndSearch(testObj, harness, ownerTok)
	verifyR5AnonymousFormOpenAndTemplateOverwriteGuard(testObj, harness, ownerTok)
	verifyR5FileConversionCSVAndMultiPagePDF(testObj, harness, ownerTok)
	verifyR5GovernanceTFAPendingInvitePresetsAndScopes(testObj, harness, ownerTok)
}

func verifyR5SubfolderExternalLinkAncestorAccess(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "Public Share Room", RoomType: access.ROOM_PUBLIC,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	_, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/subfolders", ownerTok, nil, map[string]string{"title": "SharedBranch"})
	branch := decodeData[vfs.FolderEntry](testObj, subEnv)
	_, leafEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+branch.ID+"/subfolders", ownerTok, nil, map[string]string{"title": "DeepChild"})
	leaf := decodeData[vfs.FolderEntry](testObj, leafEnv)
	nestedFile := harness.uploadRawBytes(leaf.ID, "nested-spec.txt", ownerTok, []byte("nested-ancestor-ok"))

	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+branch.ID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_READ,
	})
	link := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)
	hdrs := map[string]string{"X-DocSpace-Link-Token": link.LinkToken}

	leafCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+leaf.ID, "", hdrs, nil)
	fileStatus := downloadRawStatus(testObj, harness, "/api/v1/files/"+nestedFile.ID+"/download", "", hdrs)
	if leafCode != http.StatusOK || fileStatus != http.StatusOK {
		testObj.Fatalf("expected subfolder external link to grant 200 on nested folder & file, got folder=%d file=%d", leafCode, fileStatus)
	}
}

func verifyR5BulkMoveCopyCycleRestorePurgeAndSearch(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, srcEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]string{"title": "SrcDir"})
	srcDir := decodeData[vfs.FolderEntry](testObj, srcEnv)
	_, childEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+srcDir.ID+"/subfolders", ownerTok, nil, map[string]string{"title": "InnerSub"})
	innerSub := decodeData[vfs.FolderEntry](testObj, childEnv)
	_, dstEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]string{"title": "DstDir"})
	dstDir := decodeData[vfs.FolderEntry](testObj, dstEnv)

	docSrc := harness.uploadRawBytes(srcDir.ID, "report-alpha.txt", ownerTok, []byte("version-new-payload"))
	docDst := harness.uploadRawBytes(dstDir.ID, "report-alpha.txt", ownerTok, []byte("old"))

	_, cycEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "move", FileIDs: []string{srcDir.ID}, TargetFolderID: innerSub.ID,
	})
	if harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, cycEnv).ID).Status != "failed" {
		testObj.Fatalf("moving parent folder into its own descendant must fail")
	}

	_, ovEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "copy", FileIDs: []string{docSrc.ID}, TargetFolderID: dstDir.ID, ConflictStrategy: "overwrite",
	})
	if rec := harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, ovEnv).ID); rec.Status != "completed" {
		testObj.Fatalf("bulk copy overwrite failed: %s", rec.ErrorText)
	}
	_, versEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+docDst.ID+"/versions", ownerTok, nil, nil)
	if len(decodeData[[]vfs.FileVersionRecord](testObj, versEnv)) != 2 {
		testObj.Fatalf("expected overwrite strategy to append v2 onto existing target file")
	}
	verifyR5SearchAndBulkTrashLifecycle(testObj, harness, ownerTok, srcDir.ID, docSrc.ID)
}

func verifyR5SearchAndBulkTrashLifecycle(testObj *testing.T, harness *r5TestHarness, ownerTok string, srcDirID string, docID string) {
	testObj.Helper()
	sCode, sEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/entries/search?q=report-alpha&section=@my", ownerTok, nil, nil)
	if sCode != http.StatusOK || len(decodeData[vfs.FolderListing](testObj, sEnv).Files) < 2 {
		testObj.Fatalf("expected recursive search to find matching files across subfolders, code=%d", sCode)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+docID, ownerTok, nil, nil)
	_, resOp := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "restore", FileIDs: []string{docID}, TargetFolderID: srcDirID,
	})
	if rec := harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, resOp).ID); rec.Status != "completed" {
		testObj.Fatalf("bulk restore failed: %s", rec.ErrorText)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+docID, ownerTok, nil, nil)
	_, purOp := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "purge", FileIDs: []string{docID},
	})
	if rec := harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, purOp).ID); rec.Status != "completed" {
		testObj.Fatalf("bulk purge failed: %s", rec.ErrorText)
	}
}

func verifyR5AnonymousFormOpenAndTemplateOverwriteGuard(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "Forms R5 Room", RoomType: access.ROOM_FILLING_FORMS,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	tplFile := harness.uploadRawBytes(room.ID, "intake-form.pdf", ownerTok, []byte("%PDF-1.4\nform-template"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+tplFile.ID+"/start-filling", ownerTok, nil, map[string]bool{"enabled": true})
	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_FILL_FORMS,
	})
	link := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)
	hdrs := map[string]string{"X-DocSpace-Link-Token": link.LinkToken}

	openCode, openEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tplFile.ID+"/open", "", hdrs, nil)
	openSess := decodeData[vfs.FormOpenSession](testObj, openEnv)
	if openCode != http.StatusOK || !openSess.IsSubmitOnly || openSess.File == nil || openSess.File.ID != tplFile.ID {
		testObj.Fatalf("expected anonymous external form open to return template with isSubmitOnly=true: code=%d sess=%+v", openCode, openSess)
	}
	cbCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+tplFile.ID+"/callback", "", hdrs, map[string]any{
		"status": vfs.CALLBACK_STATUS_FORCESAVE, "contentText": "tampered-template",
	})
	if cbCode != http.StatusForbidden {
		testObj.Fatalf("form_filling caller must be blocked (403) from overwriting master form template via callback, got %d", cbCode)
	}
}

func verifyR5FileConversionCSVAndMultiPagePDF(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	xlsxBytes := buildFormulaTestXLSX(testObj)
	sheetFile := harness.uploadRawBytes(myRootID, "finance.xlsx", ownerTok, xlsxBytes)
	csvRaw := downloadRawPathBytes(testObj, harness, "/api/v1/files/"+sheetFile.ID+"/download-as?format=csv", ownerTok)
	if strings.Contains(csvRaw, "SUM(") || !strings.Contains(csvRaw, "Item,Total\nAlpha,42") {
		testObj.Fatalf("expected RFC 4180 multi-row CSV without formula source leak, got %q", csvRaw)
	}

	var lines []string
	for i := 1; i <= 95; i++ {
		lines = append(lines, fmt.Sprintf("Line item %02d content", i))
	}
	tallDoc := harness.uploadRawBytes(myRootID, "long-notes.txt", ownerTok, []byte(strings.Join(lines, "\n")))
	pdfRaw := downloadRawPathBytes(testObj, harness, "/api/v1/files/"+tallDoc.ID+"/download-as?format=pdf", ownerTok)
	if !strings.Contains(pdfRaw, "/Count 3") {
		testObj.Fatalf("expected 95 lines (42/page) to produce 3-page PDF (/Count 3), got header=%q", pdfRaw[:min(240, len(pdfRaw))])
	}
	verifyFlateCompressedPDFUploadCheck(testObj, harness, ownerTok, myRootID)
}

func verifyFlateCompressedPDFUploadCheck(testObj *testing.T, harness *r5TestHarness, ownerTok string, myRootID string) {
	testObj.Helper()
	var zBuf bytes.Buffer
	zw := zlib.NewWriter(&zBuf)
	if _, err := zw.Write([]byte("BT (CompressedInvoiceToken2026) Tj ET")); err != nil {
		testObj.Fatalf("zlib write failed: %v", err)
	}
	if err := zw.Close(); err != nil {
		testObj.Fatalf("zlib close failed: %v", err)
	}
	rawPDF := append([]byte("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n"), zBuf.Bytes()...)
	rawPDF = append(rawPDF, []byte("\nendstream\nendobj\n%%EOF")...)
	uploaded := harness.uploadRawBytes(myRootID, "compressed.pdf", ownerTok, rawPDF)
	if uploaded.ID == "" {
		testObj.Fatalf("upload compressed pdf failed")
	}
}

func buildFormulaTestXLSX(testObj *testing.T) []byte {
	testObj.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	sst := `<?xml version="1.0" encoding="UTF-8"?><sst><si><t>Item</t></si><si><t>Total</t></si><si><t>Alpha</t></si></sst>`
	sheet := `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>` +
		`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
		`<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(C2:D2)</f><v>42</v></c></row>` +
		`</sheetData></worksheet>`
	writeZipFileEntry(testObj, zw, "xl/sharedStrings.xml", sst)
	writeZipFileEntry(testObj, zw, "xl/worksheets/sheet1.xml", sheet)
	if err := zw.Close(); err != nil {
		testObj.Fatalf("close zip failed: %v", err)
	}
	return buf.Bytes()
}

func writeZipFileEntry(testObj *testing.T, zw *zip.Writer, entryName string, content string) {
	testObj.Helper()
	writer, err := zw.Create(entryName)
	if err != nil {
		testObj.Fatalf("create zip entry failed: %v", err)
	}
	if _, err := writer.Write([]byte(content)); err != nil {
		testObj.Fatalf("write zip entry failed: %v", err)
	}
}

func downloadRawPathBytes(testObj *testing.T, harness *r5TestHarness, path string, bearer string) string {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+path, nil)
	if err != nil {
		testObj.Fatalf("new download req failed: %v", err)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		testObj.Fatalf("do download failed: %v", err)
	}
	defer closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusOK {
		testObj.Fatalf("expected HTTP 200 on %s, got %d", path, resp.StatusCode)
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		testObj.Fatalf("read download body failed: %v", err)
	}
	return string(raw)
}

func downloadRawStatus(testObj *testing.T, harness *r5TestHarness, path string, bearer string, headers map[string]string) int {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+path, nil)
	if err != nil {
		testObj.Fatalf("new download req failed: %v", err)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for headerKey, headerVal := range headers {
		req.Header.Set(headerKey, headerVal)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		testObj.Fatalf("do download failed: %v", err)
	}
	defer closeRespBody(testObj, resp.Body)
	return resp.StatusCode
}

func verifyR5GovernanceTFAPendingInvitePresetsAndScopes(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, setupTFAEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/setup", ownerTok, nil, nil)
	ownerBundle := decodeData[auth.TOTPSetupResponse](testObj, setupTFAEnv)
	_, meEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, nil, nil)
	if decodeData[auth.UserProfile](testObj, meEnv).IsTOTPEnabled {
		testObj.Fatalf("BeginTOTPSetup must stage pending secret without activating is_totp_enabled prematurely")
	}
	ownerCode, err := security.ComputeTOTPCodeAt(ownerBundle.SecretBase32, time.Now().UTC())
	if err != nil {
		testObj.Fatalf("compute owner totp failed: %v", err)
	}
	if cCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/confirm", ownerTok, nil, map[string]string{"code": ownerCode}); cCode != http.StatusOK {
		testObj.Fatalf("confirm owner totp failed: %d", cCode)
	}

	_, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, map[string]string{
		"name": "Onboarding Squad", "description": "Auto joined",
	})
	grpID := decodeData[auth.GroupRecord](testObj, grpEnv).ID
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "Onboarding Room", RoomType: access.ROOM_EDITING,
	})
	roomID := decodeData[vfs.FolderEntry](testObj, roomEnv).ID
	verifyR5InvitePresetsAndMandatoryTFAFlow(testObj, harness, ownerTok, grpID, roomID)
}

func verifyR5InvitePresetsAndMandatoryTFAFlow(testObj *testing.T, harness *r5TestHarness, ownerTok string, grpID string, roomID string) {
	testObj.Helper()
	_, invEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", ownerTok, nil, auth.CreateInviteLinkInput{
		TargetPortalType: "user", MaxUseCount: 5, ExpiresInHours: 24, PresetGroupIDs: []string{grpID}, PresetRoomIDs: []string{roomID}, PresetRoomRole: access.ROLE_EDITING,
	})
	inv := decodeData[auth.PortalInvitationLink](testObj, invEnv)
	_, regEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/accept", "", nil, auth.AcceptInviteInput{
		Token: inv.Token, Email: "newhire@r5.local", DisplayName: "New Hire", Password: "HirePass#2026",
	})
	hireTok := decodeData[auth.LoginResult](testObj, regEnv).AccessToken
	rCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, hireTok, nil, nil)
	if rCode != http.StatusOK {
		testObj.Fatalf("expected preset invite room to grant immediate room access (200), got %d", rCode)
	}
	verifyR5ProfileConflictAPIKeyAliasAndMandatoryTFA(testObj, harness, ownerTok, hireTok)
}

func verifyR5ProfileConflictAPIKeyAliasAndMandatoryTFA(testObj *testing.T, harness *r5TestHarness, ownerTok string, hireTok string) {
	testObj.Helper()
	dupCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/auth/me", hireTok, nil, map[string]string{"email": "owner@r5.local"})
	if dupCode != http.StatusConflict {
		testObj.Fatalf("expected duplicate email update to return 409 Conflict, got %d", dupCode)
	}
	keyCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, map[string]any{
		"name": "Legacy Alias Key", "scopes": []string{"people:read", "settings:write"},
	})
	if keyCode != http.StatusCreated {
		testObj.Fatalf("expected legacy scope aliases people:read & settings:write to succeed (201), got %d", keyCode)
	}

	totpMode := "totp"
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, auth.PortalSettingsPatch{TFAMode: &totpMode})
	loginCode, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: "newhire@r5.local", Password: "HirePass#2026",
	})
	loginRes := decodeData[auth.LoginResult](testObj, loginEnv)
	if loginCode != http.StatusOK || !loginRes.RequiresTfaSetup || loginRes.SecretBase32 == "" || loginRes.TfaSetupToken == "" {
		testObj.Fatalf("expected mandatory portal totp mode to trigger RequiresTfaSetup challenge, got code=%d res=%+v", loginCode, loginRes)
	}
	otpCode, err := security.ComputeTOTPCodeAt(loginRes.SecretBase32, time.Now().UTC())
	if err != nil {
		testObj.Fatalf("generate totp failed: %v", err)
	}
	enrCode, enrEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/tfa/enroll-complete", "", nil, auth.TFAEnrollCompleteInput{
		TFASetupToken: loginRes.TfaSetupToken, Code: otpCode,
	})
	if enrCode != http.StatusOK || decodeData[auth.LoginResult](testObj, enrEnv).AccessToken == "" {
		testObj.Fatalf("enroll-complete failed: code=%d err=%+v", enrCode, enrEnv.Error)
	}
}
