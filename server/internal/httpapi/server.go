package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgxpool"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

// ServerDeps 封装可选扩展服务依赖，保持向后兼容测试构造与生产装配清晰解耦。
type ServerDeps struct {
	BlobStore    *storage.BlobStorage
	OpRunner     *vfs.AsyncTaskRunner
	WebhookSvc   *webhooks.Service
	WorkspaceHub *realtime.WorkspaceHub
	CollabHub    *realtime.CollabHub
}

const MAX_CONCURRENT_WEBHOOK_DISPATCH = 16

// Server 聚合 HTTP 路由、双通道 WebSocket 网关、连接池与全部业务领域服务。
type Server struct {
	cfg          config.ServerConfig
	pool         *pgxpool.Pool
	authSvc      *auth.Service
	vfsSvc       *vfs.Service
	blobStore    *storage.BlobStorage
	opRunner     *vfs.AsyncTaskRunner
	webhookSvc   *webhooks.Service
	webhookSem   chan struct{}
	workspaceHub     *realtime.WorkspaceHub
	collabHub        *realtime.CollabHub
	ssoReplayMu      sync.Mutex
	consumedSSO      map[string]int64
	ssoLastSweepUnix int64
	ipWhitelistMu    sync.Mutex
	ipWhitelistSnap  atomic.Pointer[ipWhitelistSnapshot]
	backupMu         sync.Mutex
	restoreGate     sync.RWMutex
	restoringFlag   atomic.Bool
	cspCacheMu      sync.RWMutex
	cachedCSPHeader string
	handler         http.Handler
}

// NewServer 构建完整 REST 与双通道 WebSocket 服务并挂载全局 API Key Scopes 防绕过拦截链。
func NewServer(cfg config.ServerConfig, pool *pgxpool.Pool, authSvc *auth.Service, vfsSvc *vfs.Service, extra ...ServerDeps) *Server {
	srv := &Server{
		cfg:         cfg,
		pool:        pool,
		authSvc:     authSvc,
		vfsSvc:      vfsSvc,
		webhookSem:  make(chan struct{}, MAX_CONCURRENT_WEBHOOK_DISPATCH),
		consumedSSO: make(map[string]int64),
	}
	applyOptionalServerDeps(srv, vfsSvc, extra)
	mux := http.NewServeMux()
	srv.registerPortalAndAuthRoutes(mux)
	srv.registerSecurityAndKeyRoutes(mux)
	srv.registerPeopleAndGroupRoutes(mux)
	if vfsSvc != nil {
		srv.registerVFSRoutes(mux)
		srv.registerACLAndMetadataRoutes(mux)
		srv.registerRoomsAndFormsRoutes(mux)
		srv.registerEditorAndRealtimeRoutes(mux)
	}
	if srv.opRunner != nil || srv.webhookSvc != nil {
		srv.registerOpsAndWebhookRoutes(mux)
	}
	if strings.TrimSpace(cfg.WebDistDir) != "" {
		srv.registerStaticWebSpaRoutes(mux, cfg.WebDistDir)
	}
	srv.refreshFrameAncestorsCSPCache(context.Background())
	srv.handler = srv.securityHeadersMiddleware(
		srv.portalIPWhitelistMiddleware(
			srv.restoreMaintenanceMiddleware(
				srv.apiKeyScopesGuardMiddleware(mux),
			),
		),
	)
	return srv
}

func applyOptionalServerDeps(srv *Server, vfsSvc *vfs.Service, extra []ServerDeps) {
	if len(extra) == 0 {
		return
	}
	srv.blobStore = extra[0].BlobStore
	srv.opRunner = extra[0].OpRunner
	srv.webhookSvc = extra[0].WebhookSvc
	srv.workspaceHub = extra[0].WorkspaceHub
	srv.collabHub = extra[0].CollabHub
	if srv.opRunner != nil {
		srv.opRunner.SetMaintenanceGate(srv.TryEnterBackgroundTask)
	}
	if vfsSvc != nil && srv.collabHub != nil {
		vfsSvc.SetEntrySessionsReevaluator(srv.collabHub.ReevaluateEntrySessions)
	}
}

func (srv *Server) emitWebhookEvent(trigger string, payload map[string]any) {
	srv.dispatchWebhookBounded(trigger, payload)
}

func (srv *Server) recordAuditSafe(
	ctx context.Context,
	caller auth.Principal,
	action string,
	entryType string,
	entryID string,
	targetUserID string,
	clientIP string,
	metadata map[string]any,
) {
	if srv.authSvc == nil || caller.UserID == "" {
		return
	}
	if err := srv.authSvc.RecordAuditEvent(ctx, caller, action, entryType, entryID, targetUserID, clientIP, metadata); err != nil {
		slog.Warn("record audit event failed", "action", action, "err", err)
	}
}

var staticWebAssetExtensions = map[string]bool{
	".svg": true, ".png": true, ".jpg": true, ".jpeg": true, ".webp": true,
	".gif": true, ".ico": true, ".css": true, ".js": true, ".mjs": true,
	".json": true, ".ttf": true, ".ttc": true, ".otf": true, ".woff": true,
	".woff2": true, ".map": true, ".wasm": true,
}

func isStaticAssetRequestPath(rawURLPath string) bool {
	cleanURLPath := path.Clean("/" + rawURLPath)
	if cleanURLPath == "/reverse" || strings.HasPrefix(cleanURLPath, "/reverse/") ||
		cleanURLPath == "/assets" || strings.HasPrefix(cleanURLPath, "/assets/") ||
		cleanURLPath == "/fonts" || strings.HasPrefix(cleanURLPath, "/fonts/") {
		return true
	}
	ext := strings.ToLower(path.Ext(cleanURLPath))
	return staticWebAssetExtensions[ext]
}

// Handler 返回可直接传入 http.Server 或 httptest.Server 的顶层处理器。
func (srv *Server) Handler() http.Handler {
	return srv.handler
}

func (srv *Server) registerPortalAndAuthRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/health", srv.handleHealthCheck)
	mux.HandleFunc("GET /api/v1/ready", srv.handleReadinessCheck)
	mux.HandleFunc("GET /api/v1/portal/bootstrap", srv.handleBootstrapStatus)
	mux.HandleFunc("GET /api/v1/portal/csp-check", srv.handleCSPOriginCheck)
	mux.HandleFunc("POST /api/v1/portal/setup", srv.handleWizardSetup)
	mux.HandleFunc("GET /api/v1/portal/settings", srv.requireAuth(srv.handleGetPortalSettings))
	mux.HandleFunc("PATCH /api/v1/portal/settings", srv.requireAuth(srv.handleUpdatePortalSettings))
	mux.HandleFunc("GET /api/v1/portal/login-events", srv.requireAuth(srv.handleListLoginEvents))
	mux.HandleFunc("GET /api/v1/portal/audit-events", srv.requireAuth(srv.handleListAuditEvents))
	mux.HandleFunc("POST /api/v1/auth/login", srv.handleLoginPassword)
	mux.HandleFunc("POST /api/v1/auth/login/tfa", srv.handleLoginTFA)
	mux.HandleFunc("POST /api/v1/auth/tfa/enroll-complete", srv.handleCompleteTFAEnrollment)
	mux.HandleFunc("POST /api/v1/auth/logout", srv.requireAuth(srv.handleLogout))
	mux.HandleFunc("GET /api/v1/auth/me", srv.requireAuth(srv.handleGetMe))
	mux.HandleFunc("PATCH /api/v1/auth/me", srv.requireAuth(srv.handleUpdateMe))
	mux.HandleFunc("GET /api/v1/auth/preferences", srv.requireAuth(srv.handleGetMyPreferences))
	mux.HandleFunc("PUT /api/v1/auth/preferences", srv.requireAuth(srv.handleUpdateMyPreferences))
	mux.HandleFunc("POST /api/v1/portal/transfer-owner", srv.requireAuth(srv.handleTransferPortalOwner))
	srv.registerAIAndCollabRoutes(mux)
	srv.registerEnterpriseAdminRoutes(mux)
	srv.registerGovernanceRoutes(mux)
}

func (srv *Server) registerGovernanceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/portal/public-banner", srv.handleGetPublicGovernance)
	mux.HandleFunc("PUT /api/v1/portal/governance", srv.requireAuth(srv.handleUpdatePortalGovernance))
	mux.HandleFunc("GET /api/v1/portal/storage-stats", srv.requireAuth(srv.handleGetStorageUsageStats))
	mux.HandleFunc("PUT /api/v1/portal/audit-retention", srv.requireAuth(srv.handleUpdateAuditRetention))
	mux.HandleFunc("GET /api/v1/portal/smtp", srv.requireAuth(srv.handleGetSmtpSettings))
	mux.HandleFunc("PUT /api/v1/portal/smtp", srv.requireAuth(srv.handleUpdateSmtpSettings))
	mux.HandleFunc("POST /api/v1/portal/smtp/test", srv.requireAuth(srv.handleTestSmtpConnection))
	mux.HandleFunc("POST /api/v1/admin/auth-providers/{providerId}/sync-ldap", srv.requireAuth(srv.handleSyncLdapProvider))
	mux.HandleFunc("GET /api/v1/auth/sso/{providerId}/authorize", srv.handleSSOAuthorizeRedirect)
	mux.HandleFunc("GET /api/v1/auth/sso/{providerId}/callback", srv.handleSSOCallbackRedirect)
	mux.HandleFunc("POST /api/v1/auth/sso-exchange", srv.handleSsoExchangeLogin)
	mux.HandleFunc("PATCH /api/v1/webhooks/{webhookId}", srv.requireAuth(srv.handleUpdateWebhookState))
	mux.HandleFunc("GET /api/v1/webhook-deliveries/{deliveryId}", srv.requireAuth(srv.handleGetWebhookDeliveryDetail))
}

func (srv *Server) registerAIAndCollabRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/ai/settings", srv.requireAuth(srv.handleGetAISettings))
	mux.HandleFunc("PATCH /api/v1/ai/settings", srv.requireAuth(srv.handleUpdateAISettings))
	mux.HandleFunc("GET /api/v1/ai/task-settings", srv.requireAuth(srv.handleGetAITaskSettings))
	mux.HandleFunc("PUT /api/v1/ai/task-settings", srv.requireAuth(srv.handleUpdateAITaskSettings))
	mux.HandleFunc("POST /api/v1/ai/test", srv.requireAuth(srv.handleTestAIConnection))
	mux.HandleFunc("POST /api/v1/ai/chat", srv.requireAuth(srv.handleAIChat))
	mux.HandleFunc("GET /api/v1/ai/threads", srv.requireAuth(srv.handleListAIThreads))
	mux.HandleFunc("POST /api/v1/ai/threads", srv.requireAuth(srv.handleSaveAIThread))
	mux.HandleFunc("DELETE /api/v1/ai/threads/{threadId}", srv.requireAuth(srv.handleDeleteAIThread))
	mux.HandleFunc("GET /api/v1/ai/prompts", srv.requireAuth(srv.handleListAIPrompts))
	mux.HandleFunc("POST /api/v1/ai/prompts", srv.requireAuth(srv.handleCreateAIPrompt))
	mux.HandleFunc("PATCH /api/v1/ai/prompts/{promptId}", srv.requireAuth(srv.handleUpdateAIPromptTemplate))
	mux.HandleFunc("DELETE /api/v1/ai/prompts/{promptId}", srv.requireAuth(srv.handleDeleteAIPrompt))
	mux.HandleFunc("GET /api/v1/rooms/tags", srv.requireAuth(srv.handleListAllRoomTags))
	mux.HandleFunc("PUT /api/v1/rooms/{roomId}/tags", srv.requireAuth(srv.handleSetRoomTags))
	mux.HandleFunc("GET /api/v1/entries/read-marker", srv.requireAuth(srv.handleGetReadMarker))
	mux.HandleFunc("POST /api/v1/entries/mark-all-read", srv.requireAuth(srv.handleMarkAllRead))
	mux.HandleFunc("POST /api/v1/ops/check-conflicts", srv.requireAuth(srv.handleCheckOpConflicts))
	mux.HandleFunc("GET /api/v1/mcp/servers", srv.requireAuth(srv.handleListMCPServers))
	mux.HandleFunc("POST /api/v1/mcp/servers", srv.requireAuth(srv.handleCreateMCPServer))
	mux.HandleFunc("PATCH /api/v1/mcp/servers/{serverId}", srv.requireAuth(srv.handleUpdateMCPServer))
	mux.HandleFunc("DELETE /api/v1/mcp/servers/{serverId}", srv.requireAuth(srv.handleDeleteMCPServer))
	mux.HandleFunc("POST /api/v1/mcp/servers/{serverId}/probe", srv.requireAuth(srv.handleProbeMCPServer))
}

func (srv *Server) registerEnterpriseAdminRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/admin/backups", srv.requireAuth(srv.handleListBackups))
	mux.HandleFunc("POST /api/v1/admin/backups", srv.requireAuth(srv.handleCreateBackup))
	mux.HandleFunc("PATCH /api/v1/admin/backups/schedule", srv.requireAuth(srv.handleUpdateBackupSchedule))
	mux.HandleFunc("GET /api/v1/admin/backups/{backupId}/download", srv.requireAuth(srv.handleDownloadBackup))
	mux.HandleFunc("DELETE /api/v1/admin/backups/{backupId}", srv.requireAuth(srv.handleDeleteBackup))
	mux.HandleFunc("POST /api/v1/admin/backups/restore", srv.requireAuth(srv.handleRestoreBackupUpload))
	mux.HandleFunc("GET /api/v1/storages/external", srv.requireAuth(srv.handleListExternalStorages))
	mux.HandleFunc("POST /api/v1/storages/external", srv.requireAuth(srv.handleCreateExternalStorage))
	mux.HandleFunc("PATCH /api/v1/storages/external/{storageId}", srv.requireAuth(srv.handleUpdateExternalStorage))
	mux.HandleFunc("DELETE /api/v1/storages/external/{storageId}", srv.requireAuth(srv.handleDeleteExternalStorage))
	mux.HandleFunc("POST /api/v1/storages/external/{storageId}/test", srv.requireAuth(srv.handleTestExternalStorage))
	mux.HandleFunc("GET /api/v1/storages/external/{storageId}/browse", srv.requireAuth(srv.handleBrowseExternalStorage))
	mux.HandleFunc("POST /api/v1/storages/external/{storageId}/import", srv.requireAuth(srv.handleImportFromExternalStorage))
	mux.HandleFunc("POST /api/v1/storages/external/{storageId}/export", srv.requireAuth(srv.handleExportToExternalStorage))
	mux.HandleFunc("GET /api/v1/auth/sso-providers", srv.handleListPublicSSOProviders)
	mux.HandleFunc("GET /api/v1/admin/auth-providers", srv.requireAuth(srv.handleListAdminAuthProviders))
	mux.HandleFunc("POST /api/v1/admin/auth-providers", srv.requireAuth(srv.handleCreateAuthProvider))
	mux.HandleFunc("PATCH /api/v1/admin/auth-providers/{providerId}", srv.requireAuth(srv.handleUpdateAuthProvider))
	mux.HandleFunc("DELETE /api/v1/admin/auth-providers/{providerId}", srv.requireAuth(srv.handleDeleteAuthProvider))
	mux.HandleFunc("POST /api/v1/admin/auth-providers/{providerId}/test", srv.requireAuth(srv.handleTestAuthProvider))
	mux.HandleFunc("GET /api/v1/admin/data-imports", srv.requireAuth(srv.handleListDataImports))
	mux.HandleFunc("POST /api/v1/admin/data-imports/csv-users", srv.requireAuth(srv.handleImportCSVUsers))
	mux.HandleFunc("GET /api/v1/plugins", srv.requireAuth(srv.handleListPlugins))
	mux.HandleFunc("POST /api/v1/plugins", srv.requireAuth(srv.handleCreatePlugin))
	mux.HandleFunc("PATCH /api/v1/plugins/{pluginId}", srv.requireAuth(srv.handleUpdatePlugin))
	mux.HandleFunc("DELETE /api/v1/plugins/{pluginId}", srv.requireAuth(srv.handleDeletePlugin))
}

func (srv *Server) registerSecurityAndKeyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/security/sessions", srv.requireAuth(srv.handleListMySessions))
	mux.HandleFunc("DELETE /api/v1/security/sessions/{sessionId}", srv.requireAuth(srv.handleRevokeMySession))
	mux.HandleFunc("POST /api/v1/security/sessions/revoke-others", srv.requireAuth(srv.handleRevokeOtherSessions))
	mux.HandleFunc("POST /api/v1/security/sessions/revoke-user/{userId}", srv.requireAuth(srv.handleAdminRevokeUserSessions))
	mux.HandleFunc("POST /api/v1/security/password", srv.requireAuth(srv.handleChangeMyPassword))
	mux.HandleFunc("POST /api/v1/security/tfa/setup", srv.requireAuth(srv.handleBeginTOTPSetup))
	mux.HandleFunc("POST /api/v1/security/tfa/confirm", srv.requireAuth(srv.handleConfirmTOTPSetup))
	mux.HandleFunc("POST /api/v1/security/tfa/disable", srv.requireAuth(srv.handleDisableTOTP))
	mux.HandleFunc("GET /api/v1/keys", srv.requireAuth(srv.handleListMyAPIKeys))
	mux.HandleFunc("POST /api/v1/keys", srv.requireAuth(srv.handleCreateAPIKey))
	mux.HandleFunc("GET /api/v1/keys/@self", srv.requireAuth(srv.handleGetCurrentAPIKeySelf))
	mux.HandleFunc("PATCH /api/v1/keys/{keyId}", srv.requireAuth(srv.handleUpdateAPIKey))
	mux.HandleFunc("DELETE /api/v1/keys/{keyId}", srv.requireAuth(srv.handleDeleteAPIKey))
}

func (srv *Server) registerPeopleAndGroupRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/invitations/links", srv.requireAuth(srv.handleCreateInviteLink))
	mux.HandleFunc("GET /api/v1/invitations/inspect", srv.handleInspectInviteLink)
	mux.HandleFunc("DELETE /api/v1/invitations/links/{linkId}", srv.requireAuth(srv.handleRevokeInviteLink))
	mux.HandleFunc("POST /api/v1/invitations/accept", srv.handleAcceptInviteLink)
	mux.HandleFunc("GET /api/v1/people", srv.requireAuth(srv.handleListPeople))
	mux.HandleFunc("POST /api/v1/people", srv.requireAuth(srv.handleCreateMember))
	mux.HandleFunc("PATCH /api/v1/people/{userId}", srv.requireAuth(srv.handleAdminUpdatePerson))
	mux.HandleFunc("POST /api/v1/people/{userId}/reset-password", srv.requireAuth(srv.handleAdminResetUserPassword))
	mux.HandleFunc("POST /api/v1/people/{userId}/reset-tfa", srv.requireAuth(srv.handleAdminResetUserTFA))
	mux.HandleFunc("PATCH /api/v1/people/{userId}/role", srv.requireAuth(srv.handleUpdateMemberRole))
	mux.HandleFunc("POST /api/v1/people/{userId}/terminate", srv.requireAuth(srv.handleTerminateMember))
	mux.HandleFunc("POST /api/v1/people/{userId}/restore", srv.requireAuth(srv.handleRestoreMember))
	mux.HandleFunc("DELETE /api/v1/people/guests/terminated", srv.requireAuth(srv.handlePurgeTerminatedGuests))
	mux.HandleFunc("DELETE /api/v1/people/{userId}", srv.requireAuth(srv.handlePurgeTerminatedMember))
	mux.HandleFunc("GET /api/v1/people/{userId}/reassign-check", srv.requireAuth(srv.handleReassignCheck))
	mux.HandleFunc("POST /api/v1/people/guests/{guestId}/share-token", srv.requireAuth(srv.handleCreateGuestShareToken))
	mux.HandleFunc("POST /api/v1/people/guests/approve-share", srv.requireAuth(srv.handleApproveGuestShare))
	mux.HandleFunc("GET /api/v1/groups", srv.requireAuth(srv.handleListGroups))
	mux.HandleFunc("POST /api/v1/groups", srv.requireAuth(srv.handleCreateGroup))
	mux.HandleFunc("GET /api/v1/groups/{groupId}", srv.requireAuth(srv.handleGetGroupDetail))
	mux.HandleFunc("PATCH /api/v1/groups/{groupId}", srv.requireAuth(srv.handleUpdateGroup))
	mux.HandleFunc("POST /api/v1/groups/{groupId}/members", srv.requireAuth(srv.handleAddGroupMembers))
	mux.HandleFunc("DELETE /api/v1/groups/{groupId}/members/{userId}", srv.requireAuth(srv.handleRemoveGroupMember))
	mux.HandleFunc("DELETE /api/v1/groups/{groupId}", srv.requireAuth(srv.handleDeleteGroup))
}

func (srv *Server) registerVFSRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/sections/{section}", srv.requireAuth(srv.handleQuerySection))
	mux.HandleFunc("GET /api/v1/entries/search", srv.optionalVFSAuth(srv.handleSearchEntries))
	mux.HandleFunc("GET /api/v1/folders/{folderId}", srv.optionalVFSAuth(srv.handleListFolderContents))
	mux.HandleFunc("POST /api/v1/folders/{folderId}/download-zip", srv.optionalVFSAuth(srv.handleDownloadFolderZip))
	mux.HandleFunc("PATCH /api/v1/folders/{folderId}", srv.optionalVFSAuth(srv.handleRenameFolder))
	mux.HandleFunc("DELETE /api/v1/folders/{folderId}", srv.optionalVFSAuth(srv.handleDeleteFolder))
	mux.HandleFunc("POST /api/v1/folders/{folderId}/restore", srv.requireAuth(srv.handleRestoreFolderFromTrash))
	mux.HandleFunc("POST /api/v1/folders/{folderId}/subfolders", srv.optionalVFSAuth(srv.handleCreateSubfolder))
	mux.HandleFunc("POST /api/v1/rooms", srv.requireAuth(srv.handleCreateRoom))
	mux.HandleFunc("POST /api/v1/folders/{folderId}/documents", srv.optionalVFSAuth(srv.handleCreateBlankDocument))
	mux.HandleFunc("POST /api/v1/folders/{folderId}/upload", srv.optionalVFSAuth(srv.handleDirectStreamUpload))
	mux.HandleFunc("POST /api/v1/folders/{folderId}/upload-sessions", srv.optionalVFSAuth(srv.handleStartChunkUpload))
	mux.HandleFunc("PATCH /api/v1/uploads/{sessionId}", srv.optionalVFSAuth(srv.handleAppendUploadChunk))
	mux.HandleFunc("POST /api/v1/uploads/{sessionId}/complete", srv.optionalVFSAuth(srv.handleCompleteChunkUpload))
	mux.HandleFunc("DELETE /api/v1/uploads/{sessionId}", srv.optionalVFSAuth(srv.handleCancelUploadSession))
	srv.registerVFSFileRoutes(mux)
}

func (srv *Server) registerVFSFileRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/files/{fileId}/download", srv.optionalVFSAuth(srv.handleDownloadFile))
	mux.HandleFunc("POST /api/v1/files/{fileId}/stream-ticket", srv.optionalVFSAuth(srv.handleIssueStreamTicket))
	mux.HandleFunc("GET /api/v1/files/{fileId}/stream", srv.handleStreamFileByTicket)
	mux.HandleFunc("PUT /api/v1/files/{fileId}/content", srv.optionalVFSAuth(srv.handleSaveFileContent))
	mux.HandleFunc("GET /api/v1/files/{fileId}/download-as", srv.optionalVFSAuth(srv.handleDownloadFileAsFormat))
	mux.HandleFunc("POST /api/v1/files/{fileId}/convert-to-folder", srv.optionalVFSAuth(srv.handleConvertFileToFolder))
	mux.HandleFunc("POST /api/v1/files/{fileId}/convert", srv.optionalVFSAuth(srv.handleConvertFileToFolder))
	mux.HandleFunc("GET /api/v1/files/{fileId}/form-submissions", srv.optionalVFSAuth(srv.handleListFormSubmissionsVFS))
	mux.HandleFunc("POST /api/v1/files/{fileId}/seal", srv.requireAuth(srv.handleSealVDRFile))
	mux.HandleFunc("PATCH /api/v1/files/{fileId}", srv.optionalVFSAuth(srv.handleRenameFile))
	mux.HandleFunc("POST /api/v1/files/{fileId}/duplicate", srv.requireAuth(srv.handleDuplicateFile))
	mux.HandleFunc("GET /api/v1/files/{fileId}/versions", srv.optionalVFSAuth(srv.handleListFileVersions))
	mux.HandleFunc("GET /api/v1/files/{fileId}/versions/{version}/download", srv.optionalVFSAuth(srv.handleDownloadSpecificVersion))
	mux.HandleFunc("PATCH /api/v1/files/{fileId}/versions/{version}/comment", srv.requireAuth(srv.handleUpdateVersionComment))
	mux.HandleFunc("POST /api/v1/files/{fileId}/versions/{version}/restore", srv.requireAuth(srv.handleRestoreFileVersion))
	mux.HandleFunc("DELETE /api/v1/files/{fileId}/versions/{version}", srv.requireAuth(srv.handleDeleteFileVersion))
	mux.HandleFunc("POST /api/v1/files/{fileId}/create-from-template", srv.requireAuth(srv.handleCreateFromTemplateFile))
	mux.HandleFunc("DELETE /api/v1/files/{fileId}", srv.optionalVFSAuth(srv.handleDeleteFile))
	mux.HandleFunc("POST /api/v1/files/{fileId}/restore", srv.requireAuth(srv.handleRestoreFileFromTrash))
	mux.HandleFunc("DELETE /api/v1/trash/{entryType}/{entryId}", srv.requireAuth(srv.handlePurgeTrashEntry))
	mux.HandleFunc("POST /api/v1/favorites/{entryType}/{entryId}", srv.requireAuth(srv.handleToggleFavorite))
	mux.HandleFunc("POST /api/v1/files/{fileId}/template", srv.requireAuth(srv.handleTogglePersonalTemplate))
	mux.HandleFunc("PUT /api/v1/files/{fileId}/lock", srv.requireAuth(srv.handleSetFileLock))
	mux.HandleFunc("PUT /api/v1/files/{fileId}/custom-filter", srv.requireAuth(srv.handleSetCustomFilterLock))
}

func (srv *Server) registerACLAndMetadataRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/acl/{entryType}/{entryId}/subjects", srv.requireAuth(srv.handleListSubjectACL))
	mux.HandleFunc("PUT /api/v1/acl/{entryType}/{entryId}/subjects", srv.requireAuth(srv.handleSetSubjectACL))
	mux.HandleFunc("PUT /api/v1/acl/{entryType}/{entryId}/links", srv.requireAuth(srv.handleUpsertExternalLink))
	mux.HandleFunc("GET /api/v1/acl/{entryType}/{entryId}/links", srv.requireAuth(srv.handleListExternalLinks))
	mux.HandleFunc("DELETE /api/v1/acl/{entryType}/{entryId}/links/{linkId}", srv.requireAuth(srv.handleDeleteExternalLink))
	mux.HandleFunc("POST /api/v1/acl/links/verify-password", srv.handleVerifyExternalLinkPassword)
	mux.HandleFunc("POST /api/v1/metadata/templates", srv.requireAuth(srv.handleCreateMetadataTemplate))
	mux.HandleFunc("GET /api/v1/metadata/templates", srv.requireAuth(srv.handleListMetadataTemplates))
	mux.HandleFunc("DELETE /api/v1/metadata/templates/{templateId}", srv.requireAuth(srv.handleDeleteMetadataTemplate))
	mux.HandleFunc("PUT /api/v1/metadata/{entryType}/{entryId}/bind", srv.requireAuth(srv.handleBindMetadataTemplate))
	mux.HandleFunc("DELETE /api/v1/metadata/{entryType}/{entryId}/bind/{templateId}", srv.requireAuth(srv.handleUnbindMetadataTemplate))
	mux.HandleFunc("PUT /api/v1/metadata/{entryType}/{entryId}/values", srv.requireAuth(srv.handleSetMetadataValues))
	mux.HandleFunc("GET /api/v1/metadata/{entryType}/{entryId}", srv.optionalVFSAuth(srv.handleGetEntryMetadata))
}

func (srv *Server) registerRoomsAndFormsRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/rooms/{roomId}/settings", srv.requireAuth(srv.handleGetRoomSettings))
	mux.HandleFunc("PATCH /api/v1/rooms/{roomId}", srv.requireAuth(srv.handleUpdateRoomSettings))
	mux.HandleFunc("DELETE /api/v1/rooms/{roomId}", srv.requireAuth(srv.handleDeleteRoom))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/leave", srv.requireAuth(srv.handleLeaveRoom))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/owner", srv.requireAuth(srv.handleChangeRoomOwner))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/pin", srv.requireAuth(srv.handleSetRoomPinned))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/archive", srv.requireAuth(srv.handleArchiveRoom))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/unarchive", srv.requireAuth(srv.handleUnarchiveRoom))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/clone", srv.requireAuth(srv.handleCloneRoomOrTemplate))
	mux.HandleFunc("DELETE /api/v1/rooms/{roomId}/members/{userId}", srv.requireAuth(srv.handleRemoveRoomMember))
	mux.HandleFunc("PUT /api/v1/rooms/{roomId}/invite-link", srv.requireAuth(srv.handleUpsertRoomInviteLink))
	mux.HandleFunc("POST /api/v1/room-invites/accept", srv.requireAuth(srv.handleAcceptRoomInviteLink))
	mux.HandleFunc("POST /api/v1/room-groups", srv.requireAuth(srv.handleCreateRoomGroup))
	mux.HandleFunc("GET /api/v1/room-groups", srv.requireAuth(srv.handleListRoomGroups))
	mux.HandleFunc("PATCH /api/v1/room-groups/{groupId}", srv.requireAuth(srv.handleUpdateRoomGroup))
	mux.HandleFunc("DELETE /api/v1/room-groups/{groupId}", srv.requireAuth(srv.handleDeleteRoomGroup))
	mux.HandleFunc("POST /api/v1/room-groups/{groupId}/rooms", srv.requireAuth(srv.handleAssignRoomToGroup))
	mux.HandleFunc("DELETE /api/v1/room-groups/{groupId}/rooms/{roomId}", srv.requireAuth(srv.handleRemoveRoomFromGroup))
	mux.HandleFunc("POST /api/v1/people/{userId}/reassign", srv.requireAuth(srv.handleReassignUserData))
	mux.HandleFunc("PUT /api/v1/rooms/{roomId}/vdr/watermark", srv.requireAuth(srv.handleConfigureVDRWatermark))
	mux.HandleFunc("GET /api/v1/rooms/{roomId}/vdr/watermark", srv.optionalVFSAuth(srv.handleRenderVDRWatermark))
	mux.HandleFunc("PUT /api/v1/rooms/{roomId}/vdr/lifetime", srv.requireAuth(srv.handleConfigureRoomLifetime))
	mux.HandleFunc("PUT /api/v1/folders/{folderId}/vdr-order", srv.requireAuth(srv.handleReorderVDREntries))
	mux.HandleFunc("GET /api/v1/rooms/{roomId}/vdr/index", srv.optionalVFSAuth(srv.handleGetVDRIndexTree))
	mux.HandleFunc("GET /api/v1/rooms/{roomId}/vdr/index.xlsx", srv.optionalVFSAuth(srv.handleExportVDRIndexWorkbook))
	mux.HandleFunc("POST /api/v1/rooms/{roomId}/ai-folder", srv.requireAuth(srv.handleEnsureRegularRoomAIFolder))
	mux.HandleFunc("GET /api/v1/rooms/{roomId}/agent-config", srv.requireAuth(srv.handleGetRoomAgentConfig))
	mux.HandleFunc("PUT /api/v1/rooms/{roomId}/agent-config", srv.requireAuth(srv.handleUpdateRoomAgentConfig))
	mux.HandleFunc("PUT /api/v1/forms/{fileId}/start-filling", srv.requireAuth(srv.handleSetFormStartFilling))
	mux.HandleFunc("POST /api/v1/forms/{fileId}/open", srv.optionalVFSAuth(srv.handleOpenFormForFilling))
	mux.HandleFunc("POST /api/v1/forms/{fileId}/submit", srv.optionalVFSAuth(srv.handleSubmitFillingForm))
	mux.HandleFunc("GET /api/v1/forms/{fileId}/submissions", srv.optionalVFSAuth(srv.handleListFormSubmissionsVFS))
	mux.HandleFunc("PUT /api/v1/forms/{fileId}/roles", srv.requireAuth(srv.handleAssignVDRFormRoles))
	mux.HandleFunc("GET /api/v1/forms/{fileId}/roles", srv.requireAuth(srv.handleGetVDRFormRoles))
	mux.HandleFunc("POST /api/v1/forms/{fileId}/roles/{roleName}", srv.requireAuth(srv.handleAdvanceVDRFormRole))
}

func (srv *Server) registerEditorAndRealtimeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /ws/workspace", srv.handleWorkspaceWebSocket)
	mux.HandleFunc("GET /ws/collab/{fileId}", srv.handleCollabWebSocket)
	mux.HandleFunc("POST /api/v1/editor/{fileId}/open", srv.optionalVFSAuth(srv.handleOpenEditorSession))
	mux.HandleFunc("POST /api/v1/editor/{fileId}/callback", srv.optionalVFSAuth(srv.handleEditorSaveCallback))
	mux.HandleFunc("POST /api/v1/editor/{fileId}/seal-version-group", srv.requireAuth(srv.handleSealVersionGroup))
}

func (srv *Server) registerOpsAndWebhookRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/v1/ops", srv.requireAuth(srv.handleSubmitAsyncOp))
	mux.HandleFunc("GET /api/v1/ops", srv.requireAuth(srv.handleListAsyncOps))
	mux.HandleFunc("POST /api/v1/ops/{opId}/cancel", srv.requireAuth(srv.handleCancelAsyncOp))
	mux.HandleFunc("GET /api/v1/ops/{opId}/download", srv.requireAuth(srv.handleDownloadAsyncZipResult))
	mux.HandleFunc("POST /api/v1/webhooks", srv.requireAuth(srv.handleCreateWebhook))
	mux.HandleFunc("GET /api/v1/webhooks", srv.requireAuth(srv.handleListWebhooks))
	mux.HandleFunc("DELETE /api/v1/webhooks/{webhookId}", srv.requireAuth(srv.handleDeleteWebhook))
	mux.HandleFunc("POST /api/v1/webhooks/{webhookId}/ping", srv.requireAuth(srv.handlePingWebhook))
	mux.HandleFunc("GET /api/v1/webhooks/{webhookId}/deliveries", srv.requireAuth(srv.handleListWebhookDeliveries))
	mux.HandleFunc("POST /api/v1/webhook-deliveries/{deliveryId}/replay", srv.requireAuth(srv.handleReplayWebhookDelivery))
}
