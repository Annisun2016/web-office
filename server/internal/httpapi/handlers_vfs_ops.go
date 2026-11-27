package httpapi

import (
	"net/http"
	"strconv"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

type renameEntryPayload struct {
	Title string `json:"title"`
}

type restoreFolderPayload struct {
	TargetFolderID string `json:"targetFolderId"`
}

func (srv *Server) handleRenameFile(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	var payload renameEntryPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	updated, err := srv.vfsSvc.RenameFile(req.Context(), actor, fileID, payload.Title)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:renamed", "file", fileID, map[string]any{
			"fileId":   fileID,
			"folderId": updated.FolderID,
			"title":    updated.Title,
			"ext":      updated.Ext,
		})
	}
	if srv.collabHub != nil {
		srv.collabHub.BroadcastFileRenamed(fileID, updated.Title, updated.Ext)
	}
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleRenameFolder(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	folderID := req.PathValue("folderId")
	var payload renameEntryPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	updated, err := srv.vfsSvc.RenameFolder(req.Context(), actor, folderID, payload.Title)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, updated)
}

func (srv *Server) handleDuplicateFile(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	actor := srv.buildVFSAccessContext(req, &caller)
	created, err := srv.vfsSvc.DuplicateFile(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) handleDeleteFolder(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	folderID := req.PathValue("folderId")
	if err := srv.vfsSvc.DeleteFolder(req.Context(), actor, folderID); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.recordAuditSafe(req.Context(), srv.resolveAuditCaller(req, actor), "folder.delete", "folder", folderID, "", extractClientIP(req), nil)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleRestoreFolderFromTrash(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	folderID := req.PathValue("folderId")
	var payload restoreFolderPayload
	if err := decodeOptionalJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	restored, err := srv.vfsSvc.RestoreFolderFromTrash(req.Context(), actor, folderID, payload.TargetFolderID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, restored)
}

func (srv *Server) handlePurgeTrashEntry(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.PurgeTrashEntry(req.Context(), actor, entryType, entryID); err != nil {
		writeAppError(writer, err)
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "trash.purge", entryType, entryID, "", extractClientIP(req), nil)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"purged": true})
}

func (srv *Server) handleRestoreFileVersion(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	rawVer := req.PathValue("version")
	verNum, err := strconv.Atoi(rawVer)
	if err != nil || verNum <= 0 {
		writeAppError(writer, apperr.BadRequest("invalid version number"))
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	restored, restoreErr := srv.vfsSvc.RestoreFileVersion(req.Context(), actor, fileID, verNum)
	if restoreErr != nil {
		writeAppError(writer, restoreErr)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.AdvanceRoomBaseVersion(fileID, restored.CurrentVersion)
		srv.collabHub.BroadcastReloadVersion(fileID, restored.CurrentVersion)
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:version_updated", "file", fileID, map[string]any{
			"fileId":   fileID,
			"folderId": restored.FolderID,
			"version":  restored.CurrentVersion,
		})
	}
	writeJSONSuccess(writer, http.StatusOK, restored)
}

func (srv *Server) handleDeleteFileVersion(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := req.PathValue("fileId")
	verNum, err := strconv.Atoi(req.PathValue("version"))
	if err != nil || verNum <= 0 {
		writeAppError(writer, apperr.BadRequest("invalid version number"))
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if delErr := srv.vfsSvc.DeleteFileVersion(req.Context(), actor, fileID, verNum); delErr != nil {
		writeAppError(writer, delErr)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleListSubjectACL(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	actor := srv.buildVFSAccessContext(req, &caller)
	grants, err := srv.vfsSvc.ListEntrySubjectGrants(req.Context(), actor, entryType, entryID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, grants)
}
