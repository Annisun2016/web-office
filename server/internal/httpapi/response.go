package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
)

const MAX_JSON_BODY_BYTES = 1 << 20

type apiEnvelope struct {
	Success bool        `json:"success"`
	Data    any         `json:"data,omitempty"`
	Error   *errorBlock `json:"error,omitempty"`
}

type errorBlock struct {
	Code    apperr.ErrorCode `json:"code"`
	Message string           `json:"message"`
}

func writeJSONSuccess(writer http.ResponseWriter, statusCode int, payload any) {
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	writer.WriteHeader(statusCode)
	body := apiEnvelope{Success: true, Data: payload}
	if err := json.NewEncoder(writer).Encode(body); err != nil {
		slog.Error("writeJSONSuccess encode response failed", "err", err)
	}
}

func writeAppError(writer http.ResponseWriter, rawErr error) {
	mappedErr := apperr.AsAppError(rawErr)
	if mappedErr.StatusCode >= http.StatusInternalServerError {
		slog.Error("http handler internal error", "err", mappedErr)
	}
	writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	writer.WriteHeader(mappedErr.StatusCode)
	body := apiEnvelope{
		Success: false,
		Error: &errorBlock{
			Code:    mappedErr.Code,
			Message: mappedErr.Message,
		},
	}
	if err := json.NewEncoder(writer).Encode(body); err != nil {
		slog.Error("writeAppError encode response failed", "err", err)
	}
}

func decodeJSONBody(writer http.ResponseWriter, req *http.Request, target any) error {
	defer closeRequestBody(req.Body)
	limitedReader := http.MaxBytesReader(writer, req.Body, MAX_JSON_BODY_BYTES)
	decoder := json.NewDecoder(limitedReader)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return apperr.BadRequest("invalid JSON request body")
	}
	return nil
}

func decodeOptionalJSONBody(writer http.ResponseWriter, req *http.Request, target any) error {
	if req == nil || req.Body == nil || req.ContentLength == 0 {
		return nil
	}
	defer closeRequestBody(req.Body)
	limitedReader := http.MaxBytesReader(writer, req.Body, MAX_JSON_BODY_BYTES)
	decoder := json.NewDecoder(limitedReader)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		return apperr.BadRequest("invalid JSON request body")
	}
	return nil
}

func closeRequestBody(body io.Closer) {
	if body == nil {
		return
	}
	if err := body.Close(); err != nil {
		slog.Warn("close HTTP request body failed", "err", err)
	}
}

func extractClientIP(req *http.Request) string {
	remoteIP := parseRemoteHostIP(req.RemoteAddr)
	if !isTrustedReverseProxyIP(remoteIP) {
		return remoteIP
	}
	if forwarded := strings.TrimSpace(req.Header.Get("X-Forwarded-For")); forwarded != "" {
		if resolved := extractRightmostUntrustedIP(forwarded); resolved != "" {
			return resolved
		}
	}
	if realIP := strings.TrimSpace(req.Header.Get("X-Real-IP")); realIP != "" {
		if parsed := net.ParseIP(realIP); parsed != nil {
			return parsed.String()
		}
	}
	return remoteIP
}

func extractRightmostUntrustedIP(forwardedHeader string) string {
	rawParts := strings.Split(forwardedHeader, ",")
	validIPs := make([]string, 0, len(rawParts))
	for i := 0; i < len(rawParts); i++ {
		candidate := parseRemoteHostIP(rawParts[i])
		if parsed := net.ParseIP(candidate); parsed != nil {
			validIPs = append(validIPs, parsed.String())
		}
	}
	if len(validIPs) == 0 {
		return ""
	}
	for i := len(validIPs) - 1; i >= 0; i-- {
		if !isTrustedReverseProxyIP(validIPs[i]) {
			return validIPs[i]
		}
	}
	return validIPs[0]
}

func parseRemoteHostIP(rawAddr string) string {
	trimmed := strings.TrimSpace(rawAddr)
	host, _, err := net.SplitHostPort(trimmed)
	if err == nil && host != "" {
		return host
	}
	return trimmed
}

func isTrustedReverseProxyIP(remoteIP string) bool {
	parsed := net.ParseIP(strings.TrimSpace(remoteIP))
	if parsed == nil {
		return false
	}
	if parsed.IsLoopback() {
		return true
	}
	rawTrusted := strings.TrimSpace(os.Getenv("DOCSPACE_TRUSTED_PROXIES"))
	if rawTrusted == "" {
		return false
	}
	parts := strings.Split(rawTrusted, ",")
	validCIDRs, err := access.ValidateCIDRList(parts)
	if err != nil || len(validCIDRs) == 0 {
		return false
	}
	return access.IsClientIPAllowedByCIDRs(remoteIP, validCIDRs)
}

func setSessionCookie(writer http.ResponseWriter, cookieName string, isSecure bool, loginRes auth.LoginResult) {
	if loginRes.AccessToken == "" || loginRes.ExpiresAt == nil {
		return
	}
	http.SetCookie(writer, &http.Cookie{
		Name:     cookieName,
		Value:    loginRes.AccessToken,
		Path:     "/",
		Expires:  *loginRes.ExpiresAt,
		HttpOnly: true,
		Secure:   isSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func clearSessionCookie(writer http.ResponseWriter, cookieName string, isSecure bool) {
	http.SetCookie(writer, &http.Cookie{
		Name:     cookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0).UTC(),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   isSecure,
		SameSite: http.SameSiteLaxMode,
	})
}
