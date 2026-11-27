package access

import (
	"fmt"
	"net"
	"net/http"
	"strings"

	"weboffice/docspace-server/internal/apperr"
)

const (
	SCOPE_ALL                = "*"
	SCOPE_ALL_READ           = "*:read"
	SCOPE_ALL_WRITE          = "*:write"
	SCOPE_ROOMS_READ         = "rooms:read"
	SCOPE_ROOMS_WRITE        = "rooms:write"
	SCOPE_FILES_READ         = "files:read"
	SCOPE_FILES_WRITE        = "files:write"
	SCOPE_ACCOUNTS_SELF_READ = "accounts.self:read"
	SCOPE_ACCOUNTS_SELF_WR   = "accounts.self:write"
	SCOPE_ACCOUNTS_READ      = "accounts:read"
	SCOPE_ACCOUNTS_WRITE     = "accounts:write"
	SCOPE_PORTAL_READ        = "portal:read"
	SCOPE_PORTAL_WRITE       = "portal:write"
)

var allowedAPIKeyScopes = map[string]struct{}{
	SCOPE_ALL:                {},
	SCOPE_ALL_READ:           {},
	SCOPE_ALL_WRITE:          {},
	SCOPE_ROOMS_READ:         {},
	SCOPE_ROOMS_WRITE:        {},
	SCOPE_FILES_READ:         {},
	SCOPE_FILES_WRITE:        {},
	SCOPE_ACCOUNTS_SELF_READ: {},
	SCOPE_ACCOUNTS_SELF_WR:   {},
	SCOPE_ACCOUNTS_READ:      {},
	SCOPE_ACCOUNTS_WRITE:     {},
	SCOPE_PORTAL_READ:        {},
	SCOPE_PORTAL_WRITE:       {},
}

var legacyScopeAliases = map[string]string{
	"people:read":    SCOPE_ACCOUNTS_READ,
	"people:write":   SCOPE_ACCOUNTS_WRITE,
	"settings:read":  SCOPE_PORTAL_READ,
	"settings:write": SCOPE_PORTAL_WRITE,
}

// NormalizeAndValidateScopes 规范化、去重并严格校验 API Key 权限范围（禁止空切片放大为通配权限）。
func NormalizeAndValidateScopes(rawScopes []string) ([]string, error) {
	if len(rawScopes) == 0 {
		return nil, apperr.BadRequest("必须至少指定一项有效的 API 密钥权限范围")
	}
	seen := make(map[string]struct{}, len(rawScopes))
	normalized := make([]string, 0, len(rawScopes))
	for _, item := range rawScopes {
		trimmed := strings.TrimSpace(strings.ToLower(item))
		if trimmed == "" {
			continue
		}
		if mapped, hasAlias := legacyScopeAliases[trimmed]; hasAlias {
			trimmed = mapped
		}
		if _, isKnown := allowedAPIKeyScopes[trimmed]; !isKnown {
			return nil, apperr.BadRequest(fmt.Sprintf("未知的 API 密钥权限范围: %q", item))
		}
		if _, isDup := seen[trimmed]; !isDup {
			seen[trimmed] = struct{}{}
			normalized = append(normalized, trimmed)
		}
	}
	if len(normalized) == 0 {
		return nil, apperr.BadRequest("必须至少指定一项有效的 API 密钥权限范围")
	}
	return normalized, nil
}

// ValidateAPIKeyScopes 校验并去重客户端提交的 API Key Scopes 列表（严禁空 Scopes 默认放大为通配符）。
func ValidateAPIKeyScopes(rawScopes []string) ([]string, error) {
	return NormalizeAndValidateScopes(rawScopes)
}

// ValidateCIDRList 校验可选的 IP 或 CIDR 白名单格式并将其规范化为标准 CIDR。
func ValidateCIDRList(rawList []string) ([]string, error) {
	if len(rawList) == 0 {
		return []string{}, nil
	}
	normalized := make([]string, 0, len(rawList))
	for _, rawEntry := range rawList {
		cidrText, err := parseSingleIPOrCIDR(rawEntry)
		if err != nil {
			return nil, err
		}
		normalized = append(normalized, cidrText)
	}
	return normalized, nil
}

func parseSingleIPOrCIDR(rawEntry string) (string, error) {
	trimmed := strings.TrimSpace(rawEntry)
	if strings.Contains(trimmed, "/") {
		_, ipNet, err := net.ParseCIDR(trimmed)
		if err != nil {
			return "", fmt.Errorf("access.parseSingleIPOrCIDR invalid cidr %q: %w", rawEntry, err)
		}
		return ipNet.String(), nil
	}
	parsedIP := net.ParseIP(trimmed)
	if parsedIP == nil {
		return "", fmt.Errorf("access.parseSingleIPOrCIDR invalid ip %q", rawEntry)
	}
	if parsedIP.To4() != nil {
		return parsedIP.String() + "/32", nil
	}
	return parsedIP.String() + "/128", nil
}

// IsClientIPAllowedByCIDRs 判断客户端 IP 是否命中白名单（空白名单默认放行）。
func IsClientIPAllowedByCIDRs(clientIP string, cidrs []string) bool {
	if len(cidrs) == 0 {
		return true
	}
	hostText := extractIPHost(clientIP)
	parsedIP := net.ParseIP(hostText)
	if parsedIP == nil {
		return false
	}
	for _, cidr := range cidrs {
		_, ipNet, err := net.ParseCIDR(cidr)
		if err == nil && ipNet.Contains(parsedIP) {
			return true
		}
	}
	return false
}

func extractIPHost(rawAddr string) string {
	trimmed := strings.TrimSpace(rawAddr)
	host, _, err := net.SplitHostPort(trimmed)
	if err == nil {
		return host
	}
	return trimmed
}

// IsReadOnlyEndpoint 判断 HTTP 方法与路径是否属于无状态变更的只读请求。
func IsReadOnlyEndpoint(method string, urlPath string) bool {
	upperMethod := strings.ToUpper(strings.TrimSpace(method))
	if upperMethod == http.MethodGet || upperMethod == http.MethodHead || upperMethod == http.MethodOptions {
		return true
	}
	if upperMethod != http.MethodPost {
		return false
	}
	cleanLower := normalizeCleanRoutePath(urlPath)
	return strings.HasSuffix(cleanLower, "/stream-ticket") ||
		strings.HasSuffix(cleanLower, "/download-zip") ||
		(strings.HasPrefix(cleanLower, "/api/v1/editor/") && strings.HasSuffix(cleanLower, "/open")) ||
		cleanLower == "/api/v1/ops/check-conflicts" ||
		cleanLower == "/api/v1/acl/links/verify-password"
}

// IsStrictlyReadOnlyAPIKey 判断 API Key 所持有的全部 Scopes 是否均为只读范围（不含任何写权限或全通配权限）。
func IsStrictlyReadOnlyAPIKey(grantedScopes []string) bool {
	if len(grantedScopes) == 0 {
		return true
	}
	for _, rawScope := range grantedScopes {
		trimmed := strings.TrimSpace(strings.ToLower(rawScope))
		if trimmed == SCOPE_ALL || trimmed == SCOPE_ALL_WRITE || strings.HasSuffix(trimmed, ":write") {
			return false
		}
	}
	return true
}

// HasExplicitWildcardScope 判断权限列表是否显式包含全量管理员通配符 "*"（不含 *:read / *:write）。
func HasExplicitWildcardScope(grantedScopes []string) bool {
	for _, rawScope := range grantedScopes {
		if strings.TrimSpace(rawScope) == SCOPE_ALL {
			return true
		}
	}
	return false
}

// HasScope 判断 API Key Scopes 是否满足指定权限域的读或写要求。
func HasScope(grantedScopes []string, domain string, requireWrite bool) bool {
	cleanDomain := strings.TrimSpace(strings.ToLower(domain))
	if cleanDomain == "" || cleanDomain == SCOPE_ALL {
		return HasExplicitWildcardScope(grantedScopes)
	}
	if strings.Contains(cleanDomain, ":") {
		return HasMatchingScope(grantedScopes, cleanDomain)
	}
	if requireWrite {
		return HasMatchingScope(grantedScopes, cleanDomain+":write")
	}
	return HasMatchingScope(grantedScopes, cleanDomain+":read")
}

// RequiredScopeForRequest 返回目标请求所需的首要 Scope（复合多权限路由请使用 RequiredScopesForRequest 或 VerifyRequestScopes）。
func RequiredScopeForRequest(method string, urlPath string) string {
	requiredList := RequiredScopesForRequest(method, urlPath)
	if len(requiredList) == 0 {
		return SCOPE_ALL
	}
	return requiredList[0]
}

// RequiredScopesForRequest 推导目标路由所需的全部显式 Scope 集合（含跨领域复合写操作与未知路由全通配封堵）。
func RequiredScopesForRequest(method string, urlPath string) []string {
	cleanPath := normalizeCleanRoutePath(urlPath)
	isRead := IsReadOnlyEndpoint(method, cleanPath)
	if composite := resolveCompositeRouteScopes(strings.ToUpper(strings.TrimSpace(method)), cleanPath, isRead); len(composite) > 0 {
		return composite
	}
	domain := resolveScopeDomain(cleanPath)
	if domain == SCOPE_ALL {
		return []string{SCOPE_ALL}
	}
	if isRead {
		return []string{domain + ":read"}
	}
	return []string{domain + ":write"}
}

// VerifyRequestScopes 校验 API Key 是否满足目标请求所需的单域、复合多域或实时通道权限，返回首个缺失项描述。
func VerifyRequestScopes(grantedScopes []string, method string, urlPath string) (string, bool) {
	cleanPath := normalizeCleanRoutePath(urlPath)
	if cleanPath == "/ws/workspace" {
		if !IsReadOnlyEndpoint(method, cleanPath) {
			return SCOPE_FILES_WRITE, false
		}
		if HasMatchingScope(grantedScopes, SCOPE_FILES_READ) || HasMatchingScope(grantedScopes, SCOPE_ROOMS_READ) {
			return "", true
		}
		return "files:read or rooms:read", false
	}
	requiredList := RequiredScopesForRequest(method, cleanPath)
	if len(requiredList) == 0 {
		return SCOPE_ALL, false
	}
	for _, reqScope := range requiredList {
		if !HasMatchingScope(grantedScopes, reqScope) {
			return reqScope, false
		}
	}
	return "", true
}

func normalizeCleanRoutePath(urlPath string) string {
	trimmed := strings.ToLower(strings.TrimSpace(urlPath))
	if trimmed == "" || trimmed == "/" {
		return "/"
	}
	return strings.TrimRight(trimmed, "/")
}

func resolveCompositeRouteScopes(upperMethod string, cleanPath string, isRead bool) []string {
	if isBackupAdminRoute(cleanPath) {
		return []string{SCOPE_ALL}
	}
	if extScopes := resolveExternalStorageCompositeScopes(cleanPath); len(extScopes) > 0 {
		return extScopes
	}
	if isRead {
		return nil
	}
	if cleanPath == "/api/v1/people/import-csv" || cleanPath == "/api/v1/admin/data-imports/csv-users" {
		return []string{SCOPE_PORTAL_WRITE, SCOPE_ACCOUNTS_WRITE}
	}
	if isRoomCloneOrPermanentDeleteRoute(upperMethod, cleanPath) || isFolderRoomConversionRoute(cleanPath) {
		return []string{SCOPE_ROOMS_WRITE, SCOPE_FILES_WRITE}
	}
	if isAccountDataReassignRoute(cleanPath) {
		return []string{SCOPE_ACCOUNTS_WRITE, SCOPE_FILES_WRITE, SCOPE_ROOMS_WRITE}
	}
	return nil
}

func resolveExternalStorageCompositeScopes(cleanPath string) []string {
	if !strings.HasPrefix(cleanPath, "/api/v1/storages/external/") {
		return nil
	}
	switch {
	case strings.HasSuffix(cleanPath, "/browse"):
		return []string{SCOPE_PORTAL_READ, SCOPE_FILES_READ}
	case strings.HasSuffix(cleanPath, "/import"):
		return []string{SCOPE_PORTAL_READ, SCOPE_FILES_WRITE}
	case strings.HasSuffix(cleanPath, "/export"):
		return []string{SCOPE_PORTAL_WRITE, SCOPE_FILES_READ}
	default:
		return nil
	}
}

func isFolderRoomConversionRoute(cleanPath string) bool {
	return hasSegmentPrefix(cleanPath, "/api/v1/rooms/from-folder") ||
		strings.HasSuffix(cleanPath, "/move-to-public-room") ||
		strings.Contains(cleanPath, "/move-to-public-room/")
}

func isBackupAdminRoute(cleanPath string) bool {
	return hasSegmentPrefix(cleanPath, "/api/v1/backup") ||
		hasSegmentPrefix(cleanPath, "/api/v1/backups") ||
		hasSegmentPrefix(cleanPath, "/api/v1/admin/backup") ||
		hasSegmentPrefix(cleanPath, "/api/v1/admin/backups")
}

func isRoomCloneOrPermanentDeleteRoute(upperMethod string, cleanPath string) bool {
	if !hasSegmentPrefix(cleanPath, "/api/v1/rooms") {
		return false
	}
	if strings.HasSuffix(cleanPath, "/clone") || strings.HasSuffix(cleanPath, "/purge") {
		return true
	}
	if upperMethod == http.MethodDelete {
		rest := strings.TrimPrefix(cleanPath, "/api/v1/rooms/")
		return rest != "" && rest != cleanPath && !strings.Contains(rest, "/")
	}
	return false
}

func isAccountDataReassignRoute(cleanPath string) bool {
	if !strings.HasPrefix(cleanPath, "/api/v1/") {
		return false
	}
	return strings.HasSuffix(cleanPath, "/reassign") || strings.HasSuffix(cleanPath, "/reassign-data")
}

func resolveScopeDomain(cleanPath string) string {
	if isSelfAccountRoute(cleanPath) {
		return "accounts.self"
	}
	if isRoomsDomainRoute(cleanPath) {
		return "rooms"
	}
	if isFilesDomainRoute(cleanPath) {
		return "files"
	}
	if isAccountsDomainRoute(cleanPath) {
		return "accounts"
	}
	if isPortalDomainRoute(cleanPath) {
		return "portal"
	}
	return SCOPE_ALL
}

func isSelfAccountRoute(cleanPath string) bool {
	if hasSegmentPrefix(cleanPath, "/api/v1/security/sessions/revoke-user") {
		return false
	}
	return hasSegmentPrefix(cleanPath, "/api/v1/keys/@self") ||
		hasSegmentPrefix(cleanPath, "/api/v1/auth/me") ||
		hasSegmentPrefix(cleanPath, "/api/v1/auth/preferences") ||
		hasSegmentPrefix(cleanPath, "/api/v1/auth/logout") ||
		hasSegmentPrefix(cleanPath, "/api/v1/people/@self") ||
		hasSegmentPrefix(cleanPath, "/api/v1/security/tfa") ||
		hasSegmentPrefix(cleanPath, "/api/v1/security/password") ||
		hasSegmentPrefix(cleanPath, "/api/v1/security/sessions")
}

func isRoomsDomainRoute(cleanPath string) bool {
	return hasSegmentPrefix(cleanPath, "/api/v1/rooms") ||
		hasSegmentPrefix(cleanPath, "/api/v1/room-invites") ||
		hasSegmentPrefix(cleanPath, "/api/v1/room-groups")
}

func isFilesDomainRoute(cleanPath string) bool {
	return hasSegmentPrefix(cleanPath, "/api/v1/files") ||
		hasSegmentPrefix(cleanPath, "/api/v1/folders") ||
		hasSegmentPrefix(cleanPath, "/api/v1/sections") ||
		hasSegmentPrefix(cleanPath, "/api/v1/entries") ||
		hasSegmentPrefix(cleanPath, "/api/v1/trash") ||
		hasSegmentPrefix(cleanPath, "/api/v1/uploads") ||
		hasSegmentPrefix(cleanPath, "/api/v1/favorites") ||
		hasSegmentPrefix(cleanPath, "/api/v1/acl") ||
		hasSegmentPrefix(cleanPath, "/api/v1/metadata") ||
		hasSegmentPrefix(cleanPath, "/api/v1/ops") ||
		hasSegmentPrefix(cleanPath, "/api/v1/editor") ||
		hasSegmentPrefix(cleanPath, "/api/v1/forms") ||
		hasSegmentPrefix(cleanPath, "/ws/collab") ||
		cleanPath == "/ws/workspace" ||
		isExternalStorageFileTransferPath(cleanPath)
}

func isAccountsDomainRoute(cleanPath string) bool {
	return hasSegmentPrefix(cleanPath, "/api/v1/people") ||
		hasSegmentPrefix(cleanPath, "/api/v1/groups") ||
		hasSegmentPrefix(cleanPath, "/api/v1/invitations") ||
		hasSegmentPrefix(cleanPath, "/api/v1/keys") ||
		hasSegmentPrefix(cleanPath, "/api/v1/security")
}

func isPortalDomainRoute(cleanPath string) bool {
	return cleanPath == "/api/v1/health" ||
		hasSegmentPrefix(cleanPath, "/api/v1/portal") ||
		hasSegmentPrefix(cleanPath, "/api/v1/settings") ||
		hasSegmentPrefix(cleanPath, "/api/v1/audit") ||
		hasSegmentPrefix(cleanPath, "/api/v1/ai") ||
		hasSegmentPrefix(cleanPath, "/api/v1/mcp") ||
		hasSegmentPrefix(cleanPath, "/api/v1/webhooks") ||
		hasSegmentPrefix(cleanPath, "/api/v1/webhook-deliveries") ||
		hasSegmentPrefix(cleanPath, "/api/v1/plugins") ||
		hasSegmentPrefix(cleanPath, "/api/v1/storages") ||
		hasSegmentPrefix(cleanPath, "/api/v1/enterprise") ||
		hasSegmentPrefix(cleanPath, "/api/v1/oauth") ||
		hasSegmentPrefix(cleanPath, "/api/v1/auth") ||
		hasSegmentPrefix(cleanPath, "/api/v1/admin/auth-providers") ||
		hasSegmentPrefix(cleanPath, "/api/v1/admin/data-imports")
}

func hasSegmentPrefix(cleanPath string, prefix string) bool {
	return cleanPath == prefix || strings.HasPrefix(cleanPath, prefix+"/")
}

func isExternalStorageFileTransferPath(cleanPath string) bool {
	if !strings.HasPrefix(cleanPath, "/api/v1/storages/external/") {
		return false
	}
	return strings.HasSuffix(cleanPath, "/browse") ||
		strings.HasSuffix(cleanPath, "/import") ||
		strings.HasSuffix(cleanPath, "/export")
}

// HasMatchingScope 判断 API Key 所持有的 Scopes 是否覆盖目标路由所需 Scope（含写操作隐含读权限规则）。
func HasMatchingScope(grantedScopes []string, requiredScope string) bool {
	cleanRequired := strings.TrimSpace(strings.ToLower(requiredScope))
	if cleanRequired == "" {
		return false
	}
	if cleanRequired == SCOPE_ALL {
		return HasExplicitWildcardScope(grantedScopes)
	}
	isReadReq := strings.HasSuffix(cleanRequired, ":read")
	reqDomain := strings.TrimSuffix(strings.TrimSuffix(cleanRequired, ":read"), ":write")

	for _, granted := range grantedScopes {
		if isSingleScopeSatisfied(strings.TrimSpace(strings.ToLower(granted)), reqDomain, cleanRequired, isReadReq) {
			return true
		}
	}
	return false
}

func isSingleScopeSatisfied(granted string, reqDomain string, requiredScope string, isReadReq bool) bool {
	if granted == SCOPE_ALL || granted == SCOPE_ALL_WRITE || granted == requiredScope {
		return true
	}
	if isReadReq && granted == SCOPE_ALL_READ {
		return true
	}
	if isReadReq && granted == reqDomain+":write" {
		return true
	}
	if reqDomain == "accounts.self" {
		if granted == SCOPE_ACCOUNTS_WRITE || (isReadReq && granted == SCOPE_ACCOUNTS_READ) {
			return true
		}
	}
	return false
}
