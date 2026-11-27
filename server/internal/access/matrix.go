package access

// ResolvePortalCapabilities 根据门户五级身份计算全局组织与门户管理能力。
func ResolvePortalCapabilities(userType PortalUserType) PortalCapabilities {
	switch userType {
	case PORTAL_OWNER, PORTAL_ADMIN:
		return PortalCapabilities{
			IsPaidSeat:           true,
			HasPersonalSpace:     true,
			CanManagePortal:      true,
			CanManageAllUsers:    true,
			CanManageOwnGuests:   true,
			CanManageGroups:      true,
			CanCreateRooms:       true,
			CanCreatePortalLinks: true,
		}
	case PORTAL_ROOM_ADMIN:
		return PortalCapabilities{
			IsPaidSeat:           true,
			HasPersonalSpace:     true,
			CanManageOwnGuests:   true,
			CanCreateRooms:       true,
			CanCreatePortalLinks: true,
		}
	case PORTAL_USER:
		return PortalCapabilities{
			HasPersonalSpace: true,
		}
	default:
		return PortalCapabilities{}
	}
}

// NormalizeRoleForUserAndRoom 对标 DocSpace fixAccess：根据门户身份与房间类型裁剪并降级不允许的高阶角色。
func NormalizeRoleForUserAndRoom(userType PortalUserType, roomType RoomType, requested ShareRole) ShareRole {
	if requested == ROLE_RESTRICT || requested == ROLE_NONE {
		return requested
	}
	role := downgradePaidRoleForFreeUser(userType, requested)
	return clampRoleByRoomType(roomType, role)
}

func downgradePaidRoleForFreeUser(userType PortalUserType, role ShareRole) ShareRole {
	if IsPaidPortalType(userType) {
		return role
	}
	if role == ROLE_ROOM_OWNER || role == ROLE_ROOM_MANAGER {
		if userType == PORTAL_USER {
			return ROLE_CONTENT_CREATOR
		}
		return ROLE_EDITING
	}
	if role == ROLE_CONTENT_CREATOR && userType == PORTAL_GUEST {
		return ROLE_EDITING
	}
	return role
}

func clampRoleByRoomType(roomType RoomType, role ShareRole) ShareRole {
	switch roomType {
	case ROOM_PUBLIC:
		if isManagerOrCreator(role) {
			return role
		}
		return ROLE_READ
	case ROOM_FILLING_FORMS:
		if isManagerOrCreator(role) {
			return role
		}
		return ROLE_FILL_FORMS
	case ROOM_EDITING:
		if isManagerOrCreator(role) || role == ROLE_EDITING || role == ROLE_READ {
			return role
		}
		return ROLE_READ
	case ROOM_AI:
		if isManagerOrCreator(role) || role == ROLE_EDITING || role == ROLE_READ {
			return role
		}
		return ROLE_READ
	default:
		return role
	}
}

func isManagerOrCreator(role ShareRole) bool {
	return role == ROLE_ROOM_OWNER || role == ROLE_ROOM_MANAGER || role == ROLE_CONTENT_CREATOR
}

// EvaluateEntryCapabilities 计算在给定房间类型、已归一化角色及房间策略开关下的最终文件与目录能力矩阵。
func EvaluateEntryCapabilities(
	userType PortalUserType,
	roomType RoomType,
	role ShareRole,
	isDenyDownload bool,
	hasWatermark bool,
) EntryCapabilities {
	effectiveRole := role
	if roomType != "" {
		effectiveRole = NormalizeRoleForUserAndRoom(userType, roomType, role)
	}
	caps := baseCapabilitiesForRole(effectiveRole)
	if isDenyDownload || hasWatermark {
		if effectiveRole != ROLE_ROOM_OWNER && effectiveRole != ROLE_ROOM_MANAGER {
			caps.CanDownload = false
		}
	}
	return caps
}

func baseCapabilitiesForRole(role ShareRole) EntryCapabilities {
	switch role {
	case ROLE_ROOM_OWNER, ROLE_ROOM_MANAGER:
		return fullManagerCapabilities()
	case ROLE_CONTENT_CREATOR:
		return contentCreatorCapabilities()
	case ROLE_EDITING:
		return EntryCapabilities{
			CanRead: true, CanDownload: true, CanEditExisting: true,
			CanFillForms: true, CanReview: true, CanComment: true, CanCustomFilter: true,
		}
	case ROLE_REVIEW:
		return EntryCapabilities{
			CanRead: true, CanDownload: true, CanReview: true, CanComment: true, CanCustomFilter: true,
		}
	case ROLE_COMMENT:
		return EntryCapabilities{CanRead: true, CanDownload: true, CanComment: true}
	case ROLE_FILL_FORMS:
		return EntryCapabilities{CanRead: true, CanDownload: true, CanFillForms: true}
	case ROLE_CUSTOM_FILTER:
		return EntryCapabilities{CanRead: true, CanDownload: true, CanCustomFilter: true}
	case ROLE_READ:
		return EntryCapabilities{CanRead: true, CanDownload: true}
	default:
		return EntryCapabilities{}
	}
}

func fullManagerCapabilities() EntryCapabilities {
	return EntryCapabilities{
		CanRead: true, CanDownload: true, CanCreateContent: true, CanEditExisting: true,
		CanFillForms: true, CanReview: true, CanComment: true, CanCustomFilter: true,
		CanDeleteContent: true, CanManageACL: true, CanManageRoom: true,
	}
}

func contentCreatorCapabilities() EntryCapabilities {
	return EntryCapabilities{
		CanRead: true, CanDownload: true, CanCreateContent: true, CanEditExisting: true,
		CanFillForms: true, CanReview: true, CanComment: true, CanCustomFilter: true,
	}
}

// IsValidShareRole 校验给定角色是否为系统受控的合法 ShareRole 枚举值。
func IsValidShareRole(role ShareRole) bool {
	switch role {
	case ROLE_NONE, ROLE_ROOM_OWNER, ROLE_ROOM_MANAGER, ROLE_CONTENT_CREATOR,
		ROLE_EDITING, ROLE_FILL_FORMS, ROLE_REVIEW, ROLE_COMMENT,
		ROLE_READ, ROLE_CUSTOM_FILTER, ROLE_RESTRICT:
		return true
	default:
		return false
	}
}

// IsAllowedExternalLinkShareRole 校验外链允许配置的共享角色（严禁高阶房间管理角色与 restrict，且 none 仅用于关闭主外链）。
func IsAllowedExternalLinkShareRole(role ShareRole, isPrimary bool) bool {
	if role == ROLE_NONE {
		return isPrimary
	}
	switch role {
	case ROLE_READ, ROLE_COMMENT, ROLE_REVIEW, ROLE_FILL_FORMS, ROLE_CUSTOM_FILTER, ROLE_EDITING, ROLE_CONTENT_CREATOR:
		return true
	default:
		return false
	}
}

// IsAllowedRoomInviteShareRole 校验房间成员邀请链接允许签发的共享角色（严禁 room_owner、restrict 与 none）。
func IsAllowedRoomInviteShareRole(role ShareRole) bool {
	if !IsValidShareRole(role) {
		return false
	}
	switch role {
	case ROLE_ROOM_OWNER, ROLE_RESTRICT, ROLE_NONE:
		return false
	default:
		return true
	}
}

// IsAllowedPortalPresetRoomRole 校验门户注册邀请链接允许预置的房间角色白名单（严禁 room_owner、room_manager、restrict 与 none）。
func IsAllowedPortalPresetRoomRole(role ShareRole) bool {
	switch role {
	case ROLE_READ, ROLE_COMMENT, ROLE_REVIEW, ROLE_FILL_FORMS, ROLE_CUSTOM_FILTER, ROLE_EDITING, ROLE_CONTENT_CREATOR:
		return true
	default:
		return false
	}
}

// ClampExternalLinkShareRole 在外链读取侧强制钳制最大有效角色不超过 ROLE_CONTENT_CREATOR，阻断越权管理 ACL 或绕过禁下载策略。
func ClampExternalLinkShareRole(role ShareRole) ShareRole {
	switch role {
	case ROLE_READ, ROLE_COMMENT, ROLE_REVIEW, ROLE_FILL_FORMS, ROLE_CUSTOM_FILTER, ROLE_EDITING, ROLE_CONTENT_CREATOR:
		return role
	case ROLE_ROOM_MANAGER, ROLE_ROOM_OWNER:
		return ROLE_EDITING
	default:
		return ROLE_NONE
	}
}
