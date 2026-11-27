package httpapi_test

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

func TestStageR17ARoomInviteRoleGuardsArchiveSealingAndOwnerTransfer(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17a_rooms_it")
	adminRec, adminTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "admin@r17a.local", access.PORTAL_ADMIN)
	roomAdmARec, roomAdmATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "raa@r17a.local", access.PORTAL_ROOM_ADMIN)
	roomAdmBRec, roomAdmBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "rab@r17a.local", access.PORTAL_ROOM_ADMIN)
	tempIssuerRec, tempIssuerTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "tempiss@r17a.local", access.PORTAL_ROOM_ADMIN)
	memberRec, memberTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "mem@r17a.local", access.PORTAL_USER)

	verifyR17AInviteRoleBoundariesAndIssuerLiveCheck(testObj, harness, ownerTok, tempIssuerRec.ID, tempIssuerTok, roomAdmBRec.ID, roomAdmBTok, memberTok)
	verifyR17AArchivedRoomConflictSealingAndLifecycle(testObj, harness, roomAdmATok, roomAdmBRec.ID, memberRec.ID, memberTok)
	verifyR17AChangeRoomOwnerIdempotentCoOwnerCleanupAndAudit(testObj, harness, ownerTok, adminRec.ID, adminTok, roomAdmARec.ID, roomAdmATok, roomAdmBRec.ID)
	verifyR17AReassignCleansOldRoomOwnerGrant(testObj, harness, ownerTok, adminRec.ID)
}

func createR17ATestRoom(testObj *testing.T, harness *r7TestHarness, tok string, title string, roomType access.RoomType) string {
	testObj.Helper()
	codeStatus, env := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms", tok, nil, map[string]any{
		"title": title, "roomType": roomType,
	})
	if codeStatus != http.StatusCreated {
		testObj.Fatalf("create room %q failed: %d %+v", title, codeStatus, env.Error)
	}
	return decodeData[map[string]any](testObj, env)["id"].(string)
}

func verifyR17AInviteRoleBoundariesAndIssuerLiveCheck(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomAdmAID string,
	roomAdmATok string,
	roomAdmBID string,
	roomAdmBTok string,
	memberTok string,
) {
	testObj.Helper()
	pubRoomID := createR17ATestRoom(testObj, harness, roomAdmATok, "R17APublicInviteGuard", access.ROOM_PUBLIC)
	badRoomRoleCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+pubRoomID+"/invite-link", roomAdmATok, nil, map[string]any{
		"shareRole": access.ROLE_EDITING, "maxUseCount": 5,
	})
	if badRoomRoleCode != http.StatusBadRequest {
		testObj.Fatalf("expected public_room editing invite rejected with 400, got %d", badRoomRoleCode)
	}
	customRoomID := createR17ATestRoom(testObj, harness, roomAdmATok, "R17ACustomInviteGuard", access.ROOM_CUSTOM)
	grantR14RoomRole(testObj, harness, roomAdmATok, customRoomID, roomAdmBID, access.ROLE_ROOM_MANAGER)
	for _, invalidRole := range []string{"room_owner", "restrict", "none", "unknown_role"} {
		badCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+customRoomID+"/invite-link", roomAdmATok, nil, map[string]any{
			"shareRole": invalidRole, "maxUseCount": 5,
		})
		if badCode != http.StatusBadRequest {
			testObj.Fatalf("expected forbidden invite role %q rejected with 400, got %d", invalidRole, badCode)
		}
	}
	mgrCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+customRoomID+"/invite-link", roomAdmBTok, nil, map[string]any{
		"shareRole": access.ROLE_ROOM_MANAGER, "maxUseCount": 5,
	})
	if mgrCode != http.StatusForbidden {
		testObj.Fatalf("expected non-owner manager blocked from issuing room_manager invite (403), got %d", mgrCode)
	}
	assertR17AInviteConsumeChecksRoleAndActiveManagerIssuer(testObj, harness, ownerTok, customRoomID, roomAdmAID, roomAdmATok, roomAdmBTok, memberTok)
}

func assertR17AInviteConsumeChecksRoleAndActiveManagerIssuer(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomID string,
	issuerID string,
	issuerTok string,
	otherMgrTok string,
	memberTok string,
) {
	testObj.Helper()
	ctx := context.Background()
	_, invEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", otherMgrTok, nil, map[string]any{
		"shareRole": access.ROLE_EDITING, "maxUseCount": 10,
	})
	mgrInviteTok := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv).LinkToken
	grantR14RoomRole(testObj, harness, issuerTok, roomID, extractR17AUserIDByToken(testObj, harness, otherMgrTok), access.ROLE_EDITING)
	demotedCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", memberTok, nil, map[string]any{"token": mgrInviteTok})
	if demotedCode != http.StatusForbidden {
		testObj.Fatalf("expected invite rejected (403) when issuer lost CanManageRoom, got %d", demotedCode)
	}
	_, ownerInvEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", issuerTok, nil, map[string]any{
		"shareRole": access.ROLE_READ, "maxUseCount": 10,
	})
	ownerInvTok := decodeData[vfs.RoomInviteLinkRecord](testObj, ownerInvEnv).LinkToken
	if _, err := harness.pool.Exec(ctx, "UPDATE access_grants SET share_role = 'room_owner' WHERE link_token = $1", ownerInvTok); err != nil {
		testObj.Fatalf("tamper invite share_role failed: %v", err)
	}
	tamperAccCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", memberTok, nil, map[string]any{"token": ownerInvTok})
	if tamperAccCode != http.StatusForbidden {
		testObj.Fatalf("expected tampered room_owner invite rejected on accept (403), got %d", tamperAccCode)
	}
	if _, err := harness.pool.Exec(ctx, "UPDATE access_grants SET share_role = 'read' WHERE link_token = $1", ownerInvTok); err != nil {
		testObj.Fatalf("restore invite share_role failed: %v", err)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+issuerID+"/terminate", ownerTok, nil, nil)
	termAccCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", memberTok, nil, map[string]any{"token": ownerInvTok})
	if termAccCode != http.StatusForbidden {
		testObj.Fatalf("expected terminated issuer invite rejected (403), got %d", termAccCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+issuerID+"/restore", ownerTok, nil, nil)
}

func extractR17AUserIDByToken(testObj *testing.T, harness *r7TestHarness, bearerTok string) string {
	testObj.Helper()
	codeStatus, meEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", bearerTok, nil, nil)
	if codeStatus != http.StatusOK {
		testObj.Fatalf("get /auth/me failed: %d", codeStatus)
	}
	return decodeData[map[string]any](testObj, meEnv)["id"].(string)
}

func verifyR17AArchivedRoomConflictSealingAndLifecycle(
	testObj *testing.T,
	harness *r7TestHarness,
	roomOwnerTok string,
	newOwnerID string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	roomID := createR17ATestRoom(testObj, harness, roomOwnerTok, "R17AArchiveSealedRoom", access.ROOM_EDITING)
	grantR14RoomRole(testObj, harness, roomOwnerTok, roomID, memberID, access.ROLE_EDITING)
	_, invEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/rooms/"+roomID+"/invite-link", roomOwnerTok, nil, map[string]any{
		"shareRole": access.ROLE_READ, "maxUseCount": 5,
	})
	inviteTok := decodeData[vfs.RoomInviteLinkRecord](testObj, invEnv).LinkToken

	archCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/archive", roomOwnerTok, nil, map[string]any{})
	if archCode != http.StatusOK {
		testObj.Fatalf("archive room failed: %d", archCode)
	}
	assertR17AArchivedRoomBlocksAllWritesWith409(testObj, harness, roomID, roomOwnerTok, newOwnerID, memberID, memberTok, inviteTok)
}

func assertR17AArchivedRoomBlocksAllWritesWith409(
	testObj *testing.T,
	harness *r7TestHarness,
	roomID string,
	roomOwnerTok string,
	newOwnerID string,
	memberID string,
	memberTok string,
	inviteTok string,
) {
	testObj.Helper()
	updCode, _ := harness.reqWithHeaders(http.MethodPatch, "/api/v1/rooms/"+roomID, roomOwnerTok, nil, map[string]any{"title": "BlockedTitle"})
	xferCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", roomOwnerTok, nil, map[string]any{"newOwnerUserId": newOwnerID})
	leaveCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/leave", memberTok, nil, map[string]any{})
	joinCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/room-invites/accept", memberTok, nil, map[string]any{"token": inviteTok})
	kickCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+memberID, roomOwnerTok, nil, nil)
	if updCode != http.StatusConflict || xferCode != http.StatusConflict || leaveCode != http.StatusConflict || joinCode != http.StatusConflict || kickCode != http.StatusConflict {
		testObj.Fatalf("expected archived room operations blocked with 409, got upd=%d xfer=%d leave=%d join=%d kick=%d", updCode, xferCode, leaveCode, joinCode, kickCode)
	}
	unarchCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/unarchive", roomOwnerTok, nil, map[string]any{})
	if unarchCode != http.StatusOK {
		testObj.Fatalf("expected UnarchiveRoom allowed (200), got %d", unarchCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/archive", roomOwnerTok, nil, map[string]any{})
	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID, roomOwnerTok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("expected DeleteRoom allowed on archived room (200), got %d", delCode)
	}
}

func verifyR17AChangeRoomOwnerIdempotentCoOwnerCleanupAndAudit(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminID string,
	adminTok string,
	roomAdmAID string,
	roomAdmATok string,
	roomAdmBID string,
) {
	testObj.Helper()
	roomID := createR17ATestRoom(testObj, harness, roomAdmATok, "R17AOwnerTransferRoom", access.ROOM_CUSTOM)
	docFile := harness.uploadRawBytes(roomID, "owner-collab.docx", roomAdmATok, []byte("collab-owner"))
	grantR14RoomRole(testObj, harness, roomAdmATok, roomID, adminID, access.ROLE_ROOM_OWNER)

	selfCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", roomAdmATok, nil, map[string]any{
		"newOwnerUserId": roomAdmAID,
	})
	if selfCode != http.StatusOK {
		testObj.Fatalf("expected idempotent self ChangeRoomOwner 200, got %d", selfCode)
	}
	var selfRole string
	if err := harness.pool.QueryRow(context.Background(), "SELECT share_role FROM access_grants WHERE entry_id = $1::uuid AND subject_type = 'user' AND subject_id = $2::uuid", roomID, roomAdmAID).Scan(&selfRole); err != nil || selfRole != string(access.ROLE_ROOM_OWNER) {
		testObj.Fatalf("expected self owner not downgraded to room_manager, got %q (err=%v)", selfRole, err)
	}
	assertR17AOwnerTransferDemotesOthersAndAudits(testObj, harness, ownerTok, adminTok, roomID, docFile.ID, roomAdmATok, roomAdmBID)
}

func assertR17AOwnerTransferDemotesOthersAndAudits(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	adminTok string,
	roomID string,
	docID string,
	oldOwnerTok string,
	newOwnerID string,
) {
	testObj.Helper()
	adminWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+adminTok)
	defer adminWS.Close()
	readR17AUntilCollabFrame(testObj, adminWS, "collab:roster")

	xferCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+roomID+"/owner", oldOwnerTok, nil, map[string]any{
		"newOwnerUserId": newOwnerID,
	})
	if xferCode != http.StatusOK {
		testObj.Fatalf("transfer room owner failed: %d", xferCode)
	}
	readR17AUntilCollabFrame(testObj, adminWS, "collab:roster")
	var ownerCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM access_grants WHERE entry_type = 'folder' AND entry_id = $1::uuid AND share_role = 'room_owner'", roomID).Scan(&ownerCount); err != nil || ownerCount != 1 {
		testObj.Fatalf("expected single room_owner grant after transfer, got %d (err=%v)", ownerCount, err)
	}
	var auditCount int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM audit_events WHERE action = 'room.change_owner' AND entry_id = $1::uuid", roomID).Scan(&auditCount); err != nil || auditCount < 1 {
		testObj.Fatalf("expected room.change_owner audit recorded, got count=%d err=%v", auditCount, err)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID, ownerTok, nil, nil)
}

func verifyR17AReassignCleansOldRoomOwnerGrant(testObj *testing.T, harness *r7TestHarness, ownerTok string, targetAdminID string) {
	testObj.Helper()
	leaverRec, leaverTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "leaver@r17a.local", access.PORTAL_ROOM_ADMIN)
	roomID := createR17ATestRoom(testObj, harness, leaverTok, "R17AReassignRoom", access.ROOM_EDITING)

	termCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+leaverRec.ID+"/terminate", ownerTok, nil, nil)
	if termCode != http.StatusOK {
		testObj.Fatalf("terminate leaver failed: %d", termCode)
	}
	reasCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/people/"+leaverRec.ID+"/reassign", ownerTok, nil, map[string]any{
		"targetAdminUserId": targetAdminID,
	})
	if reasCode != http.StatusOK {
		testObj.Fatalf("reassign user data failed: %d", reasCode)
	}
	var oldOwnerGrants, totalOwnerGrants int
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM access_grants WHERE entry_id = $1::uuid AND subject_id = $2::uuid AND share_role = 'room_owner'", roomID, leaverRec.ID).Scan(&oldOwnerGrants); err != nil || oldOwnerGrants != 0 {
		testObj.Fatalf("expected terminated user room_owner grant cleaned, got %d err=%v", oldOwnerGrants, err)
	}
	if err := harness.pool.QueryRow(context.Background(), "SELECT COUNT(*) FROM access_grants WHERE entry_id = $1::uuid AND share_role = 'room_owner'", roomID).Scan(&totalOwnerGrants); err != nil || totalOwnerGrants != 1 {
		testObj.Fatalf("expected exactly 1 room_owner grant for targetAdmin, got %d err=%v", totalOwnerGrants, err)
	}
}

func TestStageR17ARemoveAndLeaveRoomGuardsGroupRestrictAndLocks(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17a_kick_leave_it")
	roomAdmARec, roomAdmATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "kickraa@r17a.local", access.PORTAL_ROOM_ADMIN)
	roomAdmBRec, roomAdmBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "kickrab@r17a.local", access.PORTAL_ROOM_ADMIN)
	mgrRec, mgrTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "kickmgr@r17a.local", access.PORTAL_ROOM_ADMIN)
	userARec, userATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "kickua@r17a.local", access.PORTAL_USER)
	userBRec, userBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "leaveub@r17a.local", access.PORTAL_USER)

	verifyR17ARemoveMemberGuardsGroupRestrictAndLockRelease(testObj, harness, ownerTok, roomAdmARec.ID, roomAdmATok, roomAdmBRec.ID, roomAdmBTok, mgrRec.ID, mgrTok, userARec.ID, userATok)
	verifyR17ALeaveRoomBlocksVdrAndGroupInheritanceAndReleasesLocks(testObj, harness, ownerTok, userBRec.ID, userBTok)
}

func verifyR17ARemoveMemberGuardsGroupRestrictAndLockRelease(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomOwnerID string,
	roomOwnerTok string,
	coOwnerID string,
	_ string,
	mgrID string,
	mgrTok string,
	groupMemberID string,
	groupMemberTok string,
) {
	testObj.Helper()
	roomID := createR17ATestRoom(testObj, harness, roomOwnerTok, "R17AKickRoom", access.ROOM_CUSTOM)
	grantR14RoomRole(testObj, harness, roomOwnerTok, roomID, coOwnerID, access.ROLE_ROOM_OWNER)
	grantR14RoomRole(testObj, harness, roomOwnerTok, roomID, mgrID, access.ROLE_ROOM_MANAGER)

	kickOwnerCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+roomOwnerID, ownerTok, nil, nil)
	kickSelfCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+mgrID, mgrTok, nil, nil)
	kickCoOwnerCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+coOwnerID, mgrTok, nil, nil)
	if kickOwnerCode != http.StatusForbidden || kickSelfCode != http.StatusForbidden || kickCoOwnerCode != http.StatusForbidden {
		testObj.Fatalf("expected kick owner/self/co-owner blocked with 403, got owner=%d self=%d co=%d", kickOwnerCode, kickSelfCode, kickCoOwnerCode)
	}
	assertR17AKickGroupMemberAppliesRestrictReleasesLockAndAllowsRegrant(testObj, harness, ownerTok, roomID, roomOwnerTok, groupMemberID, groupMemberTok)
}

func assertR17AKickGroupMemberAppliesRestrictReleasesLockAndAllowsRegrant(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	roomID string,
	roomOwnerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	grpID := createR15GroupWithMember(testObj, harness, ownerTok, "R17ARoomDept", memberID)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", roomOwnerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": grpID, "shareRole": access.ROLE_EDITING,
	})
	docFile := harness.uploadRawBytes(roomID, "kicked-locked.docx", roomOwnerTok, []byte("lock-before-kick"))
	lockCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+docFile.ID+"/lock", memberTok, nil, map[string]any{"enabled": true})
	if lockCode != http.StatusOK {
		testObj.Fatalf("group member lock file failed: %d", lockCode)
	}
	kickCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/rooms/"+roomID+"/members/"+memberID, roomOwnerTok, nil, nil)
	if kickCode != http.StatusOK {
		testObj.Fatalf("kick group member failed: %d", kickCode)
	}
	blockedCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, memberTok, nil, nil)
	if blockedCode != http.StatusForbidden {
		testObj.Fatalf("expected kicked group member blocked by restrict grant (403), got %d", blockedCode)
	}
	assertR17AFileUnlockedInDB(testObj, harness, docFile.ID)
	grantR14RoomRole(testObj, harness, roomOwnerTok, roomID, memberID, access.ROLE_READ)
	reopenCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/folders/"+roomID, memberTok, nil, nil)
	if reopenCode != http.StatusOK {
		testObj.Fatalf("expected explicit re-grant to override restrict and restore access (200), got %d", reopenCode)
	}
}

func assertR17AFileUnlockedInDB(testObj *testing.T, harness *r7TestHarness, fileID string) {
	testObj.Helper()
	var isLocked bool
	const checkSQL = `SELECT EXISTS (SELECT 1 FROM tag_links tl JOIN tags t ON t.id = tl.tag_id WHERE tl.entry_type = 'file' AND tl.entry_id = $1::uuid AND t.tag_type = 'locked')`
	if err := harness.pool.QueryRow(context.Background(), checkSQL, fileID).Scan(&isLocked); err != nil || isLocked {
		testObj.Fatalf("expected file %s unlocked in DB, isLocked=%v err=%v", fileID, isLocked, err)
	}
}

func verifyR17ALeaveRoomBlocksVdrAndGroupInheritanceAndReleasesLocks(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	vdrID := createR17ATestRoom(testObj, harness, ownerTok, "R17ALeaveVdr", access.ROOM_VDR)
	grpID := createR15GroupWithMember(testObj, harness, ownerTok, "R17ALeaveDept", memberID)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+vdrID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": grpID, "shareRole": access.ROLE_EDITING,
	})
	grpLeaveCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+vdrID+"/leave", memberTok, nil, map[string]any{})
	if grpLeaveCode != http.StatusConflict {
		testObj.Fatalf("expected group-inherited member blocked from fake leave with 409, got %d", grpLeaveCode)
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/groups/"+grpID, ownerTok, nil, nil)
	grantR14RoomRole(testObj, harness, ownerTok, vdrID, memberID, access.ROLE_EDITING)

	pdfForm := harness.uploadRawBytes(vdrID, "vdr-duty.pdf", ownerTok, []byte("%PDF-1.4 form"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+pdfForm.ID+"/lock", memberTok, nil, map[string]any{"enabled": true})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/forms/"+pdfForm.ID+"/roles", ownerTok, nil, map[string]any{
		"assignments": []vfs.VDRRoleAssignmentInput{{RoleName: "Approver", UserID: memberID, RoleColor: "16a34a", SequenceNum: 1}},
	})
	vdrLeaveCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+vdrID+"/leave", memberTok, nil, map[string]any{})
	if vdrLeaveCode != http.StatusConflict {
		testObj.Fatalf("expected pending VDR role to block LeaveRoom with 409, got %d", vdrLeaveCode)
	}
	harness.reqWithHeaders(http.MethodPost, "/api/v1/forms/"+pdfForm.ID+"/roles/Approver", memberTok, nil, map[string]any{"action": "submit"})
	noteDoc := harness.uploadRawBytes(vdrID, "leave-unlock.docx", ownerTok, []byte("unlock-on-leave"))
	harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+noteDoc.ID+"/lock", memberTok, nil, map[string]any{"enabled": true})
	okLeaveCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/rooms/"+vdrID+"/leave", memberTok, nil, map[string]any{})
	if okLeaveCode != http.StatusOK {
		testObj.Fatalf("expected LeaveRoom 200 after submitting VDR role, got %d", okLeaveCode)
	}
	assertR17AFileUnlockedInDB(testObj, harness, noteDoc.ID)
}

func TestStageR17ATrashIsolationSubtreeCollabEvictionAndFileLockRace(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17a_trash_lock_it")
	peerARec, peerATok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "peera@r17a.local", access.PORTAL_USER)
	peerBRec, peerBTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "peerb@r17a.local", access.PORTAL_USER)

	verifyR17ATrashStrictIsolationStreamsEditorAndSubtreeCollabEviction(testObj, harness, ownerTok, peerARec.ID, peerATok, peerBTok)
	verifyR17AConcurrentFileLockExclusivityAndBulkUnlockCleanup(testObj, harness, ownerTok, peerARec.ID, peerATok, peerBRec.ID, peerBTok)
}

func verifyR17ATrashStrictIsolationStreamsEditorAndSubtreeCollabEviction(
	testObj *testing.T,
	harness *r7TestHarness,
	portalAdminTok string,
	userAID string,
	userATok string,
	userBTok string,
) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", userATok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	_, subEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/folders/"+myRootID+"/subfolders", userATok, nil, map[string]any{"title": "R17ATrashTree"})
	subFolderID := decodeData[vfs.FolderEntry](testObj, subEnv).ID
	docFile := harness.uploadRawBytes(subFolderID, "trash-guard.docx", userATok, []byte("secret-v1"))

	userBID := extractR17AUserIDByToken(testObj, harness, userBTok)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+subFolderID+"/subjects", userATok, nil, map[string]any{
		"subjectType": "user", "subjectId": userBID, "shareRole": access.ROLE_READ,
	})
	_, linkEnv := harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/file/"+docFile.ID+"/links", userATok, nil, map[string]any{
		"isPrimary": true, "shareRole": access.ROLE_READ,
	})
	shareTok := decodeData[vfs.ExternalLinkRecord](testObj, linkEnv).LinkToken

	readerWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docFile.ID+"?accessToken="+userBTok)
	defer readerWS.Close()
	readR17AUntilCollabFrame(testObj, readerWS, "collab:roster")

	delCode, _ := harness.reqWithHeaders(http.MethodDelete, "/api/v1/folders/"+subFolderID, userATok, nil, nil)
	if delCode != http.StatusOK {
		testObj.Fatalf("delete personal folder into trash failed: %d (owner=%s)", delCode, userAID)
	}
	dropMsg := readR17AUntilCollabFrame(testObj, readerWS, "collab:drop")
	if dropMsg.FileID != docFile.ID {
		testObj.Fatalf("expected subtree collab session evicted on folder trash, got %+v", dropMsg)
	}
	assertR17ATrashedFileBlockedAcrossAllEndpoints(testObj, harness, docFile.ID, userATok, userBTok, portalAdminTok, shareTok)
}

func assertR17ATrashedFileBlockedAcrossAllEndpoints(
	testObj *testing.T,
	harness *r7TestHarness,
	fileID string,
	ownerUserTok string,
	sharedUserTok string,
	portalAdminTok string,
	shareTok string,
) {
	testObj.Helper()
	dlCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+fileID+"/download", ownerUserTok, nil, nil)
	edReadCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+fileID+"/download?editorRead=1", ownerUserTok, nil, nil)
	verDlCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+fileID+"/versions/1/download", ownerUserTok, nil, nil)
	ticketCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/files/"+fileID+"/stream-ticket", ownerUserTok, nil, map[string]any{})
	openEdCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/open", ownerUserTok, nil, map[string]any{})
	sharedDlCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+fileID+"/download", sharedUserTok, nil, nil)
	adminTrashCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/files/"+fileID+"/download", portalAdminTok, nil, nil)
	linkOpenCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/editor/"+fileID+"/open", "", map[string]string{"X-DocSpace-Link-Token": shareTok}, map[string]any{})
	if dlCode < 400 || edReadCode < 400 || verDlCode < 400 || ticketCode < 400 || openEdCode < 400 || sharedDlCode < 400 || adminTrashCode < 400 || linkOpenCode < 400 {
		testObj.Fatalf("expected all trash streams/editor/tickets blocked, got dl=%d edRead=%d ver=%d ticket=%d open=%d shared=%d admin=%d link=%d",
			dlCode, edReadCode, verDlCode, ticketCode, openEdCode, sharedDlCode, adminTrashCode, linkOpenCode)
	}
	_, trashEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@trash", ownerUserTok, nil, nil)
	trashFolders := decodeData[vfs.FolderListing](testObj, trashEnv).Folders
	if len(trashFolders) != 1 || trashFolders[0].Capabilities.CanDownload || trashFolders[0].Capabilities.CanEditExisting || trashFolders[0].Capabilities.CanManageACL {
		testObj.Fatalf("expected owner @trash item strictly restricted (no download/edit/share), got %+v", trashFolders)
	}
}

func verifyR17AConcurrentFileLockExclusivityAndBulkUnlockCleanup(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	userAID string,
	userATok string,
	userBID string,
	userBTok string,
) {
	testObj.Helper()
	roomID := createR17ATestRoom(testObj, harness, ownerTok, "R17ALockRaceRoom", access.ROOM_EDITING)
	grantR14RoomRole(testObj, harness, ownerTok, roomID, userAID, access.ROLE_EDITING)
	grantR14RoomRole(testObj, harness, ownerTok, roomID, userBID, access.ROLE_EDITING)
	docFile := harness.uploadRawBytes(roomID, "concurrent-lock.docx", ownerTok, []byte("lock-race"))

	tokens := []string{ownerTok, userATok, userBTok}
	gate := make(chan struct{})
	var waitGrp sync.WaitGroup
	var winCount, conflictCount atomic.Int32
	for _, callerTok := range tokens {
		waitGrp.Add(1)
		go func(tokVal string) {
			defer waitGrp.Done()
			<-gate
			codeStatus, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+docFile.ID+"/lock", tokVal, nil, map[string]any{"enabled": true})
			if codeStatus == http.StatusOK {
				winCount.Add(1)
			} else if codeStatus == http.StatusConflict {
				conflictCount.Add(1)
			}
		}(callerTok)
	}
	close(gate)
	waitGrp.Wait()
	if winCount.Load() != 1 || conflictCount.Load() != 2 {
		testObj.Fatalf("expected 1 lock winner and 2 conflicts, got win=%d conflict=%d", winCount.Load(), conflictCount.Load())
	}
	unlockCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/files/"+docFile.ID+"/lock", ownerTok, nil, map[string]any{"enabled": false})
	if unlockCode != http.StatusOK {
		testObj.Fatalf("room owner unlock failed: %d", unlockCode)
	}
	assertR17AFileUnlockedInDB(testObj, harness, docFile.ID)
}

func TestStageR17AAsyncOrphanRecoveryCancelMethodsAndCollabLiveChecks(testObj *testing.T) {
	harness, ownerTok := setupStageR7Harness(testObj, "stage_r17a_async_collab_it")
	workerRec, workerTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "asyncw@r17a.local", access.PORTAL_USER)
	collabUserRec, collabUserTok := createR6MemberAndLogin(testObj, harness.r5TestHarness, ownerTok, "collabu@r17a.local", access.PORTAL_USER)

	verifyR17AAsyncStartupSweepAndExportedCancelMethods(testObj, harness, workerRec.ID, workerTok)
	verifyR17AGroupAddUpgradeAndAppendCollabOpLogGuards(testObj, harness, ownerTok, collabUserRec.ID, collabUserTok)
}

func verifyR17AAsyncStartupSweepAndExportedCancelMethods(
	testObj *testing.T,
	harness *r7TestHarness,
	userID string,
	userTok string,
) {
	testObj.Helper()
	ctx := context.Background()
	for i := 0; i < vfs.MAX_ACTIVE_OPS_PER_USER; i++ {
		if _, err := harness.pool.Exec(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'copy', 'running', 30, '{}'::jsonb)`, userID); err != nil {
			testObj.Fatalf("seed orphan running op failed: %v", err)
		}
	}
	var chunkOpID string
	if err := harness.pool.QueryRow(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'chunk_upload', 'running', 50, '{}'::jsonb) RETURNING id::text`, userID).Scan(&chunkOpID); err != nil {
		testObj.Fatalf("seed chunk_upload op failed: %v", err)
	}
	runner := newR17AStandaloneTaskRunner(testObj, harness)
	defer runner.Shutdown()

	var chunkStatus string
	if err := harness.pool.QueryRow(ctx, "SELECT status FROM async_operations WHERE id = $1::uuid", chunkOpID).Scan(&chunkStatus); err != nil || chunkStatus != "running" {
		testObj.Fatalf("expected chunk_upload untouched on startup recovery, got %q err=%v", chunkStatus, err)
	}
	submitCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/ops", userTok, nil, vfs.SubmitBulkOpInput{OpType: "empty_trash"})
	if submitCode != http.StatusAccepted {
		testObj.Fatalf("expected async quota released after startup orphan recovery, got %d", submitCode)
	}
	assertR17ASweepAndCancelUserAndAllMethods(testObj, harness, runner, userID)
}

func assertR17ASweepAndCancelUserAndAllMethods(
	testObj *testing.T,
	harness *r7TestHarness,
	runner *vfs.AsyncTaskRunner,
	userID string,
) {
	testObj.Helper()
	ctx := context.Background()
	var staleID, userOpID, globalOpID string
	if err := harness.pool.QueryRow(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json, updated_at) VALUES ($1::uuid, 'move', 'running', 10, '{}'::jsonb, NOW() - INTERVAL '3 hours') RETURNING id::text`, userID).Scan(&staleID); err != nil {
		testObj.Fatalf("insert 3h stale op failed: %v", err)
	}
	reclaimed, _, sweepErr := runner.SweepOperations(ctx, 2*time.Hour, 24*time.Hour, 6*time.Hour)
	if sweepErr != nil || reclaimed < 1 {
		testObj.Fatalf("expected 2h sweep to reclaim stale op, reclaimed=%d err=%v", reclaimed, sweepErr)
	}
	if err := harness.pool.QueryRow(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'archive_zip', 'running', 15, '{}'::jsonb) RETURNING id::text`, userID).Scan(&userOpID); err != nil {
		testObj.Fatalf("insert user op failed: %v", err)
	}
	runner.CancelUserOperations(userID)
	assertR17AAsyncOpStatusEquals(testObj, harness, userOpID, "failed")

	if err := harness.pool.QueryRow(ctx, `INSERT INTO async_operations (owner_id, op_type, status, progress, payload_json) VALUES ($1::uuid, 'copy', 'created', 0, '{}'::jsonb) RETURNING id::text`, userID).Scan(&globalOpID); err != nil {
		testObj.Fatalf("insert global op failed: %v", err)
	}
	runner.CancelAllOperations()
	assertR17AAsyncOpStatusEquals(testObj, harness, globalOpID, "failed")
}

func newR17AStandaloneTaskRunner(testObj *testing.T, harness *r7TestHarness) *vfs.AsyncTaskRunner {
	testObj.Helper()
	blobStore, err := storage.NewBlobStorage(harness.storageRoot)
	if err != nil {
		testObj.Fatalf("new blob storage failed: %v", err)
	}
	svc := vfs.NewService(harness.pool, blobStore, storage.NewChunkUploadManager(blobStore), "r17a-test-jwt-secret-key-32bytes")
	return vfs.NewAsyncTaskRunner(context.Background(), svc)
}

func assertR17AAsyncOpStatusEquals(testObj *testing.T, harness *r7TestHarness, opID string, wantStatus string) {
	testObj.Helper()
	var gotStatus string
	if err := harness.pool.QueryRow(context.Background(), "SELECT status FROM async_operations WHERE id = $1::uuid", opID).Scan(&gotStatus); err != nil || gotStatus != wantStatus {
		testObj.Fatalf("expected async op %s status=%q, got %q (err=%v)", opID, wantStatus, gotStatus, err)
	}
}

func verifyR17AGroupAddUpgradeAndAppendCollabOpLogGuards(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	roomID := createR17ATestRoom(testObj, harness, ownerTok, "R17ACollabGuardRoom", access.ROOM_EDITING)
	docFile := harness.uploadRawBytes(roomID, "collab-guard.docx", ownerTok, []byte("collab-v1"))
	readersGrpID := createR15GroupWithMember(testObj, harness, ownerTok, "R17ACollabReaders", memberID)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": readersGrpID, "shareRole": access.ROLE_READ,
	})

	_, grpEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups", ownerTok, nil, auth.CreateGroupInput{Name: "R17ACollabWriters"})
	grpID := decodeData[map[string]any](testObj, grpEnv)["id"].(string)
	harness.reqWithHeaders(http.MethodPut, "/api/v1/acl/folder/"+roomID+"/subjects", ownerTok, nil, map[string]any{
		"subjectType": "group", "subjectId": grpID, "shareRole": access.ROLE_EDITING,
	})

	memberWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docFile.ID+"?accessToken="+memberTok)
	defer memberWS.Close()
	readR17AUntilCollabFrame(testObj, memberWS, "collab:roster")

	addCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/groups/"+grpID+"/members", ownerTok, nil, map[string]any{
		"userIds": []string{memberID},
	})
	if addCode != http.StatusOK {
		testObj.Fatalf("add group members with userIds failed: %d", addCode)
	}
	readR17AUntilCollabFrame(testObj, memberWS, "collab:upgrade")
	assertR17ACollabOpBlockedAndEvictedOnArchiveAndInactive(testObj, harness, ownerTok, memberWS, roomID, docFile.ID, memberID, memberTok)
}

func assertR17ACollabOpBlockedAndEvictedOnArchiveAndInactive(
	testObj *testing.T,
	harness *r7TestHarness,
	ownerTok string,
	memberWS *realtime.WSConn,
	roomID string,
	docID string,
	memberID string,
	memberTok string,
) {
	testObj.Helper()
	ctx := context.Background()
	writeR17ACollabOp(testObj, memberWS, `{"ops":["valid-after-upgrade"]}`)
	time.Sleep(80 * time.Millisecond)

	var validCount int
	if err := harness.pool.QueryRow(ctx, "SELECT COUNT(*) FROM collab_ops_log WHERE file_id = $1::uuid", docID).Scan(&validCount); err != nil || validCount != 1 {
		testObj.Fatalf("expected 1 persisted collab op after group upgrade, got %d err=%v", validCount, err)
	}
	if _, err := harness.pool.Exec(ctx, "UPDATE folders SET root_folder_type = 'archive_root' WHERE id = $1::uuid", roomID); err != nil {
		testObj.Fatalf("set room archive_root in db failed: %v", err)
	}
	writeR17ACollabOp(testObj, memberWS, `{"ops":["blocked-in-archive"]}`)
	rejArch := readR17AUntilCollabFrame(testObj, memberWS, "collab:rejected")
	if !strings.Contains(strings.ToLower(rejArch.Reason), "archiv") {
		testObj.Fatalf("expected archive rejection reason, got %q", rejArch.Reason)
	}
	readR17AUntilCollabFrame(testObj, memberWS, "collab:drop")

	if _, err := harness.pool.Exec(ctx, "UPDATE folders SET root_folder_type = 'virtual_rooms_root' WHERE id = $1::uuid", roomID); err != nil {
		testObj.Fatalf("restore room root_folder_type failed: %v", err)
	}
	secondWS := dialTestWebSocket(testObj, harness.httpSrv.URL, "/ws/collab/"+docID+"?accessToken="+memberTok)
	defer secondWS.Close()
	readR17AUntilCollabFrame(testObj, secondWS, "collab:roster")
	if _, err := harness.pool.Exec(ctx, "UPDATE users SET status = 'terminated' WHERE id = $1::uuid", memberID); err != nil {
		testObj.Fatalf("mark user terminated in db failed: %v", err)
	}
	writeR17ACollabOp(testObj, secondWS, `{"ops":["blocked-when-terminated"]}`)
	readR17AUntilCollabFrame(testObj, secondWS, "collab:rejected")
	readR17AUntilCollabFrame(testObj, secondWS, "collab:drop")

	var finalCount int
	if err := harness.pool.QueryRow(ctx, "SELECT COUNT(*) FROM collab_ops_log WHERE file_id = $1::uuid", docID).Scan(&finalCount); err != nil || finalCount != 1 {
		testObj.Fatalf("expected collab_ops_log unchanged at 1 after archive/inactive rejections, got %d err=%v", finalCount, err)
	}
}

func writeR17ACollabOp(testObj *testing.T, wsConn *realtime.WSConn, opLabel string) {
	testObj.Helper()
	err := wsConn.WriteMaskedClientJSON(map[string]any{
		"type":    "collab:op",
		"opKind":  "delta",
		"payload": map[string]any{"ops": []string{opLabel}},
	})
	if err != nil {
		testObj.Fatalf("write masked collab:op failed: %v", err)
	}
}

func readR17AUntilCollabFrame(testObj *testing.T, wsConn *realtime.WSConn, wantType string) realtime.CollabWireMessage {
	testObj.Helper()
	return readUntilMessageType(testObj, wsConn, wantType)
}
