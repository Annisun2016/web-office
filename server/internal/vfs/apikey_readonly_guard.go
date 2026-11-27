package vfs

import (
	"context"
	"crypto/subtle"
	"errors"
	"strings"

	"weboffice/docspace-server/internal/apperr"
)

// EnsureWritableActor 校验当前 VFS 访问上下文未处于只读 API Key 受限态。
func EnsureWritableActor(actor AccessContext) error {
	if actor.IsAPIKeyReadOnly {
		return apperr.Forbidden("read-only API key cannot perform write, upload, delete, or lock operations")
	}
	return nil
}

// InspectFileForStreamTicket 签发媒体流票据前校验文件不在回收站且调用者具备受控策略下的 CanRead 与 CanDownload 权限，并返回生效外链令牌。
func (svc *Service) InspectFileForStreamTicket(
	ctx context.Context,
	actor AccessContext,
	fileID string,
) (FileEntry, string, error) {
	file, err := loadFileByID(ctx, svc.pool, fileID, actor.UserID)
	if err != nil {
		return FileEntry{}, "", err
	}
	if file.RootFolderType == "trash_root" {
		return FileEntry{}, "", apperr.NotFound("target file is in trash")
	}
	effActor, role, caps, accessErr := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if accessErr != nil || !caps.CanRead {
		var appErr *apperr.AppError
		if accessErr != nil && errors.As(accessErr, &appErr) {
			return FileEntry{}, "", accessErr
		}
		return FileEntry{}, "", apperr.Forbidden("insufficient permissions to read file")
	}
	if !caps.CanDownload {
		return FileEntry{}, "", apperr.Forbidden("stream ticket denied: downloading is disabled by room policy, watermark, or external link setting")
	}
	file.EffectiveRole = role
	file.Capabilities = caps
	return file, strings.TrimSpace(effActor.LinkToken), nil
}

// VerifyStreamTicketConsumption 在消费流票据读取物理文件时二次核验节点未进回收站、外链未吊销且当前仍具备下载权限。
func (svc *Service) VerifyStreamTicketConsumption(
	ctx context.Context,
	actor AccessContext,
	fileID string,
) error {
	return svc.VerifyStreamTicketConsumptionWithPwdFP(ctx, actor, fileID, "")
}

// VerifyStreamTicketConsumptionWithPwdFP 消费流票据时结合签发阶段绑定的外链口令哈希指纹安全还原验证态，口令新增或变更即自动失效。
func (svc *Service) VerifyStreamTicketConsumptionWithPwdFP(
	ctx context.Context,
	actor AccessContext,
	fileID string,
	verifiedPwdFP string,
) error {
	file, err := loadFileByID(ctx, svc.pool, fileID, actor.UserID)
	if err != nil {
		return err
	}
	if file.RootFolderType == "trash_root" {
		return apperr.NotFound("target file has been moved to trash")
	}
	cleanLinkTok := strings.TrimSpace(actor.LinkToken)
	if cleanLinkTok != "" {
		hydratedPassToken, linkErr := svc.verifyTicketLinkAndHydratePassToken(ctx, cleanLinkTok, file, verifiedPwdFP)
		if linkErr != nil {
			return linkErr
		}
		if hydratedPassToken != "" && strings.TrimSpace(actor.LinkPasswordToken) == "" {
			actor.LinkPasswordToken = hydratedPassToken
		}
	}
	_, caps, accessErr := svc.ResolveFileAccess(ctx, svc.pool, file, actor)
	if accessErr != nil || !caps.CanRead {
		var appErr *apperr.AppError
		if accessErr != nil && errors.As(accessErr, &appErr) {
			return accessErr
		}
		return apperr.Forbidden("stream ticket invalidated: file read permission revoked")
	}
	if !caps.CanDownload {
		return apperr.Forbidden("stream ticket invalidated: download restricted by room policy, watermark, or link setting")
	}
	return nil
}

func (svc *Service) verifyTicketLinkAndHydratePassToken(
	ctx context.Context,
	linkToken string,
	file FileEntry,
	verifiedPwdFP string,
) (string, error) {
	grantType, grantEntryID, role, opts, err := loadLinkGrantByToken(ctx, svc.pool, linkToken)
	if err != nil {
		return "", err
	}
	if grantType == "" || role == "none" || role == "restrict" {
		return "", apperr.Forbidden("external share link has been revoked")
	}
	if opts.IsDenyDownload {
		return "", apperr.Forbidden("external share link forbids downloading")
	}
	covered, covErr := isEntryCoveredByLinkGrant(ctx, svc.pool, grantType, grantEntryID, "file", file.ID, file.FolderID)
	if covErr != nil || !covered {
		return "", apperr.Forbidden("external share link no longer covers target file")
	}
	currentFP := computeLinkPasswordFingerprint(opts.PasswordHash)
	if currentFP == "" {
		return "", nil
	}
	cleanVerifiedFP := strings.TrimSpace(verifiedPwdFP)
	if cleanVerifiedFP == "" || subtle.ConstantTimeCompare([]byte(cleanVerifiedFP), []byte(currentFP)) != 1 {
		return "", apperr.New(apperr.CODE_LINK_PASSWORD_REQUIRED, 403, "external link password changed or required")
	}
	return svc.signLinkPasswordToken(linkToken, opts.PasswordHash)
}

// CanActorReadAnyEntry 判断调用者对指定文件或目录是否具备只读可见性（用于冲突检查防盲测刺探）。
func (svc *Service) CanActorReadAnyEntry(ctx context.Context, actor AccessContext, entryID string) bool {
	cleanID := strings.TrimSpace(entryID)
	if cleanID == "" {
		return false
	}
	if file, err := loadFileByID(ctx, svc.pool, cleanID, actor.UserID); err == nil && file.RootFolderType != "trash_root" {
		_, caps, accErr := svc.ResolveFileAccess(ctx, svc.pool, file, actor)
		return accErr == nil && caps.CanRead
	}
	if folder, err := loadFolderByID(ctx, svc.pool, cleanID, actor.UserID); err == nil && folder.RootFolderType != "trash_root" {
		_, caps, accErr := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
		return accErr == nil && caps.CanRead
	}
	return false
}
