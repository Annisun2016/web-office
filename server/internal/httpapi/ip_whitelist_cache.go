package httpapi

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
)

const IP_WHITELIST_CACHE_TTL = 15 * time.Second

type ipWhitelistSnapshot struct {
	prefixes  []netip.Prefix
	expiresAt time.Time
}

// InvalidateIPWhitelistCache 立即失效门户 IP 白名单内存快照缓存，供门户配置变更、初始化向导及整库恢复后秒级刷新。
func (srv *Server) InvalidateIPWhitelistCache() {
	if srv == nil {
		return
	}
	srv.ipWhitelistSnap.Store(nil)
}

// portalIPWhitelistMiddleware 在全局 HTTP 入口基于 atomic.Pointer 预解析 []netip.Prefix 快照校验门户 IP 白名单。
func (srv *Server) portalIPWhitelistMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		if srv.pool == nil || req.URL.Path == "/api/v1/health" {
			next.ServeHTTP(writer, req)
			return
		}
		snap, ok := srv.resolveIPWhitelistSnapshot(req.Context())
		if ok && len(snap.prefixes) > 0 {
			clientIP := extractClientIP(req)
			if !isClientIPMatchedByPrefixes(clientIP, snap.prefixes) {
				writeAppError(writer, apperr.Forbidden("client IP is blocked by portal IP whitelist"))
				return
			}
		}
		next.ServeHTTP(writer, req)
	})
}

func (srv *Server) resolveIPWhitelistSnapshot(ctx context.Context) (*ipWhitelistSnapshot, bool) {
	now := time.Now()
	current := srv.ipWhitelistSnap.Load()
	if current != nil && now.Before(current.expiresAt) {
		return current, true
	}
	srv.ipWhitelistMu.Lock()
	defer srv.ipWhitelistMu.Unlock()

	rechecked := srv.ipWhitelistSnap.Load()
	if rechecked != nil && now.Before(rechecked.expiresAt) {
		return rechecked, true
	}
	var rawCIDRs []string
	const sqlText = `SELECT COALESCE(ip_whitelist_cidrs, ARRAY[]::TEXT[]) FROM portal_settings WHERE singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText).Scan(&rawCIDRs); err != nil {
		if rechecked != nil {
			return rechecked, true
		}
		return nil, false
	}
	fresh := &ipWhitelistSnapshot{
		prefixes:  parseWhitelistPrefixes(rawCIDRs),
		expiresAt: time.Now().Add(IP_WHITELIST_CACHE_TTL),
	}
	srv.ipWhitelistSnap.Store(fresh)
	return fresh, true
}

func parseWhitelistPrefixes(rawCIDRs []string) []netip.Prefix {
	if len(rawCIDRs) == 0 {
		return nil
	}
	prefixes := make([]netip.Prefix, 0, len(rawCIDRs))
	for _, entry := range rawCIDRs {
		if parsed, ok := parseSingleNetipPrefix(entry); ok {
			prefixes = append(prefixes, parsed)
		}
	}
	return prefixes
}

func parseSingleNetipPrefix(rawEntry string) (netip.Prefix, bool) {
	trimmed := strings.TrimSpace(rawEntry)
	if trimmed == "" {
		return netip.Prefix{}, false
	}
	if strings.Contains(trimmed, "/") {
		parsedPrefix, err := netip.ParsePrefix(trimmed)
		if err != nil {
			return netip.Prefix{}, false
		}
		unmappedAddr := parsedPrefix.Addr().Unmap()
		if unmappedAddr != parsedPrefix.Addr() && unmappedAddr.Is4() && parsedPrefix.Bits() >= 96 {
			return netip.PrefixFrom(unmappedAddr, parsedPrefix.Bits()-96).Masked(), true
		}
		return parsedPrefix.Masked(), true
	}
	parsedAddr, err := netip.ParseAddr(trimmed)
	if err != nil {
		return netip.Prefix{}, false
	}
	cleanAddr := parsedAddr.Unmap()
	return netip.PrefixFrom(cleanAddr, cleanAddr.BitLen()), true
}

func isClientIPMatchedByPrefixes(clientIP string, prefixes []netip.Prefix) bool {
	if len(prefixes) == 0 {
		return true
	}
	hostText := strings.TrimSpace(clientIP)
	if splitHost, _, err := net.SplitHostPort(hostText); err == nil && splitHost != "" {
		hostText = splitHost
	}
	parsedAddr, err := netip.ParseAddr(hostText)
	if err != nil {
		return false
	}
	cleanAddr := parsedAddr.Unmap()
	for _, pfx := range prefixes {
		if pfx.Contains(cleanAddr) {
			return true
		}
	}
	return false
}
