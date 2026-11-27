package httpapi_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

type r7TestHarness struct {
	*r5TestHarness
	storageRoot string
	vfsSvc      *vfs.Service
	apiSrv      *httpapi.Server
}

func setupStageR7Harness(testObj *testing.T, schemaName string) (*r7TestHarness, string) {
	testObj.Helper()
	pool, scopedDSN := openCustomTestSchemaPool(testObj, schemaName)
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
	registerCustomSchemaCleanup(testObj, schemaName, ts, runner, collabHub, wsHub, pool)
	base := &r5TestHarness{testObj: testObj, pool: pool, httpSrv: ts, webhookSvc: webhookSvc}
	_, setupEnv := base.reqWithHeaders(http.MethodPost, "/api/v1/portal/setup", "", nil, auth.WizardSetupInput{
		Email: "owner@r7.local", DisplayName: "Owner R7", Password: "OwnerPass#2026", PortalTitle: "R7 Suite",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken
	return &r7TestHarness{r5TestHarness: base, storageRoot: tempRoot, vfsSvc: vfsSvc, apiSrv: apiSrv}, ownerTok
}

func TestStageR7MediaRangeUploadsCountersConflictsAndCollab(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r7_core_it")
	_, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r7.local", access.PORTAL_USER)
	var aliceID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'alice@r7.local'").Scan(&aliceID); err != nil {
		testObj.Fatalf("query alice id failed: %v", err)
	}

	verifyR7SvgSandboxAndRange206Streaming(testObj, harness, ownerTok)
	verifyR7UploadCancelTempArchiveAndBlobGC(testObj, harness, ownerTok)
	verifyR7FolderCounterConservation(testObj, harness, ownerTok)
	verifyR7OverwriteGuardSkipQuotaAndRecentLink(testObj, harness, ownerTok, aliceID, aliceTok)
	verifyR7BidirectionalLockCollabUpgradeAndPing(testObj, harness, ownerTok, aliceID, aliceTok)
}

func verifyR7SvgSandboxAndRange206Streaming(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	svgDoc := harness.uploadRawBytes(myRootID, "xss-vector.svg", ownerTok, []byte(`<svg onload="alert(1)"></svg>`))
	if svgDoc.ComponentKind != "binary" || svgDoc.MimeType != "image/svg+xml" {
		testObj.Fatalf("expected .svg to classify as binary + image/svg+xml, got %+v", svgDoc)
	}
	assertSvgSandboxHeaders(testObj, harness, svgDoc.ID, ownerTok)

	mp4Doc := harness.uploadRawBytes(myRootID, "demo-clip.mp4", ownerTok, []byte("0123456789ABCDEF"))
	if mp4Doc.ComponentKind != "binary" || mp4Doc.MimeType != "video/mp4" {
		testObj.Fatalf("expected .mp4 to classify as binary + video/mp4, got %+v", mp4Doc)
	}
	assertRange206Response(testObj, harness, mp4Doc.ID, ownerTok)
}

func assertSvgSandboxHeaders(testObj *testing.T, harness *r7TestHarness, svgID string, ownerTok string) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+svgID+"/download?inline=1", nil)
	if err != nil {
		testObj.Fatalf("new svg request failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+ownerTok)
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("do svg request failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)
	cspVal := resp.Header.Get("Content-Security-Policy")
	dispVal := resp.Header.Get("Content-Disposition")
	if !strings.Contains(cspVal, "sandbox") || resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		testObj.Fatalf("expected SVG sandbox CSP and nosniff, got csp=%q", cspVal)
	}
	if !strings.HasPrefix(strings.ToLower(dispVal), "attachment") {
		testObj.Fatalf("expected SVG download forced to attachment even with ?inline=1, got %q", dispVal)
	}
}

func assertRange206Response(testObj *testing.T, harness *r7TestHarness, mp4ID string, ownerTok string) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+mp4ID+"/download?inline=1", nil)
	if err != nil {
		testObj.Fatalf("new range request failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+ownerTok)
	req.Header.Set("Range", "bytes=0-3")
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("do range request failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)
	sliceBytes, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		testObj.Fatalf("read range body failed: %v", readErr)
	}
	if resp.StatusCode != http.StatusPartialContent || string(sliceBytes) != "0123" {
		testObj.Fatalf("expected 206 Partial Content '0123', got status=%d body=%q", resp.StatusCode, string(sliceBytes))
	}
	if resp.Header.Get("Accept-Ranges") != "bytes" {
		testObj.Fatalf("expected Accept-Ranges: bytes, got %q", resp.Header.Get("Accept-Ranges"))
	}
}

func verifyR7UploadCancelTempArchiveAndBlobGC(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	_, initEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/upload-sessions", ownerTok, nil, map[string]any{
		"fileName": "abort-me.bin", "totalSizeBytes": 16, "conflictStrategy": "duplicate",
	})
	sess := decodeData[storage.ChunkSessionMeta](testObj, initEnv)
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/uploads/"+sess.SessionID+"?offset=0", ownerTok, nil, []byte("halfData"))

	partPath := filepath.Join(harness.storageRoot, "tmp", sess.SessionID+".part")
	if _, statErr := os.Stat(partPath); statErr != nil {
		testObj.Fatalf("expected .part file before cancel at %s: %v", partPath, statErr)
	}
	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/uploads/"+sess.SessionID, ownerTok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("expected 200 on DELETE /api/v1/uploads/{sessionId}, got %d", delCode)
	}
	if _, statErr := os.Stat(partPath); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected .part file removed after cancel, statErr=%v", statErr)
	}
	assertTempArchiveAndZeroRefBlobGC(testObj, harness, myRootID, ownerTok)
}

func assertTempArchiveAndZeroRefBlobGC(testObj *testing.T, harness *r7TestHarness, myRootID string, ownerTok string) {
	testObj.Helper()
	gcDoc := harness.uploadRawBytes(myRootID, "unique-gc-payload.txt", ownerTok, []byte("unique-r7-gc-bytes-998877"))
	blobRel, keyErr := storage.BlobKeyFromSHA256(gcDoc.BlobSHA256)
	if keyErr != nil {
		testObj.Fatalf("resolve blob key failed: %v", keyErr)
	}
	physBlobPath := filepath.Join(harness.storageRoot, "objects", filepath.FromSlash(blobRel))

	_, opEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "archive_zip", FileIDs: []string{gcDoc.ID},
	})
	doneOp := harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, opEnv).ID)
	tempZipPath := filepath.Join(harness.storageRoot, "tmp", "archives", doneOp.ID+".zip")
	if _, statErr := os.Stat(tempZipPath); statErr != nil {
		testObj.Fatalf("expected streaming zip in tmp/archives/%s.zip: %v", doneOp.ID, statErr)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+gcDoc.ID, ownerTok, nil, nil)
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/trash/file/"+gcDoc.ID, ownerTok, nil, nil)
	if _, statErr := os.Stat(physBlobPath); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected unreferenced physical blob to be GC'd on PurgeTrashEntry, statErr=%v", statErr)
	}
}

func verifyR7FolderCounterConservation(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	parentA := createTestSubfolder(testObj, harness, myRootID, "Parent-A", ownerTok)
	parentB := createTestSubfolder(testObj, harness, myRootID, "Parent-B", ownerTok)
	childDir := createTestSubfolder(testObj, harness, parentA.ID, "Child-Pkg", ownerTok)
	createTestSubfolder(testObj, harness, childDir.ID, "GrandChild", ownerTok)
	harness.uploadRawBytes(childDir.ID, "inside-1.txt", ownerTok, []byte("hello"))
	harness.uploadRawBytes(childDir.ID, "inside-2.txt", ownerTok, []byte("world!"))
	harness.uploadRawBytes(parentA.ID, "direct-a.txt", ownerTok, []byte("keep"))

	assertFolderDirectCounts(testObj, harness, parentA.ID, ownerTok, 1, 1, 15)

	_, moveEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "move", FileIDs: []string{childDir.ID}, TargetFolderID: parentB.ID,
	})
	harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, moveEnv).ID)
	assertFolderDirectCounts(testObj, harness, parentA.ID, ownerTok, 0, 1, 4)
	assertFolderDirectCounts(testObj, harness, parentB.ID, ownerTok, 1, 0, 11)

	harness.reqWithHeaders(http.MethodDelete, "/api/v1/folders/"+childDir.ID, ownerTok, nil, nil)
	assertFolderDirectCounts(testObj, harness, parentB.ID, ownerTok, 0, 0, 0)
	harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+childDir.ID+"/restore", ownerTok, nil, nil)
	assertFolderDirectCounts(testObj, harness, parentB.ID, ownerTok, 1, 0, 11)
}

func createTestSubfolder(testObj *testing.T, harness *r7TestHarness, parentID string, title string, tok string) vfs.FolderEntry {
	testObj.Helper()
	code, env := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+parentID+"/subfolders", tok, nil, map[string]string{"title": title})
	if code != http.StatusCreated {
		testObj.Fatalf("create subfolder %s failed: %d", title, code)
	}
	return decodeData[vfs.FolderEntry](testObj, env)
}

func assertFolderDirectCounts(
	testObj *testing.T,
	harness *r7TestHarness,
	folderID string,
	tok string,
	wantFolders int,
	wantFiles int,
	wantBytes int64,
) {
	testObj.Helper()
	_, env := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+folderID, tok, nil, nil)
	cur := decodeData[vfs.FolderListing](testObj, env).CurrentFolder
	if cur.FoldersCount != wantFolders || cur.FilesCount != wantFiles || cur.UsedBytes != wantBytes {
		testObj.Fatalf("folder %s counter mismatch: got folders=%d files=%d bytes=%d, want folders=%d files=%d bytes=%d",
			cur.Title, cur.FoldersCount, cur.FilesCount, cur.UsedBytes, wantFolders, wantFiles, wantBytes)
	}
}

func verifyR7OverwriteGuardSkipQuotaAndRecentLink(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	sharedDir := createTestSubfolder(testObj, harness, myRootID, "Shared-Upload-Box", ownerTok)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+sharedDir.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_CONTENT_CREATOR),
	})
	roTarget := harness.uploadRawBytes(sharedDir.ID, "locked-policy.txt", ownerTok, []byte("immutable-master"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+roTarget.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_READ),
	})
	reqOw, _ := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+sharedDir.ID+"/upload?fileName=locked-policy.txt&conflictStrategy=overwrite", bytes.NewReader([]byte("hijack")))
	reqOw.Header.Set("Authorization", "Bearer "+aliceTok)
	if owCode, _ := harness.doAndDecode(reqOw, http.MethodPost, "/upload-overwrite"); owCode != http.StatusForbidden {
		testObj.Fatalf("file-level READ without CanEditExisting must get 403 on overwrite, got %d", owCode)
	}
	assertSkipBypassesQuotaAndRecentPasswordLink(testObj, harness, myRootID, ownerTok, aliceID, aliceTok)
}

func assertSkipBypassesQuotaAndRecentPasswordLink(
	testObj *testing.T,
	harness *r7TestHarness,
	myRootID string,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R7 Tight Quota Room", RoomType: access.ROOM_CUSTOM, QuotaBytes: 50,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_CONTENT_CREATOR),
	})
	harness.uploadRawBytes(room.ID, "quota-file.txt", ownerTok, bytes.Repeat([]byte("Q"), 45))
	reqSkip, _ := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+room.ID+"/upload?fileName=quota-file.txt&conflictStrategy=skip", bytes.NewReader(bytes.Repeat([]byte("S"), 200)))
	reqSkip.Header.Set("Authorization", "Bearer "+aliceTok)
	skipCode, skipEnv := harness.doAndDecode(reqSkip, http.MethodPost, "/upload-skip")
	if skipCode != http.StatusCreated || !decodeData[vfs.FileEntry](testObj, skipEnv).IsSkipped {
		testObj.Fatalf("skip conflict must bypass exhausted quota and return skipped=true, got code=%d", skipCode)
	}
	privateDoc := harness.uploadRawBytes(myRootID, "private-link-only.txt", ownerTok, []byte("owner-private"))
	assertPasswordLinkRecentRetention(testObj, harness, privateDoc.ID, ownerTok, aliceTok)
}

func assertPasswordLinkRecentRetention(
	testObj *testing.T,
	harness *r7TestHarness,
	fileID string,
	ownerTok string,
	aliceTok string,
) {
	testObj.Helper()
	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+fileID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		Title: "Pwd Edit Link", ShareRole: access.ROLE_EDITING, PlainPassword: "SecretLink#7",
	})
	pwdLink := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)
	dlStatus := downloadRawStatus(testObj, harness.r5TestHarness, "/api/v1/files/"+fileID+"/download", aliceTok, map[string]string{
		"X-DocSpace-Share-Token":    pwdLink.LinkToken,
		"X-DocSpace-Share-Password": "SecretLink#7",
	})
	if dlStatus != http.StatusOK {
		testObj.Fatalf("expected download with X-DocSpace-Share-Token + Share-Password 200, got %d", dlStatus)
	}
	_, recEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@recent", aliceTok, nil, nil)
	recFiles := decodeData[vfs.FolderListing](testObj, recEnv).Files
	found := false
	for _, item := range recFiles {
		if item.ID == fileID && item.ShareLinkToken == pwdLink.LinkToken && item.ShareRequiresPassword {
			found = true
		}
	}
	if !found {
		testObj.Fatalf("expected @recent to keep password-protected link with ShareLinkToken & ShareRequiresPassword=true, got %+v", recFiles)
	}
}

func verifyR7BidirectionalLockCollabUpgradeAndPing(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R7 Collab Upgrade Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_EDITING),
	})
	doc := harness.uploadRawBytes(room.ID, "shared-plan.docx", ownerTok, []byte("seed"))

	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+doc.ID+"/lock", ownerTok, nil, map[string]bool{"enabled": true})
	_, openEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+doc.ID+"/open", aliceTok, nil, nil)
	openCfg := decodeData[realtime.EditorOpenConfig](testObj, openEnv)
	if !openCfg.IsLocked || openCfg.LockedBy == "" || openCfg.Mode != "view" {
		testObj.Fatalf("expected EditorOpenConfig to expose isLocked=true, lockedBy, mode=view, got %+v", openCfg)
	}

	aliceWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+aliceTok)
	defer aliceWS.Close()
	readUntilMessageType(testObj, aliceWS, "collab:roster")
	if pingErr := aliceWS.WriteMaskedClientPing([]byte("hb")); pingErr != nil {
		testObj.Fatalf("send client ping frame failed: %v", pingErr)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+doc.ID+"/lock", ownerTok, nil, map[string]bool{"enabled": false})
	upMsg := readUntilMessageType(testObj, aliceWS, "collab:upgrade")
	if upMsg.FileID != doc.ID {
		testObj.Fatalf("expected collab:upgrade for file %s, got %+v", doc.ID, upMsg)
	}
}

func TestStageR7BackupSelfRefS3EncodingSSOJITAndAuditSweep(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r7_redteam_it")
	verifyR7S3SigV4SpecialCharsAndAudit(testObj, harness, ownerTok)
	verifyR7SSOCallbackErrorRedirectAndJIT(testObj, harness, ownerTok)
	verifyR7AuditRetentionSweep(testObj, harness)
	verifyR7FormTemplateSelfRefBackupRestore(testObj, harness, ownerTok)
}

func verifyR7S3SigV4SpecialCharsAndAudit(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	canonURI := httpapi.BuildSigV4CanonicalURI("/bucket-a/2026 财务报表 (终版)+v1.xlsx")
	if strings.ContainsAny(canonURI, " +()") || !strings.Contains(canonURI, "%20") || !strings.Contains(canonURI, "%2B") || !strings.Contains(canonURI, "%28") {
		testObj.Fatalf("SigV4 CanonicalURI must RFC3986-encode spaces, plus, parens and CJK, got %q", canonURI)
	}
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	var capturedRawURI, capturedAuth string
	s3Mock := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		capturedRawURI = req.RequestURI
		capturedAuth = req.Header.Get("Authorization")
		writer.WriteHeader(http.StatusOK)
		if _, err := writer.Write([]byte("s3-special-body")); err != nil {
			return
		}
	}))
	defer s3Mock.Close()

	_, stEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external", ownerTok, nil, map[string]any{
		"provider": "s3", "name": "MinIO CN", "endpointUrl": s3Mock.URL,
		"bucketOrPath": "corp-bucket", "accessKey": "AKIA123", "secretKey": "SECRET456",
	})
	stID := decodeData[map[string]any](testObj, stEnv)["id"].(string)
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	impCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external/"+stID+"/import", ownerTok, nil, map[string]string{
		"remotePath": "季度 汇总/报表 (1)+终版.txt", "targetFolderId": myRootID,
	})
	if impCode != http.StatusCreated || !strings.HasPrefix(capturedAuth, "AWS4-HMAC-SHA256") || strings.ContainsAny(capturedRawURI, " +()") {
		testObj.Fatalf("S3 import failed or unencoded URI: code=%d uri=%q", impCode, capturedRawURI)
	}
	var auditCnt int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM audit_events WHERE action = 'external_storage.import'").Scan(&auditCnt); err != nil || auditCnt < 1 {
		testObj.Fatalf("expected external_storage.import audit event, got cnt=%d err=%v", auditCnt, err)
	}
}

func verifyR7SSOCallbackErrorRedirectAndJIT(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	currentEmail := "jit.pioneer@trusted.r7"
	var issuerMu sync.Mutex
	var issuerURL string
	idpSrv := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		issuerMu.Lock()
		currIss := issuerURL
		issuerMu.Unlock()
		bodyJSON := mintTestHS256OIDCTokenEnvelope(testObj, currIss, "web-client", "r7-sso-secret", map[string]any{
			"email": currentEmail, "email_verified": true,
		})
		writer.Header().Set("Content-Type", "application/json")
		if _, err := writer.Write([]byte(bodyJSON)); err != nil {
			return
		}
	}))
	defer idpSrv.Close()
	issuerMu.Lock()
	issuerURL = idpSrv.URL
	issuerMu.Unlock()

	harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"aiServicesEnabled": true, "allowMemberInvitations": true, "trustedMailDomains": []string{"trusted.r7"},
	})
	_, oidcEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "oidc", "displayName": "Corp OIDC", "issuerOrHost": idpSrv.URL,
		"clientIdOrBindDn": "web-client", "clientSecret": "r7-sso-secret",
	})
	provID := decodeData[map[string]any](testObj, oidcEnv)["id"].(string)
	noRedir := newNoRedirectCookieClient(testObj)

	badResp, err := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/callback?state=tampered")
	if err != nil || badResp.StatusCode != http.StatusFound || !strings.Contains(badResp.Header.Get("Location"), "ssoError=") {
		testObj.Fatalf("SSO callback error must 302 redirect with ssoError=, got resp=%+v err=%v", badResp, err)
	}
	closeRespBody(testObj, badResp.Body)
	assertSSOJITProvisioningSuccess(testObj, harness, noRedir, provID)
}

func assertSSOJITProvisioningSuccess(testObj *testing.T, harness *r7TestHarness, noRedir *http.Client, provID string) {
	testObj.Helper()
	authResp, err := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/authorize")
	if err != nil {
		testObj.Fatalf("sso authorize failed: %v", err)
	}
	authResp.Body.Close()
	locURL, _ := url.Parse(authResp.Header.Get("Location"))
	signedState := locURL.Query().Get("state")

	cbResp, cbErr := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/callback?code=jit-code&state=" + url.QueryEscape(signedState))
	if cbErr != nil || cbResp.StatusCode != http.StatusFound {
		testObj.Fatalf("SSO JIT callback expected 302, got err=%v resp=%+v", cbErr, cbResp)
	}
	cbResp.Body.Close()
	frontLoc, _ := url.Parse(cbResp.Header.Get("Location"))
	tsNum, _ := strconv.ParseInt(frontLoc.Query().Get("ssoTs"), 10, 64)
	exCode, exEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/sso-exchange", "", nil, map[string]any{
		"providerId": frontLoc.Query().Get("ssoProvider"), "account": frontLoc.Query().Get("ssoAccount"),
		"timestamp": tsNum, "signature": frontLoc.Query().Get("ssoSig"),
	})
	if exCode != http.StatusOK {
		testObj.Fatalf("SSO JIT exchange failed: %d %+v", exCode, exEnv.Error)
	}
	jitTok := decodeData[auth.LoginResult](testObj, exEnv).AccessToken
	myCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", jitTok, nil, nil)
	if myCode != http.StatusOK {
		testObj.Fatalf("JIT provisioned user must have initialized @my personal root, got %d", myCode)
	}
}

func verifyR7AuditRetentionSweep(testObj *testing.T, harness *r7TestHarness) {
	testObj.Helper()
	ctx := context.Background()
	oldTime := time.Now().UTC().AddDate(0, 0, -120)
	if _, err := harness.pool.Exec(ctx, "INSERT INTO audit_events (action, created_at) VALUES ('legacy.expired', $1)", oldTime); err != nil {
		testObj.Fatalf("seed expired audit event failed: %v", err)
	}
	harness.apiSrv.SweepExpiredAuditAndLoginEvents(ctx)
	var remaining int
	if err := harness.pool.QueryRow(ctx, "SELECT COUNT(*) FROM audit_events WHERE action = 'legacy.expired'").Scan(&remaining); err != nil || remaining != 0 {
		testObj.Fatalf("expected SweepExpiredAuditAndLoginEvents to purge expired rows, remaining=%d err=%v", remaining, err)
	}
}

func verifyR7FormTemplateSelfRefBackupRestore(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	draftFirst := harness.uploadRawBytes(myRootID, "draft-before-tpl.docx", ownerTok, []byte("draft-v1"))
	tplLater := harness.uploadRawBytes(myRootID, "master-template.docx", ownerTok, []byte("tpl-v1"))

	ctx := context.Background()
	if _, err := harness.pool.Exec(ctx, "UPDATE files SET form_template_file_id = $1::uuid WHERE id = $2::uuid", tplLater.ID, draftFirst.ID); err != nil {
		testObj.Fatalf("set form_template_file_id failed: %v", err)
	}
	_, bEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/backups", ownerTok, nil, nil)
	backupID := decodeData[map[string]any](testObj, bEnv)["id"].(string)
	archiveBytes := downloadRawPathBytes(testObj, harness.r5TestHarness, "/api/v1/admin/backups/"+backupID+"/download", ownerTok)

	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader([]byte(archiveBytes)))
	if err != nil {
		testObj.Fatalf("build restore req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+ownerTok)
	resCode, resEnv := harness.doAndDecode(req, http.MethodPost, "/api/v1/admin/backups/restore")
	if resCode != http.StatusOK {
		testObj.Fatalf("restore with self-referential form_template_file_id failed: %d %+v", resCode, resEnv.Error)
	}
	var restoredRef string
	if err := harness.pool.QueryRow(ctx, "SELECT COALESCE(form_template_file_id::text, '') FROM files WHERE id = $1::uuid", draftFirst.ID).Scan(&restoredRef); err != nil || restoredRef != tplLater.ID {
		testObj.Fatalf("expected restored form_template_file_id=%s, got %q err=%v", tplLater.ID, restoredRef, err)
	}
}
