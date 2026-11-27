package auth

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const MAX_API_KEYS_PER_USER = 20

// CreateAPIKeyInput 定义创建 sk- 个人 API Key 的请求载荷。
type CreateAPIKeyInput struct {
	Name          string   `json:"name"`
	Scopes        []string `json:"scopes"`
	IPCIDRs       []string `json:"ipCidrs"`
	ExpiresInDays int      `json:"expiresInDays"`
}

// UpdateAPIKeyInput 定义启停或更新个人 API Key 的请求载荷。
type UpdateAPIKeyInput struct {
	Name     *string   `json:"name,omitempty"`
	Scopes   *[]string `json:"scopes,omitempty"`
	IPCIDRs  *[]string `json:"ipCidrs,omitempty"`
	IsActive *bool     `json:"isActive,omitempty"`
}

// CreateAPIKey 生成 sk- 开头的高熵个人 API Key，仅此一次返回明文，数据库只存 SHA-256 与末 4 位后缀。
func (svc *Service) CreateAPIKey(
	ctx context.Context,
	caller Principal,
	input CreateAPIKeyInput,
	clientIP string,
) (APIKeyCreatedResult, error) {
	if caller.IsAPIKeyAuth {
		return APIKeyCreatedResult{}, apperr.Forbidden("禁止使用 API 密钥创建、修改或吊销 API 密钥，请使用交互式登录会话操作")
	}
	cleanName, validScopes, validCIDRs, plainKey, expiresAt, err := prepareCreateAPIKeyParams(input)
	if err != nil {
		return APIKeyCreatedResult{}, err
	}
	var out APIKeyCreatedResult
	err = db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if err := ensureCanCreateAPIKeyInTx(ctx, tx, caller); err != nil {
			return err
		}
		rec, insertErr := insertAPIKeyRow(ctx, tx, caller.UserID, cleanName, plainKey, validScopes, validCIDRs, expiresAt)
		if insertErr != nil {
			return insertErr
		}
		out = APIKeyCreatedResult{PlainKey: plainKey, Record: rec}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "developer.apikey.create", "", "", caller.UserID, clientIP, nil)
	})
	return out, err
}

func prepareCreateAPIKeyParams(input CreateAPIKeyInput) (string, []string, []string, string, *time.Time, error) {
	cleanName := strings.TrimSpace(input.Name)
	if cleanName == "" {
		return "", nil, nil, "", nil, apperr.BadRequest("api key name must not be empty")
	}
	validScopes, err := access.NormalizeAndValidateScopes(input.Scopes)
	if err != nil {
		return "", nil, nil, "", nil, apperr.AsAppError(err)
	}
	validCIDRs, err := access.ValidateCIDRList(input.IPCIDRs)
	if err != nil {
		return "", nil, nil, "", nil, apperr.BadRequest(err.Error())
	}
	randHex, err := randomHexString(API_KEY_RANDOM_BYTES)
	if err != nil {
		return "", nil, nil, "", nil, apperr.Internal("auth.CreateAPIKey random", err)
	}
	var expiresAt *time.Time
	if input.ExpiresInDays > 0 {
		exp := time.Now().UTC().Add(time.Duration(input.ExpiresInDays*24) * time.Hour)
		expiresAt = &exp
	}
	return cleanName, validScopes, validCIDRs, API_KEY_PREFIX + randHex, expiresAt, nil
}

func ensureCanCreateAPIKeyInTx(ctx context.Context, tx pgx.Tx, caller Principal) error {
	settings, err := loadPortalSettings(ctx, tx)
	if err != nil {
		return err
	}
	if !access.CanUserCreateAPIKey(caller.PortalType, settings.IsDevToolsLimitedToAdmins) {
		return apperr.Forbidden("your portal account role is not permitted to create API keys")
	}
	var count int
	if err := tx.QueryRow(ctx, "SELECT COUNT(*) FROM api_keys WHERE user_id = $1::uuid", caller.UserID).Scan(&count); err != nil {
		return apperr.Internal("auth.ensureCanCreateAPIKeyInTx count", err)
	}
	if count >= MAX_API_KEYS_PER_USER {
		return apperr.Conflict("maximum number of personal API keys reached")
	}
	return nil
}

func insertAPIKeyRow(
	ctx context.Context,
	tx pgx.Tx,
	userID string,
	name string,
	plainKey string,
	scopes []string,
	ipCIDRs []string,
	expiresAt *time.Time,
) (APIKeyRecord, error) {
	postfix := plainKey[len(plainKey)-4:]
	keyHash := sha256Hex(plainKey)
	rec := APIKeyRecord{
		UserID:     userID,
		Name:       name,
		KeyPostfix: postfix,
		Scopes:     scopes,
		IPCIDRs:    ipCIDRs,
		IsActive:   true,
		ExpiresAt:  expiresAt,
	}
	const sqlText = `
INSERT INTO api_keys (user_id, name, key_sha256, key_postfix, scopes, ip_cidrs, is_active, expires_at)
VALUES ($1::uuid, $2, $3, $4, $5, $6, TRUE, $7)
RETURNING id::text, created_at`
	if err := tx.QueryRow(ctx, sqlText, userID, name, keyHash, postfix, scopes, ipCIDRs, expiresAt).Scan(
		&rec.ID, &rec.CreatedAt,
	); err != nil {
		return APIKeyRecord{}, apperr.Internal("auth.insertAPIKeyRow insert", err)
	}
	return rec, nil
}

// ListMyAPIKeys 查询当前用户已创建的全部个人 API Keys 脱敏元数据。
func (svc *Service) ListMyAPIKeys(ctx context.Context, caller Principal) ([]APIKeyRecord, error) {
	const sqlText = `
SELECT id::text, user_id::text, name, key_postfix, scopes, ip_cidrs, is_active, last_used_at, expires_at, created_at
FROM api_keys WHERE user_id = $1::uuid ORDER BY created_at DESC`
	rows, err := svc.pool.Query(ctx, sqlText, caller.UserID)
	if err != nil {
		return nil, apperr.Internal("auth.ListMyAPIKeys query", err)
	}
	defer rows.Close()

	items := make([]APIKeyRecord, 0)
	for rows.Next() {
		var item APIKeyRecord
		if err := rows.Scan(
			&item.ID, &item.UserID, &item.Name, &item.KeyPostfix, &item.Scopes,
			&item.IPCIDRs, &item.IsActive, &item.LastUsedAt, &item.ExpiresAt, &item.CreatedAt,
		); err != nil {
			return nil, apperr.Internal("auth.ListMyAPIKeys scan", err)
		}
		if item.Scopes == nil {
			item.Scopes = []string{}
		}
		if item.IPCIDRs == nil {
			item.IPCIDRs = []string{}
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("auth.ListMyAPIKeys rows err", err)
	}
	return items, nil
}

// GetCurrentAPIKeySelf 返回当前正在使用的 sk- API Key 自身的自省元数据（对标 GET /api/2.0/keys/@self）。
func (svc *Service) GetCurrentAPIKeySelf(ctx context.Context, caller Principal) (APIKeyRecord, error) {
	if !caller.IsAPIKeyAuth || caller.APIKeyID == "" {
		return APIKeyRecord{}, apperr.BadRequest("current request is not authenticated via an API key")
	}
	return loadAPIKeyByID(ctx, svc.pool, caller.APIKeyID, caller.UserID)
}

// UpdateAPIKey 更新本人名下指定 API Key 的名称、Scopes、IP 白名单或启停状态并记录安全审计。
func (svc *Service) UpdateAPIKey(
	ctx context.Context,
	caller Principal,
	keyID string,
	input UpdateAPIKeyInput,
	clientIPs ...string,
) (APIKeyRecord, error) {
	if caller.IsAPIKeyAuth {
		return APIKeyRecord{}, apperr.Forbidden("禁止使用 API 密钥创建、修改或吊销 API 密钥，请使用交互式登录会话操作")
	}
	clientIP := ""
	if len(clientIPs) > 0 {
		clientIP = strings.TrimSpace(clientIPs[0])
	}
	var updated APIKeyRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		existing, err := loadAPIKeyByID(ctx, tx, keyID, caller.UserID)
		if err != nil {
			return err
		}
		next, err := mergeAPIKeyPatch(existing, input)
		if err != nil {
			return err
		}
		const sqlText = `
UPDATE api_keys SET name = $1, scopes = $2, ip_cidrs = $3, is_active = $4
WHERE id = $5::uuid AND user_id = $6::uuid`
		if _, err := tx.Exec(ctx, sqlText, next.Name, next.Scopes, next.IPCIDRs, next.IsActive, keyID, caller.UserID); err != nil {
			return apperr.Internal("auth.UpdateAPIKey exec", err)
		}
		updated = next
		auditMeta := map[string]any{"keyId": keyID, "name": next.Name, "isActive": next.IsActive, "scopes": next.Scopes}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "developer.apikey.update", "api_key", keyID, caller.UserID, clientIP, auditMeta)
	})
	return updated, err
}

func mergeAPIKeyPatch(existing APIKeyRecord, input UpdateAPIKeyInput) (APIKeyRecord, error) {
	next := existing
	if input.Name != nil {
		trimmed := strings.TrimSpace(*input.Name)
		if trimmed == "" {
			return APIKeyRecord{}, apperr.BadRequest("api key name must not be empty")
		}
		next.Name = trimmed
	}
	if input.Scopes != nil {
		scopes, err := access.NormalizeAndValidateScopes(*input.Scopes)
		if err != nil {
			return APIKeyRecord{}, apperr.AsAppError(err)
		}
		next.Scopes = scopes
	}
	if input.IPCIDRs != nil {
		cidrs, err := access.ValidateCIDRList(*input.IPCIDRs)
		if err != nil {
			return APIKeyRecord{}, apperr.BadRequest(err.Error())
		}
		next.IPCIDRs = cidrs
	}
	if input.IsActive != nil {
		next.IsActive = *input.IsActive
	}
	return next, nil
}

// DeleteAPIKey 物理删除本人名下的指定个人 API Key。
func (svc *Service) DeleteAPIKey(ctx context.Context, caller Principal, keyID string, clientIP string) error {
	if caller.IsAPIKeyAuth {
		return apperr.Forbidden("禁止使用 API 密钥创建、修改或吊销 API 密钥，请使用交互式登录会话操作")
	}
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		cmdTag, err := tx.Exec(ctx, "DELETE FROM api_keys WHERE id = $1::uuid AND user_id = $2::uuid", keyID, caller.UserID)
		if err != nil {
			return apperr.Internal("auth.DeleteAPIKey delete", err)
		}
		if cmdTag.RowsAffected() == 0 {
			return apperr.NotFound("api key not found")
		}
		return recordAuditEvent(ctx, tx, caller.UserID, caller.DisplayName, "developer.apikey.delete", "", "", caller.UserID, clientIP, nil)
	})
}

// AuthenticateAPIKey 校验 Bearer sk-... 令牌的有效性、所属用户状态与 IP 白名单。
func (svc *Service) AuthenticateAPIKey(ctx context.Context, rawKey string, clientIP string) (Principal, error) {
	keyHash := sha256Hex(strings.TrimSpace(rawKey))
	const sqlText = `
SELECT k.id::text, k.name, k.scopes, k.ip_cidrs, k.is_active, k.expires_at,
       u.id::text, u.email, u.display_name, u.portal_type, u.status,
       ps.ip_whitelist_cidrs, ps.limit_devtools_to_admins
FROM api_keys k
JOIN users u ON u.id = k.user_id
JOIN portal_settings ps ON ps.singleton_id = 1
WHERE k.key_sha256 = $1`
	var principal Principal
	var keyCIDRs, portalCIDRs []string
	var isActive, isDevToolsLimited bool
	var expiresAt *time.Time
	var portalTypeStr, userStatus string

	err := svc.pool.QueryRow(ctx, sqlText, keyHash).Scan(
		&principal.APIKeyID, &principal.APIKeyName, &principal.APIKeyScopes, &keyCIDRs, &isActive, &expiresAt,
		&principal.UserID, &principal.Email, &principal.DisplayName, &portalTypeStr, &userStatus,
		&portalCIDRs, &isDevToolsLimited,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Principal{}, apperr.Unauthorized("invalid API key")
		}
		return Principal{}, apperr.Internal("auth.AuthenticateAPIKey query", err)
	}
	principal.PortalType = access.PortalUserType(portalTypeStr)
	principal.IsAPIKeyAuth = true
	if err := checkAPIKeyConstraints(principal.PortalType, userStatus, isActive, expiresAt, isDevToolsLimited, clientIP, keyCIDRs, portalCIDRs); err != nil {
		return Principal{}, err
	}
	if _, err := svc.pool.Exec(ctx, "UPDATE api_keys SET last_used_at = NOW() WHERE id = $1::uuid", principal.APIKeyID); err != nil {
		return Principal{}, apperr.Internal("auth.AuthenticateAPIKey touch last_used_at", err)
	}
	return principal, nil
}

func checkAPIKeyConstraints(
	userType access.PortalUserType,
	userStatus string,
	isActive bool,
	expiresAt *time.Time,
	isDevToolsLimited bool,
	clientIP string,
	keyCIDRs []string,
	portalCIDRs []string,
) error {
	if !isActive || userStatus != "active" {
		return apperr.Unauthorized("API key or owner account is inactive")
	}
	if expiresAt != nil && time.Now().UTC().After(*expiresAt) {
		return apperr.Unauthorized("API key has expired")
	}
	if !access.CanUserCreateAPIKey(userType, isDevToolsLimited) {
		return apperr.Forbidden("API key access disabled for this account role")
	}
	if !access.IsClientIPAllowedByCIDRs(clientIP, portalCIDRs) || !access.IsClientIPAllowedByCIDRs(clientIP, keyCIDRs) {
		return apperr.Forbidden("client IP is rejected by API key or portal IP whitelist")
	}
	return nil
}

func loadAPIKeyByID(ctx context.Context, querier db.Querier, keyID string, userID string) (APIKeyRecord, error) {
	const sqlText = `
SELECT id::text, user_id::text, name, key_postfix, scopes, ip_cidrs, is_active, last_used_at, expires_at, created_at
FROM api_keys WHERE id = $1::uuid AND user_id = $2::uuid`
	var rec APIKeyRecord
	err := querier.QueryRow(ctx, sqlText, keyID, userID).Scan(
		&rec.ID, &rec.UserID, &rec.Name, &rec.KeyPostfix, &rec.Scopes,
		&rec.IPCIDRs, &rec.IsActive, &rec.LastUsedAt, &rec.ExpiresAt, &rec.CreatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return APIKeyRecord{}, apperr.NotFound("api key not found")
		}
		return APIKeyRecord{}, apperr.Internal("auth.loadAPIKeyByID scan", err)
	}
	if rec.Scopes == nil {
		rec.Scopes = []string{}
	}
	if rec.IPCIDRs == nil {
		rec.IPCIDRs = []string{}
	}
	return rec, nil
}
