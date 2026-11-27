package httpapi_test

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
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
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

const STAGE_D2_SCHEMA = "stage_d2_it"

type d2TestHarness struct {
	testObj *testing.T
	pool    *pgxpool.Pool
	httpSrv *httptest.Server
}

func setupStageD2Harness(testObj *testing.T) *d2TestHarness {
	testObj.Helper()
	pool, scopedDSN := openIsolatedStageD2Pool(testObj)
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
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, vfsSvc)
	ts := httptest.NewServer(apiSrv.Handler())

	testObj.Cleanup(func() {
		ts.Close()
		if _, cleanErr := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+STAGE_D2_SCHEMA+" CASCADE"); cleanErr != nil {
			testObj.Logf("cleanup warning: %v", cleanErr)
		}
		pool.Close()
	})
	return &d2TestHarness{testObj: testObj, pool: pool, httpSrv: ts}
}

func openIsolatedStageD2Pool(testObj *testing.T) (*pgxpool.Pool, string) {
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
	resetSQL := fmt.Sprintf("DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s;", STAGE_D2_SCHEMA, STAGE_D2_SCHEMA)
	if _, err := adminPool.Exec(ctx, resetSQL); err != nil {
		adminPool.Close()
		testObj.Fatalf("reset schema failed: %v", err)
	}
	adminPool.Close()

	scopedDSN := baseDSN + "&search_path=" + STAGE_D2_SCHEMA + ",public"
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

func (harness *d2TestHarness) requestJSON(
	method string,
	path string,
	bearer string,
	extraHeaders map[string]string,
	body any,
) (int, rawEnvelope) {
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
	if _, isRawBytes := body.([]byte); !isRawBytes && body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for hdrKey, hdrVal := range extraHeaders {
		req.Header.Set(hdrKey, hdrVal)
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

func encodePayloadBytes(body any) ([]byte, error) {
	if rawSlice, isSlice := body.([]byte); isSlice {
		return rawSlice, nil
	}
	return marshalJSONBytes(body)
}

func marshalJSONBytes(body any) ([]byte, error) {
	var buf bytes.Buffer
	err := encodeToBuffer(&buf, body)
	return buf.Bytes(), err
}

func TestStageD2VFSClosureSectionsDualACLAndMetadata(testObj *testing.T) {
	harness := setupStageD2Harness(testObj)
	ownerToken, aliceToken, bobToken, aliceID, bobID := bootstrapStageD2Users(testObj, harness)

	myFolderID, subFolderID, uploadedFile := verifyChunkUploadConflictsAndTrashRestore(testObj, harness, ownerToken)
	verifyPersonalDualACLAndSharedCollapse(testObj, harness, ownerToken, aliceToken, bobToken, aliceID, bobID, myFolderID, subFolderID, uploadedFile.ID)
	verifyRoomDominanceOverSingleFileLink(testObj, harness, ownerToken, aliceToken, aliceID)
	verifyLinksRevocationRotationAndPartitions(testObj, harness, ownerToken, aliceToken, uploadedFile.ID)
	verifyCascadeMetadataAndTypedValues(testObj, harness, ownerToken, subFolderID)
}

func bootstrapStageD2Users(testObj *testing.T, harness *d2TestHarness) (string, string, string, string, string) {
	testObj.Helper()
	_, setupEnv := harness.requestJSON(http.MethodPost, "/api/v1/portal/setup", "", nil, auth.WizardSetupInput{
		Email: "owner@d2.local", DisplayName: "Owner D2", Password: "OwnerPass#2026", PortalTitle: "D2 Space",
	})
	ownerToken := decodeData[auth.LoginResult](testObj, setupEnv).AccessToken

	_, aliceCreate := harness.requestJSON(http.MethodPost, "/api/v1/people", ownerToken, nil, auth.CreateMemberInput{
		Email: "alice@d2.local", DisplayName: "Alice Editor", Password: "AlicePass#2026", PortalType: "user",
	})
	aliceID := decodeData[auth.UserProfile](testObj, aliceCreate).ID
	_, bobCreate := harness.requestJSON(http.MethodPost, "/api/v1/people", ownerToken, nil, auth.CreateMemberInput{
		Email: "bob@d2.local", DisplayName: "Bob Viewer", Password: "BobPass#2026", PortalType: "user",
	})
	bobID := decodeData[auth.UserProfile](testObj, bobCreate).ID

	_, aliceLogin := harness.requestJSON(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: "alice@d2.local", Password: "AlicePass#2026",
	})
	_, bobLogin := harness.requestJSON(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: "bob@d2.local", Password: "BobPass#2026",
	})
	return ownerToken, decodeData[auth.LoginResult](testObj, aliceLogin).AccessToken, decodeData[auth.LoginResult](testObj, bobLogin).AccessToken, aliceID, bobID
}

func verifyChunkUploadConflictsAndTrashRestore(testObj *testing.T, harness *d2TestHarness, ownerToken string) (string, string, vfs.FileEntry) {
	testObj.Helper()
	_, myEnv := harness.requestJSON(http.MethodGet, "/api/v1/sections/@my", ownerToken, nil, nil)
	myListing := decodeData[vfs.FolderListing](testObj, myEnv)
	myRootID := myListing.CurrentFolder.ID

	_, subEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerToken, nil, map[string]string{
		"title": "Architecture Specs", "description": "Core design docs",
	})
	subFolder := decodeData[vfs.FolderEntry](testObj, subEnv)

	content := []byte("chunk-one-payload|chunk-two-payload-verified")
	_, initEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+subFolder.ID+"/upload-sessions", ownerToken, nil, map[string]any{
		"fileName": "Spec.docx", "totalSizeBytes": len(content), "conflictStrategy": "duplicate",
	})
	sess := decodeData[storage.ChunkSessionMeta](testObj, initEnv)
	harness.requestJSON(http.MethodPatch, "/api/v1/uploads/"+sess.SessionID+"?offset=0", ownerToken, nil, content[:18])
	harness.requestJSON(http.MethodPatch, "/api/v1/uploads/"+sess.SessionID+"?offset=18", ownerToken, nil, content[18:])
	compCode, compEnv := harness.requestJSON(http.MethodPost, "/api/v1/uploads/"+sess.SessionID+"/complete", ownerToken, nil, nil)
	if compCode != http.StatusCreated {
		testObj.Fatalf("complete chunk upload failed: %d", compCode)
	}
	firstFile := decodeData[vfs.FileEntry](testObj, compEnv)
	verifyConflictStrategiesAndTrash(testObj, harness, ownerToken, subFolder.ID, firstFile.ID)
	return myRootID, subFolder.ID, firstFile
}

func verifyConflictStrategiesAndTrash(testObj *testing.T, harness *d2TestHarness, ownerToken string, subFolderID string, firstFileID string) {
	testObj.Helper()
	_, skipEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+subFolderID+"/documents", ownerToken, nil, map[string]string{
		"fileName": "Spec.docx", "conflictStrategy": "skip",
	})
	skipped := decodeData[vfs.FileEntry](testObj, skipEnv)
	if !skipped.IsSkipped || skipped.ID != firstFileID {
		testObj.Fatalf("expected skip conflict strategy to return existing file: %+v", skipped)
	}
	_, dupEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+subFolderID+"/documents", ownerToken, nil, map[string]string{
		"fileName": "Spec.docx", "conflictStrategy": "duplicate",
	})
	dupFile := decodeData[vfs.FileEntry](testObj, dupEnv)
	if dupFile.Title != "Spec (2).docx" {
		testObj.Fatalf("expected duplicate name 'Spec (2).docx', got %q", dupFile.Title)
	}
	_, overEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+subFolderID+"/documents", ownerToken, nil, map[string]string{
		"fileName": "Spec.docx", "conflictStrategy": "overwrite",
	})
	overFile := decodeData[vfs.FileEntry](testObj, overEnv)
	if overFile.CurrentVersion != 2 || overFile.VersionGroup != 2 {
		testObj.Fatalf("expected overwrite to create version 2, got %+v", overFile)
	}
	harness.requestJSON(http.MethodDelete, "/api/v1/files/"+dupFile.ID, ownerToken, nil, nil)
	_, trashEnv := harness.requestJSON(http.MethodGet, "/api/v1/sections/@trash", ownerToken, nil, nil)
	trashList := decodeData[vfs.FolderListing](testObj, trashEnv)
	if len(trashList.Files) != 1 || trashList.Files[0].ID != dupFile.ID {
		testObj.Fatalf("deleted personal file must enter @trash: %+v", trashList.Files)
	}
	_, restEnv := harness.requestJSON(http.MethodPost, "/api/v1/files/"+dupFile.ID+"/restore", ownerToken, nil, nil)
	restored := decodeData[vfs.FileEntry](testObj, restEnv)
	if restored.FolderID != subFolderID {
		testObj.Fatalf("expected origin in-place restore to %s, got %s", subFolderID, restored.FolderID)
	}
}

func verifyPersonalDualACLAndSharedCollapse(
	testObj *testing.T,
	harness *d2TestHarness,
	ownerToken string,
	aliceToken string,
	bobToken string,
	aliceID string,
	bobID string,
	myRootID string,
	subFolderID string,
	fileID string,
) {
	testObj.Helper()
	if myRootID == "" {
		testObj.Fatalf("expected non-empty myRootID")
	}
	harness.requestJSON(http.MethodPut, "/api/v1/acl/folder/"+subFolderID+"/subjects", ownerToken, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_EDITING),
	})
	harness.requestJSON(http.MethodPut, "/api/v1/acl/file/"+fileID+"/subjects", ownerToken, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_READ),
	})
	_, shareEnv := harness.requestJSON(http.MethodGet, "/api/v1/sections/@share", aliceToken, nil, nil)
	aliceShare := decodeData[vfs.FolderListing](testObj, shareEnv)
	if len(aliceShare.Folders) != 1 || len(aliceShare.Files) != 0 {
		testObj.Fatalf("@share must collapse nested shared child file when parent folder is already shared: folders=%d files=%d", len(aliceShare.Folders), len(aliceShare.Files))
	}
	_, subListEnv := harness.requestJSON(http.MethodGet, "/api/v1/folders/"+subFolderID, aliceToken, nil, nil)
	subList := decodeData[vfs.FolderListing](testObj, subListEnv)
	for _, item := range subList.Files {
		if item.ID == fileID && item.Capabilities.CanEditExisting {
			testObj.Fatalf("personal nearest-override rule violated: file-level READ must override parent folder EDITING")
		}
	}
	harness.requestJSON(http.MethodPut, "/api/v1/acl/folder/"+subFolderID+"/subjects", ownerToken, nil, map[string]string{
		"subjectType": "user", "subjectId": bobID, "shareRole": string(access.ROLE_READ),
	})
	harness.requestJSON(http.MethodPut, "/api/v1/acl/file/"+fileID+"/subjects", ownerToken, nil, map[string]string{
		"subjectType": "user", "subjectId": bobID, "shareRole": string(access.ROLE_RESTRICT),
	})
	bobCode := downloadStatus(testObj, harness, fileID, bobToken, nil)
	if bobCode != http.StatusForbidden {
		testObj.Fatalf("personal file-level RESTRICT must block Bob from downloading, got %d", bobCode)
	}
}

func verifyRoomDominanceOverSingleFileLink(
	testObj *testing.T,
	harness *d2TestHarness,
	ownerToken string,
	aliceToken string,
	aliceID string,
) {
	testObj.Helper()
	_, roomEnv := harness.requestJSON(http.MethodPost, "/api/v1/rooms", ownerToken, nil, vfs.CreateRoomBasicInput{
		Title: "Core Editing Room", RoomType: access.ROOM_EDITING,
	})
	room := decodeData[vfs.FolderEntry](testObj, roomEnv)

	harness.requestJSON(http.MethodPut, "/api/v1/acl/folder/"+room.ID+"/subjects", ownerToken, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_EDITING),
	})
	_, subEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+room.ID+"/subfolders", ownerToken, nil, map[string]string{
		"title": "Room Subfolder",
	})
	roomSub := decodeData[vfs.FolderEntry](testObj, subEnv)
	subACLCode, _ := harness.requestJSON(http.MethodPut, "/api/v1/acl/folder/"+roomSub.ID+"/subjects", ownerToken, nil, map[string]string{
		"subjectType": "user", "subjectId": aliceID, "shareRole": string(access.ROLE_READ),
	})
	if subACLCode != http.StatusBadRequest {
		testObj.Fatalf("room subfolder independent ACL must be rejected with 400, got %d", subACLCode)
	}
	_, docEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+room.ID+"/documents", ownerToken, nil, map[string]string{
		"fileName": "Contract.docx",
	})
	roomDoc := decodeData[vfs.FileEntry](testObj, docEnv)

	_, linkEnv := harness.requestJSON(http.MethodPut, "/api/v1/acl/file/"+roomDoc.ID+"/links", ownerToken, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_READ, IsDenyDownload: true,
	})
	roDenyLink := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv)

	anonDlCode := downloadStatus(testObj, harness, roomDoc.ID, "", map[string]string{"X-DocSpace-Link-Token": roDenyLink.LinkToken})
	if anonDlCode != http.StatusForbidden {
		testObj.Fatalf("anonymous visitor via denyDownload link must get 403 on download, got %d", anonDlCode)
	}
	aliceWithLinkDlCode := downloadStatus(testObj, harness, roomDoc.ID, aliceToken, map[string]string{"X-DocSpace-Link-Token": roDenyLink.LinkToken})
	if aliceWithLinkDlCode != http.StatusOK {
		testObj.Fatalf("room member Alice must NOT be downgraded by single-file read-only denyDownload link, got %d", aliceWithLinkDlCode)
	}
}

func verifyLinksRevocationRotationAndPartitions(
	testObj *testing.T,
	harness *d2TestHarness,
	ownerToken string,
	aliceToken string,
	personalFileID string,
) {
	testObj.Helper()
	_, pubEnv := harness.requestJSON(http.MethodPost, "/api/v1/rooms", ownerToken, nil, vfs.CreateRoomBasicInput{
		Title: "Public Press Kit", RoomType: access.ROOM_PUBLIC,
	})
	pubRoom := decodeData[vfs.FolderEntry](testObj, pubEnv)
	_, formsEnv := harness.requestJSON(http.MethodPost, "/api/v1/rooms", ownerToken, nil, vfs.CreateRoomBasicInput{
		Title: "HR Onboarding Forms", RoomType: access.ROOM_FILLING_FORMS,
	})
	formsRoom := decodeData[vfs.FolderEntry](testObj, formsEnv)
	_, aiEnv := harness.requestJSON(http.MethodPost, "/api/v1/rooms", ownerToken, nil, vfs.CreateRoomBasicInput{
		Title: "Research Copilot", RoomType: access.ROOM_AI,
	})
	aiRoom := decodeData[vfs.FolderEntry](testObj, aiEnv)
	if formsRoom.ID == "" || aiRoom.ID == "" {
		testObj.Fatalf("forms and AI rooms creation failed")
	}
	assertRoomSectionsPartitioned(testObj, harness, ownerToken, pubRoom.ID)
	assertPasswordNamedLinkAndPrimaryRevoke(testObj, harness, ownerToken, aliceToken, personalFileID)
}

func assertRoomSectionsPartitioned(testObj *testing.T, harness *d2TestHarness, ownerToken string, pubRoomID string) {
	testObj.Helper()
	_, stdRoomsEnv := harness.requestJSON(http.MethodGet, "/api/v1/sections/rooms", ownerToken, nil, nil)
	stdRooms := decodeData[vfs.FolderListing](testObj, stdRoomsEnv)
	for _, rm := range stdRooms.Folders {
		if rm.FolderType == string(access.ROOM_FILLING_FORMS) || rm.FolderType == string(access.ROOM_AI) {
			testObj.Fatalf("standard rooms section must exclude forms and AI rooms, found %s", rm.FolderType)
		}
	}
	_, formsSecEnv := harness.requestJSON(http.MethodGet, "/api/v1/sections/@forms", ownerToken, nil, nil)
	if len(decodeData[vfs.FolderListing](testObj, formsSecEnv).Folders) != 1 {
		testObj.Fatalf("expected exactly 1 room in @forms")
	}
	_, aiSecEnv := harness.requestJSON(http.MethodGet, "/api/v1/sections/@aiagents", ownerToken, nil, nil)
	if len(decodeData[vfs.FolderListing](testObj, aiSecEnv).Folders) != 1 {
		testObj.Fatalf("expected exactly 1 room in @aiagents")
	}
	_, revokePubEnv := harness.requestJSON(http.MethodPut, "/api/v1/acl/folder/"+pubRoomID+"/links", ownerToken, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_NONE,
	})
	rotated := decodeData[vfs.ExternalLinkRecord](testObj, revokePubEnv)
	if rotated.LinkToken == "" || rotated.ShareRole != access.ROLE_READ {
		testObj.Fatalf("PublicRoom revoking primary link must auto-rotate token and stay active READ: %+v", rotated)
	}
}

func assertPasswordNamedLinkAndPrimaryRevoke(
	testObj *testing.T,
	harness *d2TestHarness,
	ownerToken string,
	aliceToken string,
	fileID string,
) {
	testObj.Helper()
	harness.requestJSON(http.MethodPut, "/api/v1/acl/file/"+fileID+"/links", ownerToken, nil, vfs.UpsertLinkInput{
		IsPrimary: true, ShareRole: access.ROLE_NONE,
	})
	_, listLinksEnv := harness.requestJSON(http.MethodGet, "/api/v1/acl/file/"+fileID+"/links", ownerToken, nil, nil)
	var linksResp struct {
		IsPrimaryRevoked bool                     `json:"isPrimaryRevoked"`
		Links            []vfs.ExternalLinkRecord `json:"links"`
	}
	linksResp = decodeData[struct {
		IsPrimaryRevoked bool                     `json:"isPrimaryRevoked"`
		Links            []vfs.ExternalLinkRecord `json:"links"`
	}](testObj, listLinksEnv)
	if !linksResp.IsPrimaryRevoked || len(linksResp.Links) != 0 {
		testObj.Fatalf("expected primary_link_revoked=true and 0 active links: %+v", linksResp)
	}
	_, namedEnv := harness.requestJSON(http.MethodPut, "/api/v1/acl/file/"+fileID+"/links", ownerToken, nil, vfs.UpsertLinkInput{
		IsPrimary: false, ShareRole: access.ROLE_READ, Title: "Partner Protected Link", PlainPassword: "Secret#Link9",
	})
	namedLink := decodeData[vfs.ExternalLinkRecord](testObj, namedEnv)
	noPassCode := downloadStatus(testObj, harness, fileID, "", map[string]string{"X-DocSpace-Link-Token": namedLink.LinkToken})
	if noPassCode != http.StatusForbidden {
		testObj.Fatalf("password-protected link without password token must get 403, got %d", noPassCode)
	}
	_, verifyEnv := harness.requestJSON(http.MethodPost, "/api/v1/acl/links/verify-password", "", nil, map[string]string{
		"linkToken": namedLink.LinkToken, "password": "Secret#Link9",
	})
	passTokMap := decodeData[map[string]string](testObj, verifyEnv)
	withPassCode := downloadStatus(testObj, harness, fileID, aliceToken, map[string]string{
		"X-DocSpace-Link-Token":          namedLink.LinkToken,
		"X-DocSpace-Link-Password-Token": passTokMap["linkPasswordToken"],
	})
	if withPassCode != http.StatusOK {
		testObj.Fatalf("download with valid linkPasswordToken must return 200, got %d", withPassCode)
	}
}

func verifyCascadeMetadataAndTypedValues(testObj *testing.T, harness *d2TestHarness, ownerToken string, folderID string) {
	testObj.Helper()
	_, tplEnv := harness.requestJSON(http.MethodPost, "/api/v1/metadata/templates", ownerToken, nil, vfs.CreateMetadataTemplateInput{
		Name: "Legal Contract Metadata",
		Fields: []vfs.MetadataFieldDef{
			{Name: "Counterparty", FieldType: "string"},
			{Name: "AmountUSD", FieldType: "number"},
			{Name: "EffectiveDate", FieldType: "date"},
			{Name: "RiskLevel", FieldType: "single_choice", Options: []vfs.MetadataFieldOption{{ID: "low", Label: "Low"}, {ID: "high", Label: "High"}}},
		},
	})
	tpl := decodeData[vfs.MetadataTemplateDef](testObj, tplEnv)

	bindCode, _ := harness.requestJSON(http.MethodPut, "/api/v1/metadata/folder/"+folderID+"/bind", ownerToken, nil, vfs.BindMetadataInput{
		TemplateID: tpl.ID, IsCascade: true, CascadeConflict: "overwrite",
	})
	if bindCode != http.StatusOK {
		testObj.Fatalf("bind cascade metadata failed: %d", bindCode)
	}
	_, newDocEnv := harness.requestJSON(http.MethodPost, "/api/v1/folders/"+folderID+"/documents", ownerToken, nil, map[string]string{
		"fileName": "AutoInherited.docx",
	})
	newDoc := decodeData[vfs.FileEntry](testObj, newDocEnv)

	valCode, _ := harness.requestJSON(http.MethodPut, "/api/v1/metadata/file/"+newDoc.ID+"/values", ownerToken, nil, map[string]any{
		"values": []vfs.MetadataValueInput{
			{FieldID: tpl.Fields[0].ID, RawValue: "Acme Corp"},
			{FieldID: tpl.Fields[1].ID, RawValue: "125000.5"},
			{FieldID: tpl.Fields[2].ID, RawValue: time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)},
			{FieldID: tpl.Fields[3].ID, OptionIDs: []string{"high"}},
		},
	})
	if valCode != http.StatusOK {
		testObj.Fatalf("set typed metadata values on auto-inherited file failed: %d", valCode)
	}
	_, readMetaEnv := harness.requestJSON(http.MethodGet, "/api/v1/metadata/file/"+newDoc.ID, ownerToken, nil, nil)
	bundles := decodeData[[]vfs.EntryMetadataBundle](testObj, readMetaEnv)
	if len(bundles) != 1 || !bundles[0].IsCascade || bundles[0].Values[tpl.Fields[0].ID] != "Acme Corp" {
		testObj.Fatalf("unexpected inherited metadata bundle: %+v", bundles)
	}
}

func downloadStatus(testObj *testing.T, harness *d2TestHarness, fileID string, bearer string, headers map[string]string) int {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/files/"+fileID+"/download", nil)
	if err != nil {
		testObj.Fatalf("build download request failed: %v", err)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for k, val := range headers {
		req.Header.Set(k, val)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		testObj.Fatalf("execute download request failed: %v", err)
	}
	closeRespBody(testObj, resp.Body)
	return resp.StatusCode
}
