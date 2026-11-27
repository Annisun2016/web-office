package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

func closeHTTPBodyChecked(testObj *testing.T, body io.Closer) {
	testObj.Helper()
	if err := body.Close(); err != nil {
		testObj.Fatalf("close response body failed: %v", err)
	}
}

func TestStageR23W4CollabSyncAckGovernanceDevToolsStreamTicketAndVFSConcurrency(testObj *testing.T) {
	harness, ownerTok := setupStageR19Harness(testObj)
	aliceRec, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r23w4.local", access.PORTAL_USER)
	bobRec, bobTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "bob@r23w4.local", access.PORTAL_USER)

	verifyR23W4CollabSyncSameVersionAckAndReadGuard(testObj, harness, ownerTok, aliceRec.ID, aliceTok)
	verifyR23W4GovernanceDevToolsAndExternalShareEviction(testObj, harness, ownerTok, aliceRec.ID, aliceTok)
	verifyR23W4PasswordProtectedLinkStreamTicket(testObj, harness, ownerTok)
	verifyR23W4ConcurrentSiblingNamingAndChunkedRestore(testObj, harness, ownerTok)
	verifyR23W4OverwriteReloadAndRoomInviteReeval(testObj, harness, ownerTok, bobRec.ID, bobTok)
}

func setupCollabSyncTestRoomDoc(testObj *testing.T, harness *r19TestHarness, ownerTok string, aliceID string) (vfs.FolderEntry, vfs.FileEntry) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R23 Sync Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": access.ROLE_EDITING,
	})
	_, docEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerTok, nil, map[string]any{
		"fileName": "sync_check.xlsx",
	})
	return room, decodeData[vfs.FileEntry](testObj, docEnv)
}

func verifyR23W4CollabSyncSameVersionAckAndReadGuard(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	room, doc := setupCollabSyncTestRoomDoc(testObj, harness, ownerTok, aliceID)
	ownerWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+ownerTok)
	defer ownerWS.Close()
	readUntilMessageType(testObj, ownerWS, "collab:roster")

	if err := ownerWS.WriteMaskedClientJSON(map[string]any{
		"type": "collab:op", "opKind": "cell.set", "clientBaseVersion": 1, "payload": map[string]string{"cell": "A1", "val": "v1"},
	}); err != nil {
		testObj.Fatalf("owner write collab:op failed: %v", err)
	}
	aliceWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+aliceTok)
	defer aliceWS.Close()
	readUntilMessageType(testObj, aliceWS, "collab:roster")

	if err := aliceWS.WriteMaskedClientJSON(map[string]any{"type": "collab:sync", "afterSeq": 0, "clientBaseVersion": 1}); err != nil {
		testObj.Fatalf("alice write collab:sync failed: %v", err)
	}
	if replayedOp := readUntilMessageType(testObj, aliceWS, "collab:op"); replayedOp.SeqNum != 1 {
		testObj.Fatalf("expected replayed op seqNum=1, got %+v", replayedOp)
	}
	if baseAck := readUntilMessageType(testObj, aliceWS, "collab:base_version"); baseAck.CurrentVersion != 1 || baseAck.SeqNum < 1 {
		testObj.Fatalf("expected collab:base_version ack with CurrentVersion=1 and SeqNum>=1, got %+v", baseAck)
	}
	assertCollabCursorDropsOnRevokedRead(testObj, harness, aliceWS, room.ID, aliceID)
}

func assertCollabCursorDropsOnRevokedRead(testObj *testing.T, harness *r19TestHarness, aliceWS *realtime.WSConn, roomID string, aliceID string) {
	testObj.Helper()
	if _, err := harness.pool.Exec(context.Background(), "DELETE FROM access_grants WHERE entry_id = $1::uuid AND subject_id = $2::uuid", roomID, aliceID); err != nil {
		testObj.Fatalf("direct revoke grant failed: %v", err)
	}
	if err := aliceWS.WriteMaskedClientJSON(map[string]any{"type": "collab:cursor", "payload": map[string]string{"hint": "C3"}}); err != nil {
		testObj.Fatalf("alice cursor write failed: %v", err)
	}
	if dropFrame := readUntilMessageType(testObj, aliceWS, "collab:drop"); dropFrame.IsDowngradedToRO {
		testObj.Fatalf("expected terminal drop when read access revoked on collab:cursor, got %+v", dropFrame)
	}
}

func prepareGovernanceEvictionFixtures(testObj *testing.T, harness *r19TestHarness, ownerTok string, aliceID string, aliceTok string) (string, string, string, string) {
	testObj.Helper()
	_, keyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", aliceTok, nil, auth.CreateAPIKeyInput{
		Name: "Alice Dev Key", Scopes: []string{"files:read", "files:write"}, ExpiresInDays: 7,
	})
	aliceKey := decodeData[auth.APIKeyCreatedResult](testObj, keyEnv)
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R23 Gov Room", RoomType: access.ROOM_PUBLIC,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": aliceID, "shareRole": access.ROLE_CONTENT_CREATOR,
	})
	_, docEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerTok, nil, map[string]any{"fileName": "gov_doc.docx"})
	doc := decodeData[vfs.FileEntry](testObj, docEnv)
	_, linksEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/acl/folder/"+room.ID+"/links", ownerTok, nil, nil)
	linksResp := decodeData[struct {
		Links []vfs.ExternalLinkRecord `json:"links"`
	}](testObj, linksEnv)
	_, ticketEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+doc.ID+"/stream-ticket", aliceKey.PlainKey, nil, nil)
	ticketData := decodeData[struct {
		StreamURL string `json:"streamUrl"`
	}](testObj, ticketEnv)
	return doc.ID, aliceKey.PlainKey, linksResp.Links[0].LinkToken, ticketData.StreamURL
}

func verifyR23W4GovernanceDevToolsAndExternalShareEviction(
	testObj *testing.T,
	harness *r19TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	docID, plainKey, pubToken, streamURL := prepareGovernanceEvictionFixtures(testObj, harness, ownerTok, aliceID, aliceTok)
	apiKeyWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+plainKey)
	defer apiKeyWS.Close()
	readUntilMessageType(testObj, apiKeyWS, "collab:roster")

	guestWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?linkToken="+pubToken)
	defer guestWS.Close()
	readUntilMessageType(testObj, guestWS, "collab:roster")

	govCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"timezoneName": "Asia/Shanghai", "aiServicesEnabled": true,
		"limitDevtoolsToAdmins": true, "allowExternalShare": false, "allowMemberInvitations": true,
	})
	if govCode != http.StatusOK {
		testObj.Fatalf("update governance failed: %d", govCode)
	}
	if keyDrop := readUntilMessageType(testObj, apiKeyWS, "collab:drop"); keyDrop.IsDowngradedToRO {
		testObj.Fatalf("expected non-admin API key collab peer evicted, got %+v", keyDrop)
	}
	if guestDrop := readUntilMessageType(testObj, guestWS, "collab:drop"); guestDrop.IsDowngradedToRO {
		testObj.Fatalf("expected external guest peer evicted, got %+v", guestDrop)
	}
	streamResp, err := http.Get(harness.httpSrv.URL + streamURL)
	if err != nil {
		testObj.Fatalf("GET stream by restricted API key ticket failed: %v", err)
	}
	closeHTTPBodyChecked(testObj, streamResp.Body)
	if streamResp.StatusCode != http.StatusUnauthorized {
		testObj.Fatalf("expected 401 when non-admin API key stream ticket consumed, got %d", streamResp.StatusCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"timezoneName": "Asia/Shanghai", "aiServicesEnabled": true,
		"limitDevtoolsToAdmins": false, "allowExternalShare": true, "allowMemberInvitations": true,
	})
}

func issueProtectedLinkStreamURL(testObj *testing.T, harness *r19TestHarness, ownerTok string) (string, string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/my", ownerTok, nil, nil)
	myRoot := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder
	_, docEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRoot.ID+"/documents", ownerTok, nil, map[string]any{
		"fileName": "protected_stream.pdf",
	})
	doc := decodeData[vfs.FileEntry](testObj, docEnv)
	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+doc.ID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_READ, PlainPassword: "Secret#123",
	})
	linkRec := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)
	_, verifyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/acl/links/verify-password", "", nil, map[string]string{
		"linkToken": linkRec.LinkToken, "password": "Secret#123",
	})
	verifyOut := decodeData[struct {
		LinkPasswordToken string `json:"linkPasswordToken"`
	}](testObj, verifyEnv)
	issueCode, ticketEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+doc.ID+"/stream-ticket", "", map[string]string{
		"X-DocSpace-Link-Token": linkRec.LinkToken, "X-DocSpace-Link-Password-Token": verifyOut.LinkPasswordToken,
	}, nil)
	if issueCode != http.StatusOK {
		testObj.Fatalf("issue stream-ticket for password-protected link failed: %d", issueCode)
	}
	ticketOut := decodeData[struct {
		StreamURL string `json:"streamUrl"`
	}](testObj, ticketEnv)
	return doc.ID, ticketOut.StreamURL
}

func verifyR23W4PasswordProtectedLinkStreamTicket(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	docID, streamURL := issueProtectedLinkStreamURL(testObj, harness, ownerTok)
	okResp, err := http.Get(harness.httpSrv.URL + streamURL)
	if err != nil {
		testObj.Fatalf("GET password-protected streamUrl failed: %v", err)
	}
	closeHTTPBodyChecked(testObj, okResp.Body)
	if okResp.StatusCode != http.StatusOK {
		testObj.Fatalf("expected 200 OK for password-protected streamUrl consumption, got %d", okResp.StatusCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_READ, PlainPassword: "RotatedPassword#456",
	})
	rotatedResp, err := http.Get(harness.httpSrv.URL + streamURL)
	if err != nil {
		testObj.Fatalf("GET streamUrl after password rotation failed: %v", err)
	}
	closeHTTPBodyChecked(testObj, rotatedResp.Body)
	if rotatedResp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("expected 403 Forbidden after link password rotated, got %d", rotatedResp.StatusCode)
	}
}

type chunkedOnlyReader struct {
	inner io.Reader
}

func (reader *chunkedOnlyReader) Read(buf []byte) (int, error) {
	return reader.inner.Read(buf)
}

func verifyR23W4ConcurrentSiblingNamingAndChunkedRestore(testObj *testing.T, harness *r19TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/my", ownerTok, nil, nil)
	myRoot := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder
	_, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRoot.ID+"/subfolders", ownerTok, nil, map[string]string{"title": "ConcurrentTarget"})
	targetDir := decodeData[vfs.FolderEntry](testObj, subEnv)

	assertConcurrentDuplicateUploadsUnique(testObj, harness, ownerTok, targetDir.ID)
	assertChunkedRestoreHonorsTargetFolder(testObj, harness, ownerTok, myRoot.ID, targetDir.ID)
}

func assertConcurrentDuplicateUploadsUnique(testObj *testing.T, harness *r19TestHarness, ownerTok string, targetFolderID string) {
	testObj.Helper()
	const workerCount = 8
	var wg sync.WaitGroup
	wg.Add(workerCount)
	createdTitles := make([]string, workerCount)
	for i := 0; i < workerCount; i++ {
		slotIdx := i
		go func() {
			defer wg.Done()
			code, env := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+targetFolderID+"/documents", ownerTok, nil, map[string]any{
				"fileName": "report.docx", "conflictStrategy": storage.CONFLICT_DUPLICATE,
			})
			if code != http.StatusCreated {
				testObj.Errorf("concurrent duplicate document creation failed with status %d", code)
				return
			}
			createdTitles[slotIdx] = decodeData[vfs.FileEntry](testObj, env).Title
		}()
	}
	wg.Wait()
	uniqueSet := make(map[string]bool)
	for _, title := range createdTitles {
		if title != "" {
			uniqueSet[strings.ToLower(title)] = true
		}
	}
	if len(uniqueSet) != workerCount {
		testObj.Fatalf("expected %d unique titles under concurrent duplicate uploads, got %d: %v", workerCount, len(uniqueSet), createdTitles)
	}
}

func assertChunkedRestoreHonorsTargetFolder(testObj *testing.T, harness *r19TestHarness, ownerTok string, sourceFolderID string, targetFolderID string) {
	testObj.Helper()
	_, toTrashEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+sourceFolderID+"/documents", ownerTok, nil, map[string]any{"fileName": "chunked_restore.docx"})
	trashDoc := decodeData[vfs.FileEntry](testObj, toTrashEnv)
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+trashDoc.ID, ownerTok, nil, nil)

	chunkedBody := &chunkedOnlyReader{inner: bytes.NewBufferString(fmt.Sprintf(`{"targetFolderId":%q}`, targetFolderID))}
	restoreReq, reqErr := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/files/"+trashDoc.ID+"/restore", chunkedBody)
	if reqErr != nil {
		testObj.Fatalf("create chunked restore request failed: %v", reqErr)
	}
	restoreReq.ContentLength = -1
	restoreReq.Header.Set("Authorization", "Bearer "+ownerTok)
	restoreReq.Header.Set("Content-Type", "application/json")
	restoreResp, err := http.DefaultClient.Do(restoreReq)
	if err != nil {
		testObj.Fatalf("chunked restore request failed: %v", err)
	}
	var restoreEnv rawEnvelope
	if decErr := json.NewDecoder(restoreResp.Body).Decode(&restoreEnv); decErr != nil {
		testObj.Fatalf("decode restore envelope failed: %v", decErr)
	}
	closeHTTPBodyChecked(testObj, restoreResp.Body)
	if restoreResp.StatusCode != http.StatusOK {
		testObj.Fatalf("expected 200 OK on ContentLength=-1 restore, got %d", restoreResp.StatusCode)
	}
	if restoredFile := decodeData[vfs.FileEntry](testObj, restoreEnv); restoredFile.FolderID != targetFolderID {
		testObj.Fatalf("expected ContentLength=-1 restore to honor targetFolderId=%s, got %s", targetFolderID, restoredFile.FolderID)
	}
}

func verifyR23W4OverwriteReloadAndRoomInviteReeval(testObj *testing.T, harness *r19TestHarness, ownerTok string, bobID string, bobTok string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R23 Overwrite & Invite Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": bobID, "shareRole": access.ROLE_READ,
	})
	_, docEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerTok, nil, map[string]any{"fileName": "live_spec.docx"})
	doc := decodeData[vfs.FileEntry](testObj, docEnv)

	bobWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+bobTok)
	defer bobWS.Close()
	readUntilMessageType(testObj, bobWS, "collab:roster")

	assertRestOverwriteNotifiesViewer(testObj, harness, ownerTok, room.ID, bobWS)
	assertAcceptInviteUpgradesSession(testObj, harness, ownerTok, bobTok, room.ID, doc.ID, bobWS)
}

func assertRestOverwriteNotifiesViewer(testObj *testing.T, harness *r19TestHarness, ownerTok string, roomID string, bobWS *realtime.WSConn) {
	testObj.Helper()
	uploadReq, reqErr := http.NewRequest(
		http.MethodPost,
		harness.httpSrv.URL+"/api/v1/folders/"+roomID+"/upload?fileName=live_spec.docx&conflictStrategy=overwrite",
		bytes.NewReader([]byte("Overwritten v2 bytes")),
	)
	if reqErr != nil {
		testObj.Fatalf("build overwrite request failed: %v", reqErr)
	}
	uploadReq.Header.Set("Authorization", "Bearer "+ownerTok)
	uploadResp, err := http.DefaultClient.Do(uploadReq)
	if err != nil {
		testObj.Fatalf("REST overwrite upload failed: %v", err)
	}
	closeHTTPBodyChecked(testObj, uploadResp.Body)
	if uploadResp.StatusCode != http.StatusCreated {
		testObj.Fatalf("expected 201 on REST overwrite with only read-only viewer connected, got %d", uploadResp.StatusCode)
	}
	if reloadMsg := readUntilMessageType(testObj, bobWS, "collab:reload_version"); reloadMsg.CurrentVersion != 2 {
		testObj.Fatalf("expected read-only viewer to receive collab:reload_version v2 after REST overwrite, got %+v", reloadMsg)
	}
}

func assertAcceptInviteUpgradesSession(testObj *testing.T, harness *r19TestHarness, ownerTok string, bobTok string, roomID string, docID string, bobWS *realtime.WSConn) {
	testObj.Helper()
	_, invEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_EDITING,
	})
	invOut := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv)
	accCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", bobTok, nil, map[string]string{
		"token": invOut.LinkToken,
	})
	if accCode != http.StatusOK {
		testObj.Fatalf("accept room invite failed: %d", accCode)
	}
	if upgradeMsg := readUntilMessageType(testObj, bobWS, "collab:upgrade"); upgradeMsg.FileID != docID {
		testObj.Fatalf("expected collab:upgrade on accepting editing room invite, got %+v", upgradeMsg)
	}
}
