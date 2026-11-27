package httpapi

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
)

const (
	AWS_SIGV4_ALGORITHM           = "AWS4-HMAC-SHA256"
	AWS_SIGV4_SERVICE             = "s3"
	AWS_SIGV4_DEFAULT_REGION      = "us-east-1"
	MAX_EXTERNAL_TRANSFER_SIZE    = 256 * 1024 * 1024
	MAX_S3_SAFE_INMEM_BUFFER_SIZE = 16 * 1024 * 1024
	UNLIMITED_ROOM_QUOTA_SENTINEL = -2
	UPPER_HEX_DIGITS              = "0123456789ABCDEF"
)

type externalStorageCreds struct {
	ID           string
	Provider     string
	EndpointURL  string
	Region       string
	BucketOrPath string
	AccessKey    string
	SecretKey    string
}

func signS3RequestV4(req *http.Request, accessKey string, secretKey string, payloadBytes []byte) {
	signS3RequestV4WithRegionAndPayloadHash(req, accessKey, secretKey, "", sha256HexBytes(payloadBytes))
}

func signS3RequestV4WithPayloadHash(req *http.Request, accessKey string, secretKey string, payloadHash string) {
	signS3RequestV4WithRegionAndPayloadHash(req, accessKey, secretKey, "", payloadHash)
}

func signS3RequestV4WithRegionAndPayloadHash(
	req *http.Request,
	accessKey string,
	secretKey string,
	configuredRegion string,
	payloadHash string,
) {
	if strings.TrimSpace(accessKey) == "" || strings.TrimSpace(secretKey) == "" {
		return
	}
	nowUTC := time.Now().UTC()
	amzDate := nowUTC.Format("20060102T150405Z")
	dateStamp := nowUTC.Format("20060102")
	region := resolveS3SigningRegion(configuredRegion, req.URL.Hostname())

	req.Header.Set("X-Amz-Date", amzDate)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)

	hostHeader := req.Host
	if hostHeader == "" {
		hostHeader = req.URL.Host
	}
	canonicalReq := buildSigV4CanonicalRequest(req, hostHeader, amzDate, payloadHash)
	credScope := fmt.Sprintf("%s/%s/%s/aws4_request", dateStamp, region, AWS_SIGV4_SERVICE)
	stringToSign := fmt.Sprintf("%s\n%s\n%s\n%s", AWS_SIGV4_ALGORITHM, amzDate, credScope, sha256HexBytes([]byte(canonicalReq)))
	signingKey := deriveSigV4SigningKey(secretKey, dateStamp, region, AWS_SIGV4_SERVICE)
	signatureHex := hex.EncodeToString(hmacSHA256Bytes(signingKey, []byte(stringToSign)))

	authVal := fmt.Sprintf(
		"%s Credential=%s/%s, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=%s",
		AWS_SIGV4_ALGORITHM, accessKey, credScope, signatureHex,
	)
	req.Header.Set("Authorization", authVal)
}

func resolveS3SigningRegion(configuredRegion string, host string) string {
	if trimmed := strings.TrimSpace(configuredRegion); trimmed != "" {
		return trimmed
	}
	return inferS3RegionFromHost(host)
}

func buildSigV4CanonicalRequest(req *http.Request, hostHeader string, amzDate string, payloadHash string) string {
	canonURI := BuildSigV4CanonicalURI(req.URL.Path)
	req.URL.RawPath = canonURI
	canonQuery := buildSigV4CanonicalQuery(req.URL.Query())
	canonHeaders := fmt.Sprintf(
		"host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n",
		strings.ToLower(strings.TrimSpace(hostHeader)), payloadHash, amzDate,
	)
	return strings.Join([]string{
		req.Method, canonURI, canonQuery, canonHeaders, "host;x-amz-content-sha256;x-amz-date", payloadHash,
	}, "\n")
}

// BuildSigV4CanonicalURI 按 / 分段对路径逐段执行严格 RFC 3986 编码，兼容空格、+、括号及中文对象键。
func BuildSigV4CanonicalURI(rawPath string) string {
	if rawPath == "" || rawPath == "/" {
		return "/"
	}
	segments := strings.Split(rawPath, "/")
	encoded := make([]string, len(segments))
	for i, seg := range segments {
		encoded[i] = SigV4URIEncode(seg)
	}
	joined := strings.Join(encoded, "/")
	if !strings.HasPrefix(joined, "/") {
		joined = "/" + joined
	}
	return joined
}

func buildSigV4CanonicalQuery(values url.Values) string {
	if len(values) == 0 {
		return ""
	}
	keys := make([]string, 0, len(values))
	for paramKey := range values {
		keys = append(keys, paramKey)
	}
	sort.Strings(keys)
	var pairs []string
	for _, paramKey := range keys {
		vals := append([]string(nil), values[paramKey]...)
		sort.Strings(vals)
		escKey := SigV4URIEncode(paramKey)
		for _, itemVal := range vals {
			pairs = append(pairs, escKey+"="+SigV4URIEncode(itemVal))
		}
	}
	return strings.Join(pairs, "&")
}

// SigV4URIEncode 严格遵循 AWS S3 RFC 3986 编码规则：仅保留 A-Z a-z 0-9 - _ . ~，其余字节一律编码为大写 %XX。
func SigV4URIEncode(raw string) string {
	if raw == "" {
		return ""
	}
	var out strings.Builder
	out.Grow(len(raw) * 2)
	rawBytes := []byte(raw)
	for i := 0; i < len(rawBytes); i++ {
		ch := rawBytes[i]
		isUnreserved := (ch >= 'A' && ch <= 'Z') ||
			(ch >= 'a' && ch <= 'z') ||
			(ch >= '0' && ch <= '9') ||
			ch == '-' || ch == '_' || ch == '.' || ch == '~'
		if isUnreserved {
			out.WriteByte(ch)
		} else {
			out.WriteByte('%')
			out.WriteByte(UPPER_HEX_DIGITS[ch>>4])
			out.WriteByte(UPPER_HEX_DIGITS[ch&0x0F])
		}
	}
	return out.String()
}

func inferS3RegionFromHost(host string) string {
	parts := strings.Split(strings.ToLower(strings.TrimSpace(host)), ".")
	for idx, seg := range parts {
		if seg == "s3" && idx+1 < len(parts) && parts[idx+1] != "amazonaws" && parts[idx+1] != "com" {
			return parts[idx+1]
		}
	}
	return AWS_SIGV4_DEFAULT_REGION
}

func deriveSigV4SigningKey(secret string, dateStamp string, region string, service string) []byte {
	dateKey := hmacSHA256Bytes([]byte("AWS4"+secret), []byte(dateStamp))
	regionKey := hmacSHA256Bytes(dateKey, []byte(region))
	serviceKey := hmacSHA256Bytes(regionKey, []byte(service))
	return hmacSHA256Bytes(serviceKey, []byte("aws4_request"))
}

func hmacSHA256Bytes(key []byte, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}

func sha256HexBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (srv *Server) loadEnabledExternalStorageCreds(ctx context.Context, storageID string) (externalStorageCreds, error) {
	if err := srv.ensureExternalStorageSchemaReady(ctx); err != nil {
		return externalStorageCreds{}, err
	}
	var creds externalStorageCreds
	var isEnabled bool
	const sqlText = `
SELECT id::text, provider, endpoint_url, COALESCE(region, ''), bucket_or_path, access_key, secret_key, is_enabled
FROM external_storages WHERE id = $1::uuid`
	if err := srv.pool.QueryRow(ctx, sqlText, storageID).Scan(
		&creds.ID, &creds.Provider, &creds.EndpointURL, &creds.Region, &creds.BucketOrPath, &creds.AccessKey, &creds.SecretKey, &isEnabled,
	); err != nil || !isEnabled {
		return externalStorageCreds{}, apperr.NotFound("enabled external storage not found")
	}
	return creds, nil
}

func (srv *Server) handleImportFromExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	if !canAccessExternalStorageDataPlane(caller.PortalType) {
		writeAppError(writer, apperr.Forbidden("only portal owner, admin, or room_admin can import from external storages"))
		return
	}
	var input struct {
		RemotePath     string `json:"remotePath"`
		TargetFolderID string `json:"targetFolderId"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	cleanRemotePath, pathErr := sanitizeStorageSubPath(input.RemotePath)
	targetFolderID := strings.TrimSpace(input.TargetFolderID)
	if pathErr != nil || cleanRemotePath == "" || targetFolderID == "" {
		writeAppError(writer, apperr.BadRequest("valid remotePath and targetFolderId are required"))
		return
	}
	creds, err := srv.loadEnabledExternalStorageCreds(req.Context(), req.PathValue("storageId"))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	srv.executeExternalStorageImport(writer, req, caller, creds, cleanRemotePath, targetFolderID)
}

type externalTransferBoundedReader struct {
	limited   io.Reader
	maxBytes  int64
	readBytes int64
}

func newExternalTransferBoundedReader(src io.Reader, maxBytes int64) io.Reader {
	return &externalTransferBoundedReader{
		limited:  io.LimitReader(src, maxBytes+1),
		maxBytes: maxBytes,
	}
}

func (reader *externalTransferBoundedReader) Read(buf []byte) (int, error) {
	numRead, err := reader.limited.Read(buf)
	reader.readBytes += int64(numRead)
	if reader.readBytes > reader.maxBytes {
		return 0, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "remote object exceeds maximum 256MB external transfer limit")
	}
	return numRead, err
}

func (srv *Server) executeExternalStorageImport(
	writer http.ResponseWriter,
	req *http.Request,
	caller auth.Principal,
	creds externalStorageCreds,
	remotePath string,
	targetFolderID string,
) {
	actor := srv.buildVFSAccessContext(req, &caller)
	if preErr := srv.precheckExternalImportAccessAndQuota(req.Context(), actor, targetFolderID); preErr != nil {
		writeAppError(writer, preErr)
		return
	}
	resp, err := fetchRemoteStorageObjectStream(req.Context(), creds, remotePath)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	defer resp.Body.Close()

	fileName := path.Base(remotePath)
	boundedBody := newExternalTransferBoundedReader(resp.Body, MAX_EXTERNAL_TRANSFER_SIZE)
	created, upErr := srv.vfsSvc.UploadOrCreateFile(req.Context(), actor, targetFolderID, fileName, storage.CONFLICT_DUPLICATE, boundedBody)
	if upErr != nil {
		writeAppError(writer, upErr)
		return
	}
	srv.publishExternalImportEvents(req, caller, creds, remotePath, targetFolderID, created)
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) publishExternalImportEvents(
	req *http.Request,
	caller auth.Principal,
	creds externalStorageCreds,
	remotePath string,
	targetFolderID string,
	created vfs.FileEntry,
) {
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "folder:content_created", "folder", targetFolderID, map[string]any{
			"fileId": created.ID, "title": created.Title,
		})
	}
	srv.emitWebhookEvent("file.uploaded", map[string]any{
		"fileId": created.ID, "folderId": targetFolderID, "title": created.Title,
		"sizeBytes": created.SizeBytes, "actorId": caller.UserID, "source": "external_storage",
	})
	srv.recordAuditSafe(req.Context(), caller, "external_storage.import", "file", created.ID, "", extractClientIP(req), map[string]any{
		"storageId": creds.ID, "provider": creds.Provider, "remotePath": remotePath, "targetFolderId": targetFolderID, "title": created.Title,
	})
}

func (srv *Server) precheckExternalImportAccessAndQuota(ctx context.Context, actor vfs.AccessContext, targetFolderID string) error {
	if srv.vfsSvc == nil {
		return apperr.Forbidden("virtual file system service unavailable")
	}
	folder, err := srv.vfsSvc.InspectWritableFolderForUpload(ctx, actor, targetFolderID)
	if err != nil {
		return err
	}
	return srv.verifyTargetFolderRemainingQuotaPositive(ctx, folder)
}

func (srv *Server) verifyTargetFolderRemainingQuotaPositive(ctx context.Context, folder vfs.FolderEntry) error {
	var tenantQuota, defRoomQuota int64
	const limitsSQL = "SELECT tenant_quota_bytes, default_room_quota_bytes FROM portal_settings WHERE singleton_id = 1"
	if err := srv.pool.QueryRow(ctx, limitsSQL).Scan(&tenantQuota, &defRoomQuota); err != nil {
		return apperr.Internal("httpapi.precheckExternalImportQuota portal limits", err)
	}
	var tenantReserved, scopeReserved int64
	if srv.vfsSvc != nil {
		tenantReserved, scopeReserved = srv.vfsSvc.ActiveReservedQuotaBytes(folder)
	}
	if tenantQuota >= 0 {
		if tenantQuota == 0 {
			return apperr.Forbidden("portal storage quota exceeded")
		}
		var totalUsed int64
		if err := srv.pool.QueryRow(ctx, "SELECT COALESCE(SUM(used_bytes), 0) FROM folders WHERE parent_id IS NULL").Scan(&totalUsed); err != nil {
			return apperr.Internal("httpapi.precheckExternalImportQuota tenant usage", err)
		}
		if totalUsed+tenantReserved >= tenantQuota {
			return apperr.Forbidden("portal storage quota exceeded")
		}
	}
	return srv.verifyPartitionRemainingQuotaPositive(ctx, folder, defRoomQuota, scopeReserved)
}

func (srv *Server) verifyPartitionRemainingQuotaPositive(
	ctx context.Context,
	folder vfs.FolderEntry,
	defRoomQuota int64,
	scopeReserved int64,
) error {
	roomID := folder.RootRoomID
	if roomID == "" && folder.RootFolderType == "room_root" {
		roomID = folder.ID
	}
	if roomID != "" {
		var roomUsed, roomQuota int64
		const roomSQL = `SELECT f.used_bytes, COALESCE(rs.quota_bytes, -2) FROM folders f LEFT JOIN room_settings rs ON rs.room_id = f.id WHERE f.id = $1::uuid`
		if err := srv.pool.QueryRow(ctx, roomSQL, roomID).Scan(&roomUsed, &roomQuota); err != nil {
			return apperr.Internal("httpapi.precheckExternalImportQuota room", err)
		}
		effLimit := roomQuota
		if effLimit == UNLIMITED_ROOM_QUOTA_SENTINEL {
			effLimit = defRoomQuota
		}
		if effLimit >= 0 && (effLimit == 0 || roomUsed+scopeReserved >= effLimit) {
			return apperr.Forbidden("room storage quota exceeded")
		}
		return nil
	}
	if folder.RootFolderType == "user_root" {
		return srv.verifyPersonalRemainingQuotaPositive(ctx, folder.OwnerID, scopeReserved)
	}
	return nil
}

func (srv *Server) verifyPersonalRemainingQuotaPositive(ctx context.Context, ownerUserID string, scopeReserved int64) error {
	var userQuota, usedInMy, usedInTrash int64
	if err := srv.pool.QueryRow(ctx, "SELECT quota_bytes FROM users WHERE id = $1::uuid", ownerUserID).Scan(&userQuota); err != nil {
		return apperr.Internal("httpapi.precheckExternalImportQuota user quota", err)
	}
	if userQuota < 0 {
		return nil
	}
	if userQuota == 0 {
		return apperr.Forbidden("personal storage quota exceeded")
	}
	const usedSQL = `
SELECT
    COALESCE((SELECT used_bytes FROM folders WHERE id = (SELECT folder_id FROM bunch_roots WHERE right_node = 'files/my/' || $1)), 0),
    COALESCE((SELECT used_bytes FROM folders WHERE id = (SELECT folder_id FROM bunch_roots WHERE right_node = 'files/trash/' || $1)), 0)`
	if err := srv.pool.QueryRow(ctx, usedSQL, ownerUserID).Scan(&usedInMy, &usedInTrash); err != nil {
		return apperr.Internal("httpapi.precheckExternalImportQuota personal usage", err)
	}
	if usedInMy+usedInTrash+scopeReserved >= userQuota {
		return apperr.Forbidden("personal storage quota exceeded")
	}
	return nil
}

func fetchRemoteStorageObjectStream(ctx context.Context, creds externalStorageCreds, remotePath string) (*http.Response, error) {
	targetURL, urlErr := buildSafeRemoteStorageObjectURL(creds.Provider, creds.EndpointURL, creds.BucketOrPath, remotePath)
	if urlErr != nil {
		return nil, urlErr
	}
	reqCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		cancel()
		return nil, apperr.BadRequest("invalid remote storage object URL")
	}
	attachExternalStorageAuthWithRegionAndBody(httpReq, creds.Provider, creds.Region, creds.AccessKey, creds.SecretKey, nil)
	resp, err := security.NewSafeOutboundHTTPClient(45 * time.Second).Do(httpReq)
	if err != nil {
		cancel()
		return nil, apperr.BadRequest("remote storage unreachable: " + err.Error())
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		resp.Body.Close()
		cancel()
		return nil, apperr.BadRequest("remote storage returned HTTP " + resp.Status)
	}
	if resp.ContentLength > MAX_EXTERNAL_TRANSFER_SIZE {
		resp.Body.Close()
		cancel()
		return nil, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "remote object exceeds maximum 256MB external transfer limit")
	}
	resp.Body = &contextBoundReadCloser{ReadCloser: resp.Body, cancelFn: cancel}
	return resp, nil
}

type contextBoundReadCloser struct {
	io.ReadCloser
	cancelFn context.CancelFunc
}

func (wrapper *contextBoundReadCloser) Close() error {
	err := wrapper.ReadCloser.Close()
	wrapper.cancelFn()
	return err
}

func (srv *Server) handleExportToExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	if !canAccessExternalStorageDataPlane(caller.PortalType) {
		writeAppError(writer, apperr.Forbidden("only portal owner, admin, or room_admin can export to external storages"))
		return
	}
	var input struct {
		FileID     string `json:"fileId"`
		RemotePath string `json:"remotePath"`
		Overwrite  *bool  `json:"overwrite"`
	}
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	fileID := strings.TrimSpace(input.FileID)
	if fileID == "" {
		writeAppError(writer, apperr.BadRequest("fileId is required"))
		return
	}
	creds, err := srv.loadEnabledExternalStorageCreds(req.Context(), req.PathValue("storageId"))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	allowOverwrite := input.Overwrite == nil || *input.Overwrite
	srv.executeExternalStorageExport(writer, req, caller, creds, fileID, input.RemotePath, allowOverwrite)
}

func (srv *Server) executeExternalStorageExport(
	writer http.ResponseWriter,
	req *http.Request,
	caller auth.Principal,
	creds externalStorageCreds,
	fileID string,
	rawRemotePath string,
	allowOverwrite bool,
) {
	actor := srv.buildVFSAccessContext(req, &caller)
	fileMeta, fileHandle, err := srv.vfsSvc.OpenFileForDownload(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	defer fileHandle.Close()
	if !fileMeta.Capabilities.CanDownload {
		writeAppError(writer, apperr.Forbidden("downloading or exporting is disabled by room policy, watermark, or external link setting"))
		return
	}

	actualSize, sizeErr := validateExportFileSizeWithinLimit(fileMeta, fileHandle)
	if sizeErr != nil {
		writeAppError(writer, sizeErr)
		return
	}
	destRel, pathErr := resolveExportRemoteSubPath(rawRemotePath, fileMeta.Title)
	if pathErr != nil {
		writeAppError(writer, pathErr)
		return
	}
	if upErr := streamFileToRemoteStorage(req.Context(), creds, destRel, fileMeta.MimeType, fileHandle, actualSize, allowOverwrite); upErr != nil {
		writeAppError(writer, upErr)
		return
	}
	srv.publishExternalExportEvents(req, caller, creds, destRel, fileMeta)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"exported": true, "fileId": fileMeta.ID, "remotePath": destRel})
}

func validateExportFileSizeWithinLimit(fileMeta vfs.FileEntry, fileHandle *os.File) (int64, error) {
	if fileMeta.SizeBytes > MAX_EXTERNAL_TRANSFER_SIZE {
		return 0, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "file exceeds maximum 256MB external export limit")
	}
	statInfo, statErr := fileHandle.Stat()
	if statErr != nil {
		return 0, apperr.Internal("httpapi.validateExportFileSizeWithinLimit stat", statErr)
	}
	if statInfo.Size() > MAX_EXTERNAL_TRANSFER_SIZE {
		return 0, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "file exceeds maximum 256MB external export limit")
	}
	return statInfo.Size(), nil
}

func (srv *Server) publishExternalExportEvents(
	req *http.Request,
	caller auth.Principal,
	creds externalStorageCreds,
	destRel string,
	fileMeta vfs.FileEntry,
) {
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "file:exported", "file", fileMeta.ID, map[string]any{
			"fileId": fileMeta.ID, "remotePath": destRel,
		})
	}
	srv.emitWebhookEvent("file.exported", map[string]any{
		"fileId": fileMeta.ID, "title": fileMeta.Title, "remotePath": destRel, "actorId": caller.UserID, "provider": creds.Provider,
	})
	srv.recordAuditSafe(req.Context(), caller, "external_storage.export", "file", fileMeta.ID, "", extractClientIP(req), map[string]any{
		"storageId": creds.ID, "provider": creds.Provider, "remotePath": destRel, "title": fileMeta.Title,
	})
}

func resolveExportRemoteSubPath(rawRemote string, fallbackTitle string) (string, error) {
	trimmed := strings.TrimSpace(rawRemote)
	if trimmed == "" || trimmed == "/" {
		return sanitizeStorageSubPath(fallbackTitle)
	}
	if strings.HasSuffix(trimmed, "/") {
		return sanitizeStorageSubPath(trimmed + fallbackTitle)
	}
	return sanitizeStorageSubPath(trimmed)
}

func streamFileToRemoteStorage(
	ctx context.Context,
	creds externalStorageCreds,
	remoteSubPath string,
	mimeType string,
	fileHandle *os.File,
	sizeBytes int64,
	allowOverwrite bool,
) error {
	targetURL, urlErr := buildSafeRemoteStorageObjectURL(creds.Provider, creds.EndpointURL, creds.BucketOrPath, remoteSubPath)
	if urlErr != nil {
		return urlErr
	}
	if !allowOverwrite {
		if existsErr := ensureRemoteObjectAbsentBeforeExport(ctx, creds, targetURL); existsErr != nil {
			return existsErr
		}
	}
	payloadHash := ""
	if creds.Provider == "s3" {
		computedHash, hashErr := computeBoundedFileSHA256AndRewind(fileHandle, sizeBytes)
		if hashErr != nil {
			return hashErr
		}
		payloadHash = computedHash
	}
	return executeRemoteStoragePutStream(ctx, creds, targetURL, mimeType, fileHandle, sizeBytes, payloadHash, allowOverwrite)
}

func ensureRemoteObjectAbsentBeforeExport(ctx context.Context, creds externalStorageCreds, targetURL string) error {
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	headReq, err := http.NewRequestWithContext(reqCtx, http.MethodHead, targetURL, nil)
	if err != nil {
		return apperr.BadRequest("invalid remote storage target URL")
	}
	attachExternalStorageAuthWithRegionAndBody(headReq, creds.Provider, creds.Region, creds.AccessKey, creds.SecretKey, nil)
	resp, err := security.NewSafeOutboundHTTPClient(15 * time.Second).Do(headReq)
	if err != nil {
		return apperr.BadRequest("remote storage probe failed: " + err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return apperr.Conflict("remote object already exists; confirm overwrite to replace it")
	}
	return nil
}

func executeRemoteStoragePutStream(
	ctx context.Context,
	creds externalStorageCreds,
	targetURL string,
	mimeType string,
	fileHandle *os.File,
	sizeBytes int64,
	payloadHash string,
	allowOverwrite bool,
) error {
	reqCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	bodyStream := io.LimitReader(fileHandle, sizeBytes)
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPut, targetURL, bodyStream)
	if err != nil {
		return apperr.BadRequest("invalid remote storage upload URL")
	}
	httpReq.ContentLength = sizeBytes
	if strings.TrimSpace(mimeType) != "" {
		httpReq.Header.Set("Content-Type", mimeType)
	}
	if !allowOverwrite {
		httpReq.Header.Set("If-None-Match", "*")
	}
	attachExternalStorageStreamAuth(httpReq, creds, payloadHash)
	resp, err := security.NewSafeOutboundHTTPClient(60 * time.Second).Do(httpReq)
	if err != nil {
		return apperr.BadRequest("remote storage upload failed: " + err.Error())
	}
	defer resp.Body.Close()
	if !allowOverwrite && (resp.StatusCode == http.StatusPreconditionFailed || resp.StatusCode == http.StatusConflict) {
		return apperr.Conflict("remote object already exists; confirm overwrite to replace it")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return apperr.BadRequest("remote storage upload returned HTTP " + resp.Status)
	}
	return nil
}

func computeBoundedFileSHA256AndRewind(fileHandle *os.File, expectedSize int64) (string, error) {
	if expectedSize > MAX_EXTERNAL_TRANSFER_SIZE {
		return "", apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "file exceeds maximum 256MB S3 transfer limit")
	}
	if _, seekErr := fileHandle.Seek(0, io.SeekStart); seekErr != nil {
		return "", apperr.Internal("httpapi.computeBoundedFileSHA256AndRewind seek start", seekErr)
	}
	hasher := sha256.New()
	buf := make([]byte, 32*1024)
	copied, copyErr := io.CopyBuffer(hasher, io.LimitReader(fileHandle, MAX_EXTERNAL_TRANSFER_SIZE+1), buf)
	if copyErr != nil {
		return "", apperr.Internal("httpapi.computeBoundedFileSHA256AndRewind hash", copyErr)
	}
	if copied > MAX_EXTERNAL_TRANSFER_SIZE {
		return "", apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "file exceeds maximum 256MB S3 transfer limit")
	}
	if _, seekErr := fileHandle.Seek(0, io.SeekStart); seekErr != nil {
		return "", apperr.Internal("httpapi.computeBoundedFileSHA256AndRewind rewind", seekErr)
	}
	return hex.EncodeToString(hasher.Sum(nil)), nil
}

func attachExternalStorageStreamAuth(req *http.Request, creds externalStorageCreds, payloadHash string) {
	if strings.TrimSpace(creds.AccessKey) == "" {
		return
	}
	if creds.Provider == "s3" {
		signS3RequestV4WithRegionAndPayloadHash(req, creds.AccessKey, creds.SecretKey, creds.Region, payloadHash)
		return
	}
	req.SetBasicAuth(creds.AccessKey, creds.SecretKey)
}

func attachExternalStorageAuthHeadersWithBody(req *http.Request, provider string, accessKey string, secretKey string, payload []byte) {
	attachExternalStorageAuthWithRegionAndBody(req, provider, "", accessKey, secretKey, payload)
}

func attachExternalStorageAuthWithRegionAndBody(
	req *http.Request,
	provider string,
	region string,
	accessKey string,
	secretKey string,
	payload []byte,
) {
	if strings.TrimSpace(accessKey) == "" {
		return
	}
	if provider == "s3" {
		if len(payload) > MAX_S3_SAFE_INMEM_BUFFER_SIZE {
			return
		}
		signS3RequestV4WithRegionAndPayloadHash(req, accessKey, secretKey, region, sha256HexBytes(payload))
		return
	}
	req.SetBasicAuth(accessKey, secretKey)
}
