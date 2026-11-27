package httpapi

import (
	"net/http"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/vfs"
)

type setSubjectACLPayload struct {
	SubjectType string           `json:"subjectType"`
	SubjectID   string           `json:"subjectId"`
	ShareRole   access.ShareRole `json:"shareRole"`
}

type verifyLinkPasswordPayload struct {
	LinkToken string `json:"linkToken"`
	Password  string `json:"password"`
}

type setMetadataValuesPayload struct {
	Values []vfs.MetadataValueInput `json:"values"`
}

func (srv *Server) handleSetSubjectACL(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	var payload setSubjectACLPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	grant, err := srv.vfsSvc.SetSubjectAccess(req.Context(), actor, entryType, entryID, payload.SubjectType, payload.SubjectID, payload.ShareRole)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), entryType, entryID, "acl_updated")
	}
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "acl:changed", entryType, entryID, nil)
	}
	targetUID := ""
	if payload.SubjectType == "user" {
		targetUID = payload.SubjectID
	}
	srv.recordAuditSafe(req.Context(), caller, "acl.subject.update", entryType, entryID, targetUID, extractClientIP(req), map[string]any{
		"subjectType": payload.SubjectType, "subjectId": payload.SubjectID, "shareRole": string(grant.ShareRole),
	})
	writeJSONSuccess(writer, http.StatusOK, grant)
}

func (srv *Server) handleUpsertExternalLink(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	var input vfs.UpsertLinkInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	linkRec, err := srv.vfsSvc.UpsertExternalLink(req.Context(), actor, entryType, entryID, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), entryType, entryID, "external_link_updated")
	}
	srv.recordAuditSafe(req.Context(), caller, "acl.link.upsert", entryType, entryID, "", extractClientIP(req), map[string]any{
		"isPrimary": input.IsPrimary, "shareRole": string(linkRec.ShareRole),
	})
	writeJSONSuccess(writer, http.StatusOK, linkRec)
}

func (srv *Server) handleListExternalLinks(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	actor := srv.buildVFSAccessContext(req, &caller)
	links, isPrimaryRevoked, err := srv.vfsSvc.ListExternalLinks(req.Context(), actor, entryType, entryID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"links":            links,
		"isPrimaryRevoked": isPrimaryRevoked,
	})
}

func (srv *Server) handleDeleteExternalLink(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	linkID := req.PathValue("linkId")
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.DeleteExternalLink(req.Context(), actor, entryType, entryID, linkID); err != nil {
		writeAppError(writer, err)
		return
	}
	if srv.collabHub != nil {
		srv.collabHub.ReevaluateEntrySessions(req.Context(), entryType, entryID, "external_link_deleted")
	}
	srv.recordAuditSafe(req.Context(), caller, "acl.link.delete", entryType, entryID, "", extractClientIP(req), map[string]any{"linkId": linkID})
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleVerifyExternalLinkPassword(writer http.ResponseWriter, req *http.Request) {
	var payload verifyLinkPasswordPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	passToken, err := srv.vfsSvc.VerifyExternalLinkPasswordWithIP(req.Context(), payload.LinkToken, payload.Password, extractClientIP(req))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"linkPasswordToken": passToken})
}

func (srv *Server) handleCreateMetadataTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	var input vfs.CreateMetadataTemplateInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	created, err := srv.vfsSvc.CreateMetadataTemplate(req.Context(), actor, input)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) handleListMetadataTemplates(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	actor := srv.buildVFSAccessContext(req, &caller)
	templates, err := srv.vfsSvc.ListMetadataTemplates(req.Context(), actor)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, templates)
}

func (srv *Server) handleBindMetadataTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	var input vfs.BindMetadataInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.BindMetadataTemplate(req.Context(), actor, entryType, entryID, input); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"bound": true})
}

func (srv *Server) handleSetMetadataValues(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	var payload setMetadataValuesPayload
	if err := decodeJSONBody(writer, req, &payload); err != nil {
		writeAppError(writer, err)
		return
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	if err := srv.vfsSvc.SetMetadataValues(req.Context(), actor, entryType, entryID, payload.Values); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"saved": true})
}

func (srv *Server) handleGetEntryMetadata(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	entryType := req.PathValue("entryType")
	entryID := req.PathValue("entryId")
	ctxWithIP := vfs.WithClientIP(req.Context(), extractClientIP(req))
	bundles, err := srv.vfsSvc.GetEntryMetadata(ctxWithIP, actor, entryType, entryID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, bundles)
}
