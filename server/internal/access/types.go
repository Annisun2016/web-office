package access

// PortalUserType 定义门户五级身份枚举。
type PortalUserType string

const (
	PORTAL_OWNER      PortalUserType = "owner"
	PORTAL_ADMIN      PortalUserType = "admin"
	PORTAL_ROOM_ADMIN PortalUserType = "room_admin"
	PORTAL_USER       PortalUserType = "user"
	PORTAL_GUEST      PortalUserType = "guest"
)

// RoomType 定义六类标准协作房间枚举。
type RoomType string

const (
	ROOM_EDITING       RoomType = "editing_room"
	ROOM_CUSTOM        RoomType = "custom_room"
	ROOM_FILLING_FORMS RoomType = "filling_forms_room"
	ROOM_PUBLIC        RoomType = "public_room"
	ROOM_VDR           RoomType = "virtual_data_room"
	ROOM_AI            RoomType = "ai_room"
)

// ShareRole 定义文档/目录/房间的十一种 ACL 授权档位枚举。
type ShareRole string

const (
	ROLE_NONE            ShareRole = "none"
	ROLE_ROOM_OWNER      ShareRole = "room_owner"
	ROLE_ROOM_MANAGER    ShareRole = "room_manager"
	ROLE_CONTENT_CREATOR ShareRole = "content_creator"
	ROLE_EDITING         ShareRole = "editing"
	ROLE_FILL_FORMS      ShareRole = "fill_forms"
	ROLE_REVIEW          ShareRole = "review"
	ROLE_COMMENT         ShareRole = "comment"
	ROLE_READ            ShareRole = "read"
	ROLE_CUSTOM_FILTER   ShareRole = "custom_filter"
	ROLE_RESTRICT        ShareRole = "restrict"
)

// PortalCapabilities 描述当前门户身份在全局管理层面的能力集合。
type PortalCapabilities struct {
	IsPaidSeat           bool `json:"isPaidSeat"`
	HasPersonalSpace     bool `json:"hasPersonalSpace"`
	CanManagePortal      bool `json:"canManagePortal"`
	CanManageAllUsers    bool `json:"canManageAllUsers"`
	CanManageOwnGuests   bool `json:"canManageOwnGuests"`
	CanManageGroups      bool `json:"canManageGroups"`
	CanCreateRooms       bool `json:"canCreateRooms"`
	CanCreatePortalLinks bool `json:"canCreatePortalLinks"`
}

// EntryCapabilities 描述某个身份在指定房间类型与共享档位下的细粒度文件操作能力。
type EntryCapabilities struct {
	CanRead          bool `json:"canRead"`
	CanDownload      bool `json:"canDownload"`
	CanCreateContent bool `json:"canCreateContent"`
	CanEditExisting  bool `json:"canEditExisting"`
	CanFillForms     bool `json:"canFillForms"`
	CanReview        bool `json:"canReview"`
	CanComment       bool `json:"canComment"`
	CanCustomFilter  bool `json:"canCustomFilter"`
	CanDeleteContent bool `json:"canDeleteContent"`
	CanManageACL     bool `json:"canManageAcl"`
	CanManageRoom    bool `json:"canManageRoom"`
}

// IsValidPortalUserType 判断字符串是否为合法门户身份。
func IsValidPortalUserType(raw PortalUserType) bool {
	switch raw {
	case PORTAL_OWNER, PORTAL_ADMIN, PORTAL_ROOM_ADMIN, PORTAL_USER, PORTAL_GUEST:
		return true
	default:
		return false
	}
}

// IsPaidPortalType 判断门户身份是否占用付费管理席位（Owner / Admin / RoomAdmin）。
func IsPaidPortalType(userType PortalUserType) bool {
	return userType == PORTAL_OWNER || userType == PORTAL_ADMIN || userType == PORTAL_ROOM_ADMIN
}

// HasPersonalStorage 判断门户身份是否拥有个人文档与个人回收站（Guest 严禁分配）。
func HasPersonalStorage(userType PortalUserType) bool {
	return IsValidPortalUserType(userType) && userType != PORTAL_GUEST
}

// CanUserCreateAPIKey 判断指定门户身份在当前开发者工具开关下是否允许签发个人 API Key。
func CanUserCreateAPIKey(userType PortalUserType, isDevToolsLimitedToAdmins bool) bool {
	if userType == PORTAL_GUEST {
		return false
	}
	if isDevToolsLimitedToAdmins {
		return userType == PORTAL_OWNER || userType == PORTAL_ADMIN
	}
	return IsValidPortalUserType(userType)
}
