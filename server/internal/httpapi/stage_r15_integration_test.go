package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR15Static404MoveStripLinkMultiAclLinkHashOwnerGuardZipRevokeAndAnonChunkCancel(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r15_full_it")
	adminRec, adminTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admin@r15.local", access.PORTAL_ADMIN)
	memberRec, memberTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "member@r15.local", access.PORTAL_USER)

	verifyR15StaticAsset404VsSpaFallback(testObj, harness)
	verifyR15OwnerProfileAndReassignProtection(testObj, harness, ownerTok, adminRec.ID, adminTok, memberRec.ID)
	verifyR15MultiLevelAclNearestGroupRestrictWins(testObj, harness, ownerTok, memberRec.ID, memberTok)
	verifyR15LinkRoleGuardAndPasswordFingerprintInvalidation(testObj, harness, ownerTok)
	verifyR15MoveIntoVdrStripsPersonalExternalLink(testObj, harness, ownerTok)
	verifyR15AsyncZipSubfileRestrictBlocksDownload(testObj, harness, ownerTok, memberRec.ID, memberTok)
	verifyR15VdrCrossFolderOrderDenyIndexKickRetentionAndAnonCancel(testObj, harness, ownerTok, adminRec.ID, memberRec.ID, memberTok)
}

func verifyR15StaticAsset404VsSpaFallback(testObj *testing.T, harness *r7TestHarness) {
	testObj.Helper()
	distDir := testObj.TempDir()
	if err := os.WriteFile(filepath.Join(distDir, "index.html"), []byte("<!doctype html><title>SPA</title>"), 0o600); err != nil {
		testObj.Fatalf("write temp index.html failed: %v", err)
	}
	cfg := buildTestServerConfig("")
	cfg.WebDistDir = distDir
	blobStore, err := storage.NewBlobStorage(testObj.TempDir())
	if err != nil {
		testObj.Fatalf("init temp blobStore failed: %v", err)
	}
	authSvc := auth.NewService(harness.pool, cfg.JWTSecret, security.NewBruteForceLimiter())
	vfsSvc := vfs.NewService(harness.pool, blobStore, storage.NewChunkUploadManager(blobStore), cfg.JWTSecret)
	staticSrv := httptest.NewServer(httpapi.NewServer(cfg, harness.pool, authSvc, vfsSvc).Handler())
	defer staticSrv.Close()

	assertHTTPStatusEquals(testObj, staticSrv.URL+"/reverse/icons/missing.svg", http.StatusNotFound)
	assertHTTPStatusEquals(testObj, staticSrv.URL+"/assets/chunk-missing.js", http.StatusNotFound)
	assertHTTPStatusEquals(testObj, staticSrv.URL+"/rooms/deep-route", http.StatusOK)
}

func assertHTTPStatusEquals(testObj *testing.T, fullURL string, wantStatus int) {
	testObj.Helper()
	resp, err := http.Get(fullURL)
	if err != nil {
		testObj.Fatalf("GET %s failed: %v", fullURL, err)
	}
	if closeErr := resp.Body.Close(); closeErr != nil {
		testObj.Logf("close body warning: %v", closeErr)
	}
	if resp.StatusCode != wantStatus {
		testObj.Fatalf("GET %s expected status %d, got %d", fullURL, wantStatus, resp.StatusCode)
	}
}

func verifyR15OwnerProfileAndReassignProtection(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	adminTok string,
	activeMemberID string,
) {
	testObj.Helper()
	var ownerID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE portal_type = 'owner'").Scan(&ownerID); err != nil {
		testObj.Fatalf("query owner id failed: %v", err)
	}
	updCode, updEnv := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+ownerID, adminTok, nil, map[string]any{
		"email": "hijack-owner@evil.local", "displayName": "Hijacked",
	})
	if updCode != http.StatusForbidden || updEnv.Success {
		testObj.Fatalf("expected PORTAL_ADMIN blocked from mutating PORTAL_OWNER email (403), got %d", updCode)
	}
	reasOwnerCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+ownerID+"/reassign", adminTok, nil, map[string]any{
		"targetAdminUserId": adminID,
	})
	if reasOwnerCode != http.StatusForbidden {
		testObj.Fatalf("expected PORTAL_ADMIN blocked from reassigning PORTAL_OWNER data (403), got %d", reasOwnerCode)
	}
	reasActiveCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+activeMemberID+"/reassign", ownerTok, nil, map[string]any{
		"targetAdminUserId": ownerID,
	})
	if reasActiveCode != http.StatusConflict && reasActiveCode != http.StatusBadRequest {
		testObj.Fatalf("expected reassign on active non-terminated user rejected (409/400), got %d", reasActiveCode)
	}
}

func verifyR15MultiLevelAclNearestGroupRestrictWins(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, topEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]any{"title": "DeptShared"})
	topFolderID := decodeData[vfs.FolderEntry](testObj, topEnv).ID
	_, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+topFolderID+"/subfolders", ownerTok, nil, map[string]any{"title": "RestrictedSub"})
	subFolderID := decodeData[vfs.FolderEntry](testObj, subEnv).ID
	secretFile := harness.uploadRawBytes(subFolderID, "payroll.xlsx", ownerTok, []byte("confidential-payroll"))

	grpID := createR15GroupWithMember(testObj, harness, ownerTok, "InternGroup", memberID)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+topFolderID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": memberID, "shareRole": access.ROLE_EDITING,
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+subFolderID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": grpID, "shareRole": access.ROLE_RESTRICT,
	})
	subCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+subFolderID, memberTok, nil, nil)
	dlCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+secretFile.ID+"/download", memberTok, nil, nil)
	if subCode != http.StatusForbidden || dlCode != http.StatusForbidden {
		testObj.Fatalf("expected child group restrict to override ancestor user editing, got sub=%d file=%d", subCode, dlCode)
	}
}

func createR15GroupWithMember(testObj *testing.T, harness *r7TestHarness, ownerTok string, grpName string, memberID string) string {
	testObj.Helper()
	grpCode, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, map[string]any{"name": grpName})
	if grpCode != http.StatusCreated {
		testObj.Fatalf("create group failed: %d", grpCode)
	}
	grpID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	addCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups/"+grpID+"/members", ownerTok, nil, map[string]any{
		"memberIds": []string{memberID},
	})
	if addCode != http.StatusOK {
		testObj.Fatalf("add group member failed: %d", addCode)
	}
	return grpID
}

func verifyR15LinkRoleGuardAndPasswordFingerprintInvalidation(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	docFile := harness.uploadRawBytes(myRootID, "protected-link.txt", ownerTok, []byte("link-protected-data"))

	badRoleCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docFile.ID+"/links", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_ROOM_MANAGER, "isPrimary": true,
	})
	if badRoleCode != http.StatusBadRequest {
		testObj.Fatalf("expected external link with room_manager role rejected with 400, got %d", badRoleCode)
	}
	linkCode, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docFile.ID+"/links", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_READ, "isPrimary": true, "password": "FirstPassword#1",
	})
	if linkCode != http.StatusOK {
		testObj.Fatalf("create password link failed: %d", linkCode)
	}
	linkTok := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv).LinkToken
	assertR15LinkPasswordRotationInvalidatesToken(testObj, harness, ownerTok, docFile.ID, linkTok)
}

func assertR15LinkPasswordRotationInvalidatesToken(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	fileID string,
	linkTok string,
) {
	testObj.Helper()
	verCode, verEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/acl/links/verify-password", "", nil, map[string]any{
		"linkToken": linkTok, "password": "FirstPassword#1",
	})
	if verCode != http.StatusOK {
		testObj.Fatalf("verify initial link password failed: %d", verCode)
	}
	oldPassTok := decodeData[map[string]any](testObj, verEnv)["linkPasswordToken"].(string)
	okCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/open", "", map[string]string{
		"X-DocSpace-Link-Token": linkTok, "X-DocSpace-Link-Password-Token": oldPassTok,
	}, map[string]any{})
	if okCode != http.StatusOK {
		testObj.Fatalf("expected initial linkPasswordToken to open file, got %d", okCode)
	}
	rotCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+fileID+"/links", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_READ, "isPrimary": true, "password": "RotatedPassword#2",
	})
	if rotCode != http.StatusOK {
		testObj.Fatalf("rotate link password failed: %d", rotCode)
	}
	staleCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/open", "", map[string]string{
		"X-DocSpace-Link-Token": linkTok, "X-DocSpace-Link-Password-Token": oldPassTok,
	}, map[string]any{})
	if staleCode == http.StatusOK {
		testObj.Fatalf("expected old linkPasswordToken rejected immediately after password change, got 200")
	}
}

func verifyR15MoveIntoVdrStripsPersonalExternalLink(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	docFile := harness.uploadRawBytes(myRootID, "moving-into-vdr.docx", ownerTok, []byte("moving-secret"))

	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docFile.ID+"/links", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_EDITING, "isPrimary": true,
	})
	oldLinkTok := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv).LinkToken
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R15SecretVdr", "roomType": access.ROOM_VDR,
	})
	vdrID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)

	opCode, opEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, map[string]any{
		"opType": "move", "fileIds": []string{docFile.ID}, "targetFolderId": vdrID,
	})
	if opCode != http.StatusAccepted && opCode != http.StatusCreated && opCode != http.StatusOK {
		testObj.Fatalf("submit move op failed: %d", opCode)
	}
	waitR15AsyncOpTerminal(testObj, harness, ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, opEnv).ID)
	anonCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+docFile.ID+"/open", "", map[string]string{
		"X-DocSpace-Link-Token": oldLinkTok,
	}, map[string]any{})
	if anonCode == http.StatusOK {
		testObj.Fatalf("expected personal external link stripped upon moving file into VDR room, got 200")
	}
}

func waitR15AsyncOpTerminal(testObj *testing.T, harness *r7TestHarness, tok string, opID string) string {
	testObj.Helper()
	deadline := time.Now().Add(6 * time.Second)
	for time.Now().Before(deadline) {
		codeStatus, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/ops", tok, nil, nil)
		if codeStatus == http.StatusOK {
			for _, item := range decodeData[[]vfs.AsyncOperationRecord](testObj, listEnv) {
				if item.ID == opID && (item.Status == "completed" || item.Status == "failed") {
					if item.Status == "failed" {
						testObj.Fatalf("async op %s failed: %s", opID, item.ErrorText)
					}
					return item.ResultURL
				}
			}
		}
		time.Sleep(30 * time.Millisecond)
	}
	testObj.Fatalf("timeout waiting for async op %s", opID)
	return ""
}

func verifyR15AsyncZipSubfileRestrictBlocksDownload(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, packEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]any{"title": "PackBundle"})
	packFolderID := decodeData[vfs.FolderEntry](testObj, packEnv).ID
	innerFile := harness.uploadRawBytes(packFolderID, "sensitive-inner.txt", ownerTok, []byte("inner-secret"))

	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+packFolderID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": memberID, "shareRole": access.ROLE_READ,
	})
	_, opEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", memberTok, nil, map[string]any{
		"opType": "bulk_download", "fileIds": []string{packFolderID},
	})
	opID := decodeData[vfs.AsyncOperationRecord](testObj, opEnv).ID
	resultURL := waitR15AsyncOpTerminal(testObj, harness, memberTok, opID)
	if resultURL == "" {
		resultURL = "/api/v1/ops/" + opID + "/download"
	}

	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+innerFile.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": memberID, "shareRole": access.ROLE_RESTRICT,
	})
	dlCode, _ := harness.reqWithHeaders(http.MethodGet, resultURL, memberTok, nil, nil)
	if dlCode != http.StatusForbidden {
		testObj.Fatalf("expected async zip download blocked with 403 after inner subfile restricted, got %d", dlCode)
	}
}

func verifyR15VdrCrossFolderOrderDenyIndexKickRetentionAndAnonCancel(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R15GuardedVdr", "roomType": access.ROOM_VDR,
	})
	vdrID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+vdrID, ownerTok, nil, map[string]any{"isDenyDownload": true})
	vdrDoc := harness.uploadRawBytes(vdrID, "vdr-doc.pdf", ownerTok, []byte("%PDF-1.4 vdr"))
	grantR14RoomRole(testObj, harness, ownerTok, vdrID, memberID, access.ROLE_READ)

	assertR15VdrOrderAndIndexGuards(testObj, harness, ownerTok, memberTok, vdrID, vdrDoc.ID)
	assertR15KickBlacklistSurvivesAuditSweep(testObj, harness, ownerTok, vdrID, adminID)
	assertR15AnonWritableLinkChunkCancelSucceeds(testObj, harness, ownerTok)
}

func assertR15VdrOrderAndIndexGuards(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberTok string,
	vdrID string,
	vdrDocID string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", memberTok, nil, nil)
	memberMyID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	tamperCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/folders/"+memberMyID+"/vdr-order", memberTok, nil, map[string]any{
		"items": []map[string]any{{"entryType": "file", "entryId": vdrDocID, "sortOrder": 99}},
	})
	if tamperCode != http.StatusBadRequest && tamperCode != http.StatusForbidden {
		testObj.Fatalf("expected cross-folder VDR order tamper rejected, got %d", tamperCode)
	}
	idxCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/rooms/"+vdrID+"/vdr/index.xlsx", memberTok, nil, nil)
	if idxCode != http.StatusForbidden {
		testObj.Fatalf("expected VDR index.xlsx download blocked under isDenyDownload, got %d", idxCode)
	}
	ownerIdxCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/rooms/"+vdrID+"/vdr/index", ownerTok, nil, nil)
	if ownerIdxCode != http.StatusOK {
		testObj.Fatalf("expected owner VDR index JSON still 200, got %d", ownerIdxCode)
	}
}

func assertR15KickBlacklistSurvivesAuditSweep(testObj *testing.T, harness *r7TestHarness, ownerTok string, roomID string, kickedUserID string) {
	testObj.Helper()
	grantR14RoomRole(testObj, harness, ownerTok, roomID, kickedUserID, access.ROLE_READ)
	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+kickedUserID, ownerTok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("kick room member failed: %d", delCode)
	}
	oldCutoff := time.Now().UTC().AddDate(-2, 0, 0)
	if _, err := harness.pool.Exec(context.Background(), "UPDATE audit_events SET created_at = $1 WHERE action = 'room.remove_user'", oldCutoff); err != nil {
		testObj.Fatalf("backdate kick audit event failed: %v", err)
	}
	harness.apiSrv.SweepExpiredAuditAndLoginEvents(context.Background())
	var remaining int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM audit_events WHERE action = 'room.remove_user' AND target_user_id = $1::uuid", kickedUserID).Scan(&remaining); err != nil || remaining == 0 {
		testObj.Fatalf("expected room.remove_user blacklist preserved across audit retention sweep, count=%d err=%v", remaining, err)
	}
}

func assertR15AnonWritableLinkChunkCancelSucceeds(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, dropEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]any{"title": "AnonDropBox"})
	dropFolderID := decodeData[vfs.FolderEntry](testObj, dropEnv).ID

	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+dropFolderID+"/links", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_CONTENT_CREATOR, "isPrimary": true,
	})
	anonLinkTok := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv).LinkToken
	linkHeaders := map[string]string{"X-DocSpace-Link-Token": anonLinkTok}

	initCode, initEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+dropFolderID+"/upload-sessions", "", linkHeaders, map[string]any{
		"fileName": "anon-big.bin", "totalSizeBytes": 65536, "conflictStrategy": "keep_both",
	})
	if initCode != http.StatusCreated {
		testObj.Fatalf("anon start chunk upload failed: %d", initCode)
	}
	sessID := decodeData[map[string]any](testObj, initEnv)["sessionId"].(string)
	cancelCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/uploads/"+sessID, "", linkHeaders, nil)
	if cancelCode != http.StatusOK {
		testObj.Fatalf("expected anonymous writable link able to cancel chunk upload session (200), got %d", cancelCode)
	}
}
