package httpapi_test

import (
	"bytes"
	"net/http"
	"strings"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR12TotpReplayApiKeyPrivilegeLinkPasswordSandboxSmtpAndXff(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r12_full_it")
	memberRec, viewerTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "viewer@r12.local", access.PORTAL_USER)
	if memberRec.Email == "" {
		testObj.Fatalf("expected created viewer member")
	}

	verifyR12TotpReplayChallengeJtiAndRebindPassword(testObj, harness, ownerTok)
	verifyR12ApiKeyPrivilegeEscalationAndReadOnlyGuards(testObj, harness, ownerTok)
	verifyR12PrimaryLinkPasswordPreservedAndListLinksProtected(testObj, harness, ownerTok, viewerTok)
	verifyR12HtmlDownloadSandboxCspAndAttachment(testObj, harness, ownerTok)
	verifyR12SmtpSsrfCrlfOidcHttpsAndRightmostXff(testObj, harness, ownerTok)
}

func verifyR12TotpReplayChallengeJtiAndRebindPassword(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	bobRec, bobTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "bob2fa@r12.local", access.PORTAL_USER)
	if bobRec.Email == "" {
		testObj.Fatalf("expected bob2fa member")
	}

	setupCode, setupEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/setup", bobTok, nil, map[string]any{})
	if setupCode != http.StatusOK {
		testObj.Fatalf("begin totp setup failed: %d", setupCode)
	}
	secretVal, hasSecret := decodeData[map[string]any](testObj, setupEnv)["secretBase32"].(string)
	if !hasSecret || secretVal == "" {
		testObj.Fatalf("missing totp secret")
	}

	baseTime := time.Now().UTC()
	confirmCode, err := security.ComputeTOTPCodeAt(secretVal, baseTime.Add(-30*time.Second))
	if err != nil {
		testObj.Fatalf("generate confirm totp code failed: %v", err)
	}
	codeStatus, confirmEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/confirm", bobTok, nil, map[string]any{"code": confirmCode})
	if codeStatus != http.StatusOK || !confirmEnv.Success {
		testObj.Fatalf("confirm totp setup failed: %d", codeStatus)
	}

	rebindNoPwdCode, rebindEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/setup", bobTok, nil, map[string]any{})
	if rebindNoPwdCode == http.StatusOK || rebindEnv.Success {
		testObj.Fatalf("expected rebinding enabled 2FA without current password to be rejected, got 200")
	}
	assertR12TotpLoginSingleUse(testObj, harness, secretVal, baseTime)
}

func assertR12TotpLoginSingleUse(testObj *testing.T, harness *r7TestHarness, secretVal string, baseTime time.Time) {
	testObj.Helper()
	step1Code, loginEnv1 := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, map[string]any{
		"email": "bob2fa@r12.local", "password": "MemberPass#2026",
	})
	if step1Code != http.StatusOK {
		testObj.Fatalf("tfa step1 login failed: %d", step1Code)
	}
	challengeTok1, hasTok1 := decodeData[map[string]any](testObj, loginEnv1)["tfaChallengeToken"].(string)
	if !hasTok1 || challengeTok1 == "" {
		testObj.Fatalf("missing tfaChallengeToken")
	}
	liveCode, err := security.ComputeTOTPCodeAt(secretVal, baseTime)
	if err != nil {
		testObj.Fatalf("generate live totp code failed: %v", err)
	}
	okCode, okEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login/tfa", "", nil, map[string]any{
		"challengeToken": challengeTok1, "code": liveCode,
	})
	if okCode != http.StatusOK || !okEnv.Success {
		testObj.Fatalf("first tfa login should succeed, got %d", okCode)
	}
	replayJtiCode, replayJtiEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login/tfa", "", nil, map[string]any{
		"challengeToken": challengeTok1, "code": liveCode,
	})
	if replayJtiCode == http.StatusOK || replayJtiEnv.Success {
		testObj.Fatalf("replaying consumed tfaChallengeToken must fail, got 200")
	}
	assertR12TotpSameStepBlockedOnFreshChallenge(testObj, harness, liveCode)
}

func assertR12TotpSameStepBlockedOnFreshChallenge(testObj *testing.T, harness *r7TestHarness, liveCode string) {
	testObj.Helper()
	step2Code, loginEnv2 := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, map[string]any{
		"email": "bob2fa@r12.local", "password": "MemberPass#2026",
	})
	if step2Code != http.StatusOK {
		testObj.Fatalf("second password step failed: %d", step2Code)
	}
	challengeTok2, hasTok2 := decodeData[map[string]any](testObj, loginEnv2)["tfaChallengeToken"].(string)
	if !hasTok2 || challengeTok2 == "" {
		testObj.Fatalf("missing second challenge token")
	}
	replayStepCode, replayStepEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login/tfa", "", nil, map[string]any{
		"challengeToken": challengeTok2, "code": liveCode,
	})
	if replayStepCode == http.StatusOK || replayStepEnv.Success {
		testObj.Fatalf("replaying same 30s TOTP code on new challenge token must fail, got 200")
	}
}

func verifyR12ApiKeyPrivilegeEscalationAndReadOnlyGuards(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	emptyScopeCode, emptyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, map[string]any{
		"name": "empty-scopes-key", "scopes": []string{},
	})
	if emptyScopeCode != http.StatusBadRequest || emptyEnv.Success {
		testObj.Fatalf("expected empty scopes API key creation to fail with 400, got %d", emptyScopeCode)
	}

	createCode, createEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, map[string]any{
		"name":   "readonly-portal-files",
		"scopes": []string{"portal:read", "files:read"},
	})
	if createCode != http.StatusCreated {
		testObj.Fatalf("create scoped key failed: %d", createCode)
	}
	rawKey, hasKey := decodeData[map[string]any](testObj, createEnv)["plainKey"].(string)
	if !hasKey || !strings.HasPrefix(rawKey, "sk-") {
		testObj.Fatalf("missing rawKey")
	}
	assertR12ScopedKeyRestrictions(testObj, harness, ownerTok, rawKey)
}

func assertR12ScopedKeyRestrictions(testObj *testing.T, harness *r7TestHarness, ownerTok string, rawKey string) {
	testObj.Helper()
	selfBootstrapCode, bootEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", rawKey, nil, map[string]any{
		"name": "escalated-star", "scopes": []string{"*"},
	})
	if selfBootstrapCode == http.StatusCreated || selfBootstrapCode == http.StatusOK || bootEnv.Success {
		testObj.Fatalf("scoped API key must not create new API keys, got %d", selfBootstrapCode)
	}
	secCode, secEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/setup", rawKey, nil, map[string]any{})
	if secCode != http.StatusForbidden || secEnv.Success {
		testObj.Fatalf("API key must be forbidden from /api/v1/security/tfa/setup, got %d", secCode)
	}
	backupCode, backupEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/admin/backups", rawKey, nil, nil)
	if backupCode != http.StatusForbidden || backupEnv.Success {
		testObj.Fatalf("portal:read API key must be forbidden from /api/v1/admin/backups, got %d", backupCode)
	}
	secMyCode, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if secMyCode != http.StatusOK {
		testObj.Fatalf("query @my failed: %d", secMyCode)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	queryWriteCode, qwEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders?accessToken="+rawKey, "", nil, map[string]any{
		"title": "IllegalWriteViaQueryKey",
	})
	if queryWriteCode != http.StatusForbidden || qwEnv.Success {
		testObj.Fatalf("readonly API key passed via query param must be blocked on POST, got %d", queryWriteCode)
	}
}

func verifyR12PrimaryLinkPasswordPreservedAndListLinksProtected(testObj *testing.T, harness *r7TestHarness, ownerTok string, viewerTok string) {
	testObj.Helper()
	roomCode, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, map[string]any{
		"title": "R12LinkSecRoom", "roomType": "public_room",
	})
	if roomCode != http.StatusCreated {
		testObj.Fatalf("create public room failed: %d", roomCode)
	}
	roomID, hasRoomID := decodeData[map[string]any](testObj, roomEnv)["id"].(string)
	if !hasRoomID || roomID == "" {
		testObj.Fatalf("missing created room id")
	}

	upsert1Code, upsert1Env := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/links", ownerTok, nil, map[string]any{
		"title": "PrimaryLink", "shareRole": access.ROLE_READ, "password": "LinkSecret!88", "isPrimary": true,
	})
	if upsert1Code != http.StatusOK {
		testObj.Fatalf("set primary link password failed: %d", upsert1Code)
	}
	firstMap := decodeData[map[string]any](testObj, upsert1Env)
	firstOpts, hasOpts1 := firstMap["options"].(map[string]any)
	if !hasOpts1 || firstOpts["hasPassword"] != true {
		testObj.Fatalf("expected primary link options.hasPassword=true, got %+v", firstMap)
	}

	upsert2Code, upsert2Env := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/links", ownerTok, nil, map[string]any{
		"title": "PrimaryLink", "shareRole": access.ROLE_COMMENT, "password": "", "isPrimary": true,
	})
	if upsert2Code != http.StatusOK {
		testObj.Fatalf("switch primary link role failed: %d", upsert2Code)
	}
	updatedMap := decodeData[map[string]any](testObj, upsert2Env)
	updatedOpts, hasOpts2 := updatedMap["options"].(map[string]any)
	if !hasOpts2 || updatedOpts["hasPassword"] != true {
		testObj.Fatalf("switching primary link role with empty password must preserve existing passwordHash, got %+v", updatedMap)
	}
	linkTokStr, hasLinkTok := updatedMap["linkToken"].(string)
	if !hasLinkTok || linkTokStr == "" {
		testObj.Fatalf("missing linkToken in %+v", updatedMap)
	}
	assertR12ViewerCannotStealLinksAndBruteForceLimited(testObj, harness, ownerTok, viewerTok, roomID, linkTokStr)
}

func assertR12ViewerCannotStealLinksAndBruteForceLimited(testObj *testing.T, harness *r7TestHarness, ownerTok string, viewerTok string, roomID string, linkToken string) {
	testObj.Helper()
	var viewerID string
	peopleCode, peopleEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/people", ownerTok, nil, nil)
	if peopleCode != http.StatusOK {
		testObj.Fatalf("list people failed: %d", peopleCode)
	}
	peopleItems := decodeData[[]map[string]any](testObj, peopleEnv)
	for i := 0; i < len(peopleItems); i++ {
		if peopleItems[i]["email"] == "viewer@r12.local" {
			if idStr, hasID := peopleItems[i]["id"].(string); hasID {
				viewerID = idStr
			}
		}
	}
	aclCode, aclEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "user", "subjectId": viewerID, "shareRole": access.ROLE_READ,
	})
	if aclCode != http.StatusOK || !aclEnv.Success {
		testObj.Fatalf("grant viewer ACL failed: %d", aclCode)
	}
	stealCode, stealEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/acl/folder/"+roomID+"/links", viewerTok, nil, nil)
	if stealCode != http.StatusForbidden || stealEnv.Success {
		testObj.Fatalf("viewer without CanManageACL must get 403 on ListExternalLinks, got %d", stealCode)
	}
	assertR12LinkPasswordBruteForceLimited(testObj, harness, linkToken)
}

func assertR12LinkPasswordBruteForceLimited(testObj *testing.T, harness *r7TestHarness, linkToken string) {
	testObj.Helper()
	gotTooMany := false
	for i := 0; i < 8; i++ {
		verifyCode, verifyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/acl/links/verify-password", "", nil, map[string]any{
			"linkToken": linkToken, "password": "WrongGuessPassword",
		})
		if verifyCode == http.StatusTooManyRequests && !verifyEnv.Success {
			gotTooMany = true
			break
		}
	}
	if !gotTooMany {
		testObj.Fatalf("expected brute-force limiter (429) on repeated wrong link password attempts")
	}
}

func verifyR12HtmlDownloadSandboxCspAndAttachment(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	myCode, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	if myCode != http.StatusOK {
		testObj.Fatalf("query @my failed: %d", myCode)
	}
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	uploadReq, reqErr := http.NewRequest(
		http.MethodPost,
		harness.httpSrv.URL+"/api/v1/folders/"+myRootID+"/upload?fileName=evil.html",
		bytes.NewReader([]byte("<html><script>alert(1)</script></html>")),
	)
	if reqErr != nil {
		testObj.Fatalf("build upload request failed: %v", reqErr)
	}
	uploadReq.Header.Set("Authorization", "Bearer "+ownerTok)
	uploadReq.Header.Set("Content-Type", "text/html")
	uploadResp, doErr := http.DefaultClient.Do(uploadReq)
	if doErr != nil {
		testObj.Fatalf("upload html failed: %v", doErr)
	}
	if closeErr := uploadResp.Body.Close(); closeErr != nil {
		testObj.Logf("close upload body warning: %v", closeErr)
	}
	listCode, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+myRootID, ownerTok, nil, nil)
	if listCode != http.StatusOK {
		testObj.Fatalf("list folder failed: %d", listCode)
	}
	files := decodeData[vfs.FolderListing](testObj, listEnv).Files
	var htmlFileID string
	for i := 0; i < len(files); i++ {
		if files[i].Title == "evil.html" {
			htmlFileID = files[i].ID
		}
	}
	assertR12DownloadResponseSandboxed(testObj, harness, ownerTok, htmlFileID)
}

func assertR12DownloadResponseSandboxed(testObj *testing.T, harness *r7TestHarness, ownerTok string, htmlFileID string) {
	testObj.Helper()
	if htmlFileID == "" {
		testObj.Fatalf("uploaded evil.html not found")
	}
	dlReq, reqErr := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+htmlFileID+"/download?inline=1", nil)
	if reqErr != nil {
		testObj.Fatalf("build download request failed: %v", reqErr)
	}
	dlReq.Header.Set("Authorization", "Bearer "+ownerTok)
	dlResp, doErr := http.DefaultClient.Do(dlReq)
	if doErr != nil {
		testObj.Fatalf("download html failed: %v", doErr)
	}
	defer func() {
		if closeErr := dlResp.Body.Close(); closeErr != nil {
			testObj.Logf("close download body warning: %v", closeErr)
		}
	}()
	cspHeader := dlResp.Header.Get("Content-Security-Policy")
	dispHeader := dlResp.Header.Get("Content-Disposition")
	if !strings.Contains(cspHeader, "sandbox") {
		testObj.Fatalf("expected sandbox CSP header on file download, got %q", cspHeader)
	}
	if !strings.HasPrefix(strings.ToLower(dispHeader), "attachment") {
		testObj.Fatalf("expected HTML download forced to attachment even with inline=1, got %q", dispHeader)
	}
}

func verifyR12SmtpSsrfCrlfOidcHttpsAndRightmostXff(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	ssrfSmtpCode, ssrfEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/smtp", ownerTok, nil, map[string]any{
		"host": "127.0.0.1", "port": 587, "fromEmail": "noreply@corp.example", "useTls": true,
	})
	if ssrfSmtpCode == http.StatusOK || ssrfEnv.Success {
		testObj.Fatalf("expected loopback SMTP host to be blocked by SSRF check, got 200")
	}
	badPortCode, portEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/smtp", ownerTok, nil, map[string]any{
		"host": "8.8.8.8", "port": 6379, "fromEmail": "noreply@corp.example", "useTls": true,
	})
	if badPortCode == http.StatusOK || portEnv.Success {
		testObj.Fatalf("expected non-SMTP port 6379 to be rejected, got 200")
	}
	crlfMailCode, crlfEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/smtp", ownerTok, nil, map[string]any{
		"host": "8.8.8.8", "port": 587, "fromEmail": "noreply@corp.example\r\nBcc:evil@attacker.tld", "useTls": true,
	})
	if crlfMailCode == http.StatusOK || crlfEnv.Success {
		testObj.Fatalf("expected CRLF in SMTP fromEmail to be rejected, got 200")
	}
	httpOidcCode, oidcEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "oidc", "displayName": "InsecureOIDC", "issuerOrHost": "http://8.8.8.8/oidc", "clientIdOrBindDn": "cid", "clientSecret": "sec", "isEnabled": true,
	})
	if httpOidcCode == http.StatusCreated || httpOidcCode == http.StatusOK || oidcEnv.Success {
		testObj.Fatalf("expected non-HTTPS OIDC issuerUrl to be rejected, got %d", httpOidcCode)
	}
	assertR12RightmostXffBlocksSpoofing(testObj, harness, ownerTok)
}

func assertR12RightmostXffBlocksSpoofing(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	govCode, govEnv := harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, map[string]string{
		"X-Forwarded-For": "203.0.113.10",
	}, map[string]any{
		"ipWhitelistCidrs": []string{"203.0.113.10/32"},
	})
	if govCode != http.StatusOK || !govEnv.Success {
		testObj.Fatalf("enable portal ipWhitelist failed: %d", govCode)
	}
	spoofCode, spoofEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, map[string]string{
		"X-Forwarded-For": "203.0.113.10, 198.51.100.99",
	}, nil)
	if spoofCode != http.StatusForbidden || spoofEnv.Success {
		testObj.Fatalf("spoofed leftmost X-Forwarded-For must NOT bypass portal IP whitelist, got %d", spoofCode)
	}
	realAllowedCode, okEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", ownerTok, map[string]string{
		"X-Forwarded-For": "198.51.100.99, 203.0.113.10",
	}, nil)
	if realAllowedCode != http.StatusOK || !okEnv.Success {
		testObj.Fatalf("rightmost untrusted IP 203.0.113.10 in X-Forwarded-For should match whitelist, got %d", realAllowedCode)
	}
}
