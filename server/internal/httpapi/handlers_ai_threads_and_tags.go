package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/vfs"
)

const (
	MAX_AI_THREAD_MESSAGES_BYTES = 512 * 1024
	MAX_AI_THREADS_PER_OWNER     = 200
	MAX_AI_PROMPT_TITLE_RUNES    = 120
	MAX_AI_PROMPT_TEXT_RUNES     = 16000
	MAX_AI_PROMPTS_PER_OWNER     = 100
	MAX_ROOM_TAG_RUNES           = 48
	MAX_ROOM_TAGS_PER_ROOM       = 30
)

type aiThreadView struct {
	ID        string               `json:"id"`
	FileID    string               `json:"fileId,omitempty"`
	RoomID    string               `json:"roomId,omitempty"`
	FolderID  string               `json:"folderId,omitempty"`
	Title     string               `json:"title"`
	Messages  []aiChatInputMessage `json:"messages"`
	UpdatedAt time.Time            `json:"updatedAt"`
}

type aiPromptView struct {
	ID         string    `json:"id"`
	Title      string    `json:"title"`
	PromptText string    `json:"promptText"`
	CreatedAt  time.Time `json:"createdAt"`
}

func (srv *Server) handleListAIThreads(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	fileID := strings.TrimSpace(req.URL.Query().Get("fileId"))
	roomID := strings.TrimSpace(req.URL.Query().Get("roomId"))
	folderID := strings.TrimSpace(req.URL.Query().Get("folderId"))
	if fileID != "" || roomID != "" || folderID != "" {
		if err := srv.verifyAIThreadTargetAccess(req, caller, fileID, roomID, folderID); err != nil {
			writeAppError(writer, err)
			return
		}
	}
	queryText, args := buildListAIThreadsQuery(caller.UserID, fileID, roomID, folderID)
	rows, err := srv.pool.Query(req.Context(), queryText, args...)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListAIThreads query", err))
		return
	}
	defer rows.Close()
	out := make([]aiThreadView, 0)
	for rows.Next() {
		var rec aiThreadView
		var rawMsgs []byte
		if scanErr := rows.Scan(&rec.ID, &rec.FileID, &rec.RoomID, &rec.FolderID, &rec.Title, &rawMsgs, &rec.UpdatedAt); scanErr != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleListAIThreads scan", scanErr))
			return
		}
		rec.Messages = make([]aiChatInputMessage, 0)
		if err := json.Unmarshal(rawMsgs, &rec.Messages); err != nil {
			rec.Messages = make([]aiChatInputMessage, 0)
		}
		out = append(out, rec)
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func buildListAIThreadsQuery(ownerID string, fileID string, roomID string, folderID string) (string, []any) {
	const baseSelect = `SELECT id::text, COALESCE(file_id::text, ''), COALESCE(room_id::text, ''), COALESCE(folder_id::text, ''), title, messages_json, updated_at FROM ai_chat_threads WHERE owner_id = $1::uuid`
	if fileID != "" {
		return baseSelect + ` AND file_id = $2::uuid ORDER BY updated_at DESC LIMIT 40`, []any{ownerID, fileID}
	}
	if roomID != "" {
		return baseSelect + ` AND file_id IS NULL AND room_id = $2::uuid ORDER BY updated_at DESC LIMIT 40`, []any{ownerID, roomID}
	}
	if folderID != "" {
		return baseSelect + ` AND file_id IS NULL AND room_id IS NULL AND folder_id = $2::uuid ORDER BY updated_at DESC LIMIT 40`, []any{ownerID, folderID}
	}
	return baseSelect + ` AND file_id IS NULL AND room_id IS NULL AND folder_id IS NULL ORDER BY updated_at DESC LIMIT 40`, []any{ownerID}
}

type saveAIThreadPayload struct {
	ID       string               `json:"id"`
	FileID   string               `json:"fileId"`
	RoomID   string               `json:"roomId"`
	FolderID string               `json:"folderId"`
	Title    string               `json:"title"`
	Messages []aiChatInputMessage `json:"messages"`
}

func (srv *Server) handleSaveAIThread(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := srv.ensurePortalAIServicesEnabled(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	if caller.PortalType == access.PORTAL_GUEST {
		writeAppError(writer, apperr.Forbidden("guest users cannot persist AI chat threads"))
		return
	}
	var input saveAIThreadPayload
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.verifyAIThreadTargetAccess(req, caller, input.FileID, input.RoomID, input.FolderID); err != nil {
		writeAppError(writer, err)
		return
	}
	msgsJSON, err := marshalBoundedThreadMessages(input.Messages)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	title := normalizeAIThreadTitle(input.Title)
	if rec, ok := srv.tryUpdateExistingAIThread(req.Context(), caller.UserID, input.ID, title, msgsJSON, input.Messages); ok {
		writeJSONSuccess(writer, http.StatusOK, rec)
		return
	}
	rec, insErr := srv.insertNewAIThreadRecord(req.Context(), caller.UserID, input.FileID, input.RoomID, input.FolderID, title, msgsJSON, input.Messages)
	if insErr != nil {
		writeAppError(writer, insErr)
		return
	}
	srv.pruneExcessAIThreadsForOwner(req.Context(), caller.UserID, MAX_AI_THREADS_PER_OWNER)
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func normalizeAIThreadTitle(rawTitle string) string {
	trimmed := truncateRunesRaw(strings.TrimSpace(rawTitle), 200)
	if trimmed == "" {
		return "新对话"
	}
	return trimmed
}

func marshalBoundedThreadMessages(messages []aiChatInputMessage) (string, error) {
	if messages == nil {
		messages = []aiChatInputMessage{}
	}
	msgsJSON, err := json.Marshal(messages)
	if err != nil {
		return "", apperr.BadRequest("invalid messages payload")
	}
	if len(msgsJSON) > MAX_AI_THREAD_MESSAGES_BYTES {
		return "", apperr.BadRequest("AI thread messages exceed 512KB limit")
	}
	return string(msgsJSON), nil
}

func (srv *Server) verifyAIThreadTargetAccess(
	req *http.Request,
	caller auth.Principal,
	fileID string,
	roomID string,
	folderID string,
) error {
	scopeCheckReq := aiChatRequest{FileID: fileID, RoomID: roomID, FolderID: folderID}
	if err := verifyAIChatAPIKeyContextScopes(caller, scopeCheckReq); err != nil {
		return err
	}
	if srv.vfsSvc == nil {
		return nil
	}
	actor := srv.buildVFSAccessContext(req, &caller)
	ctx := req.Context()
	if cleanRoomID := strings.TrimSpace(roomID); cleanRoomID != "" && !srv.vfsSvc.CanReadEntry(ctx, actor, "folder", cleanRoomID) {
		return apperr.Forbidden("insufficient permissions to access target room")
	}
	if cleanFolderID := strings.TrimSpace(folderID); cleanFolderID != "" && !srv.vfsSvc.CanReadEntry(ctx, actor, "folder", cleanFolderID) {
		return apperr.Forbidden("insufficient permissions to access target folder")
	}
	if cleanFileID := strings.TrimSpace(fileID); cleanFileID != "" && !srv.vfsSvc.CanReadEntry(ctx, actor, "file", cleanFileID) {
		return apperr.Forbidden("insufficient permissions to access target file")
	}
	return nil
}

func (srv *Server) pruneExcessAIThreadsForOwner(ctx context.Context, ownerID string, keepLatest int) {
	const pruneSQL = `
DELETE FROM ai_chat_threads
WHERE owner_id = $1::uuid
  AND id NOT IN (
      SELECT id FROM ai_chat_threads
      WHERE owner_id = $1::uuid
      ORDER BY updated_at DESC, id DESC
      LIMIT $2
  )`
	if _, err := srv.pool.Exec(ctx, pruneSQL, ownerID, keepLatest); err != nil {
		slog.Warn("prune excess AI threads failed", "ownerId", ownerID, "err", err)
	}
}

func (srv *Server) insertNewAIThreadRecord(
	ctx context.Context,
	ownerID string,
	fileID string,
	roomID string,
	folderID string,
	title string,
	msgsJSON string,
	messages []aiChatInputMessage,
) (aiThreadView, error) {
	var rec aiThreadView
	const insSQL = `
INSERT INTO ai_chat_threads (owner_id, file_id, room_id, folder_id, title, messages_json)
VALUES ($1::uuid, NULLIF($2, '')::uuid, NULLIF($3, '')::uuid, NULLIF($4, '')::uuid, $5, $6::jsonb)
RETURNING id::text, COALESCE(file_id::text, ''), COALESCE(room_id::text, ''), COALESCE(folder_id::text, ''), title, updated_at`
	if err := srv.pool.QueryRow(
		ctx, insSQL, ownerID,
		strings.TrimSpace(fileID), strings.TrimSpace(roomID), strings.TrimSpace(folderID),
		title, msgsJSON,
	).Scan(&rec.ID, &rec.FileID, &rec.RoomID, &rec.FolderID, &rec.Title, &rec.UpdatedAt); err != nil {
		return aiThreadView{}, apperr.Internal("httpapi.insertNewAIThreadRecord insert", err)
	}
	rec.Messages = messages
	return rec, nil
}

func (srv *Server) tryUpdateExistingAIThread(
	ctx context.Context,
	ownerID string,
	threadID string,
	title string,
	msgsJSON string,
	messages []aiChatInputMessage,
) (aiThreadView, bool) {
	cleanID := strings.TrimSpace(threadID)
	if cleanID == "" {
		return aiThreadView{}, false
	}
	var rec aiThreadView
	const updSQL = `
UPDATE ai_chat_threads
SET title = $1, messages_json = $2::jsonb, updated_at = NOW()
WHERE id = $3::uuid AND owner_id = $4::uuid
RETURNING id::text, COALESCE(file_id::text, ''), COALESCE(room_id::text, ''), COALESCE(folder_id::text, ''), title, updated_at`
	if err := srv.pool.QueryRow(ctx, updSQL, title, msgsJSON, cleanID, ownerID).Scan(&rec.ID, &rec.FileID, &rec.RoomID, &rec.FolderID, &rec.Title, &rec.UpdatedAt); err != nil {
		return aiThreadView{}, false
	}
	rec.Messages = messages
	return rec, true
}

func (srv *Server) handleDeleteAIThread(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	tag, err := srv.pool.Exec(req.Context(), "DELETE FROM ai_chat_threads WHERE id = $1::uuid AND owner_id = $2::uuid", req.PathValue("threadId"), caller.UserID)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleDeleteAIThread delete", err))
		return
	}
	if tag.RowsAffected() == 0 {
		writeAppError(writer, apperr.NotFound("AI thread not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleListAIPrompts(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, title, prompt_text, created_at
FROM ai_prompt_templates
WHERE owner_id = $1::uuid
ORDER BY created_at DESC LIMIT $2`, caller.UserID, MAX_AI_PROMPTS_PER_OWNER)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListAIPrompts query", err))
		return
	}
	defer rows.Close()
	out := make([]aiPromptView, 0)
	for rows.Next() {
		var item aiPromptView
		if scanErr := rows.Scan(&item.ID, &item.Title, &item.PromptText, &item.CreatedAt); scanErr != nil {
			writeAppError(writer, apperr.Internal("httpapi.handleListAIPrompts scan", scanErr))
			return
		}
		out = append(out, item)
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func validateAIPromptTitleAndBody(rawTitle string, rawPrompt string) (string, string, error) {
	title := strings.TrimSpace(rawTitle)
	promptText := strings.TrimSpace(rawPrompt)
	if title == "" || promptText == "" {
		return "", "", apperr.BadRequest("title and promptText are required")
	}
	if utf8.RuneCountInString(title) > MAX_AI_PROMPT_TITLE_RUNES {
		return "", "", apperr.BadRequest("prompt title must not exceed 120 characters")
	}
	if utf8.RuneCountInString(promptText) > MAX_AI_PROMPT_TEXT_RUNES {
		return "", "", apperr.BadRequest("promptText must not exceed 16000 characters")
	}
	return title, promptText, nil
}

func (srv *Server) handleCreateAIPrompt(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := srv.ensurePortalAIServicesEnabled(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	if caller.PortalType == access.PORTAL_GUEST {
		writeAppError(writer, apperr.Forbidden("guest users cannot create AI prompt templates"))
		return
	}
	var input struct {
		Title      string `json:"title"`
		PromptText string `json:"promptText"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	title, promptText, validErr := validateAIPromptTitleAndBody(input.Title, input.PromptText)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	rec, err := srv.insertAIPromptWithinQuotaTx(req.Context(), caller.UserID, title, promptText)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func (srv *Server) insertAIPromptWithinQuotaTx(ctx context.Context, ownerID string, title string, promptText string) (aiPromptView, error) {
	var rec aiPromptView
	err := db.WithTx(ctx, srv.pool, func(tx pgx.Tx) error {
		if _, lockErr := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", "ai_prompt:"+ownerID); lockErr != nil {
			return apperr.Internal("httpapi.insertAIPromptWithinQuotaTx lock", lockErr)
		}
		var currentCount int
		if cntErr := tx.QueryRow(ctx, "SELECT COUNT(*) FROM ai_prompt_templates WHERE owner_id = $1::uuid", ownerID).Scan(&currentCount); cntErr != nil {
			return apperr.Internal("httpapi.insertAIPromptWithinQuotaTx count", cntErr)
		}
		if currentCount >= MAX_AI_PROMPTS_PER_OWNER {
			return apperr.Conflict("maximum limit of 100 AI prompt templates per user reached")
		}
		const insSQL = `
INSERT INTO ai_prompt_templates (owner_id, title, prompt_text)
VALUES ($1::uuid, $2, $3)
RETURNING id::text, title, prompt_text, created_at`
		if scanErr := tx.QueryRow(ctx, insSQL, ownerID, title, promptText).Scan(&rec.ID, &rec.Title, &rec.PromptText, &rec.CreatedAt); scanErr != nil {
			return apperr.Internal("httpapi.insertAIPromptWithinQuotaTx insert", scanErr)
		}
		return nil
	})
	return rec, err
}

type aiPromptBodyPayload struct {
	Title      string `json:"title"`
	PromptText string `json:"promptText"`
}

func (srv *Server) handleUpdateAIPromptTemplate(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if err := srv.ensurePortalAIServicesEnabled(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	if caller.PortalType == access.PORTAL_GUEST {
		writeAppError(writer, apperr.Forbidden("guest users cannot modify AI prompt templates"))
		return
	}
	promptID := strings.TrimSpace(req.PathValue("promptId"))
	if promptID == "" {
		writeAppError(writer, apperr.BadRequest("promptId is required"))
		return
	}
	var input aiPromptBodyPayload
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	title, promptText, validErr := validateAIPromptTitleAndBody(input.Title, input.PromptText)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	rec, updErr := srv.updateOwnedAIPromptTemplate(req.Context(), caller.UserID, promptID, title, promptText)
	if updErr != nil {
		writeAppError(writer, updErr)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) updateOwnedAIPromptTemplate(ctx context.Context, ownerID string, promptID string, title string, promptText string) (aiPromptView, error) {
	var rec aiPromptView
	const updSQL = `
UPDATE ai_prompt_templates SET title = $1, prompt_text = $2
WHERE id = $3::uuid AND owner_id = $4::uuid
RETURNING id::text, title, prompt_text, created_at`
	if err := srv.pool.QueryRow(ctx, updSQL, title, promptText, promptID, ownerID).Scan(&rec.ID, &rec.Title, &rec.PromptText, &rec.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return aiPromptView{}, apperr.NotFound("prompt template not found")
		}
		return aiPromptView{}, apperr.Internal("httpapi.handleUpdateAIPromptTemplate update", err)
	}
	return rec, nil
}

func (srv *Server) handleDeleteAIPrompt(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if caller.PortalType == access.PORTAL_GUEST {
		writeAppError(writer, apperr.Forbidden("guest users cannot delete AI prompt templates"))
		return
	}
	tag, err := srv.pool.Exec(req.Context(), "DELETE FROM ai_prompt_templates WHERE id = $1::uuid AND owner_id = $2::uuid", req.PathValue("promptId"), caller.UserID)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleDeleteAIPrompt delete", err))
		return
	}
	if tag.RowsAffected() == 0 {
		writeAppError(writer, apperr.NotFound("prompt template not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleListAllRoomTags(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	isGlobalAdmin := caller.PortalType == access.PORTAL_OWNER || caller.PortalType == access.PORTAL_ADMIN
	const sqlText = `
SELECT rt.room_id::text, rt.tag_name
FROM room_custom_tags rt
JOIN folders rm ON rm.id = rt.room_id AND rm.root_folder_type <> 'trash_root'
WHERE $1 = TRUE
   OR rm.owner_id = $2::uuid
   OR rm.folder_type = 'public_room'
   OR EXISTS (
       SELECT 1 FROM access_grants ag
       WHERE ag.entry_type = 'folder' AND ag.entry_id = rm.id AND ag.share_role NOT IN ('none', 'restrict')
         AND ((ag.subject_type = 'user' AND ag.subject_id = $2::uuid)
              OR (ag.subject_type = 'group' AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $2::uuid)))
   )
ORDER BY rt.tag_name ASC`
	rows, err := srv.pool.Query(req.Context(), sqlText, isGlobalAdmin, caller.UserID)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListAllRoomTags query", err))
		return
	}
	var pairs [][2]string
	for rows.Next() {
		var roomID, tagName string
		if rows.Scan(&roomID, &tagName) == nil {
			pairs = append(pairs, [2]string{roomID, tagName})
		}
	}
	rows.Close()
	actor := srv.buildVFSAccessContext(req, &caller)
	roomTags, allTags := srv.filterReadableRoomTagPairs(req.Context(), actor, pairs)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"roomTags": roomTags, "allTags": allTags})
}

func (srv *Server) filterReadableRoomTagPairs(
	ctx context.Context,
	actor vfs.AccessContext,
	pairs [][2]string,
) (map[string][]string, []string) {
	roomTags := map[string][]string{}
	tagSet := map[string]struct{}{}
	allTags := make([]string, 0)
	readCache := make(map[string]bool)
	for _, pair := range pairs {
		roomID, tagName := pair[0], pair[1]
		canRead, cached := readCache[roomID]
		if !cached {
			canRead = srv.vfsSvc == nil || srv.vfsSvc.CanReadEntry(ctx, actor, "folder", roomID)
			readCache[roomID] = canRead
		}
		if !canRead {
			continue
		}
		roomTags[roomID] = append(roomTags[roomID], tagName)
		if _, exists := tagSet[tagName]; !exists {
			tagSet[tagName] = struct{}{}
			allTags = append(allTags, tagName)
		}
	}
	return roomTags, allTags
}

func (srv *Server) handleSetRoomTags(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	roomID := req.PathValue("roomId")
	var input struct {
		Tags []string `json:"tags"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	cleanTags, validErr := normalizeAndValidateRoomTags(input.Tags)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	if err := srv.verifyRoomTagManageAccess(req, caller, roomID); err != nil {
		writeAppError(writer, err)
		return
	}
	if err := srv.replaceRoomTagsInTx(req.Context(), roomID, caller.UserID, cleanTags); err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"roomId": roomID, "tags": cleanTags})
}

func normalizeAndValidateRoomTags(rawTags []string) ([]string, error) {
	cleanTags := make([]string, 0, len(rawTags))
	seen := make(map[string]struct{}, len(rawTags))
	for _, raw := range rawTags {
		tag := strings.TrimSpace(raw)
		if tag == "" {
			continue
		}
		if containsControlChars(tag) {
			return nil, apperr.BadRequest("room tag must not contain control characters")
		}
		if utf8.RuneCountInString(tag) > MAX_ROOM_TAG_RUNES {
			return nil, apperr.BadRequest("room tag must not exceed 48 characters")
		}
		if _, dup := seen[tag]; !dup {
			seen[tag] = struct{}{}
			cleanTags = append(cleanTags, tag)
		}
	}
	if len(cleanTags) > MAX_ROOM_TAGS_PER_ROOM {
		return nil, apperr.BadRequest("room cannot have more than 30 tags")
	}
	return cleanTags, nil
}

func (srv *Server) verifyRoomTagManageAccess(req *http.Request, caller auth.Principal, roomID string) error {
	var rootFolderType string
	if err := srv.pool.QueryRow(req.Context(), "SELECT root_folder_type FROM folders WHERE id = $1::uuid", roomID).Scan(&rootFolderType); err == nil {
		if rootFolderType == "archive_root" {
			return apperr.Conflict("cannot modify tags of an archived room; unarchive it first")
		}
	}
	if srv.vfsSvc == nil {
		return nil
	}
	return srv.vfsSvc.VerifyRoomManagerAccess(req.Context(), srv.buildVFSAccessContext(req, &caller), roomID)
}

func (srv *Server) replaceRoomTagsInTx(ctx context.Context, roomID string, userID string, cleanTags []string) error {
	return db.WithTx(ctx, srv.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "DELETE FROM room_custom_tags WHERE room_id = $1::uuid", roomID); err != nil {
			return apperr.Internal("httpapi.replaceRoomTagsInTx clear", err)
		}
		for _, tag := range cleanTags {
			if _, err := tx.Exec(ctx,
				"INSERT INTO room_custom_tags (room_id, tag_name, created_by) VALUES ($1::uuid, $2, $3::uuid) ON CONFLICT DO NOTHING",
				roomID, tag, userID,
			); err != nil {
				return apperr.Internal("httpapi.replaceRoomTagsInTx insert", err)
			}
		}
		return nil
	})
}
