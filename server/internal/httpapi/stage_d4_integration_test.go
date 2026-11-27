package httpapi_test

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

const STAGE_D4_SCHEMA = "stage_d4_it"

type d4TestHarness struct {
	testObj *testing.T
	pool    *pgxpool.Pool
	httpSrv *httptest.Server
}

func setupStageD4Harness(testObj *testing.T) *d4TestHarness {
	testObj.Helper()
	pool, scopedDSN := openStageD4Pool(testObj)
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
	wsHub := realtime.NewWorkspaceHub(pool, vfsSvc)
	collabHub := realtime.NewCollabHub(pool, vfsSvc)
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, vfsSvc, httpapi.ServerDeps{
		BlobStore: blobStore, WorkspaceHub: wsHub, CollabHub: collabHub,
	})
	ts := httptest.NewServer(apiSrv.Handler())

	testObj.Cleanup(func() {
		ts.Close()
		collabHub.Shutdown()
		wsHub.Shutdown()
		if _, cleanErr := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+STAGE_D4_SCHEMA+" CASCADE"); cleanErr != nil {
			testObj.Logf("cleanup warning: %v", cleanErr)
		}
		pool.Close()
	})
	return &d4TestHarness{testObj: testObj, pool: pool, httpSrv: ts}
}

func openStageD4Pool(testObj *testing.T) (*pgxpool.Pool, string) {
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
	resetSQL := fmt.Sprintf("DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s;", STAGE_D4_SCHEMA, STAGE_D4_SCHEMA)
	if _, err := adminPool.Exec(ctx, resetSQL); err != nil {
		adminPool.Close()
		testObj.Fatalf("reset schema failed: %v", err)
	}
	adminPool.Close()

	scopedDSN := baseDSN + "&search_path=" + STAGE_D4_SCHEMA + ",public"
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

func (harness *d4TestHarness) callAPI(method string, path string, bearer string, body any) (int, rawEnvelope) {
	harness.testObj.Helper()
	var bodyBytes []byte
	if body != nil {
		encoded, err := encodePayloadBytes(body)
		if err != nil {
			harness.testObj.Fatalf("encode body failed: %v", err)
		}
		bodyBytes = encoded
	}
	req, err := http.NewRequest(method, harness.httpSrv.URL+path, strings.NewReader(string(bodyBytes)))
	if err != nil {
		harness.testObj.Fatalf("build req failed: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		harness.testObj.Fatalf("do req failed: %v", err)
	}
	defer closeRespBody(harness.testObj, resp.Body)
	var env rawEnvelope
	if err := decodeEnvelopeStream(resp.Body, &env); err != nil {
		harness.testObj.Fatalf("decode envelope failed: %v", err)
	}
	return resp.StatusCode, env
}

func dialTestWebSocket(testObj *testing.T, serverHTTPURL string, wsPathAndQuery string) *realtime.WSConn {
	testObj.Helper()
	parsedURL, err := url.Parse(serverHTTPURL)
	if err != nil {
		testObj.Fatalf("parse server url failed: %v", err)
	}
	netConn, err := net.DialTimeout("tcp", parsedURL.Host, 5*time.Second)
	if err != nil {
		testObj.Fatalf("dial tcp %s failed: %v", parsedURL.Host, err)
	}
	reqText := "GET " + wsPathAndQuery + " HTTP/1.1\r\n" +
		"Host: " + parsedURL.Host + "\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Version: 13\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
	if _, err := netConn.Write([]byte(reqText)); err != nil {
		testObj.Fatalf("write ws upgrade request failed: %v", err)
	}
	bufReader := bufio.NewReader(netConn)
	statusLine, err := bufReader.ReadString('\n')
	if err != nil || !strings.Contains(statusLine, "101") {
		testObj.Fatalf("expected HTTP 101 Switching Protocols, got %q (err=%v)", statusLine, err)
	}
	for {
		hdrLine, readErr := bufReader.ReadString('\n')
		if readErr != nil || hdrLine == "\r\n" {
			break
		}
	}
	return realtime.WrapClientConn(netConn, bufReader)
}

func TestStageD4DualWebSocketNudgeCollabVersionGroupAndLiveDrop(testObj *testing.T) {
	harness := setupStageD4Harness(testObj)
	ownerTok, aliceTok, outsiderTok, aliceID, outsiderID := initStageD4Actors(testObj, harness)

	roomID, docID := verifyWorkspaceWhoCanReadNudgeAndLogout(testObj, harness, ownerTok, aliceTok, outsiderTok, aliceID, outsiderID)
	verifyEditorDocKeyPermissionsAndVersionGroup(testObj, harness, ownerTok, docID)
	verifyLiveCollabConflictBlockLockDowngradeAndKickDrop(testObj, harness, ownerTok, aliceTok, aliceID, roomID, docID)
}

func initStageD4Actors(testObj *testing.T, harness *d4TestHarness) (string, string, string, string, string) {
	testObj.Helper()
	_, setupEnv := harness.callAPI(http.MethodPost, "/api/v1/portal/setup", "", auth.WizardSetupInput{
		Email: "owner@d4.local", DisplayName: "Owner D4", Password: "OwnerPass#2026", PortalTitle: "D4 Realtime",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken

	_, aEnv := harness.callAPI(http.MethodPost, "/api/v1/people", ownerTok, auth.CreateMemberInput{
		Email: "alice@d4.local", DisplayName: "Alice Coauthor", Password: "AlicePass#2026", PortalType: "user",
	})
	aliceID := decodeData[auth.UserProfile](testObj, aEnv).ID
	_, oEnv := harness.callAPI(http.MethodPost, "/api/v1/people", ownerTok, auth.CreateMemberInput{
		Email: "outsider@d4.local", DisplayName: "Outsider User", Password: "OutPass#2026", PortalType: "user",
	})
	outsiderID := decodeData[auth.UserProfile](testObj, oEnv).ID

	_, aLogin := harness.callAPI(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{Email: "alice@d4.local", Password: "AlicePass#2026"})
	_, oLogin := harness.callAPI(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{Email: "outsider@d4.local", Password: "OutPass#2026"})
	return ownerTok, decodeData[auth.LoginResult](testObj, aLogin).AccessToken, decodeData[auth.LoginResult](testObj, oLogin).AccessToken, aliceID, outsiderID
}

func verifyWorkspaceWhoCanReadNudgeAndLogout(
	testObj *testing.T,
	harness *d4TestHarness,
	ownerTok string,
	aliceTok string,
	outsiderTok string,
	aliceID string,
	outsiderID string,
) (string, string) {
	testObj.Helper()
	_, roomEnv := harness.callAPI(http.MethodPost, "/api/v1/rooms", ownerTok, vfs.CreateRoomBasicInput{
		Title: "Realtime Co-Editing Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	harness.callAPI(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerTok, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_EDITING),
	})
	aliceWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/workspace?accessToken="+aliceTok)
	defer aliceWS.Close()
	outsiderWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/workspace?accessToken="+outsiderTok)
	defer outsiderWS.Close()

	var helloAlice, helloOutsider realtime.WorkspaceEvent
	if err := aliceWS.ReadJSON(&helloAlice); err != nil || helloAlice.Event != "s:connected" {
		testObj.Fatalf("alice workspace ws handshake failed: %+v err=%v", helloAlice, err)
	}
	if err := outsiderWS.ReadJSON(&helloOutsider); err != nil || helloOutsider.Event != "s:connected" {
		testObj.Fatalf("outsider workspace ws handshake failed: %+v err=%v", helloOutsider, err)
	}
	_, docEnv := harness.callAPI(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerTok, map[string]string{"fileName": "LiveSheet.xlsx"})
	doc := decodeData[vfs.FileEntry](testObj, docEnv)

	var nudgeEvt realtime.WorkspaceEvent
	if err := aliceWS.ReadJSON(&nudgeEvt); err != nil || nudgeEvt.Event != "folder:content_created" {
		testObj.Fatalf("authorized room member Alice must receive folder:content_created nudge, got %+v err=%v", nudgeEvt, err)
	}
	harness.callAPI(http.MethodPost, "/api/v1/people/"+outsiderID+"/terminate", ownerTok, nil)
	var outEvt realtime.WorkspaceEvent
	if err := outsiderWS.ReadJSON(&outEvt); err != nil || outEvt.Event != "s:logout-session" {
		testObj.Fatalf("outsider must NOT receive room nudge and MUST receive s:logout-session on termination, got %+v err=%v", outEvt, err)
	}
	return room.ID, doc.ID
}

func verifyEditorDocKeyPermissionsAndVersionGroup(testObj *testing.T, harness *d4TestHarness, ownerTok string, fileID string) {
	testObj.Helper()
	_, open1Env := harness.callAPI(http.MethodPost, "/api/v1/editor/"+fileID+"/open", ownerTok, nil)
	cfg1 := decodeData[realtime.EditorOpenConfig](testObj, open1Env)
	if !cfg1.Permissions.CanEdit || !cfg1.Permissions.CanModifyFilter || cfg1.DocKey == "" {
		testObj.Fatalf("unexpected initial editor open config: %+v", cfg1)
	}
	harness.callAPI(http.MethodPost, "/api/v1/editor/"+fileID+"/callback", ownerTok, map[string]any{
		"status": vfs.CALLBACK_STATUS_FORCESAVE, "forcesaveType": 1, "contentText": "autosave-step-1",
	})
	_, fs2Env := harness.callAPI(http.MethodPost, "/api/v1/editor/"+fileID+"/callback", ownerTok, map[string]any{
		"status": vfs.CALLBACK_STATUS_FORCESAVE, "forcesaveType": 1, "contentText": "autosave-step-2",
	})
	afterForcesave := decodeData[vfs.FileEntry](testObj, fs2Env)
	if afterForcesave.CurrentVersion != 2 || afterForcesave.VersionGroup != 1 {
		testObj.Fatalf("Forcesave (status=6) must coalesce autosave at version 2 while keeping versionGroup=1, got %+v", afterForcesave)
	}
	_, mustSaveEnv := harness.callAPI(http.MethodPost, "/api/v1/editor/"+fileID+"/callback", ownerTok, map[string]any{
		"status": vfs.CALLBACK_STATUS_MUST_SAVE, "contentText": "final-session-close",
	})
	afterMustSave := decodeData[vfs.FileEntry](testObj, mustSaveEnv)
	if afterMustSave.CurrentVersion != 3 || afterMustSave.VersionGroup != 2 {
		testObj.Fatalf("MustSave (status=2) must seal and advance versionGroup to 2, got %+v", afterMustSave)
	}
	_, open2Env := harness.callAPI(http.MethodPost, "/api/v1/editor/"+fileID+"/open", ownerTok, nil)
	cfg2 := decodeData[realtime.EditorOpenConfig](testObj, open2Env)
	if cfg2.DocKey == cfg1.DocKey {
		testObj.Fatalf("DocKey must rotate after version advances")
	}
}

func verifyLiveCollabConflictBlockLockDowngradeAndKickDrop(
	testObj *testing.T,
	harness *d4TestHarness,
	ownerTok string,
	aliceTok string,
	aliceID string,
	roomID string,
	fileID string,
) {
	testObj.Helper()
	ownerCollab := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+fileID+"?accessToken="+ownerTok)
	defer ownerCollab.Close()
	aliceCollab := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+fileID+"?accessToken="+aliceTok)
	defer aliceCollab.Close()

	readUntilMessageType(testObj, aliceCollab, "collab:roster")
	delConflictCode, _ := harness.callAPI(http.MethodDelete, "/api/v1/files/"+fileID, ownerTok, nil)
	if delConflictCode != http.StatusConflict {
		testObj.Fatalf("REST DELETE must return 409 Conflict while active collab writers are connected, got %d", delConflictCode)
	}
	if err := ownerCollab.WriteMaskedClientJSON(map[string]any{
		"type": "collab:op", "opKind": "cell.set", "payload": map[string]string{"cell": "A1", "val": "42"},
	}); err != nil {
		testObj.Fatalf("owner send collab:op failed: %v", err)
	}
	opMsg := readUntilMessageType(testObj, aliceCollab, "collab:op")
	if opMsg.SeqNum != 1 || opMsg.OpKind != "cell.set" {
		testObj.Fatalf("alice expected ordered collab:op seq=1, got %+v", opMsg)
	}
	assertLockDowngradeAndKickDrop(testObj, harness, ownerTok, aliceCollab, aliceID, roomID, fileID)
}

func assertLockDowngradeAndKickDrop(
	testObj *testing.T,
	harness *d4TestHarness,
	ownerTok string,
	aliceCollab *realtime.WSConn,
	aliceID string,
	roomID string,
	fileID string,
) {
	testObj.Helper()
	lockCode, _ := harness.callAPI(http.MethodPut, "/api/v1/files/"+fileID+"/lock", ownerTok, map[string]bool{"enabled": true})
	if lockCode != http.StatusOK {
		testObj.Fatalf("lock file failed: %d", lockCode)
	}
	dropDowngrade := readUntilMessageType(testObj, aliceCollab, "collab:drop")
	if !dropDowngrade.IsDowngradedToRO {
		testObj.Fatalf("locking file by Owner must send collab:drop with downgradeToReadOnly=true to Alice: %+v", dropDowngrade)
	}
	if err := aliceCollab.WriteMaskedClientJSON(map[string]any{
		"type": "collab:op", "opKind": "cell.set", "payload": map[string]string{"cell": "B2", "val": "denied"},
	}); err != nil {
		testObj.Fatalf("alice write op after downgrade failed: %v", err)
	}
	rejectedMsg := readUntilMessageType(testObj, aliceCollab, "collab:rejected")
	if rejectedMsg.Reason == "" {
		testObj.Fatalf("expected collab:rejected when downgraded peer attempts write")
	}
	harness.callAPI(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+aliceID, ownerTok, nil)
	dropKick := readUntilMessageType(testObj, aliceCollab, "collab:drop")
	if dropKick.IsDowngradedToRO {
		testObj.Fatalf("removing Alice from room must send terminal collab:drop (downgradeToReadOnly=false): %+v", dropKick)
	}
}

func readUntilMessageType(testObj *testing.T, conn *realtime.WSConn, targetType string) realtime.CollabWireMessage {
	testObj.Helper()
	for attempt := 0; attempt < 12; attempt++ {
		var msg realtime.CollabWireMessage
		if err := conn.ReadJSON(&msg); err != nil {
			testObj.Fatalf("waiting for %s failed: %v", targetType, err)
		}
		if msg.Type == targetType {
			return msg
		}
	}
	testObj.Fatalf("did not receive %s within 12 frames", targetType)
	return realtime.CollabWireMessage{}
}
