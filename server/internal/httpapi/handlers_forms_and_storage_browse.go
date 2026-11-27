package httpapi

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
)

type formSubmissionRecordView struct {
	ID             string            `json:"id"`
	ResultNumber   int               `json:"resultNumber"`
	SubmitterLabel string            `json:"submitterLabel"`
	ResultFileID   string            `json:"resultFileId"`
	Fields         map[string]string `json:"fields"`
	FieldOrder     []string          `json:"fieldOrder,omitempty"`
	SubmittedAt    time.Time         `json:"submittedAt"`
}

type externalStorageEntryView struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	IsDirectory bool   `json:"isDirectory"`
	SizeBytes   int64  `json:"sizeBytes"`
}

func (srv *Server) handleListFormSubmissions(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	srv.handleListFormSubmissionsVFS(writer, req, srv.buildVFSAccessContext(req, &caller))
}

func (srv *Server) handleListFormSubmissionsVFS(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	if srv.vfsSvc != nil {
		if err := srv.vfsSvc.VerifyCanInspectFormSubmissions(req.Context(), actor, fileID); err != nil {
			writeAppError(writer, err)
			return
		}
	}
	items, err := srv.queryFormSubmissionViews(req.Context(), fileID, req.URL.Query().Get("limit"))
	if err != nil {
		writeAppError(writer, err)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, items)
}

const (
	DEFAULT_FORM_SUBMISSIONS_QUERY_LIMIT = 100
	MAX_FORM_SUBMISSIONS_QUERY_LIMIT     = 2000
)

func (srv *Server) queryFormSubmissionViews(ctx context.Context, fileID string, rawLimit string) ([]formSubmissionRecordView, error) {
	limitVal := resolveFormSubmissionsQueryLimit(rawLimit)
	baseSQL := `
SELECT id::text, result_number, COALESCE(submitter_label, ''), result_file_id::text, fields_json, submitted_at
FROM form_submissions WHERE template_file_id = $1::uuid ORDER BY result_number DESC LIMIT $2`
	savedOrder := srv.querySavedFormFieldOrder(ctx, fileID)
	items, err := srv.scanFormSubmissionRows(ctx, baseSQL, fileID, limitVal)
	if err == nil && len(savedOrder) > 0 {
		for idx := range items {
			items[idx].FieldOrder = savedOrder
		}
	}
	return items, err
}

func resolveFormSubmissionsQueryLimit(rawLimit string) int {
	trimmed := strings.TrimSpace(rawLimit)
	if trimmed == "" {
		return DEFAULT_FORM_SUBMISSIONS_QUERY_LIMIT
	}
	if strings.EqualFold(trimmed, "all") {
		return MAX_FORM_SUBMISSIONS_QUERY_LIMIT
	}
	parsed, err := strconv.Atoi(trimmed)
	if err != nil || parsed <= 0 {
		return DEFAULT_FORM_SUBMISSIONS_QUERY_LIMIT
	}
	if parsed > MAX_FORM_SUBMISSIONS_QUERY_LIMIT {
		return MAX_FORM_SUBMISSIONS_QUERY_LIMIT
	}
	return parsed
}

func (srv *Server) querySavedFormFieldOrder(ctx context.Context, fileID string) []string {
	var rawProp []byte
	if err := srv.pool.QueryRow(ctx, "SELECT data_json FROM form_properties WHERE file_id = $1::uuid", fileID).Scan(&rawProp); err != nil {
		return nil
	}
	var parsed struct {
		FieldOrder []string `json:"fieldOrder"`
	}
	if json.Unmarshal(rawProp, &parsed) != nil || len(parsed.FieldOrder) == 0 {
		return nil
	}
	return parsed.FieldOrder
}

func (srv *Server) scanFormSubmissionRows(ctx context.Context, sqlText string, args ...any) ([]formSubmissionRecordView, error) {
	rows, err := srv.pool.Query(ctx, sqlText, args...)
	if err != nil {
		return nil, apperr.Internal("httpapi.handleListFormSubmissions query", err)
	}
	defer rows.Close()
	items := make([]formSubmissionRecordView, 0)
	for rows.Next() {
		var rec formSubmissionRecordView
		var rawFields []byte
		if rows.Scan(&rec.ID, &rec.ResultNumber, &rec.SubmitterLabel, &rec.ResultFileID, &rawFields, &rec.SubmittedAt) != nil {
			continue
		}
		rec.Fields = map[string]string{}
		if json.Unmarshal(rawFields, &rec.Fields) != nil {
			rec.Fields = map[string]string{}
		}
		items = append(items, rec)
	}
	return items, rows.Err()
}

func (srv *Server) handleBrowseExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !canAccessExternalStorageDataPlane(caller.PortalType) {
		writeAppError(writer, apperr.Forbidden("only portal owner, admin, or room_admin can browse external storages"))
		return
	}
	storageID := req.PathValue("storageId")
	subPath, pathErr := sanitizeStorageSubPath(req.URL.Query().Get("path"))
	if pathErr != nil {
		writeAppError(writer, pathErr)
		return
	}
	creds, err := srv.loadEnabledExternalStorageCreds(req.Context(), storageID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if req.URL.Query().Get("download") == "1" && subPath != "" {
		srv.proxyExternalStorageFileDownload(writer, req, caller, creds, subPath)
		return
	}
	entries, remoteStatus := fetchRemoteStorageEntriesWithCreds(req.Context(), creds, subPath)
	writeJSONSuccess(writer, http.StatusOK, map[string]any{
		"provider": creds.Provider,
		"path":     subPath,
		"status":   remoteStatus,
		"entries":  entries,
	})
}

const MAX_INMEM_DOWNLOAD_STAGE_BYTES = 8 * 1024 * 1024

func (srv *Server) proxyExternalStorageFileDownload(
	writer http.ResponseWriter,
	req *http.Request,
	caller auth.Principal,
	creds externalStorageCreds,
	subPath string,
) {
	extendStreamWriteDeadline(writer, LONG_STREAM_IO_TIMEOUT)
	resp, openErr := openRemoteExternalDownloadStream(req.Context(), creds, subPath)
	if openErr != nil {
		writeAppError(writer, openErr)
		return
	}
	defer resp.Body.Close()

	spillDir := srv.resolveExternalSpillTempDir()
	headBytes, tempFile, totalBytes, stageErr := stageBoundedExternalDownload(resp.Body, spillDir)
	if stageErr != nil {
		writeAppError(writer, stageErr)
		return
	}
	if tempFile != nil {
		defer cleanupTempDownloadStageFile(tempFile)
	}
	fileName := path.Base(subPath)
	writer.Header().Set("Content-Type", "application/octet-stream")
	writer.Header().Set("Content-Length", strconv.FormatInt(totalBytes, 10))
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", fileName))
	writer.WriteHeader(http.StatusOK)
	if !flushStagedExternalDownload(writer, headBytes, tempFile) {
		return
	}
	srv.recordAuditSafe(req.Context(), caller, "external_storage.download", "external_storage", creds.ID, "", extractClientIP(req), map[string]any{
		"storageId": creds.ID, "provider": creds.Provider, "remotePath": subPath, "fileName": fileName,
	})
}

func openRemoteExternalDownloadStream(
	ctx context.Context,
	creds externalStorageCreds,
	subPath string,
) (*http.Response, error) {
	targetURL, urlErr := buildSafeRemoteStorageObjectURL(creds.Provider, creds.EndpointURL, creds.BucketOrPath, subPath)
	if urlErr != nil {
		return nil, urlErr
	}
	reqCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		cancel()
		return nil, apperr.BadRequest("invalid storage object url")
	}
	attachExternalStorageAuthWithRegionAndBody(httpReq, creds.Provider, creds.Region, creds.AccessKey, creds.SecretKey, nil)
	resp, err := security.NewSafeOutboundHTTPClient(60 * time.Second).Do(httpReq)
	if err != nil {
		cancel()
		return nil, apperr.BadRequest("remote storage unreachable: " + err.Error())
	}
	if resp.StatusCode >= 400 {
		resp.Body.Close()
		cancel()
		return nil, apperr.BadRequest("remote storage HTTP " + resp.Status)
	}
	if resp.ContentLength > MAX_EXTERNAL_TRANSFER_SIZE {
		resp.Body.Close()
		cancel()
		return nil, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "remote object exceeds maximum 256MB external transfer limit")
	}
	resp.Body = &contextBoundReadCloser{ReadCloser: resp.Body, cancelFn: cancel}
	return resp, nil
}

func (srv *Server) resolveExternalSpillTempDir() string {
	if srv != nil && srv.blobStore != nil && strings.TrimSpace(srv.blobStore.TempDir()) != "" {
		return srv.blobStore.TempDir()
	}
	if srv != nil && strings.TrimSpace(srv.cfg.StorageRootDir) != "" {
		candidate := filepath.Join(filepath.Clean(srv.cfg.StorageRootDir), "tmp")
		if err := os.MkdirAll(candidate, 0o750); err == nil {
			return candidate
		}
	}
	return ""
}

func stageBoundedExternalDownload(body io.Reader, tempDir string) ([]byte, *os.File, int64, error) {
	limited := io.LimitReader(body, MAX_EXTERNAL_TRANSFER_SIZE+1)
	headBytes, err := io.ReadAll(io.LimitReader(limited, MAX_INMEM_DOWNLOAD_STAGE_BYTES+1))
	if err != nil {
		return nil, nil, 0, apperr.BadRequest("failed reading remote storage stream: " + err.Error())
	}
	if int64(len(headBytes)) <= MAX_INMEM_DOWNLOAD_STAGE_BYTES {
		return headBytes, nil, int64(len(headBytes)), nil
	}
	return spillRemainingDownloadToTemp(headBytes, limited, tempDir)
}

func spillRemainingDownloadToTemp(headBytes []byte, remaining io.Reader, tempDir string) ([]byte, *os.File, int64, error) {
	tempFile, err := os.CreateTemp(tempDir, "docspace-ext-dl-*")
	if err != nil && tempDir != "" {
		tempFile, err = os.CreateTemp("", "docspace-ext-dl-*")
	}
	if err != nil {
		return nil, nil, 0, apperr.Internal("httpapi.spillRemainingDownloadToTemp create temp", err)
	}
	copied, copyErr := io.Copy(tempFile, remaining)
	if copyErr != nil {
		cleanupTempDownloadStageFile(tempFile)
		return nil, nil, 0, apperr.BadRequest("failed streaming remote storage object: " + copyErr.Error())
	}
	totalBytes := int64(len(headBytes)) + copied
	if totalBytes > MAX_EXTERNAL_TRANSFER_SIZE {
		cleanupTempDownloadStageFile(tempFile)
		return nil, nil, 0, apperr.New(apperr.CODE_BAD_REQUEST, http.StatusRequestEntityTooLarge, "remote object exceeds maximum 256MB external transfer limit")
	}
	if _, seekErr := tempFile.Seek(0, io.SeekStart); seekErr != nil {
		cleanupTempDownloadStageFile(tempFile)
		return nil, nil, 0, apperr.Internal("httpapi.spillRemainingDownloadToTemp rewind", seekErr)
	}
	return headBytes, tempFile, totalBytes, nil
}

func flushStagedExternalDownload(writer http.ResponseWriter, headBytes []byte, tempFile *os.File) bool {
	if len(headBytes) > 0 {
		if _, err := writer.Write(headBytes); err != nil {
			return false
		}
	}
	if tempFile != nil {
		if _, err := io.Copy(writer, tempFile); err != nil {
			return false
		}
	}
	return true
}

func cleanupTempDownloadStageFile(tempFile *os.File) {
	if tempFile == nil {
		return
	}
	tempPath := tempFile.Name()
	if closeErr := tempFile.Close(); closeErr != nil {
		slog.Warn("close staged download temp file failed", "err", closeErr)
	}
	if rmErr := os.Remove(tempPath); rmErr != nil && !os.IsNotExist(rmErr) {
		slog.Warn("remove staged download temp file failed", "err", rmErr)
	}
}

func buildSafeRemoteStorageObjectURL(provider string, endpoint string, bucketOrPath string, subPath string) (string, error) {
	cleanEndpoint := strings.TrimSpace(endpoint)
	if cleanEndpoint == "" || containsControlChars(cleanEndpoint) || strings.ContainsAny(cleanEndpoint, "?#") {
		return "", apperr.BadRequest("invalid external storage endpoint URL")
	}
	cleanSub, subErr := sanitizeStorageSubPath(subPath)
	if subErr != nil || cleanSub == "" {
		return "", apperr.BadRequest("invalid remote storage object path")
	}
	baseEndpoint := strings.TrimRight(cleanEndpoint, "/")
	if provider == "s3" {
		bucketName, mountPrefix, splitErr := splitS3BucketAndMountPrefix(bucketOrPath)
		if splitErr != nil || bucketName == "" {
			return "", apperr.BadRequest("invalid S3 bucket or mount prefix")
		}
		fullKey := mountPrefix + cleanSub
		return appendEncodedSegments(baseEndpoint+"/"+SigV4URIEncode(bucketName), fullKey), nil
	}
	return buildSafeWebDAVURL(baseEndpoint, bucketOrPath, cleanSub, false)
}

func buildRemoteStorageObjectURL(endpoint string, bucketOrPath string, subPath string) string {
	resolved, err := buildSafeRemoteStorageObjectURL("", endpoint, bucketOrPath, subPath)
	if err != nil {
		return ""
	}
	return resolved
}

func appendEncodedSegments(baseURL string, cleanRelPath string) string {
	targetURL := baseURL
	for _, seg := range strings.Split(cleanRelPath, "/") {
		if seg != "" {
			targetURL += "/" + SigV4URIEncode(seg)
		}
	}
	return targetURL
}

func buildSafeWebDAVURL(baseEndpoint string, rootPath string, subPath string, trailingSlash bool) (string, error) {
	targetURL := strings.TrimRight(baseEndpoint, "/")
	if strings.TrimSpace(rootPath) != "" {
		cleanRoot, rootErr := sanitizeStorageSubPath(rootPath)
		if rootErr != nil {
			return "", rootErr
		}
		if cleanRoot != "" {
			targetURL = appendEncodedSegments(targetURL, cleanRoot)
		}
	}
	if strings.TrimSpace(subPath) != "" {
		cleanSub, subErr := sanitizeStorageSubPath(subPath)
		if subErr != nil {
			return "", subErr
		}
		if cleanSub != "" {
			targetURL = appendEncodedSegments(targetURL, cleanSub)
		}
	}
	if trailingSlash && !strings.HasSuffix(targetURL, "/") {
		targetURL += "/"
	}
	return targetURL, nil
}

func attachExternalStorageAuthHeaders(req *http.Request, provider string, _ string, _ string, accessKey string, secretKey string) {
	attachExternalStorageAuthHeadersWithBody(req, provider, accessKey, secretKey, nil)
}

func sanitizeStorageSubPath(raw string) (string, error) {
	if containsControlChars(raw) || strings.ContainsAny(raw, "\\?#") {
		return "", apperr.BadRequest("invalid storage browse path")
	}
	if containsForbiddenPercentSequence(raw) {
		return "", apperr.BadRequest("encoded path traversal or control sequence is forbidden")
	}
	trimmed := strings.Trim(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return "", nil
	}
	if unescaped, err := url.PathUnescape(trimmed); err == nil && unescaped != trimmed {
		if err := verifyPlainSegmentsNoTraversal(unescaped); err != nil {
			return "", err
		}
	}
	if err := verifyPlainSegmentsNoTraversal(trimmed); err != nil {
		return "", err
	}
	return trimmed, nil
}

func verifyPlainSegmentsNoTraversal(candidate string) error {
	if containsControlChars(candidate) || strings.ContainsAny(candidate, "\\?#") || containsForbiddenPercentSequence(candidate) {
		return apperr.BadRequest("invalid storage path segment")
	}
	for _, seg := range strings.Split(candidate, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return apperr.BadRequest("path traversal segment is forbidden")
		}
	}
	return nil
}

func containsControlChars(raw string) bool {
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if ch < 0x20 || ch == 0x7f {
			return true
		}
	}
	return false
}

func containsForbiddenPercentSequence(raw string) bool {
	lower := strings.ToLower(raw)
	for _, token := range []string{"%2e", "%2f", "%5c", "%00", "%252e", "%252f", "%255c", "%2500"} {
		if strings.Contains(lower, token) {
			return true
		}
	}
	for i := 0; i+2 < len(lower); i++ {
		if lower[i] != '%' {
			continue
		}
		hiVal, okHi := decodeHexNibble(lower[i+1])
		loVal, okLo := decodeHexNibble(lower[i+2])
		if !okHi || !okLo {
			continue
		}
		decoded := (hiVal << 4) | loVal
		if decoded < 0x20 || decoded == 0x7f || decoded == '.' || decoded == '/' || decoded == '\\' || decoded == '?' || decoded == '#' {
			return true
		}
	}
	return false
}

func decodeHexNibble(ch byte) (byte, bool) {
	if ch >= '0' && ch <= '9' {
		return ch - '0', true
	}
	if ch >= 'a' && ch <= 'f' {
		return ch - 'a' + 10, true
	}
	return 0, false
}

func splitS3BucketAndMountPrefix(bucketOrPath string) (string, string, error) {
	if containsControlChars(bucketOrPath) || strings.ContainsAny(bucketOrPath, "\\?#") || containsForbiddenPercentSequence(bucketOrPath) {
		return "", "", apperr.BadRequest("invalid S3 bucketOrPath")
	}
	cleaned := strings.Trim(strings.TrimSpace(bucketOrPath), "/")
	if cleaned == "" {
		return "", "", apperr.BadRequest("S3 bucket name is required")
	}
	slashIdx := strings.IndexByte(cleaned, '/')
	if slashIdx < 0 {
		if cleaned == "." || cleaned == ".." {
			return "", "", apperr.BadRequest("invalid S3 bucket name")
		}
		return cleaned, "", nil
	}
	bucketName := cleaned[:slashIdx]
	if bucketName == "" || bucketName == "." || bucketName == ".." {
		return "", "", apperr.BadRequest("invalid S3 bucket name")
	}
	cleanSub, err := sanitizeStorageSubPath(cleaned[slashIdx+1:])
	if err != nil || cleanSub == "" {
		return "", "", apperr.BadRequest("invalid S3 mount prefix")
	}
	return bucketName, cleanSub + "/", nil
}

func fetchRemoteStorageEntriesWithCreds(
	ctx context.Context,
	creds externalStorageCreds,
	subPath string,
) ([]externalStorageEntryView, string) {
	if creds.Provider == "s3" {
		return fetchS3ListEntriesWithRegion(ctx, creds.EndpointURL, creds.Region, creds.BucketOrPath, subPath, creds.AccessKey, creds.SecretKey)
	}
	return fetchWebDAVEntries(ctx, creds.EndpointURL, creds.BucketOrPath, subPath, creds.AccessKey, creds.SecretKey)
}

func fetchRemoteStorageEntries(
	ctx context.Context,
	provider string,
	endpoint string,
	bucketOrPath string,
	subPath string,
	accessKey string,
	secretKey string,
) ([]externalStorageEntryView, string) {
	if provider == "s3" {
		return fetchS3ListEntriesWithRegion(ctx, endpoint, "", bucketOrPath, subPath, accessKey, secretKey)
	}
	return fetchWebDAVEntries(ctx, endpoint, bucketOrPath, subPath, accessKey, secretKey)
}

func fetchWebDAVEntries(
	ctx context.Context,
	endpoint string,
	rootPath string,
	subPath string,
	accessKey string,
	secretKey string,
) ([]externalStorageEntryView, string) {
	cleanEndpoint := strings.TrimSpace(endpoint)
	if cleanEndpoint == "" || containsControlChars(cleanEndpoint) || strings.ContainsAny(cleanEndpoint, "?#") {
		return []externalStorageEntryView{}, "invalid_url"
	}
	targetURL, urlErr := buildSafeWebDAVURL(cleanEndpoint, rootPath, subPath, true)
	if urlErr != nil {
		return []externalStorageEntryView{}, "invalid_url"
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, "PROPFIND", targetURL, nil)
	if err != nil {
		return []externalStorageEntryView{}, "invalid_url"
	}
	httpReq.Header.Set("Depth", "1")
	if accessKey != "" {
		httpReq.SetBasicAuth(accessKey, secretKey)
	}
	resp, err := security.NewSafeOutboundHTTPClient(10 * time.Second).Do(httpReq)
	if err != nil {
		return []externalStorageEntryView{}, "unreachable"
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if readErr != nil || resp.StatusCode >= 400 {
		return []externalStorageEntryView{}, "http_" + resp.Status
	}
	return parseWebDAVMultiStatus(raw, subPath), "connected"
}

func parseWebDAVMultiStatus(xmlBytes []byte, currentPath string) []externalStorageEntryView {
	type davResp struct {
		Href string `xml:"href"`
	}
	type multiStatus struct {
		Responses []davResp `xml:"response"`
	}
	var parsed multiStatus
	if err := xml.Unmarshal(xmlBytes, &parsed); err != nil {
		return []externalStorageEntryView{}
	}
	out := make([]externalStorageEntryView, 0)
	for idx, item := range parsed.Responses {
		if idx == 0 {
			continue
		}
		trimmed := strings.TrimRight(item.Href, "/")
		parts := strings.Split(trimmed, "/")
		name := parts[len(parts)-1]
		if unesc, err := url.PathUnescape(name); err == nil {
			name = unesc
		}
		if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\?#") || containsControlChars(name) {
			continue
		}
		isDir := strings.HasSuffix(item.Href, "/")
		nextPath := name
		if currentPath != "" {
			nextPath = currentPath + "/" + name
		}
		if cleanRel, relErr := sanitizeStorageSubPath(nextPath); relErr == nil && cleanRel != "" {
			out = append(out, externalStorageEntryView{Name: name, Path: cleanRel, IsDirectory: isDir})
		}
	}
	return out
}

func fetchS3ListEntriesWithRegion(
	ctx context.Context,
	endpoint string,
	region string,
	bucketOrPath string,
	subPath string,
	accessKey string,
	secretKey string,
) ([]externalStorageEntryView, string) {
	cleanEndpoint := strings.TrimSpace(endpoint)
	if cleanEndpoint == "" || containsControlChars(cleanEndpoint) || strings.ContainsAny(cleanEndpoint, "?#") {
		return []externalStorageEntryView{}, "invalid_url"
	}
	bucketName, mountPrefix, splitErr := splitS3BucketAndMountPrefix(bucketOrPath)
	if splitErr != nil || bucketName == "" {
		return []externalStorageEntryView{}, "invalid_url"
	}
	effectivePrefix := mountPrefix
	if subPath != "" {
		effectivePrefix = mountPrefix + subPath + "/"
	}
	listURL := strings.TrimRight(cleanEndpoint, "/") + "/" + SigV4URIEncode(bucketName) +
		"?list-type=2&delimiter=%2F&prefix=" + SigV4URIEncode(effectivePrefix)
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, listURL, nil)
	if err != nil {
		return []externalStorageEntryView{}, "invalid_url"
	}
	attachExternalStorageAuthWithRegionAndBody(httpReq, "s3", region, accessKey, secretKey, nil)
	resp, err := security.NewSafeOutboundHTTPClient(10 * time.Second).Do(httpReq)
	if err != nil {
		return []externalStorageEntryView{}, "unreachable"
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if readErr != nil || resp.StatusCode >= 400 {
		return []externalStorageEntryView{}, "http_" + resp.Status
	}
	return parseS3ListBucketResult(raw, mountPrefix, effectivePrefix), "connected"
}

func parseS3ListBucketResult(xmlBytes []byte, mountPrefix string, effectivePrefix string) []externalStorageEntryView {
	type s3Result struct {
		CommonPrefixes []struct {
			Prefix string `xml:"Prefix"`
		} `xml:"CommonPrefixes"`
		Contents []struct {
			Key  string `xml:"Key"`
			Size int64  `xml:"Size"`
		} `xml:"Contents"`
	}
	var parsed s3Result
	if err := xml.Unmarshal(xmlBytes, &parsed); err != nil {
		return []externalStorageEntryView{}
	}
	out := make([]externalStorageEntryView, 0)
	for _, cp := range parsed.CommonPrefixes {
		if name, relPath, ok := extractSandboxedS3Entry(cp.Prefix, mountPrefix, effectivePrefix, true); ok {
			out = append(out, externalStorageEntryView{Name: name, Path: relPath, IsDirectory: true})
		}
	}
	for _, obj := range parsed.Contents {
		if name, relPath, ok := extractSandboxedS3Entry(obj.Key, mountPrefix, effectivePrefix, false); ok {
			out = append(out, externalStorageEntryView{Name: name, Path: relPath, IsDirectory: false, SizeBytes: obj.Size})
		}
	}
	return out
}

func extractSandboxedS3Entry(rawKey string, mountPrefix string, effectivePrefix string, isDir bool) (string, string, bool) {
	if rawKey == "" || rawKey == effectivePrefix || (!isDir && strings.HasSuffix(rawKey, "/")) {
		return "", "", false
	}
	if containsControlChars(rawKey) || strings.ContainsAny(rawKey, "\\?#") || containsForbiddenPercentSequence(rawKey) {
		return "", "", false
	}
	if (mountPrefix != "" && !strings.HasPrefix(rawKey, mountPrefix)) || (effectivePrefix != "" && !strings.HasPrefix(rawKey, effectivePrefix)) {
		return "", "", false
	}
	trimmedFull := rawKey
	if isDir {
		trimmedFull = strings.TrimSuffix(rawKey, "/")
	}
	if err := verifyPlainSegmentsNoTraversal(trimmedFull); err != nil {
		return "", "", false
	}
	name := strings.TrimPrefix(trimmedFull, effectivePrefix)
	relRaw := strings.TrimPrefix(trimmedFull, mountPrefix)
	cleanRel, relErr := sanitizeStorageSubPath(relRaw)
	if name == "" || name == "." || name == ".." || relErr != nil || cleanRel == "" {
		return "", "", false
	}
	return name, cleanRel, true
}
