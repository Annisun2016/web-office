package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

func TestStageR17ConcurrencyFileLockExclusivityAndDBConstraint(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17_lock_race_it")
	editorARec, editorATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "eda@r17.local", access.PORTAL_USER)
	editorBRec, editorBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "edb@r17.local", access.PORTAL_USER)

	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	docFile := harness.uploadRawBytes(myRootID, "race-lock.docx", ownerTok, []byte("r17-lock-content"))

	grantR17FileEditing(testObj, harness, ownerTok, docFile.ID, editorARec.ID)
	grantR17FileEditing(testObj, harness, ownerTok, docFile.ID, editorBRec.ID)

	verifyR17ConcurrentAPILockExclusivity(testObj, harness, docFile.ID, []string{ownerTok, editorATok, editorBTok})
	verifyR17DBSingleFileLockUniqueConstraint(testObj, harness, docFile.ID, editorARec.ID, editorBRec.ID)
}

func grantR17FileEditing(testObj *testing.T, harness *r7TestHarness, ownerTok string, fileID string, userID string) {
	testObj.Helper()
	codeStatus, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+fileID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": userID, "shareRole": access.ROLE_EDITING,
	})
	if codeStatus != http.StatusOK {
		testObj.Fatalf("grant file editing failed: %d", codeStatus)
	}
}

func verifyR17ConcurrentAPILockExclusivity(testObj *testing.T, harness *r7TestHarness, fileID string, tokens []string) {
	testObj.Helper()
	startGate := make(chan struct{})
	var waitGrp sync.WaitGroup
	var okCount, conflictCount atomic.Int32

	for _, tok := range tokens {
		waitGrp.Add(1)
		go func(callerTok string) {
			defer waitGrp.Done()
			<-startGate
			codeStatus, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+fileID+"/lock", callerTok, nil, map[string]any{"enabled": true})
			if codeStatus == http.StatusOK {
				okCount.Add(1)
			} else if codeStatus == http.StatusConflict {
				conflictCount.Add(1)
			}
		}(tok)
	}
	close(startGate)
	waitGrp.Wait()

	if okCount.Load() != 1 || conflictCount.Load() != int32(len(tokens)-1) {
		testObj.Fatalf("expected 1 lock winner and %d conflicts, got ok=%d conflict=%d", len(tokens)-1, okCount.Load(), conflictCount.Load())
	}
	var lockRows int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM tag_links WHERE entry_type = 'file' AND entry_id = $1::uuid AND is_file_lock = TRUE", fileID).Scan(&lockRows); err != nil || lockRows != 1 {
		testObj.Fatalf("expected exactly 1 is_file_lock row in tag_links, got %d (err=%v)", lockRows, err)
	}
}

func verifyR17DBSingleFileLockUniqueConstraint(testObj *testing.T, harness *r7TestHarness, fileID string, userAID string, userBID string) {
	testObj.Helper()
	ctx := context.Background()
	var tagAID, tagBID string
	if err := harness.pool.QueryRow(ctx, "INSERT INTO tags (owner_id, name, tag_type) VALUES (NULL, $1, 'locked') ON CONFLICT DO NOTHING RETURNING id::text", userAID).Scan(&tagAID); err != nil {
		if qErr := harness.pool.QueryRow(ctx, "SELECT id::text FROM tags WHERE owner_id IS NULL AND tag_type = 'locked' AND name = $1", userAID).Scan(&tagAID); qErr != nil {
			testObj.Fatalf("lookup lock tag A failed: %v", qErr)
		}
	}
	if err := harness.pool.QueryRow(ctx, "INSERT INTO tags (owner_id, name, tag_type) VALUES (NULL, $1, 'locked') ON CONFLICT DO NOTHING RETURNING id::text", userBID).Scan(&tagBID); err != nil {
		if qErr := harness.pool.QueryRow(ctx, "SELECT id::text FROM tags WHERE owner_id IS NULL AND tag_type = 'locked' AND name = $1", userBID).Scan(&tagBID); qErr != nil {
			testObj.Fatalf("lookup lock tag B failed: %v", qErr)
		}
	}
	otherTagID := tagBID
	var currentHolder string
	if err := harness.pool.QueryRow(ctx, `SELECT tg.name FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id WHERE tl.entry_id = $1::uuid AND tl.is_file_lock = TRUE`, fileID).Scan(&currentHolder); err != nil {
		testObj.Fatalf("query current lock holder failed: %v", err)
	}
	if currentHolder == userBID {
		otherTagID = tagAID
	}
	_, dupErr := harness.pool.Exec(ctx, "INSERT INTO tag_links (tag_id, entry_type, entry_id) VALUES ($1::uuid, 'file', $2::uuid)", otherTagID, fileID)
	if dupErr == nil {
		testObj.Fatalf("expected idx_tag_links_single_file_lock to reject second lock tag on same file")
	}
}

func TestStageR17ConcurrencyAsyncRecoverySweepAndLiveAuthRevocation(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17_async_rec_it")
	workerUser, workerTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "worker@r17.local", access.PORTAL_USER)

	verifyR17StartupRecoveryPreservesChunkUploadAndFreesQuota(testObj, harness, workerUser.ID, workerTok)
	verifyR17SweepTimeoutAndRetentionPurge(testObj, harness, workerUser.ID)
	verifyR17TerminateAndRevokeSessionAbortsQueuedOrRunningOps(testObj, harness, ownerTok)
}

func verifyR17StartupRecoveryPreservesChunkUploadAndFreesQuota(
	testObj *testing.T,
	harness *r7TestHarness,
	userID string,
	userTok string,
) {
	testObj.Helper()
	ctx := context.Background()
	for i := 0; i < vfs.MAX_ACTIVE_OPS_PER_USER; i++ {
		if _, err := harness.pool.Exec(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'archive_zip', 'running', 40, '{}'::jsonb)`, userID); err != nil {
			testObj.Fatalf("seed stuck running op failed: %v", err)
		}
	}
	var chunkOpID string
	if err := harness.pool.QueryRow(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'chunk_upload', 'running', 50, '{}'::jsonb) RETURNING id::text`, userID).Scan(&chunkOpID); err != nil {
		testObj.Fatalf("seed chunk_upload op failed: %v", err)
	}
	orphanZipPath := seedOrphanArchiveZipFile(testObj, harness.storageRoot, "00000000-0000-4000-8000-000000009999")
	blockedCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", userTok, nil, vfs.SubmitBulkOpInput{OpType: "empty_trash"})
	if blockedCode != http.StatusTooManyRequests {
		testObj.Fatalf("expected stuck ops to hit 429 quota before recovery, got %d", blockedCode)
	}

	tempRunner := buildR17StandaloneRunner(testObj, harness)
	defer tempRunner.Shutdown()

	if _, statErr := os.Stat(orphanZipPath); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected startup recovery to delete unreferenced orphan zip %s", orphanZipPath)
	}
	var chunkStatus string
	if err := harness.pool.QueryRow(ctx, "SELECT status FROM async_operations WHERE id = $1::uuid", chunkOpID).Scan(&chunkStatus); err != nil || chunkStatus != "running" {
		testObj.Fatalf("expected chunk_upload status preserved as running, got %q (err=%v)", chunkStatus, err)
	}
	allowedCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", userTok, nil, vfs.SubmitBulkOpInput{OpType: "empty_trash"})
	if allowedCode != http.StatusAccepted {
		testObj.Fatalf("expected user quota freed after startup recovery, got %d", allowedCode)
	}
}

func seedOrphanArchiveZipFile(testObj *testing.T, storageRoot string, opID string) string {
	testObj.Helper()
	archDir := filepath.Join(storageRoot, "tmp", "archives")
	if err := os.MkdirAll(archDir, 0o750); err != nil {
		testObj.Fatalf("mkdir archives failed: %v", err)
	}
	fullPath := filepath.Join(archDir, opID+".zip")
	if err := os.WriteFile(fullPath, []byte("PK-orphan-zip"), 0o640); err != nil {
		testObj.Fatalf("write orphan zip failed: %v", err)
	}
	return fullPath
}

func buildR17StandaloneRunner(testObj *testing.T, harness *r7TestHarness) *vfs.AsyncTaskRunner {
	testObj.Helper()
	blobStore, err := storage.NewBlobStorage(harness.storageRoot)
	if err != nil {
		testObj.Fatalf("open blob storage for standalone runner failed: %v", err)
	}
	chunkMgr := storage.NewChunkUploadManager(blobStore)
	svc := vfs.NewService(harness.pool, blobStore, chunkMgr, "r17-jwt-secret-key-for-test-only-32b")
	return vfs.NewAsyncTaskRunner(context.Background(), svc)
}

func verifyR17SweepTimeoutAndRetentionPurge(testObj *testing.T, harness *r7TestHarness, userID string) {
	testObj.Helper()
	ctx := context.Background()
	var staleOpID, expiredDoneID string
	const insStaleSQL = `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json, updated_at) VALUES ($1::uuid, 'copy', 'running', 20, '{}'::jsonb, NOW() - INTERVAL '2 hours') RETURNING id::text`
	if err := harness.pool.QueryRow(ctx, insStaleSQL, userID).Scan(&staleOpID); err != nil {
		testObj.Fatalf("insert stale op failed: %v", err)
	}
	const insOldDoneSQL = `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json, updated_at) VALUES ($1::uuid, 'delete', 'completed', 100, '{}'::jsonb, NOW() - INTERVAL '48 hours') RETURNING id::text`
	if err := harness.pool.QueryRow(ctx, insOldDoneSQL, userID).Scan(&expiredDoneID); err != nil {
		testObj.Fatalf("insert old completed op failed: %v", err)
	}
	runner := buildR17StandaloneRunner(testObj, harness)
	defer runner.Shutdown()
	// RecoverInterruptedOperations on startup already marked running->failed with NOW(), so reset updated_at to test SweepOperations timeout path.
	if _, err := harness.pool.Exec(ctx, "UPDATE async_operations SET status = 'running', updated_at = NOW() - INTERVAL '2 hours' WHERE id = $1::uuid", staleOpID); err != nil {
		testObj.Fatalf("reset stale op timestamp failed: %v", err)
	}
	reclaimed, purged, sweepErr := runner.SweepOperations(ctx, 30*time.Minute, 24*time.Hour, 6*time.Hour)
	if sweepErr != nil || reclaimed < 1 || purged < 1 {
		testObj.Fatalf("expected SweepOperations to reclaim >=1 and purge >=1, got reclaimed=%d purged=%d err=%v", reclaimed, purged, sweepErr)
	}
	var existsOld bool
	if err := harness.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM async_operations WHERE id = $1::uuid)", expiredDoneID).Scan(&existsOld); err != nil || existsOld {
		testObj.Fatalf("expected expired terminal op physically purged, exists=%v err=%v", existsOld, err)
	}
}

func verifyR17TerminateAndRevokeSessionAbortsQueuedOrRunningOps(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	ctx := context.Background()
	tempUser, tempTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "revokedop@r17.local", access.PORTAL_USER)
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", tempTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	victimFile := harness.uploadRawBytes(myRootID, "keep-alive.txt", tempTok, []byte("must-survive"))

	var sessionID string
	if err := harness.pool.QueryRow(ctx, "SELECT id::text FROM auth_sessions WHERE user_id = $1::uuid AND revoked_at IS NULL LIMIT 1", tempUser.ID).Scan(&sessionID); err != nil {
		testObj.Fatalf("query active session failed: %v", err)
	}
	runner := buildR17StandaloneRunner(testObj, harness)
	defer runner.Shutdown()

	if _, err := harness.pool.Exec(ctx, "UPDATE auth_sessions SET revoked_at = NOW() WHERE id = $1::uuid", sessionID); err != nil {
		testObj.Fatalf("revoke session in db failed: %v", err)
	}
	staleActor := vfs.AccessContext{
		UserID: tempUser.ID, PortalType: access.PORTAL_USER, IsAuthenticated: true, SessionID: sessionID,
	}
	submitted, subErr := runner.SubmitOperation(ctx, staleActor, vfs.SubmitBulkOpInput{
		OpType: "delete", FileIDs: []string{victimFile.ID},
	})
	if subErr != nil {
		testObj.Fatalf("submit op with pre-captured actor failed: %v", subErr)
	}
	waitForR17AsyncOpTerminalStatus(testObj, harness, submitted.ID, "failed")

	var rootType string
	if err := harness.pool.QueryRow(ctx, "SELECT root_folder_type FROM files WHERE id = $1::uuid", victimFile.ID).Scan(&rootType); err != nil || rootType != "user_root" {
		testObj.Fatalf("expected file untouched in user_root after session revocation blocked worker, got %q (err=%v)", rootType, err)
	}
	verifyR17TerminateCancelsPendingUserOp(testObj, harness, ownerTok, tempUser.ID)
}

func verifyR17TerminateCancelsPendingUserOp(testObj *testing.T, harness *r7TestHarness, ownerTok string, targetUserID string) {
	testObj.Helper()
	var queuedID string
	if err := harness.pool.QueryRow(context.Background(), `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'archive_zip', 'created', 0, '{}'::jsonb) RETURNING id::text`, targetUserID).Scan(&queuedID); err != nil {
		testObj.Fatalf("insert created op failed: %v", err)
	}
	termCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+targetUserID+"/terminate", ownerTok, nil, nil)
	if termCode != http.StatusOK {
		testObj.Fatalf("terminate member failed: %d", termCode)
	}
	waitForR17AsyncOpTerminalStatus(testObj, harness, queuedID, "failed")
}

func waitForR17AsyncOpTerminalStatus(testObj *testing.T, harness *r7TestHarness, opID string, wantStatus string) {
	testObj.Helper()
	deadline := time.Now().Add(5 * time.Second)
	var gotStatus string
	for time.Now().Before(deadline) {
		if err := harness.pool.QueryRow(context.Background(), "SELECT status FROM async_operations WHERE id = $1::uuid", opID).Scan(&gotStatus); err == nil && gotStatus == wantStatus {
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	testObj.Fatalf("async op %s did not reach status %q within timeout (last=%q)", opID, wantStatus, gotStatus)
}

func TestStageR17ConcurrencyCollabGroupUpgradeAndWriteRevalidation(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17_collab_rev_it")
	aliceRec, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r17.local", access.PORTAL_USER)

	roomID, docID := setupR17CollabRoomAndDoc(testObj, harness, ownerTok, aliceRec.ID)
	groupID := createR17GroupWithRoomEditing(testObj, harness, ownerTok, roomID)

	aliceWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+aliceTok)
	defer aliceWS.Close()
	readUntilMessageType(testObj, aliceWS, "collab:roster")

	addCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups/"+groupID+"/members", ownerTok, nil, map[string]any{
		"memberIds": []string{aliceRec.ID},
	})
	if addCode != http.StatusOK {
		testObj.Fatalf("add alice to group failed: %d", addCode)
	}
	readUntilMessageType(testObj, aliceWS, "collab:upgrade")

	verifyR17CollabOpAcceptedThenBlockedAfterSilentRevokeAndTrash(testObj, harness, ownerTok, aliceWS, roomID, groupID, docID)
}

func setupR17CollabRoomAndDoc(testObj *testing.T, harness *r7TestHarness, ownerTok string, aliceID string) (string, string) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R17CollabRoom", "roomType": access.ROOM_EDITING,
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create collab room failed: %d", roomCode)
	}
	roomID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	docFile := harness.uploadRawBytes(roomID, "live-spec.docx", ownerTok, []byte("initial-collab-body"))

	grpCode, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, auth.CreateGroupInput{
		Name: "R17ReadersGroup", MemberIDs: []string{aliceID},
	})
	if grpCode != http.StatusCreated {
		testObj.Fatalf("create readers group failed: %d", grpCode)
	}
	readersGroupID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	grantCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": readersGroupID, "shareRole": access.ROLE_READ,
	})
	if grantCode != http.StatusOK {
		testObj.Fatalf("grant readers group read on room failed: %d", grantCode)
	}
	return roomID, docFile.ID
}

func createR17GroupWithRoomEditing(testObj *testing.T, harness *r7TestHarness, ownerTok string, roomID string) string {
	testObj.Helper()
	grpCode, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, auth.CreateGroupInput{
		Name: "R17EditorsGroup",
	})
	if grpCode != http.StatusCreated {
		testObj.Fatalf("create group failed: %d", grpCode)
	}
	groupID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	grantCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": groupID, "shareRole": access.ROLE_EDITING,
	})
	if grantCode != http.StatusOK {
		testObj.Fatalf("grant group editing on room failed: %d", grantCode)
	}
	return groupID
}

func verifyR17CollabOpAcceptedThenBlockedAfterSilentRevokeAndTrash(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceWS *realtime.WSConn,
	roomID string,
	groupID string,
	docID string,
) {
	testObj.Helper()
	ownerWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+ownerTok)
	defer ownerWS.Close()
	readUntilMessageType(testObj, ownerWS, "collab:roster")

	sendR17CollabDelta(testObj, aliceWS, `{"ops":["insert-after-group-upgrade"]}`)
	forwarded := readUntilMessageType(testObj, ownerWS, "collab:op")
	if forwarded.SeqNum < 1 {
		testObj.Fatalf("expected positive seqNum after group upgrade write, got %+v", forwarded)
	}
	if _, err := harness.pool.Exec(context.Background(), "DELETE FROM access_grants WHERE entry_id = $1::uuid AND subject_type = 'group' AND subject_id = $2::uuid", roomID, groupID); err != nil {
		testObj.Fatalf("silent revoke group grant in db failed: %v", err)
	}
	var beforeCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM collab_ops_log WHERE file_id = $1::uuid", docID).Scan(&beforeCount); err != nil {
		testObj.Fatalf("count collab_ops_log before silent revoke write failed: %v", err)
	}
	sendR17CollabDelta(testObj, aliceWS, `{"ops":["illegal-after-revoke"]}`)
	rejMsg := readUntilMessageType(testObj, aliceWS, "collab:rejected")
	if strings.TrimSpace(rejMsg.Reason) == "" {
		testObj.Fatalf("expected non-empty rejection reason after silent permission revoke")
	}
	verifyR17CollabBlockedWhenTrashedInDB(testObj, harness, ownerWS, docID, beforeCount)
}

func verifyR17CollabBlockedWhenTrashedInDB(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerWS *realtime.WSConn,
	docID string,
	expectedLogCount int,
) {
	testObj.Helper()
	if _, err := harness.pool.Exec(context.Background(), "UPDATE files SET root_folder_type = 'trash_root' WHERE id = $1::uuid", docID); err != nil {
		testObj.Fatalf("mark file trash_root in db failed: %v", err)
	}
	sendR17CollabDelta(testObj, ownerWS, `{"ops":["illegal-in-trash"]}`)
	rejTrash := readUntilMessageType(testObj, ownerWS, "collab:rejected")
	if !strings.Contains(strings.ToLower(rejTrash.Reason), "trash") {
		testObj.Fatalf("expected trash rejection reason, got %q", rejTrash.Reason)
	}
	var afterCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM collab_ops_log WHERE file_id = $1::uuid", docID).Scan(&afterCount); err != nil || afterCount != expectedLogCount {
		testObj.Fatalf("expected collab_ops_log unchanged at %d, got %d (err=%v)", expectedLogCount, afterCount, err)
	}
}

func sendR17CollabDelta(testObj *testing.T, wsConn *realtime.WSConn, rawJSON string) {
	testObj.Helper()
	err := wsConn.WriteMaskedClientJSON(realtime.CollabWireMessage{
		Type: "collab:op", OpKind: "delta", Payload: json.RawMessage(rawJSON),
	})
	if err != nil {
		testObj.Fatalf("write collab:op frame failed: %v", err)
	}
}

func TestStageR17ConcurrencyQuerySessionTokenRejectedAndWebhooksAntiReplay(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17_token_webhook_it")
	verifyR17QueryAccessTokenRejectedOnRESTButAllowedOnWS(testObj, harness, ownerTok)
	verifyR17WebhookTimestampDeliverySignatureReplayAndRedaction(testObj, harness, ownerTok)
}

func verifyR17QueryAccessTokenRejectedOnRESTButAllowedOnWS(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	restQueryCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my?accessToken="+ownerTok, "", nil, nil)
	if restQueryCode != http.StatusUnauthorized {
		testObj.Fatalf("expected REST endpoint to reject ?accessToken=<jwt> with 401, got %d", restQueryCode)
	}
	bearerCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if bearerCode != http.StatusOK {
		testObj.Fatalf("expected Authorization: Bearer <jwt> to succeed with 200, got %d", bearerCode)
	}
	wsConn := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/workspace?accessToken="+ownerTok)
	wsConn.Close()
}

type capturedWebhookHit struct {
	timestamp   string
	deliveryID  string
	signature   string
	signatureTs string
	rawBody     []byte
}

func verifyR17WebhookTimestampDeliverySignatureReplayAndRedaction(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	const hookSecret = "r17-hmac-signing-secret-2026"
	var mu sync.Mutex
	hits := make([]capturedWebhookHit, 0, 4)

	receiver := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		bodyBytes, readErr := io.ReadAll(req.Body)
		if readErr != nil {
			writer.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		hits = append(hits, capturedWebhookHit{
			timestamp:   req.Header.Get(webhooks.TIMESTAMP_HEADER_NAME),
			deliveryID:  req.Header.Get(webhooks.DELIVERY_HEADER_NAME),
			signature:   req.Header.Get(webhooks.SIGNATURE_HEADER_NAME),
			signatureTs: req.Header.Get(webhooks.SIGNATURE_TS_HEADER_NAME),
			rawBody:     bodyBytes,
		})
		mu.Unlock()
		writer.WriteHeader(http.StatusOK)
	}))
	defer receiver.Close()

	createCode, createEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/webhooks", ownerTok, nil, webhooks.CreateWebhookInput{
		Name: "R17SecHook", PayloadURL: receiver.URL, SecretKey: hookSecret, IsSSLVerify: false, Triggers: []string{"file.archived"},
	})
	if createCode != http.StatusCreated {
		testObj.Fatalf("create webhook failed: %d", createCode)
	}
	hook := decodeData[webhooks.WebhookRecord](testObj, createEnv)
	deliveries, dispErr := harness.webhookSvc.DispatchEvent(context.Background(), "file.archived", map[string]any{"doc": "r17"})
	if dispErr != nil || len(deliveries) != 1 {
		testObj.Fatalf("dispatch file.archived failed: len=%d err=%v", len(deliveries), dispErr)
	}
	assertR17WebhookRedactionAndReplayGuard(testObj, harness, ownerTok, hook.ID, hookSecret, deliveries[0].ID, &mu, &hits)
}

func assertR17WebhookRedactionAndReplayGuard(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	hookID string,
	hookSecret string,
	firstDeliveryRowID int64,
	mu *sync.Mutex,
	hits *[]capturedWebhookHit,
) {
	testObj.Helper()
	mu.Lock()
	if len(*hits) != 1 {
		mu.Unlock()
		testObj.Fatalf("expected 1 webhook delivery hit, got %d", len(*hits))
	}
	firstHit := (*hits)[0]
	mu.Unlock()

	wantLegacySig1 := webhooks.ComputeHMACSignature256(hookSecret, firstHit.rawBody)
	wantTsSig1 := webhooks.ComputeTimestampHMACSignature256(hookSecret, firstHit.timestamp, firstHit.rawBody)
	if firstHit.timestamp == "" || firstHit.deliveryID == "" || firstHit.signature != wantLegacySig1 || firstHit.signatureTs != wantTsSig1 {
		testObj.Fatalf("invalid signed webhook headers: hit=%+v wantLegacy=%q wantTs=%q", firstHit, wantLegacySig1, wantTsSig1)
	}
	assertR17DeliveryLogsRedacted(testObj, harness, ownerTok, hookID, firstDeliveryRowID, firstHit.timestamp)

	repCode, _ := harness.reqWithHeaders(http.MethodPost, fmt.Sprintf("/api/v1/webhook-deliveries/%d/replay", firstDeliveryRowID), ownerTok, nil, nil)
	if repCode != http.StatusOK {
		testObj.Fatalf("expected subscribed replay to succeed (200), got %d", repCode)
	}
	mu.Lock()
	secondHit := (*hits)[1]
	mu.Unlock()
	wantTsSig2 := webhooks.ComputeTimestampHMACSignature256(hookSecret, secondHit.timestamp, secondHit.rawBody)
	if secondHit.deliveryID == "" || secondHit.deliveryID == firstHit.deliveryID || secondHit.signatureTs != wantTsSig2 {
		testObj.Fatalf("expected replay to issue fresh deliveryID and valid signatureTs: first=%q second=%q", firstHit.deliveryID, secondHit.deliveryID)
	}
	patchCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/webhooks/"+hookID, ownerTok, nil, map[string]any{
		"triggers": []string{"user.created"},
	})
	if patchCode != http.StatusOK {
		testObj.Fatalf("update webhook triggers failed: %d", patchCode)
	}
	unsubReplayCode, _ := harness.reqWithHeaders(http.MethodPost, fmt.Sprintf("/api/v1/webhook-deliveries/%d/replay", firstDeliveryRowID), ownerTok, nil, nil)
	if unsubReplayCode != http.StatusConflict {
		testObj.Fatalf("expected replay of unsubscribed trigger rejected with 409, got %d", unsubReplayCode)
	}
}

func assertR17DeliveryLogsRedacted(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	hookID string,
	deliveryRowID int64,
	timestampStr string,
) {
	testObj.Helper()
	listCode, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/webhooks/"+hookID+"/deliveries", ownerTok, nil, nil)
	if listCode != http.StatusOK {
		testObj.Fatalf("list webhook deliveries failed: %d", listCode)
	}
	records := decodeData[[]webhooks.DeliveryRecord](testObj, listEnv)
	wantTsMask := "t=" + timestampStr + "," + webhooks.REDACTED_TS_SIGNATURE_SUFFIX
	if len(records) == 0 ||
		records[0].RequestHeaders[webhooks.SIGNATURE_HEADER_NAME] != webhooks.REDACTED_SIGNATURE_VALUE ||
		records[0].RequestHeaders[webhooks.SIGNATURE_TS_HEADER_NAME] != wantTsMask {
		testObj.Fatalf("expected ListDeliveries signatures redacted, got %+v", records)
	}
	detCode, detEnv := harness.reqWithHeaders(http.MethodGet, fmt.Sprintf("/api/v1/webhook-deliveries/%d", deliveryRowID), ownerTok, nil, nil)
	if detCode != http.StatusOK {
		testObj.Fatalf("get webhook delivery detail failed: %d", detCode)
	}
	detMap := decodeData[map[string]any](testObj, detEnv)
	hdrStr, _ := detMap["requestHeaders"].(string)
	if !strings.Contains(hdrStr, webhooks.REDACTED_SIGNATURE_VALUE) || !strings.Contains(hdrStr, wantTsMask) {
		testObj.Fatalf("expected delivery detail requestHeaders redacted, got %q", hdrStr)
	}
}
