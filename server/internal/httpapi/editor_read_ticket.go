package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/vfs"
)

const DEFAULT_EDITOR_READ_TICKET_TTL = 15 * time.Minute

var blockedEditorBypassExts = map[string]bool{
	".zip": true,
	".7z":  true,
	".rar": true,
	".tar": true,
	".gz":  true,
	".tgz": true,
	".bz2": true,
	".xz":  true,
	".sql": true,
	".dmg": true,
	".iso": true,
	".exe": true,
	".bin": true,
}

type editorReadTicketClaims struct {
	FileID     string `json:"fid"`
	SubjectKey string `json:"sub"`
	ExpiresAt  int64  `json:"exp"`
}

func buildEditorTicketSubjectKey(actor vfs.AccessContext) string {
	return fmt.Sprintf("uid=%s|ltk=%s", strings.TrimSpace(actor.UserID), strings.TrimSpace(actor.LinkToken))
}

func issueEditorReadTicket(secret string, fileID string, subjectKey string, ttl time.Duration) string {
	effectiveTTL := ttl
	if effectiveTTL <= 0 {
		effectiveTTL = DEFAULT_EDITOR_READ_TICKET_TTL
	}
	claims := editorReadTicketClaims{
		FileID:     strings.TrimSpace(fileID),
		SubjectKey: subjectKey,
		ExpiresAt:  time.Now().UTC().Add(effectiveTTL).Unix(),
	}
	rawJSON, err := json.Marshal(claims)
	if err != nil {
		return ""
	}
	payloadB64 := base64.RawURLEncoding.EncodeToString(rawJSON)
	sigHex := computeEditorReadTicketHMAC(secret, payloadB64)
	return payloadB64 + "." + sigHex
}

func verifyEditorReadTicket(secret string, rawTicket string, expectedFileID string, expectedSubjectKey string) error {
	cleanTicket := strings.TrimSpace(rawTicket)
	if secret == "" || cleanTicket == "" || strings.TrimSpace(expectedFileID) == "" {
		return apperr.Forbidden("missing editor read ticket for download-restricted file")
	}
	parts := strings.Split(cleanTicket, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return apperr.Forbidden("malformed editor read ticket")
	}
	expectedHex := computeEditorReadTicketHMAC(secret, parts[0])
	if !hmac.Equal([]byte(strings.ToLower(parts[1])), []byte(expectedHex)) {
		return apperr.Forbidden("editor read ticket signature mismatch")
	}
	rawJSON, decErr := base64.RawURLEncoding.DecodeString(parts[0])
	if decErr != nil {
		return apperr.Forbidden("invalid editor read ticket encoding")
	}
	var claims editorReadTicketClaims
	if err := json.Unmarshal(rawJSON, &claims); err != nil {
		return apperr.Forbidden("invalid editor read ticket payload")
	}
	if claims.FileID != strings.TrimSpace(expectedFileID) || claims.SubjectKey != expectedSubjectKey {
		return apperr.Forbidden("editor read ticket does not match target file or caller")
	}
	if time.Now().UTC().Unix() > claims.ExpiresAt {
		return apperr.Forbidden("editor read ticket has expired")
	}
	return nil
}

func computeEditorReadTicketHMAC(secret string, payloadB64 string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("editor-read-v1|" + payloadB64))
	return hex.EncodeToString(mac.Sum(nil))
}

func extractRequestEditorReadTicket(req *http.Request) string {
	return firstNonEmptyHeaderOrQuery(
		req,
		[]string{"X-DocSpace-Editor-Ticket"},
		[]string{"editorTicket"},
	)
}

func isBlockedEditorBypassExtension(fileExt string, fileTitle string) bool {
	extFromField := strings.ToLower(strings.TrimSpace(fileExt))
	if extFromField != "" && !strings.HasPrefix(extFromField, ".") {
		extFromField = "." + extFromField
	}
	if blockedEditorBypassExts[extFromField] {
		return true
	}
	extFromTitle := strings.ToLower(strings.TrimSpace(filepath.Ext(fileTitle)))
	return blockedEditorBypassExts[extFromTitle]
}

func (srv *Server) verifyRestrictedEditorReadBypass(
	req *http.Request,
	actor vfs.AccessContext,
	fileMeta vfs.FileEntry,
) error {
	if fileMeta.Capabilities.CanDownload {
		return nil
	}
	rawTicket := extractRequestEditorReadTicket(req)
	subjectKey := buildEditorTicketSubjectKey(actor)
	if err := verifyEditorReadTicket(srv.cfg.JWTSecret, rawTicket, fileMeta.ID, subjectKey); err != nil {
		fallbackActor := vfs.AccessContext{UserID: actor.UserID, IsAuthenticated: actor.IsAuthenticated}
		if !actor.IsAuthenticated || actor.UserID == "" || verifyEditorReadTicket(srv.cfg.JWTSecret, rawTicket, fileMeta.ID, buildEditorTicketSubjectKey(fallbackActor)) != nil {
			return err
		}
	}
	if isBlockedEditorBypassExtension(fileMeta.Ext, fileMeta.Title) {
		return apperr.Forbidden("archive or binary package cannot bypass download restriction via editor read")
	}
	return nil
}
