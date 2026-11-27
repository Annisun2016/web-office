package httpapi_test

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

type r19TestHarness struct {
	*r7TestHarness
	webDistDir string
	blobStore  *storage.BlobStorage
	chunkMgr   *storage.ChunkUploadManager
	opRunner   *vfs.AsyncTaskRunner
}

type zeroPatternStream struct {
	remaining int64
}

func (stream *zeroPatternStream) Read(buf []byte) (int, error) {
	if stream.remaining <= 0 {
		return 0, io.EOF
	}
	toWrite := int64(len(buf))
	if toWrite > stream.remaining {
		toWrite = stream.remaining
	}
	for idx := int64(0); idx < toWrite; idx++ {
		buf[idx] = 'A'
	}
	stream.remaining -= toWrite
	return int(toWrite), nil
}

func setupStageR19Harness(testObj *testing.T) (*r19TestHarness, string) {
	testObj.Helper()
	schemaName := fmt.Sprintf("stage_r19_it_%d", time.Now().UnixNano())
	pool, scopedDSN := openCustomTestSchemaPool(testObj, schemaName)
	tempRoot := testObj.TempDir()
	webDist := filepath.Join(testObj.TempDir(), "webdist")
	seedR19WebDistFixtures(testObj, webDist)

	blobStore, err := storage.NewBlobStorage(tempRoot)
	if err != nil {
		pool.Close()
		testObj.Fatalf("init blob storage failed: %v", err)
	}
	chunkMgr := storage.NewChunkUploadManager(blobStore)
	cfg := buildTestServerConfig(scopedDSN)
	cfg.StorageRootDir = tempRoot
	cfg.WebDistDir = webDist

	authSvc := auth.NewService(pool, cfg.JWTSecret, security.NewBruteForceLimiter())
	vfsSvc := vfs.NewService(pool, blobStore, chunkMgr, cfg.JWTSecret)
	runner := vfs.NewAsyncTaskRunner(context.Background(), vfsSvc)
	wsHub := realtime.NewWorkspaceHub(pool, vfsSvc)
	collabHub := realtime.NewCollabHub(pool, vfsSvc)
	webhookSvc := webhooks.NewService(pool, true)
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, vfsSvc, httpapi.ServerDeps{
		BlobStore: blobStore, OpRunner: runner, WorkspaceHub: wsHub, CollabHub: collabHub, WebhookSvc: webhookSvc,
	})
	httpSrv := httptest.NewServer(apiSrv.Handler())
	registerCustomSchemaCleanup(testObj, schemaName, httpSrv, runner, collabHub, wsHub, pool)

	base := &r5TestHarness{testObj: testObj, pool: pool, httpSrv: httpSrv, webhookSvc: webhookSvc}
	_, setupEnv := base.reqWithHeaders(http.MethodPost, "/api/v1/portal/setup", "", nil, auth.WizardSetupInput{
		Email: "owner@r19.local", DisplayName: "Owner R19", Password: "OwnerPass#2026", PortalTitle: "R19 Suite",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken
	r7Wrap := &r7TestHarness{r5TestHarness: base, storageRoot: tempRoot, vfsSvc: vfsSvc, apiSrv: apiSrv}
	return &r19TestHarness{
		r7TestHarness: r7Wrap,
		webDistDir:    webDist,
		blobStore:     blobStore,
		chunkMgr:      chunkMgr,
		opRunner:      runner,
	}, ownerTok
}

func seedR19WebDistFixtures(testObj *testing.T, webDist string) {
	testObj.Helper()
	assetsDir := filepath.Join(webDist, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		testObj.Fatalf("mkdir webDist assets failed: %v", err)
	}
	indexHTML := "<!doctype html><html><body><div id=\"app\">DocSpace R19 SPA</div></body></html>"
	if err := os.WriteFile(filepath.Join(webDist, "index.html"), []byte(indexHTML), 0o644); err != nil {
		testObj.Fatalf("write index.html failed: %v", err)
	}
	jsPayload := strings.Repeat("export const docspaceRound19Asset = 'immutable-gzip-ok';\n", 16)
	if err := os.WriteFile(filepath.Join(assetsDir, "app-a1b2c3d4.js"), []byte(jsPayload), 0o644); err != nil {
		testObj.Fatalf("write hashed js asset failed: %v", err)
	}
}

func TestStageR19CompositeIndexesHydrationStaticZipStreamingWhitelistAndGovernance(testObj *testing.T) {
	harness, ownerTok := setupStageR19Harness(testObj)
	aliceRec, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r19.local", access.PORTAL_ROOM_ADMIN)
	bobRec, bobTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "bob@r19.local", access.PORTAL_USER)

	verifyR19Migration0018IndexesAnd47Tables(testObj, harness)
	verifyR19BatchHydrationShareCollapseQuotaAndForms(testObj, harness, ownerTok, aliceRec.ID, aliceTok, bobRec.ID, bobTok)
	verifyR19StaticAssetImmutableETagGzipAndRange206(testObj, harness)
	verifyR19ZipSmartStoreAndDeflateMethods(testObj, harness, ownerTok)
	verifyR19StreamPutOverwriteAnd413Limit(testObj, harness, ownerTok)
	verifyR19PortalIPWhitelistSnapshotAndInvalidation(testObj, harness, ownerTok)
	verifyR19ChunkReservedO1AndGovernanceAutoSweep(testObj, harness, ownerTok, bobRec.ID)
}

func verifyR19Migration0018IndexesAnd47Tables(testObj *testing.T, harness *r19TestHarness) {
	testObj.Helper()
	ctx := context.Background()
	var tableCount int
	const countTablesSQL = `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`
	if err := harness.pool.QueryRow(ctx, countTablesSQL).Scan(&tableCount); err != nil {
		testObj.Fatalf("count schema tables failed: %v", err)
	}
	if tableCount != 47 {
		testObj.Fatalf("expected strictly 47 base tables (46 domain + 1 schema_migrations), got %d", tableCount)
	}
	expectedIndexes := []string{
		"ix_folders_root_quota_sum", "ix_files_blob_sha256", "ix_file_versions_blob_sha256",
		"ix_folders_parent_lower_title", "ix_files_folder_lower_title",
		"ix_access_grants_subject_entry_active", "ix_access_grants_expiring_links",
		"ix_async_ops_chunk_session", "ix_auth_sessions_expires_all", "ix_collab_ops_log_created_at",
		"ix_folders_title_trgm", "ix_files_title_trgm", "ix_audit_events_action_trgm",
	}
	var hitCount int
	const idxSQL = `SELECT COUNT(*) FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ANY($1::text[])`
	if err := harness.pool.QueryRow(ctx, idxSQL, expectedIndexes).Scan(&hitCount); err != nil {
		testObj.Fatalf("query pg_indexes failed: %v", err)
	}
	if hitCount != len(expectedIndexes) {
		testObj.Fatalf("expected all %d R19 indexes in pg_indexes, got %d", len(expectedIndexes), hitCount)
	}
}

func verifyR19BatchHydrationShareCollapseQuotaAndForms(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
	bobID string,
	bobTok string,
) {
	testObj.Helper()
	assertR19LargeFolderOrderedHydrationAndRestrict(testObj, harness, ownerTok, aliceID, bobID, bobTok)
	assertR19SharedWithMeCollapseAndSearchPaths(testObj, harness, aliceTok, bobID, bobTok)
	assertR19TenantRootQuotaFastSumConsistency(testObj, harness, ownerTok)
	assertR19FormRoomFillerIsolation(testObj, harness, aliceTok, bobID, bobTok)
}

func assertR19LargeFolderOrderedHydrationAndRestrict(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerTok string,
	aliceID string,
	bobID string,
	bobTok string,
) {
	testObj.Helper()
	roomID := createR17ATestRoom(testObj, harness.r7TestHarness, ownerTok, "R19BatchHydrationRoom", access.ROOM_VDR)
	uploadedIDs := make([]string, 0, 12)
	for idx := 1; idx <= 12; idx++ {
		doc := harness.uploadRawBytes(roomID, fmt.Sprintf("Doc-%02d.txt", idx), ownerTok, []byte(fmt.Sprintf("payload-%d", idx)))
		uploadedIDs = append(uploadedIDs, doc.ID)
	}
	grpCode, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, map[string]any{
		"name": "R19Analysts", "memberIds": []string{aliceID, bobID},
	})
	if grpCode != http.StatusCreated {
		testObj.Fatalf("create group failed: %d", grpCode)
	}
	groupID := decodeData[auth.GroupRecord](testObj, grpEnv).ID
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": groupID, "shareRole": access.ROLE_READ,
	})
	listCode, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, bobTok, nil, nil)
	listing := decodeData[vfs.FolderListing](testObj, listEnv)
	if listCode != http.StatusOK || len(listing.Files) != len(uploadedIDs) || listing.Files[0].Title != "Doc-01.txt" || listing.Files[11].Title != "Doc-12.txt" {
		testObj.Fatalf("expected 12 ordered hydrated files for group member, code=%d len=%d", listCode, len(listing.Files))
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": bobID, "shareRole": access.ROLE_RESTRICT,
	})
	restrictedCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, bobTok, nil, nil)
	if restrictedCode != http.StatusForbidden {
		testObj.Fatalf("expected user-level restrict to override group read grant with 403, got %d", restrictedCode)
	}
}

func assertR19SharedWithMeCollapseAndSearchPaths(
	testObj *testing.T,
	harness *r19TestHarness,
	aliceTok string,
	bobID string,
	bobTok string,
) {
	testObj.Helper()
	_, aliceMyEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", aliceTok, nil, nil)
	aliceMyRootID := decodeData[vfs.FolderListing](testObj, aliceMyEnv).CurrentFolder.ID
	_, topDirEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+aliceMyRootID+"/subfolders", aliceTok, nil, map[string]any{"title": "SharedParentR19"})
	topDirID := decodeData[vfs.FolderEntry](testObj, topDirEnv).ID
	_, nestedEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+topDirID+"/subfolders", aliceTok, nil, map[string]any{"title": "NestedChildR19"})
	nestedDirID := decodeData[vfs.FolderEntry](testObj, nestedEnv).ID

	nestedDoc := harness.uploadRawBytes(nestedDirID, "InsideNestedR19.txt", aliceTok, []byte("nested-shared"))
	standaloneDoc := harness.uploadRawBytes(aliceMyRootID, "StandaloneR19.txt", aliceTok, []byte("standalone-shared"))

	for _, entrySpec := range [][2]string{{"folder", topDirID}, {"folder", nestedDirID}, {"file", nestedDoc.ID}, {"file", standaloneDoc.ID}} {
		harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/"+entrySpec[0]+"/"+entrySpec[1]+"/subjects", aliceTok, nil, map[string]any{
			"subjectType": "user", "subjectId": bobID, "shareRole": access.ROLE_READ,
		})
	}
	_, shareEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@share", bobTok, nil, nil)
	shareList := decodeData[vfs.FolderListing](testObj, shareEnv)
	if len(shareList.Folders) != 1 || shareList.Folders[0].ID != topDirID || len(shareList.Files) != 1 || shareList.Files[0].ID != standaloneDoc.ID {
		testObj.Fatalf("expected @share to collapse nested shared folder/file, got folders=%d files=%d", len(shareList.Folders), len(shareList.Files))
	}
	_, searchEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/entries/search?section=share&q=InsideNestedR19", bobTok, nil, nil)
	searchList := decodeData[vfs.FolderListing](testObj, searchEnv)
	if len(searchList.Files) != 1 || !strings.Contains(searchList.Files[0].LocationPath, "SharedParentR19") {
		testObj.Fatalf("expected batch search locationPath to contain SharedParentR19, got %+v", searchList.Files)
	}
}

func assertR19TenantRootQuotaFastSumConsistency(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	ctx := context.Background()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	quotaDoc := harness.uploadRawBytes(myRootID, "QuotaCheck.txt", ownerTok, bytes.Repeat([]byte("Q"), 2048))
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+quotaDoc.ID, ownerTok, nil, nil)

	var rootSum, versionSum int64
	if err := harness.pool.QueryRow(ctx, "SELECT COALESCE(SUM(used_bytes), 0) FROM folders WHERE parent_id IS NULL").Scan(&rootSum); err != nil {
		testObj.Fatalf("query root folders used_bytes sum failed: %v", err)
	}
	if err := harness.pool.QueryRow(ctx, "SELECT COALESCE(SUM(size_bytes), 0) FROM file_versions").Scan(&versionSum); err != nil {
		testObj.Fatalf("query file_versions sum failed: %v", err)
	}
	if rootSum != versionSum {
		testObj.Fatalf("expected root folders sum (%d) == file_versions sum (%d)", rootSum, versionSum)
	}
	tightQuota := rootSum + 100
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, map[string]any{"tenantQuotaBytes": tightQuota})
	defer harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, map[string]any{"tenantQuotaBytes": int64(107374182400)})

	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+myRootID+"/upload?fileName=TooBigForQuota.bin", bytes.NewReader(bytes.Repeat([]byte("X"), 512)))
	if err != nil {
		testObj.Fatalf("build quota upload req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+ownerTok)
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("exec quota upload req failed: %v", doErr)
	}
	closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("expected 403 when exceeding root-summed tenant quota, got %d", resp.StatusCode)
	}
}

func assertR19FormRoomFillerIsolation(
	testObj *testing.T,
	harness *r19TestHarness,
	aliceTok string,
	bobID string,
	bobTok string,
) {
	testObj.Helper()
	formRoomID := createR17ATestRoom(testObj, harness.r7TestHarness, aliceTok, "R19FormsRoom", access.ROOM_FILLING_FORMS)
	grantR14RoomRole(testObj, harness.r7TestHarness, aliceTok, formRoomID, bobID, access.ROLE_FILL_FORMS)
	unstartedDoc := harness.uploadRawBytes(formRoomID, "DraftForm.pdf", aliceTok, []byte("%PDF-1.4 draft"))
	startedDoc := harness.uploadRawBytes(formRoomID, "PublishedForm.pdf", aliceTok, []byte("%PDF-1.4 active"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+startedDoc.ID+"/start-filling", aliceTok, nil, map[string]any{
		"enabled": true, "fieldOrder": []string{"Dept"},
	})
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+startedDoc.ID+"/submit", bobTok, nil, map[string]any{
		"fields": map[string]string{"Dept": "R&D"}, "submitterLabel": "Bob",
	})
	_, bobRoomEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+formRoomID, bobTok, nil, nil)
	bobListing := decodeData[vfs.FolderListing](testObj, bobRoomEnv)
	if len(bobListing.Files) != 1 || bobListing.Files[0].ID != startedDoc.ID || unstartedDoc.ID == startedDoc.ID {
		testObj.Fatalf("expected filler to only see started form template, got %+v", bobListing.Files)
	}
	for _, dirItem := range bobListing.Folders {
		if dirItem.FolderType == "form_done_folder" || dirItem.FolderType == "in_process_form_folder" {
			testObj.Fatalf("expected workflow folders hidden from filler, saw %s", dirItem.FolderType)
		}
	}
}

func verifyR19StaticAssetImmutableETagGzipAndRange206(testObj *testing.T, harness *r19TestHarness) {
	testObj.Helper()
	assetURL := harness.httpSrv.URL + "/assets/app-a1b2c3d4.js"
	etagVal := assertR19HashedAssetGzipResponse(testObj, assetURL)
	assertR19HashedAsset304AndRange206(testObj, assetURL, etagVal)
	assertR19SpaIndexNoCacheHeaders(testObj, harness.httpSrv.URL)
}

func assertR19HashedAssetGzipResponse(testObj *testing.T, assetURL string) string {
	testObj.Helper()
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	req, err := http.NewRequest(http.MethodGet, assetURL, nil)
	if err != nil {
		testObj.Fatalf("new asset req failed: %v", err)
	}
	req.Header.Set("Accept-Encoding", "gzip")
	resp, doErr := client.Do(req)
	if doErr != nil {
		testObj.Fatalf("do asset req failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)

	cacheCtl := resp.Header.Get("Cache-Control")
	etagVal := resp.Header.Get("ETag")
	contentEnc := resp.Header.Get("Content-Encoding")
	if resp.StatusCode != http.StatusOK || cacheCtl != "public, max-age=31536000, immutable" || etagVal == "" || contentEnc != "gzip" {
		testObj.Fatalf("unexpected hashed asset headers: status=%d cc=%q etag=%q enc=%q", resp.StatusCode, cacheCtl, etagVal, contentEnc)
	}
	gzReader, gzErr := gzip.NewReader(resp.Body)
	if gzErr != nil {
		testObj.Fatalf("open gzip response failed: %v", gzErr)
	}
	decoded, readErr := io.ReadAll(gzReader)
	if closeErr := gzReader.Close(); closeErr != nil || readErr != nil {
		testObj.Fatalf("decode gzip body failed: readErr=%v closeErr=%v", readErr, closeErr)
	}
	if !strings.Contains(string(decoded), "immutable-gzip-ok") {
		testObj.Fatalf("unexpected decoded asset body: %q", string(decoded))
	}
	return etagVal
}

func assertR19HashedAsset304AndRange206(testObj *testing.T, assetURL string, etagVal string) {
	testObj.Helper()
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	condReq, err := http.NewRequest(http.MethodGet, assetURL, nil)
	if err != nil {
		testObj.Fatalf("new 304 req failed: %v", err)
	}
	condReq.Header.Set("Accept-Encoding", "gzip")
	condReq.Header.Set("If-None-Match", etagVal)
	condResp, condErr := client.Do(condReq)
	if condErr != nil {
		testObj.Fatalf("do 304 req failed: %v", condErr)
	}
	closeRespBody(testObj, condResp.Body)
	if condResp.StatusCode != http.StatusNotModified {
		testObj.Fatalf("expected 304 Not Modified for matching ETag, got %d", condResp.StatusCode)
	}

	rangeReq, err := http.NewRequest(http.MethodGet, assetURL, nil)
	if err != nil {
		testObj.Fatalf("new range req failed: %v", err)
	}
	rangeReq.Header.Set("Accept-Encoding", "gzip")
	rangeReq.Header.Set("Range", "bytes=0-5")
	rangeResp, rangeErr := client.Do(rangeReq)
	if rangeErr != nil {
		testObj.Fatalf("do range req failed: %v", rangeErr)
	}
	defer closeRespBody(testObj, rangeResp.Body)
	partBytes, readErr := io.ReadAll(rangeResp.Body)
	if readErr != nil || rangeResp.StatusCode != http.StatusPartialContent || rangeResp.Header.Get("Content-Encoding") != "" || string(partBytes) != "export" {
		testObj.Fatalf("expected 206 uncompressed 'export' slice, got status=%d enc=%q body=%q", rangeResp.StatusCode, rangeResp.Header.Get("Content-Encoding"), string(partBytes))
	}
}

func assertR19SpaIndexNoCacheHeaders(testObj *testing.T, baseURL string) {
	testObj.Helper()
	for _, routePath := range []string{"/index.html", "/workspace/my-documents"} {
		resp, err := http.Get(baseURL + routePath)
		if err != nil {
			testObj.Fatalf("GET %s failed: %v", routePath, err)
		}
		cacheCtl := resp.Header.Get("Cache-Control")
		closeRespBody(testObj, resp.Body)
		if resp.StatusCode != http.StatusOK || cacheCtl != "no-cache" {
			testObj.Fatalf("expected 200 + Cache-Control: no-cache on %s, got status=%d cc=%q", routePath, resp.StatusCode, cacheCtl)
		}
	}
}

func verifyR19ZipSmartStoreAndDeflateMethods(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, zipDirEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]any{"title": "R19ZipSmartDir"})
	zipDirID := decodeData[vfs.FolderEntry](testObj, zipDirEnv).ID

	docxEntry := harness.uploadRawBytes(zipDirID, "SpecReport.docx", ownerTok, bytes.Repeat([]byte("PK-DOCX-DATA-"), 32))
	txtEntry := harness.uploadRawBytes(zipDirID, "ReadmeNotes.txt", ownerTok, bytes.Repeat([]byte("plain text compressible line\n"), 32))

	syncZipBytes := fetchR19SyncFolderZipBytes(testObj, harness, zipDirID, ownerTok)
	assertZipEntryCompressionMethods(testObj, syncZipBytes, "SpecReport.docx", "ReadmeNotes.txt")

	asyncZipBytes := fetchR19AsyncBulkZipBytes(testObj, harness, []string{docxEntry.ID, txtEntry.ID}, ownerTok)
	assertZipEntryCompressionMethods(testObj, asyncZipBytes, "SpecReport.docx", "ReadmeNotes.txt")
}

func fetchR19SyncFolderZipBytes(testObj *testing.T, harness *r19TestHarness, folderID string, bearerTok string) []byte {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+folderID+"/download-zip", nil)
	if err != nil {
		testObj.Fatalf("build sync zip req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+bearerTok)
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("do sync zip req failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusOK {
		testObj.Fatalf("sync zip download failed with status %d", resp.StatusCode)
	}
	rawZip, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		testObj.Fatalf("read sync zip body failed: %v", readErr)
	}
	return rawZip
}

func fetchR19AsyncBulkZipBytes(testObj *testing.T, harness *r19TestHarness, entryIDs []string, bearerTok string) []byte {
	testObj.Helper()
	subCode, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", bearerTok, nil, map[string]any{
		"opType": "bulk_download", "fileIds": entryIDs,
	})
	if subCode != http.StatusAccepted {
		testObj.Fatalf("submit bulk_download op failed: %d", subCode)
	}
	opID := decodeData[vfs.AsyncOperationRecord](testObj, subEnv).ID
	waitForAsyncOpTerminal(testObj, harness, opID, bearerTok)

	dlReq, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/ops/"+opID+"/download", nil)
	if err != nil {
		testObj.Fatalf("build async zip download req failed: %v", err)
	}
	dlReq.Header.Set("Authorization", "Bearer "+bearerTok)
	resp, doErr := http.DefaultClient.Do(dlReq)
	if doErr != nil {
		testObj.Fatalf("do async zip download req failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusOK {
		testObj.Fatalf("async zip download failed with status %d", resp.StatusCode)
	}
	rawZip, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		testObj.Fatalf("read async zip body failed: %v", readErr)
	}
	return rawZip
}

func waitForAsyncOpTerminal(testObj *testing.T, harness *r19TestHarness, opID string, bearerTok string) {
	testObj.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		_, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/ops", bearerTok, nil, nil)
		ops := decodeData[[]vfs.AsyncOperationRecord](testObj, listEnv)
		for _, item := range ops {
			if item.ID == opID && item.Status == "completed" {
				return
			}
			if item.ID == opID && item.Status == "failed" {
				testObj.Fatalf("async bulk_download failed: %s", item.ErrorText)
			}
		}
		time.Sleep(30 * time.Millisecond)
	}
	testObj.Fatalf("timed out waiting for async op %s", opID)
}

func assertZipEntryCompressionMethods(testObj *testing.T, zipBytes []byte, storeName string, deflateName string) {
	testObj.Helper()
	archiveReader, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		testObj.Fatalf("parse zip archive failed: %v", err)
	}
	methods := make(map[string]uint16, len(archiveReader.File))
	for _, entry := range archiveReader.File {
		methods[filepath.Base(entry.Name)] = entry.Method
	}
	if methods[storeName] != zip.Store {
		testObj.Fatalf("expected %s to use zip.Store (%d), got %d", storeName, zip.Store, methods[storeName])
	}
	if methods[deflateName] != zip.Deflate {
		testObj.Fatalf("expected %s to use zip.Deflate (%d), got %d", deflateName, zip.Deflate, methods[deflateName])
	}
}

func verifyR19StreamPutOverwriteAnd413Limit(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	doc := harness.uploadRawBytes(myRootID, "StreamPut.txt", ownerTok, []byte("initial-v1"))

	putURL := harness.httpSrv.URL + "/api/v1/files/" + doc.ID + "/content?comment=stream-v2"
	putReq, err := http.NewRequest(http.MethodPut, putURL, strings.NewReader("streamed-v2-payload"))
	if err != nil {
		testObj.Fatalf("build stream PUT req failed: %v", err)
	}
	putReq.Header.Set("Authorization", "Bearer "+ownerTok)
	putResp, doErr := http.DefaultClient.Do(putReq)
	if doErr != nil {
		testObj.Fatalf("exec stream PUT req failed: %v", doErr)
	}
	var putEnv rawEnvelope
	if decErr := decodeEnvelopeStream(putResp.Body, &putEnv); decErr != nil {
		testObj.Fatalf("decode stream PUT resp failed: %v", decErr)
	}
	closeRespBody(testObj, putResp.Body)
	updated := decodeData[vfs.FileEntry](testObj, putEnv)
	if putResp.StatusCode != http.StatusOK || updated.CurrentVersion != 2 {
		testObj.Fatalf("expected 200 and version=2 after stream PUT, got status=%d ver=%d", putResp.StatusCode, updated.CurrentVersion)
	}
	assertR19OversizedPutReturns413PayloadTooLarge(testObj, harness, doc.ID, ownerTok)
}

func assertR19OversizedPutReturns413PayloadTooLarge(testObj *testing.T, harness *r19TestHarness, fileID string, ownerTok string) {
	testObj.Helper()
	oversizeStream := &zeroPatternStream{remaining: httpapi.MAX_PUT_FILE_CONTENT_SIZE + 4096}
	putReq, err := http.NewRequest(http.MethodPut, harness.httpSrv.URL+"/api/v1/files/"+fileID+"/content", io.NopCloser(oversizeStream))
	if err != nil {
		testObj.Fatalf("build oversized PUT req failed: %v", err)
	}
	putReq.ContentLength = -1
	putReq.Header.Set("Authorization", "Bearer "+ownerTok)
	resp, doErr := http.DefaultClient.Do(putReq)
	if doErr != nil {
		testObj.Fatalf("exec oversized PUT req failed: %v", doErr)
	}
	var errEnv rawEnvelope
	if decErr := decodeEnvelopeStream(resp.Body, &errEnv); decErr != nil {
		testObj.Fatalf("decode oversized PUT error envelope failed: %v", decErr)
	}
	closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusRequestEntityTooLarge || errEnv.Error == nil || errEnv.Error.Code != string(apperr.CODE_PAYLOAD_TOO_LARGE) {
		testObj.Fatalf("expected 413 PAYLOAD_TOO_LARGE, got status=%d err=%+v", resp.StatusCode, errEnv.Error)
	}
}

func verifyR19PortalIPWhitelistSnapshotAndInvalidation(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	allowHeaders := map[string]string{"X-Forwarded-For": "198.51.100.77"}
	blockHeaders := map[string]string{"X-Forwarded-For": "203.0.113.55"}

	updCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, allowHeaders, map[string]any{
		"ipWhitelistCidrs": []string{"198.51.100.77/32"},
	})
	if updCode != http.StatusOK {
		testObj.Fatalf("enable ipWhitelistCidrs failed: %d", updCode)
	}
	blockedCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, blockHeaders, nil)
	allowedCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, allowHeaders, nil)
	if blockedCode != http.StatusForbidden || allowedCode != http.StatusOK {
		testObj.Fatalf("expected blocked=403 allowed=200 under IP whitelist snapshot, got blocked=%d allowed=%d", blockedCode, allowedCode)
	}
	clearCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, allowHeaders, map[string]any{
		"ipWhitelistCidrs": []string{},
	})
	if clearCode != http.StatusOK {
		testObj.Fatalf("clear ipWhitelistCidrs failed: %d", clearCode)
	}
	unblockedCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, blockHeaders, nil)
	if unblockedCode != http.StatusOK {
		testObj.Fatalf("expected immediate cache invalidation allowing 203.0.113.55, got %d", unblockedCode)
	}
}

func verifyR19ChunkReservedO1AndGovernanceAutoSweep(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerTok string,
	bobUserID string,
) {
	testObj.Helper()
	assertR19ChunkUploadReservedAccountingO1(testObj, harness, ownerTok)
	assertR19ExpiredGovernanceRecordsSweep(testObj, harness, ownerTok, bobUserID)
}

func assertR19ChunkUploadReservedAccountingO1(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myFolder := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder

	_, sess1Env := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myFolder.ID+"/upload-sessions", ownerTok, nil, map[string]any{
		"fileName": "ChunkA.bin", "totalSizeBytes": 4096, "conflictStrategy": "duplicate",
	})
	sess1 := decodeData[storage.ChunkSessionMeta](testObj, sess1Env)
	_, sess2Env := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myFolder.ID+"/upload-sessions", ownerTok, nil, map[string]any{
		"fileName": "ChunkB.bin", "totalSizeBytes": 8192, "conflictStrategy": "duplicate",
	})
	sess2 := decodeData[storage.ChunkSessionMeta](testObj, sess2Env)

	scopeKey := "user:" + myFolder.OwnerID
	if total := harness.chunkMgr.ActiveReservedBytesTotal(); total != 12288 {
		testObj.Fatalf("expected O(1) totalReserved=12288, got %d", total)
	}
	if scoped := harness.chunkMgr.ActiveReservedBytesForScope(scopeKey, myFolder.ID); scoped != 12288 {
		testObj.Fatalf("expected O(1) scopeReserved=12288, got %d", scoped)
	}
	if byOwner := harness.chunkMgr.ActiveReservedBytesByOwner(myFolder.OwnerID); byOwner != 12288 {
		testObj.Fatalf("expected O(1) ownerReserved=12288, got %d", byOwner)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/uploads/"+sess1.SessionID, ownerTok, nil, nil)
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/uploads/"+sess2.SessionID, ownerTok, nil, nil)
	if harness.chunkMgr.ActiveReservedBytesTotal() != 0 || harness.chunkMgr.ActiveReservedBytesForScope(scopeKey, myFolder.ID) != 0 {
		testObj.Fatalf("expected O(1) reserved counters to return to 0 after cancel")
	}
}

func assertR19ExpiredGovernanceRecordsSweep(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerTok string,
	bobUserID string,
) {
	testObj.Helper()
	ctx := context.Background()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myFolder := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder
	doc := harness.uploadRawBytes(myFolder.ID, "GovSweepDoc.txt", ownerTok, []byte("collab-sweep"))

	seedR19ExpiredGovernanceArtifacts(testObj, harness, myFolder.OwnerID, bobUserID, doc.ID)

	stats, sweepErr := harness.vfsSvc.SweepExpiredGovernanceData(ctx, time.Now().UTC())
	if sweepErr != nil {
		testObj.Fatalf("SweepExpiredGovernanceData failed: %v", sweepErr)
	}
	if stats.ExpiredSessionsDeleted < 1 ||
		stats.ExpiredLinksDeleted < 1 ||
		stats.ExpiredPortalInvitesDeleted < 1 ||
		stats.OrphanCollabOpsDeleted < 1 ||
		stats.CrashSnapshotsDeleted < 1 {
		testObj.Fatalf("expected all 5 governance sweep counters >= 1, got %+v", stats)
	}
	var aliveLinks int
	if err := harness.pool.QueryRow(ctx, "SELECT COUNT(*) FROM access_grants WHERE link_token = 'r19-valid-link-token'").Scan(&aliveLinks); err != nil || aliveLinks != 1 {
		testObj.Fatalf("expected non-expired external link to remain intact, count=%d err=%v", aliveLinks, err)
	}
}

func seedR19ExpiredGovernanceArtifacts(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerID string,
	bobUserID string,
	fileID string,
) {
	testObj.Helper()
	ctx := context.Background()
	pastAt := time.Now().UTC().Add(-72 * time.Hour)
	futureAt := time.Now().UTC().Add(72 * time.Hour)

	if _, err := harness.pool.Exec(ctx,
		`INSERT INTO auth_sessions (user_id, token_sha256, expires_at) VALUES ($1::uuid, 'r19-expired-sess-sha', $2)`,
		bobUserID, pastAt,
	); err != nil {
		testObj.Fatalf("seed expired auth_session failed: %v", err)
	}
	expJSON := fmt.Sprintf(`{"title":"exp","expiresAt":%q}`, pastAt.Format(time.RFC3339))
	validJSON := fmt.Sprintf(`{"title":"ok","expiresAt":%q}`, futureAt.Format(time.RFC3339))
	if _, err := harness.pool.Exec(ctx,
		`INSERT INTO access_grants (entry_type, entry_id, subject_type, subject_id, link_token, share_role, granted_by, options_json)
		 VALUES ('file', $1::uuid, 'external_link', gen_random_uuid(), 'r19-expired-link-token', 'read', $2::uuid, $3::jsonb),
		        ('file', $1::uuid, 'external_link', gen_random_uuid(), 'r19-valid-link-token', 'read', $2::uuid, $4::jsonb)`,
		fileID, ownerID, expJSON, validJSON,
	); err != nil {
		testObj.Fatalf("seed external links failed: %v", err)
	}
	if _, err := harness.pool.Exec(ctx,
		`INSERT INTO portal_invitation_links (token, target_portal_type, expires_at, created_by) VALUES ('r19-exp-invite', 'user', $1, $2::uuid)`,
		pastAt, ownerID,
	); err != nil {
		testObj.Fatalf("seed expired portal invite failed: %v", err)
	}
	if _, err := harness.pool.Exec(ctx,
		`INSERT INTO collab_ops_log (file_id, base_version, seq_num, actor_id, op_kind, created_at) VALUES ($1::uuid, 1, 1, $2::uuid, 'delta', $3)`,
		fileID, ownerID, pastAt,
	); err != nil {
		testObj.Fatalf("seed orphan collab_ops_log failed: %v", err)
	}
	crashPath, err := harness.blobStore.SaveCrashSnapshot("r19-stale-doc", []byte("stale-crash-bytes"))
	if err != nil {
		testObj.Fatalf("seed crash snapshot failed: %v", err)
	}
	oldCrashTime := time.Now().Add(-10 * 24 * time.Hour)
	if chtimesErr := os.Chtimes(crashPath, oldCrashTime, oldCrashTime); chtimesErr != nil {
		testObj.Fatalf("chtimes stale crash snapshot failed: %v", chtimesErr)
	}
}
