package vfs

import (
	"context"
	"strings"
	"unicode/utf8"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
)

const (
	MAX_SEARCH_CANDIDATES  = 200
	MAX_SEARCH_QUERY_RUNES = 256
)

// SearchEntries 在指定目录闭包树或工作区分区内按名称递归检索可读的子文件夹与文件。
func (svc *Service) SearchEntries(
	ctx context.Context,
	actor AccessContext,
	rawQuery string,
	folderID string,
	section string,
) (FolderListing, error) {
	cleanQuery := strings.TrimSpace(rawQuery)
	if utf8.RuneCountInString(cleanQuery) > MAX_SEARCH_QUERY_RUNES {
		return FolderListing{}, apperr.BadRequest("search query must not exceed 256 characters")
	}
	cleanFolderID := strings.TrimSpace(folderID)
	cleanSection := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(section), "@"))
	if cleanQuery == "" {
		if cleanFolderID != "" {
			return svc.ListFolderContents(ctx, actor, cleanFolderID)
		}
		if cleanSection != "" {
			return svc.QuerySection(ctx, actor, cleanSection)
		}
		return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: []FolderEntry{}, Files: []FileEntry{}}, nil
	}
	likePattern := "%" + escapeILIKEPattern(cleanQuery) + "%"
	var listing FolderListing
	var err error
	if cleanFolderID != "" {
		listing, err = svc.searchUnderFolderTree(ctx, actor, cleanFolderID, likePattern)
	} else {
		listing, err = svc.searchInWorkspaceSection(ctx, actor, cleanSection, cleanQuery, likePattern)
	}
	if err != nil {
		return FolderListing{}, err
	}
	svc.populateSearchLocationPaths(ctx, &listing)
	return listing, nil
}

func escapeILIKEPattern(raw string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(raw)
}

func (svc *Service) searchUnderFolderTree(
	ctx context.Context,
	actor AccessContext,
	folderID string,
	likePattern string,
) (FolderListing, error) {
	rootFolder, err := loadFolderByID(ctx, svc.pool, folderID, actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	role, caps, err := svc.ResolveFolderAccess(ctx, svc.pool, rootFolder, actor)
	if err != nil || !caps.CanRead {
		return FolderListing{}, apperr.Forbidden("insufficient permissions to search folder")
	}
	rootFolder.EffectiveRole = role
	rootFolder.Capabilities = caps
	crumbs, err := queryBreadcrumbs(ctx, svc.pool, rootFolder.ID)
	if err != nil {
		return FolderListing{}, err
	}
	svc.hydrateBreadcrumbsCapabilities(ctx, crumbs, actor)
	excludeTrash := rootFolder.RootFolderType != "trash_root"
	folders, err := svc.queryAndFilterDescendantFolders(ctx, actor, rootFolder.ID, likePattern, excludeTrash, caps.CanManageRoom)
	if err != nil {
		return FolderListing{}, err
	}
	files, err := svc.queryAndFilterDescendantFiles(ctx, actor, rootFolder.ID, likePattern, excludeTrash, caps.CanManageRoom)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{CurrentFolder: &rootFolder, Breadcrumbs: crumbs, Folders: folders, Files: files}, nil
}

func (svc *Service) queryAndFilterDescendantFolders(
	ctx context.Context,
	actor AccessContext,
	ancestorID string,
	likePattern string,
	excludeTrash bool,
	canManageRoom bool,
) ([]FolderEntry, error) {
	const sqlText = `
SELECT f.id::text
FROM folder_tree ft
JOIN folders f ON f.id = ft.folder_id
WHERE ft.parent_id = $1::uuid AND ft.level >= 1
  AND ($3 = FALSE OR f.root_folder_type <> 'trash_root')
  AND f.folder_type NOT IN ('ai_hidden', 'in_process_form_folder')
  AND ($5 = TRUE OR (
      f.folder_type <> 'form_done_folder'
      AND NOT EXISTS (
          SELECT 1 FROM folder_tree dft
          JOIN folders dfd ON dfd.id = dft.parent_id
          WHERE dft.folder_id = f.id AND dfd.folder_type = 'form_done_folder'
      )
  ))
  AND f.title ILIKE $2 ESCAPE '\'
ORDER BY LOWER(f.title) ASC
LIMIT $4`
	ids, err := queryUUIDStringList(ctx, svc.pool, sqlText, ancestorID, likePattern, excludeTrash, MAX_SEARCH_CANDIDATES, canManageRoom)
	if err != nil {
		return nil, err
	}
	return svc.hydrateReadableFoldersInternal(ctx, ids, actor, excludeTrash)
}

func (svc *Service) queryAndFilterDescendantFiles(
	ctx context.Context,
	actor AccessContext,
	ancestorID string,
	likePattern string,
	excludeTrash bool,
	canManageRoom bool,
) ([]FileEntry, error) {
	const sqlText = `
SELECT fl.id::text
FROM folder_tree ft
JOIN folders f ON f.id = ft.folder_id
JOIN files fl ON fl.folder_id = f.id
WHERE ft.parent_id = $1::uuid
  AND ($3 = FALSE OR fl.root_folder_type <> 'trash_root')
  AND f.folder_type NOT IN ('ai_hidden', 'in_process_form_folder')
  AND ($5 = TRUE OR (
      f.folder_type <> 'form_done_folder'
      AND NOT EXISTS (
          SELECT 1 FROM folder_tree dft
          JOIN folders dfd ON dfd.id = dft.parent_id
          WHERE dft.folder_id = f.id AND dfd.folder_type = 'form_done_folder'
      )
  ))
  AND fl.title ILIKE $2 ESCAPE '\'
ORDER BY fl.updated_at DESC
LIMIT $4`
	ids, err := queryUUIDStringList(ctx, svc.pool, sqlText, ancestorID, likePattern, excludeTrash, MAX_SEARCH_CANDIDATES, canManageRoom)
	if err != nil {
		return nil, err
	}
	rawFiles, err := svc.hydrateReadableFilesInternal(ctx, ids, actor, excludeTrash)
	if err != nil {
		return nil, err
	}
	return filterSearchFilesForFormFiller(rawFiles), nil
}

func (svc *Service) searchInWorkspaceSection(
	ctx context.Context,
	actor AccessContext,
	cleanSection string,
	cleanQuery string,
	likePattern string,
) (FolderListing, error) {
	if !actor.IsAuthenticated {
		return FolderListing{}, apperr.Unauthorized("authentication required")
	}
	switch cleanSection {
	case "my":
		return svc.searchPersonalBunchTree(ctx, actor, "files/my/", likePattern)
	case "trash":
		return svc.searchPersonalBunchTree(ctx, actor, "files/trash/", likePattern)
	case "favorites":
		return svc.searchFavoritesByTitle(ctx, actor, likePattern)
	case "templates":
		return svc.searchPersonalTemplatesByTitle(ctx, actor, likePattern)
	case "recent":
		return svc.filterSectionListingByTitle(ctx, actor, cleanSection, cleanQuery)
	case "share":
		return svc.searchSharedPersonalEntries(ctx, actor, likePattern)
	default:
		return svc.searchByRootPartitionFilter(ctx, actor, cleanSection, likePattern)
	}
}

func (svc *Service) searchPersonalBunchTree(
	ctx context.Context,
	actor AccessContext,
	prefix string,
	likePattern string,
) (FolderListing, error) {
	if !access.HasPersonalStorage(actor.PortalType) {
		return FolderListing{}, apperr.Forbidden("guest accounts do not have personal or trash storage")
	}
	rootID, err := queryBunchFolderID(ctx, svc.pool, prefix+actor.UserID)
	if err != nil {
		return FolderListing{}, err
	}
	return svc.searchUnderFolderTree(ctx, actor, rootID, likePattern)
}

func (svc *Service) filterSectionListingByTitle(
	ctx context.Context,
	actor AccessContext,
	sectionName string,
	cleanQuery string,
) (FolderListing, error) {
	listing, err := svc.QuerySection(ctx, actor, sectionName)
	if err != nil {
		return FolderListing{}, err
	}
	needle := strings.ToLower(cleanQuery)
	folders := make([]FolderEntry, 0)
	for _, folder := range listing.Folders {
		if strings.Contains(strings.ToLower(folder.Title), needle) {
			folders = append(folders, folder)
		}
	}
	files := make([]FileEntry, 0)
	for _, file := range listing.Files {
		if strings.Contains(strings.ToLower(file.Title), needle) {
			files = append(files, file)
		}
	}
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: folders, Files: files}, nil
}

const searchFavoriteFoldersByTitleSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN folders fd ON fd.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type = 'favorite'
  AND tl.entry_type = 'folder'
  AND fd.root_folder_type <> 'trash_root'
  AND fd.title ILIKE $2 ESCAPE '\'
ORDER BY tl.created_at DESC
LIMIT $3`

const searchFavoriteFilesByTitleSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN files fl ON fl.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type = 'favorite'
  AND tl.entry_type = 'file'
  AND fl.root_folder_type <> 'trash_root'
  AND fl.title ILIKE $2 ESCAPE '\'
ORDER BY tl.created_at DESC
LIMIT $3`

const searchPersonalTemplatesByTitleSQL = `
SELECT tl.entry_id::text
FROM tag_links tl
JOIN tags tg ON tg.id = tl.tag_id
JOIN files fl ON fl.id = tl.entry_id
WHERE tg.owner_id = $1::uuid
  AND tg.tag_type = 'template'
  AND tl.entry_type = 'file'
  AND fl.root_folder_type <> 'trash_root'
  AND fl.title ILIKE $2 ESCAPE '\'
ORDER BY tl.created_at DESC
LIMIT $3`

func (svc *Service) searchFavoritesByTitle(ctx context.Context, actor AccessContext, likePattern string) (FolderListing, error) {
	folderIDs, err := queryUUIDStringList(ctx, svc.pool, searchFavoriteFoldersByTitleSQL, actor.UserID, likePattern, MAX_SEARCH_CANDIDATES)
	if err != nil {
		return FolderListing{}, err
	}
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, searchFavoriteFilesByTitleSQL, actor.UserID, likePattern, MAX_SEARCH_CANDIDATES)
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

func (svc *Service) searchPersonalTemplatesByTitle(ctx context.Context, actor AccessContext, likePattern string) (FolderListing, error) {
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, searchPersonalTemplatesByTitleSQL, actor.UserID, likePattern, MAX_SEARCH_CANDIDATES)
	if err != nil {
		return FolderListing{}, err
	}
	files, err := svc.hydrateReadableFilesExcludingTrash(ctx, fileIDs, actor)
	if err != nil {
		return FolderListing{}, err
	}
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: []FolderEntry{}, Files: files}, nil
}

const searchSharedPersonalFoldersSQL = `
SELECT fd.id::text
FROM folders fd
WHERE fd.root_folder_type = 'user_root'
  AND fd.owner_id <> $1::uuid
  AND fd.parent_id IS NOT NULL
  AND fd.title ILIKE $2 ESCAPE '\'
  AND EXISTS (
      SELECT 1 FROM folder_tree ft
      JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = ft.parent_id
      WHERE ft.folder_id = fd.id
        AND ag.share_role NOT IN ('none', 'restrict')
        AND (
            (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
            OR (ag.subject_type = 'group' AND EXISTS (
                SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
            ))
        )
  )
ORDER BY LOWER(fd.title) ASC
LIMIT $3`

const searchSharedPersonalFilesSQL = `
SELECT fl.id::text
FROM files fl
WHERE fl.root_folder_type = 'user_root'
  AND fl.owner_id <> $1::uuid
  AND fl.title ILIKE $2 ESCAPE '\'
  AND (
      EXISTS (
          SELECT 1 FROM access_grants ag
          WHERE ag.entry_type = 'file' AND ag.entry_id = fl.id
            AND ag.share_role NOT IN ('none', 'restrict')
            AND (
                (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
                OR (ag.subject_type = 'group' AND EXISTS (
                    SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
                ))
            )
      )
      OR EXISTS (
          SELECT 1 FROM folder_tree ft
          JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = ft.parent_id
          WHERE ft.folder_id = fl.folder_id
            AND ag.share_role NOT IN ('none', 'restrict')
            AND (
                (ag.subject_type = 'user' AND ag.subject_id = $1::uuid)
                OR (ag.subject_type = 'group' AND EXISTS (
                    SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $1::uuid
                ))
            )
      )
  )
ORDER BY fl.updated_at DESC
LIMIT $3`

const searchPartitionFoldersVisibleSQL = `
SELECT fd.id::text
FROM folders fd
LEFT JOIN folders rm ON rm.id = fd.root_room_id
WHERE fd.parent_id IS NOT NULL
  AND fd.root_folder_type <> 'trash_root'
  AND ($1 = '' OR fd.root_folder_type = $1)
  AND fd.folder_type NOT IN ('ai_hidden', 'in_process_form_folder')
  AND (
      fd.folder_type <> 'form_done_folder'
      OR (
          fd.root_folder_type NOT IN ('archive_root', 'room_templates_root')
          AND (
              $5 = TRUE
              OR rm.owner_id = $4::uuid
              OR EXISTS (
                  SELECT 1 FROM access_grants agm
                  WHERE agm.entry_type = 'folder' AND agm.entry_id = fd.root_room_id
                    AND agm.share_role IN ('room_owner', 'room_manager')
                    AND (
                        (agm.subject_type = 'user' AND agm.subject_id = $4::uuid)
                        OR (agm.subject_type = 'group' AND EXISTS (
                            SELECT 1 FROM group_members gm WHERE gm.group_id = agm.subject_id AND gm.user_id = $4::uuid
                        ))
                    )
              )
          )
      )
  )
  AND fd.title ILIKE $2 ESCAPE '\'
  AND (
      fd.root_folder_type = 'default_templates_root'
      OR (fd.root_room_id IS NOT NULL AND (
          $5 = TRUE
          OR fd.owner_id = $4::uuid
          OR rm.owner_id = $4::uuid
          OR rm.folder_type = 'public_room'
          OR EXISTS (
              SELECT 1 FROM access_grants ag
              WHERE ag.entry_type = 'folder' AND ag.entry_id = fd.root_room_id
                AND ag.share_role NOT IN ('none', 'restrict')
                AND (
                    (ag.subject_type = 'user' AND ag.subject_id = $4::uuid)
                    OR (ag.subject_type = 'group' AND EXISTS (
                        SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $4::uuid
                    ))
                )
          )
      ))
      OR (fd.root_room_id IS NULL AND (
          fd.owner_id = $4::uuid
          OR EXISTS (
              SELECT 1 FROM folder_tree ft
              JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = ft.parent_id
              WHERE ft.folder_id = fd.id
                AND ag.share_role NOT IN ('none', 'restrict')
                AND (
                    (ag.subject_type = 'user' AND ag.subject_id = $4::uuid)
                    OR (ag.subject_type = 'group' AND EXISTS (
                        SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $4::uuid
                    ))
                )
          )
      ))
  )
ORDER BY LOWER(fd.title) ASC
LIMIT $3`

const searchPartitionFilesVisibleSQL = `
SELECT fl.id::text
FROM files fl
JOIN folders pf ON pf.id = fl.folder_id
LEFT JOIN folders rm ON rm.id = fl.root_room_id
WHERE fl.root_folder_type <> 'trash_root'
  AND ($1 = '' OR fl.root_folder_type = $1)
  AND pf.folder_type NOT IN ('ai_hidden', 'in_process_form_folder')
  AND (
      pf.folder_type <> 'form_done_folder'
      OR (
          fl.root_folder_type NOT IN ('archive_root', 'room_templates_root')
          AND (
              $5 = TRUE
              OR rm.owner_id = $4::uuid
              OR EXISTS (
                  SELECT 1 FROM access_grants agm
                  WHERE agm.entry_type = 'folder' AND agm.entry_id = fl.root_room_id
                    AND agm.share_role IN ('room_owner', 'room_manager')
                    AND (
                        (agm.subject_type = 'user' AND agm.subject_id = $4::uuid)
                        OR (agm.subject_type = 'group' AND EXISTS (
                            SELECT 1 FROM group_members gm WHERE gm.group_id = agm.subject_id AND gm.user_id = $4::uuid
                        ))
                    )
              )
          )
      )
  )
  AND fl.title ILIKE $2 ESCAPE '\'
  AND (
      fl.root_folder_type = 'default_templates_root'
      OR (fl.root_room_id IS NOT NULL AND (
          $5 = TRUE
          OR fl.owner_id = $4::uuid
          OR rm.owner_id = $4::uuid
          OR rm.folder_type = 'public_room'
          OR EXISTS (
              SELECT 1 FROM access_grants ag
              WHERE ag.entry_type = 'folder' AND ag.entry_id = fl.root_room_id
                AND ag.share_role NOT IN ('none', 'restrict')
                AND (
                    (ag.subject_type = 'user' AND ag.subject_id = $4::uuid)
                    OR (ag.subject_type = 'group' AND EXISTS (
                        SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $4::uuid
                    ))
                )
          )
      ))
      OR (fl.root_room_id IS NULL AND (
          fl.owner_id = $4::uuid
          OR EXISTS (
              SELECT 1 FROM access_grants ag
              WHERE ag.entry_type = 'file' AND ag.entry_id = fl.id
                AND ag.share_role NOT IN ('none', 'restrict')
                AND (
                    (ag.subject_type = 'user' AND ag.subject_id = $4::uuid)
                    OR (ag.subject_type = 'group' AND EXISTS (
                        SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $4::uuid
                    ))
                )
          )
          OR EXISTS (
              SELECT 1 FROM folder_tree ft
              JOIN access_grants ag ON ag.entry_type = 'folder' AND ag.entry_id = ft.parent_id
              WHERE ft.folder_id = fl.folder_id
                AND ag.share_role NOT IN ('none', 'restrict')
                AND (
                    (ag.subject_type = 'user' AND ag.subject_id = $4::uuid)
                    OR (ag.subject_type = 'group' AND EXISTS (
                        SELECT 1 FROM group_members gm WHERE gm.group_id = ag.subject_id AND gm.user_id = $4::uuid
                    ))
                )
          )
      ))
  )
ORDER BY fl.updated_at DESC
LIMIT $3`

func (svc *Service) searchSharedPersonalEntries(ctx context.Context, actor AccessContext, likePattern string) (FolderListing, error) {
	folderIDs, err := queryUUIDStringList(ctx, svc.pool, searchSharedPersonalFoldersSQL, actor.UserID, likePattern, MAX_SEARCH_CANDIDATES)
	if err != nil {
		return FolderListing{}, err
	}
	fileIDs, err := queryUUIDStringList(ctx, svc.pool, searchSharedPersonalFilesSQL, actor.UserID, likePattern, MAX_SEARCH_CANDIDATES)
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

func (svc *Service) searchByRootPartitionFilter(
	ctx context.Context,
	actor AccessContext,
	cleanSection string,
	likePattern string,
) (FolderListing, error) {
	rootTypeFilter := resolveSearchRootFolderType(cleanSection)
	isPortalAdmin := actor.PortalType == access.PORTAL_OWNER || actor.PortalType == access.PORTAL_ADMIN
	folderIDs, err := queryUUIDStringList(
		ctx, svc.pool, searchPartitionFoldersVisibleSQL,
		rootTypeFilter, likePattern, MAX_SEARCH_CANDIDATES, actor.UserID, isPortalAdmin,
	)
	if err != nil {
		return FolderListing{}, err
	}
	fileIDs, err := queryUUIDStringList(
		ctx, svc.pool, searchPartitionFilesVisibleSQL,
		rootTypeFilter, likePattern, MAX_SEARCH_CANDIDATES, actor.UserID, isPortalAdmin,
	)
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
	return FolderListing{Breadcrumbs: []BreadcrumbNode{}, Folders: folders, Files: filterSearchFilesForFormFiller(files)}, nil
}

func resolveSearchRootFolderType(cleanSection string) string {
	switch cleanSection {
	case "rooms":
		return "virtual_rooms_root"
	case "forms":
		return "forms_root"
	case "archive":
		return "archive_root"
	case "aiagents":
		return "ai_agents_root"
	case "roomtemplates", "formtemplates":
		return "room_templates_root"
	case "defaulttemplates":
		return "default_templates_root"
	default:
		return ""
	}
}

func filterSearchFilesForFormFiller(files []FileEntry) []FileEntry {
	filtered := make([]FileEntry, 0, len(files))
	for _, item := range files {
		if item.RootRoomType == string(access.ROOM_FILLING_FORMS) &&
			!item.Capabilities.CanManageRoom && !item.Capabilities.CanCreateContent && !item.IsFormFillingStarted {
			continue
		}
		filtered = append(filtered, item)
	}
	return filtered
}

func (svc *Service) populateSearchLocationPaths(ctx context.Context, listing *FolderListing) {
	targetIDs := collectDistinctSearchTargetFolderIDs(listing)
	if len(targetIDs) == 0 {
		return
	}
	pathMap := svc.loadBatchFolderLocationPaths(ctx, targetIDs)
	for idx := range listing.Folders {
		parentID := listing.Folders[idx].ParentID
		if parentID != "" {
			listing.Folders[idx].LocationPath = pathMap[parentID]
		}
	}
	for idx := range listing.Files {
		folderID := listing.Files[idx].FolderID
		if folderID != "" {
			listing.Files[idx].LocationPath = pathMap[folderID]
		}
	}
}

func collectDistinctSearchTargetFolderIDs(listing *FolderListing) []string {
	seen := make(map[string]bool)
	targetIDs := make([]string, 0, len(listing.Folders)+len(listing.Files))
	for idx := range listing.Folders {
		parentID := listing.Folders[idx].ParentID
		if isSyntacticUUID(parentID) && !seen[parentID] {
			seen[parentID] = true
			targetIDs = append(targetIDs, parentID)
		}
	}
	for idx := range listing.Files {
		folderID := listing.Files[idx].FolderID
		if isSyntacticUUID(folderID) && !seen[folderID] {
			seen[folderID] = true
			targetIDs = append(targetIDs, folderID)
		}
	}
	return targetIDs
}

func (svc *Service) loadBatchFolderLocationPaths(ctx context.Context, targetFolderIDs []string) map[string]string {
	pathMap := make(map[string]string, len(targetFolderIDs))
	const batchCrumbsSQL = `
SELECT ft.folder_id::text, f.title, f.folder_type
FROM folder_tree ft
JOIN folders f ON f.id = ft.parent_id
WHERE ft.folder_id = ANY($1::uuid[])
ORDER BY ft.folder_id, ft.level DESC`
	rows, err := svc.pool.Query(ctx, batchCrumbsSQL, targetFolderIDs)
	if err != nil {
		return pathMap
	}
	defer rows.Close()

	segmentsByFolder := make(map[string][]string, len(targetFolderIDs))
	for rows.Next() {
		var folderID, title, folderType string
		if scanErr := rows.Scan(&folderID, &title, &folderType); scanErr != nil {
			return pathMap
		}
		if isHiddenSystemMountRootType(folderType) {
			continue
		}
		if cleanTitle := strings.TrimSpace(title); cleanTitle != "" {
			segmentsByFolder[folderID] = append(segmentsByFolder[folderID], cleanTitle)
		}
	}
	for folderID, segs := range segmentsByFolder {
		pathMap[folderID] = strings.Join(segs, " / ")
	}
	return pathMap
}

func isHiddenSystemMountRootType(folderType string) bool {
	switch folderType {
	case "virtual_rooms_root", "forms_root", "ai_agents_root", "room_templates_root", "archive_root", "share_root":
		return true
	default:
		return false
	}
}
