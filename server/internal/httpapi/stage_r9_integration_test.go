package httpapi_test

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR9SdkCspAnonZipAiThreadsConvertAndVdr(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r9_full_it")
	_, aliceTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "alice@r9.local", access.PORTAL_USER)
	var aliceID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'alice@r9.local'").Scan(&aliceID); err != nil {
		testObj.Fatalf("query alice id failed: %v", err)
	}

	verifyR9CSPOriginSanitizationAndWildcard(testObj, harness, ownerTok)
	verifyR9AnonWritableLinkAndFolderZip(testObj, harness, ownerTok)
	verifyR9RoomAIThreadsAndPromptPatch(testObj, harness, ownerTok)
	verifyR9CsvToXlsxConvertToFolderNumericCell(testObj, harness, ownerTok)
	verifyR9VDRIncrementalRoleUpdateAndAutoSummary(testObj, harness, ownerTok, aliceID, aliceTok)
}

func verifyR9CSPOriginSanitizationAndWildcard(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	badCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, map[string]any{
		"cspAllowedOrigins": []string{"https://good.example.com; script-src 'unsafe-inline'"},
	})
	if badCode != http.StatusBadRequest {
		testObj.Fatalf("expected CSP header injection payload to fail with 400, got %d", badCode)
	}
	emptyCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, map[string]any{
		"cspAllowedOrigins": []string{},
	})
	if emptyCode != http.StatusOK {
		testObj.Fatalf("reset empty cspAllowedOrigins failed: %d", emptyCode)
	}
	_, crossEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/portal/csp-check?origin=https://evil.example.com", "", nil, nil)
	if decodeData[map[string]any](testObj, crossEnv)["isAllowed"] != false {
		testObj.Fatalf("expected empty cspAllowedOrigins to return isAllowed=false for cross-origin")
	}
	okCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, map[string]any{
		"cspAllowedOrigins": []string{"https://*.partner.example.com"},
	})
	if okCode != http.StatusOK {
		testObj.Fatalf("save wildcard cspAllowedOrigins failed: %d", okCode)
	}
	_, wildEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/portal/csp-check?origin=https://app.partner.example.com", "", nil, nil)
	if decodeData[map[string]any](testObj, wildEnv)["isAllowed"] != true {
		testObj.Fatalf("expected wildcard subdomain https://app.partner.example.com to return isAllowed=true")
	}
}

func verifyR9AnonWritableLinkAndFolderZip(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]string{"title": "R9SharedBox"})
	sharedFolder := decodeData[vfs.FolderEntry](testObj, subEnv)
	sample := harness.uploadRawBytes(sharedFolder.ID, "readme.txt", ownerTok, []byte("hello-anon-zip"))

	_, openEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+sample.ID+"/open", ownerTok, nil, nil)
	openCfg := decodeData[realtime.EditorOpenConfig](testObj, openEnv)
	if openCfg.Ext != ".txt" || openCfg.SizeBytes != 14 {
		testObj.Fatalf("expected EditorOpenConfig ext=.txt & sizeBytes=14, got ext=%q size=%d", openCfg.Ext, openCfg.SizeBytes)
	}

	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+sharedFolder.ID+"/links", ownerTok, nil, map[string]any{
		"isPrimary": true, "shareRole": string(access.ROLE_CONTENT_CREATOR),
	})
	linkRec := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)
	anonHeaders := map[string]string{"X-DocSpace-Link-Token": linkRec.LinkToken}

	subCreateCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+sharedFolder.ID+"/subfolders", "", anonHeaders, map[string]string{
		"title": "AnonCreatedChild",
	})
	if subCreateCode != http.StatusCreated {
		testObj.Fatalf("expected anon content_creator subfolder creation to succeed (201, no empty UUID 500), got %d", subCreateCode)
	}
	assertR9AnonFolderDownloadZip(testObj, harness, sharedFolder.ID, linkRec.LinkToken)
}

func assertR9AnonFolderDownloadZip(testObj *testing.T, harness *r7TestHarness, folderID string, linkToken string) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/folders/"+folderID+"/download-zip", bytes.NewReader([]byte(`{}`)))
	if err != nil {
		testObj.Fatalf("build download-zip req failed: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-DocSpace-Link-Token", linkToken)
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("execute download-zip failed: %v", doErr)
	}
	defer closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusOK {
		testObj.Fatalf("expected anon folder download-zip 200, got %d", resp.StatusCode)
	}
	zipBytes, _ := io.ReadAll(resp.Body)
	zr, zrErr := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if zrErr != nil || len(zr.File) == 0 {
		testObj.Fatalf("expected valid non-empty zip archive, err=%v count=%d", zrErr, len(zr.File))
	}
}

func verifyR9RoomAIThreadsAndPromptPatch(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R9 AI Space Room", RoomType: access.ROOM_AI,
	})
	aiRoom := decodeData[vfs.FolderEntry](testObj, roomEnv)
	saveCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/threads", ownerTok, nil, map[string]any{
		"title":    "Room Scoped Thread",
		"roomId":   aiRoom.ID,
		"folderId": aiRoom.ID,
		"messages": []map[string]string{{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"}},
	})
	if saveCode != http.StatusOK && saveCode != http.StatusCreated {
		testObj.Fatalf("save room AI thread failed: %d", saveCode)
	}
	listCode, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/ai/threads?roomId="+aiRoom.ID, ownerTok, nil, nil)
	if listCode != http.StatusOK {
		testObj.Fatalf("list room AI threads failed: %d", listCode)
	}
	threads := decodeData[[]map[string]any](testObj, listEnv)
	if len(threads) != 1 {
		testObj.Fatalf("expected saved room AI thread with folderId to be returned (count=1), got %d", len(threads))
	}

	_, pEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/prompts", ownerTok, nil, map[string]string{
		"title": "Old Title", "promptText": "Old body",
	})
	promptID := decodeData[map[string]any](testObj, pEnv)["id"].(string)
	patchCode, patchEnv := harness.reqWithHeaders(http.MethodPatch, "/api/v1/ai/prompts/"+promptID, ownerTok, nil, map[string]string{
		"title": "Updated Prompt Title", "promptText": "Updated prompt body",
	})
	if patchCode != http.StatusOK || decodeData[map[string]any](testObj, patchEnv)["title"] != "Updated Prompt Title" {
		testObj.Fatalf("expected PATCH /api/v1/ai/prompts/{id} 200 with updated title, got %d", patchCode)
	}
}

func verifyR9CsvToXlsxConvertToFolderNumericCell(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	csvFile := harness.uploadRawBytes(myRootID, "metrics.csv", ownerTok, []byte("Item,Amount\nCloud,1250.5\n"))

	cCode, cEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+csvFile.ID+"/convert-to-folder", ownerTok, nil, map[string]string{
		"targetFormat": "xlsx", "targetFolderId": myRootID, "conflictStrategy": "duplicate",
	})
	if cCode != http.StatusCreated && cCode != http.StatusOK {
		testObj.Fatalf("expected convert-to-folder xlsx 201/200, got %d %+v", cCode, cEnv.Error)
	}
	converted := decodeData[vfs.FileEntry](testObj, cEnv)
	xlsxBytes := downloadRawPathBytes(testObj, harness.r5TestHarness, "/api/v1/files/"+converted.ID+"/download", ownerTok)
	zr, err := zip.NewReader(strings.NewReader(xlsxBytes), int64(len(xlsxBytes)))
	if err != nil {
		testObj.Fatalf("converted xlsx must be valid zip: %v", err)
	}
	foundNumericValue := false
	for _, zf := range zr.File {
		if strings.HasPrefix(zf.Name, "xl/worksheets/sheet") {
			rc, openErr := zf.Open()
			if openErr != nil {
				testObj.Fatalf("open sheet zip entry failed: %v", openErr)
			}
			xmlBytes, _ := io.ReadAll(rc)
			if closeErr := rc.Close(); closeErr != nil {
				testObj.Fatalf("close sheet zip entry failed: %v", closeErr)
			}
			if strings.Contains(string(xmlBytes), "<v>1250.5</v>") {
				foundNumericValue = true
			}
		}
	}
	if !foundNumericValue {
		testObj.Fatalf("expected numeric cell <v>1250.5</v> in generated xlsx worksheet")
	}
}

func verifyR9VDRIncrementalRoleUpdateAndAutoSummary(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	aliceID string,
	aliceTok string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "R9 VDR Incremental Room", RoomType: access.ROOM_VDR,
	})
	vdrRoom := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+vdrRoom.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	var ownerID string
	if scanErr := harness.pool.QueryRow(context.Background(), "SELECT owner_id::text FROM folders WHERE id = $1::uuid", vdrRoom.ID).Scan(&ownerID); scanErr != nil {
		testObj.Fatalf("scan owner_id failed: %v", scanErr)
	}

	doc := harness.uploadRawBytes(vdrRoom.ID, "deal-signoff.pdf", ownerTok, []byte("%PDF-1.4\nsignoff"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+doc.ID+"/roles", ownerTok, nil, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{
			{RoleName: "PartyA", UserID: aliceID, SequenceNum: 1},
			{RoleName: "PartyB", UserID: ownerID, SequenceNum: 2},
		},
	})
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+doc.ID+"/roles/PartyA", aliceTok, nil, map[string]any{
		"action": "submit", "fields": map[string]string{"A_Sign": "AliceApproved"},
	})

	// Re-assign roles updating sequence/color while keeping PartyA intact -> PartyA must remain isSubmitted=true!
	_, updEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+doc.ID+"/roles", ownerTok, nil, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{
			{RoleName: "PartyA", UserID: aliceID, RoleColor: "#10b981", SequenceNum: 1},
			{RoleName: "PartyB", UserID: ownerID, RoleColor: "#3b82f6", SequenceNum: 2},
		},
	})
	rolesAfter := decodeData[[]map[string]any](testObj, updEnv)
	if len(rolesAfter) < 2 || rolesAfter[0]["state"] != "Complete" {
		testObj.Fatalf("expected incremental role update to preserve PartyA state=Complete, got %+v", rolesAfter)
	}

	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+doc.ID+"/roles/PartyB", ownerTok, nil, map[string]any{
		"action": "submit", "fields": map[string]string{"B_Sign": "OwnerSealed"},
	})
	_, subListEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/forms/"+doc.ID+"/submissions?limit=all", ownerTok, nil, nil)
	subs := decodeData[[]map[string]any](testObj, subListEnv)
	if len(subs) == 0 {
		testObj.Fatalf("expected completed VDR workflow seal to record form submission and summary workbook")
	}
}
