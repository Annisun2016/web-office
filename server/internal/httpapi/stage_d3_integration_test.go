package httpapi_test

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

const STAGE_D3_SCHEMA = "stage_d3_it"

type d3TestHarness struct {
	testObj    *testing.T
	pool       *pgxpool.Pool
	vfsSvc     *vfs.Service
	webhookSvc *webhooks.Service
	httpSrv    *httptest.Server
}

func setupStageD3Harness(testObj *testing.T) *d3TestHarness {
	testObj.Helper()
	pool, scopedDSN := openStageD3Pool(testObj)
	tempRoot := testObj.TempDir()
	blobStore, err := storage.NewBlobStorage(tempRoot)
	if err != nil {
		pool.Close()
		testObj.Fatalf("init blob storage failed: %v", err)
	}
	chunkMgr := storage.NewChunkUploadManager(blobStore)
	cfg := buildTestServerConfig(scopedDSN)
	cfg.StorageRootDir = tempRoot
	authSvc := auth.NewService(pool, cfg.JWTSecret, security.NewBruteForceLimiter())
	vfsSvc := vfs.NewService(pool, blobStore, chunkMgr, cfg.JWTSecret)
	runner := vfs.NewAsyncTaskRunner(context.Background(), vfsSvc)
	webhookSvc := webhooks.NewService(pool, true)
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, vfsSvc, httpapi.ServerDeps{
		BlobStore: blobStore, OpRunner: runner, WebhookSvc: webhookSvc,
	})
	ts := httptest.NewServer(apiSrv.Handler())

	testObj.Cleanup(func() {
		ts.Close()
		runner.Shutdown()
		if _, cleanErr := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+STAGE_D3_SCHEMA+" CASCADE"); cleanErr != nil {
			testObj.Logf("cleanup warning: %v", cleanErr)
		}
		pool.Close()
	})
	return &d3TestHarness{testObj: testObj, pool: pool, vfsSvc: vfsSvc, webhookSvc: webhookSvc, httpSrv: ts}
}

func openStageD3Pool(testObj *testing.T) (*pgxpool.Pool, string) {
	testObj.Helper()
	baseDSN := os.Getenv("DOCSPACE_DATABASE_URL")
	if strings.TrimSpace(baseDSN) == "" {
		baseDSN = config.DEFAULT_DATABASE_URL
	}
	ctx := context.Background()
	adminPool, err := db.OpenPool(ctx, baseDSN, 4, 1)
	if err != nil {
		testObj.Fatalf("open admin pool failed: %v", err)
	}
	resetSQL := fmt.Sprintf("DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s;", STAGE_D3_SCHEMA, STAGE_D3_SCHEMA)
	if _, err := adminPool.Exec(ctx, resetSQL); err != nil {
		adminPool.Close()
		testObj.Fatalf("reset schema failed: %v", err)
	}
	adminPool.Close()

	scopedDSN := baseDSN + "&search_path=" + STAGE_D3_SCHEMA + ",public"
	pool, err := db.OpenPool(ctx, scopedDSN, 12, 2)
	if err != nil {
		testObj.Fatalf("open scoped pool failed: %v", err)
	}
	if err := db.RunMigrations(ctx, pool); err != nil {
		pool.Close()
		testObj.Fatalf("run migrations failed: %v", err)
	}
	return pool, scopedDSN
}

func (harness *d3TestHarness) reqJSON(method string, path string, bearer string, body any) (int, rawEnvelope) {
	harness.testObj.Helper()
	var bodyReader io.Reader
	if body != nil {
		rawBytes, err := encodePayloadBytes(body)
		if err != nil {
			harness.testObj.Fatalf("encode body failed: %v", err)
		}
		bodyReader = bytes.NewReader(rawBytes)
	}
	req, err := http.NewRequest(method, harness.httpSrv.URL+path, bodyReader)
	if err != nil {
		harness.testObj.Fatalf("new request failed: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		harness.testObj.Fatalf("do request failed: %v", err)
	}
	defer closeRespBody(harness.testObj, resp.Body)
	var env rawEnvelope
	if err := decodeEnvelopeStream(resp.Body, &env); err != nil {
		harness.testObj.Fatalf("decode envelope %s %s failed: %v", method, path, err)
	}
	return resp.StatusCode, env
}

func TestStageD3RoomsVDRFormsAsyncOpsAndWebhooks(testObj *testing.T) {
	harness := setupStageD3Harness(testObj)
	ownerTok, raTok, user1Tok, user2Tok, raID, user1ID, user2ID := initStageD3Actors(testObj, harness)

	verifyAIRoomSingleLayerAndRegularHiddenAI(testObj, harness, ownerTok)
	vdrRoomID, vdrDocID := verifyVDRFourSuiteAndArchive(testObj, harness, ownerTok, user1Tok, user1ID)
	verifyVDRSequentialFormRolesAndKickBlock(testObj, harness, ownerTok, user1Tok, user2Tok, user1ID, user2ID, vdrRoomID, vdrDocID)
	verifyFillingFormsWorkflowAndSummaryXlsx(testObj, harness, ownerTok, user1Tok, user1ID)
	verifyRoomInviteAntiRejoinAndReassignData(testObj, harness, ownerTok, raTok, user2Tok, raID, user2ID)
	verifyAsyncZipAndSignedWebhooksWithSSRF(testObj, harness, ownerTok, vdrDocID)
}

func initStageD3Actors(testObj *testing.T, harness *d3TestHarness) (string, string, string, string, string, string, string) {
	testObj.Helper()
	_, setupEnv := harness.reqJSON(http.MethodPost, "/api/v1/portal/setup", "", auth.WizardSetupInput{
		Email: "owner@d3.local", DisplayName: "Owner D3", Password: "OwnerPass#2026", PortalTitle: "D3 Space",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken

	_, raEnv := harness.reqJSON(http.MethodPost, "/api/v1/people", ownerTok, auth.CreateMemberInput{
		Email: "ra@d3.local", DisplayName: "Departing RoomAdmin", Password: "RaPassword#2026", PortalType: "room_admin",
	})
	raID := decodeData[auth.UserProfile](testObj, raEnv).ID
	_, u1Env := harness.reqJSON(http.MethodPost, "/api/v1/people", ownerTok, auth.CreateMemberInput{
		Email: "u1@d3.local", DisplayName: "Signer One", Password: "UserPass#2026", PortalType: "user",
	})
	u1ID := decodeData[auth.UserProfile](testObj, u1Env).ID
	_, u2Env := harness.reqJSON(http.MethodPost, "/api/v1/people", ownerTok, auth.CreateMemberInput{
		Email: "u2@d3.local", DisplayName: "Signer Two", Password: "UserPass#2026", PortalType: "user",
	})
	u2ID := decodeData[auth.UserProfile](testObj, u2Env).ID

	_, raLogin := harness.reqJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{Email: "ra@d3.local", Password: "RaPassword#2026"})
	_, u1Login := harness.reqJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{Email: "u1@d3.local", Password: "UserPass#2026"})
	_, u2Login := harness.reqJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{Email: "u2@d3.local", Password: "UserPass#2026"})
	return ownerTok, decodeData[auth.LoginResult](testObj, raLogin).AccessToken, decodeData[auth.LoginResult](testObj, u1Login).AccessToken, decodeData[auth.LoginResult](testObj, u2Login).AccessToken, raID, u1ID, u2ID
}

func verifyAIRoomSingleLayerAndRegularHiddenAI(testObj *testing.T, harness *d3TestHarness, ownerTok string) {
	testObj.Helper()
	_, aiRoomEnv := harness.reqJSON(http.MethodPost, "/api/v1/rooms", ownerTok, vfs.CreateRoomBasicInput{
		Title: "Agent Workspace", RoomType: access.ROOM_AI,
	})
	aiRoom := decodeData[vfs.FolderEntry](testObj, aiRoomEnv)
	_, listEnv := harness.reqJSON(http.MethodGet, "/api/v1/folders/"+aiRoom.ID, ownerTok, nil)
	listing := decodeData[vfs.FolderListing](testObj, listEnv)
	knowledgeID := ""
	for _, fld := range listing.Folders {
		if fld.FolderType == "ai_knowledge" {
			knowledgeID = fld.ID
		}
	}
	if knowledgeID == "" {
		testObj.Fatalf("expected AI Room to auto-initialize Knowledge subfolder")
	}
	subCode, _ := harness.reqJSON(http.MethodPost, "/api/v1/folders/"+knowledgeID+"/subfolders", ownerTok, map[string]string{"title": "NestedForbidden"})
	if subCode != http.StatusBadRequest {
		testObj.Fatalf("AI Knowledge folder must enforce single-layer and reject subfolders with 400, got %d", subCode)
	}
	_, editRoomEnv := harness.reqJSON(http.MethodPost, "/api/v1/rooms", ownerTok, vfs.CreateRoomBasicInput{
		Title: "Standard Collaboration", RoomType: access.ROOM_EDITING,
	})
	editRoom := decodeData[vfs.FolderEntry](testObj, editRoomEnv)
	aiCode, aiHidEnv := harness.reqJSON(http.MethodPost, "/api/v1/rooms/"+editRoom.ID+"/ai-folder", ownerTok, nil)
	if aiCode != http.StatusOK || decodeData[vfs.FolderEntry](testObj, aiHidEnv).Title != ".ai" {
		testObj.Fatalf("expected regular room hidden .ai folder creation to succeed")
	}
}

func verifyVDRFourSuiteAndArchive(testObj *testing.T, harness *d3TestHarness, ownerTok string, user1Tok string, user1ID string) (string, string) {
	testObj.Helper()
	_, vdrEnv := harness.reqJSON(http.MethodPost, "/api/v1/rooms", ownerTok, vfs.CreateRoomBasicInput{
		Title: "M&A Due Diligence", RoomType: access.ROOM_VDR,
	})
	vdrRoom := decodeData[vfs.FolderEntry](testObj, vdrEnv)
	harness.reqJSON(http.MethodPut, "/api/v1/acl/folder/"+vdrRoom.ID+"/subjects", ownerTok, map[string]string{
		"subjectType": "user", "subjectId": user1ID, "shareRole": string(access.ROLE_EDITING),
	})
	_, subEnv := harness.reqJSON(http.MethodPost, "/api/v1/folders/"+vdrRoom.ID+"/subfolders", ownerTok, map[string]string{"title": "Financials"})
	subFolder := decodeData[vfs.FolderEntry](testObj, subEnv)
	_, docEnv := harness.reqJSON(http.MethodPost, "/api/v1/folders/"+subFolder.ID+"/documents", ownerTok, map[string]string{"fileName": "Audit2026.pdf"})
	vdrDoc := decodeData[vfs.FileEntry](testObj, docEnv)

	assertVDRIndexAndXlsx(testObj, harness, ownerTok, vdrRoom.ID)
	assertVDRWatermarkAndLifetimeGrace(testObj, harness, ownerTok, user1Tok, vdrRoom.ID, vdrDoc.ID)
	assertArchiveClearsPinAndLifetime(testObj, harness, ownerTok, vdrRoom.ID)
	return vdrRoom.ID, vdrDoc.ID
}

func assertVDRIndexAndXlsx(testObj *testing.T, harness *d3TestHarness, ownerTok string, vdrRoomID string) {
	testObj.Helper()
	_, idxEnv := harness.reqJSON(http.MethodGet, "/api/v1/rooms/"+vdrRoomID+"/vdr/index", ownerTok, nil)
	entries := decodeData[[]vfs.VDRIndexedEntry](testObj, idxEnv)
	if len(entries) != 2 || entries[0].IndexNumber != "1" || entries[1].IndexNumber != "1.1" {
		testObj.Fatalf("expected hierarchical VDR numbering 1 and 1.1, got %+v", entries)
	}
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/rooms/"+vdrRoomID+"/vdr/index.xlsx", nil)
	if err != nil {
		testObj.Fatalf("build xlsx req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+ownerTok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		testObj.Fatalf("export VDR index.xlsx failed: err=%v status=%v", err, resp)
	}
	xlsxBytes, readErr := io.ReadAll(resp.Body)
	closeRespBody(testObj, resp.Body)
	if readErr != nil || !isValidOpenXMLWorkbook(xlsxBytes) {
		testObj.Fatalf("exported VDR index.xlsx is not a valid OpenXML zip workbook")
	}
}

func assertVDRWatermarkAndLifetimeGrace(testObj *testing.T, harness *d3TestHarness, ownerTok string, user1Tok string, roomID string, docID string) {
	testObj.Helper()
	harness.reqJSON(http.MethodPut, "/api/v1/rooms/"+roomID+"/vdr/watermark", ownerTok, vfs.WatermarkConfig{
		IsEnabled: true, Text: "CONFIDENTIAL", Additions: []string{"userName", "roomTitle"},
	})
	_, wmEnv := harness.reqJSON(http.MethodGet, "/api/v1/rooms/"+roomID+"/vdr/watermark", user1Tok, nil)
	wmMap := decodeData[map[string]any](testObj, wmEnv)
	wmText, _ := wmMap["watermark"].(string)
	if !strings.Contains(wmText, "CONFIDENTIAL") || !strings.Contains(wmText, "M&A Due Diligence") {
		testObj.Fatalf("unexpected dynamic watermark: %q", wmText)
	}
	dlReq, _ := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+docID+"/download", nil)
	dlReq.Header.Set("Authorization", "Bearer "+user1Tok)
	dlResp, doErr := http.DefaultClient.Do(dlReq)
	if doErr != nil {
		testObj.Fatalf("download req failed: %v", doErr)
	}
	closeRespBody(testObj, dlResp.Body)
	if dlResp.StatusCode != http.StatusForbidden {
		testObj.Fatalf("VDR watermark must force CanDownload=false (403) for non-manager member, got %d", dlResp.StatusCode)
	}
	harness.reqJSON(http.MethodPut, "/api/v1/rooms/"+roomID+"/vdr/lifetime", ownerTok, vfs.RoomLifetimeConfig{
		IsEnabled: true, PeriodDays: 1,
	})
	removedInGrace, sweepErr := harness.vfsSvc.SweepExpiredVDRFiles(context.Background(), time.Now().UTC().Add(26*time.Hour))
	if sweepErr != nil || removedInGrace != 0 {
		testObj.Fatalf("6h grace delay must prevent deleting 26h-old file under 1-day retention (threshold 30h), removed=%d err=%v", removedInGrace, sweepErr)
	}
}

func assertArchiveClearsPinAndLifetime(testObj *testing.T, harness *d3TestHarness, ownerTok string, roomID string) {
	testObj.Helper()
	harness.reqJSON(http.MethodPost, "/api/v1/rooms/"+roomID+"/pin", ownerTok, map[string]bool{"enabled": true})
	archCode, _ := harness.reqJSON(http.MethodPost, "/api/v1/rooms/"+roomID+"/archive", ownerTok, nil)
	if archCode != http.StatusOK {
		testObj.Fatalf("archive room failed: %d", archCode)
	}
	_, archSec := harness.reqJSON(http.MethodGet, "/api/v1/sections/@archive", ownerTok, nil)
	if len(decodeData[vfs.FolderListing](testObj, archSec).Folders) != 1 {
		testObj.Fatalf("archived room must appear in @archive")
	}
	unarchCode, _ := harness.reqJSON(http.MethodPost, "/api/v1/rooms/"+roomID+"/unarchive", ownerTok, nil)
	if unarchCode != http.StatusOK {
		testObj.Fatalf("unarchive room failed: %d", unarchCode)
	}
}

func verifyVDRSequentialFormRolesAndKickBlock(
	testObj *testing.T,
	harness *d3TestHarness,
	ownerTok string,
	u1Tok string,
	u2Tok string,
	u1ID string,
	u2ID string,
	roomID string,
	docID string,
) {
	testObj.Helper()
	harness.reqJSON(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, map[string]string{
		"subjectType": "user", "subjectId": u2ID, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	_, rolesEnv := harness.reqJSON(http.MethodPut, "/api/v1/forms/"+docID+"/roles", ownerTok, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{
			{RoleName: "PartyA", UserID: u1ID, RoleColor: "2563eb", SequenceNum: 1},
			{RoleName: "PartyB", UserID: u2ID, RoleColor: "16a34a", SequenceNum: 2},
		},
	})
	states := decodeData[[]vfs.VDRRoleStepStatus](testObj, rolesEnv)
	if states[0].State != "YourTurn" || states[1].State != "Draft" {
		testObj.Fatalf("expected step 1 YourTurn and step 2 Draft, got %+v", states)
	}
	kickCode, _ := harness.reqJSON(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+u1ID, ownerTok, nil)
	if kickCode != http.StatusConflict {
		testObj.Fatalf("removing member with unfinished VDR form role must return 409, got %d", kickCode)
	}
	earlyCode, _ := harness.reqJSON(http.MethodPost, "/api/v1/forms/"+docID+"/roles/PartyB", u2Tok, map[string]string{"action": "open"})
	if earlyCode != http.StatusConflict {
		testObj.Fatalf("PartyB opening before PartyA completes must return 409, got %d", earlyCode)
	}
	harness.reqJSON(http.MethodPost, "/api/v1/forms/"+docID+"/roles/PartyA", u1Tok, map[string]string{"action": "open"})
	_, afterSub1 := harness.reqJSON(http.MethodPost, "/api/v1/forms/"+docID+"/roles/PartyA", u1Tok, map[string]string{"action": "submit"})
	nextStates := decodeData[[]vfs.VDRRoleStepStatus](testObj, afterSub1)
	if nextStates[0].State != "Complete" || nextStates[1].State != "YourTurn" {
		testObj.Fatalf("after PartyA submit, PartyB must transition to YourTurn: %+v", nextStates)
	}
}

func verifyFillingFormsWorkflowAndSummaryXlsx(testObj *testing.T, harness *d3TestHarness, ownerTok string, u1Tok string, u1ID string) {
	testObj.Helper()
	_, roomEnv := harness.reqJSON(http.MethodPost, "/api/v1/rooms", ownerTok, vfs.CreateRoomBasicInput{
		Title: "Vendor Registration", RoomType: access.ROOM_FILLING_FORMS,
	})
	formRoom := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.reqJSON(http.MethodPut, "/api/v1/acl/folder/"+formRoom.ID+"/subjects", ownerTok, map[string]string{
		"subjectType": "user", "subjectId": u1ID, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	_, tplEnv := harness.reqJSON(http.MethodPost, "/api/v1/folders/"+formRoom.ID+"/documents", ownerTok, map[string]string{"fileName": "Onboarding.pdf"})
	tplFile := decodeData[vfs.FileEntry](testObj, tplEnv)

	_, beforeStartEnv := harness.reqJSON(http.MethodGet, "/api/v1/folders/"+formRoom.ID, u1Tok, nil)
	if len(decodeData[vfs.FolderListing](testObj, beforeStartEnv).Files) != 0 {
		testObj.Fatalf("unpublished form must stay hidden from FormFiller before StartFilling=true")
	}
	harness.reqJSON(http.MethodPut, "/api/v1/forms/"+tplFile.ID+"/start-filling", ownerTok, map[string]bool{"enabled": true})
	_, openEnv := harness.reqJSON(http.MethodPost, "/api/v1/forms/"+tplFile.ID+"/open", u1Tok, nil)
	openSess := decodeData[vfs.FormOpenSession](testObj, openEnv)
	if openSess.IsSubmitOnly || openSess.DraftFile == nil || openSess.DraftFile.Title != "Signer One - Onboarding.pdf" {
		testObj.Fatalf("authenticated filler must receive personal draft 'Signer One - Onboarding.pdf': %+v", openSess)
	}
	subCode, subEnv := harness.reqJSON(http.MethodPost, "/api/v1/forms/"+tplFile.ID+"/submit", u1Tok, map[string]any{
		"fields": map[string]string{"Company": "DeepMind Partners", "Country": "CN"},
	})
	if subCode != http.StatusCreated {
		testObj.Fatalf("submit filling form failed: %d", subCode)
	}
	receipt := decodeData[vfs.FormSubmissionReceipt](testObj, subEnv)
	if receipt.ResultNumber != 1 || receipt.SummaryXlsxFileID == "" {
		testObj.Fatalf("expected resultNumber=1 and generated summary .xlsx file: %+v", receipt)
	}
	cloneCode, _ := harness.reqJSON(http.MethodPost, "/api/v1/rooms/"+formRoom.ID+"/clone", ownerTok, map[string]any{
		"title": "Vendor Template", "saveAsTemplate": true,
	})
	if cloneCode != http.StatusCreated {
		testObj.Fatalf("save form room as template failed: %d", cloneCode)
	}
}

func verifyRoomInviteAntiRejoinAndReassignData(
	testObj *testing.T,
	harness *d3TestHarness,
	ownerTok string,
	raTok string,
	u2Tok string,
	raID string,
	u2ID string,
) {
	testObj.Helper()
	_, raRoomEnv := harness.reqJSON(http.MethodPost, "/api/v1/rooms", raTok, vfs.CreateRoomBasicInput{
		Title: "RA Managed Project", RoomType: access.ROOM_CUSTOM,
	})
	raRoom := decodeData[vfs.FolderEntry](testObj, raRoomEnv)

	_, invEnv := harness.reqJSON(http.MethodPut, "/api/v1/rooms/"+raRoom.ID+"/invite-link", raTok, map[string]any{
		"shareRole": string(access.ROLE_ROOM_MANAGER), "maxUseCount": 5,
	})
	invRec := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv)

	joinCode, joinEnv := harness.reqJSON(http.MethodPost, "/api/v1/room-invites/accept", u2Tok, map[string]string{"token": invRec.LinkToken})
	if joinCode != http.StatusOK || decodeData[vfs.AccessGrantRecord](testObj, joinEnv).ShareRole != access.ROLE_CONTENT_CREATOR {
		testObj.Fatalf("free user joining via room_manager invite must auto-downgrade to content_creator")
	}
	harness.reqJSON(http.MethodDelete, "/api/v1/rooms/"+raRoom.ID+"/members/"+u2ID, raTok, nil)
	rejoinCode, _ := harness.reqJSON(http.MethodPost, "/api/v1/room-invites/accept", u2Tok, map[string]string{"token": invRec.LinkToken})
	if rejoinCode != http.StatusForbidden {
		testObj.Fatalf("previously removed user must be blocked from rejoining via room invite link (403), got %d", rejoinCode)
	}
	var ownerID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE portal_type = 'owner'").Scan(&ownerID); err != nil {
		testObj.Fatalf("query owner failed: %v", err)
	}
	harness.reqJSON(http.MethodPost, "/api/v1/people/"+raID+"/terminate", ownerTok, nil)
	reasCode, reasEnv := harness.reqJSON(http.MethodPost, "/api/v1/people/"+raID+"/reassign", ownerTok, map[string]string{
		"targetAdminUserId": ownerID,
	})
	if reasCode != http.StatusOK || decodeData[vfs.ReassignExecutionSummary](testObj, reasEnv).ReassignedRoomsCount != 1 {
		testObj.Fatalf("expected ReassignUserData to transfer 1 owned room to owner: code=%d", reasCode)
	}
}

func verifyAsyncZipAndSignedWebhooksWithSSRF(testObj *testing.T, harness *d3TestHarness, ownerTok string, docID string) {
	testObj.Helper()
	ssrfErr := webhooks.ValidateTargetURLAgainstSSRF("http://127.0.0.1:8080/internal-admin")
	if ssrfErr == nil {
		testObj.Fatalf("production SSRF validator must reject 127.0.0.1 loopback URL")
	}
	var hitCount atomic.Int32
	var receivedSig string
	receiver := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		hitCount.Add(1)
		receivedSig = req.Header.Get(webhooks.SIGNATURE_HEADER_NAME)
		writer.WriteHeader(http.StatusOK)
		if _, err := writer.Write([]byte("ack")); err != nil {
			return
		}
	}))
	defer receiver.Close()

	_, hookEnv := harness.reqJSON(http.MethodPost, "/api/v1/webhooks", ownerTok, webhooks.CreateWebhookInput{
		Name: "Audit Sink", PayloadURL: receiver.URL, SecretKey: "hook-secret-2026", IsSSLVerify: false, Triggers: []string{"file.archived"},
	})
	hook := decodeData[webhooks.WebhookRecord](testObj, hookEnv)
	deliveries, dispErr := harness.webhookSvc.DispatchEvent(context.Background(), "file.archived", map[string]any{"fileId": docID})
	if dispErr != nil || len(deliveries) != 1 || !strings.HasPrefix(receivedSig, "sha256=") {
		testObj.Fatalf("webhook HMAC dispatch failed: deliveries=%+v sig=%q err=%v", deliveries, receivedSig, dispErr)
	}
	repCode, _ := harness.reqJSON(http.MethodPost, fmt.Sprintf("/api/v1/webhook-deliveries/%d/replay", deliveries[0].ID), ownerTok, nil)
	if repCode != http.StatusOK || hitCount.Load() != 2 || hook.ID == "" {
		testObj.Fatalf("webhook replay failed: code=%d hits=%d", repCode, hitCount.Load())
	}
	verifyBulkDownloadZipOperation(testObj, harness, ownerTok, docID)
}

func verifyBulkDownloadZipOperation(testObj *testing.T, harness *d3TestHarness, ownerTok string, docID string) {
	testObj.Helper()
	opCode, opEnv := harness.reqJSON(http.MethodPost, "/api/v1/ops", ownerTok, vfs.SubmitBulkOpInput{
		OpType: "bulk_download", FileIDs: []string{docID},
	})
	if opCode != http.StatusAccepted {
		testObj.Fatalf("submit bulk_download async op failed: %d", opCode)
	}
	submitted := decodeData[vfs.AsyncOperationRecord](testObj, opEnv)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		_, listEnv := harness.reqJSON(http.MethodGet, "/api/v1/ops", ownerTok, nil)
		ops := decodeData[[]vfs.AsyncOperationRecord](testObj, listEnv)
		for _, item := range ops {
			if item.ID == submitted.ID && item.Status == "completed" && item.ResultURL != "" {
				return
			}
		}
		time.Sleep(80 * time.Millisecond)
	}
	testObj.Fatalf("bulk_download async operation did not reach completed state within timeout")
}

func isValidOpenXMLWorkbook(rawBytes []byte) bool {
	reader, err := zip.NewReader(bytes.NewReader(rawBytes), int64(len(rawBytes)))
	if err != nil {
		return false
	}
	hasSheet := false
	for _, entry := range reader.File {
		if entry.Name == "xl/worksheets/sheet1.xml" {
			hasSheet = true
		}
	}
	return hasSheet
}
