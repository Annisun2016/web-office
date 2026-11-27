package httpapi

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/security"
)

var externalStorageSchemaReadyPools sync.Map

func canAccessExternalStorageDataPlane(portalType access.PortalUserType) bool {
	return portalType == access.PORTAL_OWNER ||
		portalType == access.PORTAL_ADMIN ||
		portalType == access.PORTAL_ROOM_ADMIN
}

func (srv *Server) ensureExternalStorageSchemaReady(ctx context.Context) error {
	if srv == nil || srv.pool == nil {
		return nil
	}
	if _, alreadyDone := externalStorageSchemaReadyPools.Load(srv.pool); alreadyDone {
		return nil
	}
	if err := db.EnsureIncrementalSchemaExtensions(ctx, srv.pool); err != nil {
		return apperr.Internal("httpapi.ensureExternalStorageSchemaReady migrate", err)
	}
	externalStorageSchemaReadyPools.Store(srv.pool, true)
	return nil
}

type externalStorageView struct {
	ID           string    `json:"id"`
	Provider     string    `json:"provider"`
	Name         string    `json:"name"`
	EndpointURL  string    `json:"endpointUrl"`
	Region       string    `json:"region,omitempty"`
	BucketOrPath string    `json:"bucketOrPath"`
	HasSecret    bool      `json:"hasSecret"`
	IsEnabled    bool      `json:"isEnabled"`
	LastStatus   string    `json:"lastStatus"`
	CreatedAt    time.Time `json:"createdAt"`
}

type upsertExternalStorageInput struct {
	Provider     string  `json:"provider"`
	Name         string  `json:"name"`
	EndpointURL  string  `json:"endpointUrl"`
	Region       *string `json:"region"`
	BucketOrPath *string `json:"bucketOrPath"`
	AccessKey    string  `json:"accessKey"`
	SecretKey    string  `json:"secretKey"`
	IsEnabled    *bool   `json:"isEnabled"`
}

type validatedExternalStorageCreate struct {
	provider     string
	name         string
	endpointURL  string
	region       string
	bucketOrPath string
}

func (srv *Server) handleListExternalStorages(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !canAccessExternalStorageDataPlane(caller.PortalType) {
		writeAppError(writer, apperr.Forbidden("only portal owner, admin, or room_admin can access external storages"))
		return
	}
	if err := srv.ensureExternalStorageSchemaReady(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	isAdmin := access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal
	rows, err := srv.pool.Query(req.Context(), `
SELECT id::text, provider, name, endpoint_url, COALESCE(region, ''), bucket_or_path, secret_key, is_enabled, last_status, created_at
FROM external_storages
WHERE ($1 = TRUE OR is_enabled = TRUE)
ORDER BY created_at DESC`, isAdmin)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleListExternalStorages query", err))
		return
	}
	defer rows.Close()
	out, scanErr := scanExternalStorageViews(rows, isAdmin)
	if scanErr != nil {
		writeAppError(writer, scanErr)
		return
	}
	writeJSONSuccess(writer, http.StatusOK, out)
}

func scanExternalStorageViews(rows pgx.Rows, isAdmin bool) ([]externalStorageView, error) {
	out := make([]externalStorageView, 0)
	for rows.Next() {
		var item externalStorageView
		var rawSecret string
		if scanErr := rows.Scan(
			&item.ID, &item.Provider, &item.Name, &item.EndpointURL, &item.Region,
			&item.BucketOrPath, &rawSecret, &item.IsEnabled, &item.LastStatus, &item.CreatedAt,
		); scanErr != nil {
			return nil, apperr.Internal("httpapi.handleListExternalStorages scan", scanErr)
		}
		if !isAdmin {
			item.EndpointURL = ""
			item.Region = ""
			item.BucketOrPath = ""
			item.HasSecret = false
		} else {
			item.HasSecret = strings.TrimSpace(rawSecret) != ""
		}
		out = append(out, item)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Internal("httpapi.handleListExternalStorages rows", err)
	}
	return out, nil
}

func (srv *Server) handleCreateExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can manage external storages"))
		return
	}
	if err := srv.ensureExternalStorageSchemaReady(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	var input upsertExternalStorageInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	validated, validErr := validateCreateExternalStorageInput(input)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	cleanAccess := auth.SanitizeSecretUpdateValue(input.AccessKey)
	cleanSecret := auth.SanitizeSecretUpdateValue(input.SecretKey)
	enabled := input.IsEnabled == nil || *input.IsEnabled
	var rec externalStorageView
	const sqlText = `
INSERT INTO external_storages (provider, name, endpoint_url, region, bucket_or_path, access_key, secret_key, is_enabled, created_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid)
RETURNING id::text, provider, name, endpoint_url, region, bucket_or_path, is_enabled, last_status, created_at`
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		validated.provider, validated.name, validated.endpointURL, validated.region,
		validated.bucketOrPath, cleanAccess, cleanSecret, enabled, caller.UserID,
	).Scan(
		&rec.ID, &rec.Provider, &rec.Name, &rec.EndpointURL, &rec.Region,
		&rec.BucketOrPath, &rec.IsEnabled, &rec.LastStatus, &rec.CreatedAt,
	); err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleCreateExternalStorage insert", err))
		return
	}
	rec.HasSecret = cleanSecret != ""
	writeJSONSuccess(writer, http.StatusCreated, rec)
}

func validateCreateExternalStorageInput(input upsertExternalStorageInput) (validatedExternalStorageCreate, error) {
	provider := strings.ToLower(strings.TrimSpace(input.Provider))
	if provider != "webdav" && provider != "s3" && provider != "nextcloud" {
		return validatedExternalStorageCreate{}, apperr.BadRequest("provider must be webdav, s3, or nextcloud")
	}
	rawRegionVal := ""
	if input.Region != nil {
		rawRegionVal = *input.Region
	}
	cleanRegion, regErr := validateOptionalStorageRegion(rawRegionVal)
	if regErr != nil {
		return validatedExternalStorageCreate{}, regErr
	}
	name := strings.TrimSpace(input.Name)
	if name == "" || strings.TrimSpace(input.EndpointURL) == "" {
		return validatedExternalStorageCreate{}, apperr.BadRequest("name and endpointUrl are required")
	}
	endpoint, endErr := validateExternalStorageEndpointURL(input.EndpointURL)
	if endErr != nil {
		return validatedExternalStorageCreate{}, endErr
	}
	rawBucketVal := ""
	if input.BucketOrPath != nil {
		rawBucketVal = *input.BucketOrPath
	}
	bucketPath, pathErr := normalizeExternalStorageBucketOrPath(provider, rawBucketVal, true)
	if pathErr != nil {
		return validatedExternalStorageCreate{}, pathErr
	}
	return validatedExternalStorageCreate{
		provider: provider, name: name, endpointURL: endpoint, region: cleanRegion, bucketOrPath: bucketPath,
	}, nil
}

func validateOptionalStorageRegion(rawRegion string) (string, error) {
	trimmed := strings.TrimSpace(rawRegion)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > 64 || containsControlChars(trimmed) {
		return "", apperr.BadRequest("invalid external storage region")
	}
	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		isValid := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_'
		if !isValid {
			return "", apperr.BadRequest("external storage region contains invalid characters")
		}
	}
	return trimmed, nil
}

func validateExternalStorageEndpointURL(rawEndpoint string) (string, error) {
	cleanEndpoint := strings.TrimSpace(rawEndpoint)
	if containsControlChars(cleanEndpoint) || strings.ContainsAny(cleanEndpoint, "?#") {
		return "", apperr.BadRequest("endpointUrl must not contain query parameters or fragments")
	}
	parsedURL, parseErr := url.Parse(cleanEndpoint)
	if parseErr != nil || parsedURL.RawQuery != "" || parsedURL.Fragment != "" || parsedURL.User != nil {
		return "", apperr.BadRequest("invalid external storage endpointUrl")
	}
	if err := security.ValidateSafeOutboundURL(cleanEndpoint); err != nil {
		return "", err
	}
	return strings.TrimRight(cleanEndpoint, "/"), nil
}

func normalizeExternalStorageBucketOrPath(provider string, rawBucketOrPath string, requireForS3 bool) (string, error) {
	trimmed := strings.TrimSpace(rawBucketOrPath)
	if trimmed == "" {
		if requireForS3 && provider == "s3" {
			return "", apperr.BadRequest("bucketOrPath is required for S3 external storage")
		}
		return "", nil
	}
	if provider == "s3" {
		bucketName, mountPrefix, err := splitS3BucketAndMountPrefix(trimmed)
		if err != nil {
			return "", err
		}
		if mountPrefix == "" {
			return bucketName, nil
		}
		return bucketName + "/" + strings.TrimSuffix(mountPrefix, "/"), nil
	}
	return sanitizeStorageSubPath(trimmed)
}

type validatedExternalStoragePatch struct {
	provider      string
	name          string
	endpointURL   string
	region        string
	bucketOrPath  string
	accessKey     string
	secretKey     string
	isEnabled     *bool
}

func (srv *Server) handleUpdateExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can update external storages"))
		return
	}
	if err := srv.ensureExternalStorageSchemaReady(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	storageID := req.PathValue("storageId")
	var input upsertExternalStorageInput
	if err := decodeJSONBody(writer, req, &input); err != nil {
		writeAppError(writer, err)
		return
	}
	var existingProvider, existingEndpoint, existingRegion, existingBucket, existingAccess, existingSecret string
	const selSQL = "SELECT provider, endpoint_url, COALESCE(region, ''), bucket_or_path, COALESCE(access_key, ''), COALESCE(secret_key, '') FROM external_storages WHERE id = $1::uuid"
	if err := srv.pool.QueryRow(req.Context(), selSQL, storageID).Scan(
		&existingProvider, &existingEndpoint, &existingRegion, &existingBucket, &existingAccess, &existingSecret,
	); err != nil {
		writeAppError(writer, apperr.NotFound("external storage not found"))
		return
	}
	patchData, validErr := buildValidatedExternalStoragePatch(existingProvider, existingRegion, existingBucket, existingAccess, existingSecret, input)
	if validErr != nil {
		writeAppError(writer, validErr)
		return
	}
	srv.persistExternalStoragePatch(writer, req, storageID, patchData)
}

func buildValidatedExternalStoragePatch(
	existingProvider string,
	existingRegion string,
	existingBucket string,
	existingAccess string,
	existingSecret string,
	input upsertExternalStorageInput,
) (validatedExternalStoragePatch, error) {
	targetProvider := existingProvider
	if rawProv := strings.ToLower(strings.TrimSpace(input.Provider)); rawProv != "" {
		if rawProv != "webdav" && rawProv != "s3" && rawProv != "nextcloud" {
			return validatedExternalStoragePatch{}, apperr.BadRequest("provider must be webdav, s3, or nextcloud")
		}
		targetProvider = rawProv
	}
	cleanRegion := existingRegion
	if input.Region != nil {
		validatedReg, regErr := validateOptionalStorageRegion(*input.Region)
		if regErr != nil {
			return validatedExternalStoragePatch{}, regErr
		}
		cleanRegion = validatedReg
	}
	cleanEndpoint, endErr := validateOptionalEndpointPatch(input.EndpointURL)
	if endErr != nil {
		return validatedExternalStoragePatch{}, endErr
	}
	candidateBucket := existingBucket
	if input.BucketOrPath != nil {
		candidateBucket = *input.BucketOrPath
	}
	cleanBucket, bucketErr := normalizeExternalStorageBucketOrPath(targetProvider, candidateBucket, targetProvider == "s3")
	if bucketErr != nil {
		return validatedExternalStoragePatch{}, bucketErr
	}
	return validatedExternalStoragePatch{
		provider:     targetProvider,
		name:         strings.TrimSpace(input.Name),
		endpointURL:  cleanEndpoint,
		region:       cleanRegion,
		bucketOrPath: cleanBucket,
		accessKey:    auth.SanitizeSecretUpdateValue(input.AccessKey, auth.MaskSecretTail(existingAccess)),
		secretKey:    auth.SanitizeSecretUpdateValue(input.SecretKey, auth.MaskSecretTail(existingSecret)),
		isEnabled:    input.IsEnabled,
	}, nil
}

func validateOptionalEndpointPatch(rawEndpoint string) (string, error) {
	if strings.TrimSpace(rawEndpoint) == "" {
		return "", nil
	}
	return validateExternalStorageEndpointURL(rawEndpoint)
}

func (srv *Server) persistExternalStoragePatch(
	writer http.ResponseWriter,
	req *http.Request,
	storageID string,
	patchData validatedExternalStoragePatch,
) {
	var rec externalStorageView
	var rawSecret string
	const sqlText = `
UPDATE external_storages
SET provider = $1,
    name = COALESCE(NULLIF($2, ''), name),
    endpoint_url = COALESCE(NULLIF($3, ''), endpoint_url),
    region = $4,
    bucket_or_path = $5,
    access_key = CASE WHEN $6 <> '' THEN $6 ELSE access_key END,
    secret_key = CASE WHEN $7 <> '' THEN $7 ELSE secret_key END,
    is_enabled = COALESCE($8, is_enabled),
    updated_at = NOW()
WHERE id = $9::uuid
RETURNING id::text, provider, name, endpoint_url, COALESCE(region, ''), bucket_or_path, secret_key, is_enabled, last_status, created_at`
	if err := srv.pool.QueryRow(req.Context(), sqlText,
		patchData.provider, patchData.name, patchData.endpointURL, patchData.region, patchData.bucketOrPath,
		patchData.accessKey, patchData.secretKey, patchData.isEnabled, storageID,
	).Scan(
		&rec.ID, &rec.Provider, &rec.Name, &rec.EndpointURL, &rec.Region,
		&rec.BucketOrPath, &rawSecret, &rec.IsEnabled, &rec.LastStatus, &rec.CreatedAt,
	); err != nil {
		writeAppError(writer, apperr.NotFound("external storage not found"))
		return
	}
	rec.HasSecret = strings.TrimSpace(rawSecret) != ""
	writeJSONSuccess(writer, http.StatusOK, rec)
}

func (srv *Server) handleDeleteExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can delete external storages"))
		return
	}
	storageID := req.PathValue("storageId")
	tag, err := srv.pool.Exec(req.Context(), "DELETE FROM external_storages WHERE id = $1::uuid", storageID)
	if err != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleDeleteExternalStorage delete", err))
		return
	}
	if tag.RowsAffected() == 0 {
		writeAppError(writer, apperr.NotFound("external storage not found"))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"deleted": true})
}

func (srv *Server) handleTestExternalStorage(writer http.ResponseWriter, req *http.Request, caller auth.Principal) {
	if !access.ResolvePortalCapabilities(caller.PortalType).CanManagePortal {
		writeAppError(writer, apperr.Forbidden("only portal owner or admin can test external storages"))
		return
	}
	if err := srv.ensureExternalStorageSchemaReady(req.Context()); err != nil {
		writeAppError(writer, err)
		return
	}
	storageID := req.PathValue("storageId")
	var provider, endpoint, region, bucketOrPath, accessKey, secretKey string
	if err := srv.pool.QueryRow(req.Context(),
		"SELECT provider, endpoint_url, COALESCE(region, ''), bucket_or_path, access_key, secret_key FROM external_storages WHERE id = $1::uuid", storageID,
	).Scan(&provider, &endpoint, &region, &bucketOrPath, &accessKey, &secretKey); err != nil {
		writeAppError(writer, apperr.NotFound("external storage not found"))
		return
	}
	statusLabel := probeExternalStorageEndpoint(req.Context(), provider, endpoint, region, bucketOrPath, accessKey, secretKey)
	if _, updErr := srv.pool.Exec(req.Context(), "UPDATE external_storages SET last_status = $1, updated_at = NOW() WHERE id = $2::uuid", statusLabel, storageID); updErr != nil {
		writeAppError(writer, apperr.Internal("httpapi.handleTestExternalStorage update status", updErr))
		return
	}
	writeJSONSuccess(writer, http.StatusOK, map[string]any{"status": statusLabel})
}

func probeExternalStorageEndpoint(
	ctx context.Context,
	provider string,
	endpoint string,
	region string,
	bucketOrPath string,
	accessKey string,
	secretKey string,
) string {
	method, targetURL, ok := buildExternalStorageProbeTarget(provider, endpoint, bucketOrPath)
	if !ok {
		return "invalid_url"
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, method, targetURL, nil)
	if err != nil {
		return "invalid_url"
	}
	attachExternalStorageAuthWithRegionAndBody(httpReq, provider, region, accessKey, secretKey, nil)
	resp, err := security.NewSafeOutboundHTTPClient(8 * time.Second).Do(httpReq)
	if err != nil {
		return "unreachable"
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 400 {
		return "connected"
	}
	return "http_" + resp.Status
}

func buildExternalStorageProbeTarget(provider string, endpoint string, bucketOrPath string) (string, string, bool) {
	cleanEndpoint := strings.TrimSpace(endpoint)
	if cleanEndpoint == "" || containsControlChars(cleanEndpoint) || strings.ContainsAny(cleanEndpoint, "?#") {
		return "", "", false
	}
	baseEndpoint := strings.TrimRight(cleanEndpoint, "/")
	if provider == "s3" {
		bucketName, mountPrefix, err := splitS3BucketAndMountPrefix(bucketOrPath)
		if err != nil || bucketName == "" {
			return "", "", false
		}
		probeURL := baseEndpoint + "/" + SigV4URIEncode(bucketName) +
			"?list-type=2&delimiter=%2F&prefix=" + SigV4URIEncode(mountPrefix) + "&max-keys=1"
		return http.MethodGet, probeURL, true
	}
	targetURL, err := buildSafeWebDAVURL(baseEndpoint, bucketOrPath, "", false)
	if err != nil {
		return "", "", false
	}
	if provider == "webdav" || provider == "nextcloud" {
		return http.MethodOptions, targetURL, true
	}
	return http.MethodHead, targetURL, true
}
