package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR10TopologyQuotaReassignOrphanSearchAndWSOrigin(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r10_full_it")
	_, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r10.local", access.PORTAL_USER)
	var aliceID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'alice@r10.local'").Scan(&aliceID); err != nil {
		testObj.Fatalf("query alice id failed: %v", err)
	}
	var ownerID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE portal_type = 'owner' LIMIT 1").Scan(&ownerID); err != nil {
		testObj.Fatalf("query owner id failed: %v", err)
	}

	verifyR10ConcurrentFolderSwapNoCycle(testObj, harness, ownerTok)
	verifyR10SpecialFolderNameCollisionAndCloneQuota(testObj, harness, ownerTok)
	verifyR10ReassignSharedFolderSubtreeAndRecentOrphanClean(testObj, harness, ownerTok, ownerID, aliceID, aliceTok)
	verifyR10DirectStreamUploadQuotaPrecheckAndWSOriginGuard(testObj, harness, ownerTok)
}

func submitAsyncMoveRaw(baseURL string, token string, entryID string, destFolderID string) error {
	rawBody, err := json.Marshal(map[string]any{
		"opType": "move", "entryIds": []string{entryID}, "targetFolderId": destFolderID, "conflictStrategy": "duplicate",
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, baseURL+"/api/v1/ops", bytes.NewReader(rawBody))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

func verifyR10ConcurrentFolderSwapNoCycle(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, envA := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]string{"title": "CycleBoxA"})
	folderA := decodeData[vfs.FolderEntry](testObj, envA)
	_, envB := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]string{"title": "CycleBoxB"})
	folderB := decodeData[vfs.FolderEntry](testObj, envB)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if err := submitAsyncMoveRaw(harness.httpSrv.URL, ownerTok, folderA.ID, folderB.ID); err != nil {
			testObj.Errorf("submit move A->B failed: %v", err)
		}
	}()
	go func() {
		defer wg.Done()
		if err := submitAsyncMoveRaw(harness.httpSrv.URL, ownerTok, folderB.ID, folderA.ID); err != nil {
			testObj.Errorf("submit move B->A failed: %v", err)
		}
	}()
	wg.Wait()
	time.Sleep(250 * time.Millisecond)

	var mutualCycleCount int
	err := harness.pool.QueryRow(context.Background(), `
		SELECT COUNT(*) FROM folder_tree ft1
		JOIN folder_tree ft2 ON ft1.parent_id = ft2.folder_id AND ft1.folder_id = ft2.parent_id
		WHERE ft1.level > 0 AND ft2.level > 0
	`).Scan(&mutualCycleCount)
	if err != nil {
		testObj.Fatalf("query folder_tree cycle check failed: %v", err)
	}
	if mutualCycleCount != 0 {
		testObj.Fatalf("expected 0 mutual cycles in folder_tree after concurrent swap, got %d", mutualCycleCount)
	}
}

func verifyR10SpecialFolderNameCollisionAndCloneQuota(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, aiEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R10AISpace", "roomType": "ai_room",
	})
	aiRoom := decodeData[vfs.FolderEntry](testObj, aiEnv)

	dupSpecialCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+aiRoom.ID+"/subfolders", ownerTok, nil, map[string]string{
		"title": "Knowledge",
	})
	if dupSpecialCode == http.StatusCreated {
		testObj.Fatalf("expected creating duplicate 'Knowledge' subfolder in AI room to be rejected, got 201")
	}

	harness.uploadRawBytes(aiRoom.ID, "big-seed.txt", ownerTok, bytes.Repeat([]byte("Q"), 2048))
	if _, err := harness.pool.Exec(context.Background(), `UPDATE portal_settings SET default_room_quota_bytes = 512`); err != nil {
		testObj.Fatalf("set small default_room_quota_bytes failed: %v", err)
	}
	defer func() {
		if _, err := harness.pool.Exec(context.Background(), `UPDATE portal_settings SET default_room_quota_bytes = -2`); err != nil {
			testObj.Logf("restore default_room_quota_bytes warning: %v", err)
		}
	}()

	cloneCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+aiRoom.ID+"/clone", ownerTok, nil, map[string]any{
		"title": "ClonedExceedingQuotaRoom",
	})
	if cloneCode != http.StatusForbidden && cloneCode != http.StatusRequestEntityTooLarge && cloneCode != http.StatusBadRequest {
		testObj.Fatalf("expected cloning room exceeding default_room_quota_bytes to be rejected, got %d", cloneCode)
	}
}

func verifyR10ReassignSharedFolderSubtreeAndRecentOrphanClean(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	ownerID string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, aliceMyEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", aliceTok, nil, nil)
	aliceRootID := decodeData[vfs.FolderListing](testObj, aliceMyEnv).CurrentFolder.ID

	_, projEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+aliceRootID+"/subfolders", aliceTok, nil, map[string]string{
		"title": "AliceSharedProjectFolder",
	})
	projFolder := decodeData[vfs.FolderEntry](testObj, projEnv)
	projDoc := harness.uploadRawBytes(projFolder.ID, "handover-spec.txt", aliceTok, []byte("important-project-spec"))

	grantCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+projFolder.ID+"/subjects", aliceTok, nil, map[string]any{
		"subjectType": "user", "subjectId": ownerID, "shareRole": string(access.ROLE_EDITING),
	})
	if grantCode != http.StatusOK {
		testObj.Fatalf("share folder to owner failed: %d", grantCode)
	}

	termCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+aliceID+"/terminate", ownerTok, nil, nil)
	if termCode != http.StatusOK {
		testObj.Fatalf("terminate alice failed: %d", termCode)
	}
	assertR10ReassignMigratesFolderTreeAndPurgesOrphans(testObj, harness, ownerTok, ownerID, aliceID, projDoc.ID)
}

func assertR10ReassignMigratesFolderTreeAndPurgesOrphans(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	ownerID string,
	aliceID string,
	projDocID string,
) {
	testObj.Helper()
	_, checkEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/people/"+aliceID+"/reassign-check", ownerTok, nil, nil)
	checkRes := decodeData[auth.ReassignCheckResult](testObj, checkEnv)
	if !checkRes.HasSharedMyFiles || checkRes.SharedMyItemCount == 0 {
		testObj.Fatalf("expected CheckReassignNecessary HasSharedMyFiles=true for shared personal folder, got %+v", checkRes)
	}

	reassignCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+aliceID+"/reassign", ownerTok, nil, map[string]any{
		"targetAdminUserId": ownerID,
	})
	if reassignCode != http.StatusOK {
		testObj.Fatalf("reassign alice data to owner failed: %d", reassignCode)
	}

	var newOwner string
	if err := harness.pool.QueryRow(context.Background(), "SELECT owner_id::text FROM files WHERE id = $1::uuid", projDocID).Scan(&newOwner); err != nil {
		testObj.Fatalf("query reassigned file owner failed: %v", err)
	}
	if newOwner != ownerID {
		testObj.Fatalf("expected child file inside shared personal folder to be reassigned to owner %s, got %s", ownerID, newOwner)
	}

	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+projDocID, ownerTok, nil, nil)
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/trash/file/"+projDocID, ownerTok, nil, nil)
	var orphanTagLinks int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM tag_links WHERE entry_type = 'file' AND entry_id = $1::uuid", projDocID).Scan(&orphanTagLinks); err != nil {
		testObj.Fatalf("count orphan tag_links failed: %v", err)
	}
	if orphanTagLinks != 0 {
		testObj.Fatalf("expected 0 orphan tag_links after permanent file purge, got %d", orphanTagLinks)
	}
}

func verifyR10DirectStreamUploadQuotaPrecheckAndWSOriginGuard(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
) {
	testObj.Helper()
	_, bobTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "bob@r10.local", access.PORTAL_USER)
	var bobID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'bob@r10.local'").Scan(&bobID); err != nil {
		testObj.Fatalf("query bob id failed: %v", err)
	}
	if _, err := harness.pool.Exec(context.Background(), "UPDATE users SET quota_bytes = 256 WHERE id = $1::uuid", bobID); err != nil {
		testObj.Fatalf("set bob quota limit failed: %v", err)
	}
	_, bobMyEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", bobTok, nil, nil)
	bobRootID := decodeData[vfs.FolderListing](testObj, bobMyEnv).CurrentFolder.ID

	uploadReq, err := http.NewRequest(
		http.MethodPost,
		harness.httpSrv.URL+"/api/v1/folders/"+bobRootID+"/upload?fileName=exceed.bin",
		bytes.NewReader(bytes.Repeat([]byte("X"), 2048)),
	)
	if err != nil {
		testObj.Fatalf("build stream upload request failed: %v", err)
	}
	uploadReq.Header.Set("Authorization", "Bearer "+bobTok)
	resp, err := http.DefaultClient.Do(uploadReq)
	if err != nil {
		testObj.Fatalf("do stream upload request failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden && resp.StatusCode != http.StatusRequestEntityTooLarge {
		testObj.Fatalf("expected stream upload exceeding 256B user quota to fail with 403/413, got %d", resp.StatusCode)
	}
	assertR10CrossSiteWebSocketOriginRejected(testObj, harness, ownerTok)
}

func assertR10CrossSiteWebSocketOriginRejected(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	wsReq, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/ws/workspace?accessToken="+ownerTok, nil)
	if err != nil {
		testObj.Fatalf("build ws request failed: %v", err)
	}
	wsReq.Header.Set("Connection", "Upgrade")
	wsReq.Header.Set("Upgrade", "websocket")
	wsReq.Header.Set("Sec-WebSocket-Version", "13")
	wsReq.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	wsReq.Header.Set("Origin", "https://malicious-attacker.example.org")

	wsResp, err := http.DefaultClient.Do(wsReq)
	if err != nil {
		testObj.Fatalf("execute ws upgrade request failed: %v", err)
	}
	defer wsResp.Body.Close()
	if wsResp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("expected cross-origin WebSocket upgrade to be blocked with 403 Forbidden, got %d", wsResp.StatusCode)
	}
}
