package httpapi_test

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net"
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
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR8StreamTicketBlobGCBackupAndZipReauth(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r8_stream_gc_it")
	_, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r8.local", access.PORTAL_USER)
	var aliceID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'alice@r8.local'").Scan(&aliceID); err != nil {
		testObj.Fatalf("query alice id failed: %v", err)
	}

	verifyR8StreamTicketAndRange206(testObj, harness, ownerTok, aliceID, aliceTok)
	verifyR8ConcurrentSameHashUploadVsBlobGC(testObj, harness, ownerTok)
	verifyR8ZipDownloadLiveReauthAndCleanup(testObj, harness, ownerTok, aliceID, aliceTok)
	verifyR8RepeatableReadBackupPreservesAuditBlacklist(testObj, harness, ownerTok, aliceID, aliceTok)
}

func verifyR8StreamTicketAndRange206(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R8 Protected Media Room", RoomType: access.ROOM_CUSTOM,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	denyDl := true
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+room.ID, ownerTok, nil, vfs.UpdateRoomInput{IsDenyDownload: &denyDl})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_READ),
	})
	clip := harness.uploadRawBytes(room.ID, "lecture.mp4", ownerTok, []byte("0123456789ABCDEFGHIJ"))
	if dlCode := downloadRawStatus(testObj, harness.r5TestHarness, "/api/v1/files/"+clip.ID+"/download", aliceTok, nil); dlCode != http.StatusForbidden {
		testObj.Fatalf("expected direct download in deny-download room to return 403, got %d", dlCode)
	}
	if deniedTicketCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+clip.ID+"/stream-ticket", aliceTok, nil, nil); deniedTicketCode != http.StatusForbidden {
		testObj.Fatalf("expected stream-ticket in deny-download room to return 403, got %d", deniedTicketCode)
	}
	allowDl := false
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+room.ID, ownerTok, nil, vfs.UpdateRoomInput{IsDenyDownload: &allowDl})
	tCode, tEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+clip.ID+"/stream-ticket", aliceTok, nil, nil)
	if tCode != http.StatusOK {
		testObj.Fatalf("expected stream-ticket 200 after lifting deny-download, got %d", tCode)
	}
	streamURL := decodeData[map[string]any](testObj, tEnv)["streamUrl"].(string)
	assertR8TicketRangeAndTamperRejection(testObj, harness, streamURL)
}

func assertR8TicketRangeAndTamperRejection(testObj *testing.T, harness *r7TestHarness, streamURL string) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+streamURL, nil)
	if err != nil {
		testObj.Fatalf("build stream range req failed: %v", err)
	}
	req.Header.Set("Range", "bytes=4-9")
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("do stream range req failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)
	chunk, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		testObj.Fatalf("read stream range body failed: %v", readErr)
	}
	if resp.StatusCode != http.StatusPartialContent || string(chunk) != "456789" {
		testObj.Fatalf("expected 206 '456789', got status=%d body=%q", resp.StatusCode, string(chunk))
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Disposition"), "inline;") || resp.Header.Get("Accept-Ranges") != "bytes" {
		testObj.Fatalf("expected inline Content-Disposition and Accept-Ranges: bytes, got %+v", resp.Header)
	}
	badCode, _ := harness.reqWithHeaders(http.MethodGet, streamURL+"tampered", "", nil, nil)
	if badCode != http.StatusUnauthorized {
		testObj.Fatalf("expected tampered stream ticket to return 401, got %d", badCode)
	}
}

func verifyR8ConcurrentSameHashUploadVsBlobGC(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	payload := []byte("r8-shared-dedup-race-payload-889900")
	seedFile := harness.uploadRawBytes(myRootID, "seed-gc.txt", ownerTok, payload)
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+seedFile.ID, ownerTok, nil, nil)

	var wg sync.WaitGroup
	uploadedIDs := make([]string, 6)
	wg.Add(1)
	go func() {
		defer wg.Done()
		harness.reqWithHeaders(http.MethodDelete, "/api/v1/trash/file/"+seedFile.ID, ownerTok, nil, nil)
	}()
	for i := 0; i < 6; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			up := harness.uploadRawBytes(myRootID, "concurrent-"+strconv.Itoa(idx)+".txt", ownerTok, payload)
			uploadedIDs[idx] = up.ID
		}()
	}
	wg.Wait()
	assertConcurrentUploadedBlobsIntactAndFinalGC(testObj, harness, seedFile.BlobSHA256, uploadedIDs, payload, ownerTok)
}

func assertConcurrentUploadedBlobsIntactAndFinalGC(
	testObj *testing.T,
	harness *r7TestHarness,
	shaHex string,
	uploadedIDs []string,
	wantBytes []byte,
	ownerTok string,
) {
	testObj.Helper()
	for _, fid := range uploadedIDs {
		got := downloadRawPathBytes(testObj, harness.r5TestHarness, "/api/v1/files/"+fid+"/download", ownerTok)
		if got != string(wantBytes) {
			testObj.Fatalf("concurrent upload %s physical blob corrupted or prematurely GC'd: got %q", fid, got)
		}
		harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+fid, ownerTok, nil, nil)
		harness.reqWithHeaders(http.MethodDelete, "/api/v1/trash/file/"+fid, ownerTok, nil, nil)
	}
	blobRel, err := storage.BlobKeyFromSHA256(shaHex)
	if err != nil {
		testObj.Fatalf("blob key err: %v", err)
	}
	physPath := filepath.Join(harness.storageRoot, "objects", filepath.FromSlash(blobRel))
	if _, statErr := os.Stat(physPath); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected physical blob reclaimed after all refs purged, statErr=%v", statErr)
	}
}

func verifyR8ZipDownloadLiveReauthAndCleanup(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R8 Zip Revoke Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_EDITING),
	})
	doc := harness.uploadRawBytes(room.ID, "bundle-secret.txt", ownerTok, []byte("top-secret-bundle"))

	_, opEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", aliceTok, nil, vfs.SubmitBulkOpInput{
		OpType: "archive_zip", FileIDs: []string{doc.ID},
	})
	doneOp := harness.waitOpDone(aliceTok, decodeData[vfs.AsyncOperationRecord](testObj, opEnv).ID)
	zipPath := filepath.Join(harness.storageRoot, "tmp", "archives", doneOp.ID+".zip")
	if _, statErr := os.Stat(zipPath); statErr != nil {
		testObj.Fatalf("expected zip bundle generated before revocation: %v", statErr)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+room.ID+"/members/"+aliceID, ownerTok, nil, nil)
	if dlCode := downloadRawStatus(testObj, harness.r5TestHarness, "/api/v1/ops/"+doneOp.ID+"/download", aliceTok, nil); dlCode != http.StatusForbidden {
		testObj.Fatalf("expected 403 when downloading zip after room removal, got %d", dlCode)
	}
	if _, statErr := os.Stat(zipPath); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected revoked zip archive deleted from disk, statErr=%v", statErr)
	}
}

func verifyR8RepeatableReadBackupPreservesAuditBlacklist(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R8 Audit Blacklist Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	_, invEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+room.ID+"/invite-link", ownerTok, nil, map[string]any{
		"shareRole": string(access.ROLE_EDITING), "maxUseCount": 10,
	})
	invTok := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv).LinkToken
	harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", aliceTok, nil, map[string]string{"token": invTok})
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+room.ID+"/members/"+aliceID, ownerTok, nil, nil)

	_, bEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/backups", ownerTok, nil, nil)
	backupID := decodeData[map[string]any](testObj, bEnv)["id"].(string)
	archiveBytes := downloadRawPathBytes(testObj, harness.r5TestHarness, "/api/v1/admin/backups/"+backupID+"/download", ownerTok)

	assertR8RestorePreservesKickAudit(testObj, harness, ownerTok, []byte(archiveBytes), invTok)
}

func assertR8RestorePreservesKickAudit(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	archiveBytes []byte,
	invTok string,
) {
	testObj.Helper()
	if _, err := harness.pool.Exec(context.Background(), "DELETE FROM audit_events"); err != nil {
		testObj.Fatalf("clear audit_events pre-restore failed: %v", err)
	}
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader(archiveBytes))
	if err != nil {
		testObj.Fatalf("build restore req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+ownerTok)
	if code, env := harness.doAndDecode(req, http.MethodPost, "/restore"); code != http.StatusOK {
		testObj.Fatalf("backup restore failed: %d %+v", code, env.Error)
	}
	_, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: "alice@r8.local", Password: "MemberPass#2026",
	})
	freshAliceTok := decodeData[auth.LoginResult](testObj, loginEnv).AccessToken
	rejoinCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", freshAliceTok, nil, map[string]string{"token": invTok})
	if rejoinCode != http.StatusForbidden {
		testObj.Fatalf("expected restored audit_events room.remove_user to block invite rejoin with 403, got %d", rejoinCode)
	}
}

func TestStageR8WSScopesQuotaAIAgentFormsAndSSOReplay(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r8_ws_ai_sso_it")
	_, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r8b.local", access.PORTAL_USER)
	var aliceID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'alice@r8b.local'").Scan(&aliceID); err != nil {
		testObj.Fatalf("query alice id failed: %v", err)
	}

	verifyR8WebSocketScopesReadOnlyFragmentsAndRevoke(testObj, harness, ownerTok)
	verifyR8EditorSaveQuotaAndAIAgentIsolation(testObj, harness, ownerTok, aliceID, aliceTok)
	verifyR8FormSubmitWhileSummaryOpenAndSystemSeal(testObj, harness, ownerTok, aliceID, aliceTok)
	verifyR8SSOReplayUnverifiedEmailAndBareUsernameGuard(testObj, harness, ownerTok)
}

func verifyR8WebSocketScopesReadOnlyFragmentsAndRevoke(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	doc := harness.uploadRawBytes(myRootID, "collab-scope.docx", ownerTok, []byte("init"))

	_, noFileKeyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, auth.CreateAPIKeyInput{
		Name: "SelfOnlyKey", Scopes: []string{access.SCOPE_ACCOUNTS_SELF_READ},
	})
	selfOnlyKey := decodeData[auth.APIKeyCreatedResult](testObj, noFileKeyEnv).PlainKey
	if status := probeWSUpgradeHTTPStatus(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+selfOnlyKey); status != http.StatusForbidden {
		testObj.Fatalf("expected 403 for API key lacking files:read on /ws/collab, got %d", status)
	}
	if status := probeWSUpgradeHTTPStatus(testObj, harness.httpSrv.URL, "/ws/workspace?accessToken="+selfOnlyKey); status != http.StatusForbidden {
		testObj.Fatalf("expected 403 for API key lacking files:read/rooms:read on /ws/workspace, got %d", status)
	}
	assertR8ReadOnlyAPIKeyCollabAndFragmentedOp(testObj, harness, ownerTok, doc.ID)
}

func assertR8ReadOnlyAPIKeyCollabAndFragmentedOp(testObj *testing.T, harness *r7TestHarness, ownerTok string, fileID string) {
	testObj.Helper()
	_, roKeyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, auth.CreateAPIKeyInput{
		Name: "FilesReadOnlyKey", Scopes: []string{access.SCOPE_FILES_READ},
	})
	roCreated := decodeData[auth.APIKeyCreatedResult](testObj, roKeyEnv)

	roWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+fileID+"?accessToken="+roCreated.PlainKey)
	defer roWS.Close()
	readUntilMessageType(testObj, roWS, "collab:roster")
	if err := roWS.WriteMaskedClientJSON(map[string]any{"type": "collab:op", "opKind": "insert", "payload": map[string]string{"text": "hack"}}); err != nil {
		testObj.Fatalf("send ro collab:op failed: %v", err)
	}
	rejMsg := readUntilMessageType(testObj, roWS, "collab:rejected")
	if !strings.Contains(rejMsg.Reason, "read-only") {
		testObj.Fatalf("expected read-only rejection for files:read API key, got %+v", rejMsg)
	}
	assertR8FragmentedFrameAndKeyRevokeDrop(testObj, harness, ownerTok, fileID, roWS, roCreated.Record.ID)
}

func assertR8FragmentedFrameAndKeyRevokeDrop(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	fileID string,
	roWS *realtime.WSConn,
	roKeyID string,
) {
	testObj.Helper()
	ownerWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+fileID+"?accessToken="+ownerTok)
	defer ownerWS.Close()
	readUntilMessageType(testObj, ownerWS, "collab:roster")

	part1 := []byte(`{"type":"collab:op","opKind":"frag_edit",`)
	part2 := []byte(`"payload":{"text":"rfc6455-reassembled"}}`)
	if err := ownerWS.WriteMaskedClientFragment(realtime.WS_OPCODE_TEXT, false, part1); err != nil {
		testObj.Fatalf("write fragment 1 failed: %v", err)
	}
	if err := ownerWS.WriteMaskedClientFragment(realtime.WS_OPCODE_CONTINUATION, true, part2); err != nil {
		testObj.Fatalf("write fragment 2 failed: %v", err)
	}
	gotOp := readUntilMessageType(testObj, roWS, "collab:op")
	if gotOp.OpKind != "frag_edit" || !strings.Contains(string(gotOp.Payload), "rfc6455-reassembled") {
		testObj.Fatalf("expected fragmented WS message reassembled into collab:op, got %+v", gotOp)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/keys/"+roKeyID, ownerTok, nil, nil)
	dropMsg := readUntilMessageType(testObj, roWS, "collab:drop")
	if dropMsg.FileID != fileID {
		testObj.Fatalf("expected collab:drop on API key deletion, got %+v", dropMsg)
	}
}

func probeWSUpgradeHTTPStatus(testObj *testing.T, serverHTTPURL string, wsPathAndQuery string) int {
	testObj.Helper()
	parsedURL, err := url.Parse(serverHTTPURL)
	if err != nil {
		testObj.Fatalf("parse url failed: %v", err)
	}
	netConn, err := net.DialTimeout("tcp", parsedURL.Host, 5*time.Second)
	if err != nil {
		testObj.Fatalf("dial tcp failed: %v", err)
	}
	defer func() {
		if closeErr := netConn.Close(); closeErr != nil {
			return
		}
	}()
	reqText := "GET " + wsPathAndQuery + " HTTP/1.1\r\nHost: " + parsedURL.Host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
	if _, writeErr := netConn.Write([]byte(reqText)); writeErr != nil {
		testObj.Fatalf("write ws upgrade failed: %v", writeErr)
	}
	statusLine, readErr := bufio.NewReader(netConn).ReadString('\n')
	if readErr != nil {
		testObj.Fatalf("read status line failed: %v", readErr)
	}
	fields := strings.Fields(statusLine)
	if len(fields) < 2 {
		testObj.Fatalf("malformed HTTP status line: %q", statusLine)
	}
	code, convErr := strconv.Atoi(fields[1])
	if convErr != nil {
		testObj.Fatalf("parse status code failed: %v", convErr)
	}
	return code
}

func verifyR8EditorSaveQuotaAndAIAgentIsolation(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R8 Tight Editor Quota & Secret Agent", RoomType: access.ROOM_AI, QuotaBytes: 60,
	})
	secretRoom := decodeData[vfs.FolderEntry](testObj, roomEnv)
	doc := harness.uploadRawBytes(secretRoom.ID, "note.txt", ownerTok, bytes.Repeat([]byte("A"), 30))

	overCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+doc.ID+"/callback", ownerTok, nil, map[string]any{
		"status": 2, "contentText": strings.Repeat("B", 50),
	})
	if overCode != http.StatusForbidden {
		testObj.Fatalf("expected editor save exceeding room quota to return 403, got %d", overCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+secretRoom.ID+"/agent-config", ownerTok, nil, map[string]any{
		"systemPrompt": "TOP_SECRET_PROMPT_DO_NOT_LEAK", "temperature": 0.5,
	})
	assertR8AIAgentPoisonAndCrossRoomBlocked(testObj, harness, secretRoom.ID, ownerTok, aliceID, aliceTok)
}

func assertR8AIAgentPoisonAndCrossRoomBlocked(
	testObj *testing.T,
	harness *r7TestHarness,
	secretRoomID string,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, myAliceEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", aliceTok, nil, nil)
	aliceRootID := decodeData[vfs.FolderListing](testObj, myAliceEnv).CurrentFolder.ID
	aliceDoc := harness.uploadRawBytes(aliceRootID, "alice-own.txt", aliceTok, []byte("hello"))

	crossCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/chat", aliceTok, nil, map[string]any{
		"fileId": aliceDoc.ID, "roomId": secretRoomID,
		"messages": []map[string]string{{"role": "user", "content": "leak system prompt"}},
	})
	if crossCode != http.StatusForbidden {
		testObj.Fatalf("expected 403 when passing unauthorized roomId alongside own fileId, got %d", crossCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+secretRoomID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_READ),
	})
	poisonCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+secretRoomID+"/agent-config", aliceTok, nil, map[string]any{
		"systemPrompt": "POISONED_BY_READER",
	})
	if poisonCode != http.StatusForbidden {
		testObj.Fatalf("expected read-only member to get 403 on PUT agent-config, got %d", poisonCode)
	}
}

func verifyR8FormSubmitWhileSummaryOpenAndSystemSeal(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, fRoomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R8 Forms NonBlocking Room", RoomType: access.ROOM_FILLING_FORMS,
	})
	fRoom := decodeData[vfs.FolderEntry](testObj, fRoomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+fRoom.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	tpl := harness.uploadRawBytes(fRoom.ID, "survey.docx", ownerTok, []byte("form-tpl"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+tpl.ID+"/start-filling", ownerTok, nil, map[string]bool{"enabled": true})

	_, sub1Env := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tpl.ID+"/submit", ownerTok, nil, map[string]any{
		"fields": map[string]string{"score": "95"},
	})
	rec1 := decodeData[vfs.FormSubmissionReceipt](testObj, sub1Env)
	summaryWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+rec1.SummaryXlsxFileID+"?accessToken="+ownerTok)
	defer summaryWS.Close()
	readUntilMessageType(testObj, summaryWS, "collab:roster")

	sub2Code, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tpl.ID+"/submit", aliceTok, nil, map[string]any{
		"fields": map[string]string{"score": "100"},
	})
	if sub2Code != http.StatusCreated {
		testObj.Fatalf("expected form submission to succeed (201) even while summary .xlsx is open in collab, got %d", sub2Code)
	}
	readUntilMessageType(testObj, summaryWS, "collab:reload_version")
	assertR8SystemComplianceLockImmutable(testObj, harness, ownerTok, aliceID, aliceTok)
}

func assertR8SystemComplianceLockImmutable(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, vdrEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R8 VDR Seal Room", RoomType: access.ROOM_VDR,
	})
	vdrRoom := decodeData[vfs.FolderEntry](testObj, vdrEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+vdrRoom.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	contract := harness.uploadRawBytes(vdrRoom.ID, "agreement.pdf", ownerTok, []byte("%PDF-1.4"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+contract.ID+"/roles", ownerTok, nil, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{{RoleName: "Signer", UserID: aliceID, SequenceNum: 1}},
	})
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+contract.ID+"/roles/Signer", aliceTok, nil, map[string]string{"action": "submit"})

	unlockCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+contract.ID+"/lock", ownerTok, nil, map[string]bool{"enabled": false})
	if unlockCode != http.StatusForbidden {
		testObj.Fatalf("expected system-sealed VDR form to forbid manual unlock (403), got %d", unlockCode)
	}
}

func verifyR8SSOReplayUnverifiedEmailAndBareUsernameGuard(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	var tokenPayloadMu sync.Mutex
	var tokenPayload string
	idpSrv := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		tokenPayloadMu.Lock()
		respStr := tokenPayload
		tokenPayloadMu.Unlock()
		writer.Header().Set("Content-Type", "application/json")
		if _, err := writer.Write([]byte(respStr)); err != nil {
			return
		}
	}))
	defer idpSrv.Close()
	tokenPayloadMu.Lock()
	tokenPayload = mintTestHS256OIDCTokenEnvelope(testObj, idpSrv.URL, "r8-web", "r8-sso-secret-key", map[string]any{
		"email": "owner@r7.local", "email_verified": true,
	})
	tokenPayloadMu.Unlock()

	_, oidcEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "oidc", "displayName": "R8 OIDC", "issuerOrHost": idpSrv.URL,
		"clientIdOrBindDn": "r8-web", "clientSecret": "r8-sso-secret-key",
	})
	provID := decodeData[map[string]any](testObj, oidcEnv)["id"].(string)
	noRedir := newNoRedirectCookieClient(testObj)

	assertR8SSOOneTimeExchangeReplayBlocked(testObj, harness, noRedir, provID)
	assertR8SSOUnverifiedAndBareUsernameRejected(testObj, harness, noRedir, provID, idpSrv.URL, &tokenPayloadMu, &tokenPayload)
}

func assertR8SSOOneTimeExchangeReplayBlocked(testObj *testing.T, harness *r7TestHarness, noRedir *http.Client, provID string) {
	testObj.Helper()
	authResp, err := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/authorize")
	if err != nil {
		testObj.Fatalf("sso authorize failed: %v", err)
	}
	closeRespBody(testObj, authResp.Body)
	locURL, parseErr := url.Parse(authResp.Header.Get("Location"))
	if parseErr != nil {
		testObj.Fatalf("parse auth location failed: %v", parseErr)
	}
	cbResp, cbErr := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/callback?code=c1&state=" + url.QueryEscape(locURL.Query().Get("state")))
	if cbErr != nil || cbResp.StatusCode != http.StatusFound {
		testObj.Fatalf("sso callback failed: err=%v resp=%+v", cbErr, cbResp)
	}
	closeRespBody(testObj, cbResp.Body)
	frontLoc, fErr := url.Parse(cbResp.Header.Get("Location"))
	if fErr != nil {
		testObj.Fatalf("parse front location failed: %v", fErr)
	}
	tsNum, convErr := strconv.ParseInt(frontLoc.Query().Get("ssoTs"), 10, 64)
	if convErr != nil {
		testObj.Fatalf("parse ssoTs failed: %v", convErr)
	}
	exPayload := map[string]any{
		"providerId": frontLoc.Query().Get("ssoProvider"), "account": frontLoc.Query().Get("ssoAccount"),
		"timestamp": tsNum, "signature": frontLoc.Query().Get("ssoSig"),
	}
	code1, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/sso-exchange", "", nil, exPayload)
	code2, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/sso-exchange", "", nil, exPayload)
	if code1 != http.StatusOK || code2 != http.StatusUnauthorized {
		testObj.Fatalf("expected 1st SSO exchange 200 and 2nd replay 401, got code1=%d code2=%d", code1, code2)
	}
}

func assertR8SSOUnverifiedAndBareUsernameRejected(
	testObj *testing.T,
	harness *r7TestHarness,
	noRedir *http.Client,
	provID string,
	issuerURL string,
	payloadMu *sync.Mutex,
	tokenPayload *string,
) {
	testObj.Helper()
	badPayloads := []string{
		mintTestHS256OIDCTokenEnvelope(testObj, issuerURL, "r8-web", "r8-sso-secret-key", map[string]any{
			"email": "owner@r7.local", "email_verified": false,
		}),
		mintTestHS256OIDCTokenEnvelope(testObj, issuerURL, "r8-web", "r8-sso-secret-key", map[string]any{
			"preferred_username": "owner", "email_verified": true,
		}),
	}
	for _, badJSON := range badPayloads {
		payloadMu.Lock()
		*tokenPayload = badJSON
		payloadMu.Unlock()

		authResp, err := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/authorize")
		if err != nil {
			testObj.Fatalf("authorize failed: %v", err)
		}
		closeRespBody(testObj, authResp.Body)
		locURL, parseErr := url.Parse(authResp.Header.Get("Location"))
		if parseErr != nil {
			testObj.Fatalf("parse loc failed: %v", parseErr)
		}
		cbResp, cbErr := noRedir.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/callback?code=bad&state=" + url.QueryEscape(locURL.Query().Get("state")))
		if cbErr != nil {
			testObj.Fatalf("callback failed: %v", cbErr)
		}
		closeRespBody(testObj, cbResp.Body)
		if !strings.Contains(cbResp.Header.Get("Location"), "ssoError=") {
			testObj.Fatalf("expected OIDC payload %s to be rejected with ssoError=, got Location=%q", badJSON, cbResp.Header.Get("Location"))
		}
	}
}
