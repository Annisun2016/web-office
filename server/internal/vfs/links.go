package vfs

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/security"
)

const (
	LINK_TOKEN_BYTES             = 20
	DEFAULT_LINK_BF_MAX_ATTEMPTS = 5
	DEFAULT_LINK_BF_WINDOW_SEC   = 300
	DEFAULT_LINK_BF_BLOCK_SEC    = 900
)

type vfsClientIPKey struct{}

var defaultVFSLimiter = security.NewBruteForceLimiter()

// WithClientIP 将真实客户端 IP 注入上下文供 VFS 外链口令核验限流读取。
func WithClientIP(ctx context.Context, clientIP string) context.Context {
	return context.WithValue(ctx, vfsClientIPKey{}, strings.TrimSpace(clientIP))
}

func clientIPFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	val, isStr := ctx.Value(vfsClientIPKey{}).(string)
	if isStr {
		return strings.TrimSpace(val)
	}
	return ""
}

// SetBruteForceLimiter 为当前 VFS 服务绑定自定义防爆破限流器实例。
func (svc *Service) SetBruteForceLimiter(limiter *security.BruteForceLimiter) {
	if svc == nil || limiter == nil {
		return
	}
	svc.limiterMu.Lock()
	svc.limiter = limiter
	svc.limiterMu.Unlock()
}

func (svc *Service) linkBruteForceLimiter() *security.BruteForceLimiter {
	if svc == nil {
		return defaultVFSLimiter
	}
	svc.limiterMu.RLock()
	existing := svc.limiter
	svc.limiterMu.RUnlock()
	if existing != nil {
		return existing
	}
	svc.limiterMu.Lock()
	defer svc.limiterMu.Unlock()
	if svc.limiter == nil {
		svc.limiter = security.NewBruteForceLimiter()
	}
	return svc.limiter
}

// UpsertLinkInput 定义创建或更新主外链/命名附加外链的请求载荷。
type UpsertLinkInput struct {
	LinkID         string           `json:"linkId"`
	IsPrimary      bool             `json:"isPrimary"`
	ShareRole      access.ShareRole `json:"shareRole"`
	Title          string           `json:"title"`
	IsInternal     bool             `json:"isInternal"`
	PlainPassword  string           `json:"password"`
	ClearPassword  bool             `json:"clearPassword"`
	ExpiresAt      *time.Time       `json:"expiresAt"`
	IsDenyDownload bool             `json:"isDenyDownload"`
}

// UpsertExternalLink 创建或更新主外链或命名附加外链，严格执行 PrimaryLinkRevoked 防静默复活与 Public/Forms 房间自动轮换法则。
func (svc *Service) UpsertExternalLink(
	ctx context.Context,
	actor AccessContext,
	entryType string,
	entryID string,
	input UpsertLinkInput,
) (ExternalLinkRecord, error) {
	var out ExternalLinkRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		folderType, checkErr := svc.verifyCanManageEntryACLInTx(ctx, tx, actor, entryType, entryID)
		if checkErr != nil {
			return checkErr
		}
		if !access.IsAllowedExternalLinkShareRole(input.ShareRole, input.IsPrimary) {
			return apperr.BadRequest("invalid or forbidden shareRole for external link")
		}
		if input.IsPrimary && input.ShareRole == access.ROLE_NONE {
			revokedOut, revErr := handlePrimaryLinkRevocation(ctx, tx, entryType, entryID, folderType, actor.UserID)
			out = revokedOut
			return revErr
		}
		if !input.IsInternal {
			if err := ensurePublicExternalShareAllowedInTx(ctx, tx); err != nil {
				return err
			}
		}
		rec, saveErr := saveActiveExternalLinkInTx(ctx, tx, entryType, entryID, actor.UserID, input)
		out = rec
		return saveErr
	})
	return out, err
}

func ensurePublicExternalShareAllowedInTx(ctx context.Context, querier db.Querier) error {
	var isExtAllowed bool
	if err := querier.QueryRow(ctx, "SELECT allow_external_share FROM portal_settings WHERE singleton_id = 1").Scan(&isExtAllowed); err != nil {
		return apperr.Internal("vfs.ensurePublicExternalShareAllowedInTx portal setting", err)
	}
	if !isExtAllowed {
		return apperr.Forbidden("external sharing is disabled by portal administrator")
	}
	return nil
}

func (svc *Service) verifyCanManageEntryACLInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	entryType string,
	entryID string,
) (string, error) {
	return svc.verifyCanManageEntryACLWithQuerier(ctx, tx, actor, entryType, entryID)
}

func (svc *Service) verifyCanManageEntryACLWithQuerier(
	ctx context.Context,
	querier db.Querier,
	actor AccessContext,
	entryType string,
	entryID string,
) (string, error) {
	if actor.IsAPIKeyReadOnly {
		return "", apperr.Forbidden("read-only API key cannot manage or inspect external links")
	}
	if entryType == "folder" {
		folder, err := loadFolderByID(ctx, querier, entryID, actor.UserID)
		if err != nil {
			return "", err
		}
		_, caps, err := svc.ResolveFolderAccess(ctx, querier, folder, actor)
		if err != nil || !caps.CanManageACL {
			return "", apperr.Forbidden("insufficient permissions to manage folder external links")
		}
		return folder.FolderType, nil
	}
	if entryType == "file" {
		file, err := loadFileByID(ctx, querier, entryID, actor.UserID)
		if err != nil {
			return "", err
		}
		_, caps, err := svc.ResolveFileAccess(ctx, querier, file, actor)
		if err != nil || !caps.CanManageACL {
			return "", apperr.Forbidden("insufficient permissions to manage file external links")
		}
		return "file", nil
	}
	return "", apperr.BadRequest("entryType must be 'folder' or 'file'")
}

// handlePrimaryLinkRevocation 对标 DocSpace 法则 3：
// PublicRoom 与 FillingFormsRoom 吊销主外链时自动轮换新 Token 保持常驻；其余条目删除主外链并打 primary_link_revoked 标签防复活。
func handlePrimaryLinkRevocation(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	folderType string,
	actorUserID string,
) (ExternalLinkRecord, error) {
	isAlwaysOnRoom := entryType == "folder" &&
		(folderType == string(access.ROOM_PUBLIC) || folderType == string(access.ROOM_FILLING_FORMS))
	if isAlwaysOnRoom {
		defaultRole := access.ROLE_READ
		if folderType == string(access.ROOM_FILLING_FORMS) {
			defaultRole = access.ROLE_FILL_FORMS
		}
		newToken, err := generateRandomLinkToken()
		if err != nil {
			return ExternalLinkRecord{}, err
		}
		return upsertPrimaryLinkRow(ctx, tx, entryType, entryID, newToken, defaultRole, LinkOptions{Title: "Primary Link"}, actorUserID, true)
	}
	if _, err := tx.Exec(ctx,
		"DELETE FROM access_grants WHERE entry_type = $1 AND entry_id = $2::uuid AND subject_type = 'primary_external_link'",
		entryType, entryID,
	); err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.handlePrimaryLinkRevocation delete primary", err)
	}
	if err := attachSystemTagInTx(ctx, tx, "", "primary_link_revoked", "revoked", entryType, entryID, actorUserID); err != nil {
		return ExternalLinkRecord{}, err
	}
	return ExternalLinkRecord{EntryType: entryType, EntryID: entryID, IsPrimary: true, ShareRole: access.ROLE_NONE}, nil
}

func saveActiveExternalLinkInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	actorUserID string,
	input UpsertLinkInput,
) (ExternalLinkRecord, error) {
	existingPrimaryHash := ""
	if input.IsPrimary && strings.TrimSpace(input.PlainPassword) == "" && !input.ClearPassword {
		loadedHash, err := loadActivePrimaryLinkPasswordHashInTx(ctx, tx, entryType, entryID)
		if err != nil {
			return ExternalLinkRecord{}, err
		}
		existingPrimaryHash = loadedHash
	}
	opts, err := buildLinkOptions(input, existingPrimaryHash)
	if err != nil {
		return ExternalLinkRecord{}, err
	}
	if input.IsPrimary {
		if err := detachSystemTagInTx(ctx, tx, "", "primary_link_revoked", entryType, entryID); err != nil {
			return ExternalLinkRecord{}, err
		}
		newToken, err := generateRandomLinkToken()
		if err != nil {
			return ExternalLinkRecord{}, err
		}
		return upsertPrimaryLinkRow(ctx, tx, entryType, entryID, newToken, input.ShareRole, opts, actorUserID, false)
	}
	return upsertNamedAdditionalLinkRow(ctx, tx, entryType, entryID, actorUserID, input, opts)
}

func loadActivePrimaryLinkPasswordHashInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
) (string, error) {
	isRevoked, err := hasSystemTag(ctx, tx, "", "primary_link_revoked", entryType, entryID)
	if err != nil || isRevoked {
		return "", err
	}
	var rawOpts []byte
	const sqlText = `
SELECT options_json FROM access_grants
WHERE entry_type = $1 AND entry_id = $2::uuid AND subject_type = 'primary_external_link'`
	if err := tx.QueryRow(ctx, sqlText, entryType, entryID).Scan(&rawOpts); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil
		}
		return "", apperr.Internal("vfs.loadActivePrimaryLinkPasswordHashInTx query", err)
	}
	if len(rawOpts) == 0 {
		return "", nil
	}
	var prevOpts LinkOptions
	if err := json.Unmarshal(rawOpts, &prevOpts); err != nil {
		return "", apperr.Internal("vfs.loadActivePrimaryLinkPasswordHashInTx unmarshal", err)
	}
	return prevOpts.PasswordHash, nil
}

func buildLinkOptions(input UpsertLinkInput, existingPasswordHash string) (LinkOptions, error) {
	pwHash := existingPasswordHash
	if input.ClearPassword {
		pwHash = ""
	} else if strings.TrimSpace(input.PlainPassword) != "" {
		hashed, err := security.HashPassword(input.PlainPassword)
		if err != nil {
			return LinkOptions{}, apperr.Internal("vfs.buildLinkOptions hash password", err)
		}
		pwHash = hashed
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		if input.IsPrimary {
			title = "Primary Link"
		} else {
			title = "Named Link"
		}
	}
	return LinkOptions{
		Title:          title,
		IsInternal:     input.IsInternal,
		PasswordHash:   pwHash,
		HasPassword:    pwHash != "",
		ExpiresAt:      input.ExpiresAt,
		IsDenyDownload: input.IsDenyDownload,
	}, nil
}

func upsertPrimaryLinkRow(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	token string,
	role access.ShareRole,
	opts LinkOptions,
	actorUserID string,
	shouldForceRotateToken bool,
) (ExternalLinkRecord, error) {
	optsJSON, err := json.Marshal(opts)
	if err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.upsertPrimaryLinkRow marshal opts", err)
	}
	tokenUpdateExpr := "COALESCE(access_grants.link_token, EXCLUDED.link_token)"
	if shouldForceRotateToken {
		tokenUpdateExpr = "EXCLUDED.link_token"
	}
	sqlText := `
INSERT INTO access_grants (entry_type, entry_id, subject_type, subject_id, link_token, share_role, granted_by, options_json)
VALUES ($1, $2::uuid, 'primary_external_link', $2::uuid, $3, $4, $5::uuid, $6::jsonb)
ON CONFLICT (entry_type, entry_id, subject_type, subject_id)
DO UPDATE SET link_token = ` + tokenUpdateExpr + `,
              share_role = EXCLUDED.share_role,
              options_json = EXCLUDED.options_json,
              updated_at = NOW()
RETURNING id::text, link_token, created_at, updated_at`
	rec := ExternalLinkRecord{
		EntryType: entryType, EntryID: entryID, IsPrimary: true,
		ShareRole: role, Options: sanitizeLinkOptionsForClient(opts), GrantedBy: actorUserID,
	}
	if err := tx.QueryRow(ctx, sqlText, entryType, entryID, token, string(role), actorUserID, string(optsJSON)).Scan(
		&rec.ID, &rec.LinkToken, &rec.CreatedAt, &rec.UpdatedAt,
	); err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.upsertPrimaryLinkRow exec", err)
	}
	return rec, nil
}

func upsertNamedAdditionalLinkRow(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	actorUserID string,
	input UpsertLinkInput,
	opts LinkOptions,
) (ExternalLinkRecord, error) {
	if strings.TrimSpace(input.LinkID) != "" {
		return updateExistingNamedLink(ctx, tx, entryType, entryID, input, actorUserID)
	}
	newToken, err := generateRandomLinkToken()
	if err != nil {
		return ExternalLinkRecord{}, err
	}
	optsJSON, err := json.Marshal(opts)
	if err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.upsertNamedAdditionalLinkRow marshal", err)
	}
	const sqlText = `
INSERT INTO access_grants (entry_type, entry_id, subject_type, subject_id, link_token, share_role, granted_by, options_json)
VALUES ($1, $2::uuid, 'external_link', gen_random_uuid(), $3, $4, $5::uuid, $6::jsonb)
RETURNING id::text, created_at, updated_at`
	rec := ExternalLinkRecord{
		EntryType: entryType, EntryID: entryID, IsPrimary: false, LinkToken: newToken,
		ShareRole: input.ShareRole, Options: sanitizeLinkOptionsForClient(opts), GrantedBy: actorUserID,
	}
	if err := tx.QueryRow(ctx, sqlText, entryType, entryID, newToken, string(input.ShareRole), actorUserID, string(optsJSON)).Scan(
		&rec.ID, &rec.CreatedAt, &rec.UpdatedAt,
	); err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.upsertNamedAdditionalLinkRow insert", err)
	}
	return rec, nil
}

func updateExistingNamedLink(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	input UpsertLinkInput,
	actorUserID string,
) (ExternalLinkRecord, error) {
	var existingOptsRaw []byte
	var linkToken string
	var createdAt time.Time
	const loadSQL = `
SELECT link_token, options_json, created_at FROM access_grants
WHERE id = $1::uuid AND entry_type = $2 AND entry_id = $3::uuid AND subject_type = 'external_link'`
	if err := tx.QueryRow(ctx, loadSQL, input.LinkID, entryType, entryID).Scan(&linkToken, &existingOptsRaw, &createdAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ExternalLinkRecord{}, apperr.NotFound("named external link not found")
		}
		return ExternalLinkRecord{}, apperr.Internal("vfs.updateExistingNamedLink load", err)
	}
	var prevOpts LinkOptions
	if len(existingOptsRaw) > 0 {
		if err := json.Unmarshal(existingOptsRaw, &prevOpts); err != nil {
			return ExternalLinkRecord{}, apperr.Internal("vfs.updateExistingNamedLink unmarshal", err)
		}
	}
	mergedOpts, err := buildLinkOptions(input, prevOpts.PasswordHash)
	if err != nil {
		return ExternalLinkRecord{}, err
	}
	optsJSON, err := json.Marshal(mergedOpts)
	if err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.updateExistingNamedLink marshal", err)
	}
	var updatedAt time.Time
	if err := tx.QueryRow(ctx,
		"UPDATE access_grants SET share_role = $1, options_json = $2::jsonb, updated_at = NOW() WHERE id = $3::uuid RETURNING updated_at",
		string(input.ShareRole), string(optsJSON), input.LinkID,
	).Scan(&updatedAt); err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.updateExistingNamedLink update", err)
	}
	return ExternalLinkRecord{
		ID: input.LinkID, EntryType: entryType, EntryID: entryID, LinkToken: linkToken,
		ShareRole: input.ShareRole, Options: sanitizeLinkOptionsForClient(mergedOpts),
		GrantedBy: actorUserID, CreatedAt: createdAt, UpdatedAt: updatedAt,
	}, nil
}

// ListExternalLinks 列出目标目录/房间/文件的全部主外链与附加命名外链（强制要求 CanManageACL 权限防只读窃取外链 Token）。
func (svc *Service) ListExternalLinks(
	ctx context.Context,
	actor AccessContext,
	entryType string,
	entryID string,
) ([]ExternalLinkRecord, bool, error) {
	if _, err := svc.verifyCanManageEntryACLWithQuerier(ctx, svc.pool, actor, entryType, entryID); err != nil {
		return nil, false, err
	}
	isPrimaryRevoked, err := hasSystemTag(ctx, svc.pool, "", "primary_link_revoked", entryType, entryID)
	if err != nil {
		return nil, false, err
	}
	const sqlText = `
SELECT id::text, subject_type, COALESCE(link_token, ''), share_role, options_json, granted_by::text, created_at, updated_at
FROM access_grants
WHERE entry_type = $1 AND entry_id = $2::uuid AND subject_type IN ('primary_external_link', 'external_link')
ORDER BY CASE WHEN subject_type = 'primary_external_link' THEN 0 ELSE 1 END, created_at ASC`
	rows, err := svc.pool.Query(ctx, sqlText, entryType, entryID)
	if err != nil {
		return nil, false, apperr.Internal("vfs.ListExternalLinks query", err)
	}
	defer rows.Close()

	links := make([]ExternalLinkRecord, 0)
	for rows.Next() {
		rec, scanErr := scanExternalLinkRow(rows, entryType, entryID)
		if scanErr != nil {
			return nil, false, scanErr
		}
		links = append(links, rec)
	}
	return links, isPrimaryRevoked, rows.Err()
}

func scanExternalLinkRow(rows pgx.Rows, entryType string, entryID string) (ExternalLinkRecord, error) {
	var rec ExternalLinkRecord
	var subjType, roleStr string
	var optsRaw []byte
	if err := rows.Scan(
		&rec.ID, &subjType, &rec.LinkToken, &roleStr, &optsRaw, &rec.GrantedBy, &rec.CreatedAt, &rec.UpdatedAt,
	); err != nil {
		return ExternalLinkRecord{}, apperr.Internal("vfs.scanExternalLinkRow scan", err)
	}
	var opts LinkOptions
	if len(optsRaw) > 0 {
		if err := json.Unmarshal(optsRaw, &opts); err != nil {
			return ExternalLinkRecord{}, apperr.Internal("vfs.scanExternalLinkRow unmarshal", err)
		}
	}
	rec.EntryType = entryType
	rec.EntryID = entryID
	rec.IsPrimary = subjType == "primary_external_link"
	rec.ShareRole = access.ShareRole(roleStr)
	rec.Options = sanitizeLinkOptionsForClient(opts)
	return rec, nil
}

// DeleteExternalLink 删除指定的附加命名外链（主外链请通过 UpsertExternalLink 传 shareRole='none' 触发规范吊销）。
func (svc *Service) DeleteExternalLink(ctx context.Context, actor AccessContext, entryType string, entryID string, linkID string) error {
	return db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		if _, err := svc.verifyCanManageEntryACLInTx(ctx, tx, actor, entryType, entryID); err != nil {
			return err
		}
		cmdTag, err := tx.Exec(ctx,
			"DELETE FROM access_grants WHERE id = $1::uuid AND entry_type = $2 AND entry_id = $3::uuid AND subject_type = 'external_link'",
			linkID, entryType, entryID,
		)
		if err != nil {
			return apperr.Internal("vfs.DeleteExternalLink exec", err)
		}
		if cmdTag.RowsAffected() == 0 {
			return apperr.NotFound("additional external link not found")
		}
		return nil
	})
}

// VerifyExternalLinkPassword 校验受口令保护的外链密码，通过后签发与该 linkToken 绑定的口令通行签名。
func (svc *Service) VerifyExternalLinkPassword(ctx context.Context, linkToken string, plainPassword string) (string, error) {
	return svc.VerifyExternalLinkPasswordWithIP(ctx, linkToken, plainPassword, clientIPFromContext(ctx))
}

// VerifyExternalLinkPasswordWithIP 接入单 IP 与全局双维度防爆破限流校验外链提取口令，通过后签发通行签名。
func (svc *Service) VerifyExternalLinkPasswordWithIP(
	ctx context.Context,
	linkToken string,
	plainPassword string,
	clientIP string,
) (string, error) {
	cleanToken := strings.TrimSpace(linkToken)
	if cleanToken == "" {
		return "", apperr.BadRequest("linkToken is required")
	}
	if err := svc.checkLinkPasswordAttemptAllowed(cleanToken, clientIP); err != nil {
		return "", err
	}
	opts, err := svc.loadExternalLinkOptionsForVerify(ctx, cleanToken)
	if err != nil {
		return "", err
	}
	if opts.ExpiresAt != nil && time.Now().UTC().After(*opts.ExpiresAt) {
		return "", apperr.BadRequest("external link has expired")
	}
	if opts.PasswordHash == "" {
		return svc.signLinkPasswordToken(cleanToken, "")
	}
	if !security.IsPasswordMatch(opts.PasswordHash, plainPassword) {
		if svc.recordLinkPasswordAttemptFailure(ctx, cleanToken, clientIP) {
			return "", apperr.TooManyRequests("too many external link password attempts; please try again later")
		}
		return "", apperr.Unauthorized("incorrect external link password")
	}
	svc.resetLinkPasswordAttemptFailures(cleanToken, clientIP)
	return svc.signLinkPasswordToken(cleanToken, opts.PasswordHash)
}

func (svc *Service) loadExternalLinkOptionsForVerify(ctx context.Context, cleanToken string) (LinkOptions, error) {
	var optsRaw []byte
	const sqlText = `
SELECT options_json FROM access_grants
WHERE link_token = $1 AND subject_type IN ('primary_external_link', 'external_link')`
	if err := svc.pool.QueryRow(ctx, sqlText, cleanToken).Scan(&optsRaw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return LinkOptions{}, apperr.NotFound("external link not found")
		}
		return LinkOptions{}, apperr.Internal("vfs.VerifyExternalLinkPassword query", err)
	}
	var opts LinkOptions
	if err := json.Unmarshal(optsRaw, &opts); err != nil {
		return LinkOptions{}, apperr.Internal("vfs.VerifyExternalLinkPassword unmarshal", err)
	}
	return opts, nil
}

func (svc *Service) checkLinkPasswordAttemptAllowed(cleanToken string, clientIP string) error {
	limiter := svc.linkBruteForceLimiter()
	now := time.Now().UTC()
	ipDim := normalizeLinkRateIP(clientIP)
	perIPKey := "link_pwd:" + cleanToken + ":" + ipDim
	globalKey := "link_pwd_global:" + cleanToken
	if isAllowed, retryAfter := limiter.CheckAllowed(perIPKey, ipDim, now); !isAllowed {
		return apperr.TooManyRequests(fmt.Sprintf("too many external link password attempts; retry in %ds", int(retryAfter.Seconds())+1))
	}
	if isAllowed, retryAfter := limiter.CheckAllowed(globalKey, "global", now); !isAllowed {
		return apperr.TooManyRequests(fmt.Sprintf("too many password attempts on this link; retry in %ds", int(retryAfter.Seconds())+1))
	}
	return nil
}

func (svc *Service) recordLinkPasswordAttemptFailure(ctx context.Context, cleanToken string, clientIP string) bool {
	limiter := svc.linkBruteForceLimiter()
	maxAtt, winDur, blkDur := svc.resolveLinkBruteForceConfig(ctx)
	now := time.Now().UTC()
	ipDim := normalizeLinkRateIP(clientIP)
	perIPKey := "link_pwd:" + cleanToken + ":" + ipDim
	globalKey := "link_pwd_global:" + cleanToken
	ipBlocked := limiter.RecordFailure(perIPKey, ipDim, maxAtt, winDur, blkDur, now)
	globalBlocked := limiter.RecordFailure(globalKey, "global", maxAtt*2, winDur, blkDur, now)
	return ipBlocked || globalBlocked
}

func (svc *Service) resetLinkPasswordAttemptFailures(cleanToken string, clientIP string) {
	ipDim := normalizeLinkRateIP(clientIP)
	perIPKey := "link_pwd:" + cleanToken + ":" + ipDim
	svc.linkBruteForceLimiter().Reset(perIPKey, ipDim)
}

func normalizeLinkRateIP(clientIP string) string {
	trimmed := strings.TrimSpace(clientIP)
	if trimmed == "" {
		return "unknown"
	}
	return trimmed
}

func (svc *Service) resolveLinkBruteForceConfig(ctx context.Context) (int, time.Duration, time.Duration) {
	maxAtt := DEFAULT_LINK_BF_MAX_ATTEMPTS
	winSec := DEFAULT_LINK_BF_WINDOW_SEC
	blkSec := DEFAULT_LINK_BF_BLOCK_SEC
	if svc != nil && svc.pool != nil {
		const sqlText = `SELECT brute_force_max_attempts, brute_force_window_sec, brute_force_block_sec FROM portal_settings WHERE singleton_id = 1`
		var dbMax, dbWin, dbBlk int
		if err := svc.pool.QueryRow(ctx, sqlText).Scan(&dbMax, &dbWin, &dbBlk); err == nil {
			if dbMax >= 2 {
				maxAtt = dbMax
			}
			if dbWin >= 10 {
				winSec = dbWin
			}
			if dbBlk >= 10 {
				blkSec = dbBlk
			}
		}
	}
	return maxAtt, time.Duration(winSec) * time.Second, time.Duration(blkSec) * time.Second
}

func (svc *Service) evaluateExternalLinkAccess(
	ctx context.Context,
	querier db.Querier,
	entryType string,
	entryID string,
	folderIDForAncestors string,
	actor AccessContext,
) (access.ShareRole, bool, error) {
	if strings.TrimSpace(actor.LinkToken) == "" {
		return access.ROLE_NONE, false, nil
	}
	grantEntryType, grantEntryID, rawRole, opts, err := loadLinkGrantByToken(ctx, querier, strings.TrimSpace(actor.LinkToken))
	if err != nil {
		return access.ROLE_NONE, false, err
	}
	role := access.ClampExternalLinkShareRole(rawRole)
	if role == access.ROLE_NONE {
		return access.ROLE_NONE, false, nil
	}
	if !opts.IsInternal {
		var isExtAllowed bool
		if err := querier.QueryRow(ctx, "SELECT allow_external_share FROM portal_settings WHERE singleton_id = 1").Scan(&isExtAllowed); err != nil {
			return access.ROLE_NONE, false, apperr.Internal("vfs.evaluateExternalLinkAccess setting", err)
		}
		if !isExtAllowed {
			return access.ROLE_NONE, false, nil
		}
	}
	isTargetCovered, err := isEntryCoveredByLinkGrant(ctx, querier, grantEntryType, grantEntryID, entryType, entryID, folderIDForAncestors)
	if err != nil || !isTargetCovered {
		return access.ROLE_NONE, false, err
	}
	if err := svc.validateLinkRuntimeConstraints(ctx, actor, opts); err != nil {
		return access.ROLE_NONE, false, err
	}
	return role, opts.IsDenyDownload, nil
}

func loadLinkGrantByToken(
	ctx context.Context,
	querier db.Querier,
	token string,
) (string, string, access.ShareRole, LinkOptions, error) {
	var entryType, entryID, roleStr string
	var optsRaw []byte
	const sqlText = `
SELECT entry_type, entry_id::text, share_role, options_json
FROM access_grants
WHERE link_token = $1 AND subject_type IN ('primary_external_link', 'external_link')`
	if err := querier.QueryRow(ctx, sqlText, token).Scan(&entryType, &entryID, &roleStr, &optsRaw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", access.ROLE_NONE, LinkOptions{}, nil
		}
		return "", "", access.ROLE_NONE, LinkOptions{}, apperr.Internal("vfs.loadLinkGrantByToken scan", err)
	}
	var opts LinkOptions
	if len(optsRaw) > 0 {
		if err := json.Unmarshal(optsRaw, &opts); err != nil {
			return "", "", access.ROLE_NONE, LinkOptions{}, apperr.Internal("vfs.loadLinkGrantByToken unmarshal", err)
		}
	}
	return entryType, entryID, access.ShareRole(roleStr), opts, nil
}

func isEntryCoveredByLinkGrant(
	ctx context.Context,
	querier db.Querier,
	grantEntryType string,
	grantEntryID string,
	targetType string,
	targetID string,
	folderIDForAncestors string,
) (bool, error) {
	if grantEntryType == targetType && grantEntryID == targetID {
		return true, nil
	}
	if grantEntryType != "folder" || folderIDForAncestors == "" {
		return false, nil
	}
	var isDescendant bool
	const sqlText = `SELECT EXISTS (SELECT 1 FROM folder_tree WHERE parent_id = $1::uuid AND folder_id = $2::uuid)`
	if err := querier.QueryRow(ctx, sqlText, grantEntryID, folderIDForAncestors).Scan(&isDescendant); err != nil {
		return false, apperr.Internal("vfs.isEntryCoveredByLinkGrant check closure", err)
	}
	return isDescendant, nil
}

func (svc *Service) validateLinkRuntimeConstraints(ctx context.Context, actor AccessContext, opts LinkOptions) error {
	if opts.ExpiresAt != nil && time.Now().UTC().After(*opts.ExpiresAt) {
		return apperr.New(apperr.CODE_LINK_EXPIRED, 403, "external link has expired")
	}
	if opts.IsInternal && !actor.IsAuthenticated {
		return apperr.New(apperr.CODE_LINK_INTERNAL_AUTH_REQUIRED, 401, "internal link requires authenticated portal member")
	}
	if opts.PasswordHash == "" {
		return nil
	}
	cleanToken := strings.TrimSpace(actor.LinkToken)
	if svc.isValidLinkPasswordToken(cleanToken, opts.PasswordHash, actor.LinkPasswordToken) ||
		svc.isValidLinkPasswordToken(cleanToken, opts.PasswordHash, actor.LinkPlainPassword) {
		return nil
	}
	plainCandidate := strings.TrimSpace(actor.LinkPlainPassword)
	if plainCandidate == "" {
		return apperr.New(apperr.CODE_LINK_PASSWORD_REQUIRED, 403, "password verification required for this external link")
	}
	clientIP := clientIPFromContext(ctx)
	if clientIP == "" && actor.UserID != "" {
		clientIP = "uid:" + actor.UserID
	}
	if err := svc.checkLinkPasswordAttemptAllowed(cleanToken, clientIP); err != nil {
		return err
	}
	if !security.IsPasswordMatch(opts.PasswordHash, actor.LinkPlainPassword) {
		if svc.recordLinkPasswordAttemptFailure(ctx, cleanToken, clientIP) {
			return apperr.TooManyRequests("too many external link password attempts; please try again later")
		}
		return apperr.New(apperr.CODE_LINK_PASSWORD_REQUIRED, 403, "password verification required for this external link")
	}
	svc.resetLinkPasswordAttemptFailures(cleanToken, clientIP)
	return nil
}

// ComputeLinkPasswordFingerprint 计算外链口令哈希值的 SHA-256 前 16 字节十六进制指纹，供票据绑定校验。
func ComputeLinkPasswordFingerprint(passwordHash string) string {
	return computeLinkPasswordFingerprint(passwordHash)
}

// ResolveLinkPasswordFingerprint 查询指定外链当前的口令指纹（无口令或不存在时返回空字符串）。
func (svc *Service) ResolveLinkPasswordFingerprint(ctx context.Context, linkToken string) string {
	cleanToken := strings.TrimSpace(linkToken)
	if svc == nil || svc.pool == nil || cleanToken == "" {
		return ""
	}
	_, _, role, opts, err := loadLinkGrantByToken(ctx, svc.pool, cleanToken)
	if err != nil || role == access.ROLE_NONE || role == access.ROLE_RESTRICT {
		return ""
	}
	return computeLinkPasswordFingerprint(opts.PasswordHash)
}

func computeLinkPasswordFingerprint(passwordHash string) string {
	trimmed := strings.TrimSpace(passwordHash)
	if trimmed == "" {
		return ""
	}
	digest := sha256.Sum256([]byte(trimmed))
	return hex.EncodeToString(digest[:16])
}

func (svc *Service) signLinkPasswordToken(linkToken string, passwordHash string) (string, error) {
	now := time.Now().UTC()
	claims := linkPasswordClaims{
		Purpose:             "link_pwd",
		LinkToken:           linkToken,
		PasswordFingerprint: computeLinkPasswordFingerprint(passwordHash),
		RegisteredClaims: jwt.RegisteredClaims{
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(LINK_PASSWORD_TOKEN_TTL)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(svc.jwtSecret)
	if err != nil {
		return "", apperr.Internal("vfs.signLinkPasswordToken sign", err)
	}
	return signed, nil
}

func (svc *Service) isValidLinkPasswordToken(expectedLinkToken string, expectedPasswordHash string, rawPassToken string) bool {
	if strings.TrimSpace(rawPassToken) == "" {
		return false
	}
	var claims linkPasswordClaims
	keyFn := func(_ *jwt.Token) (any, error) { return svc.jwtSecret, nil }
	parsed, err := jwt.ParseWithClaims(rawPassToken, &claims, keyFn, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}))
	if err != nil || !parsed.Valid || claims.Purpose != "link_pwd" || claims.LinkToken != strings.TrimSpace(expectedLinkToken) {
		return false
	}
	expectedFP := computeLinkPasswordFingerprint(expectedPasswordHash)
	if expectedFP == "" || claims.PasswordFingerprint == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(claims.PasswordFingerprint), []byte(expectedFP)) == 1
}

func sanitizeLinkOptionsForClient(opts LinkOptions) LinkOptions {
	clean := opts
	clean.HasPassword = opts.PasswordHash != "" || opts.HasPassword
	clean.PasswordHash = ""
	return clean
}

func generateRandomLinkToken() (string, error) {
	buf := make([]byte, LINK_TOKEN_BYTES)
	if _, err := rand.Read(buf); err != nil {
		return "", apperr.Internal("vfs.generateRandomLinkToken rand", err)
	}
	return hex.EncodeToString(buf), nil
}
