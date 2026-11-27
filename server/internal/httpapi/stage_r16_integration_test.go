package httpapi_test

import (
	"bytes"
	"context"
	"net/http"
	"strconv"
	"sync"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR16BlobGcLockChunkResumeHiddenDirClonePromptAdminResetOwnerRaceAndStrongETag(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r16_full_it")
	adminARec, adminATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admina@r16.local", access.PORTAL_ADMIN)
	adminBRec, _ := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "adminb@r16.local", access.PORTAL_ADMIN)
	roomAdmRec, roomAdmTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "roomadm@r16.local", access.PORTAL_ROOM_ADMIN)
	fillerARec, fillerATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "fillera@r16.local", access.PORTAL_USER)
	fillerBRec, fillerBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "fillerb@r16.local", access.PORTAL_USER)

	verifyR16DuplicateSharedBlobSurvivesSourcePurgeGC(testObj, harness, ownerTok)
	verifyR16PrematureChunkCompletePreservesPartForResume(testObj, harness, ownerTok)
	verifyR16FileLockBlocksSealCommentAndMetadataMutation(testObj, harness, ownerTok, fillerARec.ID, fillerATok)
	verifyR16AiRoomCloneStripsPromptAndPublicCloneCreatesPrimaryLink(testObj, harness, ownerTok, roomAdmRec.ID, roomAdmTok)
	verifyR16HiddenAiFolderAndCrossUserInProcessDraftBlocked(testObj, harness, ownerTok, fillerARec.ID, fillerATok, fillerBRec.ID, fillerBTok)
	verifyR16ApiKeyAndPeerAdminResetBlockedAndStrongETag(testObj, harness, ownerTok, adminATok, adminBRec.ID, fillerARec.ID)
	verifyR16ConcurrentTransferOwnerProducesSingleOwner(testObj, harness, ownerTok, adminARec.ID, adminBRec.ID)
}

func verifyR16DuplicateSharedBlobSurvivesSourcePurgeGC(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	payload := []byte("r16-shared-cas-blob-payload-unique-content")
	origDoc := harness.uploadRawBytes(myRootID, "orig-shared.txt", ownerTok, payload)

	dupCode, dupEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+origDoc.ID+"/duplicate", ownerTok, nil, map[string]any{})
	if dupCode != http.StatusCreated && dupCode != http.StatusOK {
		testObj.Fatalf("duplicate file failed: %d", dupCode)
	}
	dupID := decodeData[vfs.FileEntry](testObj, dupEnv).ID
	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+origDoc.ID, ownerTok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("trash orig file failed: %d", delCode)
	}
	purgeCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/trash/file/"+origDoc.ID, ownerTok, nil, nil)
	if purgeCode != http.StatusOK {
		testObj.Fatalf("purge orig file failed: %d", purgeCode)
	}
	gotCopy := downloadRawPathBytes(testObj, harness.r5TestHarness, "/api/v1/files/"+dupID+"/download", ownerTok)
	if gotCopy != string(payload) {
		testObj.Fatalf("expected duplicated file blob intact after purging source, got %q", gotCopy)
	}
}

func verifyR16PrematureChunkCompletePreservesPartForResume(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	initCode, initEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/upload-sessions", ownerTok, nil, map[string]any{
		"fileName": "resumable.bin", "totalSizeBytes": 8192, "conflictStrategy": "keep_both",
	})
	if initCode != http.StatusCreated {
		testObj.Fatalf("init chunk session failed: %d", initCode)
	}
	sessID := decodeData[map[string]any](testObj, initEnv)["sessionId"].(string)
	appendR16RawChunk(testObj, harness, ownerTok, sessID, 0, bytes.Repeat([]byte("A"), 4096))

	earlyCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/uploads/"+sessID+"/complete", ownerTok, nil, map[string]any{})
	if earlyCode != http.StatusBadRequest {
		testObj.Fatalf("expected premature /complete rejected with 400 preserving session, got %d", earlyCode)
	}
	appendR16RawChunk(testObj, harness, ownerTok, sessID, 4096, bytes.Repeat([]byte("B"), 4096))
	finCode, finEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/uploads/"+sessID+"/complete", ownerTok, nil, map[string]any{})
	if finCode != http.StatusCreated || !finEnv.Success {
		testObj.Fatalf("expected resumed /complete after premature call to succeed (201), got %d %+v", finCode, finEnv.Error)
	}
}

func appendR16RawChunk(testObj *testing.T, harness *r7TestHarness, tok string, sessID string, byteOffset int, chunk []byte) {
	testObj.Helper()
	patchPath := "/api/v1/uploads/" + sessID + "?offset=" + strconv.Itoa(byteOffset)
	req, err := http.NewRequest(http.MethodPatch, harness.httpSrv.URL+patchPath, bytes.NewReader(chunk))
	if err != nil {
		testObj.Fatalf("build patch chunk req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	codeStatus, env := harness.doAndDecode(req, http.MethodPatch, patchPath)
	if codeStatus != http.StatusOK || !env.Success {
		testObj.Fatalf("append chunk failed: %d %+v", codeStatus, env.Error)
	}
}

func verifyR16FileLockBlocksSealCommentAndMetadataMutation(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	editorID string,
	editorTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	docFile := harness.uploadRawBytes(myRootID, "locked-audit.docx", ownerTok, []byte("v1-locked"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docFile.ID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": editorID, "shareRole": access.ROLE_EDITING,
	})
	lockCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+docFile.ID+"/lock", ownerTok, nil, map[string]any{"enabled": true})
	if lockCode != http.StatusOK {
		testObj.Fatalf("owner lock file failed: %d", lockCode)
	}
	sealCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+docFile.ID+"/seal-version-group", editorTok, nil, map[string]any{})
	cmtCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/files/"+docFile.ID+"/versions/1/comment", editorTok, nil, map[string]any{"comment": "tamper"})
	if sealCode < 400 || cmtCode < 400 {
		testObj.Fatalf("expected non-locker blocked from sealing version group (%d) and editing version comment (%d)", sealCode, cmtCode)
	}
}

func verifyR16AiRoomCloneStripsPromptAndPublicCloneCreatesPrimaryLink(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdmID string,
	roomAdmTok string,
) {
	testObj.Helper()
	_, aiEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R16SecretAiRoom", "roomType": access.ROOM_AI,
	})
	aiRoomID := decodeData[map[string]any](testObj, aiEnv)["id"].(string)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+aiRoomID+"/agent-config", ownerTok, nil, map[string]any{
		"systemPrompt": "CONFIDENTIAL_CORP_PROMPT", "temperature": 0.2, "enabledMcpIds": []string{},
	})
	grantR14RoomRole(testObj, harness, ownerTok, aiRoomID, roomAdmID, access.ROLE_READ)

	cloneCode, cloneEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+aiRoomID+"/clone", roomAdmTok, nil, map[string]any{
		"title": "ClonedByReader", "saveAsTemplate": false,
	})
	if cloneCode != http.StatusCreated {
		testObj.Fatalf("clone AI room failed: %d", cloneCode)
	}
	clonedAiID := decodeData[vfs.FolderEntry](testObj, cloneEnv).ID
	_, cfgEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/rooms/"+clonedAiID+"/agent-config", roomAdmTok, nil, nil)
	if promptStr, isStr := decodeData[map[string]any](testObj, cfgEnv)["systemPrompt"].(string); !isStr || promptStr != "" {
		testObj.Fatalf("expected non-manager AI room clone to strip secret systemPrompt, got %q", promptStr)
	}
	assertR16PublicRoomCloneHasPrimaryLink(testObj, harness, ownerTok)
}

func assertR16PublicRoomCloneHasPrimaryLink(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, pubEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R16PublicOrig", "roomType": access.ROOM_PUBLIC,
	})
	pubID := decodeData[map[string]any](testObj, pubEnv)["id"].(string)
	_, clEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+pubID+"/clone", ownerTok, nil, map[string]any{
		"title": "R16PublicCloned", "saveAsTemplate": false,
	})
	clonedPubID := decodeData[vfs.FolderEntry](testObj, clEnv).ID
	linksCode, linksEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/acl/folder/"+clonedPubID+"/links", ownerTok, nil, nil)
	if linksCode != http.StatusOK {
		testObj.Fatalf("list cloned public room links failed: %d", linksCode)
	}
	links := decodeData[struct {
		Links []vfs.ExternalLinkRecord `json:"links"`
	}](testObj, linksEnv).Links
	if len(links) == 0 || !links[0].IsPrimary || links[0].LinkToken == "" {
		testObj.Fatalf("expected cloned public_room initialized with active primary external link, got %+v", links)
	}
}

func verifyR16HiddenAiFolderAndCrossUserInProcessDraftBlocked(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	fillerAID string,
	fillerATok string,
	fillerBID string,
	fillerBTok string,
) {
	testObj.Helper()
	_, edEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R16HiddenAiRoom", "roomType": access.ROOM_EDITING,
	})
	edRoomID := decodeData[map[string]any](testObj, edEnv)["id"].(string)
	grantR14RoomRole(testObj, harness, ownerTok, edRoomID, fillerAID, access.ROLE_EDITING)
	_, aiDirEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+edRoomID+"/ai-folder", ownerTok, nil, map[string]any{})
	aiDirID := decodeData[vfs.FolderEntry](testObj, aiDirEnv).ID
	aiListCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+aiDirID, fillerATok, nil, nil)
	if aiListCode != http.StatusForbidden {
		testObj.Fatalf("expected non-manager blocked from directly listing .ai hidden folder (403), got %d", aiListCode)
	}
	assertR16CrossUserFormDraftIsolated(testObj, harness, ownerTok, fillerAID, fillerATok, fillerBID, fillerBTok)
}

func assertR16CrossUserFormDraftIsolated(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	fillerAID string,
	fillerATok string,
	fillerBID string,
	fillerBTok string,
) {
	testObj.Helper()
	_, frmEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R16FormPrivacyRoom", "roomType": access.ROOM_FILLING_FORMS,
	})
	frmRoomID := decodeData[map[string]any](testObj, frmEnv)["id"].(string)
	grantR14RoomRole(testObj, harness, ownerTok, frmRoomID, fillerAID, access.ROLE_FILL_FORMS)
	grantR14RoomRole(testObj, harness, ownerTok, frmRoomID, fillerBID, access.ROLE_FILL_FORMS)

	tplDoc := harness.uploadRawBytes(frmRoomID, "confidential-form.pdf", ownerTok, []byte("%PDF-1.4 form"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+tplDoc.ID+"/start-filling", ownerTok, nil, map[string]any{
		"enabled": true, "fieldOrder": []string{"salary"},
	})
	openCode, openEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+tplDoc.ID+"/open", fillerATok, nil, map[string]any{})
	if openCode != http.StatusOK {
		testObj.Fatalf("fillerA open form failed: %d", openCode)
	}
	openSess := decodeData[vfs.FormOpenSession](testObj, openEnv)
	draftEntry := openSess.DraftFile
	if draftEntry == nil {
		draftEntry = openSess.File
	}
	draftFileID := draftEntry.ID
	draftDlURL := harness.httpSrv.URL + "/api/v1/files/" + draftFileID + "/download"
	fetchR16DownloadETagAndAssertStatus(testObj, draftDlURL, fillerATok, "", http.StatusOK)
	fetchR16DownloadETagAndAssertStatus(testObj, draftDlURL, fillerBTok, "", http.StatusForbidden)
}

func verifyR16ApiKeyAndPeerAdminResetBlockedAndStrongETag(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminATok string,
	adminBID string,
	memberID string,
) {
	testObj.Helper()
	_, keyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", adminATok, nil, map[string]any{
		"name": "AccountsWriteKey", "scopes": []string{string(access.SCOPE_ACCOUNTS_WRITE)}, "expiresInDays": 7,
	})
	rawKey := decodeData[map[string]any](testObj, keyEnv)["plainKey"].(string)
	apiResetCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+memberID+"/reset-password", rawKey, nil, map[string]any{
		"newPassword": "ApiKeyReset#2026",
	})
	peerResetCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+adminBID+"/reset-password", adminATok, nil, map[string]any{
		"newPassword": "PeerAdminReset#2026",
	})
	if apiResetCode != http.StatusForbidden || peerResetCode != http.StatusForbidden {
		testObj.Fatalf("expected API key reset (%d) and peer admin reset (%d) both blocked with 403", apiResetCode, peerResetCode)
	}
	assertR16StrongVersionedETag304And200OnRollback(testObj, harness, ownerTok)
}

func assertR16StrongVersionedETag304And200OnRollback(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	docFile := harness.uploadRawBytes(myRootID, "etag-check.txt", ownerTok, []byte("version-one"))

	dlURL := harness.httpSrv.URL + "/api/v1/files/" + docFile.ID + "/download"
	etagV1 := fetchR16DownloadETagAndAssertStatus(testObj, dlURL, ownerTok, "", http.StatusOK)
	if etagV1 == "" {
		testObj.Fatalf("expected strong ETag header on file download")
	}
	fetchR16DownloadETagAndAssertStatus(testObj, dlURL, ownerTok, etagV1, http.StatusNotModified)

	putReq, buildErr := http.NewRequest(http.MethodPut, harness.httpSrv.URL+"/api/v1/files/"+docFile.ID+"/content", bytes.NewReader([]byte("version-two")))
	if buildErr != nil {
		testObj.Fatalf("build put v2 req failed: %v", buildErr)
	}
	putReq.Header.Set("Authorization", "Bearer "+ownerTok)
	putResp, err := http.DefaultClient.Do(putReq)
	if err != nil || putResp.StatusCode != http.StatusOK {
		testObj.Fatalf("put v2 failed: %v status=%v", err, putResp)
	}
	if closeErr := putResp.Body.Close(); closeErr != nil {
		testObj.Logf("close put body warning: %v", closeErr)
	}
	etagV2 := fetchR16DownloadETagAndAssertStatus(testObj, dlURL, ownerTok, etagV1, http.StatusOK)
	if etagV2 == "" || etagV2 == etagV1 {
		testObj.Fatalf("expected distinct ETag after content update: v1=%q v2=%q", etagV1, etagV2)
	}
}

func fetchR16DownloadETagAndAssertStatus(testObj *testing.T, dlURL string, tok string, ifNoneMatch string, wantCode int) string {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, dlURL, nil)
	if err != nil {
		testObj.Fatalf("build download req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("do download req failed: %v", doErr)
	}
	if closeErr := resp.Body.Close(); closeErr != nil {
		testObj.Logf("close download body warning: %v", closeErr)
	}
	if resp.StatusCode != wantCode {
		testObj.Fatalf("GET %s (If-None-Match=%q) expected %d, got %d", dlURL, ifNoneMatch, wantCode, resp.StatusCode)
	}
	return resp.Header.Get("ETag")
}

func verifyR16ConcurrentTransferOwnerProducesSingleOwner(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminAID string,
	adminBID string,
) {
	testObj.Helper()
	targets := []string{adminAID, adminBID}
	var waitGroup sync.WaitGroup
	for i := 0; i < len(targets); i++ {
		waitGroup.Add(1)
		targetUID := targets[i]
		go func(destAdminID string) {
			defer waitGroup.Done()
			harness.reqWithHeaders(http.MethodPost, "/api/v1/portal/transfer-owner", ownerTok, nil, map[string]any{
				"targetUserId":    destAdminID,
				"currentPassword": "OwnerPass#2026",
			})
		}(targetUID)
	}
	waitGroup.Wait()
	var ownerCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM users WHERE portal_type = 'owner' AND status <> 'deleted'").Scan(&ownerCount); err != nil {
		testObj.Fatalf("query active portal_owner count failed: %v", err)
	}
	if ownerCount != 1 {
		testObj.Fatalf("expected exactly 1 portal_owner after concurrent transfer race, got %d", ownerCount)
	}
}
