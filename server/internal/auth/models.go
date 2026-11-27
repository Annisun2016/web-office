package auth

import (
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/security"
)

// Service 聚合门户初始化、多路认证、三级世代号会话、API Keys、邀请链接与组织群组核心业务。
type Service struct {
	pool      *pgxpool.Pool
	jwtSecret []byte
	limiter   *security.BruteForceLimiter
	guard     *tfaReplayGuard
}

// NewService 创建组织与认证领域服务实例。
func NewService(pool *pgxpool.Pool, jwtSecret string, limiter *security.BruteForceLimiter) *Service {
	if limiter == nil {
		limiter = security.NewBruteForceLimiter()
	}
	return &Service{
		pool:      pool,
		jwtSecret: []byte(jwtSecret),
		limiter:   limiter,
		guard:     newTFAReplayGuard(),
	}
}

// PortalSettings 对应 portal_settings 单例配置表。
type PortalSettings struct {
	PortalTitle               string    `json:"portalTitle"`
	BrandName                 string    `json:"brandName"`
	LogoURL                   string    `json:"logoUrl"`
	DefaultLocale             string    `json:"defaultLocale"`
	TimezoneName              string    `json:"timezoneName"`
	TenantQuotaBytes          int64     `json:"tenantQuotaBytes"`
	DefaultRoomQuotaBytes     int64     `json:"defaultRoomQuotaBytes"`
	DefaultUserQuotaBytes     int64     `json:"defaultUserQuotaBytes"`
	MaxPaidSeats              int       `json:"maxPaidSeats"`
	MaxPinnedRooms            int       `json:"maxPinnedRooms"`
	IsExternalShareAllowed    bool      `json:"allowExternalShare"`
	ShouldBlockExistingLinks  bool      `json:"blockExistingLinksOnRestrict"`
	IsMemberInvitationAllowed bool      `json:"allowMemberInvitations"`
	IsDevToolsLimitedToAdmins bool      `json:"limitDevtoolsToAdmins"`
	TFAMode                   string    `json:"tfaMode"`
	PasswordMinLen            int       `json:"passwordMinLen"`
	ShouldRequireUpper        bool      `json:"passwordRequireUpper"`
	ShouldRequireDigit        bool      `json:"passwordRequireDigit"`
	ShouldRequireSymbol       bool      `json:"passwordRequireSymbol"`
	BruteForceMaxAttempts     int       `json:"bruteForceMaxAttempts"`
	BruteForceWindowSec       int       `json:"bruteForceWindowSec"`
	BruteForceBlockSec        int       `json:"bruteForceBlockSec"`
	SessionTTLHours           int       `json:"sessionTtlHours"`
	CSPAllowedOrigins         []string  `json:"cspAllowedOrigins"`
	IPWhitelistCIDRs          []string  `json:"ipWhitelistCidrs"`
	TenantCookieGen           int64     `json:"tenantCookieGen"`
	UpdatedAt                 time.Time `json:"updatedAt"`
}

// BootstrapStatus 返回门户首次初始化探活状态与公开品牌信息。
type BootstrapStatus struct {
	IsInitialized bool   `json:"isInitialized"`
	PortalTitle   string `json:"portalTitle"`
	BrandName     string `json:"brandName"`
	LogoURL       string `json:"logoUrl,omitempty"`
	TimezoneName  string `json:"timezoneName,omitempty"`
	DefaultLocale string `json:"defaultLocale"`
	TFAMode       string `json:"tfaMode"`
}

// UserProfile 表示对外安全脱敏的门户成员或访客档案。
type UserProfile struct {
	ID               string                    `json:"id"`
	Username         string                    `json:"username"`
	Phone            string                    `json:"phone,omitempty"`
	Email            string                    `json:"email"`
	DisplayName      string                    `json:"displayName"`
	PortalType       access.PortalUserType     `json:"portalType"`
	Status           string                    `json:"status"`
	ActivationStatus string                    `json:"activationStatus"`
	QuotaBytes       int64                     `json:"quotaBytes"`
	AvatarColor      string                    `json:"avatarColor"`
	AvatarDataURL    string                    `json:"avatarDataUrl,omitempty"`
	IsTOTPEnabled    bool                      `json:"isTotpEnabled"`
	InvitedBy        string                    `json:"invitedBy,omitempty"`
	Capabilities     access.PortalCapabilities `json:"capabilities"`
	CreatedAt        time.Time                 `json:"createdAt"`
	UpdatedAt        time.Time                 `json:"updatedAt"`
}

// Principal 表示通过会话 JWT 或 sk- API Key 鉴权后的当前请求主体。
type Principal struct {
	UserID       string                `json:"userId"`
	Username     string                `json:"username"`
	Email        string                `json:"email"`
	DisplayName  string                `json:"displayName"`
	PortalType   access.PortalUserType `json:"portalType"`
	SessionID    string                `json:"sessionId,omitempty"`
	APIKeyID     string                `json:"apiKeyId,omitempty"`
	APIKeyName   string                `json:"apiKeyName,omitempty"`
	APIKeyScopes []string              `json:"apiKeyScopes,omitempty"`
	IsAPIKeyAuth bool                  `json:"isApiKeyAuth"`
}

// LoginResult 表示登录或首次初始化认证结果（支持两阶段 TOTP 挑战分流及强制 2FA 首次绑定引导）。
type LoginResult struct {
	ShouldRequireTFA  bool         `json:"requiresTfa"`
	TFAChallengeToken string       `json:"tfaChallengeToken,omitempty"`
	RequiresTfaSetup  bool         `json:"requiresTfaSetup,omitempty"`
	TfaSetupToken     string       `json:"tfaSetupToken,omitempty"`
	OtpAuthURI        string       `json:"otpAuthUri,omitempty"`
	SecretBase32      string       `json:"secretBase32,omitempty"`
	BackupCodes       []string     `json:"backupCodes,omitempty"`
	AccessToken       string       `json:"accessToken,omitempty"`
	SessionID         string       `json:"sessionId,omitempty"`
	ExpiresAt         *time.Time   `json:"expiresAt,omitempty"`
	IsDowngradedToUsr bool         `json:"isDowngradedToUser,omitempty"`
	User              *UserProfile `json:"user,omitempty"`
}

// SessionRecord 表示活跃设备登录会话记录。
type SessionRecord struct {
	ID          string    `json:"id"`
	ClientIP    string    `json:"clientIp"`
	UserAgent   string    `json:"userAgent"`
	LastSeenAt  time.Time `json:"lastSeenAt"`
	ExpiresAt   time.Time `json:"expiresAt"`
	CreatedAt   time.Time `json:"createdAt"`
	IsCurrent   bool      `json:"isCurrent"`
}

// APIKeyRecord 表示脱敏后的个人 API Key 元数据。
type APIKeyRecord struct {
	ID         string     `json:"id"`
	UserID     string     `json:"userId"`
	Name       string     `json:"name"`
	KeyPostfix string     `json:"keyPostfix"`
	Scopes     []string   `json:"scopes"`
	IPCIDRs    []string   `json:"ipCidrs"`
	IsActive   bool       `json:"isActive"`
	LastUsedAt *time.Time `json:"lastUsedAt"`
	ExpiresAt  *time.Time `json:"expiresAt"`
	CreatedAt  time.Time  `json:"createdAt"`
}

// APIKeyCreatedResult 仅在新建 API Key 时一次性携带完整明文 sk- 密钥。
type APIKeyCreatedResult struct {
	PlainKey string       `json:"plainKey"`
	Record   APIKeyRecord `json:"record"`
}

// PortalInvitationLink 表示门户通用注册邀请链接（含可选预设部门群组与房间授权）。
type PortalInvitationLink struct {
	ID               string                `json:"id"`
	Token            string                `json:"token"`
	TargetPortalType access.PortalUserType `json:"targetPortalType"`
	MaxUseCount      int                   `json:"maxUseCount"`
	CurrentUseCount  int                   `json:"currentUseCount"`
	PresetGroupIDs   []string              `json:"presetGroupIds"`
	PresetRoomIDs    []string              `json:"presetRoomIds"`
	PresetRoomRole   access.ShareRole      `json:"presetRoomRole"`
	ExpiresAt        time.Time             `json:"expiresAt"`
	IsRevoked        bool                  `json:"isRevoked"`
	CreatedBy        string                `json:"createdBy"`
	CreatedAt        time.Time             `json:"createdAt"`
}

// GroupRecord 表示组织部门群组及成员汇总。
type GroupRecord struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	Description string        `json:"description"`
	ManagerID   string        `json:"managerId,omitempty"`
	ManagerName string        `json:"managerName,omitempty"`
	MemberCount int           `json:"memberCount"`
	Members     []UserProfile `json:"members,omitempty"`
	CreatedAt   time.Time     `json:"createdAt"`
	UpdatedAt   time.Time     `json:"updatedAt"`
}

// ReassignCheckResult 表示禁用或降级成员前的数据重分配必要性预检结果。
type ReassignCheckResult struct {
	HasOwnedRooms     bool `json:"hasOwnedRooms"`
	OwnedRoomsCount   int  `json:"ownedRoomsCount"`
	HasSharedMyFiles  bool `json:"hasSharedMyFiles"`
	SharedMyItemCount int  `json:"sharedMyItemCount"`
	IsReassignNeeded  bool `json:"isReassignNeeded"`
}
