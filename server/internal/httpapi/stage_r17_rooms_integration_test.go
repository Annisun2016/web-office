package httpapi_test

import (
	"context"
	"net/http"
	"testing"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR17RoomsInviteArchiveOwnerLeaveKickDowngradeAndTrashIsolation(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17_rooms_it")
	adminARec, adminATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admina@r17.local", access.PORTAL_ADMIN)
	adminBRec, _ := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "adminb@r17.local", access.PORTAL_ADMIN)
	roomAdmARec, roomAdmATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "roomadma@r17.local", access.PORTAL_ROOM_ADMIN)
	roomAdmBRec, roomAdmBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "roomadmb@r17.local", access.PORTAL_ROOM_ADMIN)
	userARec, userATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "usera@r17.local", access.PORTAL_USER)
	userBRec, userBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "userb@r17.local", access.PORTAL_USER)

	verifyR17RoomInviteRoleWhitelistAndLiveIssuerCap(testObj, harness, roomAdmARec.ID, roomAdmATok, roomAdmBRec.ID, roomAdmBTok, adminARec.ID, userATok)
	verifyR17PortalInvitePresetsAndConsumeAudit(testObj, harness, ownerTok, roomAdmATok, userARec.ID)
	verifyR17ArchivedRoomReadOnlyGuardsAndUnarchiveDelete(testObj, harness, roomAdmATok, userARec.ID, userATok)
	verifyR17ChangeRoomOwnerLocksDemotesCoOwnersAndAudits(testObj, harness, ownerTok, roomAdmARec.ID, roomAdmATok, roomAdmBRec.ID, adminARec.ID)
	verifyR17LeaveRoomBlocksVdrPendingRoleAndReleasesFileLock(testObj, harness, ownerTok, userARec.ID, userATok)
	verifyR17RemoveMemberOwnerGuardAndGroupRestrictEviction(testObj, harness, ownerTok, roomAdmARec.ID, roomAdmATok, roomAdmBRec.ID, userARec.ID, userATok)
	verifyR17PeerAdminGuardAndPaidDowngradeRoomCheck(testObj, harness, ownerTok, adminATok, adminBRec.ID, roomAdmBRec.ID, roomAdmBTok, adminARec.ID)
	verifyR17TrashIsolationStreamBlockAndLinkInvalidation(testObj, harness, userATok, userBRec.ID, userBTok)
}

func verifyR17RoomInviteRoleWhitelistAndLiveIssuerCap(
	testObj *testing.T,
	harness *r7TestHarness,
	roomAdmAID string,
	roomAdmATok string,
	roomAdmBID string,
	roomAdmBTok string,
	adminAID string,
	userATok string,
) {
	testObj.Helper()
	roomID := createR17Room(testObj, harness, roomAdmATok, "R17InviteCapRoom", access.ROOM_CUSTOM)
	grantR14RoomRole(testObj, harness, roomAdmATok, roomID, roomAdmBID, access.ROLE_ROOM_MANAGER)

	for _, badRole := range []string{"room_owner", "restrict", "none", "super_hacker"} {
		badCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", roomAdmATok, nil, map[string]any{
			"shareRole": badRole, "maxUseCount": 10,
		})
		if badCode != http.StatusBadRequest {
			testObj.Fatalf("expected invalid invite role %q rejected with 400, got %d", badRole, badCode)
		}
	}
	mgrIssueCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", roomAdmBTok, nil, map[string]any{
		"shareRole": access.ROLE_ROOM_MANAGER, "maxUseCount": 10,
	})
	if mgrIssueCode != http.StatusForbidden {
		testObj.Fatalf("expected non-owner room_manager blocked from issuing room_manager invite (403), got %d", mgrIssueCode)
	}
	assertR17InviteCappedAfterOwnerTransferAndRevoke(testObj, harness, roomID, roomAdmAID, roomAdmATok, roomAdmBID, roomAdmBTok, adminAID, userATok)
}

func assertR17InviteCappedAfterOwnerTransferAndRevoke(
	testObj *testing.T,
	harness *r7TestHarness,
	roomID string,
	roomAdmAID string,
	roomAdmATok string,
	roomAdmBID string,
	roomAdmBTok string,
	adminAID string,
	userATok string,
) {
	testObj.Helper()
	okCode, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", roomAdmATok, nil, map[string]any{
		"shareRole": access.ROLE_ROOM_MANAGER, "maxUseCount": 10,
	})
	if okCode != http.StatusOK {
		testObj.Fatalf("owner issue room_manager invite failed: %d", okCode)
	}
	inviteTok := decodeData[vfs.RoomInviteLinkRecord](testObj, linkEnv).LinkToken

	xferCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", roomAdmATok, nil, map[string]any{
		"newOwnerUserId": adminAID,
	})
	if xferCode != http.StatusOK {
		testObj.Fatalf("transfer room owner to adminA failed: %d", xferCode)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+roomAdmBID, roomAdmATok, nil, nil)
	_, thirdAdmTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, fetchR17PortalAdminTok(testObj, harness, adminAID), "roomadmc@r17.local", access.PORTAL_ROOM_ADMIN)
	accCode, accEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", thirdAdmTok, nil, map[string]any{"token": inviteTok})
	if accCode != http.StatusOK {
		testObj.Fatalf("accept room invite after issuer demoted to room_manager failed: %d", accCode)
	}
	granted := decodeData[vfs.AccessGrantRecord](testObj, accEnv)
	if granted.ShareRole != access.ROLE_CONTENT_CREATOR {
		testObj.Fatalf("expected invite role capped to content_creator when issuer is only room_manager, got %q", granted.ShareRole)
	}
	grantR14RoomRole(testObj, harness, fetchR17PortalAdminTok(testObj, harness, adminAID), roomID, roomAdmAID, access.ROLE_EDITING)
	revokedAccCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", userATok, nil, map[string]any{"token": inviteTok})
	if revokedAccCode != http.StatusForbidden {
		testObj.Fatalf("expected invite rejected (403) when issuer lost room management role, got %d", revokedAccCode)
	}
}

func fetchR17PortalAdminTok(testObj *testing.T, harness *r7TestHarness, adminUserID string) string {
	testObj.Helper()
	var emailAddr string
	if err := harness.pool.QueryRow(context.Background(), "SELECT email FROM users WHERE id = $1::uuid", adminUserID).Scan(&emailAddr); err != nil {
		testObj.Fatalf("lookup admin email failed: %v", err)
	}
	_, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, map[string]string{
		"account": emailAddr, "password": "MemberPass#2026",
	})
	return decodeData[auth.LoginResult](testObj, loginEnv).AccessToken
}

func verifyR17PortalInvitePresetsAndConsumeAudit(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdmTok string,
	unmanagedMemberID string,
) {
	testObj.Helper()
	_, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, map[string]any{
		"name": "R17PresetDept", "memberIds": []string{unmanagedMemberID},
	})
	grpID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	ownerSecretRoomID := createR17Room(testObj, harness, ownerTok, "R17OwnerSecret", access.ROOM_VDR)

	grpForbidCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", roomAdmTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetGroupIds": []string{grpID},
	})
	roomForbidCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", roomAdmTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetRoomIds": []string{ownerSecretRoomID},
	})
	roleBadCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", ownerTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER, "presetRoomRole": access.ROLE_ROOM_MANAGER,
	})
	if grpForbidCode != http.StatusForbidden || roomForbidCode != http.StatusForbidden || roleBadCode != http.StatusBadRequest {
		testObj.Fatalf("expected portal invite preset guards (403/403/400), got grp=%d room=%d role=%d", grpForbidCode, roomForbidCode, roleBadCode)
	}
	assertR17PortalInviteSkipsArchivedRoomOnAccept(testObj, harness, roomAdmTok)
}

func assertR17PortalInviteSkipsArchivedRoomOnAccept(testObj *testing.T, harness *r7TestHarness, roomAdmTok string) {
	testObj.Helper()
	presetRoomID := createR17Room(testObj, harness, roomAdmTok, "R17PresetLaterArchived", access.ROOM_EDITING)
	createCode, linkEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/links", roomAdmTok, nil, map[string]any{
		"targetPortalType": access.PORTAL_USER,
		"presetRoomIds":    []string{presetRoomID},
		"presetRoomRole":   access.ROLE_EDITING,
	})
	if createCode != http.StatusCreated {
		testObj.Fatalf("create valid portal invite with preset room failed: %d", createCode)
	}
	invTok := decodeData[auth.PortalInvitationLink](testObj, linkEnv).Token

	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+presetRoomID+"/archive", roomAdmTok, nil, map[string]any{})
	regCode, regEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/invitations/accept", "", nil, map[string]any{
		"token": invTok, "email": "invited-skip@r17.local", "displayName": "Invited Skip", "password": "InvitedPass#2026",
	})
	if regCode != http.StatusCreated {
		testObj.Fatalf("register via invite link failed: %d %+v", regCode, regEnv.Error)
	}
	newUserTok := decodeData[auth.LoginResult](testObj, regEnv).AccessToken
	openArchCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+presetRoomID, newUserTok, nil, nil)
	if openArchCode != http.StatusForbidden {
		testObj.Fatalf("expected preset room skipped after archiving so new user gets 403, got %d", openArchCode)
	}
	var auditCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM audit_events WHERE action = 'invitation.preset_room.skipped' AND entry_id = $1::uuid", presetRoomID).Scan(&auditCount); err != nil || auditCount < 1 {
		testObj.Fatalf("expected invitation.preset_room.skipped security audit event recorded, count=%d err=%v", auditCount, err)
	}
}

func verifyR17ArchivedRoomReadOnlyGuardsAndUnarchiveDelete(
	testObj *testing.T,
	harness *r7TestHarness,
	roomOwnerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	roomID := createR17Room(testObj, harness, roomOwnerTok, "R17ArchiveGuardRoom", access.ROOM_EDITING)
	grantR14RoomRole(testObj, harness, roomOwnerTok, roomID, memberID, access.ROLE_EDITING)
	_, invEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", roomOwnerTok, nil, map[string]any{
		"shareRole": access.ROLE_READ, "maxUseCount": 5,
	})
	preArchTok := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv).LinkToken

	archCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/archive", roomOwnerTok, nil, map[string]any{})
	if archCode != http.StatusOK {
		testObj.Fatalf("archive room failed: %d", archCode)
	}
	_, openEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, roomOwnerTok, nil, nil)
	if decodeData[vfs.FolderListing](testObj, openEnv).CurrentFolder.Capabilities.CanManageRoom {
		testObj.Fatalf("expected archived room CanManageRoom=false")
	}
	assertR17ArchivedRoomMutationsBlockedAndUnarchiveWorks(testObj, harness, roomID, roomOwnerTok, memberID, memberTok, preArchTok)
}

func assertR17ArchivedRoomMutationsBlockedAndUnarchiveWorks(
	testObj *testing.T,
	harness *r7TestHarness,
	roomID string,
	roomOwnerTok string,
	memberID string,
	memberTok string,
	preArchTok string,
) {
	testObj.Helper()
	patchCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+roomID, roomOwnerTok, nil, map[string]any{"title": "Tampered"})
	invCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", roomOwnerTok, nil, map[string]any{"shareRole": "read"})
	kickCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+memberID, roomOwnerTok, nil, nil)
	joinCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", memberTok, nil, map[string]any{"token": preArchTok})
	isBlocked := func(statusCode int) bool {
		return statusCode == http.StatusForbidden || statusCode == http.StatusConflict
	}
	if !isBlocked(patchCode) || !isBlocked(invCode) || !isBlocked(kickCode) || !isBlocked(joinCode) {
		testObj.Fatalf("expected archived room mutations/join blocked with 403/409, got patch=%d inv=%d kick=%d join=%d", patchCode, invCode, kickCode, joinCode)
	}
	unarchCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/unarchive", roomOwnerTok, nil, map[string]any{})
	if unarchCode != http.StatusOK {
		testObj.Fatalf("expected owner able to unarchive room (200), got %d", unarchCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/archive", roomOwnerTok, nil, map[string]any{})
	delArchCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID, roomOwnerTok, nil, nil)
	if delArchCode != http.StatusOK {
		testObj.Fatalf("expected owner able to delete archived room (200), got %d", delArchCode)
	}
}

func verifyR17ChangeRoomOwnerLocksDemotesCoOwnersAndAudits(
	testObj *testing.T,
	harness *r7TestHarness,
	portalOwnerTok string,
	roomAdmAID string,
	roomAdmATok string,
	roomAdmBID string,
	adminAID string,
) {
	testObj.Helper()
	roomID := createR17Room(testObj, harness, roomAdmATok, "R17OwnerTransferRoom", access.ROOM_CUSTOM)
	grantR14RoomRole(testObj, harness, roomAdmATok, roomID, adminAID, access.ROLE_ROOM_OWNER)

	selfCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", roomAdmATok, nil, map[string]any{
		"newOwnerUserId": roomAdmAID,
	})
	if selfCode != http.StatusOK && selfCode != http.StatusBadRequest {
		testObj.Fatalf("expected self ownership transfer idempotent 200 or 400, got %d", selfCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/archive", roomAdmATok, nil, map[string]any{})
	archXferCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", roomAdmATok, nil, map[string]any{
		"newOwnerUserId": roomAdmBID,
	})
	if archXferCode != http.StatusForbidden && archXferCode != http.StatusConflict {
		testObj.Fatalf("expected archived room ownership transfer blocked with 403/409, got %d", archXferCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/unarchive", roomAdmATok, nil, map[string]any{})
	assertR17OwnerTransferDemotesAllOtherRoomOwners(testObj, harness, portalOwnerTok, roomID, roomAdmATok, roomAdmBID)
}

func assertR17OwnerTransferDemotesAllOtherRoomOwners(
	testObj *testing.T,
	harness *r7TestHarness,
	portalOwnerTok string,
	roomID string,
	roomAdmATok string,
	roomAdmBID string,
) {
	testObj.Helper()
	xferCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", roomAdmATok, nil, map[string]any{
		"newOwnerUserId": roomAdmBID,
	})
	if xferCode != http.StatusOK {
		testObj.Fatalf("transfer room owner failed: %d", xferCode)
	}
	var ownerGrantCount int
	const cntSQL = `SELECT COUNT(*) FROM access_grants WHERE entry_type = 'folder' AND entry_id = $1::uuid AND share_role = 'room_owner'`
	if err := harness.pool.QueryRow(context.Background(), cntSQL, roomID).Scan(&ownerGrantCount); err != nil || ownerGrantCount != 1 {
		testObj.Fatalf("expected exactly 1 room_owner grant after transfer, got %d err=%v", ownerGrantCount, err)
	}
	var auditCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM audit_events WHERE action IN ('room.transfer_owner', 'room.change_owner') AND entry_id = $1::uuid", roomID).Scan(&auditCount); err != nil || auditCount < 1 {
		testObj.Fatalf("expected room.change_owner audit recorded, count=%d err=%v", auditCount, err)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID, portalOwnerTok, nil, nil)
}

func verifyR17LeaveRoomBlocksVdrPendingRoleAndReleasesFileLock(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	vdrID := createR17Room(testObj, harness, ownerTok, "R17LeaveVdrRoom", access.ROOM_VDR)
	grantR14RoomRole(testObj, harness, ownerTok, vdrID, memberID, access.ROLE_EDITING)
	pdfDoc := harness.uploadRawBytes(vdrID, "sign-contract.pdf", ownerTok, []byte("%PDF-1.4 vdr"))

	lockCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+pdfDoc.ID+"/lock", memberTok, nil, map[string]any{"enabled": true})
	if lockCode != http.StatusOK {
		testObj.Fatalf("member lock file failed: %d", lockCode)
	}
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+pdfDoc.ID+"/roles", ownerTok, nil, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{
			{RoleName: "SignerA", UserID: memberID, RoleColor: "2563eb", SequenceNum: 1},
		},
	})
	leaveBlockedCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+vdrID+"/leave", memberTok, nil, map[string]any{})
	if leaveBlockedCode != http.StatusConflict {
		testObj.Fatalf("expected LeaveRoom blocked with 409 while holding unfinished VDR role, got %d", leaveBlockedCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+pdfDoc.ID+"/roles/SignerA", memberTok, nil, map[string]any{"action": "submit"})

	otherDoc := harness.uploadRawBytes(vdrID, "draft-notes.docx", ownerTok, []byte("notes"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+otherDoc.ID+"/lock", memberTok, nil, map[string]any{"enabled": true})
	leaveOkCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+vdrID+"/leave", memberTok, nil, map[string]any{})
	if leaveOkCode != http.StatusOK {
		testObj.Fatalf("expected LeaveRoom 200 after VDR role submitted, got %d", leaveOkCode)
	}
	var lockRemains bool
	const checkLockSQL = `SELECT EXISTS (SELECT 1 FROM tag_links tl JOIN tags tg ON tg.id = tl.tag_id WHERE tl.entry_type = 'file' AND tl.entry_id = $1::uuid AND tg.tag_type = 'locked')`
	if err := harness.pool.QueryRow(context.Background(), checkLockSQL, otherDoc.ID).Scan(&lockRemains); err != nil || lockRemains {
		testObj.Fatalf("expected LeaveRoom to release member file lock on %s, remains=%v err=%v", otherDoc.ID, lockRemains, err)
	}
}

func verifyR17RemoveMemberOwnerGuardAndGroupRestrictEviction(
	testObj *testing.T,
	harness *r7TestHarness,
	portalOwnerTok string,
	roomAdmAID string,
	roomAdmATok string,
	roomAdmBID string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	roomID := createR17Room(testObj, harness, roomAdmATok, "R17KickGroupRoom", access.ROOM_CUSTOM)
	grantR14RoomRole(testObj, harness, roomAdmATok, roomID, roomAdmBID, access.ROLE_ROOM_OWNER)
	_, thirdMgrTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, portalOwnerTok, "mgronly@r17.local", access.PORTAL_ROOM_ADMIN)
	var thirdMgrID string
	if err := harness.pool.QueryRow(context.Background(), "SELECT id::text FROM users WHERE email = 'mgronly@r17.local'").Scan(&thirdMgrID); err != nil {
		testObj.Fatalf("query thirdMgrID failed: %v", err)
	}
	grantR14RoomRole(testObj, harness, roomAdmATok, roomID, thirdMgrID, access.ROLE_ROOM_MANAGER)

	kickOwnerCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+roomAdmAID, portalOwnerTok, nil, nil)
	kickCoOwnerCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+roomAdmBID, thirdMgrTok, nil, nil)
	if kickOwnerCode != http.StatusForbidden || kickCoOwnerCode != http.StatusForbidden {
		testObj.Fatalf("expected kicking room.OwnerID (%d) and manager kicking room_owner grant (%d) blocked with 403", kickOwnerCode, kickCoOwnerCode)
	}
	assertR17GroupMemberEvictedWithRestrictGrant(testObj, harness, portalOwnerTok, roomID, roomAdmATok, memberID, memberTok)
}

func assertR17GroupMemberEvictedWithRestrictGrant(
	testObj *testing.T,
	harness *r7TestHarness,
	portalOwnerTok string,
	roomID string,
	roomOwnerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	_, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", portalOwnerTok, nil, map[string]any{
		"name": "R17RoomGroupAccess", "memberIds": []string{memberID},
	})
	grpID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", roomOwnerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": grpID, "shareRole": access.ROLE_EDITING,
	})
	preCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, memberTok, nil, nil)
	if preCode != http.StatusOK {
		testObj.Fatalf("expected group member readable before kick, got %d", preCode)
	}
	kickCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+memberID, roomOwnerTok, nil, nil)
	if kickCode != http.StatusOK {
		testObj.Fatalf("remove group-granted room member failed: %d", kickCode)
	}
	postCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, memberTok, nil, nil)
	if postCode != http.StatusForbidden {
		testObj.Fatalf("expected kicked group member blocked by explicit restrict grant (403), got %d", postCode)
	}
}

func verifyR17PeerAdminGuardAndPaidDowngradeRoomCheck(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminATok string,
	adminBID string,
	roomAdmID string,
	roomAdmTok string,
	adminAID string,
) {
	testObj.Helper()
	peerDowngradeCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+adminBID+"/role", adminATok, nil, map[string]any{
		"portalType": access.PORTAL_USER,
	})
	peerTermCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+adminBID+"/terminate", adminATok, nil, map[string]any{})
	if peerDowngradeCode != http.StatusForbidden || peerTermCode != http.StatusForbidden {
		testObj.Fatalf("expected peer admin downgrade (%d) and terminate (%d) blocked with 403", peerDowngradeCode, peerTermCode)
	}
	ownedRoomID := createR17Room(testObj, harness, roomAdmTok, "R17OwnedBeforeDowngrade", access.ROOM_EDITING)
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+ownedRoomID+"/archive", roomAdmTok, nil, map[string]any{})

	conflictCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+roomAdmID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_USER,
	})
	if conflictCode != http.StatusConflict {
		testObj.Fatalf("expected downgrading room_admin owning archived room blocked with 409, got %d", conflictCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+ownedRoomID+"/unarchive", roomAdmTok, nil, map[string]any{})
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+ownedRoomID+"/owner", roomAdmTok, nil, map[string]any{
		"newOwnerUserId": adminAID,
	})
	okDowngradeCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/people/"+roomAdmID+"/role", ownerTok, nil, map[string]any{
		"portalType": access.PORTAL_USER,
	})
	if okDowngradeCode != http.StatusOK {
		testObj.Fatalf("expected downgrade to succeed after transferring owned rooms, got %d", okDowngradeCode)
	}
}

func verifyR17TrashIsolationStreamBlockAndLinkInvalidation(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerUserTok string,
	peerUserID string,
	peerUserTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerUserTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	sharedDoc := harness.uploadRawBytes(myRootID, "trash-isolated.txt", ownerUserTok, []byte("confidential-before-trash"))

	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+sharedDoc.ID+"/subjects", ownerUserTok, nil, map[string]any{
		"subjectType": "user", "subjectId": peerUserID, "shareRole": access.ROLE_EDITING,
	})
	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+sharedDoc.ID+"/links", ownerUserTok, nil, map[string]any{
		"isPrimary": true, "shareRole": access.ROLE_READ,
	})
	extTok := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv).LinkToken

	dlURL := harness.httpSrv.URL + "/api/v1/files/" + sharedDoc.ID + "/download"
	fetchR16DownloadETagAndAssertStatus(testObj, dlURL, peerUserTok, "", http.StatusOK)
	assertR17ExternalLinkDownloadStatus(testObj, dlURL, extTok, http.StatusOK)

	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/files/"+sharedDoc.ID, ownerUserTok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("move shared file to trash failed: %d", delCode)
	}
	fetchR16DownloadETagAndAssertStatus(testObj, dlURL, peerUserTok, "", http.StatusForbidden)
	fetchR16DownloadETagAndAssertStatus(testObj, dlURL, ownerUserTok, "", http.StatusForbidden)
	assertR17ExternalLinkDownloadStatus(testObj, dlURL, extTok, http.StatusForbidden)

	_, trashEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@trash", ownerUserTok, nil, nil)
	if len(decodeData[vfs.FolderListing](testObj, trashEnv).Files) != 1 {
		testObj.Fatalf("expected owner still able to view file in @trash listing")
	}
}

func assertR17ExternalLinkDownloadStatus(testObj *testing.T, dlURL string, shareTok string, wantStatus int) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodGet, dlURL, nil)
	if err != nil {
		testObj.Fatalf("build link download req failed: %v", err)
	}
	req.Header.Set("X-DocSpace-Link-Token", shareTok)
	resp, doErr := http.DefaultClient.Do(req)
	if doErr != nil {
		testObj.Fatalf("do link download req failed: %v", doErr)
	}
	if closeErr := resp.Body.Close(); closeErr != nil {
		testObj.Logf("close link download body warning: %v", closeErr)
	}
	if resp.StatusCode != wantStatus {
		testObj.Fatalf("external link GET %s expected %d, got %d", dlURL, wantStatus, resp.StatusCode)
	}
}

func createR17Room(testObj *testing.T, harness *r7TestHarness, tok string, title string, roomType access.RoomType) string {
	testObj.Helper()
	codeStatus, env := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", tok, nil, map[string]any{
		"title": title, "roomType": roomType,
	})
	if codeStatus != http.StatusCreated {
		testObj.Fatalf("create room %q failed: %d %+v", title, codeStatus, env.Error)
	}
	return decodeData[map[string]any](testObj, env)["id"].(string)
}
