package vfs

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

const LINK_PASSWORD_TOKEN_TTL = 12 * time.Hour

type linkPasswordClaims struct {
	Purpose             string `json:"pur"`
	LinkToken           string `json:"ltk"`
	PasswordFingerprint string `json:"pfp,omitempty"`
	jwt.RegisteredClaims
}

var shareRoleStrength = map[access.ShareRole]int{
	access.ROLE_NONE:            0,
	access.ROLE_RESTRICT:        1,
	access.ROLE_READ:            10,
	access.ROLE_CUSTOM_FILTER:   20,
	access.ROLE_COMMENT:         30,
	access.ROLE_FILL_FORMS:      40,
	access.ROLE_REVIEW:          50,
	access.ROLE_EDITING:         60,
	access.ROLE_CONTENT_CREATOR: 70,
	access.ROLE_ROOM_MANAGER:    80,
	access.ROLE_ROOM_OWNER:      90,
}

func isStrongerRole(candidate access.ShareRole, current access.ShareRole) bool {
	return shareRoleStrength[candidate] > shareRoleStrength[current]
}

func isAtLeastAsStrongRole(current access.ShareRole, candidate access.ShareRole) bool {
	return shareRoleStrength[current] >= shareRoleStrength[candidate]
}

func isForbiddenDirectWriteFolderType(folderType string) bool {
	switch folderType {
	case "in_process_form_folder", "form_done_folder",
		"trash_root", "archive_root", "virtual_rooms_root",
		"room_templates_root", "forms_root", "ai_agents_root", "share_root":
		return true
	default:
		return false
	}
}

// VerifyWritableFolderForUpload 在拉取外部流前前置校验目标目录非受限系统目录且所属房间未归档。
func (svc *Service) VerifyWritableFolderForUpload(ctx context.Context, targetFolder FolderEntry) error {
	return verifyWritableTargetFolderPrecheck(ctx, svc.pool, targetFolder)
}

func verifyWritableTargetFolderPrecheck(ctx context.Context, querier db.Querier, targetFolder FolderEntry) error {
	if isForbiddenDirectWriteFolderType(targetFolder.FolderType) {
		return apperr.Forbidden("cannot write directly into restricted system workflow folder")
	}
	if targetFolder.RootFolderType == "trash_root" {
		return apperr.Forbidden("cannot modify content inside trash")
	}
	if targetFolder.RootFolderType == "archive_root" {
		return apperr.Forbidden("cannot modify content inside an archived room")
	}
	rootRoomID := resolveTargetRootRoomID(targetFolder)
	if rootRoomID == "" {
		return nil
	}
	var roomRootType string
	if err := querier.QueryRow(ctx, "SELECT root_folder_type FROM folders WHERE id = $1::uuid", rootRoomID).Scan(&roomRootType); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound("target collaboration room no longer exists")
		}
		return apperr.Internal("vfs.verifyWritableTargetFolderPrecheck check room", err)
	}
	if roomRootType == "archive_root" {
		return apperr.Forbidden("cannot modify content inside an archived room")
	}
	return nil
}

// ResolveFolderAccess 计算调用者在目标目录/房间上的最终有效共享角色与细粒度操作能力。
func (svc *Service) ResolveFolderAccess(
	ctx context.Context,
	querier db.Querier,
	folder FolderEntry,
	actor AccessContext,
) (access.ShareRole, access.EntryCapabilities, error) {
	if folder.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(folder.OwnerID, actor)
	}
	lookupRoomID := folder.RootRoomID
	if lookupRoomID == "" && isRoomFolderType(folder.FolderType) {
		lookupRoomID = folder.ID
	}
	roomType, roomRootType, isDenyDownload, hasWatermark, err := loadRoomSecurityFlagsWithRootType(ctx, querier, lookupRoomID, folder.FolderType)
	if err != nil {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	if roomRootType == "trash_root" {
		return resolveTrashEntryAccess(folder.OwnerID, actor)
	}
	if lookupRoomID == "" {
		role, caps, accErr := svc.resolvePersonalFolderAccess(ctx, querier, folder, actor)
		if accErr == nil && folder.RootFolderType == "archive_root" {
			caps = enforceArchivedReadOnlyCaps(caps)
		}
		return role, caps, accErr
	}
	return svc.resolveRoomFolderAccessWithGuards(ctx, querier, lookupRoomID, folder, roomType, roomRootType, actor, isDenyDownload, hasWatermark)
}

func (svc *Service) resolveRoomFolderAccessWithGuards(
	ctx context.Context,
	querier db.Querier,
	lookupRoomID string,
	folder FolderEntry,
	roomType access.RoomType,
	roomRootType string,
	actor AccessContext,
	isDenyDownload bool,
	hasWatermark bool,
) (access.ShareRole, access.EntryCapabilities, error) {
	roomOwnerID := folder.OwnerID
	if folder.ID != lookupRoomID {
		fetchedOwnerID, _, ownerErr := queryFolderOwnerAndType(ctx, querier, lookupRoomID)
		if ownerErr != nil {
			return access.ROLE_NONE, access.EntryCapabilities{}, ownerErr
		}
		roomOwnerID = fetchedOwnerID
	}
	role, caps, err := svc.resolveVirtualRoomAccess(ctx, querier, lookupRoomID, roomOwnerID, roomType, "folder", folder.ID, folder.ID, actor, isDenyDownload, hasWatermark)
	if err != nil || role == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	if folder.RootFolderType == "room_templates_root" || roomRootType == "room_templates_root" {
		caps = enforcePublicRoomTemplateCaps(roomOwnerID, actor, caps)
	}
	if !caps.CanManageRoom {
		hasHidden, hasInProcess, hasFormDone, ancErr := querySpecialRoomAncestryFlags(ctx, querier, folder.ID)
		if ancErr != nil || hasHidden || hasInProcess || hasFormDone {
			return access.ROLE_NONE, access.EntryCapabilities{}, ancErr
		}
	}
	if folder.RootFolderType == "archive_root" || roomRootType == "archive_root" {
		caps = enforceArchivedReadOnlyCaps(caps)
	}
	return role, caps, nil
}

// ResolveFileAccess 计算调用者在目标单文件上的最终有效共享角色与细粒度操作能力（含双轨裁决铁律）。
func (svc *Service) ResolveFileAccess(
	ctx context.Context,
	querier db.Querier,
	file FileEntry,
	actor AccessContext,
) (access.ShareRole, access.EntryCapabilities, error) {
	if file.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(file.OwnerID, actor)
	}
	if file.RootRoomID == "" {
		role, caps, err := svc.resolvePersonalFileAccess(ctx, querier, file, actor)
		if err == nil && file.RootFolderType == "archive_root" {
			caps = enforceArchivedReadOnlyCaps(caps)
		}
		return role, caps, err
	}
	return svc.resolveRoomFileAccessWithGuards(ctx, querier, file, actor)
}

func resolveTrashEntryAccess(ownerID string, actor AccessContext) (access.ShareRole, access.EntryCapabilities, error) {
	if strings.TrimSpace(actor.LinkToken) != "" {
		return access.ROLE_NONE, access.EntryCapabilities{}, nil
	}
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" || actor.UserID != ownerID {
		return access.ROLE_NONE, access.EntryCapabilities{}, nil
	}
	return access.ROLE_ROOM_OWNER, access.EntryCapabilities{
		CanRead:          true,
		CanDownload:      false,
		CanEditExisting:  false,
		CanManageACL:     false,
		CanDeleteContent: true,
	}, nil
}

func (svc *Service) resolveRoomFileAccessWithGuards(
	ctx context.Context,
	querier db.Querier,
	file FileEntry,
	actor AccessContext,
) (access.ShareRole, access.EntryCapabilities, error) {
	roomOwnerID, roomFolderType, qErr := queryFolderOwnerAndType(ctx, querier, file.RootRoomID)
	if qErr != nil {
		return access.ROLE_NONE, access.EntryCapabilities{}, qErr
	}
	roomType, roomRootType, isDeny, hasWm, flagErr := loadRoomSecurityFlagsWithRootType(ctx, querier, file.RootRoomID, roomFolderType)
	if flagErr != nil {
		return access.ROLE_NONE, access.EntryCapabilities{}, flagErr
	}
	if roomRootType == "trash_root" {
		return resolveTrashEntryAccess(file.OwnerID, actor)
	}
	role, caps, err := svc.resolveVirtualRoomAccess(ctx, querier, file.RootRoomID, roomOwnerID, roomType, "file", file.ID, file.FolderID, actor, isDeny, hasWm)
	if err != nil || role == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	if file.RootFolderType == "room_templates_root" || roomRootType == "room_templates_root" {
		caps = enforcePublicRoomTemplateCaps(roomOwnerID, actor, caps)
	}
	if allowed, guardErr := verifyNonManagerSpecialRoomFileAccess(ctx, querier, file, actor, caps.CanManageRoom); guardErr != nil || !allowed {
		return access.ROLE_NONE, access.EntryCapabilities{}, guardErr
	}
	if file.RootFolderType == "archive_root" || roomRootType == "archive_root" {
		caps = enforceArchivedReadOnlyCaps(caps)
	}
	return role, caps, nil
}

const querySpecialRoomAncestrySQL = `
SELECT
    EXISTS (
        SELECT 1 FROM folders fd
        WHERE fd.folder_type = 'ai_hidden'
          AND (fd.id = $1::uuid OR EXISTS (
              SELECT 1 FROM folder_tree ft WHERE ft.parent_id = fd.id AND ft.folder_id = $1::uuid
          ))
    ),
    EXISTS (
        SELECT 1 FROM folders fd
        WHERE fd.folder_type = 'in_process_form_folder'
          AND (fd.id = $1::uuid OR EXISTS (
              SELECT 1 FROM folder_tree ft WHERE ft.parent_id = fd.id AND ft.folder_id = $1::uuid
          ))
    ),
    EXISTS (
        SELECT 1 FROM folders fd
        WHERE fd.folder_type = 'form_done_folder'
          AND (fd.id = $1::uuid OR EXISTS (
              SELECT 1 FROM folder_tree ft WHERE ft.parent_id = fd.id AND ft.folder_id = $1::uuid
          ))
    )`

func querySpecialRoomAncestryFlags(ctx context.Context, querier db.Querier, folderID string) (bool, bool, bool, error) {
	var hasAIHidden, hasInProcess, hasFormDone bool
	if err := querier.QueryRow(ctx, querySpecialRoomAncestrySQL, folderID).Scan(&hasAIHidden, &hasInProcess, &hasFormDone); err != nil {
		return false, false, false, apperr.Internal("vfs.querySpecialRoomAncestryFlags scan", err)
	}
	return hasAIHidden, hasInProcess, hasFormDone, nil
}

func verifyNonManagerSpecialRoomFileAccess(
	ctx context.Context,
	querier db.Querier,
	file FileEntry,
	actor AccessContext,
	canManageRoom bool,
) (bool, error) {
	if canManageRoom {
		return true, nil
	}
	hasHidden, hasInProcess, hasFormDone, err := querySpecialRoomAncestryFlags(ctx, querier, file.FolderID)
	if err != nil || hasHidden || hasFormDone {
		return false, err
	}
	if !hasInProcess {
		return true, nil
	}
	if !actor.IsAuthenticated || strings.TrimSpace(actor.UserID) == "" {
		return false, nil
	}
	if file.OwnerID == actor.UserID {
		return true, nil
	}
	var isLinkedToActor bool
	const ownDraftSQL = `SELECT EXISTS (SELECT 1 FROM file_links WHERE linked_file_id = $1::uuid AND linked_for_user_id = $2::uuid)`
	if scanErr := querier.QueryRow(ctx, ownDraftSQL, file.ID, actor.UserID).Scan(&isLinkedToActor); scanErr != nil {
		return false, apperr.Internal("vfs.verifyNonManagerSpecialRoomFileAccess check draft link", scanErr)
	}
	return isLinkedToActor, nil
}

func enforcePublicRoomTemplateCaps(templateOwnerID string, actor AccessContext, caps access.EntryCapabilities) access.EntryCapabilities {
	isPortalAdmin := access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal
	isTemplateOwner := actor.IsAuthenticated && actor.UserID != "" && actor.UserID == templateOwnerID
	if isPortalAdmin || isTemplateOwner {
		return caps
	}
	readonlyCaps := enforceArchivedReadOnlyCaps(caps)
	readonlyCaps.CanManageRoom = false
	return readonlyCaps
}

func enforceArchivedReadOnlyCaps(caps access.EntryCapabilities) access.EntryCapabilities {
	caps.CanCreateContent = false
	caps.CanEditExisting = false
	caps.CanFillForms = false
	caps.CanReview = false
	caps.CanComment = false
	caps.CanCustomFilter = false
	caps.CanDeleteContent = false
	caps.CanManageACL = false
	caps.CanManageRoom = false
	return caps
}

// resolveVirtualRoomAccess 实现虚拟房间绝对统治法则：
// 当访问者已是房间正式成员时，房间级角色强制覆写单文件外链，绝不被单文件只读外链意外降权！
func (svc *Service) resolveVirtualRoomAccess(
	ctx context.Context,
	querier db.Querier,
	roomID string,
	roomOwnerID string,
	roomType access.RoomType,
	entryType string,
	entryID string,
	ancestorFolderID string,
	actor AccessContext,
	isDenyDownload bool,
	hasWatermark bool,
) (access.ShareRole, access.EntryCapabilities, error) {
	memberRole, err := evaluateRoomMemberRole(ctx, querier, roomID, roomOwnerID, actor)
	if err != nil {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	if memberRole != access.ROLE_NONE && memberRole != access.ROLE_RESTRICT {
		normalized := access.NormalizeRoleForUserAndRoom(actor.PortalType, roomType, memberRole)
		caps := access.EvaluateEntryCapabilities(actor.PortalType, roomType, normalized, isDenyDownload, hasWatermark)
		return normalized, caps, nil
	}
	if memberRole == access.ROLE_RESTRICT {
		return access.ROLE_NONE, access.EntryCapabilities{}, nil
	}
	linkRole, linkDenyDownload, err := svc.evaluateExternalLinkAccess(ctx, querier, entryType, entryID, ancestorFolderID, actor)
	if err != nil || linkRole == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	effectiveActorType := actor.PortalType
	if !actor.IsAuthenticated {
		effectiveActorType = access.PORTAL_GUEST
	}
	normalized := access.NormalizeRoleForUserAndRoom(effectiveActorType, roomType, linkRole)
	caps := access.EvaluateEntryCapabilities(effectiveActorType, roomType, normalized, isDenyDownload || linkDenyDownload, hasWatermark)
	return normalized, caps, nil
}

func evaluateRoomMemberRole(
	ctx context.Context,
	querier db.Querier,
	roomID string,
	roomOwnerID string,
	actor AccessContext,
) (access.ShareRole, error) {
	if !actor.IsAuthenticated || actor.UserID == "" {
		return access.ROLE_NONE, nil
	}
	if actor.UserID == roomOwnerID || actor.PortalType == access.PORTAL_OWNER || actor.PortalType == access.PORTAL_ADMIN {
		return access.ROLE_ROOM_OWNER, nil
	}
	userGrant, err := queryDirectUserGrant(ctx, querier, "folder", roomID, actor.UserID)
	if err != nil {
		return access.ROLE_NONE, err
	}
	groupGrant, err := queryBestGroupGrantOnEntry(ctx, querier, "folder", roomID, actor.UserID)
	if err != nil {
		return access.ROLE_NONE, err
	}
	return combineSameLevelSubjectGrants(userGrant, groupGrant), nil
}

// resolvePersonalFolderAccess 实现个人目录就近覆盖法则：Owner > User(就近祖先) > Group(就近祖先) > Link。
func (svc *Service) resolvePersonalFolderAccess(
	ctx context.Context,
	querier db.Querier,
	folder FolderEntry,
	actor AccessContext,
) (access.ShareRole, access.EntryCapabilities, error) {
	if folder.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(folder.OwnerID, actor)
	}
	if folder.RootFolderType == "default_templates_root" {
		return resolveDefaultTemplateRootAccess(actor)
	}
	if actor.IsAuthenticated && actor.UserID == folder.OwnerID {
		caps := access.EvaluateEntryCapabilities(actor.PortalType, "", access.ROLE_ROOM_OWNER, false, false)
		return access.ROLE_ROOM_OWNER, caps, nil
	}
	if actor.IsAuthenticated && actor.UserID != "" {
		nearestRole, err := queryNearestPersonalTreeGrant(ctx, querier, folder.ID, actor.UserID)
		if err != nil {
			return access.ROLE_NONE, access.EntryCapabilities{}, err
		}
		if nearestRole == access.ROLE_RESTRICT {
			return access.ROLE_NONE, access.EntryCapabilities{}, nil
		}
		if nearestRole != access.ROLE_NONE {
			return nearestRole, access.EvaluateEntryCapabilities(actor.PortalType, "", nearestRole, false, false), nil
		}
	}
	linkRole, linkDeny, err := svc.evaluateExternalLinkAccess(ctx, querier, "folder", folder.ID, folder.ID, actor)
	if err != nil || linkRole == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	caps := access.EvaluateEntryCapabilities(effectivePortalType(actor), "", linkRole, linkDeny, false)
	return linkRole, caps, nil
}

// resolvePersonalFileAccess 实现个人文件就近覆盖：Owner > File User > Ancestor User > File Group > Ancestor Group > Link。
func (svc *Service) resolvePersonalFileAccess(
	ctx context.Context,
	querier db.Querier,
	file FileEntry,
	actor AccessContext,
) (access.ShareRole, access.EntryCapabilities, error) {
	if file.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(file.OwnerID, actor)
	}
	if file.RootFolderType == "default_templates_root" {
		return resolveDefaultTemplateRootAccess(actor)
	}
	if actor.IsAuthenticated && actor.UserID == file.OwnerID {
		return access.ROLE_ROOM_OWNER, access.EvaluateEntryCapabilities(actor.PortalType, "", access.ROLE_ROOM_OWNER, false, false), nil
	}
	if actor.IsAuthenticated && actor.UserID != "" {
		role, err := resolveAuthenticatedPersonalFileRole(ctx, querier, file.ID, file.FolderID, actor.UserID)
		if err != nil {
			return access.ROLE_NONE, access.EntryCapabilities{}, err
		}
		if role == access.ROLE_RESTRICT {
			return access.ROLE_NONE, access.EntryCapabilities{}, nil
		}
		if role != access.ROLE_NONE {
			return role, access.EvaluateEntryCapabilities(actor.PortalType, "", role, false, false), nil
		}
	}
	linkRole, linkDeny, err := svc.evaluateExternalLinkAccess(ctx, querier, "file", file.ID, file.FolderID, actor)
	if err != nil || linkRole == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	return linkRole, access.EvaluateEntryCapabilities(effectivePortalType(actor), "", linkRole, linkDeny, false), nil
}

func resolveDefaultTemplateRootAccess(actor AccessContext) (access.ShareRole, access.EntryCapabilities, error) {
	if !actor.IsAuthenticated {
		return access.ROLE_NONE, access.EntryCapabilities{}, nil
	}
	if actor.PortalType == access.PORTAL_OWNER || actor.PortalType == access.PORTAL_ADMIN {
		return access.ROLE_ROOM_OWNER, access.EvaluateEntryCapabilities(actor.PortalType, "", access.ROLE_ROOM_OWNER, false, false), nil
	}
	return access.ROLE_READ, access.EvaluateEntryCapabilities(actor.PortalType, "", access.ROLE_READ, false, false), nil
}

func combineSameLevelSubjectGrants(userRole access.ShareRole, groupRole access.ShareRole) access.ShareRole {
	if userRole == access.ROLE_RESTRICT || groupRole == access.ROLE_RESTRICT {
		return access.ROLE_RESTRICT
	}
	if userRole != access.ROLE_NONE {
		return userRole
	}
	return groupRole
}

func resolveAuthenticatedPersonalFileRole(
	ctx context.Context,
	querier db.Querier,
	fileID string,
	folderID string,
	userID string,
) (access.ShareRole, error) {
	fileUserRole, err := queryDirectUserGrant(ctx, querier, "file", fileID, userID)
	if err != nil {
		return access.ROLE_NONE, err
	}
	fileGroupRole, err := queryBestGroupGrantOnEntry(ctx, querier, "file", fileID, userID)
	if err != nil {
		return access.ROLE_NONE, err
	}
	if fileLevelRole := combineSameLevelSubjectGrants(fileUserRole, fileGroupRole); fileLevelRole != access.ROLE_NONE {
		return fileLevelRole, nil
	}
	return queryNearestPersonalTreeGrant(ctx, querier, folderID, userID)
}

const nearestPersonalTreeGrantsSQL = `
SELECT ft.level, ag.subject_type, ag.share_role
FROM folder_tree ft
JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = ft.parent_id
WHERE ft.folder_id = $1::uuid
  AND ag.share_role <> 'none'
  AND (
      (ag.subject_type = 'user' AND ag.subject_id = $2::uuid)
      OR (ag.subject_type = 'group' AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $2::uuid
      ))
  )
ORDER BY ft.level ASC`

func queryNearestPersonalTreeGrant(ctx context.Context, querier db.Querier, folderID string, userID string) (access.ShareRole, error) {
	rows, err := querier.Query(ctx, nearestPersonalTreeGrantsSQL, folderID, userID)
	if err != nil {
		return access.ROLE_NONE, apperr.Internal("vfs.queryNearestPersonalTreeGrant query", err)
	}
	defer rows.Close()

	nearestLevel := -1
	directUserRole := access.ROLE_NONE
	bestGroupRole := access.ROLE_NONE
	for rows.Next() {
		var level int
		var subjType, roleStr string
		if scanErr := rows.Scan(&level, &subjType, &roleStr); scanErr != nil {
			return access.ROLE_NONE, apperr.Internal("vfs.queryNearestPersonalTreeGrant scan", scanErr)
		}
		if nearestLevel != -1 && level > nearestLevel {
			break
		}
		nearestLevel = level
		applyTreeLevelGrantCandidate(subjType, access.ShareRole(roleStr), &directUserRole, &bestGroupRole)
	}
	if err := rows.Err(); err != nil {
		return access.ROLE_NONE, apperr.Internal("vfs.queryNearestPersonalTreeGrant rows", err)
	}
	if nearestLevel == -1 {
		return access.ROLE_NONE, nil
	}
	return combineSameLevelSubjectGrants(directUserRole, bestGroupRole), nil
}

func applyTreeLevelGrantCandidate(
	subjType string,
	candidate access.ShareRole,
	directUserRole *access.ShareRole,
	bestGroupRole *access.ShareRole,
) {
	if subjType == "user" {
		*directUserRole = candidate
		return
	}
	if candidate == access.ROLE_RESTRICT {
		*bestGroupRole = access.ROLE_RESTRICT
		return
	}
	if *bestGroupRole != access.ROLE_RESTRICT && isStrongerRole(candidate, *bestGroupRole) {
		*bestGroupRole = candidate
	}
}

func queryDirectUserGrant(ctx context.Context, querier db.Querier, entryType string, entryID string, userID string) (access.ShareRole, error) {
	return queryDirectSubjectGrant(ctx, querier, entryType, entryID, "user", userID)
}

func queryDirectSubjectGrant(
	ctx context.Context,
	querier db.Querier,
	entryType string,
	entryID string,
	subjectType string,
	subjectID string,
) (access.ShareRole, error) {
	var roleStr string
	const sqlText = `
SELECT share_role FROM access_grants
WHERE entry_type = $1 AND entry_id = $2::uuid AND subject_type = $3 AND subject_id = $4::uuid`
	err := querier.QueryRow(ctx, sqlText, entryType, entryID, subjectType, subjectID).Scan(&roleStr)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return access.ROLE_NONE, nil
		}
		return access.ROLE_NONE, apperr.Internal("vfs.queryDirectSubjectGrant scan", err)
	}
	return access.ShareRole(roleStr), nil
}

func queryBestGroupGrantOnEntry(ctx context.Context, querier db.Querier, entryType string, entryID string, userID string) (access.ShareRole, error) {
	const sqlText = `
SELECT ag.share_role
FROM access_grants ag
JOIN group_members gm ON gm.group_id = ag.subject_id
WHERE ag.entry_type = $1 AND ag.entry_id = $2::uuid AND ag.subject_type = 'group' AND gm.user_id = $3::uuid`
	rows, err := querier.Query(ctx, sqlText, entryType, entryID, userID)
	if err != nil {
		return access.ROLE_NONE, apperr.Internal("vfs.queryBestGroupGrantOnEntry query", err)
	}
	defer rows.Close()

	best := access.ROLE_NONE
	for rows.Next() {
		var roleStr string
		if err := rows.Scan(&roleStr); err != nil {
			return access.ROLE_NONE, apperr.Internal("vfs.queryBestGroupGrantOnEntry scan", err)
		}
		candidate := access.ShareRole(roleStr)
		if candidate == access.ROLE_RESTRICT {
			return access.ROLE_RESTRICT, nil
		}
		if isStrongerRole(candidate, best) {
			best = candidate
		}
	}
	return best, rows.Err()
}

func loadRoomSecurityFlagsWithRootType(
	ctx context.Context,
	querier db.Querier,
	lookupRoomID string,
	folderType string,
) (access.RoomType, string, bool, bool, error) {
	if lookupRoomID == "" && !isRoomFolderType(folderType) {
		return "", "", false, false, nil
	}
	if lookupRoomID == "" {
		return access.RoomType(folderType), "", false, false, nil
	}
	var roomTypeStr, roomRootType string
	var isDenyDownload bool
	var wmRaw []byte
	const sqlText = `
SELECT f.folder_type, f.root_folder_type, COALESCE(rs.is_deny_download, FALSE), rs.watermark_json
FROM folders f
LEFT JOIN room_settings rs ON rs.room_id = f.id
WHERE f.id = $1::uuid`
	if err := querier.QueryRow(ctx, sqlText, lookupRoomID).Scan(&roomTypeStr, &roomRootType, &isDenyDownload, &wmRaw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", false, false, apperr.NotFound("room not found")
		}
		return "", "", false, false, apperr.Internal("vfs.loadRoomSecurityFlagsWithRootType query", err)
	}
	hasWatermark := isWatermarkEnabledJSON(wmRaw)
	return access.RoomType(roomTypeStr), roomRootType, isDenyDownload, hasWatermark, nil
}

func acquireRoomLifecycleLockInTx(ctx context.Context, tx pgx.Tx, roomID string, exclusive bool) error {
	cleanID := strings.TrimSpace(roomID)
	if cleanID == "" {
		return nil
	}
	lockStmt := "SELECT pg_advisory_xact_lock_shared(hashtext($1))"
	if exclusive {
		lockStmt = "SELECT pg_advisory_xact_lock(hashtext($1))"
	}
	if _, err := tx.Exec(ctx, lockStmt, "room_lifecycle:"+cleanID); err != nil {
		return apperr.Internal("vfs.acquireRoomLifecycleLockInTx lock", err)
	}
	return nil
}

func verifyWritableTargetFolderInTx(ctx context.Context, tx pgx.Tx, targetFolder FolderEntry) error {
	if isForbiddenDirectWriteFolderType(targetFolder.FolderType) {
		return apperr.Forbidden("cannot write directly into restricted system workflow folder")
	}
	rootRoomID := resolveTargetRootRoomID(targetFolder)
	if rootRoomID != "" {
		if err := acquireRoomLifecycleLockInTx(ctx, tx, rootRoomID, false); err != nil {
			return err
		}
		var roomRootType string
		if err := tx.QueryRow(ctx, "SELECT root_folder_type FROM folders WHERE id = $1::uuid", rootRoomID).Scan(&roomRootType); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return apperr.NotFound("target collaboration room no longer exists")
			}
			return apperr.Internal("vfs.verifyWritableTargetFolderInTx check room", err)
		}
		if roomRootType == "archive_root" {
			return apperr.Forbidden("cannot modify content inside an archived room")
		}
	}
	var currentRootType string
	if err := tx.QueryRow(ctx, "SELECT root_folder_type FROM folders WHERE id = $1::uuid", targetFolder.ID).Scan(&currentRootType); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound("target folder no longer exists")
		}
		return apperr.Internal("vfs.verifyWritableTargetFolderInTx check folder", err)
	}
	if currentRootType == "trash_root" {
		return apperr.Forbidden("cannot modify content inside trash")
	}
	if currentRootType == "archive_root" {
		return apperr.Forbidden("cannot modify content inside an archived room")
	}
	return nil
}

func isWatermarkEnabledJSON(rawJSON []byte) bool {
	if len(rawJSON) == 0 {
		return false
	}
	var parsed map[string]any
	if err := json.Unmarshal(rawJSON, &parsed); err != nil {
		return false
	}
	enabledVal, hasKey := parsed["enabled"]
	isEnabled, isBool := enabledVal.(bool)
	return hasKey && isBool && isEnabled
}

func isRoomFolderType(folderType string) bool {
	switch access.RoomType(folderType) {
	case access.ROOM_EDITING, access.ROOM_CUSTOM, access.ROOM_FILLING_FORMS,
		access.ROOM_PUBLIC, access.ROOM_VDR, access.ROOM_AI:
		return true
	default:
		return false
	}
}

func effectivePortalType(actor AccessContext) access.PortalUserType {
	if !actor.IsAuthenticated || actor.PortalType == "" {
		return access.PORTAL_GUEST
	}
	return actor.PortalType
}

func queryFolderOwnerAndType(ctx context.Context, querier db.Querier, folderID string) (string, string, error) {
	var ownerID, folderType string
	if err := querier.QueryRow(ctx, "SELECT owner_id::text, folder_type FROM folders WHERE id = $1::uuid", folderID).Scan(&ownerID, &folderType); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", apperr.NotFound("folder not found")
		}
		return "", "", apperr.Internal("vfs.queryFolderOwnerAndType scan", err)
	}
	return ownerID, folderType, nil
}

// SetSubjectAccess 为目录、房间或个人文件设置 User / Group 共享角色（严格拦截在房间子目录或房间单文件上独立设成员 ACL）。
func (svc *Service) SetSubjectAccess(
	ctx context.Context,
	actor AccessContext,
	entryType string,
	entryID string,
	subjectType string,
	subjectID string,
	role access.ShareRole,
) (AccessGrantRecord, error) {
	if subjectType != "user" && subjectType != "group" {
		return AccessGrantRecord{}, apperr.BadRequest("subjectType must be 'user' or 'group'")
	}
	var out AccessGrantRecord
	err := db.WithTx(ctx, svc.pool, func(tx pgx.Tx) error {
		effectiveRole, checkErr := svc.validateAndNormalizeACLTarget(ctx, tx, actor, entryType, entryID, subjectType, subjectID, role)
		if checkErr != nil {
			return checkErr
		}
		if effectiveRole == access.ROLE_NONE {
			_, delErr := tx.Exec(ctx,
				"DELETE FROM access_grants WHERE entry_type = $1 AND entry_id = $2::uuid AND subject_type = $3 AND subject_id = $4::uuid",
				entryType, entryID, subjectType, subjectID,
			)
			if delErr != nil {
				return apperr.Internal("vfs.SetSubjectAccess delete grant", delErr)
			}
			out = AccessGrantRecord{EntryType: entryType, EntryID: entryID, SubjectType: subjectType, SubjectID: subjectID, ShareRole: access.ROLE_NONE}
			return nil
		}
		rec, upsertErr := upsertSubjectGrantInTx(ctx, tx, entryType, entryID, subjectType, subjectID, effectiveRole, actor.UserID)
		if upsertErr != nil {
			return upsertErr
		}
		out = rec
		return nil
	})
	return out, err
}

func (svc *Service) validateAndNormalizeACLTarget(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	entryType string,
	entryID string,
	subjectType string,
	subjectID string,
	requestedRole access.ShareRole,
) (access.ShareRole, error) {
	if !access.IsValidShareRole(requestedRole) {
		return "", apperr.BadRequest("invalid shareRole value")
	}
	if entryType == "folder" {
		return svc.validateFolderACLTargetInTx(ctx, tx, actor, entryID, subjectType, subjectID, requestedRole)
	}
	if entryType == "file" {
		return svc.validateFileACLTargetInTx(ctx, tx, actor, entryID, requestedRole)
	}
	return "", apperr.BadRequest("entryType must be 'folder' or 'file'")
}

func (svc *Service) validateFolderACLTargetInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	entryID string,
	subjectType string,
	subjectID string,
	requestedRole access.ShareRole,
) (access.ShareRole, error) {
	if err := acquireRoomLifecycleLockInTx(ctx, tx, entryID, false); err != nil {
		return "", err
	}
	folder, err := loadFolderByID(ctx, tx, entryID, actor.UserID)
	if err != nil {
		return "", err
	}
	if folder.RootRoomID != "" && folder.RootRoomID != folder.ID {
		return "", apperr.BadRequest("virtual room subfolders cannot configure independent user/group ACLs")
	}
	if folder.RootFolderType == "archive_root" {
		return "", apperr.Conflict("cannot modify ACL on an archived room; unarchive it first")
	}
	_, caps, err := svc.ResolveFolderAccess(ctx, tx, folder, actor)
	if err != nil || !caps.CanManageACL {
		return "", apperr.Forbidden("insufficient permissions to manage ACL on this folder")
	}
	if !isRoomFolderType(folder.FolderType) {
		if requestedRole == access.ROLE_ROOM_OWNER || requestedRole == access.ROLE_ROOM_MANAGER {
			return "", apperr.BadRequest("room_owner and room_manager roles are not allowed on personal folders")
		}
		return requestedRole, nil
	}
	if err := verifyRoomOwnerGrantProtectionInTx(ctx, tx, folder, actor, subjectType, subjectID, requestedRole); err != nil {
		return "", err
	}
	if subjectType == "user" {
		targetType, err := queryTargetUserPortalType(ctx, tx, subjectID)
		if err != nil {
			return "", err
		}
		return access.NormalizeRoleForUserAndRoom(targetType, access.RoomType(folder.FolderType), requestedRole), nil
	}
	return requestedRole, nil
}

func verifyRoomOwnerGrantProtectionInTx(
	ctx context.Context,
	tx pgx.Tx,
	room FolderEntry,
	actor AccessContext,
	subjectType string,
	subjectID string,
	requestedRole access.ShareRole,
) error {
	isOwnerOrPortalAdmin := room.OwnerID == actor.UserID || access.ResolvePortalCapabilities(actor.PortalType).CanManagePortal
	if isOwnerOrPortalAdmin {
		return nil
	}
	if requestedRole == access.ROLE_ROOM_OWNER {
		return apperr.Forbidden("only room owner or portal admin can grant room_owner role")
	}
	existingRole, err := queryDirectSubjectGrant(ctx, tx, "folder", room.ID, subjectType, subjectID)
	if err != nil {
		return err
	}
	if existingRole == access.ROLE_ROOM_OWNER || (subjectType == "user" && subjectID == room.OwnerID) {
		return apperr.Forbidden("only room owner or portal admin can modify room_owner grant")
	}
	if subjectType == "user" {
		groupRole, grpErr := queryBestGroupGrantOnEntry(ctx, tx, "folder", room.ID, subjectID)
		if grpErr != nil {
			return grpErr
		}
		if groupRole == access.ROLE_ROOM_OWNER {
			return apperr.Forbidden("only room owner or portal admin can remove a member holding group room_owner grant")
		}
	}
	return nil
}

func (svc *Service) validateFileACLTargetInTx(
	ctx context.Context,
	tx pgx.Tx,
	actor AccessContext,
	entryID string,
	requestedRole access.ShareRole,
) (access.ShareRole, error) {
	file, err := loadFileByID(ctx, tx, entryID, actor.UserID)
	if err != nil {
		return "", err
	}
	if file.RootRoomID != "" {
		return "", apperr.BadRequest("files inside virtual rooms inherit room membership; use external links for single-file sharing")
	}
	_, caps, err := svc.ResolveFileAccess(ctx, tx, file, actor)
	if err != nil || !caps.CanManageACL {
		return "", apperr.Forbidden("insufficient permissions to manage ACL on this file")
	}
	if requestedRole == access.ROLE_ROOM_OWNER || requestedRole == access.ROLE_ROOM_MANAGER {
		return "", apperr.BadRequest("room_owner and room_manager roles are not allowed on personal files")
	}
	return requestedRole, nil
}

func queryTargetUserPortalType(ctx context.Context, querier db.Querier, userID string) (access.PortalUserType, error) {
	var typeStr string
	if err := querier.QueryRow(ctx, "SELECT portal_type FROM users WHERE id = $1::uuid AND status <> 'deleted'", userID).Scan(&typeStr); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", apperr.NotFound("target user not found")
		}
		return "", apperr.Internal("vfs.queryTargetUserPortalType scan", err)
	}
	return access.PortalUserType(strings.TrimSpace(typeStr)), nil
}

func upsertSubjectGrantInTx(
	ctx context.Context,
	tx pgx.Tx,
	entryType string,
	entryID string,
	subjectType string,
	subjectID string,
	role access.ShareRole,
	grantedBy string,
) (AccessGrantRecord, error) {
	var rec AccessGrantRecord
	const sqlText = `
INSERT INTO access_grants (entry_type, entry_id, subject_type, subject_id, share_role, granted_by)
VALUES ($1, $2::uuid, $3, $4::uuid, $5, $6::uuid)
ON CONFLICT (entry_type, entry_id, subject_type, subject_id)
DO UPDATE SET share_role = EXCLUDED.share_role, granted_by = EXCLUDED.granted_by, updated_at = NOW()
RETURNING id::text, updated_at`
	rec = AccessGrantRecord{
		EntryType: entryType, EntryID: entryID, SubjectType: subjectType,
		SubjectID: subjectID, ShareRole: role, GrantedBy: grantedBy,
	}
	if err := tx.QueryRow(ctx, sqlText, entryType, entryID, subjectType, subjectID, string(role), grantedBy).Scan(
		&rec.ID, &rec.UpdatedAt,
	); err != nil {
		return AccessGrantRecord{}, apperr.Internal("vfs.upsertSubjectGrantInTx exec", err)
	}
	return rec, nil
}
