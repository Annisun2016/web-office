package vfs

import (
	"archive/zip"
	"context"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"weboffice/docspace-server/internal/apperr"
)

var globalSessionReevaluators sync.Map

// SetGlobalSessionsReevaluator 注册全量在线协同会话实时权限重算钩子，用于在过期治理数据清理后踢断失效连接。
func (svc *Service) SetGlobalSessionsReevaluator(hook func(ctx context.Context, userID string, reason string)) {
	if svc == nil {
		return
	}
	if hook == nil {
		globalSessionReevaluators.Delete(svc)
		return
	}
	globalSessionReevaluators.Store(svc, hook)
}

func (svc *Service) notifyReevaluateAllSessions(ctx context.Context, userID string, reason string) {
	if svc == nil {
		return
	}
	rawHook, exists := globalSessionReevaluators.Load(svc)
	if !exists {
		return
	}
	if hookFn, isFn := rawHook.(func(context.Context, string, string)); isFn && hookFn != nil {
		hookFn(ctx, userID, reason)
	}
}

const (
	DEFAULT_REVOKED_SESSION_MAX_AGE = 7 * 24 * time.Hour
	DEFAULT_REVOKED_INVITE_MAX_AGE  = 7 * 24 * time.Hour
	DEFAULT_ORPHAN_COLLAB_MAX_AGE   = 48 * time.Hour
	DEFAULT_CRASH_SNAPSHOT_MAX_AGE  = 7 * 24 * time.Hour
)

var precompressedZipExtensions = map[string]bool{
	".docx":  true,
	".xlsx":  true,
	".pptx":  true,
	".docm":  true,
	".xlsm":  true,
	".pptm":  true,
	".pdf":   true,
	".png":   true,
	".jpg":   true,
	".jpeg":  true,
	".webp":  true,
	".gif":   true,
	".mp3":   true,
	".mp4":   true,
	".webm":  true,
	".mov":   true,
	".zip":   true,
	".gz":    true,
	".7z":    true,
	".woff2": true,
}

// ResolveZipCompressionMethod 对本身已压缩的办公文档、多媒体与归档格式返回 zip.Store 直通写入，仅对纯文本类资源使用 zip.Deflate。
func ResolveZipCompressionMethod(fileName string) uint16 {
	ext := strings.ToLower(strings.TrimSpace(filepath.Ext(fileName)))
	if precompressedZipExtensions[ext] {
		return zip.Store
	}
	return zip.Deflate
}

// GovernanceSweepResult 汇总单次全周期过期治理数据与磁盘崩溃快照清理计数。
type GovernanceSweepResult struct {
	ExpiredSessionsDeleted      int `json:"expiredSessionsDeleted"`
	ExpiredLinksDeleted         int `json:"expiredLinksDeleted"`
	ExpiredPortalInvitesDeleted int `json:"expiredPortalInvitesDeleted"`
	OrphanCollabOpsDeleted      int `json:"orphanCollabOpsDeleted"`
	CrashSnapshotsDeleted       int `json:"crashSnapshotsDeleted"`
}

// SweepExpiredGovernanceData 批量清理过期/超龄已吊销会话、过期外链与房间邀请、过期门户注册邀请、超龄孤儿协同增量日志及超期 save_crash 快照。
func (svc *Service) SweepExpiredGovernanceData(ctx context.Context, now time.Time) (GovernanceSweepResult, error) {
	return svc.SweepExpiredGovernanceDataWithAges(
		ctx,
		now,
		DEFAULT_REVOKED_SESSION_MAX_AGE,
		DEFAULT_ORPHAN_COLLAB_MAX_AGE,
		DEFAULT_CRASH_SNAPSHOT_MAX_AGE,
	)
}

// SweepExpiredGovernanceDataWithAges 按指定保留期阈值批量清理全周期过期数据库记录与超期 save_crash 快照文件。
func (svc *Service) SweepExpiredGovernanceDataWithAges(
	ctx context.Context,
	now time.Time,
	revokedMaxAge time.Duration,
	orphanCollabMaxAge time.Duration,
	crashSnapshotMaxAge time.Duration,
) (GovernanceSweepResult, error) {
	var stats GovernanceSweepResult
	if svc == nil {
		return stats, nil
	}
	refNow := now.UTC()
	if refNow.IsZero() {
		refNow = time.Now().UTC()
	}
	sessionsDel, err := svc.CleanupExpiredAuthSessions(ctx, refNow, revokedMaxAge)
	if err != nil {
		return stats, err
	}
	stats.ExpiredSessionsDeleted = sessionsDel
	linksDel, err := svc.CleanupExpiredExternalLinks(ctx, refNow)
	if err != nil {
		return stats, err
	}
	stats.ExpiredLinksDeleted = linksDel
	invitesDel, err := svc.CleanupExpiredPortalInvitations(ctx, refNow, revokedMaxAge)
	if err != nil {
		return stats, err
	}
	stats.ExpiredPortalInvitesDeleted = invitesDel
	collabDel, err := svc.CleanupOrphanCollabOps(ctx, refNow, orphanCollabMaxAge)
	if err != nil {
		return stats, err
	}
	stats.OrphanCollabOpsDeleted = collabDel
	crashDel, err := svc.CleanupExpiredCrashFiles(crashSnapshotMaxAge)
	if err != nil {
		return stats, err
	}
	stats.CrashSnapshotsDeleted = crashDel
	svc.notifyReevaluateAllSessions(ctx, "", "governance_expired_swept")
	return stats, nil
}

// CleanupExpiredAuthSessions 批量清理已过期或已吊销超过保留期的 auth_sessions 会话行。
func (svc *Service) CleanupExpiredAuthSessions(ctx context.Context, now time.Time, revokedRetention time.Duration) (int, error) {
	if svc == nil || svc.pool == nil {
		return 0, nil
	}
	revokedCutoff := now.UTC().Add(-max(time.Duration(0), revokedRetention))
	const sqlText = `
DELETE FROM auth_sessions
WHERE expires_at < $1
   OR (revoked_at IS NOT NULL AND revoked_at < $2)`
	cmdTag, err := svc.pool.Exec(ctx, sqlText, now.UTC(), revokedCutoff)
	if err != nil {
		return 0, apperr.Internal("vfs.CleanupExpiredAuthSessions delete", err)
	}
	return int(cmdTag.RowsAffected()), nil
}

const deleteExpiredAccessGrantLinksSQL = `
DELETE FROM access_grants ag
WHERE ag.subject_type IN ('primary_external_link', 'external_link', 'invitation_link')
  AND (ag.options_json ? 'expiresAt')
  AND jsonb_typeof(ag.options_json -> 'expiresAt') = 'string'
  AND (ag.options_json ->> 'expiresAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
  AND (ag.options_json ->> 'expiresAt')::timestamptz < $1
  AND NOT (
      ag.subject_type = 'primary_external_link'
      AND ag.entry_type = 'folder'
      AND EXISTS (
          SELECT 1 FROM folders fd
          WHERE fd.id = ag.entry_id
            AND fd.folder_type IN ('public_room', 'filling_forms_room')
      )
  )`

// CleanupExpiredExternalLinks 批量清理 options_json.expiresAt 已过期的外链与房间邀请链接记录。
func (svc *Service) CleanupExpiredExternalLinks(ctx context.Context, now time.Time) (int, error) {
	if svc == nil || svc.pool == nil {
		return 0, nil
	}
	cmdTag, err := svc.pool.Exec(ctx, deleteExpiredAccessGrantLinksSQL, now.UTC())
	if err != nil {
		return 0, apperr.Internal("vfs.CleanupExpiredExternalLinks delete", err)
	}
	return int(cmdTag.RowsAffected()), nil
}

// CleanupExpiredPortalInvitations 批量清理已过期或已吊销超过保留期的门户注册邀请链接。
func (svc *Service) CleanupExpiredPortalInvitations(ctx context.Context, now time.Time, revokedRetention time.Duration) (int, error) {
	if svc == nil || svc.pool == nil {
		return 0, nil
	}
	revokedCutoff := now.UTC().Add(-max(time.Duration(0), revokedRetention))
	const sqlText = `
DELETE FROM portal_invitation_links
WHERE expires_at < $1
   OR (is_revoked = TRUE AND created_at < $2)`
	cmdTag, err := svc.pool.Exec(ctx, sqlText, now.UTC(), revokedCutoff)
	if err != nil {
		return 0, apperr.Internal("vfs.CleanupExpiredPortalInvitations delete", err)
	}
	return int(cmdTag.RowsAffected()), nil
}

// CleanupOrphanCollabOps 批量清理超过 maxAge（默认 48h）且当前无活跃在线协同占用的陈旧 collab_ops_log 增量日志。
func (svc *Service) CleanupOrphanCollabOps(ctx context.Context, now time.Time, maxAge time.Duration) (int, error) {
	if svc == nil || svc.pool == nil {
		return 0, nil
	}
	cutoff := now.UTC().Add(-max(time.Duration(0), maxAge))
	candidateFileIDs, err := queryUUIDStringList(ctx, svc.pool,
		"SELECT DISTINCT file_id::text FROM collab_ops_log WHERE created_at < $1",
		cutoff,
	)
	if err != nil || len(candidateFileIDs) == 0 {
		return 0, err
	}
	purgeableIDs := make([]string, 0, len(candidateFileIDs))
	for _, fileID := range candidateFileIDs {
		if !svc.isFileActivelyCollaborated(fileID) {
			purgeableIDs = append(purgeableIDs, fileID)
		}
	}
	const delSQL = `
DELETE FROM collab_ops_log col
WHERE col.created_at < $1
  AND (
      col.file_id = ANY($2::uuid[])
      OR EXISTS (SELECT 1 FROM files fl WHERE fl.id = col.file_id AND fl.current_version > col.base_version)
  )`
	cmdTag, execErr := svc.pool.Exec(ctx, delSQL, cutoff, purgeableIDs)
	if execErr != nil {
		return 0, apperr.Internal("vfs.CleanupOrphanCollabOps delete", execErr)
	}
	return int(cmdTag.RowsAffected()), nil
}

// CleanupExpiredCrashFiles 清理 save_crash 目录下超过 maxAge 的超期崩溃快照文件。
func (svc *Service) CleanupExpiredCrashFiles(maxAge time.Duration) (int, error) {
	if svc == nil || svc.blobStore == nil {
		return 0, nil
	}
	return svc.blobStore.CleanupExpiredCrashSnapshots(maxAge)
}
