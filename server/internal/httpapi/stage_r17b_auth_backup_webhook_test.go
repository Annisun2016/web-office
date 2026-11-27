package httpapi_test

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

func TestStageR17BPortalInviteDualStageGuardsAndRoleCeilings(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17b_invite_it")
	adminRec, adminTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admin@r17b.local", access.PORTAL_ADMIN)
	roomAdmARec, roomAdmATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "raa@r17b.local", access.PORTAL_ROOM_ADMIN)
	roomAdmBRec, roomAdmBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "rab@r17b.local", access.PORTAL_ROOM_ADMIN)

	verifyR17BInviteIssuerActiveAndNonGuestPolicy(testObj, harness, ownerTok, roomAdmARec.ID, roomAdmATok)
	verifyR17BInviteGroupAndInvalidRoomPartitions(testObj, harness, ownerTok, adminRec.ID, adminTok, roomAdmATok)
	verifyR17BInviteRoomRoleManagerAndFreeCeiling(testObj, harness, ownerTok, roomAdmATok, roomAdmBRec.ID, roomAdmBTok)
}

func verifyR17BInviteIssuerActiveAndNonGuestPolicy(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	issuerID string,
	issuerTok string,
) {
	testObj.Helper()
	createCode, linkEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", issuerTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "maxUseCount": 5,
	})
	if createCode != http.StatusCreated {
		testObj.Fatalf("create invite link failed: %d", createCode)
	}
	linkTok := decodeData[auth.PortalInvitationLink](testObj, linkEnv).Token
	if _, err := harness.pool.Exec(context.Background(), "UPDATE users SET status = 'terminated' WHERE id = $1::uuid", issuerID); err != nil {
		testObj.Fatalf("mark issuer terminated failed: %v", err)
	}
	inspTermCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/invitations/inspect?token="+linkTok, "", nil, nil)
	accTermCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/accept", "", nil, map[string]any{
		"token": linkTok, "email": "term-blocked@r17b.local", "displayName": "Blocked", "password": "BlockedPass#2026",
	})
	if inspTermCode != http.StatusForbidden || accTermCode != http.StatusForbidden {
		testObj.Fatalf("expected terminated issuer blocked (403/403) even when member invite allowed, got %d/%d", inspTermCode, accTermCode)
	}
	assertR17BGuestIssuerRejectedAndRestored(testObj, harness, issuerID, linkTok)
}

func assertR17BGuestIssuerRejectedAndRestored(
	testObj *testing.T,
	harness *r7TestHarness,
	issuerID string,
	linkTok string,
) {
	testObj.Helper()
	if _, err := harness.pool.Exec(context.Background(), "UPDATE users SET status = 'active', portal_type = 'guest' WHERE id = $1::uuid", issuerID); err != nil {
		testObj.Fatalf("set issuer guest failed: %v", err)
	}
	inspGuestCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/invitations/inspect?token="+linkTok, "", nil, nil)
	accGuestCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/accept", "", nil, map[string]any{
		"token": linkTok, "email": "guest-blocked@r17b.local", "displayName": "GuestBlocked", "password": "BlockedPass#2026",
	})
	if inspGuestCode != http.StatusForbidden || accGuestCode != http.StatusForbidden {
		testObj.Fatalf("expected guest issuer blocked (403/403), got %d/%d", inspGuestCode, accGuestCode)
	}
	if _, err := harness.pool.Exec(context.Background(), "UPDATE users SET portal_type = 'room_admin' WHERE id = $1::uuid", issuerID); err != nil {
		testObj.Fatalf("restore issuer room_admin failed: %v", err)
	}
}

func verifyR17BInviteGroupAndInvalidRoomPartitions(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	adminTok string,
	roomAdmTok string,
) {
	testObj.Helper()
	_, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, map[string]any{"name": "R17BDualStageGrp"})
	grpID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", roomAdmTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, trashEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@trash", roomAdmTok, nil, nil)
	trashRootID := decodeData[vfs.FolderListing](testObj, trashEnv).CurrentFolder.ID

	myRoomBadCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", roomAdmTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetRoomIds": []string{myRootID},
	})
	trashRoomBadCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", roomAdmTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetRoomIds": []string{trashRootID},
	})
	if myRoomBadCode != http.StatusBadRequest || trashRoomBadCode != http.StatusBadRequest {
		testObj.Fatalf("expected user_root (%d) and trash_root (%d) rejected as presetRoomId with 400", myRoomBadCode, trashRoomBadCode)
	}
	assertR17BGroupPresetSkippedWhenIssuerDemoted(testObj, harness, ownerTok, adminID, adminTok, grpID)
}

func assertR17BGroupPresetSkippedWhenIssuerDemoted(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	adminTok string,
	grpID string,
) {
	testObj.Helper()
	okCode, invEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", adminTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetGroupIds": []string{grpID},
	})
	if okCode != http.StatusCreated {
		testObj.Fatalf("admin create group-preset invite failed: %d", okCode)
	}
	invLink := decodeData[auth.PortalInvitationLink](testObj, invEnv)
	demCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+adminID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_ROOM_ADMIN,
	})
	if demCode != http.StatusOK {
		testObj.Fatalf("demote admin to room_admin failed: %d", demCode)
	}
	regCode, regEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/accept", "", nil, map[string]any{
		"token": invLink.Token, "email": "grp-skip@r17b.local", "displayName": "GrpSkip", "password": "SkipPass#2026",
	})
	if regCode != http.StatusCreated {
		testObj.Fatalf("accept invite after issuer lost CanManageGroups failed: %d", regCode)
	}
	newUID := decodeData[auth.LoginResult](testObj, regEnv).User.ID
	var inGroup bool
	if err := harness.pool.QueryRow(context.Background(), "SELECT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1::uuid AND user_id = $2::uuid)", grpID, newUID).Scan(&inGroup); err != nil || inGroup {
		testObj.Fatalf("expected group preset skipped when issuer lost CanManageGroups, inGroup=%v err=%v", inGroup, err)
	}
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+adminID+"/role", ownerTok, nil, map[string]any{"portalType": access.PORTAL_ADMIN})
}

func verifyR17BInviteRoomRoleManagerAndFreeCeiling(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomOwnerTok string,
	coMgrID string,
	coMgrTok string,
) {
	testObj.Helper()
	customRoomID := createR17Room(testObj, harness, roomOwnerTok, "R17BMgrRoleRoom", access.ROOM_CUSTOM)
	pubRoomID := createR17Room(testObj, harness, roomOwnerTok, "R17BPubCeilingRoom", access.ROOM_PUBLIC)
	grantR14RoomRole(testObj, harness, roomOwnerTok, customRoomID, coMgrID, access.ROLE_ROOM_MANAGER)

	for _, forbiddenRole := range []string{"room_owner", "restrict", "none"} {
		badCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", ownerTok, nil, map[string]any{
			"targetPortalType": access.PORTAL_ROOM_ADMIN, "presetRoomIds": []string{customRoomID}, "presetRoomRole": forbiddenRole,
		})
		if badCode != http.StatusBadRequest {
			testObj.Fatalf("expected forbidden presetRoomRole %q rejected with 400, got %d", forbiddenRole, badCode)
		}
	}
	mgrForbidCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", coMgrTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_ROOM_ADMIN, "presetRoomIds": []string{customRoomID}, "presetRoomRole": access.ROLE_ROOM_MANAGER,
	})
	pubCeilingCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", roomOwnerTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetRoomIds": []string{pubRoomID}, "presetRoomRole": access.ROLE_EDITING,
	})
	ownerMgrOkCode, linkEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", ownerTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_ROOM_ADMIN, "presetRoomIds": []string{customRoomID}, "presetRoomRole": access.ROLE_ROOM_MANAGER,
	})
	if mgrForbidCode != http.StatusForbidden || pubCeilingCode != http.StatusBadRequest || ownerMgrOkCode != http.StatusCreated {
		testObj.Fatalf("expected mgrForbid=403 (%d), pubCeiling=400 (%d), ownerMgrOk=201 (%d)", mgrForbidCode, pubCeilingCode, ownerMgrOkCode)
	}
	assertR17BPresetRoomManagerCappedWhenIssuerNotOwner(testObj, harness, customRoomID, coMgrID, decodeData[auth.PortalInvitationLink](testObj, linkEnv))
}

func assertR17BPresetRoomManagerCappedWhenIssuerNotOwner(
	testObj *testing.T,
	harness *r7TestHarness,
	customRoomID string,
	coMgrID string,
	link auth.PortalInvitationLink,
) {
	testObj.Helper()
	ctx := context.Background()
	if _, err := harness.pool.Exec(ctx, "UPDATE portal_invitation_links SET created_by = $1::uuid, target_portal_type = 'user' WHERE id = $2::uuid", coMgrID, link.ID); err != nil {
		testObj.Fatalf("simulate non-owner room_manager issuer failed: %v", err)
	}
	regCode, regEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/accept", "", nil, map[string]any{
		"token": link.Token, "email": "capped-mgr@r17b.local", "displayName": "CappedMgr", "password": "CappedPass#2026",
	})
	if regCode != http.StatusCreated {
		testObj.Fatalf("accept preset room_manager link failed: %d", regCode)
	}
	newUID := decodeData[auth.LoginResult](testObj, regEnv).User.ID
	var grantedRole string
	if err := harness.pool.QueryRow(ctx, "SELECT share_role FROM access_grants WHERE entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid", customRoomID, newUID).Scan(&grantedRole); err != nil || grantedRole == string(access.ROLE_ROOM_MANAGER) || grantedRole == string(access.ROLE_ROOM_OWNER) {
		testObj.Fatalf("expected non-owner / free-seat preset capped below room_manager, got %q (err=%v)", grantedRole, err)
	}
}

func TestStageR17BPeerAdminTfaRoleGuardsAndDowngradeGrantCleanup(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17b_tfa_role_it")
	adminARec, adminATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "adma@r17b.local", access.PORTAL_ADMIN)
	adminBRec, adminBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admb@r17b.local", access.PORTAL_ADMIN)
	roomAdmRec, roomAdmTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "radm@r17b.local", access.PORTAL_ROOM_ADMIN)

	verifyR17BDisableTOTPBlocksAPIKeyAndPeerAdmin(testObj, harness, ownerTok, adminARec.ID, adminATok, adminBRec.ID, adminBTok)
	verifyR17BDowngradeRoomTransferAndResidualGrantClamp(testObj, harness, ownerTok, adminARec.ID, roomAdmRec.ID, roomAdmTok)
}

func verifyR17BDisableTOTPBlocksAPIKeyAndPeerAdmin(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminAID string,
	adminATok string,
	adminBID string,
	adminBTok string,
) {
	testObj.Helper()
	enableR17BUserTOTP(testObj, harness, adminBTok)
	ownerID := extractR17AUserIDByToken(testObj, harness, ownerTok)

	_, keyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, map[string]any{
		"name": "OwnerWildcard", "scopes": []string{"*"},
	})
	ownerAPIKey := decodeData[auth.APIKeyCreatedResult](testObj, keyEnv).PlainKey

	apiKeyDisCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/disable", ownerAPIKey, nil, map[string]any{"targetUserId": adminBID})
	peerAdmDisCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/disable", adminATok, nil, map[string]any{"targetUserId": adminBID})
	admDisOwnerCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/disable", adminATok, nil, map[string]any{"targetUserId": ownerID})
	if apiKeyDisCode != http.StatusForbidden || peerAdmDisCode != http.StatusForbidden || admDisOwnerCode != http.StatusForbidden {
		testObj.Fatalf("expected APIKey/peerAdmin/targetOwner DisableTOTP blocked with 403, got %d/%d/%d (admA=%s)", apiKeyDisCode, peerAdmDisCode, admDisOwnerCode, adminAID)
	}
	ownerDisOkCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/disable", ownerTok, nil, map[string]any{"targetUserId": adminBID})
	if ownerDisOkCode != http.StatusOK {
		testObj.Fatalf("expected portal owner able to disable adminB 2FA (200), got %d", ownerDisOkCode)
	}
}

func enableR17BUserTOTP(testObj *testing.T, harness *r7TestHarness, userTok string) {
	testObj.Helper()
	setupCode, setupEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/setup", userTok, nil, map[string]any{})
	if setupCode != http.StatusOK {
		testObj.Fatalf("begin TOTP setup failed: %d", setupCode)
	}
	bundle := decodeData[auth.TOTPSetupResponse](testObj, setupEnv)
	totpCode, codeErr := security.ComputeTOTPCodeAt(bundle.SecretBase32, time.Now().UTC())
	if codeErr != nil {
		testObj.Fatalf("compute TOTP code failed: %v", codeErr)
	}
	confCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/security/tfa/confirm", userTok, nil, map[string]any{"code": totpCode})
	if confCode != http.StatusOK {
		testObj.Fatalf("confirm TOTP setup failed: %d", confCode)
	}
}

func verifyR17BDowngradeRoomTransferAndResidualGrantClamp(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	roomAdmID string,
	roomAdmTok string,
) {
	testObj.Helper()
	sharedRoomID := createR17Room(testObj, harness, ownerTok, "R17BResidualMgrRoom", access.ROOM_EDITING)
	grantR14RoomRole(testObj, harness, ownerTok, sharedRoomID, roomAdmID, access.ROLE_ROOM_MANAGER)
	ownedRoomID := createR17Room(testObj, harness, roomAdmTok, "R17BMustTransferRoom", access.ROOM_CUSTOM)

	conflictCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+roomAdmID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_GUEST,
	})
	if conflictCode != http.StatusConflict {
		testObj.Fatalf("expected 409 Conflict when downgrading room_admin with owned room, got %d", conflictCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+ownedRoomID+"/owner", roomAdmTok, nil, map[string]any{"newOwnerUserId": adminID})
	assertR17BResidualGrantsCleanedOnUserAndGuestDowngrade(testObj, harness, ownerTok, sharedRoomID, roomAdmID)
}

func assertR17BResidualGrantsCleanedOnUserAndGuestDowngrade(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	sharedRoomID string,
	targetID string,
) {
	testObj.Helper()
	ctx := context.Background()
	toUserCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+targetID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_USER,
	})
	if toUserCode != http.StatusOK {
		testObj.Fatalf("downgrade to user failed: %d", toUserCode)
	}
	var mgrCount int
	const cntMgrSQL = `SELECT COUNT(*) FROM access_grants WHERE subject_type = 'user' AND subject_id = $1::uuid AND share_role IN ('room_owner', 'room_manager')`
	if err := harness.pool.QueryRow(ctx, cntMgrSQL, targetID).Scan(&mgrCount); err != nil || mgrCount != 0 {
		testObj.Fatalf("expected 0 residual room_owner/room_manager grants after downgrade to user, got %d (err=%v)", mgrCount, err)
	}
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+targetID+"/role", ownerTok, nil, map[string]any{"portalType": access.PORTAL_ROOM_ADMIN})
	grantR14RoomRole(testObj, harness, ownerTok, sharedRoomID, targetID, access.ROLE_ROOM_MANAGER)
	toGuestCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+targetID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_GUEST,
	})
	if toGuestCode != http.StatusOK {
		testObj.Fatalf("downgrade to guest failed: %d", toGuestCode)
	}
	var guestRole string
	if err := harness.pool.QueryRow(ctx, "SELECT share_role FROM access_grants WHERE entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid", sharedRoomID, targetID).Scan(&guestRole); err != nil || guestRole != string(access.ROLE_READ) {
		testObj.Fatalf("expected guest residual manager grant clamped to 'read' (viewer), got %q (err=%v)", guestRole, err)
	}
}

func TestStageR17BRestoreMaintenanceGateAndCancelAsyncOps(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17b_restore_gate_it")
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	seedDoc := harness.uploadRawBytes(myRootID, "before-backup.txt", ownerTok, []byte("snapshot-v1"))

	archiveBytes := createAndDownloadR17BBackup(testObj, harness, ownerTok)
	ownerID := extractR17AUserIDByToken(testObj, harness, ownerTok)
	seededOpID := seedR17BRunningAsyncOp(testObj, harness, ownerID)

	verifyR17BRestoreDrainsInflightWriteAndRestoresCleanly(testObj, harness, ownerTok, myRootID, seedDoc.ID, seededOpID, archiveBytes)
}

func createAndDownloadR17BBackup(testObj *testing.T, harness *r7TestHarness, ownerTok string) []byte {
	testObj.Helper()
	createCode, createEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/backups", ownerTok, nil, map[string]any{})
	if createCode != http.StatusCreated {
		testObj.Fatalf("create backup failed: %d", createCode)
	}
	backupID := decodeData[map[string]any](testObj, createEnv)["id"].(string)
	dlReq, reqErr := http.NewRequest(http.MethodGet, harness.httpSrv.URL+"/api/v1/admin/backups/"+backupID+"/download", nil)
	if reqErr != nil {
		testObj.Fatalf("build backup download req failed: %v", reqErr)
	}
	dlReq.Header.Set("Authorization", "Bearer "+ownerTok)
	dlResp, doErr := http.DefaultClient.Do(dlReq)
	if doErr != nil {
		testObj.Fatalf("download backup failed: %v", doErr)
	}
	rawBytes, readErr := io.ReadAll(dlResp.Body)
	if closeErr := dlResp.Body.Close(); closeErr != nil {
		testObj.Logf("close backup download body warning: %v", closeErr)
	}
	if readErr != nil || dlResp.StatusCode != http.StatusOK || len(rawBytes) == 0 {
		testObj.Fatalf("read backup archive failed: status=%d len=%d err=%v", dlResp.StatusCode, len(rawBytes), readErr)
	}
	return rawBytes
}

func seedR17BRunningAsyncOp(testObj *testing.T, harness *r7TestHarness, ownerID string) string {
	testObj.Helper()
	var opID string
	const insSQL = `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'archive_zip', 'running', 35, '{}'::jsonb) RETURNING id::text`
	if err := harness.pool.QueryRow(context.Background(), insSQL, ownerID).Scan(&opID); err != nil {
		testObj.Fatalf("seed running async op failed: %v", err)
	}
	return opID
}

func verifyR17BRestoreDrainsInflightWriteAndRestoresCleanly(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	myRootID string,
	seedFileID string,
	seededOpID string,
	archiveBytes []byte,
) {
	testObj.Helper()
	pipeReader, pipeWriter := io.Pipe()
	var uploadStatus atomic.Int32
	var saw503 atomic.Bool
	var wg sync.WaitGroup

	wg.Add(1)
	go func() {
		defer wg.Done()
		uploadStatus.Store(int32(postR17BStreamBody(harness.httpSrv.URL+"/api/v1/folders/"+myRootID+"/upload?fileName=inflight.txt", ownerTok, pipeReader)))
	}()
	if _, writeErr := pipeWriter.Write([]byte("part-1-")); writeErr != nil {
		testObj.Fatalf("write slow upload part1 failed: %v", writeErr)
	}
	time.Sleep(40 * time.Millisecond)

	restoreDone := make(chan int, 1)
	go func() {
		restoreDone <- postR17BStreamBody(harness.httpSrv.URL+"/api/v1/admin/backups/restore", ownerTok, bytes.NewReader(archiveBytes))
	}()
	probeR17BMaintenance503WhileRestoreWaiting(harness, ownerTok, myRootID, &saw503)
	if closePipeErr := pipeWriter.Close(); closePipeErr != nil {
		testObj.Fatalf("close slow upload pipe failed: %v", closePipeErr)
	}
	wg.Wait()
	restCode := <-restoreDone
	if restCode != http.StatusOK || !saw503.Load() || uploadStatus.Load() != http.StatusCreated {
		testObj.Fatalf("expected inflight upload=201 (%d), concurrent write=503 (%v), restore=200 (%d)", uploadStatus.Load(), saw503.Load(), restCode)
	}
	assertR17BPostRestoreState(testObj, harness, seedFileID, seededOpID)
}

func probeR17BMaintenance503WhileRestoreWaiting(
	harness *r7TestHarness,
	ownerTok string,
	myRootID string,
	saw503 *atomic.Bool,
) {
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		codeStatus, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", ownerTok, nil, map[string]any{"title": "BlockedDuringRestore"})
		if codeStatus == http.StatusServiceUnavailable {
			saw503.Store(true)
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func postR17BStreamBody(fullURL string, bearerTok string, body io.Reader) int {
	req, err := http.NewRequest(http.MethodPost, fullURL, body)
	if err != nil {
		return 0
	}
	req.Header.Set("Authorization", "Bearer "+bearerTok)
	req.Header.Set("Content-Type", "application/octet-stream")
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		return 0
	}
	if closeErr := resp.Body.Close(); closeErr != nil {
		return resp.StatusCode
	}
	return resp.StatusCode
}

func assertR17BPostRestoreState(testObj *testing.T, harness *r7TestHarness, seedFileID string, seededOpID string) {
	testObj.Helper()
	var seedExists, inflightRemains, opRemains bool
	ctx := context.Background()
	if err := harness.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM files WHERE id = $1::uuid)", seedFileID).Scan(&seedExists); err != nil || !seedExists {
		testObj.Fatalf("expected snapshot file %s restored, exists=%v err=%v", seedFileID, seedExists, err)
	}
	if err := harness.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM files WHERE title = 'inflight.txt')").Scan(&inflightRemains); err != nil || inflightRemains {
		testObj.Fatalf("expected pre-restore inflight file wiped by snapshot restore, remains=%v err=%v", inflightRemains, err)
	}
	if err := harness.pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM async_operations WHERE id = $1::uuid)", seededOpID).Scan(&opRemains); err != nil || opRemains {
		testObj.Fatalf("expected async_operations cancelled and cleared on restore, remains=%v err=%v", opRemains, err)
	}
}

func TestStageR17BQueryTokenStrippedOnRestAndWebhookSignatureTsReplay(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17b_qtok_wh_it")
	verifyR17BRestRejectsQueryJWTAndQueryAPIKey(testObj, harness, ownerTok)
	verifyR17BReadOnlyAPIKeyCannotStealWebhookSignatureTs(testObj, harness, ownerTok)
}

func verifyR17BRestRejectsQueryJWTAndQueryAPIKey(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	_, keyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, map[string]any{
		"name": "FullKey", "scopes": []string{"*"},
	})
	fullAPIKey := decodeData[auth.APIKeyCreatedResult](testObj, keyEnv).PlainKey

	jwtQueryCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me?accessToken="+ownerTok, "", nil, nil)
	keyQueryCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me?accessToken="+fullAPIKey, "", nil, nil)
	if jwtQueryCode != http.StatusUnauthorized || keyQueryCode != http.StatusUnauthorized {
		testObj.Fatalf("expected REST ?accessToken= rejected with 401 for both JWT (%d) and APIKey (%d)", jwtQueryCode, keyQueryCode)
	}
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	doc := harness.uploadRawBytes(myRootID, "ws-handshake.docx", ownerTok, []byte("ws-ok"))

	wsWork := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/workspace?accessToken="+ownerTok)
	wsWork.Close()
	wsCollab := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+doc.ID+"?accessToken="+ownerTok)
	wsCollab.Close()
}

func verifyR17BReadOnlyAPIKeyCannotStealWebhookSignatureTs(testObj *testing.T, harness *r7TestHarness, ownerTok string) {
	testObj.Helper()
	const secretVal = "r17b-super-webhook-secret"
	var gotSig, gotSigTs, gotTs, gotDeliv string
	sink := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		gotSig = req.Header.Get(webhooks.SIGNATURE_HEADER_NAME)
		gotSigTs = req.Header.Get(webhooks.SIGNATURE_TS_HEADER_NAME)
		gotTs = req.Header.Get(webhooks.TIMESTAMP_HEADER_NAME)
		gotDeliv = req.Header.Get(webhooks.DELIVERY_HEADER_NAME)
		writer.WriteHeader(http.StatusOK)
	}))
	defer sink.Close()

	_, hookEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/webhooks", ownerTok, nil, webhooks.CreateWebhookInput{
		Name: "R17BHook", PayloadURL: sink.URL, SecretKey: secretVal, Triggers: []string{"room.created"},
	})
	hookID := decodeData[webhooks.WebhookRecord](testObj, hookEnv).ID
	deliveries, err := harness.webhookSvc.DispatchEvent(context.Background(), "room.created", map[string]any{"room": "alpha"})
	if err != nil || len(deliveries) != 1 || gotDeliv == "" || gotTs == "" || !strings.HasPrefix(gotSigTs, "t="+gotTs+",v1=") || !strings.HasPrefix(gotSig, "sha256=") {
		testObj.Fatalf("expected valid webhook delivery headers, got deliv=%q ts=%q sig=%q sigTs=%q err=%v", gotDeliv, gotTs, gotSig, gotSigTs, err)
	}
	assertR17BPortalReadKeySeesMaskedSignaturesAndUnsubscribedReplayFails(testObj, harness, ownerTok, hookID, deliveries[0].ID, gotSig, gotSigTs)
}

func assertR17BPortalReadKeySeesMaskedSignaturesAndUnsubscribedReplayFails(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	hookID string,
	deliveryID int64,
	realSig string,
	realSigTs string,
) {
	testObj.Helper()
	_, roKeyEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/keys", ownerTok, nil, map[string]any{
		"name": "PortalAuditRO", "scopes": []string{"portal:read"},
	})
	roKey := decodeData[auth.APIKeyCreatedResult](testObj, roKeyEnv).PlainKey

	listCode, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/webhooks/"+hookID+"/deliveries", roKey, nil, nil)
	detCode, detEnv := harness.reqWithHeaders(http.MethodGet, fmt.Sprintf("/api/v1/webhook-deliveries/%d", deliveryID), roKey, nil, nil)
	if listCode != http.StatusOK || detCode != http.StatusOK {
		testObj.Fatalf("expected portal:read key able to read delivery logs (200/200), got %d/%d", listCode, detCode)
	}
	listRaw := string(listEnv.Data)
	detRaw := string(detEnv.Data)
	if strings.Contains(listRaw, realSig) || strings.Contains(listRaw, realSigTs) || strings.Contains(detRaw, realSig) || strings.Contains(detRaw, realSigTs) {
		testObj.Fatalf("CRITICAL: raw HMAC signature leaked in read-only delivery response: list=%s det=%s", listRaw, detRaw)
	}
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/webhooks/"+hookID, ownerTok, nil, map[string]any{"triggers": []string{"file.deleted"}})
	replayCode, _ := harness.reqWithHeaders(http.MethodPost, fmt.Sprintf("/api/v1/webhook-deliveries/%d/replay", deliveryID), ownerTok, nil, nil)
	if replayCode != http.StatusConflict {
		testObj.Fatalf("expected 409 Conflict when replaying unsubscribed trigger, got %d", replayCode)
	}
}
