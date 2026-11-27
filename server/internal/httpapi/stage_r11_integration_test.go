package httpapi_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR11ChunkTruncateQuotaRestrictDupMaskedSecretZipBombAndSeats(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r11_full_it")
	_, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r11.local", access.PORTAL_ROOM_ADMIN)
	var aliceID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'alice@r11.local'").Scan(&aliceID); err != nil {
		testObj.Fatalf("query alice id failed: %v", err)
	}

	verifyR11ChunkOverflowTruncateRollback(testObj, harness, ownerTok)
	verifyR11RoomNegativeQuotaAndZeroQuotaEnforcement(testObj, harness, ownerTok, aliceTok)
	verifyR11DuplicateRestrictedFileBlocked(testObj, harness, ownerTok, aliceID, aliceTok)
	verifyR11MaskedSecretPreservesOriginalSSOSecret(testObj, harness, ownerTok)
	verifyR11BackupTarBombRejectedAndConcurrentPaidSeatsSerialized(testObj, harness, ownerTok)
}

func verifyR11ChunkOverflowTruncateRollback(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	initCode, initEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/upload-sessions", ownerTok, nil, map[string]any{
		"fileName": "bounded-chunk.bin", "totalSizeBytes": 128, "conflictStrategy": "duplicate",
	})
	if initCode != http.StatusCreated && initCode != http.StatusOK {
		testObj.Fatalf("init chunk session failed: %d", initCode)
	}
	initMap := decodeData[map[string]any](testObj, initEnv)
	sessionID, ok := initMap["sessionId"].(string)
	if !ok || sessionID == "" {
		testObj.Fatalf("missing chunk sessionId in %+v", initMap)
	}

	for iter := 0; iter < 3; iter++ {
		patchReq, reqErr := http.NewRequest(
			http.MethodPatch,
			harness.httpSrv.URL+"/api/v1/uploads/"+sessionID+"?offset=0",
			bytes.NewReader(bytes.Repeat([]byte("A"), 512)),
		)
		if reqErr != nil {
			testObj.Fatalf("build chunk patch request failed: %v", reqErr)
		}
		patchReq.Header.Set("Authorization", "Bearer "+ownerTok)
		resp, doErr := http.DefaultClient.Do(patchReq)
		if doErr != nil {
			testObj.Fatalf("execute chunk patch failed: %v", doErr)
		}
		if closeErr := resp.Body.Close(); closeErr != nil {
			testObj.Logf("close body warning: %v", closeErr)
		}
		if resp.StatusCode == http.StatusOK {
			testObj.Fatalf("expected overflowing chunk (>128B) to be rejected, got 200")
		}
	}
	assertR11PartFileNotInflated(testObj, harness.storageRoot, sessionID)
}

func assertR11PartFileNotInflated(testObj *testing.T, storageRoot string, sessionID string) {
	testObj.Helper()
	partPath := filepath.Join(storageRoot, "tmp", sessionID+".part")
	statInfo, err := os.Stat(partPath)
	if err == nil && statInfo.Size() > 0 {
		testObj.Fatalf("expected .part file at offset=0 after rejected overflow to be truncated to 0B, got %dB", statInfo.Size())
	}
}

func verifyR11RoomNegativeQuotaAndZeroQuotaEnforcement(testObj *testing.T, harness *r7TestHarness, ownerTok string, roomAdminTok string) {
	testObj.Helper()
	if _, err := harness.pool.Exec(context.Background(), `UPDATE portal_settings SET default_room_quota_bytes = 10240`); err != nil {
		testObj.Fatalf("set default_room_quota_bytes failed: %v", err)
	}
	defer func() {
		if _, err := harness.pool.Exec(context.Background(), `UPDATE portal_settings SET default_room_quota_bytes = -2`); err != nil {
			testObj.Logf("restore default_room_quota_bytes warning: %v", err)
		}
	}()

	negCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", roomAdminTok, nil, map[string]any{
		"title": "NegativeBypassRoom", "roomType": "editing_room", "quotaBytes": -1,
	})
	if negCode == http.StatusCreated || negCode == http.StatusOK {
		testObj.Fatalf("expected room creation with illegal quotaBytes=-1 to fail, got %d", negCode)
	}

	exceedCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", roomAdminTok, nil, map[string]any{
		"title": "NonAdminExceedDefaultRoom", "roomType": "editing_room", "quotaBytes": 99999999,
	})
	if exceedCode == http.StatusCreated || exceedCode == http.StatusOK {
		testObj.Fatalf("expected non-portal-admin exceeding default_room_quota_bytes to be rejected, got %d", exceedCode)
	}

	zeroQuota := int64(0)
	_, zeroRoomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "ZeroQuotaFrozenRoom", "roomType": "editing_room", "quotaBytes": zeroQuota,
	})
	zeroRoom := decodeData[vfs.FolderEntry](testObj, zeroRoomEnv)
	docCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+zeroRoom.ID+"/documents", ownerTok, nil, map[string]any{
		"fileName": "blocked-in-zero-quota.docx", "conflictStrategy": "duplicate",
	})
	if docCode == http.StatusCreated || docCode == http.StatusOK {
		testObj.Fatalf("expected explicit 0-byte room quota to block new document creation, got %d", docCode)
	}
}

func verifyR11DuplicateRestrictedFileBlocked(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	ownerMyRoot := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, sharedEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+ownerMyRoot+"/subfolders", ownerTok, nil, map[string]string{
		"title": "R11SharedFolderWithRestrictedSecret",
	})
	sharedFolder := decodeData[vfs.FolderEntry](testObj, sharedEnv)
	secretFile := harness.uploadRawBytes(sharedFolder.ID, "board-secret.txt", ownerTok, []byte("classified-merger-data"))

	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+sharedFolder.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_EDITING),
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+secretFile.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_RESTRICT),
	})

	dupCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+secretFile.ID+"/duplicate", aliceTok, nil, nil)
	if dupCode != http.StatusForbidden && dupCode != http.StatusNotFound {
		testObj.Fatalf("expected DuplicateFile on ROLE_RESTRICT secret file to fail with 403/404, got %d", dupCode)
	}
}

func verifyR11MaskedSecretPreservesOriginalSSOSecret(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	realSecret := "SuperStrongOIDCSecretKey#2026"
	createCode, createEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "oidc", "displayName": "Corp OIDC",
		"issuerOrHost": "https://8.8.8.8/oidc", "clientIdOrBindDn": "docspace-web", "clientSecret": realSecret, "isEnabled": true,
	})
	if createCode != http.StatusCreated && createCode != http.StatusOK {
		testObj.Fatalf("create auth provider failed: %d", createCode)
	}
	providerID, ok := decodeData[map[string]any](testObj, createEnv)["id"].(string)
	if !ok || providerID == "" {
		testObj.Fatalf("missing provider id")
	}

	patchCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/admin/auth-providers/"+providerID, ownerTok, nil, map[string]any{
		"displayName": "Corp OIDC Updated", "clientSecret": "********", "isEnabled": true,
	})
	if patchCode != http.StatusOK {
		testObj.Fatalf("patch auth provider with masked secret failed: %d", patchCode)
	}

	var storedSecret string
	if err := harness.pool.QueryRow(context.Background(), "SELECT client_secret FROM auth_providers WHERE id = $1::uuid", providerID).Scan(&storedSecret); err != nil {
		testObj.Fatalf("query stored client_secret failed: %v", err)
	}
	if storedSecret != realSecret {
		testObj.Fatalf("expected masked placeholder '********' to preserve original secret, got %q", storedSecret)
	}

	macHasher := hmac.New(sha256.New, []byte("********"))
	macHasher.Write([]byte("owner@r7.local|Owner"))
	forgedSig := hex.EncodeToString(macHasher.Sum(nil))
	forgeCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/sso-exchange", "", nil, map[string]any{
		"providerId": providerID, "email": "owner@r7.local", "displayName": "Owner", "signature": forgedSig,
	})
	if forgeCode == http.StatusOK {
		testObj.Fatalf("expected forged SSO signature using masked secret to be rejected")
	}
}

func buildOversizedMetadataTarGz(testObj *testing.T) []byte {
	testObj.Helper()
	var outBuf bytes.Buffer
	gzWriter := gzip.NewWriter(&outBuf)
	tarWriter := tar.NewWriter(gzWriter)
	oversizeMeta := bytes.Repeat([]byte("M"), 33*1024*1024)
	hdr := &tar.Header{Name: "metadata_snapshot.json", Mode: 0o600, Size: int64(len(oversizeMeta))}
	if err := tarWriter.WriteHeader(hdr); err != nil {
		testObj.Fatalf("write tar header failed: %v", err)
	}
	if _, err := tarWriter.Write(oversizeMeta); err != nil {
		testObj.Fatalf("write oversize metadata failed: %v", err)
	}
	if err := tarWriter.Close(); err != nil {
		testObj.Fatalf("close tar writer failed: %v", err)
	}
	if err := gzWriter.Close(); err != nil {
		testObj.Fatalf("close gzip writer failed: %v", err)
	}
	return outBuf.Bytes()
}

func assertR11OversizedBackupRejected(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	bombBytes := buildOversizedMetadataTarGz(testObj)
	restoreReq, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader(bombBytes))
	if err != nil {
		testObj.Fatalf("build restore request failed: %v", err)
	}
	restoreReq.Header.Set("Authorization", "Bearer "+ownerTok)
	restoreResp, doErr := http.DefaultClient.Do(restoreReq)
	if doErr != nil {
		testObj.Fatalf("do restore request failed: %v", doErr)
	}
	defer restoreResp.Body.Close()
	if restoreResp.StatusCode == http.StatusOK {
		testObj.Fatalf("expected oversized backup metadata (>32MB) to be rejected instead of silently truncated")
	}
}

func verifyR11BackupTarBombRejectedAndConcurrentPaidSeatsSerialized(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	assertR11OversizedBackupRejected(testObj, harness, ownerTok)
	if _, err := harness.pool.Exec(context.Background(), `UPDATE portal_settings SET max_paid_seats = 3 WHERE singleton_id = 1`); err != nil {
		testObj.Fatalf("set max_paid_seats=3 failed: %v", err)
	}
	var wg sync.WaitGroup
	for idx := 0; idx < 5; idx++ {
		wg.Add(1)
		memberIdx := idx
		go func() {
			defer wg.Done()
			rawReqBody := fmt.Sprintf(`{"email":"conc-admin-%d@r11.local","displayName":"ConcAdmin%d","password":"AdminPass#2026","portalType":"admin"}`, memberIdx, memberIdx)
			req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/people", bytes.NewBufferString(rawReqBody))
			if err != nil {
				return
			}
			req.Header.Set("Authorization", "Bearer "+ownerTok)
			req.Header.Set("Content-Type", "application/json")
			resp, doErr := http.DefaultClient.Do(req)
			if doErr == nil {
				if closeErr := resp.Body.Close(); closeErr != nil {
					testObj.Logf("close resp warning: %v", closeErr)
				}
			}
		}()
	}
	wg.Wait()

	var activePaidCount int
	if err := harness.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM users WHERE status = 'active' AND portal_type IN ('owner', 'admin', 'room_admin')`).Scan(&activePaidCount); err != nil {
		testObj.Fatalf("count active paid seats failed: %v", err)
	}
	if activePaidCount > 3 {
		testObj.Fatalf("expected active paid seats <= 3 under concurrent admin creation, got %d", activePaidCount)
	}
}
