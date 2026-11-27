package vfs

import (
	"context"
	"log/slog"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/storage"
)

func acquireSharedBlobRefLockInTx(ctx context.Context, querier db.Querier, sha256Hex string) error {
	cleanHex := strings.ToLower(strings.TrimSpace(sha256Hex))
	if cleanHex == "" {
		return nil
	}
	if _, err := querier.Exec(ctx, "SELECT pg_advisory_xact_lock_shared(hashtext($1))", "blob_gc:"+cleanHex); err != nil {
		return apperr.Internal("vfs.acquireSharedBlobRefLockInTx lock", err)
	}
	return nil
}

func verifyAndLockBlobForWriteInTx(
	ctx context.Context,
	tx pgx.Tx,
	blobStore *storage.BlobStorage,
	sha256Hex string,
) error {
	if err := acquireSharedBlobRefLockInTx(ctx, tx, sha256Hex); err != nil {
		return err
	}
	if blobStore != nil && !blobStore.HasObject(sha256Hex) {
		return apperr.Conflict("physical blob object missing on disk; please retry upload")
	}
	return nil
}

// GarbageCollectUnreferencedBlobs 在事务级咨询锁保护下核验候选 SHA-256 在 files 与 file_versions 中均无引用后删除物理对象。
func GarbageCollectUnreferencedBlobs(
	ctx context.Context,
	pool *pgxpool.Pool,
	blobStore *storage.BlobStorage,
	candidates []string,
) int {
	if pool == nil || blobStore == nil || len(candidates) == 0 {
		return 0
	}
	uniqueHashes := deduplicateNonEmptyHashes(candidates)
	removedCount := 0
	for _, shaHex := range uniqueHashes {
		if tryCollectSingleBlob(ctx, pool, blobStore, shaHex) {
			removedCount++
		}
	}
	return removedCount
}

func deduplicateNonEmptyHashes(candidates []string) []string {
	seen := make(map[string]bool, len(candidates))
	out := make([]string, 0, len(candidates))
	for _, item := range candidates {
		clean := strings.ToLower(strings.TrimSpace(item))
		if len(clean) >= 4 && !seen[clean] {
			seen[clean] = true
			out = append(out, clean)
		}
	}
	return out
}

func tryCollectSingleBlob(
	ctx context.Context,
	pool *pgxpool.Pool,
	blobStore *storage.BlobStorage,
	shaHex string,
) bool {
	removed := false
	txErr := db.WithTx(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "blob_gc:"+shaHex); err != nil {
			return err
		}
		var hasRef bool
		const refSQL = `
SELECT EXISTS (
    SELECT 1 FROM files WHERE blob_sha256 = $1
    UNION ALL
    SELECT 1 FROM file_versions WHERE blob_sha256 = $1
)`
		if err := tx.QueryRow(ctx, refSQL, shaHex).Scan(&hasRef); err != nil || hasRef {
			return err
		}
		didRemove, rmErr := blobStore.RemoveObjectBySHA256(shaHex, 0)
		if rmErr != nil {
			slog.Warn("remove unreferenced blob failed", "sha256", shaHex, "err", rmErr)
			return nil
		}
		removed = didRemove
		return nil
	})
	if txErr != nil {
		slog.Warn("blob GC check transaction warning", "sha256", shaHex, "err", txErr)
	}
	return removed
}

func (svc *Service) collectBlobsSafely(ctx context.Context, candidates []string) {
	if len(candidates) == 0 {
		return
	}
	GarbageCollectUnreferencedBlobs(ctx, svc.pool, svc.blobStore, candidates)
}

func collectFileBlobHashesInTx(ctx context.Context, querier db.Querier, fileID string) ([]string, error) {
	const sqlText = `
SELECT DISTINCT blob_sha256 FROM (
    SELECT blob_sha256 FROM files WHERE id = $1::uuid
    UNION ALL
    SELECT blob_sha256 FROM file_versions WHERE file_id = $1::uuid
) combined WHERE blob_sha256 <> ''`
	return queryUUIDStringList(ctx, querier, sqlText, fileID)
}

func collectSubtreeBlobHashesInTx(ctx context.Context, querier db.Querier, rootFolderID string) ([]string, error) {
	const sqlText = `
SELECT DISTINCT blob_sha256 FROM (
    SELECT fl.blob_sha256
    FROM files fl
    JOIN folder_tree ft ON ft.folder_id = fl.folder_id
    WHERE ft.parent_id = $1::uuid
    UNION ALL
    SELECT fv.blob_sha256
    FROM file_versions fv
    JOIN files fl ON fl.id = fv.file_id
    JOIN folder_tree ft ON ft.folder_id = fl.folder_id
    WHERE ft.parent_id = $1::uuid
) combined WHERE blob_sha256 <> ''`
	return queryUUIDStringList(ctx, querier, sqlText, rootFolderID)
}
