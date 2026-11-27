package httpapi_test

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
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
	"weboffice/docspace-server/internal/webhooks"
)

func setupStageR6HarnessWithSchema(testObj *testing.T, schemaName string) (*r5TestHarness, string) {
	testObj.Helper()
	pool, scopedDSN := openCustomTestSchemaPool(testObj, schemaName)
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
	wsHub := realtime.NewWorkspaceHub(pool, vfsSvc)
	collabHub := realtime.NewCollabHub(pool, vfsSvc)
	webhookSvc := webhooks.NewService(pool, true)
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, vfsSvc, httpapi.ServerDeps{
		BlobStore: blobStore, OpRunner: runner, WorkspaceHub: wsHub, CollabHub: collabHub, WebhookSvc: webhookSvc,
	})
	ts := httptest.NewServer(apiSrv.Handler())
	registerCustomSchemaCleanup(testObj, schemaName, ts, runner, collabHub, wsHub, pool)
	harness := &r5TestHarness{testObj: testObj, pool: pool, httpSrv: ts, webhookSvc: webhookSvc}
	_, setupEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/portal/setup", "", nil, auth.WizardSetupInput{
		Email: "owner@r6.local", DisplayName: "Owner R6", Password: "OwnerPass#2026", PortalTitle: "R6 Suite",
	})
	ownerTok := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken
	return harness, ownerTok
}

func openCustomTestSchemaPool(testObj *testing.T, schemaName string) (*pgxpool.Pool, string) {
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
	resetSQL := fmt.Sprintf("DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s;", schemaName, schemaName)
	if _, err := adminPool.Exec(ctx, resetSQL); err != nil {
		adminPool.Close()
		testObj.Fatalf("reset schema %s failed: %v", schemaName, err)
	}
	adminPool.Close()
	scopedDSN := baseDSN + "&search_path=" + schemaName + ",public"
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

func registerCustomSchemaCleanup(
	testObj *testing.T,
	schemaName string,
	ts *httptest.Server,
	runner *vfs.AsyncTaskRunner,
	collabHub *realtime.CollabHub,
	wsHub *realtime.WorkspaceHub,
	pool *pgxpool.Pool,
) {
	testObj.Cleanup(func() {
		ts.Close()
		runner.Shutdown()
		collabHub.Shutdown()
		wsHub.Shutdown()
		if _, cleanErr := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+schemaName+" CASCADE"); cleanErr != nil {
			testObj.Logf("cleanup warning: %v", cleanErr)
		}
		pool.Close()
	})
}

func createR6MemberAndLogin(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	email string,
	portalType access.PortalUserType,
) (auth.UserProfile, string) {
	testObj.Helper()
	code, env := harness.reqWithHeaders(http.MethodPost, "/api/v1/people", ownerTok, nil, auth.CreateMemberInput{
		Account: email, Email: email, DisplayName: email, Password: "MemberPass#2026", PortalType: portalType,
	})
	if code != http.StatusCreated {
		testObj.Fatalf("create member %s failed: %d %+v", email, code, env.Error)
	}
	prof := decodeData[auth.UserProfile](testObj, env)
	_, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: email, Password: "MemberPass#2026",
	})
	return prof, decodeData[auth.LoginResult](testObj, loginEnv).AccessToken
}

func TestStageR6VFSArchiveLocksCloneAndMerge(testObj *testing.T) {
	harness, ownerTok := setupStageR6HarnessWithSchema(testObj, "stage_r6_vfs_it")
	userA, tokA := createR6MemberAndLogin(testObj, harness, ownerTok, "alice@r6.local", access.PORTAL_ROOM_ADMIN)
	userB, tokB := createR6MemberAndLogin(testObj, harness, ownerTok, "bob@r6.local", access.PORTAL_USER)

	verifyR6ArchiveZipBlobTamperGuard(testObj, harness, ownerTok, tokB)
	verifyR6VDRSequentialRolesAndAutoSealLock(testObj, harness, ownerTok, userA.ID, tokA, userB.ID, tokB)
	verifyR6RoomCloneDenyDownloadAndAIKnowledge(testObj, harness, ownerTok, userA.ID, tokA)
	verifyR6ParentChildDeleteFolderLockAndMerge(testObj, harness, ownerTok, userB.ID, tokB)
	verifyR6SearchPathsRecentByLinkAndRenameGuards(testObj, harness, ownerTok, userB.ID, tokB)
	verifyR6AutosaveCoalescePurgesCollabOps(testObj, harness, ownerTok)
}

func verifyR6ArchiveZipBlobTamperGuard(testObj *testing.T, harness *r5TestHarness, ownerTok string, otherTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	ownerSecretFile := harness.uploadRawBytes(myRootID, "owner-secret.txt", ownerTok, []byte("top-secret-owner-data"))

	var secretBlobKey string
	if err := harness.pool.QueryRow(context.Background(), "SELECT blob_key FROM files WHERE id = $1::uuid", ownerSecretFile.ID).Scan(&secretBlobKey); err != nil {
		testObj.Fatalf("query secret blob_key failed: %v", err)
	}
	_, otherMyEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", otherTok, nil, nil)
	otherRootID := decodeData[vfs.FolderListing](testObj, otherMyEnv).CurrentFolder.ID
	otherFile := harness.uploadRawBytes(otherRootID, "benign.txt", otherTok, []byte("benign"))

	subCode, opEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", otherTok, nil, vfs.SubmitBulkOpInput{
		OpType: "archive_zip", FileIDs: []string{otherFile.ID},
	})
	if subCode != http.StatusAccepted {
		testObj.Fatalf("expected archive_zip op accepted (202), got %d", subCode)
	}
	doneOp := harness.waitOpDone(otherTok, decodeData[vfs.AsyncOperationRecord](testObj, opEnv).ID)
	if doneOp.Status != "completed" || doneOp.ResultURL == "" {
		testObj.Fatalf("archive_zip failed: %+v", doneOp)
	}
	if okStatus := downloadRawStatus(testObj, harness, doneOp.ResultURL, otherTok, nil); okStatus != http.StatusOK {
		testObj.Fatalf("expected bound archive download 200, got %d", okStatus)
	}
	tamperPath := fmt.Sprintf("/api/v1/ops/%s/download?blob=%s", doneOp.ID, secretBlobKey)
	if tamperCode := downloadRawStatus(testObj, harness, tamperPath, otherTok, nil); tamperCode != http.StatusForbidden {
		testObj.Fatalf("expected 403 Forbidden when tampering ?blob= parameter, got %d", tamperCode)
	}
}

func verifyR6VDRSequentialRolesAndAutoSealLock(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	uidA string,
	tokA string,
	uidB string,
	tokB string,
) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "VDR Deal Room", RoomType: access.ROOM_VDR,
	})
	roomID := decodeData[vfs.FolderEntry](testObj, roomEnv).ID
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidA, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidB, "shareRole": string(access.ROLE_FILL_FORMS),
	})
	vdrDoc := harness.uploadRawBytes(roomID, "nda-contract.pdf", ownerTok, []byte("%PDF-1.4\nvdr-nda"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+vdrDoc.ID+"/roles", ownerTok, nil, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{
			{RoleName: "PartyA", UserID: uidA, SequenceNum: 1},
			{RoleName: "PartyB", UserID: uidB, SequenceNum: 2},
		},
	})
	assertR6VDRTurnEnforcementAndSeal(testObj, harness, vdrDoc.ID, tokA, tokB)
}

func assertR6VDRTurnEnforcementAndSeal(testObj *testing.T, harness *r5TestHarness, fileID string, tokA string, tokB string) {
	testObj.Helper()
	_, openB := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/open", tokB, nil, nil)
	if decodeData[realtime.EditorOpenConfig](testObj, openB).Mode != "view" {
		testObj.Fatalf("out-of-turn VDR signer B must be downgraded to view mode")
	}
	if cbB, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/callback", tokB, nil, map[string]any{
		"status": vfs.CALLBACK_STATUS_FORCESAVE, "contentText": "early-write",
	}); cbB != http.StatusForbidden {
		testObj.Fatalf("out-of-turn VDR signer B callback save must return 403, got %d", cbB)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+fileID+"/roles/PartyA", tokA, nil, map[string]string{"action": "submit"})
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+fileID+"/roles/PartyB", tokB, nil, map[string]string{"action": "submit"})

	_, afterOpen := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/open", tokB, nil, nil)
	cfgAfter := decodeData[realtime.EditorOpenConfig](testObj, afterOpen)
	if cfgAfter.VersionGroup < 2 || !cfgAfter.IsLockedByOther || cfgAfter.Mode != "view" {
		testObj.Fatalf("completed VDR workflow must bump versionGroup and lock file read-only: %+v", cfgAfter)
	}
}

func verifyR6RoomCloneDenyDownloadAndAIKnowledge(testObj *testing.T, harness *r5TestHarness, ownerTok string, uidA string, tokA string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "Protected Room", RoomType: access.ROOM_CUSTOM,
	})
	roomID := decodeData[vfs.FolderEntry](testObj, roomEnv).ID
	denyTrue := true
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+roomID, ownerTok, nil, vfs.UpdateRoomInput{
		Title: "Protected Room", LogoColor: "ef4444", IsDenyDownload: &denyTrue,
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidA, "shareRole": string(access.ROLE_EDITING),
	})
	if cCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/clone", tokA, nil, map[string]any{"title": "Stolen Clone"}); cCode != http.StatusForbidden {
		testObj.Fatalf("non-manager must be blocked (403) from cloning deny-download room, got %d", cCode)
	}
	verifyR6AIRoomKnowledgeClone(testObj, harness, ownerTok)
}

func verifyR6AIRoomKnowledgeClone(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, aiEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "AI Research Room", RoomType: access.ROOM_AI,
	})
	aiRoomID := decodeData[vfs.FolderEntry](testObj, aiEnv).ID
	harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+aiRoomID+"/agent-config", ownerTok, nil, map[string]any{
		"systemPrompt": "Expert Legal Assistant", "temperature": 0.4,
	})
	_, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+aiRoomID, ownerTok, nil, nil)
	var kbFolderID string
	for _, sub := range decodeData[vfs.FolderListing](testObj, listEnv).Folders {
		if sub.FolderType == "ai_knowledge" {
			kbFolderID = sub.ID
		}
	}
	harness.uploadRawBytes(kbFolderID, "playbook.txt", ownerTok, []byte("clause-library"))
	_, clonedEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+aiRoomID+"/clone", ownerTok, nil, map[string]any{"title": "Cloned AI Room"})
	clonedRoom := decodeData[vfs.FolderEntry](testObj, clonedEnv)
	if clonedRoom.FilesCount == 0 && clonedRoom.UsedBytes == 0 {
		testObj.Fatalf("expected cloned AI room to copy Knowledge documents and usage bytes")
	}
}

func verifyR6ParentChildDeleteFolderLockAndMerge(testObj *testing.T, harness *r5TestHarness, ownerTok string, uidB string, tokB string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, dirEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]string{"title": "MixParent"})
	parentDir := decodeData[vfs.FolderEntry](testObj, dirEnv)
	childDoc := harness.uploadRawBytes(parentDir.ID, "keep-in-trash.txt", ownerTok, []byte("precious"))

	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+parentDir.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidB, "shareRole": string(access.ROLE_EDITING),
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+childDoc.ID+"/lock", tokB, nil, map[string]bool{"enabled": true})
	if delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/folders/"+parentDir.ID, ownerTok, nil, nil); delCode != http.StatusConflict {
		testObj.Fatalf("deleting folder with file locked by another user must return 409 Conflict, got %d", delCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+childDoc.ID+"/lock", ownerTok, nil, map[string]bool{"enabled": false})

	_, delOp := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", ownerTok, nil, vfs.SubmitBulkOpInput{
		OpType: "delete", FileIDs: []string{parentDir.ID, childDoc.ID},
	})
	if harness.waitOpDone(ownerTok, decodeData[vfs.AsyncOperationRecord](testObj, delOp).ID).Status != "completed" {
		testObj.Fatalf("mixed parent+child delete failed")
	}
	var stillExists bool
	if err := harness.pool.QueryRow(context.Background(), "SELECT EXISTS (SELECT 1 FROM files WHERE id = $1::uuid AND root_folder_type = 'trash_root')", childDoc.ID).Scan(&stillExists); err != nil || !stillExists {
		testObj.Fatalf("child file must remain in trash_root and never be hard-deleted in mixed batch")
	}
	verifyR6RestrictCopyFilterAndFolderMerge(testObj, harness, ownerTok, myRootID, uidB, tokB)
}

func verifyR6RestrictCopyFilterAndFolderMerge(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	ownerMyRoot string,
	uidB string,
	tokB string,
) {
	testObj.Helper()
	_, srcEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+ownerMyRoot+"/subfolders", ownerTok, nil, map[string]string{"title": "MergePkg"})
	srcPkg := decodeData[vfs.FolderEntry](testObj, srcEnv)
	harness.uploadRawBytes(srcPkg.ID, "open.txt", ownerTok, []byte("visible"))
	restricted := harness.uploadRawBytes(srcPkg.ID, "classified.txt", ownerTok, []byte("hidden"))

	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+srcPkg.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidB, "shareRole": string(access.ROLE_READ),
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+restricted.ID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidB, "shareRole": string(access.ROLE_RESTRICT),
	})

	_, bMyEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", tokB, nil, nil)
	bRootID := decodeData[vfs.FolderListing](testObj, bMyEnv).CurrentFolder.ID
	_, existEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+bRootID+"/subfolders", tokB, nil, map[string]string{"title": "MergePkg"})
	existingPkg := decodeData[vfs.FolderEntry](testObj, existEnv)

	_, cpOp := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", tokB, nil, vfs.SubmitBulkOpInput{
		OpType: "copy", FileIDs: []string{srcPkg.ID}, TargetFolderID: bRootID, ConflictStrategy: "overwrite",
	})
	if rec := harness.waitOpDone(tokB, decodeData[vfs.AsyncOperationRecord](testObj, cpOp).ID); rec.Status != "completed" {
		testObj.Fatalf("copy folder overwrite merge failed: %s", rec.ErrorText)
	}
	_, mergedList := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+existingPkg.ID, tokB, nil, nil)
	files := decodeData[vfs.FolderListing](testObj, mergedList).Files
	if len(files) != 1 || files[0].Title != "open.txt" {
		testObj.Fatalf("expected merged folder to contain only open.txt and skip ROLE_RESTRICT file, got %+v", files)
	}
}

func verifyR6SearchPathsRecentByLinkAndRenameGuards(testObj *testing.T, harness *r5TestHarness, ownerTok string, uidB string, tokB string) {
	testObj.Helper()
	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", ownerTok, nil, vfs.CreateRoomBasicInput{
		Title: "Engineering Hub", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)
	_, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+room.ID+"/subfolders", ownerTok, nil, map[string]string{"title": "Specs"})
	sub := decodeData[vfs.FolderEntry](testObj, subEnv)
	specDoc := harness.uploadRawBytes(sub.ID, "architecture-r6.txt", ownerTok, []byte("spec-v1"))

	_, searchEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/entries/search?q=architecture-r6&section=@rooms", ownerTok, nil, nil)
	foundFiles := decodeData[vfs.FolderListing](testObj, searchEnv).Files
	if len(foundFiles) == 0 || !strings.Contains(foundFiles[0].LocationPath, "Engineering Hub / Specs") {
		testObj.Fatalf("expected search result LocationPath 'Engineering Hub / Specs', got %+v", foundFiles)
	}
	assertR6RecentByLinkAndRoomRenameGuards(testObj, harness, ownerTok, room.ID, specDoc.ID, uidB, tokB)
}

func assertR6RecentByLinkAndRoomRenameGuards(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	roomID string,
	specDocID string,
	uidB string,
	tokB string,
) {
	testObj.Helper()
	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+specDocID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		IsPrimary: false, Title: "Temp Read Link", ShareRole: access.ROLE_READ,
	})
	extLink := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)
	downloadRawStatus(testObj, harness, "/api/v1/files/"+specDocID+"/download", tokB, map[string]string{"X-DocSpace-Link-Token": extLink.LinkToken})

	if openCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+specDocID+"/open", tokB, nil, nil); openCode != http.StatusOK {
		testObj.Fatalf("expected logged-in user to open recent_by_link file without header (200), got %d", openCode)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/acl/file/"+specDocID+"/links/"+extLink.ID, ownerTok, nil, nil)
	if afterDelCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+specDocID+"/open", tokB, nil, nil); afterDelCode != http.StatusForbidden {
		testObj.Fatalf("revoked recent_by_link must return 403 and purge stale tag, got %d", afterDelCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]string{
		"subjectType": "user", "subjectId": uidB, "shareRole": string(access.ROLE_CONTENT_CREATOR),
	})
	if renCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/folders/"+roomID, tokB, nil, map[string]string{"title": "Hijacked"}); renCode != http.StatusForbidden {
		testObj.Fatalf("content_creator must be blocked (403) from renaming room via F2, got %d", renCode)
	}
}

func verifyR6AutosaveCoalescePurgesCollabOps(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	doc := harness.uploadRawBytes(myRootID, "live-collab.txt", ownerTok, []byte("v1"))

	harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+doc.ID+"/callback", ownerTok, nil, map[string]any{
		"status": vfs.CALLBACK_STATUS_FORCESAVE, "comment": "autosave", "contentText": "v2-draft-1",
	})
	if _, err := harness.pool.Exec(context.Background(),
		"INSERT INTO collab_ops_log (file_id, base_version, seq_num, op_kind, payload_json) VALUES ($1::uuid, 2, 1, 'delta', '{}'::jsonb)",
		doc.ID,
	); err != nil {
		testObj.Fatalf("seed collab_ops_log failed: %v", err)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+doc.ID+"/callback", ownerTok, nil, map[string]any{
		"status": vfs.CALLBACK_STATUS_FORCESAVE, "comment": "autosave", "contentText": "v2-draft-coalesced",
	})
	var opsLeft int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM collab_ops_log WHERE file_id = $1::uuid AND base_version <= 2", doc.ID).Scan(&opsLeft); err != nil || opsLeft != 0 {
		testObj.Fatalf("expected coalesced autosave to purge stale collab_ops_log rows, remaining=%d err=%v", opsLeft, err)
	}
}

func TestStageR6GovernanceInvitesCSVAndEnterpriseSSO(testObj *testing.T) {
	harness, ownerTok := setupStageR6HarnessWithSchema(testObj, "stage_r6_gov_sso_it")
	_, roomAdminTok := createR6MemberAndLogin(testObj, harness, ownerTok, "radmin@r6.local", access.PORTAL_ROOM_ADMIN)
	_, regularUserTok := createR6MemberAndLogin(testObj, harness, ownerTok, "viewer@r6.local", access.PORTAL_USER)

	verifyR6ExternalShareAndMemberInvitePolicies(testObj, harness, ownerTok, roomAdminTok, regularUserTok)
	verifyR6CSVCompliantRandomPasswordsAndErrors(testObj, harness, ownerTok)
	verifyR6EnterpriseSSOAuthorizeCallbackExchange(testObj, harness, ownerTok)
}

func verifyR6ExternalShareAndMemberInvitePolicies(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	roomAdminTok string,
	regularUserTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	doc := harness.uploadRawBytes(myRootID, "policy-doc.txt", ownerTok, []byte("internal-only"))
	_, pubLinkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+doc.ID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		Title: "Old Public", ShareRole: access.ROLE_READ,
	})
	oldPubLink := decodeData[vfs.ExternalLinkRecord](testObj, pubLinkEnv)

	_, roomEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", roomAdminTok, nil, vfs.CreateRoomBasicInput{
		Title: "RA Room", RoomType: access.ROOM_EDITING,
	})
	raRoomID := decodeData[vfs.FolderEntry](testObj, roomEnv).ID
	_, raInviteEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+raRoomID+"/invite-link", roomAdminTok, nil, map[string]any{
		"shareRole": access.ROLE_EDITING, "maxUseCount": 5,
	})
	raInviteTok := decodeData[vfs.RoomInviteLinkRecord](testObj, raInviteEnv).LinkToken

	falseVal := false
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, auth.PortalSettingsPatch{
		IsExternalShareAllowed: &falseVal, IsMemberInvitationAllowed: &falseVal,
	})
	assertR6DisabledShareAndInviteBehaviors(testObj, harness, ownerTok, roomAdminTok, regularUserTok, doc.ID, oldPubLink.ID, raRoomID, raInviteTok)
}

func assertR6DisabledShareAndInviteBehaviors(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	roomAdminTok string,
	regularUserTok string,
	docID string,
	oldPubLinkID string,
	raRoomID string,
	raInviteTok string,
) {
	testObj.Helper()
	_, bannerEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/portal/public-banner", "", nil, nil)
	banner := decodeData[map[string]any](testObj, bannerEnv)
	if banner["allowExternalShare"] != false || banner["allowMemberInvitations"] != false {
		testObj.Fatalf("public-banner must expose allowExternalShare=false & allowMemberInvitations=false: %+v", banner)
	}
	if intCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docID+"/links", ownerTok, nil, vfs.UpsertLinkInput{
		Title: "Internal Member Link", IsInternal: true, ShareRole: access.ROLE_READ,
	}); intCode != http.StatusOK {
		testObj.Fatalf("isInternal=true link must be allowed even when allow_external_share=false, got %d", intCode)
	}
	if delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/acl/file/"+docID+"/links/"+oldPubLinkID, ownerTok, nil, nil); delCode != http.StatusOK {
		testObj.Fatalf("DeleteExternalLink must be allowed when allow_external_share=false, got %d", delCode)
	}
	if newInviteCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+raRoomID+"/invite-link", roomAdminTok, nil, map[string]any{"shareRole": "read"}); newInviteCode != http.StatusForbidden {
		testObj.Fatalf("room_admin creating room invite must be blocked (403) when allow_member_invitations=false, got %d", newInviteCode)
	}
	if accCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", regularUserTok, nil, map[string]string{"token": raInviteTok}); accCode != http.StatusForbidden {
		testObj.Fatalf("consuming non-admin room invite must be blocked (403) when allow_member_invitations=false, got %d", accCode)
	}
}

func verifyR6CSVCompliantRandomPasswordsAndErrors(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	minLen18 := 18
	reqTrue := true
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/portal/settings", ownerTok, nil, auth.PortalSettingsPatch{
		PasswordMinLen: &minLen18, ShouldRequireUpper: &reqTrue, ShouldRequireDigit: &reqTrue, ShouldRequireSymbol: &reqTrue,
	})
	csvBody := "username,displayName,email,portalType,password\n" +
		"csv_staff_1,Staff One,staff1@r6.local,room_admin,\n" +
		"bad_role_user,Bad Role,bad@r6.local,super_hacker,\n"
	code, csvEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/data-imports/csv-users", ownerTok, nil, map[string]string{
		"fileName": "r6_batch.csv", "csvText": csvBody,
	})
	if code != http.StatusCreated {
		testObj.Fatalf("CSV import failed: %d %+v", code, csvEnv.Error)
	}
	resMap := decodeData[map[string]any](testObj, csvEnv)
	creds, _ := resMap["credentials"].([]any)
	errs, _ := resMap["errors"].([]any)
	if len(creds) != 1 || len(errs) != 1 {
		testObj.Fatalf("expected 1 credential and 1 row error, got res=%+v", resMap)
	}
	firstCred, _ := creds[0].(map[string]any)
	genPwd, _ := firstCred["initialPassword"].(string)
	if len(genPwd) < 18 || genPwd == "DocSpace#2026" {
		testObj.Fatalf("expected compliant random password >=18 chars, got %q", genPwd)
	}
	if loginCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Account: "csv_staff_1", Password: genPwd,
	}); loginCode != http.StatusOK {
		testObj.Fatalf("imported CSV user failed to login with generated initialPassword: %d", loginCode)
	}
}

func newNoRedirectCookieClient(testObj *testing.T) *http.Client {
	testObj.Helper()
	cookieJar, err := cookiejar.New(nil)
	if err != nil {
		testObj.Fatalf("create cookiejar failed: %v", err)
	}
	return &http.Client{
		Jar: cookieJar,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func mintTestHS256OIDCTokenEnvelope(
	testObj *testing.T,
	issuerURL string,
	clientID string,
	clientSecret string,
	extraClaims map[string]any,
) string {
	testObj.Helper()
	headerSeg := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	nowUnix := time.Now().UTC().Unix()
	claims := map[string]any{
		"iss": issuerURL,
		"aud": clientID,
		"iat": nowUnix,
		"exp": nowUnix + 600,
		"sub": "sso-user-sub",
	}
	for claimKey, claimVal := range extraClaims {
		claims[claimKey] = claimVal
	}
	claimsBytes, err := json.Marshal(claims)
	if err != nil {
		testObj.Fatalf("marshal test OIDC claims failed: %v", err)
	}
	signingInput := headerSeg + "." + base64.RawURLEncoding.EncodeToString(claimsBytes)
	mac := hmac.New(sha256.New, []byte(clientSecret))
	mac.Write([]byte(signingInput))
	idToken := signingInput + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	envelopeBytes, envErr := json.Marshal(map[string]any{"access_token": "mock-tok", "id_token": idToken})
	if envErr != nil {
		testObj.Fatalf("marshal test OIDC envelope failed: %v", envErr)
	}
	return string(envelopeBytes)
}

func verifyR6EnterpriseSSOAuthorizeCallbackExchange(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	var issuerMu sync.Mutex
	var issuerURL string
	idpSrv := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/token" {
			issuerMu.Lock()
			currIss := issuerURL
			issuerMu.Unlock()
			bodyJSON := mintTestHS256OIDCTokenEnvelope(testObj, currIss, "docspace-web", "sso-signing-secret-2026", map[string]any{
				"email": "owner@r6.local", "email_verified": true,
			})
			writer.Header().Set("Content-Type", "application/json")
			if _, writeErr := writer.Write([]byte(bodyJSON)); writeErr != nil {
				return
			}
			return
		}
		writer.WriteHeader(http.StatusOK)
	}))
	defer idpSrv.Close()
	issuerMu.Lock()
	issuerURL = idpSrv.URL
	issuerMu.Unlock()

	harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "ldap", "displayName": "Corp LDAP", "issuerOrHost": "ldap://127.0.0.1:389",
	})
	_, oidcEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/auth-providers", ownerTok, nil, map[string]any{
		"protocol": "oidc", "displayName": "Okta OIDC", "issuerOrHost": idpSrv.URL,
		"clientIdOrBindDn": "docspace-web", "clientSecret": "sso-signing-secret-2026",
	})
	provID := decodeData[map[string]any](testObj, oidcEnv)["id"].(string)
	assertR6SSOFlowRedirectsAndExchange(testObj, harness, provID)
}

func assertR6SSOFlowRedirectsAndExchange(testObj *testing.T, harness *r5TestHarness, provID string) {
	testObj.Helper()
	_, pubEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/sso-providers", "", nil, nil)
	pubList := decodeData[[]map[string]string](testObj, pubEnv)
	if len(pubList) != 1 || pubList[0]["protocol"] != "oidc" {
		testObj.Fatalf("public sso-providers must filter out ldap and return only oidc/saml: %+v", pubList)
	}
	noRedirClient := newNoRedirectCookieClient(testObj)
	authResp, err := noRedirClient.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/authorize")
	if err != nil || authResp.StatusCode != http.StatusFound {
		testObj.Fatalf("expected 302 from /authorize, got err=%v resp=%+v", err, authResp)
	}
	closeRespBody(testObj, authResp.Body)
	locURL, _ := url.Parse(authResp.Header.Get("Location"))
	signedState := locURL.Query().Get("state")
	if locURL.Query().Get("client_id") != "docspace-web" || signedState == "" {
		testObj.Fatalf("authorize redirect missing client_id or state: %s", authResp.Header.Get("Location"))
	}
	cbResp, err := noRedirClient.Get(harness.httpSrv.URL + "/api/v1/auth/sso/" + provID + "/callback?code=valid-auth-code&state=" + url.QueryEscape(signedState))
	if err != nil || cbResp.StatusCode != http.StatusFound {
		testObj.Fatalf("expected 302 from /callback, got err=%v resp=%+v", err, cbResp)
	}
	closeRespBody(testObj, cbResp.Body)
	frontLoc, _ := url.Parse(cbResp.Header.Get("Location"))
	tsNum, _ := strconv.ParseInt(frontLoc.Query().Get("ssoTs"), 10, 64)
	exCode, exEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/sso-exchange", "", nil, map[string]any{
		"providerId": frontLoc.Query().Get("ssoProvider"), "account": frontLoc.Query().Get("ssoAccount"),
		"timestamp": tsNum, "signature": frontLoc.Query().Get("ssoSig"),
	})
	if exCode != http.StatusOK || decodeData[auth.LoginResult](testObj, exEnv).AccessToken == "" {
		testObj.Fatalf("SSO exchange failed: code=%d err=%+v", exCode, exEnv.Error)
	}
}
