package security

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"weboffice/docspace-server/internal/apperr"
)

const (
	OUTBOUND_DNS_LOOKUP_TIMEOUT      = 5 * time.Second
	OUTBOUND_DIAL_TIMEOUT            = 8 * time.Second
	OUTBOUND_TLS_HANDSHAKE_TIMEOUT   = 8 * time.Second
	OUTBOUND_IDLE_CONN_TIMEOUT       = 30 * time.Second
	OUTBOUND_DEFAULT_RESP_HDR_LIMIT  = 30 * time.Second
	OUTBOUND_STREAM_RESP_HDR_LIMIT   = 90 * time.Second
	OUTBOUND_MAX_IDLE_CONNS          = 32
	OUTBOUND_MAX_IDLE_CONNS_PER_HOST = 8
	MAX_REDIRECT_HOPS                = 3
)

// OutboundHTTPClientOptions 定义受控外发 HTTP 客户端的安全策略选项。
type OutboundHTTPClientOptions struct {
	Timeout               time.Duration
	ResponseHeaderTimeout time.Duration
	AllowLoopback         bool
	InsecureSkipVerify    bool
	DisableRedirects      bool
	MaxRedirects          int
	ExtraStripHeaders     []string
}

type sharedOutboundTransportKey struct {
	allowLoopback    bool
	skipTLSVerify    bool
	longStreamHeader bool
}

var (
	allowLoopbackForTesting atomic.Bool
	sharedTransportsMu      sync.Mutex
	sharedTransportsPool    = make(map[sharedOutboundTransportKey]*http.Transport)
	forbiddenOutboundCIDRs  = mustParseOutboundCIDRs([]string{
		"0.0.0.0/8",
		"100.64.0.0/10",
		"198.18.0.0/15",
		"240.0.0.0/4",
		"64:ff9b::/96",
		"64:ff9b:1::/48",
	})
)

func mustParseOutboundCIDRs(cidrs []string) []*net.IPNet {
	parsedNets := make([]*net.IPNet, 0, len(cidrs))
	for _, rawCIDR := range cidrs {
		_, ipNet, err := net.ParseCIDR(rawCIDR)
		if err != nil {
			panic("security.mustParseOutboundCIDRs invalid CIDR: " + rawCIDR)
		}
		parsedNets = append(parsedNets, ipNet)
	}
	return parsedNets
}

// SetAllowLoopbackForTesting 仅供本地集成测试按需放行 127.0.0.1 / localhost 测试桩，生产环境恒为 false。
func SetAllowLoopbackForTesting(allow bool) {
	allowLoopbackForTesting.Store(allow)
	closeAllSharedOutboundIdleConns()
}

func closeAllSharedOutboundIdleConns() {
	sharedTransportsMu.Lock()
	snapshot := make([]*http.Transport, 0, len(sharedTransportsPool))
	for _, tr := range sharedTransportsPool {
		snapshot = append(snapshot, tr)
	}
	sharedTransportsMu.Unlock()
	for _, tr := range snapshot {
		tr.CloseIdleConnections()
	}
}

func isEffectiveLoopbackAllowed(explicitAllow bool) bool {
	return explicitAllow || allowLoopbackForTesting.Load()
}

func isForbiddenOutboundIP(ipAddr net.IP) bool {
	return isForbiddenOutboundIPWithLoopback(ipAddr, allowLoopbackForTesting.Load())
}

func isForbiddenOutboundIPWithLoopback(ipAddr net.IP, allowLoopback bool) bool {
	if len(ipAddr) == 0 {
		return true
	}
	if ipv4 := ipAddr.To4(); ipv4 != nil {
		ipAddr = ipv4
	}
	if ipAddr.IsLoopback() {
		return !allowLoopback
	}
	if ipAddr.IsPrivate() ||
		ipAddr.IsLinkLocalUnicast() ||
		ipAddr.IsLinkLocalMulticast() ||
		ipAddr.IsInterfaceLocalMulticast() ||
		ipAddr.IsMulticast() ||
		ipAddr.IsUnspecified() {
		return true
	}
	for _, cidrNet := range forbiddenOutboundCIDRs {
		if cidrNet.Contains(ipAddr) {
			return true
		}
	}
	return false
}

// ValidateSafeOutboundHost 校验外发目标主机名与解析结果，严格阻断云元数据、CGNAT、NAT64、localhost、回环、内网地址及无法解析的域名。
func ValidateSafeOutboundHost(rawHost string) error {
	return ValidateSafeOutboundHostWithLoopback(rawHost, false)
}

// ValidateSafeOutboundHostWithLoopback 按可选回环放行策略校验外发目标主机名与 DNS 解析 IP（DNS 解析失败立即阻断）。
func ValidateSafeOutboundHostWithLoopback(rawHost string, allowLoopback bool) error {
	return validateSafeOutboundHostInternal(rawHost, allowLoopback, true)
}

func validateSafeOutboundHostInternal(rawHost string, allowLoopback bool, requireDNSResolve bool) error {
	effectiveLoopback := isEffectiveLoopbackAllowed(allowLoopback)
	host := strings.ToLower(strings.TrimSpace(rawHost))
	if host == "" {
		return apperr.BadRequest("outbound host is required")
	}
	if isCloudMetadataHostname(host) {
		return apperr.Forbidden("outbound target resolves to forbidden cloud metadata endpoint")
	}
	if !effectiveLoopback && isLoopbackHostname(host) {
		return apperr.Forbidden("outbound target resolves to forbidden localhost")
	}
	if parsedIP := net.ParseIP(host); parsedIP != nil {
		if isForbiddenOutboundIPWithLoopback(parsedIP, effectiveLoopback) {
			return apperr.Forbidden("outbound target resolves to forbidden internal or reserved IP")
		}
		return nil
	}
	if !requireDNSResolve {
		return nil
	}
	return verifyHostResolvesSafeIPs(host, effectiveLoopback)
}

func isCloudMetadataHostname(lowerHost string) bool {
	return lowerHost == "metadata.google.internal" ||
		lowerHost == "169.254.169.254" ||
		lowerHost == "100.100.100.200"
}

func isLoopbackHostname(lowerHost string) bool {
	return lowerHost == "localhost" || strings.HasSuffix(lowerHost, ".localhost")
}

// ValidateSafeOutboundURL 校验外发 URL 必须为合法 http/https 地址，阻断危险协议、内网私网、CGNAT、NAT64、回环与元数据主机。
func ValidateSafeOutboundURL(rawURL string) error {
	return ValidateSafeOutboundURLWithOptions(rawURL, false, true)
}

// ValidateSafeHTTPSOutboundURL 校验外发 URL 必须强制使用 https:// 协议并通过主机安全校验。
func ValidateSafeHTTPSOutboundURL(rawURL string) error {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.Hostname() == "" {
		return apperr.BadRequest("outbound URL must use https:// scheme with a valid host")
	}
	return ValidateSafeOutboundHost(parsed.Hostname())
}

// ValidateSafeOutboundURLWithOptions 校验外发 URL 安全性，支持可选测试回环放行与单次受控 DNS 可解析性检查。
func ValidateSafeOutboundURLWithOptions(rawURL string, allowLoopback bool, requireDNSResolve bool) error {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return apperr.BadRequest("outbound URL must use http:// or https:// with a valid host")
	}
	return validateSafeOutboundHostInternal(parsed.Hostname(), allowLoopback, requireDNSResolve)
}

func verifyHostResolvesSafeIPs(host string, allowLoopback bool) error {
	lookupCtx, cancel := context.WithTimeout(context.Background(), OUTBOUND_DNS_LOOKUP_TIMEOUT)
	defer cancel()
	resolvedAddrs, lookupErr := net.DefaultResolver.LookupIPAddr(lookupCtx, host)
	if lookupErr != nil || len(resolvedAddrs) == 0 {
		return apperr.BadRequest("unable to resolve outbound target host")
	}
	for _, addrItem := range resolvedAddrs {
		if isForbiddenOutboundIPWithLoopback(addrItem.IP, allowLoopback) {
			return apperr.Forbidden("outbound target resolves to a forbidden internal or reserved network address")
		}
	}
	return nil
}

// ParseAndValidateSafeLDAPEndpoint 大小写不敏感校验 ldap:// 或 ldaps:// 目录地址、限制标准端口（389, 636, 3268, 3269）并拦截不安全主机。
func ParseAndValidateSafeLDAPEndpoint(rawTarget string) (string, int, bool, error) {
	trimmed := strings.TrimSpace(rawTarget)
	if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n\x00/?#@\\") {
		return "", 0, false, apperr.BadRequest("invalid LDAP endpoint address")
	}
	addrPart, defaultPort, useTLS, schemeErr := stripCaseInsensitiveLDAPScheme(trimmed)
	if schemeErr != nil {
		return "", 0, false, schemeErr
	}
	hostOnly, portNum, splitErr := splitLDAPHostAndStandardPort(addrPart, defaultPort)
	if splitErr != nil {
		return "", 0, false, splitErr
	}
	if err := ValidateSafeOutboundHost(hostOnly); err != nil {
		return "", 0, false, err
	}
	return hostOnly, portNum, useTLS, nil
}

func stripCaseInsensitiveLDAPScheme(trimmed string) (string, int, bool, error) {
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "ldaps://") {
		return trimmed[len("ldaps://"):], 636, true, nil
	}
	if strings.HasPrefix(lower, "ldap://") {
		return trimmed[len("ldap://"):], 389, false, nil
	}
	if strings.Contains(lower, "://") {
		return "", 0, false, apperr.BadRequest("LDAP endpoint must use ldap:// or ldaps:// scheme")
	}
	return trimmed, 389, false, nil
}

func splitLDAPHostAndStandardPort(addrPart string, defaultPort int) (string, int, error) {
	if addrPart == "" {
		return "", 0, apperr.BadRequest("LDAP host is required")
	}
	hostOnly := addrPart
	portNum := defaultPort
	if hasExplicitHostPort(addrPart) {
		splitHost, portStr, err := net.SplitHostPort(addrPart)
		if err != nil {
			return "", 0, apperr.BadRequest("malformed LDAP host:port endpoint")
		}
		parsedPort, convErr := strconv.Atoi(portStr)
		if convErr != nil {
			return "", 0, apperr.BadRequest("invalid LDAP port number")
		}
		hostOnly = splitHost
		portNum = parsedPort
	} else {
		hostOnly = strings.TrimSuffix(strings.TrimPrefix(addrPart, "["), "]")
	}
	if !isAllowedStandardLDAPPort(portNum) {
		return "", 0, apperr.BadRequest("LDAP port must be one of standard directory ports: 389, 636, 3268, 3269")
	}
	return hostOnly, portNum, nil
}

func hasExplicitHostPort(addrPart string) bool {
	if strings.HasPrefix(addrPart, "[") {
		return strings.Contains(addrPart, "]:")
	}
	return strings.Count(addrPart, ":") == 1
}

func isAllowedStandardLDAPPort(port int) bool {
	return port == 389 || port == 636 || port == 3268 || port == 3269
}

// NewSafeOutboundHTTPClient 创建具备连接级私网/回环/云元数据拦截与防凭证泄漏重定向保护的受控 HTTP 客户端。
func NewSafeOutboundHTTPClient(timeout time.Duration) *http.Client {
	return NewSafeOutboundHTTPClientWithOptions(OutboundHTTPClientOptions{
		Timeout:               timeout,
		ResponseHeaderTimeout: timeout,
	})
}

// NewSafeOutboundStreamHTTPClient 创建适用于长连接 SSE 流读取的受控 HTTP 客户端（仅限制响应头等待超时，总时长由 Context 控制）。
func NewSafeOutboundStreamHTTPClient(responseHeaderTimeout time.Duration) *http.Client {
	return NewSafeOutboundHTTPClientWithOptions(OutboundHTTPClientOptions{
		ResponseHeaderTimeout: responseHeaderTimeout,
	})
}

// NewSafeOutboundHTTPClientWithOptions 按自定义安全选项创建受控外发 HTTP 客户端（底层 Transport 进程级池化复用防连接与协程泄漏）。
func NewSafeOutboundHTTPClientWithOptions(opts OutboundHTTPClientOptions) *http.Client {
	sharedTransport := acquireSharedOutboundTransport(opts)
	return &http.Client{
		Timeout:   opts.Timeout,
		Transport: sharedTransport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return validateSafeOutboundRedirect(req, via, opts)
		},
	}
}

func acquireSharedOutboundTransport(opts OutboundHTTPClientOptions) *http.Transport {
	isLongStream := opts.Timeout <= 0 && opts.ResponseHeaderTimeout > OUTBOUND_DEFAULT_RESP_HDR_LIMIT
	effectiveAllowLoopback := isEffectiveLoopbackAllowed(opts.AllowLoopback)
	effectiveSkipTLSVerify := opts.InsecureSkipVerify || allowLoopbackForTesting.Load()
	poolKey := sharedOutboundTransportKey{
		allowLoopback:    effectiveAllowLoopback,
		skipTLSVerify:    effectiveSkipTLSVerify,
		longStreamHeader: isLongStream,
	}
	sharedTransportsMu.Lock()
	defer sharedTransportsMu.Unlock()
	if cached, exists := sharedTransportsPool[poolKey]; exists {
		return cached
	}
	headerTimeout := OUTBOUND_DEFAULT_RESP_HDR_LIMIT
	if isLongStream {
		headerTimeout = OUTBOUND_STREAM_RESP_HDR_LIMIT
	}
	dialer := &net.Dialer{Timeout: OUTBOUND_DIAL_TIMEOUT, KeepAlive: 30 * time.Second}
	created := &http.Transport{
		TLSClientConfig: &tls.Config{
			MinVersion:         tls.VersionTLS12,
			InsecureSkipVerify: effectiveSkipTLSVerify,
		},
		TLSHandshakeTimeout:   OUTBOUND_TLS_HANDSHAKE_TIMEOUT,
		IdleConnTimeout:       OUTBOUND_IDLE_CONN_TIMEOUT,
		ResponseHeaderTimeout: headerTimeout,
		ExpectContinueTimeout: 1 * time.Second,
		MaxIdleConns:          OUTBOUND_MAX_IDLE_CONNS,
		MaxIdleConnsPerHost:   OUTBOUND_MAX_IDLE_CONNS_PER_HOST,
		DialContext: func(ctx context.Context, network string, addr string) (net.Conn, error) {
			return dialCheckedOutboundAddrWithLoopback(ctx, dialer, network, addr, effectiveAllowLoopback)
		},
	}
	sharedTransportsPool[poolKey] = created
	return created
}

func validateSafeOutboundRedirect(req *http.Request, via []*http.Request, opts OutboundHTTPClientOptions) error {
	if opts.DisableRedirects {
		return apperr.Forbidden("automatic HTTP redirect is disabled for this outbound request")
	}
	maxHops := opts.MaxRedirects
	if maxHops <= 0 {
		maxHops = MAX_REDIRECT_HOPS
	}
	if len(via) >= maxHops {
		return fmt.Errorf("too many redirects")
	}
	if err := ValidateSafeOutboundURLWithOptions(req.URL.String(), opts.AllowLoopback, true); err != nil {
		return err
	}
	if len(via) == 0 {
		return nil
	}
	if isHTTPSDowngradeRedirect(via, req.URL) {
		return apperr.Forbidden("outbound HTTP redirect from https to cleartext http is forbidden")
	}
	prevReq := via[len(via)-1]
	if !isSameOutboundOrigin(via[0].URL, req.URL) || !isSameOutboundOrigin(prevReq.URL, req.URL) {
		if hasUnsafeRedirectHopMethod(req, via[0], prevReq) {
			return apperr.Forbidden("cross-origin redirect with non-idempotent or body-carrying HTTP method is forbidden")
		}
		stripSensitiveCrossOriginHeaders(req.Header, opts.ExtraStripHeaders)
	}
	return nil
}

func isHTTPSDowngradeRedirect(via []*http.Request, targetURL *url.URL) bool {
	if targetURL == nil || !strings.EqualFold(targetURL.Scheme, "http") {
		return false
	}
	for _, prevReq := range via {
		if prevReq != nil && prevReq.URL != nil && strings.EqualFold(prevReq.URL.Scheme, "https") {
			return true
		}
	}
	return false
}

func isSameOutboundOrigin(firstURL *url.URL, secondURL *url.URL) bool {
	if firstURL == nil || secondURL == nil {
		return false
	}
	if !strings.EqualFold(firstURL.Scheme, secondURL.Scheme) {
		return false
	}
	if !strings.EqualFold(firstURL.Hostname(), secondURL.Hostname()) {
		return false
	}
	return effectiveURLPort(firstURL) == effectiveURLPort(secondURL)
}

func effectiveURLPort(parsedURL *url.URL) string {
	if port := parsedURL.Port(); port != "" {
		return port
	}
	if strings.EqualFold(parsedURL.Scheme, "https") {
		return "443"
	}
	if strings.EqualFold(parsedURL.Scheme, "http") {
		return "80"
	}
	return ""
}

func hasUnsafeRedirectHopMethod(currentReq *http.Request, originReq *http.Request, prevReq *http.Request) bool {
	return isUnsafeCrossOriginRedirectMethod(originReq) ||
		isUnsafeCrossOriginRedirectMethod(prevReq) ||
		isUnsafeCrossOriginRedirectMethod(currentReq)
}

func isUnsafeCrossOriginRedirectMethod(req *http.Request) bool {
	if req == nil {
		return false
	}
	methodUpper := strings.ToUpper(strings.TrimSpace(req.Method))
	switch methodUpper {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	}
	return req.Body != nil && req.Body != http.NoBody
}

func stripSensitiveCrossOriginHeaders(header http.Header, extraHeaders []string) {
	for headerKey := range header {
		if isSensitiveCrossOriginHeader(headerKey, extraHeaders) {
			delete(header, headerKey)
		}
	}
}

func isSensitiveCrossOriginHeader(headerKey string, extraHeaders []string) bool {
	lowerKey := strings.ToLower(strings.TrimSpace(headerKey))
	if lowerKey == "authorization" ||
		lowerKey == "cookie" ||
		lowerKey == "proxy-authorization" ||
		lowerKey == "x-api-key" ||
		strings.HasPrefix(lowerKey, "x-amz-") {
		return true
	}
	for _, extraName := range extraHeaders {
		if strings.EqualFold(lowerKey, strings.TrimSpace(extraName)) {
			return true
		}
	}
	return false
}

func dialCheckedOutboundAddrWithLoopback(
	ctx context.Context,
	dialer *net.Dialer,
	network string,
	addr string,
	allowLoopback bool,
) (net.Conn, error) {
	effectiveLoopback := isEffectiveLoopbackAllowed(allowLoopback)
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, apperr.BadRequest(fmt.Sprintf("invalid outbound address %q", addr))
	}
	safeIPs, resolveErr := resolveSinglePassSafeDialIPs(ctx, host, effectiveLoopback)
	if resolveErr != nil {
		return nil, resolveErr
	}
	return dialValidatedIPTargets(ctx, dialer, network, safeIPs, port)
}

func resolveSinglePassSafeDialIPs(ctx context.Context, rawHost string, effectiveLoopback bool) ([]net.IP, error) {
	lowerHost := strings.ToLower(strings.TrimSpace(rawHost))
	if lowerHost == "" {
		return nil, apperr.BadRequest("outbound host is required")
	}
	if isCloudMetadataHostname(lowerHost) {
		return nil, apperr.Forbidden(fmt.Sprintf("outbound dial blocked metadata host %q", rawHost))
	}
	if !effectiveLoopback && isLoopbackHostname(lowerHost) {
		return nil, apperr.Forbidden(fmt.Sprintf("outbound dial blocked localhost %q", rawHost))
	}
	if literalIP := net.ParseIP(lowerHost); literalIP != nil {
		if isForbiddenOutboundIPWithLoopback(literalIP, effectiveLoopback) {
			return nil, apperr.Forbidden(fmt.Sprintf("outbound dial blocked unsafe IP %s", literalIP.String()))
		}
		return []net.IP{literalIP}, nil
	}
	lookupCtx, cancel := context.WithTimeout(ctx, OUTBOUND_DNS_LOOKUP_TIMEOUT)
	defer cancel()
	resolvedAddrs, lookupErr := net.DefaultResolver.LookupIPAddr(lookupCtx, lowerHost)
	if lookupErr != nil || len(resolvedAddrs) == 0 {
		return nil, apperr.BadRequest(fmt.Sprintf("unable to resolve host %q", rawHost))
	}
	safeIPs := make([]net.IP, 0, len(resolvedAddrs))
	for _, entry := range resolvedAddrs {
		if isForbiddenOutboundIPWithLoopback(entry.IP, effectiveLoopback) {
			return nil, apperr.Forbidden(fmt.Sprintf("outbound dial blocked unsafe resolved IP %s", entry.IP.String()))
		}
		safeIPs = append(safeIPs, entry.IP)
	}
	return safeIPs, nil
}

func dialValidatedIPTargets(
	ctx context.Context,
	dialer *net.Dialer,
	network string,
	safeIPs []net.IP,
	port string,
) (net.Conn, error) {
	var lastErr error
	for _, targetIP := range safeIPs {
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(targetIP.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	if lastErr != nil {
		return nil, lastErr
	}
	return nil, apperr.BadRequest("no valid IP addresses available to dial")
}

// DialSafeOutboundTCP 建立单次 DNS 解析校验并按已验证 IP+Port 直连的外发 TCP 连接（消除二次解析 TOCTOU 窗口）。
func DialSafeOutboundTCP(ctx context.Context, rawHost string, port int, timeout time.Duration) (net.Conn, error) {
	cleanHost := strings.ToLower(strings.TrimSpace(rawHost))
	if cleanHost == "" || port <= 0 || port > 65535 {
		return nil, apperr.BadRequest("invalid outbound host or port")
	}
	dialCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	dialer := &net.Dialer{Timeout: timeout}
	return dialCheckedOutboundAddrWithLoopback(dialCtx, dialer, "tcp", net.JoinHostPort(cleanHost, strconv.Itoa(port)), false)
}
