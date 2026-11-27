package httpapi_test

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

func TestStageR24W4SecurityConcurrencyPolicyRestoreAndForms(testObj *testing.T) {
	harness, ownerTok := setupStageR19Harness(testObj)
	adminRec, adminTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admin@r24w4.local", access.PORTAL_ADMIN)
	aliceRec, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r24w4.local", access.PORTAL_USER)
	bobRec, bobTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "bob@r24w4.local", access.PORTAL_USER)

	verifyR24W4ChunkUploadConcurrentSweepNoOrphanFalseKill(testObj, harness, aliceRec.ID)
	verifyR24W4TransferOwnerTOTPReplayBlocked(testObj, harness, ownerTok, adminRec.ID, adminTok)
	verifyR24W4ContactChangeImmediateRealtimeKick(testObj, harness, ownerTok, aliceRec.ID, aliceTok, bobRec.ID, bobTok)
	verifyR24W4CollabGranularPolicyAndWatermarkHotPush(testObj, harness, ownerTok, aliceRec.ID, aliceTok)
	verifyR24W4FormHomonymDraftDisambiguationAndCascadePurge(testObj, harness, ownerTok)
	verifyR24W4RestoreGateDaemonsAndWebhookEpochDrain(testObj, harness, ownerTok)
}

func verifyR24W4ChunkUploadConcurrentSweepNoOrphanFalseKill(testObj *testing.T, harness *r19TestHarness, ownerUserID string) {
	testObj.Helper()
	store, err := storage.NewBlobStorage(testObj.TempDir())
	if err != nil {
		testObj.Fatalf("NewBlobStorage failed: %v", err)
	}
	chunkMgr := storage.NewChunkUploadManager(store)
	chunkMgr.SetDatabasePool(harness.pool)

	freshOrphanPath, staleOrphanPath := seedR24OrphanPartFixtures(testObj, store.TempDir())
	stopSweeper := startR24PartSweeper(testObj, chunkMgr, 30*time.Minute)
	payload := bytes.Repeat([]byte("R24W4-CHUNK-SAFE-"), 2048)
	for iter := 0; iter < 8; iter++ {
		runR24ChunkSessionIter(testObj, chunkMgr, ownerUserID, iter, payload, stopSweeper)
	}
	stopSweeper()

	if _, statErr := os.Stat(freshOrphanPath); statErr != nil {
		testObj.Fatalf("expected young .part within safety age threshold to survive sweep, stat err=%v", statErr)
	}
	if _, statErr := os.Stat(staleOrphanPath); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected expired orphan .part older than cutoff to be deleted, stat err=%v", statErr)
	}
}

func seedR24OrphanPartFixtures(testObj *testing.T, tempDir string) (string, string) {
	testObj.Helper()
	freshOrphanPath := filepath.Join(tempDir, "young-untracked-orphan.part")
	if err := os.WriteFile(freshOrphanPath, []byte("young"), 0o600); err != nil {
		testObj.Fatalf("write fresh orphan .part failed: %v", err)
	}
	staleOrphanPath := filepath.Join(tempDir, "expired-orphan.part")
	if err := os.WriteFile(staleOrphanPath, []byte("expired"), 0o600); err != nil {
		testObj.Fatalf("write stale orphan .part failed: %v", err)
	}
	oldTime := time.Now().UTC().Add(-2 * time.Hour)
	if err := os.Chtimes(staleOrphanPath, oldTime, oldTime); err != nil {
		testObj.Fatalf("chtimes stale orphan failed: %v", err)
	}
	return freshOrphanPath, staleOrphanPath
}

func startR24PartSweeper(testObj *testing.T, chunkMgr *storage.ChunkUploadManager, ttl time.Duration) func() {
	stopSweep := make(chan struct{})
	var stopOnce sync.Once
	var sweepWg sync.WaitGroup
	sweepWg.Add(1)
	go func() {
		defer sweepWg.Done()
		for {
			select {
			case <-stopSweep:
				return
			default:
				if _, sweepErr := chunkMgr.CleanupExpiredUploadParts(context.Background(), ttl); sweepErr != nil {
					testObj.Errorf("concurrent CleanupExpiredUploadParts failed: %v", sweepErr)
					return
				}
			}
		}
	}()
	return func() {
		stopOnce.Do(func() { close(stopSweep) })
		sweepWg.Wait()
	}
}

func runR24ChunkSessionIter(testObj *testing.T, chunkMgr *storage.ChunkUploadManager, ownerUserID string, iter int, payload []byte, stopSweeper func()) {
	testObj.Helper()
	meta, createErr := chunkMgr.CreateSession(ownerUserID, "", "concurrent.bin", int64(len(payload)), storage.CONFLICT_DUPLICATE)
	if createErr != nil {
		stopSweeper()
		testObj.Fatalf("CreateSession iter=%d failed: %v", iter, createErr)
	}
	if _, appErr := chunkMgr.AppendChunk(meta.SessionID, ownerUserID, 0, bytes.NewReader(payload)); appErr != nil {
		stopSweeper()
		testObj.Fatalf("AppendChunk iter=%d failed: %v", iter, appErr)
	}
	if _, stored, finErr := chunkMgr.FinalizeSession(meta.SessionID, ownerUserID); finErr != nil || stored.SizeBytes != int64(len(payload)) {
		stopSweeper()
		testObj.Fatalf("FinalizeSession iter=%d failed (ENOENT race?): %v", iter, finErr)
	}
}

func verifyR24W4TransferOwnerTOTPReplayBlocked(testObj *testing.T, harness *r19TestHarness, ownerTok string, adminID string, adminTok string) {
	testObj.Helper()
	_, beginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/setup", ownerTok, nil, map[string]string{
		"password": "OwnerPass#2026",
	})
	enroll := decodeData[struct {
		SecretBase32 string `json:"secretBase32"`
	}](testObj, beginEnv)
	enrollCode, err := security.ComputeTOTPCodeAt(enroll.SecretBase32, time.Now().UTC())
	if err != nil {
		testObj.Fatalf("ComputeTOTPCodeAt enroll failed: %v", err)
	}
	if confirmStatus, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/confirm", ownerTok, nil, map[string]string{"code": enrollCode}); confirmStatus != http.StatusOK {
		testObj.Fatalf("confirm owner TOTP failed: %d", confirmStatus)
	}
	replayStatus, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/portal/transfer-owner", ownerTok, nil, map[string]string{
		"targetUserId": adminID, "currentPassword": "OwnerPass#2026", "totpCode": enrollCode,
	})
	if replayStatus != http.StatusUnauthorized && replayStatus != http.StatusForbidden {
		testObj.Fatalf("expected consumed TOTP code to be rejected on transfer-owner replay, got %d", replayStatus)
	}
	cleanupOwnerTOTPForR24(testObj, harness, ownerTok, adminTok)
}

func cleanupOwnerTOTPForR24(testObj *testing.T, harness *r19TestHarness, ownerTok string, adminTok string) {
	testObj.Helper()
	disableStatus, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/disable", ownerTok, nil, map[string]string{"password": "OwnerPass#2026"})
	if disableStatus == http.StatusOK {
		return
	}
	_, meEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, nil, nil)
	ownerProf := decodeData[auth.UserProfile](testObj, meEnv)
	if _, dbErr := harness.pool.Exec(context.Background(), "UPDATE users SET is_totp_enabled = FALSE, totp_secret = '' WHERE id = $1::uuid", ownerProf.ID); dbErr != nil {
		testObj.Fatalf("cleanup owner TOTP state failed: %v (adminTok=%d)", dbErr, len(adminTok))
	}
}

func verifyR24W4ContactChangeImmediateRealtimeKick(testObj *testing.T, harness *r19TestHarness, ownerTok string, aliceID string, aliceSession1Tok string, bobID string, bobTok string) {
	testObj.Helper()
	_, login2Env := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, map[string]string{
		"account": "alice@r24w4.local", "email": "alice@r24w4.local", "password": "MemberPass#2026",
	})
	aliceSession2Tok := decodeData[auth.LoginResult](testObj, login2Env).AccessToken
	docID := createR24SharedEditingDoc(testObj, harness, ownerTok, aliceID, bobID)

	verifySelfEmailChangeKicksOtherCollab(testObj, harness, docID, aliceSession1Tok, aliceSession2Tok)
	verifyAdminEmailChangeKicksAllSessions(testObj, harness, ownerTok, docID, bobID, bobTok)
}

func createR24SharedEditingDoc(testObj *testing.T, harness *r19TestHarness, ownerTok string, aliceID string, bobID string) string {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R24W4 Session Evict Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	for _, userID := range []string{aliceID, bobID} {
		harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]any{
			"subjectType": "user", "subjectId": userID, "shareRole": access.ROLE_EDITING,
		})
	}
	_, docEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerTok, nil, map[string]any{"fileName": "contact_kick.docx"})
	return decodeData[vfs.FileEntry](testObj, docEnv).ID
}

func verifySelfEmailChangeKicksOtherCollab(testObj *testing.T, harness *r19TestHarness, docID string, aliceSession1Tok string, aliceSession2Tok string) {
	testObj.Helper()
	aliceOtherCollabWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+aliceSession2Tok)
	defer aliceOtherCollabWS.Close()
	readUntilMessageType(testObj, aliceOtherCollabWS, "collab:roster")

	newEmail := "alice.renamed@r24w4.local"
	patchMeCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/auth/me", aliceSession1Tok, nil, auth.UpdateProfileInput{
		DisplayName: "Alice Self Updated", Email: &newEmail,
	})
	if patchMeCode != http.StatusOK {
		testObj.Fatalf("PATCH /api/v1/auth/me failed: %d", patchMeCode)
	}
	if dropOther := readUntilMessageType(testObj, aliceOtherCollabWS, "collab:drop"); dropOther.IsDowngradedToRO {
		testObj.Fatalf("expected other device session kicked with terminal collab:drop on self email change, got %+v", dropOther)
	}
}

func verifyAdminEmailChangeKicksAllSessions(testObj *testing.T, harness *r19TestHarness, ownerTok string, docID string, bobID string, bobTok string) {
	testObj.Helper()
	bobCollabWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+bobTok)
	defer bobCollabWS.Close()
	readUntilMessageType(testObj, bobCollabWS, "collab:roster")

	bobWorkspaceWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/workspace?accessToken="+bobTok)
	defer bobWorkspaceWS.Close()

	adminNewEmail := "bob.byadmin@r24w4.local"
	adminPatchCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+bobID, ownerTok, nil, auth.UpdateProfileInput{
		DisplayName: "Bob Admin Updated", Email: &adminNewEmail,
	})
	if adminPatchCode != http.StatusOK {
		testObj.Fatalf("PATCH /api/v1/people/{bobId} failed: %d", adminPatchCode)
	}
	if dropBob := readUntilMessageType(testObj, bobCollabWS, "collab:drop"); dropBob.IsDowngradedToRO {
		testObj.Fatalf("expected bob collab WS kicked immediately on AdminUpdatePerson email change, got %+v", dropBob)
	}
	assertWorkspaceForceLogoutFrame(testObj, bobWorkspaceWS)
}

func assertWorkspaceForceLogoutFrame(testObj *testing.T, wsConn *realtime.WSConn) {
	testObj.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		var evt map[string]any
		if err := wsConn.ReadJSON(&evt); err != nil {
			return
		}
		if evt["event"] == "session.revoked" || evt["event"] == "auth:force_logout" || evt["type"] == "auth:force_logout" {
			return
		}
	}
	testObj.Fatalf("expected workspace WS force logout event or close after AdminUpdatePerson contact change")
}

func verifyR24W4CollabGranularPolicyAndWatermarkHotPush(testObj *testing.T, harness *r19TestHarness, ownerTok string, aliceID string, aliceTok string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R24W4 VDR Policy Room", RoomType: access.ROOM_CUSTOM,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": access.ROLE_EDITING,
	})
	_, docEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerTok, nil, map[string]any{"fileName": "policy_live.docx"})
	doc := decodeData[vfs.FileEntry](testObj, docEnv)

	aliceWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+aliceTok)
	defer aliceWS.Close()
	readUntilMessageType(testObj, aliceWS, "collab:roster")

	if code, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]any{"subjectType": "user", "subjectId": aliceID, "shareRole": access.ROLE_REVIEW}); code != http.StatusOK {
		testObj.Fatalf("change alice role to review failed: %d", code)
	}
	reviewPolicyMsg := readUntilMessageType(testObj, aliceWS, "collab:policy_update")
	if reviewPolicyMsg.Permissions == nil || reviewPolicyMsg.Permissions.CanEdit || !reviewPolicyMsg.Permissions.CanReview {
		testObj.Fatalf("expected collab:policy_update with edit=false, review=true, got %+v", reviewPolicyMsg.Permissions)
	}
	assertDLPAndCommentHotPush(testObj, harness, ownerTok, room.ID, aliceID, aliceWS)
	assertVDRWatermarkHotPush(testObj, harness, ownerTok, aliceID, aliceTok)
}

func assertDLPAndCommentHotPush(testObj *testing.T, harness *r19TestHarness, ownerTok string, roomID string, aliceID string, aliceWS *realtime.WSConn) {
	testObj.Helper()
	denyCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+roomID, ownerTok, nil, map[string]any{
		"title": "R24W4 VDR Policy Room", "isDenyDownload": true,
	})
	if denyCode != http.StatusOK {
		testObj.Fatalf("enable room isDenyDownload failed: %d", denyCode)
	}
	dlpPolicyMsg := readUntilMessageType(testObj, aliceWS, "collab:policy_update")
	if dlpPolicyMsg.Permissions == nil || dlpPolicyMsg.Permissions.CanDownload || dlpPolicyMsg.Permissions.CanCopy || dlpPolicyMsg.Permissions.CanPrint {
		testObj.Fatalf("expected DLP permissions download/copy/print=false on collab:policy_update, got %+v", dlpPolicyMsg.Permissions)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": access.ROLE_COMMENT,
	})
	commentPolicyMsg := readUntilMessageType(testObj, aliceWS, "collab:policy_update")
	if commentPolicyMsg.Permissions == nil || !commentPolicyMsg.Permissions.CanComment || commentPolicyMsg.Permissions.CanReview {
		testObj.Fatalf("expected comment-only permissions in collab:policy_update, got %+v", commentPolicyMsg.Permissions)
	}
	if err := aliceWS.WriteMaskedClientJSON(map[string]any{
		"type": "collab:op", "opKind": "writer.html", "clientBaseVersion": 1, "payload": map[string]string{"html": "<p>Unauthorized Body Overwrite</p>"},
	}); err != nil {
		testObj.Fatalf("write body op as comment-only failed: %v", err)
	}
	if rejectedMsg := readUntilMessageType(testObj, aliceWS, "collab:rejected"); rejectedMsg.Reason == "" {
		testObj.Fatalf("expected collab:rejected when comment-only peer sends writer.html body overwrite")
	}
}

func assertVDRWatermarkHotPush(testObj *testing.T, harness *r19TestHarness, ownerTok string, aliceID string, aliceTok string) {
	testObj.Helper()
	_, vdrEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R24W4 VDR Live Watermark", RoomType: access.ROOM_VDR,
	})
	vdrRoom := decodeData[vfs.FolderEntry](testObj, vdrEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+vdrRoom.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": access.ROLE_FILL_FORMS,
	})
	_, vdrDocEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+vdrRoom.ID+"/documents", ownerTok, nil, map[string]any{"fileName": "vdr_nda.docx"})
	vdrDoc := decodeData[vfs.FileEntry](testObj, vdrDocEnv)
	vdrWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+vdrDoc.ID+"?accessToken="+aliceTok)
	defer vdrWS.Close()
	readUntilMessageType(testObj, vdrWS, "collab:roster")

	if wmCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+vdrRoom.ID+"/vdr/watermark", ownerTok, nil, vfs.WatermarkConfig{IsEnabled: true, Text: "SECRET-R24W4"}); wmCode != http.StatusOK {
		testObj.Fatalf("configure VDR watermark failed: %d", wmCode)
	}
	wmPolicyMsg := readUntilMessageType(testObj, vdrWS, "collab:policy_update")
	if wmPolicyMsg.WatermarkText == nil || *wmPolicyMsg.WatermarkText == "" {
		testObj.Fatalf("expected live watermarkText pushed in collab:policy_update, got %+v", wmPolicyMsg.WatermarkText)
	}
	if wmPolicyMsg.Permissions == nil || wmPolicyMsg.Permissions.CanDownload {
		testObj.Fatalf("expected VDR watermark to disable download in collab:policy_update, got %+v", wmPolicyMsg.Permissions)
	}
}

func verifyR24W4FormHomonymDraftDisambiguationAndCascadePurge(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	zw1Rec, zw1Tok := createMemberWithDisplayNameAndLogin(testObj, harness, ownerTok, "zw1@r24w4.local", "张伟")
	zw2Rec, zw2Tok := createMemberWithDisplayNameAndLogin(testObj, harness, ownerTok, "zw2@r24w4.local", "张伟")

	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R24W4 Homonym Forms", RoomType: access.ROOM_FILLING_FORMS,
	})
	formRoom := decodeData[vfs.FolderEntry](testObj, roomEnv)
	for _, uid := range []string{zw1Rec.ID, zw2Rec.ID} {
		harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+formRoom.ID+"/subjects", ownerTok, nil, map[string]any{
			"subjectType": "user", "subjectId": uid, "shareRole": access.ROLE_FILL_FORMS,
		})
	}
	tplDoc := harness.uploadRawBytes(formRoom.ID, "考核表.docx", ownerTok, []byte("PK-form-template"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+tplDoc.ID+"/start-filling", ownerTok, nil, map[string]any{"enabled": true})

	open1Code, open1Env := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tplDoc.ID+"/open", zw1Tok, nil, nil)
	open2Code, open2Env := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tplDoc.ID+"/open", zw2Tok, nil, nil)
	if open1Code != http.StatusOK || open2Code != http.StatusOK {
		testObj.Fatalf("expected both homonym employees '张伟' to open form without 500 conflict, got %d / %d", open1Code, open2Code)
	}
	sess1 := decodeData[vfs.FormOpenSession](testObj, open1Env)
	sess2 := decodeData[vfs.FormOpenSession](testObj, open2Env)
	if sess1.DraftFile == nil || sess2.DraftFile == nil || sess1.DraftFile.Title != "张伟 - 考核表.docx" || sess2.DraftFile.Title != "张伟 (2) - 考核表.docx" {
		testObj.Fatalf("expected '张伟 - 考核表.docx' and '张伟 (2) - 考核表.docx', got %+v and %+v", sess1.DraftFile, sess2.DraftFile)
	}
	assertFormRestartCascadePurgeAndCollabDrop(testObj, harness, ownerTok, tplDoc.ID, sess1.DraftFile, zw1Tok)
}

func assertFormRestartCascadePurgeAndCollabDrop(testObj *testing.T, harness *r19TestHarness, ownerTok string, tplDocID string, draftFile *vfs.FileEntry, zw1Tok string) {
	testObj.Helper()
	if _, err := harness.pool.Exec(context.Background(),
		"INSERT INTO files_order (parent_folder_id, entry_type, entry_id, sort_order) VALUES ($1::uuid, 'file', $2::uuid, 1)",
		draftFile.FolderID, draftFile.ID,
	); err != nil {
		testObj.Fatalf("seed polymorphic files_order for draft failed: %v", err)
	}
	draftWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+draftFile.ID+"?accessToken="+zw1Tok)
	defer draftWS.Close()
	readUntilMessageType(testObj, draftWS, "collab:roster")

	if restartCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+tplDocID+"/start-filling", ownerTok, nil, map[string]any{"enabled": true}); restartCode != http.StatusOK {
		testObj.Fatalf("restart form filling failed: %d", restartCode)
	}
	if dropDraft := readUntilMessageType(testObj, draftWS, "collab:drop"); dropDraft.IsDowngradedToRO {
		testObj.Fatalf("expected purged draft collab session dropped on SetFormStartFilling reset, got %+v", dropDraft)
	}
	var residualOrderCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM files_order WHERE entry_type = 'file' AND entry_id = $1::uuid", draftFile.ID).Scan(&residualOrderCount); err != nil || residualOrderCount != 0 {
		testObj.Fatalf("expected polymorphic files_order cleaned on draft purge, count=%d err=%v", residualOrderCount, err)
	}
}

func createMemberWithDisplayNameAndLogin(testObj *testing.T, harness *r19TestHarness, ownerTok string, email string, displayName string) (auth.UserProfile, string) {
	testObj.Helper()
	createCode, createEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/people", ownerTok, nil, auth.CreateMemberInput{
		Account: email, Email: email, DisplayName: displayName, Password: "MemberPass#2026", PortalType: access.PORTAL_USER,
	})
	if createCode != http.StatusCreated {
		testObj.Fatalf("create member %s failed: %d %+v", email, createCode, createEnv.Error)
	}
	prof := decodeData[auth.UserProfile](testObj, createEnv)
	_, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, map[string]string{
		"account": email, "email": email, "password": "MemberPass#2026",
	})
	return prof, decodeData[auth.LoginResult](testObj, loginEnv).AccessToken
}

func verifyR24W4RestoreGateDaemonsAndWebhookEpochDrain(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	hookReceiver, inFlightStarted, deliveredPreRestore, cleanupReceiver := startBlockingWebhookReceiver()
	defer cleanupReceiver()

	whSvc := webhooks.NewService(harness.pool, true)
	defer whSvc.Shutdown()
	_, ownerMeEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, nil, nil)
	ownerProf := decodeData[auth.UserProfile](testObj, ownerMeEnv)
	createdHook, err := whSvc.CreateWebhook(context.Background(), ownerProf.ID, access.PORTAL_OWNER, webhooks.CreateWebhookInput{
		Name: "R24W4 Restore Epoch Hook", PayloadURL: hookReceiver.URL, Triggers: []string{"*"},
	})
	if err != nil {
		testObj.Fatalf("CreateWebhook failed: %v", err)
	}

	dispatchDone := make(chan error, 1)
	go func() {
		_, dispErr := whSvc.DispatchEvent(context.Background(), "file.created", map[string]any{"preRestore": true})
		dispatchDone <- dispErr
	}()
	<-inFlightStarted

	initialEpoch := whSvc.RestoreEpoch()
	whSvc.DrainAndResetOnRestore()
	if whSvc.RestoreEpoch() <= initialEpoch {
		testObj.Fatalf("expected RestoreEpoch incremented after DrainAndResetOnRestore")
	}
	<-dispatchDone
	assertNoCrossEpochWebhookDelivery(testObj, harness, createdHook.ID, deliveredPreRestore)
	assertGuardedSweepsRunOutsideRestore(testObj, harness)
}

func startBlockingWebhookReceiver() (*httptest.Server, <-chan struct{}, *atomic.Int32, func()) {
	var deliveredPreRestore atomic.Int32
	inFlightStarted := make(chan struct{})
	releaseWebhookTarget := make(chan struct{})
	var startOnce, releaseOnce sync.Once
	hookReceiver := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		startOnce.Do(func() { close(inFlightStarted) })
		select {
		case <-releaseWebhookTarget:
		case <-req.Context().Done():
			return
		}
		deliveredPreRestore.Add(1)
		writer.WriteHeader(http.StatusOK)
	}))
	cleanup := func() {
		releaseOnce.Do(func() { close(releaseWebhookTarget) })
		hookReceiver.Close()
	}
	return hookReceiver, inFlightStarted, &deliveredPreRestore, cleanup
}

func assertNoCrossEpochWebhookDelivery(testObj *testing.T, harness *r19TestHarness, webhookID string, deliveredPreRestore *atomic.Int32) {
	testObj.Helper()
	var deliveryRows int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM webhook_deliveries WHERE webhook_id = $1::uuid", webhookID).Scan(&deliveryRows); err != nil {
		testObj.Fatalf("query webhook_deliveries failed: %v", err)
	}
	if deliveryRows != 0 || deliveredPreRestore.Load() != 0 {
		testObj.Fatalf("expected cross-epoch in-flight webhook delivery cancelled without DB write, rows=%d delivered=%d", deliveryRows, deliveredPreRestore.Load())
	}
}

func assertGuardedSweepsRunOutsideRestore(testObj *testing.T, harness *r19TestHarness) {
	testObj.Helper()
	releaseBg, entered := harness.apiSrv.TryEnterBackgroundTask()
	if !entered {
		testObj.Fatalf("expected TryEnterBackgroundTask to succeed outside restore window")
	}
	releaseBg()
	if skipped, sweepErr := harness.apiSrv.RunGuardedVDRLifetimeSweep(context.Background(), time.Now().UTC()); skipped || sweepErr != nil {
		testObj.Fatalf("expected RunGuardedVDRLifetimeSweep to run outside restore window, skipped=%v err=%v", skipped, sweepErr)
	}
	if skipped, sweepErr := harness.apiSrv.RunGuardedStorageAndGovernanceSweep(context.Background(), time.Now().UTC(), 24*time.Hour, 6*time.Hour); skipped || sweepErr != nil {
		testObj.Fatalf("expected RunGuardedStorageAndGovernanceSweep to run outside restore window, skipped=%v err=%v", skipped, sweepErr)
	}
}
