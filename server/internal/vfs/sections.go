package vfs

import (
	"context"
	"strings"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/db"
)

// ListFolderContents 打开任意指定目录或房间，校验读取权限并返回面包屑及经过双轨 ACL 过滤的子项。
func (svc *Service) ListFolderContents(ctx context.Context, actor AccessContext, folderID string) (FolderListing, error) {
	folder, err := loadFolderByID(ctx, svc.pool, folderID, actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	role, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, folder, actor)
	if err != nil || !caps.CanRead {
		return FolderListing{}, apperr.Forbidden("insufficient permissions to open folder")
	}
	folder.EffectiveRole = role
	folder.Capabilities = caps

	crumbs, err := queryBreadcrumbs(ctx, svc.pool, folder.ID)
	if err != nil {
		return FolderListing{}, err
	}
	svc.hydrateBreadcrumbsCapabilities(ctx, crumbs, actor)
	subFolders, err := svc.loadReadableChildFolders(ctx, svc.pool, folder.ID, actor)
	if err != nil {
		return FolderListing{}, err
	}
	subFiles, err := svc.loadReadableChildFiles(ctx, svc.pool, folder.ID, actor)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{
		CurrentFolder: &folder,
		Breadcrumbs:   crumbs,
		Folders:       subFolders,
		Files:         subFiles,
	}, nil
}

// QuerySection 实现协作文档空间的十大逻辑与物理分离视图分区查询引擎。
func (svc *Service) QuerySection(ctx context.Context, actor AccessContext, sectionName string) (FolderListing, error) {
	normalized := strings.ToLower(strings.TrimSpace(sectionName))
	switch normalized {
	case "my", "@my":
		return svc.queryPersonalRootSection(ctx, actor, "files/my/")
	case "trash", "@trash":
		return svc.queryPersonalRootSection(ctx, actor, "files/trash/")
	case "defaulttemplates", "@defaulttemplates":
		return svc.queryGlobalBunchSection(ctx, actor, "files/defaulttemplates/")
	case "share", "@share":
		return svc.querySharedWithMeSection(ctx, actor)
	case "recent", "@recent":
		return svc.queryRecentSection(ctx, actor)
	case "favorites", "@favorites":
		return svc.queryFavoritesSection(ctx, actor)
	case "templates", "@templates":
		return svc.queryPersonalTemplatesSection(ctx, actor)
	case "rooms", "@rooms":
		return svc.queryRoomsPartition(ctx, actor, "files/virtualrooms/", "standard")
	case "roomtemplates", "@roomtemplates":
		return svc.queryRoomsPartition(ctx, actor, "files/roomtemplates/", "all")
	case "formtemplates", "@formtemplates":
		return svc.queryRoomsPartition(ctx, actor, "files/roomtemplates/", "forms")
	case "archive", "@archive":
		return svc.queryRoomsPartition(ctx, actor, "files/archive/", "all")
	case "forms", "@forms":
		return svc.queryRoomsPartition(ctx, actor, "files/virtualrooms/", "forms")
	case "aiagents", "@aiagents":
		return svc.queryRoomsPartition(ctx, actor, "files/aiagents/", "ai")
	default:
		return FolderListing{}, apperr.BadRequest("unknown workspace section: " + sectionName)
	}
}

func (svc *Service) queryPersonalRootSection(ctx context.Context, actor AccessContext, prefix string) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	if !access.HasPersonalStorage(actor.PortalType) {
		return FolderListing{}, apperr.Forbidden("guest accounts do not have personal or trash storage")
	}
	rootID, err := queryBunchFolderID(ctx, svc.pool, prefix+actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	return svc.ListFolderContents(ctx, actor, rootID)
}

func (svc *Service) queryGlobalBunchSection(ctx context.Context, actor AccessContext, bunchKey string) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	rootID, err := queryBunchFolderID(ctx, svc.pool, bunchKey)
	if err != nil {
		return FolderListing{}, err
	}
	return svc.ListFolderContents(ctx, actor, rootID)
}

// querySharedWithMeSection 对标 DocSpace @share 法则：
// 1. 仅返回他人个人分区（user_root）中授权给当前用户或所属群组可读的条目（严格排除房间）；
// 2. 平铺展示时折叠其任意上级父目录也已在共享集合中的子目录与子文件，消除重复平铺。
func (svc *Service) querySharedWithMeSection(ctx context.Context, actor AccessContext) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	candidateFolders, err := svc.findExplicitlySharedPersonalFolders(ctx, actor)
	if err != nil {
		return FolderListing{}, err
	}
	sharedFolderSet := make(map[string]bool, len(candidateFolders))
	for _, item := range candidateFolders {
		sharedFolderSet[item.ID] = true
	}
	collapsedFolders, err := collapseNestedSharedFolders(ctx, svc.pool, candidateFolders, sharedFolderSet)
	if err != nil {
		return FolderListing{}, err
	}
	collapsedFiles, err := svc.findCollapsedSharedPersonalFiles(ctx, actor, sharedFolderSet)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: collapsedFolders, Files: collapsedFiles}, nil
}

func (svc *Service) findExplicitlySharedPersonalFolders(ctx context.Context, actor AccessContext) ([]FolderEntry, error) {
	const sqlText = `
SELECT DISTINCT f.id::text
FROM folders f
JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = f.id
WHERE f.root_folder_type = 'user_root' AND f.owner_id <> $1::uuid
  AND ag.share_role NOT IN ('none', 'restrict')
  AND (
      (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
      OR (ag.subject_type = 'group' AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
      ))
  )`
	ids, err := queryUUIDStringList(ctx, svc.pool, sqlText, actor.UserID)
	if err != nil {
		return nil, err
	}
	return svc.hydrateReadableFoldersByIDs(ctx, ids, actor)
}

func collapseNestedSharedFolders(
	ctx context.Context,
	querier db.Querier,
	folders []FolderEntry,
	sharedSet map[string]bool,
) ([]FolderEntry, error) {
	if len(folders) == 0 || len(sharedSet) == 0 {
		return folders, nil
	}
	targetIDs := make([]string, 0, len(folders))
	for _, folder := range folders {
		if isSyntacticUUID(folder.ID) {
			targetIDs = append(targetIDs, folder.ID)
		}
	}
	nestedSet, err := queryFoldersWithAncestorInSet(ctx, querier, targetIDs, mapKeysToUUIDSlice(sharedSet), true)
	if err != nil {
		return nil, err
	}
	collapsed := make([]FolderEntry, 0, len(folders))
	for _, folder := range folders {
		if !nestedSet[folder.ID] {
			collapsed = append(collapsed, folder)
		}
	}
	return collapsed, nil
}

func (svc *Service) findCollapsedSharedPersonalFiles(
	ctx context.Context,
	actor AccessContext,
	sharedFolderSet map[string]bool,
) ([]FileEntry, error) {
	const sqlText = `
SELECT DISTINCT fl.id::text
FROM files fl
JOIN access_grants ag ON ag.entry_type = 'file' AND ag.entry_id = fl.id
WHERE fl.root_folder_type = 'user_root' AND fl.owner_id <> $1::uuid
  AND ag.share_role NOT IN ('none', 'restrict')
  AND (
      (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
      OR (ag.subject_type = 'group' AND EXISTS (
          SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
      ))
  )`
	ids, err := queryUUIDStringList(ctx, svc.pool, sqlText, actor.UserID)
	if err != nil {
		return nil, err
	}
	files, err := svc.hydrateReadableFilesByIDs(ctx, ids, actor)
	if err != nil || len(files) == 0 || len(sharedFolderSet) == 0 {
		return files, err
	}
	parentIDs := collectUniqueParentFolderIDs(files)
	coveredParents, err := queryFoldersWithAncestorInSet(ctx, svc.pool, parentIDs, mapKeysToUUIDSlice(sharedFolderSet), false)
	if err != nil {
		return nil, err
	}
	collapsed := make([]FileEntry, 0, len(files))
	for _, file := range files {
		if !coveredParents[file.FolderID] {
			collapsed = append(collapsed, file)
		}
	}
	return collapsed, nil
}

func collectUniqueParentFolderIDs(files []FileEntry) []string {
	seen := make(map[string]bool, len(files))
	out := make([]string, 0, len(files))
	for _, file := range files {
		if isSyntacticUUID(file.FolderID) && !seen[file.FolderID] {
			seen[file.FolderID] = true
			out = append(out, file.FolderID)
		}
	}
	return out
}

func mapKeysToUUIDSlice(sourceMap map[string]bool) []string {
	out := make([]string, 0, len(sourceMap))
	for key, isPresent := range sourceMap {
		if isPresent && isSyntacticUUID(key) {
			out = append(out, key)
		}
	}
	return out
}

func queryFoldersWithAncestorInSet(
	ctx context.Context,
	querier db.Querier,
	targetFolderIDs []string,
	ancestorSetIDs []string,
	excludeSelf bool,
) (map[string]bool, error) {
	matched := make(map[string]bool)
	if len(targetFolderIDs) == 0 || len(ancestorSetIDs) == 0 {
		return matched, nil
	}
	minLevel := 0
	if excludeSelf {
		minLevel = 1
	}
	const batchTreeSQL = `
SELECT DISTINCT ft.folder_id::text
FROM folder_tree ft
WHERE ft.folder_id = ANY($1::uuid[])
  AND ft.parent_id = ANY($2::uuid[])
  AND ft.level >= $3`
	matchedList, err := queryUUIDStringList(ctx, querier, batchTreeSQL, targetFolderIDs, ancestorSetIDs, minLevel)
	if err != nil {
		return nil, err
	}
	for _, folderID := range matchedList {
		matched[folderID] = true
	}
	return matched, nil
}

func hasAncestorInSharedSet(
	ctx context.Context,
	querier db.Querier,
	folderID string,
	sharedSet map[string]bool,
	excludeSelf bool,
) (bool, error) {
	if len(sharedSet) == 0 {
		return false, nil
	}
	minLevel := 0
	if excludeSelf {
		minLevel = 1
	}
	rows, err := querier.Query(ctx,
		"SELECT parent_id::text FROM folder_tree WHERE folder_id = $1::uuid AND level >= $2",
		folderID, minLevel,
	)
	if err != nil {
		return false, apperr.Internal("vfs.hasAncestorInSharedSet query", err)
	}
	defer rows.Close()
	for rows.Next() {
		var ancID string
		if err := rows.Scan(&ancID); err != nil {
			return false, apperr.Internal("vfs.hasAncestorInSharedSet scan", err)
		}
		if sharedSet[ancID] {
			return true, nil
		}
	}
	return false, rows.Err()
}

const queryRecentSectionSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN files fl ON fl.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type IN ('recent', 'recent_by_link')
  AND tl.entry_type = 'file'
  AND fl.root_folder_type <> 'trash_root'
GROUP BY tl.entry_id
ORDER BY MAX(tl.created_at) DESC
LIMIT 100`

func (svc *Service) queryRecentSection(ctx context.Context, actor AccessContext) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, queryRecentSectionSQL, actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	files, err := svc.hydrateReadableFilesRecentAware(ctx, fileIDs, actor)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: []FolderEntry{}, Files: files}, nil
}

func (svc *Service) hydrateBreadcrumbsCapabilities(ctx context.Context, crumbs []BreadcrumbNode, actor AccessContext) {
	if len(crumbs) == 0 {
		return
	}
	crumbIDs := make([]string, 0, len(crumbs))
	for idx := range crumbs {
		crumbIDs = append(crumbIDs, crumbs[idx].ID)
	}
	loadedFolders, err := loadFoldersByIDsOrdered(ctx, svc.pool, crumbIDs, actor.UserID)
	if err != nil || len(loadedFolders) == 0 {
		return
	}
	folderMap := make(map[string]FolderEntry, len(loadedFolders))
	for _, item := range loadedFolders {
		folderMap[item.ID] = item
	}
	resolver := newBatchAccessResolver(svc, svc.pool, actor)
	if prefErr := resolver.prefetchFolderGrants(ctx, loadedFolders); prefErr != nil {
		return
	}
	for idx := range crumbs {
		crumbFolder, exists := folderMap[crumbs[idx].ID]
		if !exists {
			continue
		}
		if _, caps, accErr := resolver.resolveFolder(ctx, crumbFolder); accErr == nil {
			crumbs[idx].CanCreateContent = caps.CanCreateContent
		}
	}
}

func (svc *Service) hydrateReadableFilesRecentAware(ctx context.Context, fileIDs []string, actor AccessContext) ([]FileEntry, error) {
	loadedFiles, err := loadFilesByIDsOrdered(ctx, svc.pool, fileIDs, actor.UserID)
	if err != nil {
		return nil, err
	}
	resolver := newBatchAccessResolver(svc, svc.pool, actor)
	if prefErr := resolver.prefetchFileAndRoomGrants(ctx, loadedFiles); prefErr != nil {
		return nil, prefErr
	}
	files := make([]FileEntry, 0, len(loadedFiles))
	for _, file := range loadedFiles {
		if file.RootFolderType == "trash_root" {
			continue
		}
		if role, caps, accErr := resolver.resolveFile(ctx, file); accErr == nil && caps.CanRead {
			file.EffectiveRole = role
			file.Capabilities = caps
			files = append(files, file)
			continue
		}
		if hydrated, isVisible := svc.hydrateSingleRecentFile(ctx, file, actor); isVisible {
			files = append(files, hydrated)
		}
	}
	return files, nil
}

func (svc *Service) hydrateSingleRecentFile(ctx context.Context, file FileEntry, actor AccessContext) (FileEntry, bool) {
	effActor, role, caps, err := svc.resolveFileAccessWithRecentFallback(ctx, file, actor)
	if err == nil && caps.CanRead {
		file.EffectiveRole = role
		file.Capabilities = caps
		if strings.TrimSpace(actor.LinkToken) == "" && strings.TrimSpace(effActor.LinkToken) != "" {
			file.ShareLinkToken = effActor.LinkToken
		}
		return file, true
	}
	if isLinkPasswordRequiredError(err) && strings.TrimSpace(actor.LinkToken) == "" {
		return svc.hydratePasswordProtectedRecentLinkFile(ctx, file, actor)
	}
	return FileEntry{}, false
}

func (svc *Service) hydratePasswordProtectedRecentLinkFile(ctx context.Context, file FileEntry, actor AccessContext) (FileEntry, bool) {
	savedToken, tagErr := querySystemTagNameValue(ctx, svc.pool, actor.UserID, "recent_by_link", "file", file.ID)
	if tagErr != nil || savedToken == "" {
		return FileEntry{}, false
	}
	_, _, rawLinkRole, opts, loadErr := loadLinkGrantByToken(ctx, svc.pool, savedToken)
	clampedRole := access.ClampExternalLinkShareRole(rawLinkRole)
	if loadErr != nil || clampedRole == access.ROLE_NONE || opts.PasswordHash == "" {
		return FileEntry{}, false
	}
	isDenyDownload := opts.IsDenyDownload
	hasWatermark := false
	isArchived := file.RootFolderType == "archive_root"
	if file.RootRoomID != "" {
		if allowed, guardErr := verifyNonManagerSpecialRoomFileAccess(ctx, svc.pool, file, actor, false); guardErr != nil || !allowed {
			return FileEntry{}, false
		}
		_, roomRootType, roomDeny, roomWm, flagErr := loadRoomSecurityFlagsWithRootType(ctx, svc.pool, file.RootRoomID, file.RootRoomType)
		if flagErr != nil || roomRootType == "trash_root" {
			return FileEntry{}, false
		}
		isDenyDownload = isDenyDownload || roomDeny
		hasWatermark = roomWm
		isArchived = isArchived || roomRootType == "archive_root"
	}
	normalized := access.NormalizeRoleForUserAndRoom(effectivePortalType(actor), access.RoomType(file.RootRoomType), clampedRole)
	caps := access.EvaluateEntryCapabilities(effectivePortalType(actor), access.RoomType(file.RootRoomType), normalized, isDenyDownload, hasWatermark)
	if isArchived {
		caps = enforceArchivedReadOnlyCaps(caps)
	}
	file.ShareLinkToken = savedToken
	file.ShareRequiresPassword = true
	file.EffectiveRole = normalized
	file.Capabilities = caps
	return file, caps.CanRead
}

const queryFavoriteFoldersSectionSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN folders fd ON fd.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type = 'favorite'
  AND tl.entry_type = 'folder'
  AND fd.root_folder_type <> 'trash_root'
ORDER BY tl.created_at DESC
LIMIT 1000`

const queryFavoriteFilesSectionSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN files fl ON fl.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type = 'favorite'
  AND tl.entry_type = 'file'
  AND fl.root_folder_type <> 'trash_root'
ORDER BY tl.created_at DESC
LIMIT 1000`

const queryPersonalTemplatesSectionSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN files fl ON fl.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type = 'template'
  AND tl.entry_type = 'file'
  AND fl.root_folder_type <> 'trash_root'
ORDER BY tl.created_at DESC
LIMIT 1000`

func (svc *Service) queryFavoritesSection(ctx context.Context, actor AccessContext) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	folderIDs, err := queryUUIDStringList(ctx, svc.pool, queryFavoriteFoldersSectionSQL, actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, queryFavoriteFilesSectionSQL, actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	folders, err := svc.hydrateReadableFoldersExcludingTrash(ctx, folderIDs, actor)
	if err != nil {
		return FolderListing{}, err
	}
	files, err := svc.hydrateReadableFilesExcludingTrash(ctx, fileIDs, actor)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: folders, Files: files}, nil
}

func (svc *Service) queryPersonalTemplatesSection(ctx context.Context, actor AccessContext) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, queryPersonalTemplatesSectionSQL, actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	files, err := svc.hydrateReadableFilesExcludingTrash(ctx, fileIDs, actor)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: []FolderEntry{}, Files: files}, nil
}

func (svc *Service) queryRoomsPartition(
	ctx context.Context,
	actor AccessContext,
	bunchKey string,
	filterMode string,
) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	rootID, err := queryBunchFolderID(ctx, svc.pool, bunchKey)
	if err != nil {
		return FolderListing{}, err
	}
	allRooms, err := svc.loadReadableChildFolders(ctx, svc.pool, rootID, actor)
	if err != nil {
		return FolderListing{}, err
	}
	pinned := make([]FolderEntry, 0, len(allRooms))
	normal := make([]FolderEntry, 0, len(allRooms))
	for _, room := range allRooms {
		if !matchesRoomPartitionFilter(room.FolderType, filterMode) {
			continue
		}
		if room.IsPinned {
			pinned = append(pinned, room)
		} else {
			normal = append(normal, room)
		}
	}
	filtered := append(pinned, normal...)
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: filtered, Files: []FileEntry{}}, nil
}

func matchesRoomPartitionFilter(folderType string, filterMode string) bool {
	switch filterMode {
	case "forms":
		return folderType == string(access.ROOM_FILLING_FORMS)
	case "ai":
		return folderType == string(access.ROOM_AI)
	case "standard":
		return isRoomFolderType(folderType) &&
			folderType != string(access.ROOM_FILLING_FORMS) &&
			folderType != string(access.ROOM_AI)
	default:
		return isRoomFolderType(folderType)
	}
}

func (svc *Service) loadReadableChildFolders(ctx context.Context, querier db.Querier, parentID string, actor AccessContext) ([]FolderEntry, error) {
	const sqlText = `
SELECT f.id::text FROM folders f
LEFT JOIN files_order fo ON fo.parent_folder_id = f.parent_id AND fo.entry_type = 'folder' AND fo.entry_id = f.id
WHERE f.parent_id = $1::uuid
ORDER BY COALESCE(fo.sort_order, 999999) ASC, LOWER(f.title) ASC`
	ids, err := queryUUIDStringList(ctx, querier, sqlText, parentID)
	if err != nil {
		return nil, err
	}
	allVisible, err := svc.hydrateReadableFoldersByIDs(ctx, ids, actor)
	if err != nil {
		return nil, err
	}
	filtered := make([]FolderEntry, 0, len(allVisible))
	for _, item := range allVisible {
		isRestrictedWorkflowFolder := item.FolderType == "in_process_form_folder" ||
			item.FolderType == "form_done_folder" ||
			item.FolderType == "ai_hidden"
		if isRestrictedWorkflowFolder && !item.Capabilities.CanManageRoom {
			continue
		}
		filtered = append(filtered, item)
	}
	return filtered, nil
}

func (svc *Service) loadReadableChildFiles(ctx context.Context, querier db.Querier, folderID string, actor AccessContext) ([]FileEntry, error) {
	const sqlText = `
SELECT fl.id::text FROM files fl
LEFT JOIN files_order fo ON fo.parent_folder_id = fl.folder_id AND fo.entry_type = 'file' AND fo.entry_id = fl.id
WHERE fl.folder_id = $1::uuid
ORDER BY COALESCE(fo.sort_order, 999999) ASC, LOWER(fl.title) ASC`
	ids, err := queryUUIDStringList(ctx, querier, sqlText, folderID)
	if err != nil {
		return nil, err
	}
	files, err := svc.hydrateReadableFilesByIDs(ctx, ids, actor)
	if err != nil {
		return nil, err
	}
	return filterFormRoomFilesForFiller(ctx, querier, folderID, files)
}

func filterFormRoomFilesForFiller(ctx context.Context, querier db.Querier, folderID string, files []FileEntry) ([]FileEntry, error) {
	if len(files) == 0 {
		return files, nil
	}
	var folderType string
	if err := querier.QueryRow(ctx, "SELECT folder_type FROM folders WHERE id = $1::uuid", folderID).Scan(&folderType); err != nil {
		return files, nil
	}
	if folderType != string(access.ROOM_FILLING_FORMS) {
		return files, nil
	}
	filtered := make([]FileEntry, 0, len(files))
	for _, item := range files {
		if item.Capabilities.CanManageRoom || item.Capabilities.CanCreateContent || item.IsFormFillingStarted {
			filtered = append(filtered, item)
		}
	}
	return filtered, nil
}

func (svc *Service) hydrateReadableFoldersByIDs(ctx context.Context, ids []string, actor AccessContext) ([]FolderEntry, error) {
	return svc.hydrateReadableFoldersInternal(ctx, ids, actor, false)
}

func (svc *Service) hydrateReadableFoldersExcludingTrash(ctx context.Context, ids []string, actor AccessContext) ([]FolderEntry, error) {
	return svc.hydrateReadableFoldersInternal(ctx, ids, actor, true)
}

func (svc *Service) hydrateReadableFoldersInternal(
	ctx context.Context,
	ids []string,
	actor AccessContext,
	excludeTrash bool,
) ([]FolderEntry, error) {
	if len(ids) == 0 {
		return []FolderEntry{}, nil
	}
	loadedFolders, err := loadFoldersByIDsOrdered(ctx, svc.pool, ids, actor.UserID)
	if err != nil {
		return nil, err
	}
	resolver := newBatchAccessResolver(svc, svc.pool, actor)
	if prefErr := resolver.prefetchFolderGrants(ctx, loadedFolders); prefErr != nil {
		return nil, prefErr
	}
	out := make([]FolderEntry, 0, len(loadedFolders))
	for _, folder := range loadedFolders {
		if excludeTrash && folder.RootFolderType == "trash_root" {
			continue
		}
		role, caps, accErr := resolver.resolveFolder(ctx, folder)
		if accErr == nil && caps.CanRead {
			folder.EffectiveRole = role
			folder.Capabilities = caps
			out = append(out, folder)
		}
	}
	return out, nil
}

func (svc *Service) hydrateReadableFilesByIDs(ctx context.Context, ids []string, actor AccessContext) ([]FileEntry, error) {
	return svc.hydrateReadableFilesInternal(ctx, ids, actor, false)
}

func (svc *Service) hydrateReadableFilesExcludingTrash(ctx context.Context, ids []string, actor AccessContext) ([]FileEntry, error) {
	return svc.hydrateReadableFilesInternal(ctx, ids, actor, true)
}

func (svc *Service) hydrateReadableFilesInternal(
	ctx context.Context,
	ids []string,
	actor AccessContext,
	excludeTrash bool,
) ([]FileEntry, error) {
	if len(ids) == 0 {
		return []FileEntry{}, nil
	}
	loadedFiles, err := loadFilesByIDsOrdered(ctx, svc.pool, ids, actor.UserID)
	if err != nil {
		return nil, err
	}
	resolver := newBatchAccessResolver(svc, svc.pool, actor)
	if prefErr := resolver.prefetchFileAndRoomGrants(ctx, loadedFiles); prefErr != nil {
		return nil, prefErr
	}
	out := make([]FileEntry, 0, len(loadedFiles))
	for _, file := range loadedFiles {
		if excludeTrash && file.RootFolderType == "trash_root" {
			continue
		}
		role, caps, accErr := resolver.resolveFile(ctx, file)
		if accErr == nil && caps.CanRead {
			file.EffectiveRole = role
			file.Capabilities = caps
			out = append(out, file)
		}
	}
	return out, nil
}

func queryUUIDStringList(ctx context.Context, querier db.Querier, sqlText string, args ...any) ([]string, error) {
	rows, err := querier.Query(ctx, sqlText, args...)
	if err != nil {
		return nil, apperr.Internal("vfs.queryUUIDStringList query", err)
	}
	defer rows.Close()

	list := make([]string, 0)
	for rows.Next() {
		var item string
		if err := rows.Scan(&item); err != nil {
			return nil, apperr.Internal("vfs.queryUUIDStringList scan", err)
		}
		list = append(list, item)
	}
	return list, rows.Err()
}
