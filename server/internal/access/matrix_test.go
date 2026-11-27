package access_test

import (
	"net/http"
	"testing"

	"weboffice/docspace-server/internal/access"
)

func TestPortalCapabilitiesAndRoleNormalization(testObj *testing.T) {
	ownerCaps := access.ResolvePortalCapabilities(access.PORTAL_OWNER)
	if !ownerCaps.IsPaidSeat || !ownerCaps.CanManagePortal || !ownerCaps.CanManageAllUsers || !ownerCaps.HasPersonalSpace {
		testObj.Fatalf("unexpected owner capabilities: %+v", ownerCaps)
	}
	roomAdminCaps := access.ResolvePortalCapabilities(access.PORTAL_ROOM_ADMIN)
	if !roomAdminCaps.IsPaidSeat || roomAdminCaps.CanManageAllUsers || !roomAdminCaps.CanManageOwnGuests {
		testObj.Fatalf("unexpected room_admin capabilities: %+v", roomAdminCaps)
	}
	guestCaps := access.ResolvePortalCapabilities(access.PORTAL_GUEST)
	if guestCaps.IsPaidSeat || guestCaps.HasPersonalSpace || guestCaps.CanCreateRooms {
		testObj.Fatalf("guest must have zero paid/personal/room creation capabilities: %+v", guestCaps)
	}
	assertNormalizedRoles(testObj)
}

func assertNormalizedRoles(testObj *testing.T) {
	testObj.Helper()
	cases := []struct {
		name      string
		userType  access.PortalUserType
		roomType  access.RoomType
		requested access.ShareRole
		expected  access.ShareRole
	}{
		{"free user downgraded from room_manager in custom room", access.PORTAL_USER, access.ROOM_CUSTOM, access.ROLE_ROOM_MANAGER, access.ROLE_CONTENT_CREATOR},
		{"guest downgraded from content_creator in custom room", access.PORTAL_GUEST, access.ROOM_CUSTOM, access.ROLE_CONTENT_CREATOR, access.ROLE_EDITING},
		{"public room clamps editing to read for regular member", access.PORTAL_USER, access.ROOM_PUBLIC, access.ROLE_EDITING, access.ROLE_READ},
		{"filling forms room clamps editing to fill_forms", access.PORTAL_GUEST, access.ROOM_FILLING_FORMS, access.ROLE_EDITING, access.ROLE_FILL_FORMS},
		{"editing room clamps comment to read", access.PORTAL_USER, access.ROOM_EDITING, access.ROLE_COMMENT, access.ROLE_READ},
		{"vdr preserves custom_filter", access.PORTAL_USER, access.ROOM_VDR, access.ROLE_CUSTOM_FILTER, access.ROLE_CUSTOM_FILTER},
	}
	for _, tc := range cases {
		got := access.NormalizeRoleForUserAndRoom(tc.userType, tc.roomType, tc.requested)
		if got != tc.expected {
			testObj.Fatalf("%s: got %s, want %s", tc.name, got, tc.expected)
		}
	}
}

func TestWatermarkAndDenyDownloadForceZeroDownload(testObj *testing.T) {
	editorCaps := access.EvaluateEntryCapabilities(access.PORTAL_USER, access.ROOM_VDR, access.ROLE_EDITING, false, true)
	if !editorCaps.CanEditExisting || editorCaps.CanDownload {
		testObj.Fatalf("expected VDR watermark to zero out CanDownload for editor: %+v", editorCaps)
	}
	managerCaps := access.EvaluateEntryCapabilities(access.PORTAL_ADMIN, access.ROOM_VDR, access.ROLE_ROOM_MANAGER, true, true)
	if !managerCaps.CanDownload || !managerCaps.CanManageRoom {
		testObj.Fatalf("room manager should retain full management and download capabilities: %+v", managerCaps)
	}
}

func TestAPIKeyScopesAndCIDRMatching(testObj *testing.T) {
	reqSelfScope := access.RequiredScopeForRequest(http.MethodGet, "/api/v1/keys/@self")
	if reqSelfScope != access.SCOPE_ACCOUNTS_SELF_READ {
		testObj.Fatalf("expected accounts.self:read, got %s", reqSelfScope)
	}
	if access.HasMatchingScope([]string{access.SCOPE_FILES_WRITE}, reqSelfScope) {
		testObj.Fatalf("files:write must not satisfy accounts.self:read")
	}
	if !access.HasMatchingScope([]string{access.SCOPE_ACCOUNTS_WRITE}, reqSelfScope) {
		testObj.Fatalf("accounts:write must imply accounts.self:read")
	}
	if !access.HasMatchingScope([]string{access.SCOPE_ROOMS_WRITE}, access.SCOPE_ROOMS_READ) {
		testObj.Fatalf("rooms:write must imply rooms:read")
	}
	cidrs, err := access.ValidateCIDRList([]string{"10.10.0.0/16", "127.0.0.1"})
	if err != nil {
		testObj.Fatalf("ValidateCIDRList unexpected error: %v", err)
	}
	if !access.IsClientIPAllowedByCIDRs("10.10.8.9:54123", cidrs) {
		testObj.Fatalf("expected 10.10.8.9 to match 10.10.0.0/16")
	}
	if access.IsClientIPAllowedByCIDRs("192.168.1.5:8080", cidrs) {
		testObj.Fatalf("expected 192.168.1.5 to be rejected")
	}
}
