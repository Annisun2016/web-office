package vfs

import (
	"context"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
)

// Service 承载统一闭包目录树、流式文档与版本、十大分区查询、双轨 ACL 外链与自定义级联元数据。
type Service struct {
	pool                  *pgxpool.Pool
	blobStore             *storage.BlobStorage
	chunkMgr              *storage.ChunkUploadManager
	jwtSecret             []byte
	limiterMu             sync.RWMutex
	limiter               *security.BruteForceLimiter
	hasActiveCollabFn     func(fileID string) bool
	onAutosaveCoalescedFn func(fileID string, baseVersion int)
}

// SetActiveCollabChecker 注入在线协同会话活跃探针，用于在多人实时编辑期间阻断 REST 覆盖写或删除冲突。
func (svc *Service) SetActiveCollabChecker(checker func(fileID string) bool) {
	svc.hasActiveCollabFn = checker
}

// SetAutosaveCoalescedHook 注入自动保存原地合并回调钩子，用于同步重置协同房间内存序号。
func (svc *Service) SetAutosaveCoalescedHook(hook func(fileID string, baseVersion int)) {
	svc.onAutosaveCoalescedFn = hook
}

func (svc *Service) isFileActivelyCollaborated(fileID string) bool {
	return svc.hasActiveCollabFn != nil && svc.hasActiveCollabFn(fileID)
}

// NewService 创建 VFS 核心领域服务实例并绑定分片上传会话持久化池。
func NewService(
	pool *pgxpool.Pool,
	blobStore *storage.BlobStorage,
	chunkMgr *storage.ChunkUploadManager,
	jwtSecret string,
) *Service {
	if chunkMgr != nil && pool != nil {
		chunkMgr.SetDatabasePool(pool)
	}
	return &Service{
		pool:      pool,
		blobStore: blobStore,
		chunkMgr:  chunkMgr,
		jwtSecret: []byte(jwtSecret),
		limiter:   security.NewBruteForceLimiter(),
	}
}

// CleanupExpiredStorageArtifacts 清扫过期分片上传记录、孤儿 .part 临时文件及超期临时 ZIP 归档包。
func (svc *Service) CleanupExpiredStorageArtifacts(
	ctx context.Context,
	uploadPartMaxAge time.Duration,
	tempArchiveMaxAge time.Duration,
) (int, int, error) {
	partsCleaned := 0
	archivesCleaned := 0
	if svc.chunkMgr != nil {
		cnt, err := svc.chunkMgr.CleanupExpiredUploadParts(ctx, uploadPartMaxAge)
		if err != nil {
			return 0, 0, err
		}
		partsCleaned = cnt
	}
	if svc.blobStore != nil {
		cnt, err := svc.blobStore.CleanupExpiredTempArchives(tempArchiveMaxAge)
		if err != nil {
			return partsCleaned, 0, err
		}
		archivesCleaned = cnt
	}
	return partsCleaned, archivesCleaned, nil
}

// ResetUploadSessionsAfterRestore 在灾备整库恢复后清空 ChunkUploadManager 内存残留分片会话。
func (svc *Service) ResetUploadSessionsAfterRestore() {
	if svc.chunkMgr != nil {
		svc.chunkMgr.ResetInMemorySessions()
	}
}

// AccessContext 描述访问 VFS 时的调用者上下文（支持登录主体、API Key 主体或匿名外链访客）。
type AccessContext struct {
	UserID            string
	PortalType        access.PortalUserType
	IsAuthenticated   bool
	SessionID         string
	APIKeyID          string
	IsAPIKeyReadOnly  bool
	LinkToken         string
	LinkPasswordToken string
	LinkPlainPassword string
}

// BreadcrumbNode 描述目录面包屑路径上的单个节点。
type BreadcrumbNode struct {
	ID               string `json:"id"`
	Title            string `json:"title"`
	FolderType       string `json:"folderType"`
	Level            int    `json:"level"`
	CanCreateContent bool   `json:"canCreateContent"`
}

// FolderEntry 描述目录或房间实体及调用者对其享有的有效能力。
type FolderEntry struct {
	ID             string                   `json:"id"`
	ParentID       string                   `json:"parentId,omitempty"`
	FolderType     string                   `json:"folderType"`
	RootFolderType string                   `json:"rootFolderType"`
	RootRoomID     string                   `json:"rootRoomId,omitempty"`
	RootRoomType   string                   `json:"rootRoomType,omitempty"`
	OwnerID        string                   `json:"ownerId"`
	UpdatedBy      string                   `json:"updatedBy,omitempty"`
	Title          string                   `json:"title"`
	Description    string                   `json:"description"`
	LocationPath   string                   `json:"locationPath,omitempty"`
	FoldersCount   int                      `json:"foldersCount"`
	FilesCount     int                      `json:"filesCount"`
	UsedBytes      int64                    `json:"usedBytes"`
	IsFavorite     bool                     `json:"isFavorite"`
	IsPinned       bool                     `json:"isPinned"`
	LogoColor      string                   `json:"logoColor,omitempty"`
	CoverImageURL  string                   `json:"coverImageUrl,omitempty"`
	EffectiveRole          access.ShareRole         `json:"effectiveRole"`
	Capabilities           access.EntryCapabilities `json:"capabilities"`
	RestoredToFallbackRoot bool                     `json:"restoredToFallbackRoot"`
	CreatedAt              time.Time                `json:"createdAt"`
	UpdatedAt              time.Time                `json:"updatedAt"`
}

// FileEntry 描述文档实体、当前版本信息及调用者对其享有的有效能力。
type FileEntry struct {
	ID                    string                   `json:"id"`
	FolderID              string                   `json:"folderId"`
	RootFolderType        string                   `json:"rootFolderType"`
	RootRoomID            string                   `json:"rootRoomId,omitempty"`
	RootRoomType          string                   `json:"rootRoomType,omitempty"`
	FormTemplateFileID    string                   `json:"formTemplateFileId,omitempty"`
	OwnerID               string                   `json:"ownerId"`
	UpdatedBy             string                   `json:"updatedBy,omitempty"`
	Title                 string                   `json:"title"`
	Ext                   string                   `json:"ext"`
	MimeType              string                   `json:"mimeType"`
	ComponentKind         string                   `json:"componentKind"`
	LocationPath          string                   `json:"locationPath,omitempty"`
	CurrentVersion        int                      `json:"currentVersion"`
	VersionGroup          int                      `json:"versionGroup"`
	SizeBytes             int64                    `json:"sizeBytes"`
	BlobSHA256            string                   `json:"blobSha256"`
	IsFavorite            bool                     `json:"isFavorite"`
	IsTemplate            bool                     `json:"isTemplate"`
	IsLocked              bool                     `json:"isLocked"`
	LockedBy              string                   `json:"lockedBy,omitempty"`
	IsCustomFilter        bool                     `json:"isCustomFilter,omitempty"`
	IsFormFillingStarted  bool                     `json:"isFormFillingStarted"`
	IsSkipped             bool                     `json:"isSkipped,omitempty"`
	ShareLinkToken        string                   `json:"shareLinkToken,omitempty"`
	ShareRequiresPassword bool                     `json:"shareRequiresPassword,omitempty"`
	EffectiveRole          access.ShareRole         `json:"effectiveRole"`
	Capabilities           access.EntryCapabilities `json:"capabilities"`
	RestoredToFallbackRoot bool                     `json:"restoredToFallbackRoot"`
	CreatedAt              time.Time                `json:"createdAt"`
	UpdatedAt              time.Time                `json:"updatedAt"`
}

// FileVersionRecord 描述文件历史版本与修订组条目。
type FileVersionRecord struct {
	FileID       string    `json:"fileId"`
	Version      int       `json:"version"`
	VersionGroup int       `json:"versionGroup"`
	IsCurrent    bool      `json:"isCurrent"`
	SizeBytes    int64     `json:"sizeBytes"`
	BlobSHA256   string    `json:"blobSha256"`
	Comment      string    `json:"comment"`
	CreatedBy    string    `json:"createdBy"`
	CreatedAt    time.Time `json:"createdAt"`
}

// FolderListing 聚合目录详情、面包屑路径以及当前层级的子目录与文件列表。
type FolderListing struct {
	CurrentFolder *FolderEntry     `json:"currentFolder,omitempty"`
	Breadcrumbs   []BreadcrumbNode `json:"breadcrumbs"`
	Folders       []FolderEntry    `json:"folders"`
	Files         []FileEntry      `json:"files"`
}

// LinkOptions 存储在 access_grants.options_json 中的命名外链策略参数。
type LinkOptions struct {
	Title          string     `json:"title"`
	IsInternal     bool       `json:"isInternal"`
	PasswordHash   string     `json:"passwordHash,omitempty"`
	HasPassword    bool       `json:"hasPassword"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
	IsDenyDownload bool       `json:"isDenyDownload"`
}

// ExternalLinkRecord 描述主外链或命名附加外链详情。
type ExternalLinkRecord struct {
	ID          string           `json:"id"`
	EntryType   string           `json:"entryType"`
	EntryID     string           `json:"entryId"`
	IsPrimary   bool             `json:"isPrimary"`
	LinkToken   string           `json:"linkToken"`
	ShareRole   access.ShareRole `json:"shareRole"`
	Options     LinkOptions      `json:"options"`
	GrantedBy   string           `json:"grantedBy"`
	CreatedAt   time.Time        `json:"createdAt"`
	UpdatedAt   time.Time        `json:"updatedAt"`
}

// AccessGrantRecord 描述目录或文件上的用户/群组 ACL 授权项。
type AccessGrantRecord struct {
	ID          string           `json:"id"`
	EntryType   string           `json:"entryType"`
	EntryID     string           `json:"entryId"`
	SubjectType string           `json:"subjectType"`
	SubjectID   string           `json:"subjectId"`
	ShareRole   access.ShareRole `json:"shareRole"`
	GrantedBy   string           `json:"grantedBy"`
	UpdatedAt   time.Time        `json:"updatedAt"`
}
