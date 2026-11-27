package httpapi_test

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR14WsQuotaCasPoisonAiPromptS3RegionChunkQuotaFormSummaryAndRoomInvite(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r14_full_it")
	roomAdminRec, roomAdminTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "roomadmin@r14.local", access.PORTAL_ROOM_ADMIN)
	memberRec, memberTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "member@r14.local", access.PORTAL_USER)

	verifyR14WebSocketPerUserQuota429AndRelease(testObj, harness, memberTok)
	verifyR14BackupRestoreRejectsPoisonedBlobHashAndPreservesData(testObj, harness, ownerTok)
	verifyR14RoomAgentPromptRedactionAndModelWhitelist(testObj, harness, ownerTok, roomAdminRec.ID, roomAdminTok, memberRec.ID, memberTok)
	verifyR14ExternalStorageRegionAndRoleIsolation(testObj, harness, ownerTok, roomAdminTok, memberTok)
	verifyR14InFlightChunkReservationBlocksDirectUploadOverflow(testObj, harness, ownerTok)
	verifyR14FormCorruptBase64AndSummaryInPlaceOverwrite(testObj, harness, ownerTok)
	verifyR14RoomInviteNoDowngradeAndIdempotentUseCount(testObj, harness, ownerTok, roomAdminRec.ID, roomAdminTok, memberTok)
}

func dialRawWorkspaceWS(testObj *testing.T, serverURL string, bearerTok string) (net.Conn, int) {
	testObj.Helper()
	parsedURL, parseErr := url.Parse(serverURL)
	if parseErr != nil {
		testObj.Fatalf("parse server url failed: %v", parseErr)
	}
	rawConn, dialErr := net.Dial("tcp", parsedURL.Host)
	if dialErr != nil {
		testObj.Fatalf("dial tcp websocket failed: %v", dialErr)
	}
	reqLines := strings.Join([]string{
		"GET /ws/workspace HTTP/1.1",
		"Host: " + parsedURL.Host,
		"Upgrade: websocket",
		"Connection: Upgrade",
		"Sec-WebSocket-Version: 13",
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
		"Authorization: Bearer " + bearerTok,
		"",
		"",
	}, "\r\n")
	if _, writeErr := rawConn.Write([]byte(reqLines)); writeErr != nil {
		if closeErr := rawConn.Close(); closeErr != nil {
			testObj.Logf("close raw ws conn warning: %v", closeErr)
		}
		testObj.Fatalf("write ws upgrade request failed: %v", writeErr)
	}
	httpResp, readErr := http.ReadResponse(bufio.NewReader(rawConn), nil)
	if readErr != nil {
		if closeErr := rawConn.Close(); closeErr != nil {
			testObj.Logf("close raw ws conn warning: %v", closeErr)
		}
		testObj.Fatalf("read ws upgrade response failed: %v", readErr)
	}
	statusCode := httpResp.StatusCode
	if closeBodyErr := httpResp.Body.Close(); closeBodyErr != nil {
		testObj.Logf("close ws http body warning: %v", closeBodyErr)
	}
	return rawConn, statusCode
}

func verifyR14WebSocketPerUserQuota429AndRelease(testObj *testing.T, harness *r7TestHarness, memberTok string) {
	testObj.Helper()
	openConns := make([]net.Conn, 0, realtime.MAX_WS_CONNS_PER_USER)
	defer func() {
		for _, connItem := range openConns {
			if closeErr := connItem.Close(); closeErr != nil {
				testObj.Logf("cleanup ws conn warning: %v", closeErr)
			}
		}
	}()
	for i := 0; i < realtime.MAX_WS_CONNS_PER_USER; i++ {
		wsConn, statusCode := dialRawWorkspaceWS(testObj, harness.httpSrv.URL, memberTok)
		if statusCode != http.StatusSwitchingProtocols {
			if closeErr := wsConn.Close(); closeErr != nil {
				testObj.Logf("close unexpected ws conn warning: %v", closeErr)
			}
			testObj.Fatalf("expected 101 at slot %d, got %d", i, statusCode)
		}
		openConns = append(openConns, wsConn)
	}
	overflowConn, overflowCode := dialRawWorkspaceWS(testObj, harness.httpSrv.URL, memberTok)
	if closeErr := overflowConn.Close(); closeErr != nil {
		testObj.Logf("close overflow ws conn warning: %v", closeErr)
	}
	if overflowCode != http.StatusTooManyRequests {
		testObj.Fatalf("expected 429 on connection #%d, got %d", realtime.MAX_WS_CONNS_PER_USER+1, overflowCode)
	}
}

func buildPoisonedCasBackupArchive(testObj *testing.T) []byte {
	testObj.Helper()
	var gzBuf bytes.Buffer
	gzWriter := gzip.NewWriter(&gzBuf)
	tarWriter := tar.NewWriter(gzWriter)
	fakeHash := strings.Repeat("a", 64)
	tamperedPayload := []byte("tampered-payload-whose-sha256-is-not-all-a")
	entries := []struct {
		name string
		body []byte
	}{
		{name: "metadata_snapshot.json", body: []byte(`{"tables":{}}`)},
		{name: "objects/aa/" + fakeHash, body: tamperedPayload},
	}
	for _, entryItem := range entries {
		hdr := &tar.Header{Name: entryItem.name, Mode: 0o600, Size: int64(len(entryItem.body)), Typeflag: tar.TypeReg}
		if err := tarWriter.WriteHeader(hdr); err != nil {
			testObj.Fatalf("write tar header failed: %v", err)
		}
		if _, err := tarWriter.Write(entryItem.body); err != nil {
			testObj.Fatalf("write tar body failed: %v", err)
		}
	}
	if err := tarWriter.Close(); err != nil {
		testObj.Fatalf("close tar writer failed: %v", err)
	}
	if err := gzWriter.Close(); err != nil {
		testObj.Fatalf("close gzip writer failed: %v", err)
	}
	return gzBuf.Bytes()
}

func verifyR14BackupRestoreRejectsPoisonedBlobHashAndPreservesData(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	myCode, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if myCode != http.StatusOK {
		testObj.Fatalf("get @my failed: %d", myCode)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	expectedBytes := []byte("critical-production-document-intact")
	vitalDoc := harness.uploadRawBytes(myRootID, "vital-keep.txt", ownerTok, expectedBytes)

	poisonArchive := buildPoisonedCasBackupArchive(testObj)
	restoreReq, reqErr := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader(poisonArchive))
	if reqErr != nil {
		testObj.Fatalf("build restore request failed: %v", reqErr)
	}
	restoreReq.Header.Set("Authorization", "Bearer "+ownerTok)
	resCode, resEnv := harness.doAndDecode(restoreReq, http.MethodPost, "/api/v1/admin/backups/restore")
	if resCode != http.StatusBadRequest || resEnv.Success {
		testObj.Fatalf("expected 400 rejecting poisoned CAS blob sha256, got %d success=%v", resCode, resEnv.Success)
	}
	gotContent := downloadRawPathBytes(testObj, harness.r5TestHarness, "/api/v1/files/"+vitalDoc.ID+"/download", ownerTok)
	if gotContent != string(expectedBytes) {
		testObj.Fatalf("existing blob/db corrupted after rejected restore: got %q", gotContent)
	}
}

func verifyR14RoomAgentPromptRedactionAndModelWhitelist(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdminID string,
	roomAdminTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R14AgentGuardRoom", "roomType": access.ROOM_AI,
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create room failed: %d", roomCode)
	}
	roomID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	grantR14RoomRole(testObj, harness, ownerTok, roomID, roomAdminID, access.ROLE_ROOM_MANAGER)
	grantR14RoomRole(testObj, harness, ownerTok, roomID, memberID, access.ROLE_READ)

	putCode, putEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/agent-config", ownerTok, nil, map[string]any{
		"systemPrompt": "CONFIDENTIAL_INTERNAL_RULES", "modelOverride": "", "temperature": 0.5, "enabledMcpIds": []string{},
	})
	if putCode != http.StatusOK || !putEnv.Success {
		testObj.Fatalf("owner update agent-config failed: %d", putCode)
	}
	assertR14AgentConfigIsolation(testObj, harness, roomID, roomAdminTok, memberTok)
}

func grantR14RoomRole(testObj *testing.T, harness *r7TestHarness, ownerTok string, roomID string, userID string, role access.ShareRole) {
	testObj.Helper()
	codeStatus, aclEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": userID, "shareRole": role,
	})
	if codeStatus != http.StatusOK || !aclEnv.Success {
		testObj.Fatalf("grant room role %s failed: %d", role, codeStatus)
	}
}

func assertR14AgentConfigIsolation(testObj *testing.T, harness *r7TestHarness, roomID string, roomAdminTok string, memberTok string) {
	testObj.Helper()
	memCode, memEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/rooms/"+roomID+"/agent-config", memberTok, nil, nil)
	if memCode != http.StatusOK {
		testObj.Fatalf("member get agent-config failed: %d", memCode)
	}
	memCfg := decodeData[map[string]any](testObj, memEnv)
	if promptStr, isStr := memCfg["systemPrompt"].(string); !isStr || promptStr != "" {
		testObj.Fatalf("expected non-manager systemPrompt redacted to empty, got %v", memCfg["systemPrompt"])
	}
	untrustedCode, untrustedEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/agent-config", roomAdminTok, nil, map[string]any{
		"systemPrompt": "Safe prompt", "modelOverride": "rogue-expensive-unapproved-model", "temperature": 0.6, "enabledMcpIds": []string{},
	})
	if untrustedCode != http.StatusForbidden || untrustedEnv.Success {
		testObj.Fatalf("expected non-portal-admin untrusted modelOverride rejected with 403, got %d", untrustedCode)
	}
}

func verifyR14ExternalStorageRegionAndRoleIsolation(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdminTok string,
	memberTok string,
) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	mockS3 := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(http.StatusOK)
	}))
	defer mockS3.Close()

	createCode, createEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external", ownerTok, nil, map[string]any{
		"provider": "s3", "name": "CorpCNBucket", "endpointUrl": mockS3.URL,
		"region": "cn-northwest-1", "bucketOrPath": "docspace-archive", "accessKey": "AKIA_TEST", "secretKey": "SK_SECRET_123",
	})
	if createCode != http.StatusCreated || !createEnv.Success {
		testObj.Fatalf("create external storage with region failed: %d %+v", createCode, createEnv.Error)
	}
	createdRec := decodeData[map[string]any](testObj, createEnv)
	if createdRec["region"] != "cn-northwest-1" {
		testObj.Fatalf("expected region=cn-northwest-1 persisted, got %v", createdRec["region"])
	}
	forbidCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/storages/external", memberTok, nil, nil)
	if forbidCode != http.StatusForbidden {
		testObj.Fatalf("expected regular PORTAL_USER blocked from global external storages with 403, got %d", forbidCode)
	}
	raCode, raEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/storages/external", roomAdminTok, nil, nil)
	if raCode != http.StatusOK {
		testObj.Fatalf("expected PORTAL_ROOM_ADMIN allowed to list enabled external storages, got %d", raCode)
	}
	raList := decodeData[[]map[string]any](testObj, raEnv)
	if len(raList) == 0 || raList[0]["endpointUrl"] != nil && raList[0]["endpointUrl"] != "" {
		testObj.Fatalf("expected non-admin endpointUrl masked in list, got %+v", raList)
	}
}

func verifyR14InFlightChunkReservationBlocksDirectUploadOverflow(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R14ChunkQuotaRoom", "roomType": access.ROOM_EDITING,
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create quota room failed: %d", roomCode)
	}
	roomID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	patchCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+roomID, ownerTok, nil, map[string]any{
		"quotaBytes": 10000,
	})
	if patchCode != http.StatusOK {
		testObj.Fatalf("set room quotaLimitBytes failed: %d", patchCode)
	}
	sessCode, sessEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+roomID+"/upload-sessions", ownerTok, nil, map[string]any{
		"fileName": "pending-large.bin", "totalSizeBytes": 8000, "conflictStrategy": "keep_both",
	})
	if sessCode != http.StatusCreated {
		testObj.Fatalf("start chunk upload session failed: %d", sessCode)
	}
	sessionID := decodeData[map[string]any](testObj, sessEnv)["sessionId"].(string)
	assertR14DirectUploadBlockedThenAllowedAfterCancel(testObj, harness, ownerTok, roomID, sessionID)
}

func assertR14DirectUploadBlockedThenAllowedAfterCancel(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomID string,
	sessionID string,
) {
	testObj.Helper()
	directBody := bytes.Repeat([]byte("D"), 4000)
	upReq, reqErr := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+roomID+"/upload?fileName=overflow.bin", bytes.NewReader(directBody))
	if reqErr != nil {
		testObj.Fatalf("build direct upload req failed: %v", reqErr)
	}
	upReq.Header.Set("Authorization", "Bearer "+ownerTok)
	upCode, upEnv := harness.doAndDecode(upReq, http.MethodPost, "/api/v1/folders/"+roomID+"/upload")
	if upCode < 400 || upEnv.Success {
		testObj.Fatalf("expected direct upload blocked by 8000B in-flight chunk reservation under 10000B quota, got %d", upCode)
	}
	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/uploads/"+sessionID, ownerTok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("cancel chunk session failed: %d", delCode)
	}
	uploaded := harness.uploadRawBytes(roomID, "fits-after-cancel.bin", ownerTok, directBody)
	if uploaded.ID == "" {
		testObj.Fatalf("expected direct upload to succeed after cancelling in-flight chunk session")
	}
}

func verifyR14FormCorruptBase64AndSummaryInPlaceOverwrite(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R14FormFillingRoom", "roomType": access.ROOM_FILLING_FORMS,
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create form room failed: %d", roomCode)
	}
	roomID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	tplFile := harness.uploadRawBytes(roomID, "survey-form.pdf", ownerTok, []byte("%PDF-1.4 mock form"))

	startCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+tplFile.ID+"/start-filling", ownerTok, nil, map[string]any{
		"enabled": true, "fieldOrder": []string{"fullName", "dept"},
	})
	if startCode != http.StatusOK {
		testObj.Fatalf("start form filling failed: %d", startCode)
	}
	badCode, badEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tplFile.ID+"/submit", ownerTok, nil, map[string]any{
		"fields": map[string]string{"fullName": "Alice"}, "contentBase64": "!!!not_valid_base64!!!",
	})
	if badCode != http.StatusBadRequest || badEnv.Success {
		testObj.Fatalf("expected corrupt contentBase64 rejected with 400, got %d", badCode)
	}
	assertR14ThreeSubmissionsKeepSummarySingleVersion(testObj, harness, ownerTok, roomID, tplFile.ID)
}

func assertR14ThreeSubmissionsKeepSummarySingleVersion(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomID string,
	tplFileID string,
) {
	testObj.Helper()
	for i := 0; i < 3; i++ {
		subCode, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tplFileID+"/submit", ownerTok, nil, map[string]any{
			"fields":         map[string]string{"fullName": "User" + string(rune('A'+i)), "dept": "R&D"},
			"submitterLabel": "Submitter" + string(rune('1'+i)),
		})
		if subCode != http.StatusCreated && subCode != http.StatusOK || !subEnv.Success {
			testObj.Fatalf("form submission #%d failed: %d %+v", i+1, subCode, subEnv.Error)
		}
	}
	var maxSummaryVer int
	const sqlCheck = `
SELECT COALESCE(MAX(fi.current_version), 0)
FROM files fi
JOIN folders fd ON fd.id = fi.folder_id
WHERE (fd.id = $1::uuid OR fd.root_room_id = $1::uuid) AND fi.title LIKE '%.xlsx'`
	if err := harness.pool.QueryRow(context.Background(), sqlCheck, roomID).Scan(&maxSummaryVer); err != nil {
		testObj.Fatalf("query summary xlsx current_version failed: %v", err)
	}
	if maxSummaryVer != 1 {
		testObj.Fatalf("expected summary .xlsx overwritten in-place at version 1, got version %d", maxSummaryVer)
	}
}

func verifyR14RoomInviteNoDowngradeAndIdempotentUseCount(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdminID string,
	roomAdminTok string,
	memberTok string,
) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R14InviteGuardRoom", "roomType": access.ROOM_EDITING,
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create invite room failed: %d", roomCode)
	}
	roomID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	grantR14RoomRole(testObj, harness, ownerTok, roomID, roomAdminID, access.ROLE_ROOM_MANAGER)

	invCode, invEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", ownerTok, nil, map[string]any{
		"shareRole": access.ROLE_READ, "maxUseCount": 2,
	})
	if invCode != http.StatusOK {
		testObj.Fatalf("create room invite link failed: %d", invCode)
	}
	invRec := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv)
	assertR14InviteAcceptPreservesManagerAndCountsOnce(testObj, harness, roomID, invRec.LinkToken, roomAdminTok, memberTok)
}

func assertR14InviteAcceptPreservesManagerAndCountsOnce(
	testObj *testing.T,
	harness *r7TestHarness,
	roomID string,
	invToken string,
	roomAdminTok string,
	memberTok string,
) {
	testObj.Helper()
	mgrCode, mgrEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", roomAdminTok, nil, map[string]any{"token": invToken})
	if mgrCode != http.StatusOK || !mgrEnv.Success {
		testObj.Fatalf("manager accept lower-role invite failed: %d", mgrCode)
	}
	mgrGrant := decodeData[map[string]any](testObj, mgrEnv)
	if mgrGrant["shareRole"] != string(access.ROLE_ROOM_MANAGER) {
		testObj.Fatalf("expected existing room_manager not downgraded to read, got %v", mgrGrant["shareRole"])
	}
	for i := 0; i < 2; i++ {
		memCode, memEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", memberTok, nil, map[string]any{"token": invToken})
		if memCode != http.StatusOK || !memEnv.Success {
			testObj.Fatalf("member accept invite #%d failed: %d %+v", i+1, memCode, memEnv.Error)
		}
	}
	var useCount int
	const countSQL = `
SELECT COALESCE((options_json->>'currentUseCount')::int, 0)
FROM access_grants
WHERE entry_type = 'folder' AND entry_id = $1::uuid AND subject_type = 'invitation_link'`
	if err := harness.pool.QueryRow(context.Background(), countSQL, roomID).Scan(&useCount); err != nil {
		testObj.Fatalf("query invitation_link currentUseCount failed: %v", err)
	}
	if useCount != 1 {
		testObj.Fatalf("expected idempotent invite acceptance to consume exactly 1 slot, got %d", useCount)
	}
}
