package httpapi

import (
	"context"
	"net/http"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

func (srv *Server) handleGetReadMarker(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	actor := srv.buildVFSAccessContext(req, &caller)
	if actor.IsAPIKeyReadOnly {
		var existingReadAt time.Time
		err := srv.pool.QueryRow(req.Context(),
			"SELECT COALESCE((SELECT last_read_at FROM user_read_markers WHERE user_id = $1::uuid), NOW())",
			caller.UserID,
		).Scan(&existingReadAt)
		if err != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleGetReadMarker readonly query", err))
			return
		}
		writeJSONSuccess(writer, http.StatusOK, map[string]any{"lastReadAt": existingReadAt.UTC().Format(time.RFC3339)})
		return
	}
	var lastReadAt time.Time
	err := srv.pool.QueryRow(req.Context(), `
INSERT INTO user_read_markers (user_id, last_read_at)
VALUES ($1::uuid, NOW())
ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
RETURNING last_read_at`, caller.UserID).Scan(&lastReadAt)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleGetReadMarker query", err))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"lastReadAt": lastReadAt.UTC().Format(time.RFC3339)})
}

func (srv *Server) handleMarkAllRead(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := vfs.EnsureWritableActor(actor); err != nil {
		writeAppError(writer, err)
		return
	}
	var lastReadAt time.Time
	err := srv.pool.QueryRow(req.Context(), `
INSERT INTO user_read_markers (user_id, last_read_at)
VALUES ($1::uuid, NOW())
ON CONFLICT (user_id) DO UPDATE SET last_read_at = NOW()
RETURNING last_read_at`, caller.UserID).Scan(&lastReadAt)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleMarkAllRead upsert", err))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"lastReadAt": lastReadAt.UTC().Format(time.RFC3339)})
}

type conflictCheckItem struct {
	FileID         string `json:"fileId"`
	Title          string `json:"title"`
	ExistingFileID string `json:"existingFileId"`
}

func (srv *Server) handleCheckOpConflicts(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input struct {
		FileIDs        []string `json:"fileIds"`
		TargetFolderID string   `json:"targetFolderId"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	targetID := strings.TrimSpace(input.TargetFolderID)
	if targetID == "" || len(input.FileIDs) == 0 {
		writeJSONSuccess(writer, http.StatusOK, map[string]any{"conflicts": []conflictCheckItem{}})
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	readableIDs, err := srv.filterReadableConflictSourceIDs(req.Context(), actor, targetID, input.FileIDs)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if len(readableIDs) == 0 {
		writeJSONSuccess(writer, http.StatusOK, map[string]any{"conflicts": []conflictCheckItem{}})
		return
	}
	conflicts, err := srv.queryFileTitleConflicts(req.Context(), targetID, readableIDs)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"conflicts": conflicts})
}

func (srv *Server) filterReadableConflictSourceIDs(
	ctx context.Context,
	actor vfs.AccessContext,
	targetID string,
	rawIDs []string,
) ([]string, error) {
	if srv.vfsSvc == nil {
		return rawIDs, nil
	}
	if _, err := srv.vfsSvc.ListFolderContents(ctx, actor, targetID); err != nil {
		return nil, err
	}
	readable := make([]string, 0, len(rawIDs))
	seen := make(map[string]bool, len(rawIDs))
	for _, rawID := range rawIDs {
		cleanID := strings.TrimSpace(rawID)
		if cleanID == "" || seen[cleanID] {
			continue
		}
		seen[cleanID] = true
		if srv.vfsSvc.CanActorReadAnyEntry(ctx, actor, cleanID) {
			readable = append(readable, cleanID)
		}
	}
	return readable, nil
}

func (srv *Server) queryFileTitleConflicts(ctx context.Context, targetID string, fileIDs []string) ([]conflictCheckItem, error) {
	const sqlText = `
SELECT src.id::text, src.title, dst.id::text
FROM files src
JOIN files dst
  ON dst.folder_id = $1::uuid AND dst.root_folder_type <> 'trash_root'
 AND LOWER(dst.title) = LOWER(src.title) AND dst.id <> src.id
WHERE src.id = ANY($2::uuid[])
UNION ALL
SELECT srcf.id::text, srcf.title, dstf.id::text
FROM folders srcf
JOIN folders dstf
  ON dstf.parent_id = $1::uuid AND dstf.root_folder_type <> 'trash_root'
 AND LOWER(dstf.title) = LOWER(srcf.title) AND dstf.id <> srcf.id
WHERE srcf.id = ANY($2::uuid[])`
	rows, err := srv.pool.Query(ctx, sqlText, targetID, fileIDs)
	if err != nil {
		return nil, apperr.Internal("httpapi.queryFileTitleConflicts query", err)
	}
	defer rows.Close()
	conflicts := make([]conflictCheckItem, 0)
	for rows.Next() {
		var item conflictCheckItem
		if rows.Scan(&item.FileID, &item.Title, &item.ExistingFileID) == nil {
			conflicts = append(conflicts, item)
		}
	}
	return conflicts, nil
}
