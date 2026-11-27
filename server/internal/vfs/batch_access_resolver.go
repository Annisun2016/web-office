package vfs

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

type cachedRoomSecurityMeta struct {
	ownerID        string
	roomType       access.RoomType
	roomRootType   string
	isDenyDownload bool
	hasWatermark   bool
	memberRole     access.ShareRole
	err            error
}

type cachedAncestryFlags struct {
	hasHidden    bool
	hasInProcess bool
	hasFormDone  bool
	err          error
}

type cachedTreeRole struct {
	role access.ShareRole
	err  error
}

type cachedLinkGrant struct {
	grantEntryType string
	grantEntryID   string
	role           access.ShareRole
	opts           LinkOptions
	runtimeErr     error
	runtimeChecked bool
	err            error
}

// batchAccessResolver 为单次目录列表/搜索/分区水合请求提供请求级预取与记忆化缓存，严格保持与单次 Resolve*Access 100% 一致的安全语义。
type batchAccessResolver struct {
	svc               *Service
	querier           db.Querier
	actor             AccessContext
	directFolderRoles map[string]access.ShareRole
	directFileRoles   map[string]access.ShareRole
	prefetchedFolders map[string]bool
	prefetchedFiles   map[string]bool
	roomMetaCache     map[string]cachedRoomSecurityMeta
	ancestryCache     map[string]cachedAncestryFlags
	personalTreeCache map[string]cachedTreeRole
	linkGrantCache    map[string]cachedLinkGrant
	extShareAllowed   *bool
	linkCoverCache    map[string]bool
	draftLinkSet      map[string]bool
	draftLinksLoaded  bool
	candidateFileIDs  []string
}

func newBatchAccessResolver(svc *Service, querier db.Querier, actor AccessContext) *batchAccessResolver {
	return &batchAccessResolver{
		svc:               svc,
		querier:           querier,
		actor:             actor,
		directFolderRoles: make(map[string]access.ShareRole),
		directFileRoles:   make(map[string]access.ShareRole),
		prefetchedFolders: make(map[string]bool),
		prefetchedFiles:   make(map[string]bool),
		roomMetaCache:     make(map[string]cachedRoomSecurityMeta),
		ancestryCache:     make(map[string]cachedAncestryFlags),
		personalTreeCache: make(map[string]cachedTreeRole),
		linkGrantCache:    make(map[string]cachedLinkGrant),
		linkCoverCache:    make(map[string]bool),
	}
}

const batchSubjectGrantsPrefetchSQL = `
SELECT ag.entry_id::text, ag.subject_type, ag.share_role
FROM access_grants ag
WHERE ag.entry_type = $1
  AND ag.entry_id = ANY($2::uuid[])
  AND ag.share_role <> 'none'
  AND (
      (ag.subject_type = 'user' AND ag.subject_id = $3::uuid)
      OR (ag.subject_type = 'group' AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $3::uuid
      ))
  )`

func (resolver *batchAccessResolver) prefetchFolderGrants(ctx context.Context, folders []FolderEntry) error {
	if !resolver.actor.IsAuthenticated || strings.TrimSpace(resolver.actor.UserID) == "" || len(folders) == 0 {
		return nil
	}
	targetIDs := collectDistinctGrantFolderIDs(folders, resolver.prefetchedFolders)
	if len(targetIDs) == 0 {
		return nil
	}
	roleMap, err := queryCombinedSubjectGrantsMap(ctx, resolver.querier, "folder", targetIDs, resolver.actor.UserID)
	if err != nil {
		return err
	}
	for _, idVal := range targetIDs {
		resolver.prefetchedFolders[idVal] = true
		if role, hasRole := roleMap[idVal]; hasRole {
			resolver.directFolderRoles[idVal] = role
		}
	}
	return nil
}

func collectDistinctGrantFolderIDs(folders []FolderEntry, seen map[string]bool) []string {
	targetIDs := make([]string, 0, len(folders)*2)
	localSeen := make(map[string]bool, len(folders)*2)
	for _, folder := range folders {
		for _, candidate := range []string{folder.ID, folder.RootRoomID} {
			if candidate != "" && isSyntacticUUID(candidate) && !seen[candidate] && !localSeen[candidate] {
				localSeen[candidate] = true
				targetIDs = append(targetIDs, candidate)
			}
		}
	}
	return targetIDs
}

func (resolver *batchAccessResolver) prefetchFileAndRoomGrants(ctx context.Context, files []FileEntry) error {
	if len(files) == 0 {
		return nil
	}
	personalFileIDs := make([]string, 0, len(files))
	roomIDs := make([]string, 0, 8)
	roomSeen := make(map[string]bool)
	allFileIDs := make([]string, 0, len(files))
	for _, file := range files {
		if isSyntacticUUID(file.ID) {
			allFileIDs = append(allFileIDs, file.ID)
		}
		if file.RootRoomID == "" && isSyntacticUUID(file.ID) && !resolver.prefetchedFiles[file.ID] {
			personalFileIDs = append(personalFileIDs, file.ID)
		}
		if file.RootRoomID != "" && isSyntacticUUID(file.RootRoomID) && !resolver.prefetchedFolders[file.RootRoomID] && !roomSeen[file.RootRoomID] {
			roomSeen[file.RootRoomID] = true
			roomIDs = append(roomIDs, file.RootRoomID)
		}
	}
	resolver.candidateFileIDs = allFileIDs
	if !resolver.actor.IsAuthenticated || strings.TrimSpace(resolver.actor.UserID) == "" {
		return nil
	}
	if err := resolver.loadBatchRolesIntoMap(ctx, "file", personalFileIDs, resolver.prefetchedFiles, resolver.directFileRoles); err != nil {
		return err
	}
	return resolver.loadBatchRolesIntoMap(ctx, "folder", roomIDs, resolver.prefetchedFolders, resolver.directFolderRoles)
}

func (resolver *batchAccessResolver) loadBatchRolesIntoMap(
	ctx context.Context,
	entryType string,
	targetIDs []string,
	markedSet map[string]bool,
	destMap map[string]access.ShareRole,
) error {
	if len(targetIDs) == 0 {
		return nil
	}
	roleMap, err := queryCombinedSubjectGrantsMap(ctx, resolver.querier, entryType, targetIDs, resolver.actor.UserID)
	if err != nil {
		return err
	}
	for _, idVal := range targetIDs {
		markedSet[idVal] = true
		if role, hasRole := roleMap[idVal]; hasRole {
			destMap[idVal] = role
		}
	}
	return nil
}

func queryCombinedSubjectGrantsMap(
	ctx context.Context,
	querier db.Querier,
	entryType string,
	entryIDs []string,
	userID string,
) (map[string]access.ShareRole, error) {
	rows, err := querier.Query(ctx, batchSubjectGrantsPrefetchSQL, entryType, entryIDs, userID)
	if err != nil {
		return nil, apperr.Internal("vfs.queryCombinedSubjectGrantsMap query", err)
	}
	defer rows.Close()

	type pairState struct {
		userRole  access.ShareRole
		groupRole access.ShareRole
	}
	states := make(map[string]*pairState)
	for rows.Next() {
		var entryID, subjType, roleStr string
		if scanErr := rows.Scan(&entryID, &subjType, &roleStr); scanErr != nil {
			return nil, apperr.Internal("vfs.queryCombinedSubjectGrantsMap scan", scanErr)
		}
		state, exists := states[entryID]
		if !exists {
			state = &pairState{userRole: access.ROLE_NONE, groupRole: access.ROLE_NONE}
			states[entryID] = state
		}
		applyTreeLevelGrantCandidate(subjType, access.ShareRole(roleStr), &state.userRole, &state.groupRole)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("vfs.queryCombinedSubjectGrantsMap rows", err)
	}
	combined := make(map[string]access.ShareRole, len(states))
	for entryID, state := range states {
		combined[entryID] = combineSameLevelSubjectGrants(state.userRole, state.groupRole)
	}
	return combined, nil
}

func (resolver *batchAccessResolver) resolveFolder(ctx context.Context, folder FolderEntry) (access.ShareRole, access.EntryCapabilities, error) {
	if folder.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(folder.OwnerID, resolver.actor)
	}
	lookupRoomID := folder.RootRoomID
	if lookupRoomID == "" && isRoomFolderType(folder.FolderType) {
		lookupRoomID = folder.ID
	}
	if lookupRoomID == "" {
		role, caps, err := resolver.resolvePersonalFolder(ctx, folder)
		if err == nil && folder.RootFolderType == "archive_root" {
			caps = enforceArchivedReadOnlyCaps(caps)
		}
		return role, caps, err
	}
	return resolver.resolveRoomFolder(ctx, lookupRoomID, folder)
}

func (resolver *batchAccessResolver) resolveRoomFolder(
	ctx context.Context,
	lookupRoomID string,
	folder FolderEntry,
) (access.ShareRole, access.EntryCapabilities, error) {
	roomMeta := resolver.getCachedRoomMeta(ctx, lookupRoomID)
	if roomMeta.err != nil {
		return access.ROLE_NONE, access.EntryCapabilities{}, roomMeta.err
	}
	if roomMeta.roomRootType == "trash_root" {
		return resolveTrashEntryAccess(folder.OwnerID, resolver.actor)
	}
	role, caps, err := resolver.evaluateVirtualRoomAccess(ctx, lookupRoomID, roomMeta, "folder", folder.ID, folder.ID)
	if err != nil || role == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	if folder.RootFolderType == "room_templates_root" || roomMeta.roomRootType == "room_templates_root" {
		caps = enforcePublicRoomTemplateCaps(roomMeta.ownerID, resolver.actor, caps)
	}
	if !caps.CanManageRoom {
		flags := resolver.getCachedAncestryFlags(ctx, folder.ID)
		if flags.err != nil || flags.hasHidden || flags.hasInProcess || flags.hasFormDone {
			return access.ROLE_NONE, access.EntryCapabilities{}, flags.err
		}
	}
	if folder.RootFolderType == "archive_root" || roomMeta.roomRootType == "archive_root" {
		caps = enforceArchivedReadOnlyCaps(caps)
	}
	return role, caps, nil
}

func (resolver *batchAccessResolver) resolveFile(ctx context.Context, file FileEntry) (access.ShareRole, access.EntryCapabilities, error) {
	if file.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(file.OwnerID, resolver.actor)
	}
	if file.RootRoomID == "" {
		role, caps, err := resolver.resolvePersonalFile(ctx, file)
		if err == nil && file.RootFolderType == "archive_root" {
			caps = enforceArchivedReadOnlyCaps(caps)
		}
		return role, caps, err
	}
	return resolver.resolveRoomFile(ctx, file)
}

func (resolver *batchAccessResolver) resolveRoomFile(ctx context.Context, file FileEntry) (access.ShareRole, access.EntryCapabilities, error) {
	roomMeta := resolver.getCachedRoomMeta(ctx, file.RootRoomID)
	if roomMeta.err != nil {
		return access.ROLE_NONE, access.EntryCapabilities{}, roomMeta.err
	}
	if roomMeta.roomRootType == "trash_root" {
		return resolveTrashEntryAccess(file.OwnerID, resolver.actor)
	}
	role, caps, err := resolver.evaluateVirtualRoomAccess(ctx, file.RootRoomID, roomMeta, "file", file.ID, file.FolderID)
	if err != nil || role == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	if file.RootFolderType == "room_templates_root" || roomMeta.roomRootType == "room_templates_root" {
		caps = enforcePublicRoomTemplateCaps(roomMeta.ownerID, resolver.actor, caps)
	}
	if isAllowed, guardErr := resolver.verifyNonManagerSpecialRoomFile(ctx, file, caps.CanManageRoom); guardErr != nil || !isAllowed {
		return access.ROLE_NONE, access.EntryCapabilities{}, guardErr
	}
	if file.RootFolderType == "archive_root" || roomMeta.roomRootType == "archive_root" {
		caps = enforceArchivedReadOnlyCaps(caps)
	}
	return role, caps, nil
}

func (resolver *batchAccessResolver) verifyNonManagerSpecialRoomFile(ctx context.Context, file FileEntry, canManageRoom bool) (bool, error) {
	if canManageRoom {
		return true, nil
	}
	flags := resolver.getCachedAncestryFlags(ctx, file.FolderID)
	if flags.err != nil || flags.hasHidden || flags.hasFormDone {
		return false, flags.err
	}
	if !flags.hasInProcess {
		return true, nil
	}
	if !resolver.actor.IsAuthenticated || strings.TrimSpace(resolver.actor.UserID) == "" {
		return false, nil
	}
	if file.OwnerID == resolver.actor.UserID {
		return true, nil
	}
	return resolver.isDraftLinkedToCurrentActor(ctx, file.ID)
}

func (resolver *batchAccessResolver) isDraftLinkedToCurrentActor(ctx context.Context, fileID string) (bool, error) {
	if !resolver.draftLinksLoaded {
		resolver.draftLinksLoaded = true
		resolver.draftLinkSet = make(map[string]bool)
		if len(resolver.candidateFileIDs) > 0 {
			linkedIDs, err := queryUUIDStringList(ctx, resolver.querier,
				"SELECT linked_file_id::text FROM file_links WHERE linked_file_id = ANY($1::uuid[]) AND linked_for_user_id = $2::uuid",
				resolver.candidateFileIDs, resolver.actor.UserID,
			)
			if err != nil {
				return false, err
			}
			for _, linkedID := range linkedIDs {
				resolver.draftLinkSet[linkedID] = true
			}
		} else {
			var isLinked bool
			const singleSQL = `SELECT EXISTS (SELECT 1 FROM file_links WHERE linked_file_id = $1::uuid AND linked_for_user_id = $2::uuid)`
			if err := resolver.querier.QueryRow(ctx, singleSQL, fileID, resolver.actor.UserID).Scan(&isLinked); err != nil {
				return false, apperr.Internal("vfs.batchAccessResolver check draft link", err)
			}
			return isLinked, nil
		}
	}
	return resolver.draftLinkSet[fileID], nil
}

func (resolver *batchAccessResolver) resolvePersonalFolder(ctx context.Context, folder FolderEntry) (access.ShareRole, access.EntryCapabilities, error) {
	if folder.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(folder.OwnerID, resolver.actor)
	}
	if folder.RootFolderType == "default_templates_root" {
		return resolveDefaultTemplateRootAccess(resolver.actor)
	}
	if resolver.actor.IsAuthenticated && resolver.actor.UserID == folder.OwnerID {
		return access.ROLE_ROOM_OWNER, access.EvaluateEntryCapabilities(resolver.actor.PortalType, "", access.ROLE_ROOM_OWNER, false, false), nil
	}
	if resolver.actor.IsAuthenticated && resolver.actor.UserID != "" {
		nearestRole, err := resolver.getCachedPersonalTreeRole(ctx, folder.ID)
		if err != nil {
			return access.ROLE_NONE, access.EntryCapabilities{}, err
		}
		if nearestRole == access.ROLE_RESTRICT {
			return access.ROLE_NONE, access.EntryCapabilities{}, nil
		}
		if nearestRole != access.ROLE_NONE {
			return nearestRole, access.EvaluateEntryCapabilities(resolver.actor.PortalType, "", nearestRole, false, false), nil
		}
	}
	linkRole, linkDeny, err := resolver.evaluateCachedLinkAccess(ctx, "folder", folder.ID, folder.ID, resolver.actor)
	if err != nil || linkRole == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	return linkRole, access.EvaluateEntryCapabilities(effectivePortalType(resolver.actor), "", linkRole, linkDeny, false), nil
}

func (resolver *batchAccessResolver) resolvePersonalFile(ctx context.Context, file FileEntry) (access.ShareRole, access.EntryCapabilities, error) {
	if file.RootFolderType == "trash_root" {
		return resolveTrashEntryAccess(file.OwnerID, resolver.actor)
	}
	if file.RootFolderType == "default_templates_root" {
		return resolveDefaultTemplateRootAccess(resolver.actor)
	}
	if resolver.actor.IsAuthenticated && resolver.actor.UserID == file.OwnerID {
		return access.ROLE_ROOM_OWNER, access.EvaluateEntryCapabilities(resolver.actor.PortalType, "", access.ROLE_ROOM_OWNER, false, false), nil
	}
	if resolver.actor.IsAuthenticated && resolver.actor.UserID != "" {
		role, err := resolver.resolveAuthenticatedPersonalFile(ctx, file.ID, file.FolderID)
		if err != nil {
			return access.ROLE_NONE, access.EntryCapabilities{}, err
		}
		if role == access.ROLE_RESTRICT {
			return access.ROLE_NONE, access.EntryCapabilities{}, nil
		}
		if role != access.ROLE_NONE {
			return role, access.EvaluateEntryCapabilities(resolver.actor.PortalType, "", role, false, false), nil
		}
	}
	linkRole, linkDeny, err := resolver.evaluateCachedLinkAccess(ctx, "file", file.ID, file.FolderID, resolver.actor)
	if err != nil || linkRole == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	return linkRole, access.EvaluateEntryCapabilities(effectivePortalType(resolver.actor), "", linkRole, linkDeny, false), nil
}

func (resolver *batchAccessResolver) resolveAuthenticatedPersonalFile(ctx context.Context, fileID string, folderID string) (access.ShareRole, error) {
	var fileLevelRole access.ShareRole
	if resolver.prefetchedFiles[fileID] {
		fileLevelRole = resolver.directFileRoles[fileID]
	} else {
		userRole, err := queryDirectUserGrant(ctx, resolver.querier, "file", fileID, resolver.actor.UserID)
		if err != nil {
			return access.ROLE_NONE, err
		}
		grpRole, grpErr := queryBestGroupGrantOnEntry(ctx, resolver.querier, "file", fileID, resolver.actor.UserID)
		if grpErr != nil {
			return access.ROLE_NONE, grpErr
		}
		fileLevelRole = combineSameLevelSubjectGrants(userRole, grpRole)
		resolver.prefetchedFiles[fileID] = true
		resolver.directFileRoles[fileID] = fileLevelRole
	}
	if fileLevelRole != access.ROLE_NONE {
		return fileLevelRole, nil
	}
	return resolver.getCachedPersonalTreeRole(ctx, folderID)
}

func (resolver *batchAccessResolver) getCachedPersonalTreeRole(ctx context.Context, folderID string) (access.ShareRole, error) {
	if cached, exists := resolver.personalTreeCache[folderID]; exists {
		return cached.role, cached.err
	}
	role, err := queryNearestPersonalTreeGrant(ctx, resolver.querier, folderID, resolver.actor.UserID)
	resolver.personalTreeCache[folderID] = cachedTreeRole{role: role, err: err}
	return role, err
}

func (resolver *batchAccessResolver) getCachedAncestryFlags(ctx context.Context, folderID string) cachedAncestryFlags {
	if cached, exists := resolver.ancestryCache[folderID]; exists {
		return cached
	}
	hasHidden, hasInProcess, hasFormDone, err := querySpecialRoomAncestryFlags(ctx, resolver.querier, folderID)
	item := cachedAncestryFlags{hasHidden: hasHidden, hasInProcess: hasInProcess, hasFormDone: hasFormDone, err: err}
	resolver.ancestryCache[folderID] = item
	return item
}

func (resolver *batchAccessResolver) getCachedRoomMeta(ctx context.Context, roomID string) cachedRoomSecurityMeta {
	if cached, exists := resolver.roomMetaCache[roomID]; exists {
		return cached
	}
	var ownerID, roomTypeStr, roomRootType string
	var isDenyDownload bool
	var wmRaw []byte
	const sqlText = `
SELECT f.owner_id::text, f.folder_type, f.root_folder_type, COALESCE(rs.is_deny_download, FALSE), rs.watermark_json
FROM folders f
LEFT JOIN room_settings rs ON rs.room_id = f.id
WHERE f.id = $1::uuid`
	if err := resolver.querier.QueryRow(ctx, sqlText, roomID).Scan(&ownerID, &roomTypeStr, &roomRootType, &isDenyDownload, &wmRaw); err != nil {
		mappedErr := apperr.Internal("vfs.batchAccessResolver load room meta", err)
		if errors.Is(err, pgx.ErrNoRows) {
			mappedErr = apperr.NotFound("room not found")
		}
		meta := cachedRoomSecurityMeta{err: mappedErr}
		resolver.roomMetaCache[roomID] = meta
		return meta
	}
	memberRole, roleErr := resolver.resolveRoomMemberRole(ctx, roomID, ownerID)
	meta := cachedRoomSecurityMeta{
		ownerID:        ownerID,
		roomType:       access.RoomType(roomTypeStr),
		roomRootType:   roomRootType,
		isDenyDownload: isDenyDownload,
		hasWatermark:   isWatermarkEnabledJSON(wmRaw),
		memberRole:     memberRole,
		err:            roleErr,
	}
	resolver.roomMetaCache[roomID] = meta
	return meta
}

func (resolver *batchAccessResolver) resolveRoomMemberRole(ctx context.Context, roomID string, roomOwnerID string) (access.ShareRole, error) {
	if !resolver.actor.IsAuthenticated || resolver.actor.UserID == "" {
		return access.ROLE_NONE, nil
	}
	if resolver.actor.UserID == roomOwnerID ||
		resolver.actor.PortalType == access.PORTAL_OWNER ||
		resolver.actor.PortalType == access.PORTAL_ADMIN {
		return access.ROLE_ROOM_OWNER, nil
	}
	if resolver.prefetchedFolders[roomID] {
		return resolver.directFolderRoles[roomID], nil
	}
	role, err := evaluateRoomMemberRole(ctx, resolver.querier, roomID, roomOwnerID, resolver.actor)
	if err == nil {
		resolver.prefetchedFolders[roomID] = true
		resolver.directFolderRoles[roomID] = role
	}
	return role, err
}

func (resolver *batchAccessResolver) evaluateVirtualRoomAccess(
	ctx context.Context,
	roomID string,
	roomMeta cachedRoomSecurityMeta,
	entryType string,
	entryID string,
	ancestorFolderID string,
) (access.ShareRole, access.EntryCapabilities, error) {
	if roomMeta.memberRole != access.ROLE_NONE && roomMeta.memberRole != access.ROLE_RESTRICT {
		normalized := access.NormalizeRoleForUserAndRoom(resolver.actor.PortalType, roomMeta.roomType, roomMeta.memberRole)
		caps := access.EvaluateEntryCapabilities(resolver.actor.PortalType, roomMeta.roomType, normalized, roomMeta.isDenyDownload, roomMeta.hasWatermark)
		return normalized, caps, nil
	}
	if roomMeta.memberRole == access.ROLE_RESTRICT {
		return access.ROLE_NONE, access.EntryCapabilities{}, nil
	}
	linkRole, linkDenyDownload, err := resolver.evaluateCachedLinkAccess(ctx, entryType, entryID, ancestorFolderID, resolver.actor)
	if err != nil || linkRole == access.ROLE_NONE {
		return access.ROLE_NONE, access.EntryCapabilities{}, err
	}
	effType := effectivePortalType(resolver.actor)
	normalized := access.NormalizeRoleForUserAndRoom(effType, roomMeta.roomType, linkRole)
	caps := access.EvaluateEntryCapabilities(effType, roomMeta.roomType, normalized, roomMeta.isDenyDownload || linkDenyDownload, roomMeta.hasWatermark)
	return normalized, caps, nil
}

func (resolver *batchAccessResolver) evaluateCachedLinkAccess(
	ctx context.Context,
	entryType string,
	entryID string,
	folderIDForAncestors string,
	linkActor AccessContext,
) (access.ShareRole, bool, error) {
	cleanToken := strings.TrimSpace(linkActor.LinkToken)
	if cleanToken == "" {
		return access.ROLE_NONE, false, nil
	}
	linkInfo := resolver.getCachedLinkGrant(ctx, cleanToken)
	if linkInfo.err != nil || linkInfo.role == access.ROLE_NONE {
		return access.ROLE_NONE, false, linkInfo.err
	}
	if !linkInfo.opts.IsInternal {
		isAllowed, extErr := resolver.isPortalExternalShareAllowed(ctx)
		if extErr != nil || !isAllowed {
			return access.ROLE_NONE, false, extErr
		}
	}
	isCovered, coverErr := resolver.isEntryCoveredByCachedLink(ctx, linkInfo.grantEntryType, linkInfo.grantEntryID, entryType, entryID, folderIDForAncestors)
	if coverErr != nil || !isCovered {
		return access.ROLE_NONE, false, coverErr
	}
	if err := resolver.validateCachedLinkRuntime(ctx, cleanToken, linkActor, linkInfo.opts); err != nil {
		return access.ROLE_NONE, false, err
	}
	return linkInfo.role, linkInfo.opts.IsDenyDownload, nil
}

func (resolver *batchAccessResolver) getCachedLinkGrant(ctx context.Context, cleanToken string) cachedLinkGrant {
	if cached, exists := resolver.linkGrantCache[cleanToken]; exists {
		return cached
	}
	grantType, grantID, rawRole, opts, err := loadLinkGrantByToken(ctx, resolver.querier, cleanToken)
	clamped := access.ClampExternalLinkShareRole(rawRole)
	info := cachedLinkGrant{
		grantEntryType: grantType,
		grantEntryID:   grantID,
		role:           clamped,
		opts:           opts,
		err:            err,
	}
	resolver.linkGrantCache[cleanToken] = info
	return info
}

func (resolver *batchAccessResolver) isPortalExternalShareAllowed(ctx context.Context) (bool, error) {
	if resolver.extShareAllowed != nil {
		return *resolver.extShareAllowed, nil
	}
	var isExtAllowed bool
	if err := resolver.querier.QueryRow(ctx, "SELECT allow_external_share FROM portal_settings WHERE singleton_id = 1").Scan(&isExtAllowed); err != nil {
		return false, apperr.Internal("vfs.batchAccessResolver external share setting", err)
	}
	resolver.extShareAllowed = &isExtAllowed
	return isExtAllowed, nil
}

func (resolver *batchAccessResolver) isEntryCoveredByCachedLink(
	ctx context.Context,
	grantType string,
	grantID string,
	targetType string,
	targetID string,
	folderIDForAncestors string,
) (bool, error) {
	if grantType == targetType && grantID == targetID {
		return true, nil
	}
	if grantType != "folder" || folderIDForAncestors == "" {
		return false, nil
	}
	cacheKey := grantID + "|" + folderIDForAncestors
	if covered, exists := resolver.linkCoverCache[cacheKey]; exists {
		return covered, nil
	}
	isDescendant, err := isEntryCoveredByLinkGrant(ctx, resolver.querier, grantType, grantID, targetType, targetID, folderIDForAncestors)
	if err == nil {
		resolver.linkCoverCache[cacheKey] = isDescendant
	}
	return isDescendant, err
}

func (resolver *batchAccessResolver) validateCachedLinkRuntime(
	ctx context.Context,
	cleanToken string,
	linkActor AccessContext,
	opts LinkOptions,
) error {
	if cleanToken == strings.TrimSpace(resolver.actor.LinkToken) {
		if cached, exists := resolver.linkGrantCache[cleanToken]; exists && cached.runtimeChecked {
			return cached.runtimeErr
		}
		runtimeErr := resolver.svc.validateLinkRuntimeConstraints(ctx, linkActor, opts)
		if cached, exists := resolver.linkGrantCache[cleanToken]; exists {
			cached.runtimeChecked = true
			cached.runtimeErr = runtimeErr
			resolver.linkGrantCache[cleanToken] = cached
		}
		return runtimeErr
	}
	return resolver.svc.validateLinkRuntimeConstraints(ctx, linkActor, opts)
}

func marshalJSONRawSafe(raw []byte, dest any) error {
	if len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, dest)
}
