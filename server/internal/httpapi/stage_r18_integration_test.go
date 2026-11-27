package httpapi_test

import (
	"bytes"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR18FormPrivacyConvertTemplateAiAndArchiveMetadataGuards(testObj *testing.T) {
	schemaName := fmt.Sprintf("stage_r18_priv_%d", time.Now().UnixNano()%1_000_000_000)
	harness, ownerTok := setupStageR7Harness(testObj, schemaName)
	_, roomAdmTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "roomadm@r18.local", access.PORTAL_ROOM_ADMIN)
	fillerARec, fillerATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "fillera@r18.local", access.PORTAL_USER)
	fillerBRec, fillerBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "fillerb@r18.local", access.PORTAL_USER)
	_, guestTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "guest@r18.local", access.PORTAL_GUEST)

	verifyR18FormSubmissionsAndDoneFolderPrivacy(testObj, harness, roomAdmTok, fillerARec.ID, fillerATok, fillerBRec.ID, fillerBTok)
	verifyR18ConvertAndTemplateDenyDownloadAndGuestGuards(testObj, harness, roomAdmTok, fillerARec.ID, fillerATok, guestTok)
	verifyR18AiPromptGuestAndGlobalSwitchGuards(testObj, harness, ownerTok, fillerATok, guestTok)
	verifyR18RoomTagsWatermarkAgentConfigArchiveMetaAndRecent(testObj, harness, ownerTok, roomAdmTok, fillerARec.ID, fillerATok)
}

func verifyR18FormSubmissionsAndDoneFolderPrivacy(
	testObj *testing.T,
	harness *r7TestHarness,
	roomAdmTok string,
	fillerAID string,
	fillerATok string,
	fillerBID string,
	fillerBTok string,
) {
	testObj.Helper()
	formRoomID := createR17ATestRoom(testObj, harness, roomAdmTok, "R18ConfidentialForms", access.ROOM_FILLING_FORMS)
	grantR14RoomRole(testObj, harness, roomAdmTok, formRoomID, fillerAID, access.ROLE_FILL_FORMS)
	grantR14RoomRole(testObj, harness, roomAdmTok, formRoomID, fillerBID, access.ROLE_FILL_FORMS)

	formDoc := harness.uploadRawBytes(formRoomID, "SalarySurvey.pdf", roomAdmTok, []byte("%PDF-1.4 form template"))
	startCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+formDoc.ID+"/start-filling", roomAdmTok, nil, map[string]any{
		"enabled": true, "fieldOrder": []string{"Salary"},
	})
	if startCode != http.StatusOK {
		testObj.Fatalf("start form filling failed: %d", startCode)
	}
	subCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+formDoc.ID+"/submit", fillerATok, nil, map[string]any{
		"fields": map[string]string{"Salary": "SECRET-98000"}, "submitterLabel": "FillerA",
	})
	if subCode != http.StatusCreated {
		testObj.Fatalf("submit filling form failed: %d", subCode)
	}
	assertR18FillerCannotReadPeerSubmissionsOrDoneFolder(testObj, harness, formRoomID, formDoc.ID, roomAdmTok, fillerBTok)
}

func assertR18FillerCannotReadPeerSubmissionsOrDoneFolder(
	testObj *testing.T,
	harness *r7TestHarness,
	formRoomID string,
	formFileID string,
	roomAdmTok string,
	fillerBTok string,
) {
	testObj.Helper()
	_, formLinkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+formFileID+"/links", roomAdmTok, nil, map[string]any{
		"isPrimary": true, "shareRole": access.ROLE_FILL_FORMS,
	})
	formLinkTok := decodeData[vfs.ExternalLinkRecord](testObj, formLinkEnv).LinkToken
	peerCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+formFileID+"/form-submissions", fillerBTok, nil, nil)
	extLinkCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+formFileID+"/form-submissions", "", map[string]string{"X-DocSpace-Link-Token": formLinkTok}, nil)
	anonCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+formFileID+"/form-submissions", "", nil, nil)
	if peerCode != http.StatusForbidden || extLinkCode != http.StatusForbidden || anonCode != http.StatusUnauthorized {
		testObj.Fatalf("expected peer=403 extLink=403 anon=401 on form-submissions, got peer=%d extLink=%d anon=%d", peerCode, extLinkCode, anonCode)
	}
	mgrCode, mgrEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+formFileID+"/form-submissions", roomAdmTok, nil, nil)
	if mgrCode != http.StatusOK || len(decodeData[[]map[string]any](testObj, mgrEnv)) != 1 {
		testObj.Fatalf("expected room manager to list 1 form submission, got code=%d", mgrCode)
	}
	_, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+formRoomID, fillerBTok, nil, nil)
	for _, subDir := range decodeData[vfs.FolderListing](testObj, listEnv).Folders {
		if subDir.FolderType == "form_done_folder" {
			testObj.Fatalf("expected form_done_folder hidden from regular form filler")
		}
	}
	_, searchEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/entries/search?q=SalarySurvey", fillerBTok, nil, nil)
	searchRaw := string(searchEnv.Data)
	if strings.Contains(searchRaw, ".xlsx") || strings.Contains(searchRaw, "form_done_folder") {
		testObj.Fatalf("expected summary workbook and Done folder hidden from filler search, got %s", searchRaw)
	}
}

func verifyR18ConvertAndTemplateDenyDownloadAndGuestGuards(
	testObj *testing.T,
	harness *r7TestHarness,
	roomAdmTok string,
	memberID string,
	memberTok string,
	guestTok string,
) {
	testObj.Helper()
	secRoomID := createR17ATestRoom(testObj, harness, roomAdmTok, "R18NoDownloadRoom", access.ROOM_CUSTOM)
	patchCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+secRoomID, roomAdmTok, nil, map[string]any{
		"isDenyDownload": true,
	})
	if patchCode != http.StatusOK {
		testObj.Fatalf("enable deny download failed: %d", patchCode)
	}
	grantR14RoomRole(testObj, harness, roomAdmTok, secRoomID, memberID, access.ROLE_CONTENT_CREATOR)
	tplDoc := harness.uploadRawBytes(secRoomID, "BoardSpec.docx", roomAdmTok, []byte("PK-docx-template"))

	_, memMyEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", memberTok, nil, nil)
	memMyID := decodeData[vfs.FolderListing](testObj, memMyEnv).CurrentFolder.ID

	convExfilCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+tplDoc.ID+"/convert", memberTok, nil, map[string]any{
		"format": "txt", "targetFolderId": memMyID,
	})
	tplExfilCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+tplDoc.ID+"/create-from-template", memberTok, nil, map[string]any{
		"targetFolderId": memMyID, "title": "ExfilCopy.exe",
	})
	if convExfilCode != http.StatusForbidden || tplExfilCode != http.StatusForbidden {
		testObj.Fatalf("expected cross-space convert (%d) and template clone (%d) blocked on deny-download room", convExfilCode, tplExfilCode)
	}
	assertR18SameRoomTemplateKeepsExtAndGuestBlocked(testObj, harness, secRoomID, tplDoc.ID, memberTok, guestTok)
}

func assertR18SameRoomTemplateKeepsExtAndGuestBlocked(
	testObj *testing.T,
	harness *r7TestHarness,
	secRoomID string,
	tplFileID string,
	memberTok string,
	guestTok string,
) {
	testObj.Helper()
	sameRoomCode, sameEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+tplFileID+"/create-from-template", memberTok, nil, map[string]any{
		"targetFolderId": secRoomID, "title": "QuarterlyReport.exe",
	})
	if sameRoomCode != http.StatusCreated {
		testObj.Fatalf("expected same-room template creation allowed (201), got %d %+v", sameRoomCode, sameEnv.Error)
	}
	created := decodeData[vfs.FileEntry](testObj, sameEnv)
	if created.Ext != ".docx" || !strings.HasSuffix(created.Title, ".docx") {
		testObj.Fatalf("expected source extension .docx enforced, got title=%q ext=%q", created.Title, created.Ext)
	}
	guestGrpCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-groups", guestTok, nil, map[string]any{"name": "GuestGroup"})
	guestFavCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/favorites/file/"+tplFileID, guestTok, nil, map[string]any{"enabled": true})
	guestTplCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+tplFileID+"/template", guestTok, nil, map[string]any{"enabled": true})
	if guestGrpCode != http.StatusForbidden || guestFavCode != http.StatusForbidden || guestTplCode != http.StatusForbidden {
		testObj.Fatalf("expected guest blocked from room-groups (%d), unauthorized favorite (%d), and personal template (%d)", guestGrpCode, guestFavCode, guestTplCode)
	}
}

func verifyR18AiPromptGuestAndGlobalSwitchGuards(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberTok string,
	guestTok string,
) {
	testObj.Helper()
	guestCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/prompts", guestTok, nil, map[string]any{
		"title": "GuestPrompt", "promptText": "Summarize",
	})
	if guestCode != http.StatusForbidden {
		testObj.Fatalf("expected guest blocked from creating AI prompt template (403), got %d", guestCode)
	}
	longTitleCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/prompts", memberTok, nil, map[string]any{
		"title": strings.Repeat("T", 130), "promptText": "Valid body",
	})
	if longTitleCode != http.StatusBadRequest {
		testObj.Fatalf("expected overlong prompt title rejected with 400, got %d", longTitleCode)
	}
	govOffCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"aiServicesEnabled": false, "allowMemberInvitations": true,
	})
	if govOffCode != http.StatusOK {
		testObj.Fatalf("disable portal AI services failed: %d", govOffCode)
	}
	aiBlockedCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/prompts", ownerTok, nil, map[string]any{
		"title": "AdminPrompt", "promptText": "Should fail when AI disabled",
	})
	_, _ = harness.reqWithHeaders(http.MethodPut, "/api/v1/portal/governance", ownerTok, nil, map[string]any{
		"aiServicesEnabled": true, "allowMemberInvitations": true,
	})
	if aiBlockedCode != http.StatusForbidden {
		testObj.Fatalf("expected AI endpoint blocked when aiServicesEnabled=false (403), got %d", aiBlockedCode)
	}
}

func verifyR18RoomTagsWatermarkAgentConfigArchiveMetaAndRecent(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdmTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	vdrRoomID := createR17ATestRoom(testObj, harness, roomAdmTok, "R18DealVDR", access.ROOM_VDR)
	_, _ = harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+vdrRoomID+"/vdr/watermark", roomAdmTok, nil, map[string]any{
		"enabled": true, "text": "PROJECT-OMEGA",
	})
	_, _ = harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+vdrRoomID+"/tags", roomAdmTok, nil, map[string]any{
		"tags": []string{"M&A-Secret"},
	})
	tooManyTags := make([]string, 31)
	for i := 0; i < 31; i++ {
		tooManyTags[i] = "tag-" + string(rune('A'+(i%26))) + string(rune('0'+(i/10)))
	}
	overTagCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+vdrRoomID+"/tags", roomAdmTok, nil, map[string]any{"tags": tooManyTags})
	if overTagCode != http.StatusBadRequest {
		testObj.Fatalf("expected >30 room tags rejected with 400, got %d", overTagCode)
	}
	wmBlockCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/rooms/"+vdrRoomID+"/vdr/watermark", memberTok, nil, nil)
	_, tagEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/rooms/tags", memberTok, nil, nil)
	if wmBlockCode < 400 || strings.Contains(string(tagEnv.Data), "M&A-Secret") {
		testObj.Fatalf("expected unauthorized member blocked from VDR watermark (%d) and secret room tags", wmBlockCode)
	}
	assertR18AgentConfigArchiveMetaAndRecentRestrict(testObj, harness, vdrRoomID, ownerTok, roomAdmTok, memberID, memberTok)
}

func assertR18AgentConfigArchiveMetaAndRecentRestrict(
	testObj *testing.T,
	harness *r7TestHarness,
	vdrRoomID string,
	ownerTok string,
	roomAdmTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	nonAiCfgCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+vdrRoomID+"/agent-config", roomAdmTok, nil, map[string]any{
		"systemPrompt": "illegal on VDR",
	})
	if nonAiCfgCode != http.StatusBadRequest {
		testObj.Fatalf("expected agent-config on non-AI room rejected with 400, got %d", nonAiCfgCode)
	}
	grantR14RoomRole(testObj, harness, roomAdmTok, vdrRoomID, memberID, access.ROLE_READ)
	vdrDoc := harness.uploadRawBytes(vdrRoomID, "TermSheet.pdf", roomAdmTok, []byte("%PDF-1.4 terms"))
	_, _ = harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+vdrDoc.ID+"/open", memberTok, nil, map[string]any{})
	grantR14RoomRole(testObj, harness, roomAdmTok, vdrRoomID, memberID, access.ROLE_RESTRICT)
	_, recentEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@recent", memberTok, nil, nil)
	for _, item := range decodeData[vfs.FolderListing](testObj, recentEnv).Files {
		if item.ID == vdrDoc.ID {
			testObj.Fatalf("expected @recent to filter out file after user receives restrict role")
		}
	}
	tplCode, tplEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/metadata/templates", ownerTok, nil, map[string]any{
		"name": "R18Meta", "fields": []map[string]any{{"name": "Dept", "fieldType": "string"}},
	})
	if tplCode != http.StatusCreated {
		testObj.Fatalf("create metadata template failed: %d", tplCode)
	}
	metaTplID := decodeData[vfs.MetadataTemplateDef](testObj, tplEnv).ID
	_, _ = harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+vdrRoomID+"/archive", roomAdmTok, nil, map[string]any{})
	archMetaCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/metadata/folder/"+vdrRoomID+"/bind", roomAdmTok, nil, map[string]any{
		"templateId": metaTplID,
	})
	if archMetaCode != http.StatusForbidden && archMetaCode != http.StatusConflict {
		testObj.Fatalf("expected metadata bind on archived room folder rejected (403/409), got %d", archMetaCode)
	}
}

func TestStageR18LifecycleDemotionReassignReservedQuotaAndSecurityAudits(testObj *testing.T) {
	schemaName := fmt.Sprintf("stage_r18_life_%d", time.Now().UnixNano()%1_000_000_000)
	harness, ownerTok := setupStageR7Harness(testObj, schemaName)
	adminRec, adminTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admin2@r18.local", access.PORTAL_ADMIN)
	departRec, departTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "depart@r18.local", access.PORTAL_ROOM_ADMIN)
	demoteRec, demoteTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "demote@r18.local", access.PORTAL_ROOM_ADMIN)
	guestRec, _ := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "guest2@r18.local", access.PORTAL_GUEST)

	verifyR18TerminatePurgeGuardGroupActiveAndVdrRoleValidation(testObj, harness, ownerTok, adminRec.ID, adminTok, departRec.ID, departTok, guestRec.ID)
	verifyR18DemotionToGuestClearsKeyLocksAndPersonalLinks(testObj, harness, ownerTok, demoteRec.ID, demoteTok)
	verifyR18InFlightChunkReservationBlocksQuotaBypassAndAudits(testObj, harness, ownerTok, adminTok)
}

func verifyR18TerminatePurgeGuardGroupActiveAndVdrRoleValidation(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	adminTok string,
	departID string,
	departTok string,
	guestID string,
) {
	testObj.Helper()
	ownedRoomID := createR17ATestRoom(testObj, harness, departTok, "R18DepartingOwnedRoom", access.ROOM_VDR)
	grantR14RoomRole(testObj, harness, departTok, ownedRoomID, adminID, access.ROLE_ROOM_MANAGER)
	vdrForm := harness.uploadRawBytes(ownedRoomID, "SignOff.pdf", departTok, []byte("%PDF-1.4 signoff"))

	badColorCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+vdrForm.ID+"/roles", departTok, nil, map[string]any{
		"assignments": []map[string]any{{"roleName": "Legal", "userId": adminID, "colorHex": "not-a-color"}},
	})
	dupUserCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+vdrForm.ID+"/roles", departTok, nil, map[string]any{
		"assignments": []map[string]any{
			{"roleName": "Step1", "userId": adminID, "colorHex": "#2563eb"},
			{"roleName": "Step2", "userId": adminID, "colorHex": "#16a34a"},
		},
	})
	if badColorCode != http.StatusBadRequest || dupUserCode != http.StatusBadRequest {
		testObj.Fatalf("expected invalid color (%d) and duplicate user role (%d) rejected with 400", badColorCode, dupUserCode)
	}
	_, _ = harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+vdrForm.ID+"/seal", adminTok, nil, map[string]any{})
	assertR18TerminateReassignAndGroupGuards(testObj, harness, ownerTok, adminID, departID, guestID)
}

func assertR18TerminateReassignAndGroupGuards(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	departID string,
	guestID string,
) {
	testObj.Helper()
	_, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, map[string]any{
		"name": "R18DeptGroup", "managerId": departID,
	})
	grpID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	guestMemCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups/"+grpID+"/members", ownerTok, nil, map[string]any{
		"userIds": []string{guestID},
	})
	if guestMemCode < 400 {
		testObj.Fatalf("expected guest rejected from department group membership, got %d", guestMemCode)
	}
	termCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+departID+"/terminate", ownerTok, nil, map[string]any{})
	if termCode != http.StatusOK {
		testObj.Fatalf("terminate member failed: %d", termCode)
	}
	purgeBlockedCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/people/"+departID, ownerTok, nil, nil)
	if purgeBlockedCode != http.StatusConflict {
		testObj.Fatalf("expected deleting member who still owns rooms blocked with 409, got %d", purgeBlockedCode)
	}
	reassCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+departID+"/reassign", ownerTok, nil, map[string]any{
		"targetAdminUserId": adminID,
	})
	purgeOkCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/people/"+departID, ownerTok, nil, nil)
	if reassCode != http.StatusOK || purgeOkCode != http.StatusOK {
		testObj.Fatalf("expected reassign (%d) then delete (%d) to succeed", reassCode, purgeOkCode)
	}
}

func verifyR18DemotionToGuestClearsKeyLocksAndPersonalLinks(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	demoteID string,
	demoteTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", demoteTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	privDoc := harness.uploadRawBytes(myRootID, "PersonalPlan.docx", demoteTok, []byte("private-plan"))
	_, _ = harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+privDoc.ID+"/lock", demoteTok, nil, map[string]any{"enabled": true})
	linkCode, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+privDoc.ID+"/links", demoteTok, nil, map[string]any{
		"isPrimary": true, "shareRole": access.ROLE_READ,
	})
	if linkCode != http.StatusOK {
		testObj.Fatalf("create personal public link failed: %d", linkCode)
	}
	pubTok := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv).LinkToken
	_, keyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", demoteTok, nil, map[string]any{
		"name": "DemoteKey", "scopes": []string{"files:read"},
	})
	rawKey := decodeData[auth.APIKeyCreatedResult](testObj, keyEnv).PlainKey

	demoteCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+demoteID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_GUEST,
	})
	if demoteCode != http.StatusOK {
		testObj.Fatalf("demote to guest failed: %d", demoteCode)
	}
	keyAfterCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", rawKey, nil, nil)
	linkAfterCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+privDoc.ID+"/download", "", map[string]string{"X-DocSpace-Link-Token": pubTok}, nil)
	if keyAfterCode != http.StatusUnauthorized || linkAfterCode < 400 {
		testObj.Fatalf("expected demoted guest API key (%d) and old personal public link (%d) revoked", keyAfterCode, linkAfterCode)
	}
}

func verifyR18InFlightChunkReservationBlocksQuotaBypassAndAudits(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminTok string,
) {
	testObj.Helper()
	quotaRoomID := createR17ATestRoom(testObj, harness, adminTok, "R18QuotaRoom", access.ROOM_EDITING)
	_, _ = harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+quotaRoomID, adminTok, nil, map[string]any{
		"quotaBytes": 10240, "isDenyDownload": true,
	})
	initCode, initEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+quotaRoomID+"/upload-sessions", adminTok, nil, map[string]any{
		"fileName": "inflight.bin", "totalSizeBytes": 8192, "conflictStrategy": "keep_both",
	})
	if initCode != http.StatusCreated {
		testObj.Fatalf("start chunk session failed: %d", initCode)
	}
	sessID := decodeData[map[string]any](testObj, initEnv)["sessionId"].(string)

	uploadReq, reqErr := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+quotaRoomID+"/upload?fileName=overflow.bin", bytes.NewReader(bytes.Repeat([]byte("X"), 4096)))
	if reqErr != nil {
		testObj.Fatalf("build direct upload req failed: %v", reqErr)
	}
	uploadReq.Header.Set("Authorization", "Bearer "+adminTok)
	overCode, _ := harness.doAndDecode(uploadReq, http.MethodPost, "/api/v1/folders/"+quotaRoomID+"/upload")
	if overCode != http.StatusForbidden {
		testObj.Fatalf("expected direct upload blocked by in-flight chunk quota reservation (403), got %d", overCode)
	}
	_, _ = harness.reqWithHeaders(http.MethodDelete, "/api/v1/uploads/"+sessID, adminTok, nil, nil)
	assertR18SecurityAuditActionsRecorded(testObj, harness, ownerTok, adminTok, quotaRoomID)
}

func assertR18SecurityAuditActionsRecorded(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminTok string,
	quotaRoomID string,
) {
	testObj.Helper()
	_, keyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", adminTok, nil, map[string]any{
		"name": "AuditKey", "scopes": []string{"files:read"},
	})
	keyID := decodeData[auth.APIKeyCreatedResult](testObj, keyEnv).Record.ID
	_, _ = harness.reqWithHeaders(http.MethodPatch, "/api/v1/keys/"+keyID, adminTok, nil, map[string]any{"name": "AuditKeyRenamed"})
	_, _ = harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+quotaRoomID, adminTok, nil, nil)

	audCode, audEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/portal/audit-events?limit=80", ownerTok, nil, nil)
	if audCode != http.StatusOK {
		testObj.Fatalf("query audit logs failed: %d", audCode)
	}
	rawAudit := string(audEnv.Data)
	for _, expectedAct := range []string{"room.settings.update", "file.vdr_seal", "developer.apikey.update", "room.delete"} {
		if !strings.Contains(rawAudit, expectedAct) {
			testObj.Fatalf("expected audit log to contain %q, got %s", expectedAct, rawAudit)
		}
	}
}
