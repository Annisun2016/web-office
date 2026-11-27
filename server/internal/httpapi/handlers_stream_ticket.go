package httpapi

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/vfs"
)

const (
	STREAM_TICKET_TTL             = 15 * time.Minute
	MAX_STREAM_TICKET_BODY_BYTES  = 4096
)

type streamTicketRequest struct {
	Version int `json:"version"`
}

type streamTicketClaims struct {
	FileID     string `json:"fid"`
	Version    int    `json:"ver"`
	ExpiresAt  int64  `json:"exp"`
	UserID     string `json:"uid,omitempty"`
	SessionGen int64  `json:"sgen,omitempty"`
	TenantGen  int64  `json:"tgen,omitempty"`
	SessionID  string `json:"sid,omitempty"`
	APIKeyID   string `json:"kid,omitempty"`
	LinkToken  string `json:"ltk,omitempty"`
	PwdFP      string `json:"pfp,omitempty"`
}

func (srv *Server) handleIssueStreamTicket(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := strings.TrimSpace(req.PathValue("fileId"))
	verNum, parseErr := parseOptionalStreamTicketVersion(writer, req)
	if parseErr != nil {
		writeAppError(writer, parseErr)
		return
	}
	if strings.TrimSpace(actor.APIKeyID) != "" && !srv.isStreamAPIKeyActive(req.Context(), actor.UserID, actor.APIKeyID) {
		writeAppError(writer, apperr.Forbidden("API key is restricted by portal developer tools governance"))
		return
	}
	_, effLinkToken, inspectErr := srv.vfsSvc.InspectFileForStreamTicket(req.Context(), actor, fileID)
	if inspectErr != nil {
		writeAppError(writer, inspectErr)
		return
	}
	if verNum > 0 && !srv.doesFileVersionExist(req, fileID, verNum) {
		writeAppError(writer, apperr.NotFound("requested file version not found"))
		return
	}
	claims, buildErr := srv.buildStreamTicketClaims(req.Context(), actor, fileID, verNum, effLinkToken)
	if buildErr != nil {
		writeAppError(writer, buildErr)
		return
	}
	ticket, signErr := signStreamTicketClaims(srv.cfg.JWTSecret, claims)
	if signErr != nil {
		writeAppError(writer, signErr)
		return
	}
	streamURL := fmt.Sprintf("/api/v1/files/%s/stream?ticket=%s", url.PathEscape(fileID), url.QueryEscape(ticket))
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"ticket":    ticket,
		"expiresAt": claims.ExpiresAt,
		"streamUrl": streamURL,
	})
}

func (srv *Server) buildStreamTicketClaims(
	ctx context.Context,
	actor vfs.AccessContext,
	fileID string,
	verNum int,
	effLinkToken string,
) (streamTicketClaims, error) {
	pwdFP := ""
	if effLinkToken != "" && srv.vfsSvc != nil {
		pwdFP = srv.vfsSvc.ResolveLinkPasswordFingerprint(ctx, effLinkToken)
	}
	claims := streamTicketClaims{
		FileID:    fileID,
		Version:   verNum,
		ExpiresAt: time.Now().UTC().Add(STREAM_TICKET_TTL).Unix(),
		UserID:    strings.TrimSpace(actor.UserID),
		SessionID: strings.TrimSpace(actor.SessionID),
		APIKeyID:  strings.TrimSpace(actor.APIKeyID),
		LinkToken: effLinkToken,
		PwdFP:     pwdFP,
	}
	if claims.UserID == "" {
		return claims, nil
	}
	userGen, tenantGen, status, err := srv.queryUserAndTenantSessionGen(ctx, claims.UserID)
	if err != nil || status != "active" {
		return streamTicketClaims{}, apperr.Unauthorized("user session is no longer active")
	}
	claims.SessionGen = userGen
	claims.TenantGen = tenantGen
	return claims, nil
}

func (srv *Server) queryUserAndTenantSessionGen(ctx context.Context, userID string) (int64, int64, string, error) {
	var userGen, tenantGen int64
	var status string
	const sqlText = `
SELECT u.user_cookie_gen, ps.tenant_cookie_gen, u.status
FROM users u CROSS JOIN portal_settings ps
WHERE u.id = $1::uuid AND ps.singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText, userID).Scan(&userGen, &tenantGen, &status); err != nil {
		return 0, 0, "", err
	}
	return userGen, tenantGen, status, nil
}

func parseOptionalStreamTicketVersion(writer http.ResponseWriter, req *http.Request) (int, error) {
	if req.Body == nil {
		return 0, nil
	}
	req.Body = http.MaxBytesReader(writer, req.Body, MAX_STREAM_TICKET_BODY_BYTES)
	defer closeRequestBody(req.Body)
	rawBytes, err := io.ReadAll(req.Body)
	if err != nil {
		if isRequestBodyTooLargeError(err) {
			return 0, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "stream-ticket request body exceeds maximum size limit")
		}
		return 0, apperr.BadRequest("failed to read stream-ticket request body")
	}
	trimmed := strings.TrimSpace(string(rawBytes))
	if trimmed == "" {
		return 0, nil
	}
	var payload streamTicketRequest
	if err := json.Unmarshal([]byte(trimmed), &payload); err != nil {
		return 0, apperr.BadRequest("invalid JSON body for stream-ticket")
	}
	if payload.Version < 0 {
		return 0, apperr.BadRequest("version must be >= 0")
	}
	return payload.Version, nil
}

func (srv *Server) doesFileVersionExist(req *http.Request, fileID string, verNum int) bool {
	var exists bool
	const sqlText = `SELECT EXISTS (SELECT 1 FROM file_versions WHERE file_id = $1::uuid AND version = $2)`
	if err := srv.pool.QueryRow(req.Context(), sqlText, fileID, verNum).Scan(&exists); err != nil {
		return false
	}
	return exists
}

func (srv *Server) handleStreamFileByTicket(writer http.ResponseWriter, req *http.Request) {
	if srv.blobStore == nil || srv.pool == nil || srv.vfsSvc == nil {
		writeAppError(writer, apperr.NotFound("media stream storage unavailable"))
		return
	}
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	fileID := strings.TrimSpace(req.PathValue("fileId"))
	rawTicket := strings.TrimSpace(req.URL.Query().Get("ticket"))
	claims, verifyErr := verifyStreamTicketClaims(srv.cfg.JWTSecret, fileID, rawTicket)
	if verifyErr != nil {
		writeAppError(writer, verifyErr)
		return
	}
	if stateErr := srv.reverifyStreamTicketState(req, fileID, claims); stateErr != nil {
		writeAppError(writer, stateErr)
		return
	}
	title, mimeType, blobKey, shaHex, effVer, modTime, metaErr := srv.queryStreamTargetMetadata(req, fileID, claims.Version)
	if metaErr != nil {
		writeAppError(writer, metaErr)
		return
	}
	handle, openErr := srv.openPhysicalBlobForStream(blobKey, shaHex)
	if openErr != nil {
		writeAppError(writer, openErr)
		return
	}
	defer func() {
		if closeErr := handle.Close(); closeErr != nil {
			slog.Warn("close streamed media handle failed", "err", closeErr)
		}
	}()
	serveVersionedBlobFile(writer, req, handle, title, mimeType, modTime, true, shaHex, effVer)
}

func (srv *Server) reverifyStreamTicketState(req *http.Request, fileID string, claims streamTicketClaims) error {
	ctx := req.Context()
	actor := vfs.AccessContext{
		LinkToken: claims.LinkToken,
	}
	if claims.UserID != "" {
		portalType, err := srv.verifyTicketUserAndGeneration(ctx, claims)
		if err != nil {
			return err
		}
		actor.UserID = claims.UserID
		actor.PortalType = portalType
		actor.IsAuthenticated = true
		actor.SessionID = claims.SessionID
		actor.APIKeyID = claims.APIKeyID
	}
	return srv.vfsSvc.VerifyStreamTicketConsumptionWithPwdFP(ctx, actor, fileID, claims.PwdFP)
}

func (srv *Server) verifyTicketUserAndGeneration(ctx context.Context, claims streamTicketClaims) (access.PortalUserType, error) {
	var curUserGen, curTenantGen int64
	var status, portalTypeStr string
	const sqlText = `
SELECT u.user_cookie_gen, ps.tenant_cookie_gen, u.status, u.portal_type
FROM users u CROSS JOIN portal_settings ps
WHERE u.id = $1::uuid AND ps.singleton_id = 1`
	if err := srv.pool.QueryRow(ctx, sqlText, claims.UserID).Scan(&curUserGen, &curTenantGen, &status, &portalTypeStr); err != nil {
		return "", apperr.Unauthorized("stream ticket principal not found")
	}
	if status != "active" || curUserGen != claims.SessionGen || curTenantGen != claims.TenantGen {
		return "", apperr.Unauthorized("stream ticket invalidated by session generation change")
	}
	if claims.SessionID != "" && !srv.isStreamSessionRowActive(ctx, claims.UserID, claims.SessionID) {
		return "", apperr.Unauthorized("stream ticket login session has been revoked")
	}
	if claims.APIKeyID != "" && !srv.isStreamAPIKeyActive(ctx, claims.UserID, claims.APIKeyID) {
		return "", apperr.Unauthorized("stream ticket API key has been revoked")
	}
	return access.PortalUserType(strings.TrimSpace(portalTypeStr)), nil
}

func (srv *Server) isStreamSessionRowActive(ctx context.Context, userID string, sessionID string) bool {
	var active bool
	const sqlText = `SELECT EXISTS (SELECT 1 FROM auth_sessions WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL AND expires_at > NOW())`
	if err := srv.pool.QueryRow(ctx, sqlText, sessionID, userID).Scan(&active); err != nil {
		return false
	}
	return active
}

func (srv *Server) isStreamAPIKeyActive(ctx context.Context, userID string, keyID string) bool {
	var scopes []string
	var active, isDevToolsLimited bool
	var portalTypeStr, userStatus string
	const sqlText = `
SELECT ak.scopes,
       (ak.is_active AND (ak.expires_at IS NULL OR ak.expires_at > NOW())),
       u.portal_type,
       u.status,
       COALESCE((SELECT ps.limit_devtools_to_admins FROM portal_settings ps WHERE ps.singleton_id = 1), FALSE)
FROM api_keys ak
JOIN users u ON u.id = ak.user_id
WHERE ak.id = $1::uuid AND ak.user_id = $2::uuid`
	if err := srv.pool.QueryRow(ctx, sqlText, keyID, userID).Scan(&scopes, &active, &portalTypeStr, &userStatus, &isDevToolsLimited); err != nil || !active || userStatus != "active" {
		return false
	}
	if !access.CanUserCreateAPIKey(access.PortalUserType(strings.TrimSpace(portalTypeStr)), isDevToolsLimited) {
		return false
	}
	return access.HasScope(scopes, "files", false)
}

func signStreamTicketClaims(jwtSecret string, claims streamTicketClaims) (string, error) {
	rawJSON, err := json.Marshal(claims)
	if err != nil {
		return "", apperr.Internal("httpapi.signStreamTicketClaims marshal", err)
	}
	payloadB64 := base64.RawURLEncoding.EncodeToString(rawJSON)
	sigHex := computeStreamTicketPayloadHMAC(jwtSecret, payloadB64)
	return payloadB64 + "." + sigHex, nil
}

func verifyStreamTicketClaims(jwtSecret string, fileID string, rawTicket string) (streamTicketClaims, error) {
	if fileID == "" || rawTicket == "" {
		return streamTicketClaims{}, apperr.Unauthorized("missing media stream ticket")
	}
	parts := strings.Split(rawTicket, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return streamTicketClaims{}, apperr.Unauthorized("malformed media stream ticket")
	}
	expectedHex := computeStreamTicketPayloadHMAC(jwtSecret, parts[0])
	if !hmac.Equal([]byte(strings.ToLower(parts[1])), []byte(expectedHex)) {
		return streamTicketClaims{}, apperr.Unauthorized("media stream ticket signature mismatch")
	}
	rawJSON, decErr := base64.RawURLEncoding.DecodeString(parts[0])
	if decErr != nil {
		return streamTicketClaims{}, apperr.Unauthorized("invalid stream ticket encoding")
	}
	var claims streamTicketClaims
	if err := json.Unmarshal(rawJSON, &claims); err != nil || claims.FileID != fileID || claims.Version < 0 {
		return streamTicketClaims{}, apperr.Unauthorized("invalid stream ticket claims")
	}
	if time.Now().UTC().Unix() > claims.ExpiresAt {
		return streamTicketClaims{}, apperr.Unauthorized("media stream ticket has expired")
	}
	return claims, nil
}

func computeStreamTicketPayloadHMAC(jwtSecret string, payloadB64 string) string {
	mac := hmac.New(sha256.New, []byte(jwtSecret))
	mac.Write([]byte("stream-v2|" + payloadB64))
	return hex.EncodeToString(mac.Sum(nil))
}

func (srv *Server) queryStreamTargetMetadata(
	req *http.Request,
	fileID string,
	verNum int,
) (string, string, string, string, int, time.Time, error) {
	var title, mimeType, blobKey, shaHex string
	var effVer int
	var modTime time.Time
	if verNum > 0 {
		const verSQL = `
SELECT f.title, f.mime_type, fv.blob_key, fv.blob_sha256, fv.version, fv.created_at
FROM file_versions fv JOIN files f ON f.id = fv.file_id
WHERE fv.file_id = $1::uuid AND fv.version = $2 AND f.root_folder_type <> 'trash_root'`
		if err := srv.pool.QueryRow(req.Context(), verSQL, fileID, verNum).Scan(&title, &mimeType, &blobKey, &shaHex, &effVer, &modTime); err != nil {
			return "", "", "", "", 0, time.Time{}, apperr.NotFound("target media version not found")
		}
		return title, mimeType, blobKey, shaHex, effVer, modTime, nil
	}
	const curSQL = `
SELECT title, mime_type, blob_key, blob_sha256, current_version, updated_at
FROM files WHERE id = $1::uuid AND root_folder_type <> 'trash_root'`
	if err := srv.pool.QueryRow(req.Context(), curSQL, fileID).Scan(&title, &mimeType, &blobKey, &shaHex, &effVer, &modTime); err != nil {
		return "", "", "", "", 0, time.Time{}, apperr.NotFound("target media file not found")
	}
	return title, mimeType, blobKey, shaHex, effVer, modTime, nil
}

func (srv *Server) openPhysicalBlobForStream(blobKey string, shaHex string) (*os.File, error) {
	if handle, _, err := srv.blobStore.OpenBlobReader(shaHex); err == nil {
		return handle, nil
	}
	handle, err := srv.blobStore.OpenStream(blobKey)
	if err != nil {
		return nil, apperr.NotFound("media blob missing on disk")
	}
	return handle, nil
}
