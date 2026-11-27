package httpapi

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"weboffice/docspace-server/internal/access"
	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
)

const (
	SSO_STATE_TTL_SEC        = 600
	SSO_STATE_NONCE_COOKIE   = "ds_sso_state_nonce"
	MAX_CSV_IMPORT_DATA_ROWS = 500
)

type csvImportedCredential struct {
	Username        string `json:"username"`
	Email           string `json:"email"`
	InitialPassword string `json:"initialPassword"`
}

type csvImportRowError struct {
	Row     int    `json:"row"`
	Account string `json:"account"`
	Reason  string `json:"reason"`
}

type csvImportExecutionResult struct {
	ID            string                  `json:"id"`
	SourceType    string                  `json:"sourceType"`
	FileName      string                  `json:"fileName"`
	ImportedUsers int                     `json:"importedUsers"`
	ImportedCount int                     `json:"importedCount"`
	ImportedFiles int                     `json:"importedFiles"`
	SkippedCount  int                     `json:"skippedCount"`
	Status        string                  `json:"status"`
	SummaryText   string                  `json:"summaryText"`
	Credentials   []csvImportedCredential `json:"credentials"`
	Errors        []csvImportRowError     `json:"errors"`
	CreatedAt     time.Time               `json:"createdAt"`
}

type queuedCSVRow struct {
	rowNum int
	cols   []string
}

func (srv *Server) executeCSVUserBatchImport(
	ctx context.Context,
	caller auth.Principal,
	csvText string,
	clientIP string,
) (int, int, []csvImportedCredential, []csvImportRowError, error) {
	rowsQueue, skipped, rowErrors, parseErr := parseBoundedCSVUserRows(csvText)
	if parseErr != nil {
		return 0, 0, nil, nil, parseErr
	}
	minPwLen := srv.queryPortalPasswordMinLength(ctx)
	credentials := make([]csvImportedCredential, 0, len(rowsQueue))
	imported := 0

	for _, item := range rowsQueue {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return 0, 0, nil, nil, apperr.BadRequest("CSV 批量导入已因请求中断而中止")
		}
		cred, errReason, isOK := srv.importSingleCSVUserRow(ctx, caller, item.cols, minPwLen, clientIP)
		if !isOK {
			skipped++
			acct := ""
			if len(item.cols) > 0 {
				acct = strings.TrimSpace(item.cols[0])
			}
			rowErrors = append(rowErrors, csvImportRowError{Row: item.rowNum, Account: acct, Reason: errReason})
			continue
		}
		imported++
		credentials = append(credentials, cred)
	}
	return imported, skipped, credentials, rowErrors, nil
}

func parseBoundedCSVUserRows(csvText string) ([]queuedCSVRow, int, []csvImportRowError, error) {
	reader := csv.NewReader(strings.NewReader(strings.TrimPrefix(csvText, "\xEF\xBB\xBF")))
	reader.FieldsPerRecord = -1

	queued := make([]queuedCSVRow, 0)
	rowErrors := make([]csvImportRowError, 0)
	skipped, rowNum, dataRows := 0, 0, 0

	for {
		cols, readErr := reader.Read()
		if readErr == io.EOF {
			return queued, skipped, rowErrors, nil
		}
		rowNum++
		if readErr != nil {
			dataRows++
			if dataRows > MAX_CSV_IMPORT_DATA_ROWS {
				return nil, 0, nil, apperr.BadRequest("CSV 批量导入单次最多支持 500 行有效数据，请拆分文件后分批导入")
			}
			skipped++
			rowErrors = append(rowErrors, csvImportRowError{Row: rowNum, Reason: "malformed CSV line: " + readErr.Error()})
			continue
		}
		if (rowNum == 1 && isCSVHeaderRow(cols)) || isBlankCSVRow(cols) {
			continue
		}
		dataRows++
		if dataRows > MAX_CSV_IMPORT_DATA_ROWS {
			return nil, 0, nil, apperr.BadRequest("CSV 批量导入单次最多支持 500 行有效数据，请拆分文件后分批导入")
		}
		queued = append(queued, queuedCSVRow{rowNum: rowNum, cols: cols})
	}
}

func isBlankCSVRow(cols []string) bool {
	for _, cell := range cols {
		if strings.TrimSpace(cell) != "" {
			return false
		}
	}
	return true
}

func isCSVHeaderRow(cols []string) bool {
	if len(cols) == 0 {
		return false
	}
	first := strings.ToLower(strings.TrimSpace(cols[0]))
	return first == "username" || first == "account" || first == "账号"
}

func (srv *Server) queryPortalPasswordMinLength(ctx context.Context) int {
	minLen := 12
	var configuredMin int
	if err := srv.pool.QueryRow(ctx, "SELECT password_min_len FROM portal_settings WHERE singleton_id = 1").Scan(&configuredMin); err == nil && configuredMin > minLen {
		minLen = configuredMin
	}
	return minLen
}

func (srv *Server) importSingleCSVUserRow(
	ctx context.Context,
	caller auth.Principal,
	cols []string,
	minPwLen int,
	clientIP string,
) (csvImportedCredential, string, bool) {
	if len(cols) < 2 {
		return csvImportedCredential{}, "at least username and displayName columns are required", false
	}
	username, displayName := strings.TrimSpace(cols[0]), strings.TrimSpace(cols[1])
	if username == "" || displayName == "" {
		return csvImportedCredential{}, "username and displayName must not be empty", false
	}
	email := optionalCSVCol(cols, 2)
	targetType, typeErr := parseCSVPortalUserType(optionalCSVCol(cols, 3))
	if typeErr != nil {
		return csvImportedCredential{}, typeErr.Error(), false
	}
	plainPassword := optionalCSVCol(cols, 4)
	if plainPassword == "" {
		generated, genErr := generateCompliantInitialPassword(minPwLen)
		if genErr != nil {
			return csvImportedCredential{}, "failed to generate secure password", false
		}
		plainPassword = generated
	}
	created, createErr := srv.authSvc.CreateMemberByAdmin(ctx, caller, auth.CreateMemberInput{
		Account: username, DisplayName: displayName, Email: email, Password: plainPassword, PortalType: targetType,
	}, clientIP)
	if createErr != nil {
		return csvImportedCredential{}, createErr.Error(), false
	}
	return csvImportedCredential{Username: created.Username, Email: created.Email, InitialPassword: plainPassword}, "", true
}

func optionalCSVCol(cols []string, colIdx int) string {
	if colIdx < len(cols) {
		return strings.TrimSpace(cols[colIdx])
	}
	return ""
}

func parseCSVPortalUserType(rawVal string) (access.PortalUserType, error) {
	if rawVal == "" {
		return access.PORTAL_USER, nil
	}
	candidate := access.PortalUserType(strings.ToLower(strings.TrimSpace(rawVal)))
	switch candidate {
	case access.PORTAL_ADMIN, access.PORTAL_ROOM_ADMIN, access.PORTAL_USER, access.PORTAL_GUEST:
		return candidate, nil
	default:
		return "", fmt.Errorf("invalid portalType %q (expected admin, room_admin, user, or guest)", rawVal)
	}
}

func generateCompliantInitialPassword(minLength int) (string, error) {
	targetLen := minLength
	if targetLen < 14 {
		targetLen = 14
	}
	const (
		upperSet  = "ABCDEFGHJKLMNPQRSTUVWXYZ"
		lowerSet  = "abcdefghijkmnopqrstuvwxyz"
		digitSet  = "23456789"
		symbolSet = "!@#$%^&*-_=+"
		allChars  = upperSet + lowerSet + digitSet + symbolSet
	)
	mandatorySets := []string{upperSet, upperSet, lowerSet, lowerSet, digitSet, digitSet, symbolSet, symbolSet}
	buf := make([]byte, 0, targetLen)
	for _, charset := range mandatorySets {
		ch, err := pickCryptoRandomByte(charset)
		if err != nil {
			return "", err
		}
		buf = append(buf, ch)
	}
	for len(buf) < targetLen {
		ch, err := pickCryptoRandomByte(allChars)
		if err != nil {
			return "", err
		}
		buf = append(buf, ch)
	}
	if err := shuffleCryptoBytes(buf); err != nil {
		return "", err
	}
	return string(buf), nil
}

func pickCryptoRandomByte(charset string) (byte, error) {
	idxBig, err := rand.Int(rand.Reader, big.NewInt(int64(len(charset))))
	if err != nil {
		return 0, err
	}
	return charset[idxBig.Int64()], nil
}

func shuffleCryptoBytes(buf []byte) error {
	for i := len(buf) - 1; i > 0; i-- {
		swapBig, err := rand.Int(rand.Reader, big.NewInt(int64(i+1)))
		if err != nil {
			return err
		}
		j := int(swapBig.Int64())
		buf[i], buf[j] = buf[j], buf[i]
	}
	return nil
}

type ssoProviderRuntimeRow struct {
	ID           string
	Protocol     string
	IssuerOrHost string
	ClientID     string
	ClientSecret string
	CallbackURL  string
}

func (srv *Server) loadEnabledSSOProviderByID(ctx context.Context, providerID string) (ssoProviderRuntimeRow, error) {
	var row ssoProviderRuntimeRow
	var isEnabled bool
	const sqlText = `
SELECT id::text, protocol, issuer_or_host, client_id_or_bind_dn, client_secret, callback_or_base_dn, is_enabled
FROM auth_providers WHERE id = $1::uuid`
	if err := srv.pool.QueryRow(ctx, sqlText, providerID).Scan(
		&row.ID, &row.Protocol, &row.IssuerOrHost, &row.ClientID, &row.ClientSecret, &row.CallbackURL, &isEnabled,
	); err != nil || !isEnabled || (row.Protocol != "oidc" && row.Protocol != "saml") {
		return ssoProviderRuntimeRow{}, apperr.NotFound("enabled OIDC/SAML SSO provider not found")
	}
	return row, nil
}

func (srv *Server) handleSSOAuthorizeRedirect(writer http.ResponseWriter, req *http.Request) {
	providerID := strings.TrimSpace(req.PathValue("providerId"))
	prov, err := srv.loadEnabledSSOProviderByID(req.Context(), providerID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	if strings.TrimSpace(prov.ClientSecret) != "" && auth.IsMaskedSecretPlaceholder(prov.ClientSecret) {
		writeAppError(writer, apperr.Forbidden("SSO provider clientSecret is invalid masked placeholder"))
		return
	}
	redirectURI, uriErr := resolveSSOCallbackRedirectURI(req, prov)
	if uriErr != nil {
		writeAppError(writer, uriErr)
		return
	}
	browserNonce, nonceHash, nonceErr := generateSSOStateBrowserNonce()
	if nonceErr != nil {
		writeAppError(writer, nonceErr)
		return
	}
	signedState, stateErr := srv.issueSignedSSOStateWithNonce(prov.ID, prov.ClientSecret, nonceHash)
	if stateErr != nil {
		writeAppError(writer, stateErr)
		return
	}
	authURL, buildErr := buildIdPAuthorizeURL(prov, redirectURI, signedState)
	if buildErr != nil {
		writeAppError(writer, buildErr)
		return
	}
	setSSOStateNonceCookie(writer, req, srv.cfg.IsSecureCookie, browserNonce)
	http.Redirect(writer, req, authURL, http.StatusFound)
}

func generateSSOStateBrowserNonce() (string, string, error) {
	rawBytes := make([]byte, 16)
	if _, err := rand.Read(rawBytes); err != nil {
		return "", "", apperr.Internal("httpapi.generateSSOStateBrowserNonce rand", err)
	}
	nonceHex := hex.EncodeToString(rawBytes)
	digest := sha256.Sum256([]byte(nonceHex))
	return nonceHex, hex.EncodeToString(digest[:]), nil
}

func setSSOStateNonceCookie(writer http.ResponseWriter, req *http.Request, forceSecure bool, nonceVal string) {
	http.SetCookie(writer, &http.Cookie{
		Name:     SSO_STATE_NONCE_COOKIE,
		Value:    nonceVal,
		Path:     "/",
		MaxAge:   SSO_STATE_TTL_SEC,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   forceSecure || req.TLS != nil || strings.EqualFold(req.Header.Get("X-Forwarded-Proto"), "https"),
	})
}

func clearSSOStateNonceCookie(writer http.ResponseWriter, req *http.Request, forceSecure bool) {
	http.SetCookie(writer, &http.Cookie{
		Name:     SSO_STATE_NONCE_COOKIE,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   forceSecure || req.TLS != nil || strings.EqualFold(req.Header.Get("X-Forwarded-Proto"), "https"),
	})
}

func resolveSSOCallbackRedirectURI(req *http.Request, prov ssoProviderRuntimeRow) (string, error) {
	configured := strings.TrimSpace(prov.CallbackURL)
	if strings.HasPrefix(strings.ToLower(configured), "http://") || strings.HasPrefix(strings.ToLower(configured), "https://") {
		if containsControlChars(configured) {
			return "", apperr.BadRequest("SSO callback URL contains forbidden control characters")
		}
		parsedCB, err := url.Parse(configured)
		if err != nil || parsedCB.Hostname() == "" || parsedCB.User != nil {
			return "", apperr.BadRequest("invalid configured SSO callback URL")
		}
		return configured, nil
	}
	cleanHost, hostErr := sanitizeStrictSSORequestHost(req.Host)
	if hostErr != nil {
		return "", hostErr
	}
	callbackPath := fmt.Sprintf("/api/v1/auth/sso/%s/callback", prov.ID)
	if configured != "" {
		validPath, pathErr := sanitizeRelativeSSOCallbackPath(configured)
		if pathErr != nil {
			return "", pathErr
		}
		callbackPath = validPath
	}
	scheme := "http"
	if req.TLS != nil || strings.EqualFold(req.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	return fmt.Sprintf("%s://%s%s", scheme, cleanHost, callbackPath), nil
}

func sanitizeRelativeSSOCallbackPath(rawPath string) (string, error) {
	if !strings.HasPrefix(rawPath, "/") || strings.HasPrefix(rawPath, "//") || containsControlChars(rawPath) || strings.ContainsAny(rawPath, "\\#@ \t") {
		return "", apperr.BadRequest("SSO relative callback path must start with a single '/' and contain no control characters")
	}
	parsedRel, err := url.ParseRequestURI(rawPath)
	if err != nil || parsedRel.Scheme != "" || parsedRel.Host != "" {
		return "", apperr.BadRequest("invalid SSO relative callback path")
	}
	return rawPath, nil
}

func sanitizeStrictSSORequestHost(rawHost string) (string, error) {
	trimmed := strings.TrimSpace(rawHost)
	if trimmed == "" {
		return "localhost:8090", nil
	}
	if len(trimmed) > 255 || containsControlChars(trimmed) || strings.ContainsAny(trimmed, " \t/?#@\\%") {
		return "", apperr.BadRequest("invalid or untrusted Host header")
	}
	hostOnly := trimmed
	portPart := ""
	if strings.HasPrefix(trimmed, "[") || strings.Count(trimmed, ":") >= 1 {
		splitHost, splitPort, splitErr := net.SplitHostPort(trimmed)
		if splitErr != nil {
			return "", apperr.BadRequest("malformed Host header port")
		}
		portNum, convErr := strconv.Atoi(splitPort)
		if convErr != nil || portNum < 1 || portNum > 65535 || strconv.Itoa(portNum) != splitPort {
			return "", apperr.BadRequest("invalid Host header port number")
		}
		hostOnly = splitHost
		portPart = splitPort
	}
	if !isStrictValidHostIdentifier(hostOnly) {
		return "", apperr.BadRequest("Host header failed strict hostname allowlist check")
	}
	if portPart != "" {
		return net.JoinHostPort(hostOnly, portPart), nil
	}
	return hostOnly, nil
}

func isStrictValidHostIdentifier(hostOnly string) bool {
	if hostOnly == "" || len(hostOnly) > 253 {
		return false
	}
	if net.ParseIP(hostOnly) != nil {
		return true
	}
	if strings.HasPrefix(hostOnly, ".") || strings.HasSuffix(hostOnly, ".") {
		return false
	}
	for _, label := range strings.Split(hostOnly, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for i := 0; i < len(label); i++ {
			ch := label[i]
			isAllowed := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-'
			if !isAllowed {
				return false
			}
		}
	}
	return true
}

func buildIdPAuthorizeURL(prov ssoProviderRuntimeRow, redirectURI string, signedState string) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(prov.IssuerOrHost), "/")
	if err := security.ValidateSafeHTTPSOutboundURL(base); err != nil {
		return "", err
	}
	if prov.Protocol == "oidc" && !strings.HasSuffix(base, "/authorize") && !strings.Contains(base, "?") {
		base += "/authorize"
	}
	parsed, err := url.Parse(base)
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") {
		return "", apperr.BadRequest("OIDC/SAML provider issuer URL must use https://")
	}
	query := parsed.Query()
	query.Set("client_id", prov.ClientID)
	query.Set("redirect_uri", redirectURI)
	query.Set("state", signedState)
	if prov.Protocol == "oidc" {
		query.Set("response_type", "code")
		query.Set("scope", "openid profile email")
	} else {
		query.Set("RelayState", signedState)
	}
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

func (srv *Server) issueSignedSSOState(providerID string, clientSecret string) (string, error) {
	return srv.issueSignedSSOStateWithNonce(providerID, clientSecret, "")
}

func (srv *Server) issueSignedSSOStateWithNonce(providerID string, clientSecret string, nonceHash string) (string, error) {
	nonceBuf := make([]byte, 8)
	if _, err := rand.Read(nonceBuf); err != nil {
		return "", apperr.Internal("httpapi.issueSignedSSOState rand", err)
	}
	cleanHash := strings.ToLower(strings.TrimSpace(nonceHash))
	payload := fmt.Sprintf("%s.%d.%s", providerID, time.Now().UTC().Unix(), hex.EncodeToString(nonceBuf))
	if cleanHash != "" {
		payload = payload + "." + cleanHash
	}
	sigHex := computeSSOStateHMAC(srv.resolveSSOStateKey(clientSecret), payload)
	return payload + "." + sigHex, nil
}

func (srv *Server) verifySignedSSOState(expectedProviderID string, clientSecret string, rawState string) error {
	_, err := srv.verifySignedSSOStateCore(expectedProviderID, clientSecret, rawState, true)
	return err
}

func (srv *Server) verifySignedSSOStateCore(
	expectedProviderID string,
	clientSecret string,
	rawState string,
	consumeNow bool,
) (string, error) {
	trimmedState := strings.TrimSpace(rawState)
	parts := strings.Split(trimmedState, ".")
	if len(parts) != 4 && len(parts) != 5 {
		return "", apperr.Unauthorized("invalid or missing SSO state parameter")
	}
	sigIdx := len(parts) - 1
	payload := strings.Join(parts[:sigIdx], ".")
	expectedSig := computeSSOStateHMAC(srv.resolveSSOStateKey(clientSecret), payload)
	if !hmac.Equal([]byte(strings.ToLower(parts[sigIdx])), []byte(expectedSig)) {
		return "", apperr.Unauthorized("SSO state signature verification failed")
	}
	if parts[0] != expectedProviderID {
		return "", apperr.Unauthorized("SSO state provider mismatch")
	}
	issuedTs, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return "", apperr.Unauthorized("malformed SSO state timestamp")
	}
	age := time.Now().UTC().Unix() - issuedTs
	if age < -60 || age > SSO_STATE_TTL_SEC {
		return "", apperr.Unauthorized("SSO state has expired")
	}
	nonceHash := ""
	if len(parts) == 5 {
		nonceHash = strings.ToLower(strings.TrimSpace(parts[3]))
	}
	if consumeNow && !srv.consumeSSOAssertionOnce("state:"+trimmedState, SSO_STATE_TTL_SEC+60) {
		return "", apperr.Unauthorized("SSO state has already been consumed")
	}
	return nonceHash, nil
}

func (srv *Server) resolveSSOStateKey(clientSecret string) []byte {
	trimmed := strings.TrimSpace(clientSecret)
	if trimmed != "" && !auth.IsMaskedSecretPlaceholder(trimmed) {
		return []byte(trimmed)
	}
	return []byte(srv.cfg.JWTSecret)
}

func computeSSOStateHMAC(key []byte, payload string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}

func (srv *Server) handleSSOCallbackRedirect(writer http.ResponseWriter, req *http.Request) {
	if idpErr := strings.TrimSpace(req.URL.Query().Get("error")); idpErr != "" {
		desc := strings.TrimSpace(req.URL.Query().Get("error_description"))
		if desc == "" {
			desc = idpErr
		}
		respondSSOCallbackError(writer, req, apperr.Unauthorized("SSO error: "+desc))
		return
	}
	prov, err := srv.loadAndVerifyCallbackProvider(writer, req)
	if err != nil {
		respondSSOCallbackError(writer, req, err)
		return
	}
	account, authErr := srv.extractVerifiedAccountFromSSOCallback(req, prov)
	if authErr != nil {
		respondSSOCallbackError(writer, req, authErr)
		return
	}
	if _, jitErr := srv.authSvc.EnsureJITSSOUser(req.Context(), account, extractClientIP(req)); jitErr != nil {
		respondSSOCallbackError(writer, req, jitErr)
		return
	}
	redirectWithSignedSSOAssertion(writer, req, prov, account)
}

func (srv *Server) loadAndVerifyCallbackProvider(writer http.ResponseWriter, req *http.Request) (ssoProviderRuntimeRow, error) {
	providerID := strings.TrimSpace(req.PathValue("providerId"))
	prov, err := srv.loadEnabledSSOProviderByID(req.Context(), providerID)
	if err != nil {
		return ssoProviderRuntimeRow{}, err
	}
	cleanSecret := strings.TrimSpace(prov.ClientSecret)
	if cleanSecret == "" || auth.IsMaskedSecretPlaceholder(cleanSecret) {
		return ssoProviderRuntimeRow{}, apperr.Forbidden("SSO provider clientSecret is not configured or invalid")
	}
	if err := srv.verifyCallbackSSOStateParam(writer, req, prov); err != nil {
		return ssoProviderRuntimeRow{}, err
	}
	return prov, nil
}

func redirectWithSignedSSOAssertion(writer http.ResponseWriter, req *http.Request, prov ssoProviderRuntimeRow, account string) {
	nowTs := time.Now().UTC().Unix()
	ssoSig, sigErr := issueSignedSSOAssertion(prov.ClientSecret, prov.ID, account, nowTs)
	if sigErr != nil {
		respondSSOCallbackError(writer, req, sigErr)
		return
	}
	target := fmt.Sprintf(
		"/?app=docspace&ssoProvider=%s&ssoAccount=%s&ssoTs=%d&ssoSig=%s",
		url.QueryEscape(prov.ID), url.QueryEscape(account), nowTs, url.QueryEscape(ssoSig),
	)
	http.Redirect(writer, req, target, http.StatusFound)
}

func (srv *Server) verifyCallbackSSOStateParam(writer http.ResponseWriter, req *http.Request, prov ssoProviderRuntimeRow) error {
	stateParam := strings.TrimSpace(req.URL.Query().Get("state"))
	if stateParam == "" {
		stateParam = strings.TrimSpace(req.URL.Query().Get("RelayState"))
	}
	nonceHash, verifyErr := srv.verifySignedSSOStateCore(prov.ID, prov.ClientSecret, stateParam, false)
	if verifyErr != nil {
		return verifyErr
	}
	if nonceHash != "" {
		if cookieErr := verifyAndClearSSOStateBrowserCookie(writer, req, srv.cfg.IsSecureCookie, nonceHash); cookieErr != nil {
			return cookieErr
		}
	} else if _, hasCookieErr := req.Cookie(SSO_STATE_NONCE_COOKIE); hasCookieErr == nil {
		clearSSOStateNonceCookie(writer, req, srv.cfg.IsSecureCookie)
	}
	if !srv.consumeSSOAssertionOnce("state:"+stateParam, SSO_STATE_TTL_SEC+60) {
		return apperr.Unauthorized("SSO state has already been consumed")
	}
	return nil
}

func verifyAndClearSSOStateBrowserCookie(
	writer http.ResponseWriter,
	req *http.Request,
	forceSecure bool,
	expectedNonceHash string,
) error {
	cookieObj, cookieErr := req.Cookie(SSO_STATE_NONCE_COOKIE)
	if cookieErr != nil || strings.TrimSpace(cookieObj.Value) == "" {
		return apperr.Forbidden("missing SSO state browser cookie (Login CSRF blocked)")
	}
	clearSSOStateNonceCookie(writer, req, forceSecure)
	digest := sha256.Sum256([]byte(strings.TrimSpace(cookieObj.Value)))
	actualHash := hex.EncodeToString(digest[:])
	if !hmac.Equal([]byte(strings.ToLower(expectedNonceHash)), []byte(actualHash)) {
		return apperr.Forbidden("SSO state browser cookie mismatch (Login CSRF blocked)")
	}
	return nil
}

func respondSSOCallbackError(writer http.ResponseWriter, req *http.Request, err error) {
	if apperr.AsAppError(err).StatusCode == http.StatusForbidden {
		writeAppError(writer, err)
		return
	}
	acceptHdr := strings.ToLower(strings.TrimSpace(req.Header.Get("Accept")))
	if strings.Contains(acceptHdr, "application/json") && !strings.Contains(acceptHdr, "text/html") {
		writeAppError(writer, err)
		return
	}
	errMsg := "SSO authentication failed"
	if err != nil && strings.TrimSpace(err.Error()) != "" {
		errMsg = err.Error()
	}
	http.Redirect(writer, req, "/?app=docspace&ssoError="+url.QueryEscape(errMsg), http.StatusFound)
}

func (srv *Server) extractVerifiedAccountFromSSOCallback(req *http.Request, prov ssoProviderRuntimeRow) (string, error) {
	query := req.URL.Query()
	if code := strings.TrimSpace(query.Get("code")); code != "" {
		redirectURI, uriErr := resolveSSOCallbackRedirectURI(req, prov)
		if uriErr != nil {
			return "", uriErr
		}
		return exchangeOIDCCodeForAccount(req.Context(), prov, code, redirectURI)
	}
	account := strings.TrimSpace(query.Get("account"))
	tsVal, parseErr := strconv.ParseInt(strings.TrimSpace(query.Get("timestamp")), 10, 64)
	if parseErr != nil {
		tsVal = 0
	}
	sigHex := strings.TrimSpace(query.Get("signature"))
	if account != "" && sigHex != "" {
		if err := srv.verifySignedSsoAssertion(req, prov.ID, account, tsVal, sigHex); err != nil {
			return "", err
		}
		return account, nil
	}
	return "", apperr.Unauthorized("missing authorization code or signed SSO assertion")
}

func exchangeOIDCCodeForAccount(ctx context.Context, prov ssoProviderRuntimeRow, code string, redirectURI string) (string, error) {
	tokenEndpoint := strings.TrimSuffix(strings.TrimRight(strings.TrimSpace(prov.IssuerOrHost), "/"), "/authorize") + "/token"
	if err := security.ValidateSafeHTTPSOutboundURL(tokenEndpoint); err != nil {
		return "", err
	}
	formVals := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"client_id":     {prov.ClientID},
		"client_secret": {prov.ClientSecret},
		"redirect_uri":  {redirectURI},
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPost, tokenEndpoint, strings.NewReader(formVals.Encode()))
	if err != nil {
		return "", apperr.BadRequest("invalid OIDC token endpoint URL")
	}
	httpReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	httpReq.Header.Set("Accept", "application/json")
	tokenClient := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:               10 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
		DisableRedirects:      true,
	})
	resp, err := tokenClient.Do(httpReq)
	if err != nil {
		return "", apperr.BadRequest("OIDC token exchange unreachable or redirected: " + err.Error())
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 128*1024))
	if readErr != nil {
		return "", apperr.BadRequest("failed to read OIDC token response")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", apperr.Unauthorized("OIDC token exchange rejected by identity provider")
	}
	return parseAccountFromOIDCTokenPayload(reqCtx, raw, prov)
}

func parseAccountFromOIDCTokenPayload(ctx context.Context, raw []byte, prov ssoProviderRuntimeRow) (string, error) {
	var envelope map[string]any
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return "", apperr.BadRequest("malformed OIDC token JSON response")
	}
	if _, hasTopVerified := envelope["email_verified"]; hasTopVerified && !isExplicitlyTrueEmailVerifiedClaim(envelope) {
		return "", apperr.Unauthorized("OIDC email_verified claim is not explicitly true")
	}
	rawIDTok, isStr := envelope["id_token"].(string)
	if !isStr || strings.TrimSpace(rawIDTok) == "" {
		return "", apperr.Unauthorized("OIDC token response missing required id_token")
	}
	return decodeAndVerifyOIDCIDToken(ctx, rawIDTok, prov)
}

type oidcJWSHeader struct {
	Alg string `json:"alg"`
	Kid string `json:"kid"`
}

type oidcJWKRecord struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	Crv string `json:"crv"`
	Mod string `json:"n"`
	Exp string `json:"e"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

func decodeAndVerifyOIDCIDToken(ctx context.Context, idToken string, prov ssoProviderRuntimeRow) (string, error) {
	segs := strings.Split(strings.TrimSpace(idToken), ".")
	if len(segs) != 3 || segs[0] == "" || segs[1] == "" || segs[2] == "" {
		return "", apperr.Unauthorized("malformed OIDC id_token structure")
	}
	jwsHdr, hdrErr := parseAndValidateIDTokenHeader(segs[0])
	if hdrErr != nil {
		return "", hdrErr
	}
	sigBytes, sigDecErr := base64.RawURLEncoding.DecodeString(segs[2])
	if sigDecErr != nil || len(sigBytes) == 0 {
		return "", apperr.Unauthorized("malformed OIDC id_token signature segment")
	}
	claims, claimsErr := decodeIDTokenClaimsMap(segs[1])
	if claimsErr != nil {
		return "", claimsErr
	}
	if err := verifyStandardOIDCIDTokenClaims(claims, prov); err != nil {
		return "", err
	}
	if err := verifyOIDCIDTokenSignature(ctx, jwsHdr, segs[0]+"."+segs[1], sigBytes, prov); err != nil {
		return "", err
	}
	if !isExplicitlyTrueEmailVerifiedClaim(claims) {
		return "", apperr.Unauthorized("OIDC id_token email_verified must be explicitly true")
	}
	if emailAddr := extractVerifiedEmailFromClaimsMap(claims); emailAddr != "" {
		return emailAddr, nil
	}
	return "", apperr.Unauthorized("OIDC id_token does not contain a valid verified email")
}

func decodeIDTokenClaimsMap(payloadSeg string) (map[string]any, error) {
	decoded, err := base64.RawURLEncoding.DecodeString(payloadSeg)
	if err != nil {
		return nil, apperr.Unauthorized("malformed OIDC id_token payload")
	}
	var claims map[string]any
	dec := json.NewDecoder(strings.NewReader(string(decoded)))
	dec.UseNumber()
	if dec.Decode(&claims) != nil {
		return nil, apperr.Unauthorized("malformed OIDC id_token JSON")
	}
	return claims, nil
}

func parseAndValidateIDTokenHeader(headerB64 string) (oidcJWSHeader, error) {
	hdrBytes, err := base64.RawURLEncoding.DecodeString(headerB64)
	if err != nil {
		return oidcJWSHeader{}, apperr.Unauthorized("malformed OIDC id_token header")
	}
	var hdr oidcJWSHeader
	if json.Unmarshal(hdrBytes, &hdr) != nil {
		return oidcJWSHeader{}, apperr.Unauthorized("invalid OIDC id_token header JSON")
	}
	hdr.Alg = strings.ToUpper(strings.TrimSpace(hdr.Alg))
	hdr.Kid = strings.TrimSpace(hdr.Kid)
	if hdr.Alg == "" || strings.EqualFold(hdr.Alg, "NONE") {
		return oidcJWSHeader{}, apperr.Unauthorized("unsigned OIDC id_token (alg=none) is forbidden")
	}
	return hdr, nil
}

func verifyOIDCIDTokenSignature(
	ctx context.Context,
	hdr oidcJWSHeader,
	signingInput string,
	sigBytes []byte,
	prov ssoProviderRuntimeRow,
) error {
	switch hdr.Alg {
	case "HS256", "HS384", "HS512":
		return verifyOIDCIDTokenHMAC(hdr.Alg, signingInput, sigBytes, prov.ClientSecret)
	case "RS256", "RS384", "RS512", "ES256", "ES384", "ES512":
		return verifyOIDCIDTokenViaDiscoveryJWKS(ctx, hdr, signingInput, sigBytes, prov.IssuerOrHost)
	default:
		return apperr.Unauthorized("unsupported OIDC id_token signing algorithm: " + hdr.Alg)
	}
}

func verifyOIDCIDTokenHMAC(alg string, signingInput string, sigBytes []byte, clientSecret string) error {
	cleanSecret := strings.TrimSpace(clientSecret)
	if cleanSecret == "" || auth.IsMaskedSecretPlaceholder(cleanSecret) {
		return apperr.Unauthorized("missing OIDC clientSecret for HMAC id_token verification")
	}
	macFn := sha256.New
	if alg == "HS384" {
		macFn = sha512.New384
	} else if alg == "HS512" {
		macFn = sha512.New
	}
	mac := hmac.New(macFn, []byte(cleanSecret))
	mac.Write([]byte(signingInput))
	if !hmac.Equal(sigBytes, mac.Sum(nil)) {
		return apperr.Unauthorized("OIDC id_token HMAC signature verification failed")
	}
	return nil
}

func verifyOIDCIDTokenViaDiscoveryJWKS(
	ctx context.Context,
	hdr oidcJWSHeader,
	signingInput string,
	sigBytes []byte,
	configuredIssuer string,
) error {
	keys, fetchErr := fetchOIDCProviderJWKS(ctx, configuredIssuer)
	if fetchErr != nil {
		return fetchErr
	}
	for _, keyRec := range keys {
		if hdr.Kid != "" && strings.TrimSpace(keyRec.Kid) != "" && strings.TrimSpace(keyRec.Kid) != hdr.Kid {
			continue
		}
		if keyUse := strings.ToLower(strings.TrimSpace(keyRec.Use)); keyUse != "" && keyUse != "sig" {
			continue
		}
		if verifyWithSingleJWK(hdr.Alg, signingInput, sigBytes, keyRec) {
			return nil
		}
	}
	return apperr.Unauthorized("OIDC id_token asymmetric signature verification failed")
}

func fetchOIDCProviderJWKS(ctx context.Context, configuredIssuer string) ([]oidcJWKRecord, error) {
	baseIssuer := strings.TrimSuffix(strings.TrimRight(strings.TrimSpace(configuredIssuer), "/"), "/authorize")
	discoveryURL := strings.TrimRight(baseIssuer, "/") + "/.well-known/openid-configuration"
	discRaw, discErr := fetchSafeOIDCJSONDocument(ctx, discoveryURL)
	if discErr != nil {
		return nil, discErr
	}
	var discDoc struct {
		JWKSURI string `json:"jwks_uri"`
	}
	if json.Unmarshal(discRaw, &discDoc) != nil || strings.TrimSpace(discDoc.JWKSURI) == "" {
		return nil, apperr.Unauthorized("OIDC discovery document missing valid jwks_uri")
	}
	jwksRaw, jwksErr := fetchSafeOIDCJSONDocument(ctx, strings.TrimSpace(discDoc.JWKSURI))
	if jwksErr != nil {
		return nil, jwksErr
	}
	var jwksDoc struct {
		Keys []oidcJWKRecord `json:"keys"`
	}
	if json.Unmarshal(jwksRaw, &jwksDoc) != nil || len(jwksDoc.Keys) == 0 {
		return nil, apperr.Unauthorized("OIDC jwks_uri returned empty or invalid key set")
	}
	return jwksDoc.Keys, nil
}

func fetchSafeOIDCJSONDocument(ctx context.Context, targetURL string) ([]byte, error) {
	if err := security.ValidateSafeHTTPSOutboundURL(targetURL); err != nil {
		return nil, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, apperr.BadRequest("invalid OIDC metadata endpoint URL")
	}
	httpReq.Header.Set("Accept", "application/json")
	client := security.NewSafeOutboundHTTPClientWithOptions(security.OutboundHTTPClientOptions{
		Timeout:               8 * time.Second,
		ResponseHeaderTimeout: 8 * time.Second,
		DisableRedirects:      true,
	})
	resp, doErr := client.Do(httpReq)
	if doErr != nil {
		return nil, apperr.Unauthorized("OIDC metadata endpoint unreachable: " + doErr.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, apperr.Unauthorized("OIDC metadata endpoint returned non-2xx HTTP status")
	}
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if readErr != nil {
		return nil, apperr.Unauthorized("failed to read OIDC metadata response")
	}
	return raw, nil
}

func verifyWithSingleJWK(alg string, signingInput string, sigBytes []byte, keyRec oidcJWKRecord) bool {
	digest, hashID, ok := computeJWSDigest(alg, []byte(signingInput))
	if !ok {
		return false
	}
	kty := strings.ToUpper(strings.TrimSpace(keyRec.Kty))
	if strings.HasPrefix(alg, "RS") && kty == "RSA" {
		pubKey, err := parseRSAPublicKeyFromJWK(keyRec)
		return err == nil && rsa.VerifyPKCS1v15(pubKey, hashID, digest, sigBytes) == nil
	}
	if strings.HasPrefix(alg, "ES") && kty == "EC" {
		pubKey, coordLen, err := parseECDSAPublicKeyFromJWK(alg, keyRec)
		if err != nil || len(sigBytes) != coordLen*2 {
			return false
		}
		rInt := new(big.Int).SetBytes(sigBytes[:coordLen])
		sInt := new(big.Int).SetBytes(sigBytes[coordLen:])
		return ecdsa.Verify(pubKey, digest, rInt, sInt)
	}
	return false
}

func computeJWSDigest(alg string, data []byte) ([]byte, crypto.Hash, bool) {
	switch alg {
	case "RS256", "ES256":
		sum := sha256.Sum256(data)
		return sum[:], crypto.SHA256, true
	case "RS384", "ES384":
		sum := sha512.Sum384(data)
		return sum[:], crypto.SHA384, true
	case "RS512", "ES512":
		sum := sha512.Sum512(data)
		return sum[:], crypto.SHA512, true
	default:
		return nil, 0, false
	}
}

func parseRSAPublicKeyFromJWK(keyRec oidcJWKRecord) (*rsa.PublicKey, error) {
	modBytes, modErr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(keyRec.Mod))
	expBytes, expErr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(keyRec.Exp))
	if modErr != nil || expErr != nil || len(modBytes) == 0 || len(expBytes) == 0 || len(expBytes) > 8 {
		return nil, fmt.Errorf("invalid RSA JWK modulus or exponent")
	}
	modInt := new(big.Int).SetBytes(modBytes)
	expInt := new(big.Int).SetBytes(expBytes)
	if modInt.BitLen() < 2048 || !expInt.IsInt64() || expInt.Int64() < 3 || expInt.Bit(0) == 0 {
		return nil, fmt.Errorf("weak or malformed RSA JWK parameters")
	}
	return &rsa.PublicKey{N: modInt, E: int(expInt.Int64())}, nil
}

func parseECDSAPublicKeyFromJWK(alg string, keyRec oidcJWKRecord) (*ecdsa.PublicKey, int, error) {
	curve, coordLen, expectedCrv := resolveECDSACurveForAlg(alg)
	if curve == nil || strings.TrimSpace(keyRec.Crv) != expectedCrv {
		return nil, 0, fmt.Errorf("unsupported EC curve")
	}
	xBytes, xErr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(keyRec.X))
	yBytes, yErr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(keyRec.Y))
	if xErr != nil || yErr != nil || len(xBytes) == 0 || len(yBytes) == 0 {
		return nil, 0, fmt.Errorf("invalid EC JWK coordinates")
	}
	xInt := new(big.Int).SetBytes(xBytes)
	yInt := new(big.Int).SetBytes(yBytes)
	if !curve.IsOnCurve(xInt, yInt) {
		return nil, 0, fmt.Errorf("EC public key point is not on curve")
	}
	return &ecdsa.PublicKey{Curve: curve, X: xInt, Y: yInt}, coordLen, nil
}

func resolveECDSACurveForAlg(alg string) (elliptic.Curve, int, string) {
	switch alg {
	case "ES256":
		return elliptic.P256(), 32, "P-256"
	case "ES384":
		return elliptic.P384(), 48, "P-384"
	case "ES512":
		return elliptic.P521(), 66, "P-521"
	default:
		return nil, 0, ""
	}
}

func verifyStandardOIDCIDTokenClaims(claims map[string]any, prov ssoProviderRuntimeRow) error {
	rawIss, hasIss := claims["iss"].(string)
	expectedIss := normalizeCanonicalOIDCIssuer(prov.IssuerOrHost)
	actualIss := normalizeCanonicalOIDCIssuer(rawIss)
	if !hasIss || expectedIss == "" || actualIss != expectedIss {
		return apperr.Unauthorized("OIDC id_token issuer mismatch")
	}
	expectedClientID := strings.TrimSpace(prov.ClientID)
	if expectedClientID == "" || !doesAudienceContainClientID(claims["aud"], expectedClientID) {
		return apperr.Unauthorized("OIDC id_token audience does not match client_id")
	}
	expUnix, hasExp := parseJSONUnixTimestampClaim(claims["exp"])
	nowUnix := time.Now().UTC().Unix()
	if !hasExp || expUnix <= nowUnix {
		return apperr.Unauthorized("OIDC id_token is missing exp claim or has expired")
	}
	if nbfUnix, hasNbf := parseJSONUnixTimestampClaim(claims["nbf"]); hasNbf && nowUnix+60 < nbfUnix {
		return apperr.Unauthorized("OIDC id_token is not yet valid")
	}
	return nil
}

func normalizeCanonicalOIDCIssuer(rawIssuer string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(rawIssuer), "/")
	trimmed = strings.TrimSuffix(trimmed, "/authorize")
	trimmed = strings.TrimRight(trimmed, "/")
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Hostname())
	port := parsed.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	authority := host
	if port != "" {
		authority = host + ":" + port
	}
	cleanPath := strings.TrimRight(parsed.EscapedPath(), "/")
	return scheme + "://" + authority + cleanPath
}

func doesAudienceContainClientID(rawAud any, expectedClientID string) bool {
	switch typed := rawAud.(type) {
	case string:
		return strings.TrimSpace(typed) == expectedClientID
	case []any:
		for _, item := range typed {
			if strItem, isStr := item.(string); isStr && strings.TrimSpace(strItem) == expectedClientID {
				return true
			}
		}
	}
	return false
}

func parseJSONUnixTimestampClaim(rawVal any) (int64, bool) {
	switch typed := rawVal.(type) {
	case json.Number:
		if intVal, err := typed.Int64(); err == nil {
			return intVal, intVal > 0
		}
		if floatVal, err := typed.Float64(); err == nil {
			return int64(floatVal), int64(floatVal) > 0
		}
	case float64:
		return int64(typed), int64(typed) > 0
	case int64:
		return typed, typed > 0
	}
	return 0, false
}

func isExplicitlyTrueEmailVerifiedClaim(claims map[string]any) bool {
	rawVal, exists := claims["email_verified"]
	if !exists || rawVal == nil {
		return false
	}
	switch typed := rawVal.(type) {
	case bool:
		return typed
	case string:
		return strings.EqualFold(strings.TrimSpace(typed), "true")
	default:
		return false
	}
}

func extractVerifiedEmailFromClaimsMap(claims map[string]any) string {
	for _, key := range []string{"email", "upn"} {
		strVal, isStr := claims[key].(string)
		if !isStr {
			continue
		}
		trimmed := strings.ToLower(strings.TrimSpace(strVal))
		atIdx := strings.Index(trimmed, "@")
		if atIdx > 0 && atIdx == strings.LastIndex(trimmed, "@") && atIdx < len(trimmed)-1 && !strings.ContainsAny(trimmed, " \t\r\n") {
			return trimmed
		}
	}
	return ""
}

func issueSignedSSOAssertion(clientSecret string, providerID string, account string, ts int64) (string, error) {
	nonceBuf := make([]byte, 8)
	if _, err := rand.Read(nonceBuf); err != nil {
		return "", apperr.Internal("httpapi.issueSignedSSOAssertion rand", err)
	}
	nonceHex := hex.EncodeToString(nonceBuf)
	sigHex := computeSSOAssertionSignatureWithNonce(clientSecret, providerID, account, ts, nonceHex)
	return nonceHex + "." + sigHex, nil
}

func computeSSOAssertionSignatureWithNonce(clientSecret string, providerID string, account string, ts int64, nonceHex string) string {
	mac := hmac.New(sha256.New, []byte(strings.TrimSpace(clientSecret)))
	mac.Write([]byte(fmt.Sprintf("%s:%s:%d:%s", providerID, account, ts, nonceHex)))
	return hex.EncodeToString(mac.Sum(nil))
}

func computeSSOAssertionSignature(clientSecret string, providerID string, account string, ts int64) string {
	mac := hmac.New(sha256.New, []byte(strings.TrimSpace(clientSecret)))
	mac.Write([]byte(fmt.Sprintf("%s:%s:%d", providerID, account, ts)))
	return hex.EncodeToString(mac.Sum(nil))
}
