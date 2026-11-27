package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/security"
)

const TEST_SCHEMA_NAME = "stage_d1_it"

type testHarness struct {
	testObj *testing.T
	pool    *pgxpool.Pool
	httpSrv *httptest.Server
}

type rawEnvelope struct {
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func setupIntegrationHarness(testObj *testing.T) *testHarness {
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
	resetSchemaSQL := fmt.Sprintf("DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s;", TEST_SCHEMA_NAME, TEST_SCHEMA_NAME)
	if _, err := adminPool.Exec(ctx, resetSchemaSQL); err != nil {
		adminPool.Close()
		testObj.Fatalf("reset isolated test schema failed: %v", err)
	}
	adminPool.Close()

	scopedDSN := baseDSN + "&search_path=" + TEST_SCHEMA_NAME + ",public"
	pool, err := db.OpenPool(ctx, scopedDSN, 12, 2)
	if err != nil {
		testObj.Fatalf("open scoped test pool failed: %v", err)
	}
	if err := db.RunMigrations(ctx, pool); err != nil {
		pool.Close()
		testObj.Fatalf("RunMigrations failed: %v", err)
	}
	cfg := buildTestServerConfig(scopedDSN)
	authSvc := auth.NewService(pool, cfg.JWTSecret, security.NewBruteForceLimiter())
	apiSrv := httpapi.NewServer(cfg, pool, authSvc, nil)
	ts := httptest.NewServer(apiSrv.Handler())

	testObj.Cleanup(func() {
		ts.Close()
		if _, cleanErr := pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+TEST_SCHEMA_NAME+" CASCADE"); cleanErr != nil {
			testObj.Logf("cleanup drop schema warning: %v", cleanErr)
		}
		pool.Close()
	})
	return &testHarness{testObj: testObj, pool: pool, httpSrv: ts}
}

func buildTestServerConfig(dsn string) config.ServerConfig {
	return config.ServerConfig{
		HTTPAddr:        "127.0.0.1:0",
		DatabaseURL:     dsn,
		JWTSecret:       "stage-d1-integration-jwt-secret-at-least-32-bytes-long",
		StorageRootDir:  "./data/test-blobs",
		ShutdownTimeout: 5 * time.Second,
		DBMaxConns:      12,
		DBMinConns:      2,
		CookieName:      "docspace_auth_token",
	}
}

func (harness *testHarness) callJSON(method string, path string, bearer string, body any) (int, rawEnvelope) {
	harness.testObj.Helper()
	var bodyReader io.Reader
	if body != nil {
		rawBytes, err := json.Marshal(body)
		if err != nil {
			harness.testObj.Fatalf("marshal request body failed: %v", err)
		}
		bodyReader = bytes.NewReader(rawBytes)
	}
	req, err := http.NewRequest(method, harness.httpSrv.URL+path, bodyReader)
	if err != nil {
		harness.testObj.Fatalf("create request %s %s failed: %v", method, path, err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		harness.testObj.Fatalf("execute request %s %s failed: %v", method, path, err)
	}
	defer closeRespBody(harness.testObj, resp.Body)

	var env rawEnvelope
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		harness.testObj.Fatalf("decode response %s %s failed: %v", method, path, err)
	}
	return resp.StatusCode, env
}

func closeRespBody(testObj *testing.T, body io.Closer) {
	testObj.Helper()
	if err := body.Close(); err != nil {
		testObj.Fatalf("close response body failed: %v", err)
	}
}

func decodeData[T any](testObj *testing.T, env rawEnvelope) T {
	testObj.Helper()
	var out T
	if err := json.Unmarshal(env.Data, &out); err != nil {
		testObj.Fatalf("unmarshal response data failed: %v (raw=%s)", err, string(env.Data))
	}
	return out
}

func TestStageD1FullPostgreSQL17EndToEnd(testObj *testing.T) {
	harness := setupIntegrationHarness(testObj)
	verifyAllCoreTablesMigrated(testObj, harness.pool)

	ownerLogin := verifyBootstrapAndWizardSetup(testObj, harness)
	verifyBruteForceProtection(testObj, harness)
	ownerToken := verifyTwoFactorSetupLoginAndBackupCode(testObj, harness, ownerLogin.AccessToken)
	ownerToken = verifySessionsAndGenerationInvalidation(testObj, harness, ownerToken)
	verifyInviteLinkQuotaSoftDowngrade(testObj, harness, ownerToken)
	guestID := verifyRoomAdminGuestIsolationAndSharing(testObj, harness, ownerToken)
	verifyGroupDualGuestGuard(testObj, harness, ownerToken, guestID)
	verifyScopedAPIKeysAndPublicGuard(testObj, harness, ownerToken)
}

func verifyAllCoreTablesMigrated(testObj *testing.T, pool *pgxpool.Pool) {
	testObj.Helper()
	var tableCount int
	const countSQL = `
SELECT COUNT(*) FROM information_schema.tables
WHERE table_schema = $1 AND table_type = 'BASE TABLE'`
	if err := pool.QueryRow(context.Background(), countSQL, TEST_SCHEMA_NAME).Scan(&tableCount); err != nil {
		testObj.Fatalf("count migrated tables failed: %v", err)
	}
	if tableCount != 47 {
		testObj.Fatalf("expected 46 domain tables + 1 schema_migrations = 47 tables, got %d", tableCount)
	}
}

func verifyBootstrapAndWizardSetup(testObj *testing.T, harness *testHarness) auth.LoginResult {
	testObj.Helper()
	statusCode, bootEnv := harness.callJSON(http.MethodGet, "/api/v1/portal/bootstrap", "", nil)
	if statusCode != http.StatusOK {
		testObj.Fatalf("bootstrap check status=%d", statusCode)
	}
	boot := decodeData[auth.BootstrapStatus](testObj, bootEnv)
	if boot.IsInitialized {
		testObj.Fatalf("fresh portal must report isInitialized=false")
	}
	statusCode, setupEnv := harness.callJSON(http.MethodPost, "/api/v1/portal/setup", "", auth.WizardSetupInput{
		Email:       "owner@docspace.local",
		DisplayName: "Portal Owner",
		Password:    "OwnerPass#2026",
		PortalTitle: "Enterprise DocSpace",
	})
	if statusCode != http.StatusCreated {
		testObj.Fatalf("wizard setup failed status=%d err=%+v", statusCode, setupEnv.Error)
	}
	loginRes := decodeData[auth.LoginResult](testObj, setupEnv)
	dupCode, _ := harness.callJSON(http.MethodPost, "/api/v1/portal/setup", "", auth.WizardSetupInput{
		Email: "second@docspace.local", DisplayName: "Dup", Password: "OwnerPass#2026",
	})
	if dupCode != http.StatusConflict {
		testObj.Fatalf("duplicate wizard setup must return 409, got %d", dupCode)
	}
	var bunchCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM bunch_roots").Scan(&bunchCount); err != nil {
		testObj.Fatalf("count bunch_roots failed: %v", err)
	}
	if bunchCount != 9 {
		testObj.Fatalf("expected 7 global roots + 2 owner personal roots = 9, got %d", bunchCount)
	}
	return loginRes
}

func verifyBruteForceProtection(testObj *testing.T, harness *testHarness) {
	testObj.Helper()
	for idx := 0; idx < 4; idx++ {
		code, _ := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
			Email: "owner@docspace.local", Password: "WrongPassword!",
		})
		if code != http.StatusUnauthorized {
			testObj.Fatalf("attempt #%d expected 401, got %d", idx+1, code)
		}
	}
	fifthCode, _ := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "owner@docspace.local", Password: "WrongPassword!",
	})
	if fifthCode != http.StatusTooManyRequests {
		testObj.Fatalf("5th failed attempt must trigger 429 brute-force lock, got %d", fifthCode)
	}
}

func verifyTwoFactorSetupLoginAndBackupCode(testObj *testing.T, harness *testHarness, ownerToken string) string {
	testObj.Helper()
	_, createEnv := harness.callJSON(http.MethodPost, "/api/v1/people", ownerToken, auth.CreateMemberInput{
		Email: "secadmin@docspace.local", DisplayName: "Security Admin", Password: "AdminPass#2026", PortalType: "admin",
	})
	secAdmin := decodeData[auth.UserProfile](testObj, createEnv)
	if secAdmin.ID == "" {
		testObj.Fatalf("create secadmin failed")
	}
	_, loginEnv := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "secadmin@docspace.local", Password: "AdminPass#2026",
	})
	adminToken := decodeData[auth.LoginResult](testObj, loginEnv).AccessToken

	_, tfaSetupEnv := harness.callJSON(http.MethodPost, "/api/v1/security/tfa/setup", adminToken, nil)
	setupBundle := decodeData[auth.TOTPSetupResponse](testObj, tfaSetupEnv)
	totpCode, err := security.ComputeTOTPCodeAt(setupBundle.SecretBase32, time.Now().UTC())
	if err != nil {
		testObj.Fatalf("compute TOTP failed: %v", err)
	}
	confirmStatus, _ := harness.callJSON(http.MethodPost, "/api/v1/security/tfa/confirm", adminToken, map[string]string{"code": totpCode})
	if confirmStatus != http.StatusOK {
		testObj.Fatalf("confirm TOTP failed: %d", confirmStatus)
	}
	verifyTFAChallengeAndBackupReplay(testObj, harness, setupBundle)
	return ownerToken
}

func verifyTFAChallengeAndBackupReplay(testObj *testing.T, harness *testHarness, setupBundle auth.TOTPSetupResponse) {
	testObj.Helper()
	_, step1Env := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "secadmin@docspace.local", Password: "AdminPass#2026",
	})
	step1 := decodeData[auth.LoginResult](testObj, step1Env)
	if !step1.ShouldRequireTFA || step1.AccessToken != "" || step1.TFAChallengeToken == "" {
		testObj.Fatalf("TFA enabled user must receive challenge only: %+v", step1)
	}
	backupCode := setupBundle.BackupCodes[0]
	step2Status, _ := harness.callJSON(http.MethodPost, "/api/v1/auth/login/tfa", "", auth.TFALoginInput{
		ChallengeToken: step1.TFAChallengeToken, Code: backupCode,
	})
	if step2Status != http.StatusOK {
		testObj.Fatalf("login with backup code must succeed, got %d", step2Status)
	}
	replayStatus, _ := harness.callJSON(http.MethodPost, "/api/v1/auth/login/tfa", "", auth.TFALoginInput{
		ChallengeToken: step1.TFAChallengeToken, Code: backupCode,
	})
	if replayStatus != http.StatusUnauthorized {
		testObj.Fatalf("reused backup code must fail with 401, got %d", replayStatus)
	}
}

func verifySessionsAndGenerationInvalidation(testObj *testing.T, harness *testHarness, firstOwnerToken string) string {
	testObj.Helper()
	_, createEnv := harness.callJSON(http.MethodPost, "/api/v1/people", firstOwnerToken, auth.CreateMemberInput{
		Email: "sessuser@docspace.local", DisplayName: "Session User", Password: "UserPass#2026", PortalType: "user",
	})
	sessUser := decodeData[auth.UserProfile](testObj, createEnv)

	_, dev1Env := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "sessuser@docspace.local", Password: "UserPass#2026",
	})
	dev1 := decodeData[auth.LoginResult](testObj, dev1Env)
	_, dev2Env := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "sessuser@docspace.local", Password: "UserPass#2026",
	})
	dev2 := decodeData[auth.LoginResult](testObj, dev2Env)

	kickCode, _ := harness.callJSON(http.MethodDelete, "/api/v1/security/sessions/"+dev1.SessionID, dev2.AccessToken, nil)
	if kickCode != http.StatusOK {
		testObj.Fatalf("single session kick failed: %d", kickCode)
	}
	meDev1Code, _ := harness.callJSON(http.MethodGet, "/api/v1/auth/me", dev1.AccessToken, nil)
	if meDev1Code != http.StatusUnauthorized {
		testObj.Fatalf("revoked device 1 must get 401, got %d", meDev1Code)
	}
	adminKickCode, _ := harness.callJSON(http.MethodPost, "/api/v1/security/sessions/revoke-user/"+sessUser.ID, firstOwnerToken, nil)
	if adminKickCode != http.StatusOK {
		testObj.Fatalf("admin revoke user sessions failed: %d", adminKickCode)
	}
	meDev2Code, _ := harness.callJSON(http.MethodGet, "/api/v1/auth/me", dev2.AccessToken, nil)
	if meDev2Code != http.StatusUnauthorized {
		testObj.Fatalf("user generation bump must invalidate device 2 immediately, got %d", meDev2Code)
	}
	return firstOwnerToken
}

func verifyInviteLinkQuotaSoftDowngrade(testObj *testing.T, harness *testHarness, ownerToken string) {
	testObj.Helper()
	maxSeats := 3
	patchCode, _ := harness.callJSON(http.MethodPatch, "/api/v1/portal/settings", ownerToken, auth.PortalSettingsPatch{
		MaxPaidSeats: &maxSeats,
	})
	if patchCode != http.StatusOK {
		testObj.Fatalf("update maxPaidSeats=3 failed: %d", patchCode)
	}
	_, linkEnv := harness.callJSON(http.MethodPost, "/api/v1/invitations/links", ownerToken, auth.CreateInviteLinkInput{
		TargetPortalType: "room_admin", MaxUseCount: 5, ExpiresInHours: 24,
	})
	inviteLink := decodeData[auth.PortalInvitationLink](testObj, linkEnv)

	_, reg1Env := harness.callJSON(http.MethodPost, "/api/v1/invitations/accept", "", auth.AcceptInviteInput{
		Token: inviteLink.Token, Email: "ra1@docspace.local", DisplayName: "Room Admin One", Password: "RaPassword#2026",
	})
	reg1 := decodeData[auth.LoginResult](testObj, reg1Env)
	if reg1.User.PortalType != "room_admin" || reg1.IsDowngradedToUsr {
		testObj.Fatalf("3rd paid seat should remain room_admin: %+v", reg1)
	}
	_, reg2Env := harness.callJSON(http.MethodPost, "/api/v1/invitations/accept", "", auth.AcceptInviteInput{
		Token: inviteLink.Token, Email: "ra2@docspace.local", DisplayName: "Downgraded User", Password: "RaPassword#2026",
	})
	reg2 := decodeData[auth.LoginResult](testObj, reg2Env)
	if reg2.User.PortalType != "user" || !reg2.IsDowngradedToUsr {
		testObj.Fatalf("when paid seats are full, invite registration must soft-downgrade to 'user': %+v", reg2)
	}
}

func verifyRoomAdminGuestIsolationAndSharing(testObj *testing.T, harness *testHarness, ownerToken string) string {
	testObj.Helper()
	maxSeats := 10
	harness.callJSON(http.MethodPatch, "/api/v1/portal/settings", ownerToken, auth.PortalSettingsPatch{MaxPaidSeats: &maxSeats})

	_, raBCreate := harness.callJSON(http.MethodPost, "/api/v1/people", ownerToken, auth.CreateMemberInput{
		Email: "rab@docspace.local", DisplayName: "Room Admin B", Password: "RaPassword#2026", PortalType: "room_admin",
	})
	raBProfile := decodeData[auth.UserProfile](testObj, raBCreate)
	if raBProfile.ID == "" {
		testObj.Fatalf("create Room Admin B failed")
	}

	_, raALogin := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "ra1@docspace.local", Password: "RaPassword#2026",
	})
	tokenRaA := decodeData[auth.LoginResult](testObj, raALogin).AccessToken
	_, raBLogin := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "rab@docspace.local", Password: "RaPassword#2026",
	})
	tokenRaB := decodeData[auth.LoginResult](testObj, raBLogin).AccessToken

	_, guestCreate := harness.callJSON(http.MethodPost, "/api/v1/people", tokenRaA, auth.CreateMemberInput{
		Email: "guest1@external.local", DisplayName: "External Guest", Password: "GuestPass#2026", PortalType: "guest",
	})
	guestProfile := decodeData[auth.UserProfile](testObj, guestCreate)
	assertGuestZeroPersonalRoots(testObj, harness.pool, guestProfile.ID)
	assertGuestIsolationAndApproval(testObj, harness, tokenRaA, tokenRaB, guestProfile.ID)
	return guestProfile.ID
}

func assertGuestZeroPersonalRoots(testObj *testing.T, pool *pgxpool.Pool, guestID string) {
	testObj.Helper()
	var rootCount int
	if err := pool.QueryRow(context.Background(),
		"SELECT COUNT(*) FROM folders WHERE owner_id = $1::uuid", guestID,
	).Scan(&rootCount); err != nil {
		testObj.Fatalf("count guest folders failed: %v", err)
	}
	if rootCount != 0 {
		testObj.Fatalf("guest account must NEVER have personal or trash root folders, got %d", rootCount)
	}
}

func assertGuestIsolationAndApproval(testObj *testing.T, harness *testHarness, tokenRaA string, tokenRaB string, guestID string) {
	testObj.Helper()
	_, listBBeforeEnv := harness.callJSON(http.MethodGet, "/api/v1/people", tokenRaB, nil)
	listBBefore := decodeData[[]auth.UserProfile](testObj, listBBeforeEnv)
	for _, person := range listBBefore {
		if person.ID == guestID {
			testObj.Fatalf("RoomAdmin B must NOT see Guest invited by RoomAdmin A before sharing")
		}
	}
	_, shareEnv := harness.callJSON(http.MethodPost, "/api/v1/people/guests/"+guestID+"/share-token", tokenRaA, nil)
	shareData := decodeData[map[string]string](testObj, shareEnv)

	approveCode, _ := harness.callJSON(http.MethodPost, "/api/v1/people/guests/approve-share", tokenRaB, map[string]string{
		"token": shareData["shareToken"],
	})
	if approveCode != http.StatusOK {
		testObj.Fatalf("RoomAdmin B approve guest share failed: %d", approveCode)
	}
	_, listBAfterEnv := harness.callJSON(http.MethodGet, "/api/v1/people", tokenRaB, nil)
	listBAfter := decodeData[[]auth.UserProfile](testObj, listBAfterEnv)
	hasGuestNow := false
	for _, person := range listBAfter {
		if person.ID == guestID {
			hasGuestNow = true
		}
	}
	if !hasGuestNow {
		testObj.Fatalf("RoomAdmin B must see Guest after approving guest share token")
	}
}

func verifyGroupDualGuestGuard(testObj *testing.T, harness *testHarness, ownerToken string, guestID string) {
	testObj.Helper()
	grpCode, grpEnv := harness.callJSON(http.MethodPost, "/api/v1/groups", ownerToken, auth.CreateGroupInput{
		Name: "R&D Department", Description: "Core Engineering",
	})
	if grpCode != http.StatusCreated {
		testObj.Fatalf("create group failed: %d", grpCode)
	}
	grp := decodeData[auth.GroupRecord](testObj, grpEnv)

	addGuestCode, _ := harness.callJSON(http.MethodPost, "/api/v1/groups/"+grp.ID+"/members", ownerToken, map[string]any{
		"memberIds": []string{guestID},
	})
	if addGuestCode != http.StatusBadRequest {
		testObj.Fatalf("service layer must reject adding guest to group with 400, got %d", addGuestCode)
	}
	var ownerID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE portal_type = 'owner'").Scan(&ownerID); err != nil {
		testObj.Fatalf("query owner id failed: %v", err)
	}
	_, dbTriggerErr := harness.pool.Exec(context.Background(),
		"INSERT INTO group_members (group_id, user_id, added_by) VALUES ($1::uuid, $2::uuid, $3::uuid)",
		grp.ID, guestID, ownerID,
	)
	if dbTriggerErr == nil {
		testObj.Fatalf("PostgreSQL trigger trg_forbid_guest_in_group must reject direct SQL insertion of guest into group_members")
	}
}

func verifyScopedAPIKeysAndPublicGuard(testObj *testing.T, harness *testHarness, ownerToken string) {
	testObj.Helper()
	_, guestLogin := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "guest1@external.local", Password: "GuestPass#2026",
	})
	guestToken := decodeData[auth.LoginResult](testObj, guestLogin).AccessToken
	guestKeyCode, _ := harness.callJSON(http.MethodPost, "/api/v1/keys", guestToken, auth.CreateAPIKeyInput{
		Name: "Guest Attempt", Scopes: []string{"files:read"},
	})
	if guestKeyCode != http.StatusForbidden {
		testObj.Fatalf("guest must be forbidden from creating API keys, got %d", guestKeyCode)
	}
	_, filesOnlyKeyEnv := harness.callJSON(http.MethodPost, "/api/v1/keys", ownerToken, auth.CreateAPIKeyInput{
		Name: "Files Reader", Scopes: []string{"files:read"},
	})
	filesOnlyKey := decodeData[auth.APIKeyCreatedResult](testObj, filesOnlyKeyEnv)

	selfDeniedCode, _ := harness.callJSON(http.MethodGet, "/api/v1/keys/@self", filesOnlyKey.PlainKey, nil)
	if selfDeniedCode != http.StatusForbidden {
		testObj.Fatalf("files:read API key must get 403 on /api/v1/keys/@self, got %d", selfDeniedCode)
	}
	publicBypassCode, _ := harness.callJSON(http.MethodGet, "/api/v1/portal/bootstrap", filesOnlyKey.PlainKey, nil)
	if publicBypassCode != http.StatusForbidden {
		testObj.Fatalf("global ApiKeyScopesGuard must block files:read sk- key even on public /portal/bootstrap, got %d", publicBypassCode)
	}
	verifyScopedKeySuccessAndTermination(testObj, harness, ownerToken)
}

func verifyScopedKeySuccessAndTermination(testObj *testing.T, harness *testHarness, ownerToken string) {
	testObj.Helper()
	_, createEnv := harness.callJSON(http.MethodPost, "/api/v1/people", ownerToken, auth.CreateMemberInput{
		Email: "devuser@docspace.local", DisplayName: "Dev User", Password: "DevPassword#2026", PortalType: "user",
	})
	devUser := decodeData[auth.UserProfile](testObj, createEnv)
	_, devLogin := harness.callJSON(http.MethodPost, "/api/v1/auth/login", "", auth.LoginInput{
		Email: "devuser@docspace.local", Password: "DevPassword#2026",
	})
	devToken := decodeData[auth.LoginResult](testObj, devLogin).AccessToken

	_, validKeyEnv := harness.callJSON(http.MethodPost, "/api/v1/keys", devToken, auth.CreateAPIKeyInput{
		Name: "Self & Portal Reader", Scopes: []string{"accounts.self:read", "portal:read"},
	})
	validKey := decodeData[auth.APIKeyCreatedResult](testObj, validKeyEnv)

	selfOkCode, _ := harness.callJSON(http.MethodGet, "/api/v1/keys/@self", validKey.PlainKey, nil)
	bootOkCode, _ := harness.callJSON(http.MethodGet, "/api/v1/portal/bootstrap", validKey.PlainKey, nil)
	if selfOkCode != http.StatusOK || bootOkCode != http.StatusOK {
		testObj.Fatalf("properly scoped sk- key must succeed: self=%d boot=%d", selfOkCode, bootOkCode)
	}
	termCode, _ := harness.callJSON(http.MethodPost, "/api/v1/people/"+devUser.ID+"/terminate", ownerToken, nil)
	if termCode != http.StatusOK {
		testObj.Fatalf("terminate devuser failed: %d", termCode)
	}
	afterTermSessCode, _ := harness.callJSON(http.MethodGet, "/api/v1/auth/me", devToken, nil)
	afterTermKeyCode, _ := harness.callJSON(http.MethodGet, "/api/v1/keys/@self", validKey.PlainKey, nil)
	if afterTermSessCode != http.StatusUnauthorized || afterTermKeyCode != http.StatusUnauthorized {
		testObj.Fatalf("terminated user's session (%d) and API key (%d) must both fail with 401", afterTermSessCode, afterTermKeyCode)
	}
}
