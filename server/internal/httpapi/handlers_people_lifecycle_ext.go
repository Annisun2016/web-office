package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/security"
)

type userPreferencesView struct {
	ThemeMode   string          `json:"themeMode"`
	NotifyPrefs map[string]bool `json:"notifyPrefs"`
}

const purgeReleaseUserLocksSQL = `
DELETE FROM tag_links tl
USING tags tg
WHERE tl.tag_id = tg.id
  AND tg.owner_id IS NULL
  AND tg.tag_type = 'locked'
  AND (tg.name = $1 OR tl.created_by = $1::uuid)
  AND tg.name <> 'system'`

const markUserSoftDeletedSQL = `
UPDATE users
SET status = 'deleted',
    email = CASE WHEN COALESCE(email, '') <> '' THEN email || $1 ELSE email END,
    username = CASE WHEN COALESCE(username, '') <> '' THEN username || $1 ELSE username END,
    phone = '',
    quota_bytes = 0,
    user_cookie_gen = user_cookie_gen + 1,
    updated_at = NOW()
WHERE id = $2::uuid`

func (srv *Server) handleGetMyPreferences(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	out := userPreferencesView{
		ThemeMode:   "light",
		NotifyPrefs: map[string]bool{"email": true, "inApp": true, "roomUpdates": true},
	}
	var rawNotify []byte
	const sqlText = `SELECT COALESCE(theme_mode, 'light'), COALESCE(notify_prefs_json, '{}'::jsonb) FROM users WHERE id = $1::uuid`
	if err := srv.pool.QueryRow(req.Context(), sqlText, caller.UserID).Scan(&out.ThemeMode, &rawNotify); err == nil {
		var parsed map[string]bool
		if json.Unmarshal(rawNotify, &parsed) == nil && len(parsed) > 0 {
			out.NotifyPrefs = parsed
		}
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func (srv *Server) handleUpdateMyPreferences(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input userPreferencesView
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	mode := strings.ToLower(strings.TrimSpace(input.ThemeMode))
	if mode != "light" && mode != "dark" && mode != "high-contrast" && mode != "system" {
		mode = "light"
	}
	if input.NotifyPrefs == nil {
		input.NotifyPrefs = map[string]bool{"email": true, "inApp": true, "roomUpdates": true}
	}
	notifyBytes, err := json.Marshal(input.NotifyPrefs)
	if err != nil {
		writeAppError(writer, apperr.BadRequest("invalid notifyPrefs"))
		return
	}
	if _, execErr := srv.pool.Exec(req.Context(),
		"UPDATE users SET theme_mode = $1, notify_prefs_json = $2::jsonb, updated_at = NOW() WHERE id = $3::uuid",
		mode, string(notifyBytes), caller.UserID,
	); execErr != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleUpdateMyPreferences update", execErr))
		return
	}
	input.ThemeMode = mode
	writeJSONSuccess(writer, http.StatusOK, input)
}

func (srv *Server) handlePurgeTerminatedMember(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		writeAppError(writer, apperr.Forbidden("only owner or admin can permanently delete accounts"))
		return
	}
	targetID := strings.TrimSpace(req.PathValue("userId"))
	if targetID == "" || targetID == caller.UserID {
		writeAppError(writer, apperr.BadRequest("cannot delete your own account"))
		return
	}
	var gcCandidates []string
	txErr := db.WithTx(req.Context(), srv.pool, func(tx pgx.Tx) error {
		var statusStr, roleStr string
		const lockSQL = `SELECT status, portal_type FROM users WHERE id = $1::uuid FOR UPDATE`
		if err := tx.QueryRow(req.Context(), lockSQL, targetID).Scan(&statusStr, &roleStr); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apperr.BadRequest("仅支持彻底删除已停用（Terminated）的非所有者账号")
			}
			return apperr.Internal("httpapi.handlePurgeTerminatedMember lock user", err)
		}
		if statusStr != "terminated" || roleStr == string(access.PORTAL_OWNER) {
			return apperr.BadRequest("仅支持彻底删除已停用（Terminated）的非所有者账号")
		}
		if roleStr == string(access.PORTAL_ADMIN) && caller.PortalType != access.PORTAL_OWNER {
			return apperr.Forbidden("only portal owner can permanently delete an administrator account")
		}
		hashes, err := srv.purgeSingleTerminatedUserInTx(req.Context(), tx, targetID)
		gcCandidates = hashes
		return err
	})
	if txErr != nil {
		writeAppError(writer, txErr)
		return
	}
	srv.finalizePurgedAccountsPostCommit(req.Context(), []string{targetID}, gcCandidates)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handlePurgeTerminatedGuests(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManageAllUsers {
		writeAppError(writer, apperr.Forbidden("only owner or admin can purge terminated guests"))
		return
	}
	var purgedIDs []string
	var gcCandidates []string
	txErr := db.WithTx(req.Context(), srv.pool, func(tx pgx.Tx) error {
		guestIDs, err := lockTerminatedGuestIDsInTx(req.Context(), tx)
		if err != nil {
			return err
		}
		for _, guestID := range guestIDs {
			hashes, purgeErr := srv.purgeSingleTerminatedUserInTx(req.Context(), tx, guestID)
			if purgeErr != nil {
				return purgeErr
			}
			purgedIDs = append(purgedIDs, guestID)
			gcCandidates = append(gcCandidates, hashes...)
		}
		return nil
	})
	if txErr != nil {
		writeAppError(writer, txErr)
		return
	}
	srv.finalizePurgedAccountsPostCommit(req.Context(), purgedIDs, gcCandidates)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"purgedCount": int64(len(purgedIDs))})
}

func lockTerminatedGuestIDsInTx(ctx context.Context, tx pgx.Tx) ([]string, error) {
	rows, err := tx.Query(ctx, "SELECT id::text FROM users WHERE portal_type = 'guest' AND status = 'terminated' ORDER BY id ASC FOR UPDATE")
	if err != nil {
		return nil, apperr.Internal("httpapi.lockTerminatedGuestIDsInTx query", err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var guestID string
		if scanErr := rows.Scan(&guestID); scanErr != nil {
			return nil, apperr.Internal("httpapi.lockTerminatedGuestIDsInTx scan", scanErr)
		}
		ids = append(ids, guestID)
	}
	return ids, rows.Err()
}

func (srv *Server) purgeSingleTerminatedUserInTx(ctx context.Context, tx pgx.Tx, userID string) ([]string, error) {
	var ownedRoomsCount int
	const checkOwnedRoomsSQL = `
SELECT COUNT(*) FROM folders
WHERE owner_id = $1::uuid
  AND root_folder_type <> 'trash_root'
  AND (
      root_room_id = id
      OR folder_type IN ('editing_room', 'custom_room', 'filling_forms_room', 'public_room', 'virtual_data_room', 'ai_room')
  )`
	if err := tx.QueryRow(ctx, checkOwnedRoomsSQL, userID).Scan(&ownedRoomsCount); err != nil {
		return nil, apperr.Internal("httpapi.purgeSingleTerminatedUserInTx check owned rooms", err)
	}
	if ownedRoomsCount > 0 {
		return nil, apperr.Conflict("cannot permanently delete member who still owns active, archived, or template rooms; reassign user data first")
	}
	if err := cleanupUserOrgAndGrantReferencesInTx(ctx, tx, userID); err != nil {
		return nil, err
	}
	var hashes []string
	if srv.vfsSvc != nil {
		collected, err := srv.vfsSvc.PurgeUserPersonalStorageInTx(ctx, tx, userID)
		if err != nil {
			return nil, err
		}
		hashes = collected
	}
	shortTag := userID
	if len(shortTag) > 8 {
		shortTag = shortTag[:8]
	}
	suffix := fmt.Sprintf(".deleted.%d.%s", time.Now().UnixNano(), shortTag)
	if _, err := tx.Exec(ctx, markUserSoftDeletedSQL, suffix, userID); err != nil {
		return nil, apperr.Internal("httpapi.purgeSingleTerminatedUserInTx mark deleted", err)
	}
	return hashes, nil
}

func cleanupUserOrgAndGrantReferencesInTx(ctx context.Context, tx pgx.Tx, userID string) error {
	stmts := []string{
		"UPDATE groups SET manager_id = NULL, updated_at = NOW() WHERE manager_id = $1::uuid",
		"DELETE FROM group_members WHERE user_id = $1::uuid",
		"DELETE FROM user_relations WHERE manager_id = $1::uuid OR guest_id = $1::uuid",
		"DELETE FROM form_role_mappings WHERE user_id = $1::uuid AND is_submitted = FALSE",
		"DELETE FROM access_grants WHERE subject_type = 'user' AND subject_id = $1::uuid",
		"DELETE FROM tags WHERE owner_id = $1::uuid",
		purgeReleaseUserLocksSQL,
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1::uuid AND revoked_at IS NULL",
		"UPDATE api_keys SET is_active = FALSE WHERE user_id = $1::uuid",
		"UPDATE portal_invitation_links SET is_revoked = TRUE WHERE created_by = $1::uuid AND is_revoked = FALSE",
	}
	for _, sqlStmt := range stmts {
		if _, err := tx.Exec(ctx, sqlStmt, userID); err != nil {
			return apperr.Internal("httpapi.cleanupUserOrgAndGrantReferencesInTx exec", err)
		}
	}
	return nil
}

func (srv *Server) finalizePurgedAccountsPostCommit(ctx context.Context, userIDs []string, gcCandidates []string) {
	if srv.vfsSvc != nil && len(gcCandidates) > 0 {
		srv.vfsSvc.CollectUnreferencedBlobs(ctx, gcCandidates)
	}
	for _, userID := range userIDs {
		if srv.collabHub != nil {
			srv.collabHub.DisconnectUserSessions(userID, "account_deleted")
		}
		if srv.workspaceHub != nil {
			srv.workspaceHub.BroadcastLogoutForUser(userID, "", "account_deleted")
		}
	}
	if srv.collabHub != nil && len(userIDs) > 0 {
		srv.collabHub.ReevaluateAllSessionsForUser(ctx, "", "account_deleted")
	}
}

type transferPortalOwnerPayload struct {
	TargetUserID    string `json:"targetUserId"`
	CurrentPassword string `json:"currentPassword"`
	TOTPCode        string `json:"totpCode"`
}

func (srv *Server) handleTransferPortalOwner(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if caller.IsAPIKeyAuth {
		writeAppError(writer, apperr.Forbidden("API keys are not allowed to transfer portal ownership"))
		return
	}
	if caller.PortalType != access.PORTAL_OWNER {
		writeAppError(writer, apperr.Forbidden("only current portal owner can transfer portal ownership"))
		return
	}
	var input transferPortalOwnerPayload
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	cleanTargetID := strings.TrimSpace(input.TargetUserID)
	if cleanTargetID == "" || cleanTargetID == caller.UserID {
		writeAppError(writer, apperr.BadRequest("valid target admin userId is required"))
		return
	}
	if err := srv.executePortalOwnerTransferTx(req, caller, cleanTargetID, input.CurrentPassword, input.TOTPCode); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.notifyPortalOwnerTransferRealtime(req.Context(), caller.UserID, cleanTargetID)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"transferred": true, "newOwnerId": cleanTargetID})
}

func (srv *Server) executePortalOwnerTransferTx(
	req *http.Request,
	caller auth.Principal,
	targetID string,
	password string,
	totpCode string,
) error {
	ownerID := caller.UserID
	clientIP := extractClientIP(req)
	scopeKey := "owner_transfer:" + ownerID
	if srv.authSvc != nil {
		if err := srv.authSvc.CheckSensitiveActionAllowed(req.Context(), scopeKey, clientIP); err != nil {
			return err
		}
	}
	return db.WithTx(req.Context(), srv.pool, func(tx pgx.Tx) error {
		maxPaidSeats, err := lockPortalSeatLimitAndUsersInTx(req.Context(), tx, ownerID, targetID)
		if err != nil {
			return err
		}
		if err := validateOwnerTransferTargetAndSeatQuotaInTx(req.Context(), tx, targetID, maxPaidSeats); err != nil {
			return err
		}
		if err := srv.verifyCurrentOwnerPasswordForUpdate(req.Context(), tx, ownerID, password, totpCode, scopeKey, clientIP); err != nil {
			return err
		}
		if err := applyPortalOwnerRoleSwapAndRevokeInTx(req.Context(), tx, ownerID, targetID); err != nil {
			return err
		}
		const auditSQL = `
INSERT INTO audit_events (actor_id, actor_name, action, entry_type, entry_id, target_user_id, client_ip)
VALUES ($1::uuid, $2, 'portal.owner.transfer', 'user', $3::uuid, $3::uuid, $4)`
		if _, err := tx.Exec(req.Context(), auditSQL, ownerID, caller.DisplayName, targetID, clientIP); err != nil {
			return apperr.Internal("record owner transfer audit", err)
		}
		if srv.authSvc != nil {
			srv.authSvc.ResetSensitiveActionFailures(scopeKey, clientIP)
		}
		return nil
	})
}

func lockPortalSeatLimitAndUsersInTx(ctx context.Context, tx pgx.Tx, ownerID string, targetID string) (int, error) {
	var maxPaidSeats int
	if err := tx.QueryRow(ctx, "SELECT max_paid_seats FROM portal_settings WHERE singleton_id = 1 FOR UPDATE").Scan(&maxPaidSeats); err != nil {
		return 0, apperr.Internal("load portal max_paid_seats", err)
	}
	orderedIDs := []string{ownerID, targetID}
	if strings.Compare(strings.ToLower(orderedIDs[0]), strings.ToLower(orderedIDs[1])) > 0 {
		orderedIDs[0], orderedIDs[1] = orderedIDs[1], orderedIDs[0]
	}
	for _, userID := range orderedIDs {
		var lockedID string
		if err := tx.QueryRow(ctx, "SELECT id::text FROM users WHERE id = $1::uuid FOR UPDATE", userID).Scan(&lockedID); err != nil {
			if userID == targetID {
				return 0, apperr.NotFound("target member not found")
			}
			return 0, apperr.Forbidden("only active portal owner can transfer portal ownership")
		}
	}
	return maxPaidSeats, nil
}

func applyPortalOwnerRoleSwapAndRevokeInTx(ctx context.Context, tx pgx.Tx, ownerID string, targetID string) error {
	if _, err := tx.Exec(ctx,
		"UPDATE users SET portal_type = 'admin', user_cookie_gen = user_cookie_gen + 1, updated_at = NOW() WHERE id = $1::uuid",
		ownerID,
	); err != nil {
		return apperr.Internal("demote old owner", err)
	}
	if _, err := tx.Exec(ctx,
		"UPDATE users SET portal_type = 'owner', user_cookie_gen = user_cookie_gen + 1, updated_at = NOW() WHERE id = $1::uuid",
		targetID,
	); err != nil {
		return apperr.Internal("promote new owner", err)
	}
	if _, err := tx.Exec(ctx,
		"UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id IN ($1::uuid, $2::uuid) AND revoked_at IS NULL",
		ownerID, targetID,
	); err != nil {
		return apperr.Internal("revoke transferred owner sessions", err)
	}
	return nil
}

func (srv *Server) verifyCurrentOwnerPasswordForUpdate(
	ctx context.Context,
	tx pgx.Tx,
	ownerID string,
	password string,
	totpCode string,
	scopeKey string,
	clientIP string,
) error {
	var ownerRole access.PortalUserType
	var ownerStatus, pwdHash, totpSecret string
	var isTOTPEnabled bool
	const ownerSQL = `
SELECT portal_type, status, password_hash, is_totp_enabled, COALESCE(totp_secret, '')
FROM users WHERE id = $1::uuid AND status <> 'deleted' FOR UPDATE`
	if err := tx.QueryRow(ctx, ownerSQL, ownerID).Scan(&ownerRole, &ownerStatus, &pwdHash, &isTOTPEnabled, &totpSecret); err != nil {
		return apperr.Forbidden("only active portal owner can transfer portal ownership")
	}
	if ownerRole != access.PORTAL_OWNER || ownerStatus != "active" {
		return apperr.Forbidden("only active portal owner can transfer portal ownership")
	}
	if !security.IsPasswordMatch(pwdHash, password) {
		return srv.recordOwnerTransferAuthFailure(ctx, scopeKey, clientIP, "当前登录密码校验不正确")
	}
	if isTOTPEnabled {
		cleanCode := strings.TrimSpace(totpCode)
		isValidCode, isReplay := srv.authSvc.VerifyAndClaimTOTPCode(ownerID, totpSecret, cleanCode, time.Now().UTC())
		if !isValidCode {
			if isReplay {
				return srv.recordOwnerTransferAuthFailure(ctx, scopeKey, clientIP, "该动态口令已使用过，请等待下一个 6 位动态口令生成后再试")
			}
			return srv.recordOwnerTransferAuthFailure(ctx, scopeKey, clientIP, "已开启两步验证的所有者必须提供有效的 6 位动态口令")
		}
	}
	return nil
}

func (srv *Server) recordOwnerTransferAuthFailure(ctx context.Context, scopeKey string, clientIP string, unauthorizedMsg string) error {
	if srv.authSvc != nil && srv.authSvc.RecordSensitiveActionFailure(ctx, scopeKey, clientIP) {
		return apperr.TooManyRequests("安全验证失败次数过多，请稍后再试")
	}
	return apperr.Unauthorized(unauthorizedMsg)
}

func validateOwnerTransferTargetAndSeatQuotaInTx(ctx context.Context, tx pgx.Tx, targetID string, maxPaidSeats int) error {
	var targetRole access.PortalUserType
	var targetStatus string
	if err := tx.QueryRow(ctx, "SELECT portal_type, status FROM users WHERE id = $1::uuid FOR UPDATE", targetID).Scan(&targetRole, &targetStatus); err != nil {
		return apperr.NotFound("target member not found")
	}
	if targetStatus != "active" || (targetRole != access.PORTAL_ADMIN && targetRole != access.PORTAL_ROOM_ADMIN && targetRole != access.PORTAL_USER) {
		return apperr.BadRequest("目标账号必须为正常激活状态的组织正式成员或管理员")
	}
	if !access.IsPaidPortalType(targetRole) {
		var paidSeats int
		const countSQL = `SELECT COUNT(*) FROM users WHERE portal_type IN ('owner', 'admin', 'room_admin') AND status IN ('active', 'pending')`
		if err := tx.QueryRow(ctx, countSQL).Scan(&paidSeats); err != nil {
			return apperr.Internal("count active paid seats", err)
		}
		if paidSeats >= maxPaidSeats {
			return apperr.Conflict("管理员席位已达上限")
		}
	}
	return nil
}

func (srv *Server) notifyPortalOwnerTransferRealtime(ctx context.Context, oldOwnerID string, newOwnerID string) {
	if srv.collabHub != nil {
		srv.collabHub.DisconnectUserSessions(oldOwnerID, "portal_owner_transferred")
		srv.collabHub.DisconnectUserSessions(newOwnerID, "portal_owner_transferred")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.BroadcastLogoutForUser(oldOwnerID, "", "portal_owner_transferred")
		srv.workspaceHub.BroadcastLogoutForUser(newOwnerID, "", "portal_owner_transferred")
	}
}
