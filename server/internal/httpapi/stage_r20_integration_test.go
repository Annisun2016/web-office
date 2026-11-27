package httpapi_test

import (
	"archive/tar"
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

	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

type r20TestHarness struct {
	*r7TestHarness
	webDistDir string
	scopedDSN  string
}

func setupStageR20Harness(testObj *testing.T) (*r20TestHarness, string) {
	testObj.Helper()
	schemaName := fmt.Sprintf("stage_r20_it_%d", time.Now().UnixNano())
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
	cfg.IsSecureCookie = true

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
		Email: "owner@r20.local", DisplayName: "Owner R20", Password: "OwnerPass#2026", PortalTitle: "R20 Seal Portal",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken
	r7Wrap := &r7TestHarness{r5TestHarness: base, storageRoot: tempRoot, vfsSvc: vfsSvc, apiSrv: apiSrv}
	return &r20TestHarness{r7TestHarness: r7Wrap, webDistDir: webDist, scopedDSN: scopedDSN}, ownerTok
}

func TestStageR20ProductionConfigProbesStaticSecurityAndBackupRestoreIntegrity(testObj *testing.T) {
	harness, ownerTok := setupStageR20Harness(testObj)
	verifyR20ProductionConfigGuardrails(testObj)
	verifyR20HealthReadyProbesAndSecurityHeaders(testObj, harness)
	verifyR20StaticHeadGetETagParityAndSymlinkBlock(testObj, harness)
	verifyR20BackupAtomicMissingBlobRejectAndFullRestore(testObj, harness, ownerTok)
}

func verifyR20ProductionConfigGuardrails(testObj *testing.T) {
	testObj.Helper()
	badJwtCfg := config.ServerConfig{
		Environment: "production",
		HTTPAddr:    "0.0.0.0:8080",
		DatabaseURL: "postgres://docspace:StrongProdSecret2026@db:5432/docspace?sslmode=disable",
		JWTSecret:   config.DEFAULT_JWT_SECRET,
		DBMaxConns:  16,
		DBMinConns:  2,
	}
	if err := badJwtCfg.Validate(); err == nil {
		testObj.Fatalf("expected production config with default JWTSecret to fail validation")
	}
	badDbCfg := badJwtCfg
	badDbCfg.JWTSecret = "custom-high-entropy-production-jwt-hmac-secret-2026"
	badDbCfg.DatabaseURL = config.DEFAULT_DATABASE_URL
	if err := badDbCfg.Validate(); err == nil {
		testObj.Fatalf("expected production config with default weak DB password to fail validation")
	}
	validProdCfg := badDbCfg
	validProdCfg.DatabaseURL = "postgres://docspace:StrongProdSecret2026@db:5432/docspace?sslmode=require"
	if err := validProdCfg.Validate(); err != nil {
		testObj.Fatalf("expected hardened production config to pass validation, got: %v", err)
	}
}

func verifyR20HealthReadyProbesAndSecurityHeaders(testObj *testing.T, harness *r20TestHarness) {
	testObj.Helper()
	for _, endpoint := range []string{"/api/v1/health", "/api/v1/ready"} {
		getResp, err := http.Get(harness.httpSrv.URL + endpoint)
		if err != nil {
			testObj.Fatalf("GET %s failed: %v", endpoint, err)
		}
		getResp.Body.Close()
		if getResp.StatusCode != http.StatusOK {
			testObj.Fatalf("expected GET %s 200, got %d", endpoint, getResp.StatusCode)
		}
		if getResp.Header.Get("Permissions-Policy") == "" || getResp.Header.Get("Strict-Transport-Security") == "" {
			testObj.Fatalf("expected Permissions-Policy and HSTS headers on %s", endpoint)
		}
		headResp, headErr := http.Head(harness.httpSrv.URL + endpoint)
		if headErr != nil {
			testObj.Fatalf("HEAD %s failed: %v", endpoint, headErr)
		}
		headBody, readErr := io.ReadAll(headResp.Body)
		headResp.Body.Close()
		if readErr != nil || headResp.StatusCode != http.StatusOK || len(headBody) != 0 {
			testObj.Fatalf("expected HEAD %s 200 with empty body, got status=%d len=%d", endpoint, headResp.StatusCode, len(headBody))
		}
	}
	verifyNilPoolHealthSanitization(testObj)
}

func verifyNilPoolHealthSanitization(testObj *testing.T) {
	testObj.Helper()
	cfg := buildTestServerConfig("postgres://user:TopSecretPass@10.0.0.9:5432/docspace?sslmode=disable")
	unhealthySrv := httpapi.NewServer(cfg, nil, nil, nil)
	probeHttp := httptest.NewServer(unhealthySrv.Handler())
	defer probeHttp.Close()

	resp, err := http.Get(probeHttp.URL + "/api/v1/health")
	if err != nil {
		testObj.Fatalf("probe unhealthy server failed: %v", err)
	}
	rawBody, readErr := io.ReadAll(resp.Body)
	resp.Body.Close()
	if readErr != nil || resp.StatusCode != http.StatusServiceUnavailable {
		testObj.Fatalf("expected 503 for unhealthy DB probe, got %d", resp.StatusCode)
	}
	if strings.Contains(string(rawBody), "TopSecretPass") {
		testObj.Fatalf("health probe leaked sensitive DB credentials: %s", string(rawBody))
	}
}

func verifyR20StaticHeadGetETagParityAndSymlinkBlock(testObj *testing.T, harness *r20TestHarness) {
	testObj.Helper()
	assetURL := harness.httpSrv.URL + "/assets/app-a1b2c3d4.js"
	headReq, err := http.NewRequest(http.MethodHead, assetURL, nil)
	if err != nil {
		testObj.Fatalf("build HEAD request failed: %v", err)
	}
	headReq.Header.Set("Accept-Encoding", "gzip")
	headResp, err := http.DefaultClient.Do(headReq)
	if err != nil {
		testObj.Fatalf("HEAD static asset failed: %v", err)
	}
	headBytes, readErr := io.ReadAll(headResp.Body)
	headResp.Body.Close()
	if readErr != nil || headResp.StatusCode != http.StatusOK || len(headBytes) != 0 {
		testObj.Fatalf("expected HEAD 200 empty body, got status=%d len=%d", headResp.StatusCode, len(headBytes))
	}
	getReq, err := http.NewRequest(http.MethodGet, assetURL, nil)
	if err != nil {
		testObj.Fatalf("build GET request failed: %v", err)
	}
	getReq.Header.Set("Accept-Encoding", "gzip")
	getResp, err := http.DefaultClient.Do(getReq)
	if err != nil {
		testObj.Fatalf("GET static asset failed: %v", err)
	}
	getResp.Body.Close()
	if headResp.Header.Get("ETag") == "" || headResp.Header.Get("ETag") != getResp.Header.Get("ETag") {
		testObj.Fatalf("ETag mismatch between HEAD (%q) and GET (%q)", headResp.Header.Get("ETag"), getResp.Header.Get("ETag"))
	}
	verifySymlinkEscapeBlocked(testObj, harness)
}

func verifySymlinkEscapeBlocked(testObj *testing.T, harness *r20TestHarness) {
	testObj.Helper()
	outsideFile := filepath.Join(testObj.TempDir(), "outside-secret.js")
	if err := os.WriteFile(outsideFile, []byte("secret-outside"), 0o644); err != nil {
		testObj.Fatalf("write outside file failed: %v", err)
	}
	symlinkPath := filepath.Join(harness.webDistDir, "assets", "escape-a1b2c3d4.js")
	if err := os.Symlink(outsideFile, symlinkPath); err != nil {
		testObj.Skipf("symlink not supported in test environment: %v", err)
	}
	resp, err := http.Get(harness.httpSrv.URL + "/assets/escape-a1b2c3d4.js")
	if err != nil {
		testObj.Fatalf("GET escaped symlink failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		testObj.Fatalf("expected symlink escape outside WebDistDir to return 404, got %d", resp.StatusCode)
	}
}

func verifyR20BackupAtomicMissingBlobRejectAndFullRestore(testObj *testing.T, harness *r20TestHarness, ownerTok string) {
	testObj.Helper()
	myListingStatus, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if myListingStatus != http.StatusOK {
		testObj.Fatalf("list @my failed: %d", myListingStatus)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	originalPayload := []byte("Round-20-Immutable-Contract-Document-Payload-2026")
	createdFile := harness.uploadRawBytes(myRootID, "SealSpec.txt", ownerTok, originalPayload)

	createStatus, backupEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/backups", ownerTok, nil, nil)
	if createStatus != http.StatusCreated {
		testObj.Fatalf("create backup expected 201, got %d", createStatus)
	}
	backupRec := decodeData[struct {
		ID       string `json:"id"`
		FileName string `json:"fileName"`
	}](testObj, backupEnv)
	fullArchiveBytes := downloadBackupArchiveBytes(testObj, harness, ownerTok, backupRec.ID)

	corruptedArchive := buildBlobStrippedTarGz(testObj, fullArchiveBytes)
	badStatus := postBackupRestoreStream(testObj, harness, ownerTok, corruptedArchive)
	if badStatus != http.StatusBadRequest {
		testObj.Fatalf("expected missing-blob backup archive to fail with 400, got %d", badStatus)
	}
	assertFileContentMatches(testObj, harness, ownerTok, createdFile.ID, originalPayload)

	overwritePutFile(testObj, harness, ownerTok, createdFile.ID, []byte("Mutated-After-Backup-Should-Rollback"))
	restoreStatus := postBackupRestoreStream(testObj, harness, ownerTok, fullArchiveBytes)
	if restoreStatus != http.StatusOK {
		testObj.Fatalf("expected full backup restore 200, got %d", restoreStatus)
	}
	verifyPostRestoreReloginAndData(testObj, harness, ownerTok, createdFile.ID, originalPayload)
}

func overwritePutFile(testObj *testing.T, harness *r20TestHarness, token string, fileID string, content []byte) {
	testObj.Helper()
	putReq, err := http.NewRequest(http.MethodPut, harness.httpSrv.URL+"/api/v1/files/"+fileID+"/content", bytes.NewReader(content))
	if err != nil {
		testObj.Fatalf("build PUT content req failed: %v", err)
	}
	putReq.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(putReq)
	if err != nil {
		testObj.Fatalf("PUT file content failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		testObj.Fatalf("expected PUT file content 200, got %d", resp.StatusCode)
	}
}

func downloadBackupArchiveBytes(testObj *testing.T, harness *r20TestHarness, token string, backupID string) []byte {
	testObj.Helper()
	dlReq, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/admin/backups/"+backupID+"/download", nil)
	if err != nil {
		testObj.Fatalf("build backup download req failed: %v", err)
	}
	dlReq.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(dlReq)
	if err != nil {
		testObj.Fatalf("download backup failed: %v", err)
	}
	data, readErr := io.ReadAll(resp.Body)
	resp.Body.Close()
	if readErr != nil || resp.StatusCode != http.StatusOK || len(data) == 0 {
		testObj.Fatalf("expected downloaded backup 200 non-empty, got status=%d len=%d", resp.StatusCode, len(data))
	}
	return data
}

func buildBlobStrippedTarGz(testObj *testing.T, fullArchive []byte) []byte {
	testObj.Helper()
	gzIn, err := gzip.NewReader(bytes.NewReader(fullArchive))
	if err != nil {
		testObj.Fatalf("open backup gzip failed: %v", err)
	}
	defer gzIn.Close()
	tarIn := tar.NewReader(gzIn)
	var outBuf bytes.Buffer
	gzOut := gzip.NewWriter(&outBuf)
	tarOut := tar.NewWriter(gzOut)
	for {
		hdr, nextErr := tarIn.Next()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			testObj.Fatalf("read tar header failed: %v", nextErr)
		}
		if strings.HasPrefix(hdr.Name, "blobs/") {
			continue
		}
		entryData, readErr := io.ReadAll(tarIn)
		if readErr != nil {
			testObj.Fatalf("read tar entry failed: %v", readErr)
		}
		if err := tarOut.WriteHeader(hdr); err != nil {
			testObj.Fatalf("write stripped tar header failed: %v", err)
		}
		if _, err := tarOut.Write(entryData); err != nil {
			testObj.Fatalf("write stripped tar payload failed: %v", err)
		}
	}
	if err := tarOut.Close(); err != nil {
		testObj.Fatalf("close stripped tar failed: %v", err)
	}
	if err := gzOut.Close(); err != nil {
		testObj.Fatalf("close stripped gzip failed: %v", err)
	}
	return outBuf.Bytes()
}

func postBackupRestoreStream(testObj *testing.T, harness *r20TestHarness, token string, archiveBytes []byte) int {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader(archiveBytes))
	if err != nil {
		testObj.Fatalf("build restore request failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/gzip")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		testObj.Fatalf("POST restore failed: %v", err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func assertFileContentMatches(testObj *testing.T, harness *r20TestHarness, token string, fileID string, expected []byte) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+fileID+"/download", nil)
	if err != nil {
		testObj.Fatalf("build file download req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		testObj.Fatalf("download file failed: %v", err)
	}
	got, readErr := io.ReadAll(resp.Body)
	resp.Body.Close()
	if readErr != nil || resp.StatusCode != http.StatusOK || !bytes.Equal(got, expected) {
		testObj.Fatalf("file content mismatch: status=%d got=%q want=%q", resp.StatusCode, string(got), string(expected))
	}
}

func verifyPostRestoreReloginAndData(
	testObj *testing.T,
	harness *r20TestHarness,
	staleToken string,
	fileID string,
	expectedPayload []byte,
) {
	testObj.Helper()
	meStatus, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", staleToken, nil, nil)
	if meStatus != http.StatusUnauthorized {
		testObj.Fatalf("expected pre-restore token to be invalidated (401), got %d", meStatus)
	}
	loginStatus, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: "owner@r20.local", Password: "OwnerPass#2026",
	})
	if loginStatus != http.StatusOK {
		testObj.Fatalf("re-login after restore failed: %d", loginStatus)
	}
	freshTok := decodeData[auth.LoginResult](testObj, loginEnv).AccessToken
	assertFileContentMatches(testObj, harness, freshTok, fileID, expectedPayload)
}
