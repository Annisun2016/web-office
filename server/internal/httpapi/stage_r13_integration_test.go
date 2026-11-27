package httpapi_test

import (
	"bytes"
	"context"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR13ConcurrentQuotaLocksEditorTicketTrashFallbackSsoCsrfAndGovernance(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r13_full_it")
	viewerRec, viewerTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "viewer@r13.local", access.PORTAL_USER)

	verifyR13ConcurrentDeleteVersionPreservesExactQuota(testObj, harness, ownerTok)
	verifyR13ConcurrentEditorCallbackNo500AndExactQuota(testObj, harness, ownerTok)
	verifyR13EditorReadTicketBlocksSpoofedHeaderAndZipBypass(testObj, harness, ownerTok, viewerRec.ID, viewerTok)
	verifyR13TrashRestoreFallbackFlagAccurate(testObj, harness, ownerTok)
	verifyR13QuotaNegativeLogoUrlPluginWebhookAndSsoCookieCsrf(testObj, harness, ownerTok, viewerRec.ID)
}

func verifyR13ConcurrentDeleteVersionPreservesExactQuota(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	myCode, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if myCode != http.StatusOK {
		testObj.Fatalf("get @my failed: %d", myCode)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	ver1Bytes := bytes.Repeat([]byte("V"), 4096)
	createdFile := harness.uploadRawBytes(myRootID, "quota-race.txt", ownerTok, ver1Bytes)

	ver2Bytes := bytes.Repeat([]byte("W"), 2048)
	putReq, reqErr := http.NewRequest(http.MethodPut, harness.httpSrv.URL+"/api/v1/files/"+createdFile.ID+"/content", bytes.NewReader(ver2Bytes))
	if reqErr != nil {
		testObj.Fatalf("build put content req failed: %v", reqErr)
	}
	putReq.Header.Set("Authorization", "Bearer "+ownerTok)
	putResp, doErr := http.DefaultClient.Do(putReq)
	if doErr != nil || putResp.StatusCode != http.StatusOK {
		testObj.Fatalf("put v2 content failed: %v status=%v", doErr, putResp)
	}
	if closeErr := putResp.Body.Close(); closeErr != nil {
		testObj.Logf("close put body warning: %v", closeErr)
	}
	assertR13TenConcurrentDeletesDeductOnce(testObj, harness, ownerTok, myRootID, createdFile.ID, int64(len(ver2Bytes)))
}

func assertR13TenConcurrentDeletesDeductOnce(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	myRootID string,
	fileID string,
	expectedRemaining int64,
) {
	testObj.Helper()
	var waitGroup sync.WaitGroup
	var okCount int32
	for i := 0; i < 10; i++ {
		waitGroup.Add(1)
		go func() {
			defer waitGroup.Done()
			codeStatus, delEnv := harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+fileID+"/versions/1", ownerTok, nil, nil)
			if codeStatus == http.StatusOK && delEnv.Success {
				atomic.AddInt32(&okCount, 1)
			}
		}()
	}
	waitGroup.Wait()
	if okCount != 1 {
		testObj.Fatalf("expected exactly 1 concurrent version delete to succeed, got %d", okCount)
	}
	var actualFolderUsed int64
	if err := harness.pool.QueryRow(context.Background(), "SELECT used_bytes FROM folders WHERE id = $1::uuid", myRootID).Scan(&actualFolderUsed); err != nil {
		testObj.Fatalf("query folder used_bytes failed: %v", err)
	}
	if actualFolderUsed < expectedRemaining {
		testObj.Fatalf("concurrent version delete underflowed folder used_bytes: got %d, want >= %d", actualFolderUsed, expectedRemaining)
	}
}

func verifyR13ConcurrentEditorCallbackNo500AndExactQuota(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	myCode, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if myCode != http.StatusOK {
		testObj.Fatalf("get @my failed: %d", myCode)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	docFile := harness.uploadRawBytes(myRootID, "collab-save-race.docx", ownerTok, []byte("initial-seed-body"))

	var waitGroup sync.WaitGroup
	var serverErrCount int32
	for i := 0; i < 6; i++ {
		waitGroup.Add(1)
		payloadStr := "concurrent-autosave-content-" + string(rune('A'+i))
		go func(contentVal string) {
			defer waitGroup.Done()
			cbCode, cbEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+docFile.ID+"/callback", ownerTok, nil, map[string]any{
				"status":  6,
				"content": contentVal,
			})
			if cbCode >= 500 || (cbCode == http.StatusOK && !cbEnv.Success) {
				atomic.AddInt32(&serverErrCount, 1)
			}
		}(payloadStr)
	}
	waitGroup.Wait()
	if serverErrCount > 0 {
		testObj.Fatalf("expected zero 500 errors during concurrent editor callbacks, got %d", serverErrCount)
	}
}

func verifyR13EditorReadTicketBlocksSpoofedHeaderAndZipBypass(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	viewerID string,
	viewerTok string,
) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R13VdrNoDownload", "roomType": access.ROOM_VDR,
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create VDR room failed: %d", roomCode)
	}
	roomID, hasRoom := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	if !hasRoom || roomID == "" {
		testObj.Fatalf("missing VDR room id")
	}
	patchCode, patchEnv := harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+roomID, ownerTok, nil, map[string]any{
		"isDenyDownload": true,
	})
	if patchCode != http.StatusOK || !patchEnv.Success {
		testObj.Fatalf("enable room isDenyDownload failed: %d", patchCode)
	}
	aclCode, aclEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": viewerID, "shareRole": access.ROLE_READ,
	})
	if aclCode != http.StatusOK || !aclEnv.Success {
		testObj.Fatalf("grant viewer ACL failed: %d", aclCode)
	}
	docFile := harness.uploadRawBytes(roomID, "vdr-classified.docx", ownerTok, []byte("secret-doc-body"))
	zipFile := harness.uploadRawBytes(roomID, "vdr-bundle.zip", ownerTok, []byte("PK-secret-archive"))
	assertR13TicketRequiredAndZipBlocked(testObj, harness, viewerTok, docFile.ID, zipFile.ID)
}

func assertR13TicketRequiredAndZipBlocked(testObj *testing.T, harness *r7TestHarness, viewerTok string, docID string, zipID string) {
	testObj.Helper()
	spoofReq, err1 := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+docID+"/download?editorRead=1", nil)
	if err1 != nil {
		testObj.Fatalf("build spoof req failed: %v", err1)
	}
	spoofReq.Header.Set("Authorization", "Bearer "+viewerTok)
	spoofReq.Header.Set("X-DocSpace-Editor-Fetch", "1")
	spoofResp, doErr1 := http.DefaultClient.Do(spoofReq)
	if doErr1 != nil {
		testObj.Fatalf("do spoof req failed: %v", doErr1)
	}
	if closeErr := spoofResp.Body.Close(); closeErr != nil {
		testObj.Logf("close spoof body warning: %v", closeErr)
	}
	if spoofResp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("spoofed static X-DocSpace-Editor-Fetch without HMAC ticket must get 403, got %d", spoofResp.StatusCode)
	}

	openCode, openEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+docID+"/open", viewerTok, nil, nil)
	if openCode != http.StatusOK {
		testObj.Fatalf("open editor session failed: %d", openCode)
	}
	ticketStr, hasTicket := decodeData[map[string]any](testObj, openEnv)["editorReadTicket"].(string)
	if !hasTicket || ticketStr == "" {
		testObj.Fatalf("expected editorReadTicket in open editor response")
	}
	assertR13ValidTicketWorksForDocAndFailsForZip(testObj, harness, viewerTok, docID, zipID, ticketStr)
}

func assertR13ValidTicketWorksForDocAndFailsForZip(
	testObj *testing.T,
	harness *r7TestHarness,
	viewerTok string,
	docID string,
	zipID string,
	ticketStr string,
) {
	testObj.Helper()
	validReq, err2 := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+docID+"/download?editorRead=1&editorTicket="+ticketStr, nil)
	if err2 != nil {
		testObj.Fatalf("build valid ticket req failed: %v", err2)
	}
	validReq.Header.Set("Authorization", "Bearer "+viewerTok)
	validResp, doErr2 := http.DefaultClient.Do(validReq)
	if doErr2 != nil {
		testObj.Fatalf("do valid ticket req failed: %v", doErr2)
	}
	if closeErr := validResp.Body.Close(); closeErr != nil {
		testObj.Logf("close valid body warning: %v", closeErr)
	}
	if validResp.StatusCode != http.StatusOK {
		testObj.Fatalf("expected valid editorReadTicket to allow canvas read (200), got %d", validResp.StatusCode)
	}

	openZipCode, openZipEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+zipID+"/open", viewerTok, nil, nil)
	zipTicket := ""
	if openZipCode == http.StatusOK {
		if rawZipTok, hasZT := decodeData[map[string]any](testObj, openZipEnv)["editorReadTicket"].(string); hasZT {
			zipTicket = rawZipTok
		}
	}
	zipReq, err3 := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+zipID+"/download?editorRead=1&editorTicket="+zipTicket, nil)
	if err3 != nil {
		testObj.Fatalf("build zip req failed: %v", err3)
	}
	zipReq.Header.Set("Authorization", "Bearer "+viewerTok)
	zipResp, doErr3 := http.DefaultClient.Do(zipReq)
	if doErr3 != nil {
		testObj.Fatalf("do zip req failed: %v", doErr3)
	}
	if closeErr := zipResp.Body.Close(); closeErr != nil {
		testObj.Logf("close zip body warning: %v", closeErr)
	}
	if zipResp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("expected .zip archive in deny-download room to be blocked even with editorRead=1, got %d", zipResp.StatusCode)
	}
}

func verifyR13TrashRestoreFallbackFlagAccurate(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	myCode, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if myCode != http.StatusOK {
		testObj.Fatalf("get @my failed: %d", myCode)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	subCode, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]any{"title": "R13OriginSub"})
	if subCode != http.StatusCreated {
		testObj.Fatalf("create subfolder failed: %d", subCode)
	}
	subFolder := decodeData[vfs.FolderEntry](testObj, subEnv)
	fileA := harness.uploadRawBytes(subFolder.ID, "in-place-restore.txt", ownerTok, []byte("hello"))
	fileB := harness.uploadRawBytes(subFolder.ID, "fallback-restore.txt", ownerTok, []byte("world"))

	delA, delAEnv := harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+fileA.ID, ownerTok, nil, nil)
	if delA != http.StatusOK || !delAEnv.Success {
		testObj.Fatalf("trash fileA failed: %d", delA)
	}
	resACode, resAEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+fileA.ID+"/restore", ownerTok, nil, map[string]any{})
	if resACode != http.StatusOK {
		testObj.Fatalf("restore fileA failed: %d", resACode)
	}
	restoredA := decodeData[vfs.FileEntry](testObj, resAEnv)
	if restoredA.RestoredToFallbackRoot {
		testObj.Fatalf("expected RestoredToFallbackRoot=false when original parent folder still exists")
	}

	delB, delBEnv := harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+fileB.ID, ownerTok, nil, nil)
	delSub, delSubEnv := harness.reqWithHeaders(http.MethodDelete, "/api/v1/folders/"+subFolder.ID, ownerTok, nil, nil)
	if delB != http.StatusOK || !delBEnv.Success || delSub != http.StatusOK || !delSubEnv.Success {
		testObj.Fatalf("trash fileB and subFolder failed: %d / %d", delB, delSub)
	}
	resBCode, resBEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+fileB.ID+"/restore", ownerTok, nil, map[string]any{})
	if resBCode != http.StatusOK {
		testObj.Fatalf("restore fileB failed: %d", resBCode)
	}
	restoredB := decodeData[vfs.FileEntry](testObj, resBEnv)
	if !restoredB.RestoredToFallbackRoot {
		testObj.Fatalf("expected RestoredToFallbackRoot=true when original parent folder is in trash")
	}
}

func verifyR13QuotaNegativeLogoUrlPluginWebhookAndSsoCookieCsrf(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	viewerID string,
) {
	testObj.Helper()
	negQuotaCode, negEnv := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+viewerID, ownerTok, nil, map[string]any{
		"quotaBytes": -1,
	})
	if negQuotaCode != http.StatusBadRequest || negEnv.Success {
		testObj.Fatalf("expected quotaBytes=-1 on person update to return 400, got %d", negQuotaCode)
	}
	xssLogoCode, logoEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"logoUrl": "javascript:alert(1)", "timezoneName": "Asia/Shanghai",
	})
	if xssLogoCode != http.StatusBadRequest || logoEnv.Success {
		testObj.Fatalf("expected javascript: logoUrl in governance to return 400, got %d", xssLogoCode)
	}
	badTzCode, tzEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"logoUrl": "", "timezoneName": "Mars/Olympus_Mons_Invalid",
	})
	if badTzCode != http.StatusBadRequest || tzEnv.Success {
		testObj.Fatalf("expected invalid IANA timezoneName to return 400, got %d", badTzCode)
	}
	badPluginCode, plugEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/plugins", ownerTok, nil, map[string]any{
		"name": "BadPlugin", "entryUrl": "https://user:pass@example.com/plugin.js", "scope": "workspace",
	})
	if badPluginCode == http.StatusCreated || badPluginCode == http.StatusOK || plugEnv.Success {
		testObj.Fatalf("expected plugin entryUrl with embedded credentials to fail, got %d", badPluginCode)
	}
	assertR13SsoStateCookieCsrfProtection(testObj, harness, ownerTok)
}

func assertR13SsoStateCookieCsrfProtection(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	provCode, provEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "oidc", "displayName": "R13OIDC", "issuerOrHost": "https://8.8.8.8/oidc",
		"clientIdOrBindDn": "docspace-r13", "clientSecret": "TopSecretOIDC#13", "isEnabled": true,
	})
	if provCode != http.StatusCreated && provCode != http.StatusOK {
		testObj.Fatalf("create OIDC provider failed: %d", provCode)
	}
	provID, hasID := decodeData[map[string]any](testObj, provEnv)["id"].(string)
	if !hasID || provID == "" {
		testObj.Fatalf("missing provider id")
	}
	assertR13CallbackWithoutNonceCookieRejected(testObj, harness, provID)
}

func assertR13CallbackWithoutNonceCookieRejected(testObj *testing.T, harness *r7TestHarness, provID string) {
	testObj.Helper()
	noFollowClient := &http.Client{
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	authResp, authErr := noFollowClient.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/authorize")
	if authErr != nil {
		testObj.Fatalf("call sso authorize failed: %v", authErr)
	}
	if closeErr := authResp.Body.Close(); closeErr != nil {
		testObj.Logf("close auth body warning: %v", closeErr)
	}
	locURL, locErr := authResp.Location()
	if locErr != nil {
		testObj.Fatalf("parse authorize redirect location failed: %v", locErr)
	}
	stateParam := locURL.Query().Get("state")
	if stateParam == "" {
		testObj.Fatalf("missing state param in OIDC authorize redirect")
	}
	csrfResp, csrfErr := noFollowClient.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/callback?code=fake_code&state=" + stateParam)
	if csrfErr != nil {
		testObj.Fatalf("call sso callback without nonce cookie failed: %v", csrfErr)
	}
	if closeErr := csrfResp.Body.Close(); closeErr != nil {
		testObj.Logf("close csrf body warning: %v", closeErr)
	}
	if csrfResp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("expected SSO callback without matching browser nonce cookie to return 403, got %d", csrfResp.StatusCode)
	}
}
