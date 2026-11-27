package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/mail"
	"strings"
	"time"
	"unicode"

	"github.com/golang-jwt/jwt/v5"
	"weboffice/docspace-server/internal/apperr"
)

const (
	JWT_PURPOSE_SESSION       = "session"
	JWT_PURPOSE_TFA_CHALLENGE = "tfa_challenge"
	JWT_PURPOSE_TFA_ENROLL    = "tfa_enroll"
	JWT_PURPOSE_GUEST_SHARE   = "guest_share"
	TFA_CHALLENGE_TTL         = 5 * time.Minute
	TFA_ENROLL_TTL            = 10 * time.Minute
	GUEST_SHARE_TOKEN_TTL     = 72 * time.Hour
	API_KEY_PREFIX            = "sk-"
	API_KEY_RANDOM_BYTES      = 32
	INVITE_TOKEN_RANDOM_BYTES = 24
	MAX_PASSWORD_LEN          = 128
)

type sessionJWTClaims struct {
	Purpose   string `json:"pur"`
	SessionID string `json:"sid"`
	TenantGen int64  `json:"tgen"`
	UserGen   int64  `json:"ugen"`
	jwt.RegisteredClaims
}

type tfaChallengeClaims struct {
	Purpose    string `json:"pur"`
	Email      string `json:"eml"`
	JTI        string `json:"jti_id"`
	SessionGen int64  `json:"sgen"`
	jwt.RegisteredClaims
}

type guestShareClaims struct {
	Purpose  string `json:"pur"`
	GuestID  string `json:"gid"`
	SharedBy string `json:"sby"`
	jwt.RegisteredClaims
}

func (svc *Service) issueSessionJWT(userID string, sessionID string, tenantGen int64, userGen int64, expiresAt time.Time) (string, error) {
	now := time.Now().UTC()
	claims := sessionJWTClaims{
		Purpose:   JWT_PURPOSE_SESSION,
		SessionID: sessionID,
		TenantGen: tenantGen,
		UserGen:   userGen,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(expiresAt),
		},
	}
	tokenObj := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := tokenObj.SignedString(svc.jwtSecret)
	if err != nil {
		return "", fmt.Errorf("auth.issueSessionJWT sign token: %w", err)
	}
	return signed, nil
}

func (svc *Service) parseSessionJWT(rawToken string) (sessionJWTClaims, error) {
	var claims sessionJWTClaims
	parsed, err := jwt.ParseWithClaims(rawToken, &claims, svc.jwtKeyFunc, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}))
	if err != nil || !parsed.Valid || claims.Purpose != JWT_PURPOSE_SESSION {
		return sessionJWTClaims{}, apperr.Unauthorized("invalid or expired session token")
	}
	return claims, nil
}

func (svc *Service) issueTFAChallengeToken(userID string, email string, sessionGen int64) (string, error) {
	jtiHex, err := randomHexString(16)
	if err != nil {
		return "", fmt.Errorf("auth.issueTFAChallengeToken generate jti: %w", err)
	}
	now := time.Now().UTC()
	claims := tfaChallengeClaims{
		Purpose:    JWT_PURPOSE_TFA_CHALLENGE,
		Email:      email,
		JTI:        jtiHex,
		SessionGen: sessionGen,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        jtiHex,
			Subject:   userID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(TFA_CHALLENGE_TTL)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(svc.jwtSecret)
	if err != nil {
		return "", fmt.Errorf("auth.issueTFAChallengeToken sign token: %w", err)
	}
	return signed, nil
}

func (svc *Service) parseTFAChallengeToken(rawToken string) (tfaChallengeClaims, error) {
	var claims tfaChallengeClaims
	parsed, err := jwt.ParseWithClaims(rawToken, &claims, svc.jwtKeyFunc, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}))
	if err != nil || !parsed.Valid || claims.Purpose != JWT_PURPOSE_TFA_CHALLENGE {
		return tfaChallengeClaims{}, apperr.Unauthorized("invalid or expired 2FA challenge token")
	}
	if claims.JTI == "" {
		claims.JTI = claims.ID
	}
	if strings.TrimSpace(claims.JTI) == "" || claims.SessionGen <= 0 {
		return tfaChallengeClaims{}, apperr.Unauthorized("invalid or legacy 2FA challenge token")
	}
	return claims, nil
}

func (svc *Service) issueTFAEnrollToken(userID string, accountLabel string, sessionGen int64) (string, error) {
	jtiHex, err := randomHexString(16)
	if err != nil {
		return "", fmt.Errorf("auth.issueTFAEnrollToken generate jti: %w", err)
	}
	now := time.Now().UTC()
	claims := tfaChallengeClaims{
		Purpose:    JWT_PURPOSE_TFA_ENROLL,
		Email:      accountLabel,
		JTI:        jtiHex,
		SessionGen: sessionGen,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        jtiHex,
			Subject:   userID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(TFA_ENROLL_TTL)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(svc.jwtSecret)
	if err != nil {
		return "", fmt.Errorf("auth.issueTFAEnrollToken sign token: %w", err)
	}
	return signed, nil
}

func (svc *Service) parseTFAEnrollToken(rawToken string) (tfaChallengeClaims, error) {
	var claims tfaChallengeClaims
	parsed, err := jwt.ParseWithClaims(rawToken, &claims, svc.jwtKeyFunc, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}))
	if err != nil || !parsed.Valid || claims.Purpose != JWT_PURPOSE_TFA_ENROLL {
		return tfaChallengeClaims{}, apperr.Unauthorized("invalid or expired 2FA enrollment token")
	}
	if claims.JTI == "" {
		claims.JTI = claims.ID
	}
	if strings.TrimSpace(claims.JTI) == "" || claims.SessionGen <= 0 {
		return tfaChallengeClaims{}, apperr.Unauthorized("invalid or legacy 2FA enrollment token")
	}
	return claims, nil
}

func (svc *Service) issueGuestShareToken(guestID string, sharedByUserID string) (string, error) {
	now := time.Now().UTC()
	claims := guestShareClaims{
		Purpose:  JWT_PURPOSE_GUEST_SHARE,
		GuestID:  guestID,
		SharedBy: sharedByUserID,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   guestID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(GUEST_SHARE_TOKEN_TTL)),
		},
	}
	signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(svc.jwtSecret)
	if err != nil {
		return "", fmt.Errorf("auth.issueGuestShareToken sign token: %w", err)
	}
	return signed, nil
}

func (svc *Service) parseGuestShareToken(rawToken string) (guestShareClaims, error) {
	var claims guestShareClaims
	parsed, err := jwt.ParseWithClaims(rawToken, &claims, svc.jwtKeyFunc, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}))
	if err != nil || !parsed.Valid || claims.Purpose != JWT_PURPOSE_GUEST_SHARE {
		return guestShareClaims{}, apperr.BadRequest("invalid or expired guest share token")
	}
	return claims, nil
}

func (svc *Service) jwtKeyFunc(_ *jwt.Token) (any, error) {
	return svc.jwtSecret, nil
}

func sha256Hex(raw string) string {
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:])
}

func randomHexString(byteLen int) (string, error) {
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("auth.randomHexString read %d bytes: %w", byteLen, err)
	}
	return hex.EncodeToString(buf), nil
}

type normalizedIdentity struct {
	Username string
	Email    string
	Phone    string
}

func normalizeAccountCredentials(rawAccount string, rawEmail string, rawPhone string) (normalizedIdentity, error) {
	primary := strings.TrimSpace(rawAccount)
	if primary == "" {
		primary = strings.TrimSpace(rawEmail)
	}
	if primary == "" {
		return normalizedIdentity{}, apperr.BadRequest("登录账号不能为空")
	}
	ident, err := classifyPrimaryAccount(primary)
	if err != nil {
		return normalizedIdentity{}, err
	}
	if optEmail := strings.TrimSpace(rawEmail); optEmail != "" && !strings.EqualFold(optEmail, primary) {
		parsedEmail, emailErr := normalizeAndValidateEmail(optEmail)
		if emailErr != nil {
			return normalizedIdentity{}, emailErr
		}
		ident.Email = parsedEmail
	}
	if optPhone := strings.TrimSpace(rawPhone); optPhone != "" && optPhone != primary {
		if !isMainlandMobilePhone(optPhone) {
			return normalizedIdentity{}, apperr.BadRequest("手机号格式不正确，请输入 11 位手机号码")
		}
		ident.Phone = optPhone
	}
	return ident, nil
}

func classifyPrimaryAccount(primary string) (normalizedIdentity, error) {
	if strings.Contains(primary, "@") {
		validEmail, err := normalizeAndValidateEmail(primary)
		if err != nil {
			return normalizedIdentity{}, err
		}
		return normalizedIdentity{Username: validEmail, Email: validEmail}, nil
	}
	if isMainlandMobilePhone(primary) {
		return normalizedIdentity{Username: primary, Phone: primary}, nil
	}
	cleanUser := strings.ToLower(primary)
	runeCount := len([]rune(cleanUser))
	if runeCount < 2 || runeCount > 64 || !isValidUsernameRunes(cleanUser) {
		return normalizedIdentity{}, apperr.BadRequest("账号长度需在 2~64 位之间，支持字母、数字、下划线、中划线或点号")
	}
	return normalizedIdentity{Username: cleanUser}, nil
}

func isValidUsernameRunes(account string) bool {
	for _, ch := range account {
		if unicode.IsLetter(ch) || unicode.IsDigit(ch) || ch == '_' || ch == '-' || ch == '.' {
			continue
		}
		return false
	}
	return true
}

func isMainlandMobilePhone(raw string) bool {
	if len(raw) != 11 || raw[0] != '1' || raw[1] < '3' || raw[1] > '9' {
		return false
	}
	for idx := 2; idx < len(raw); idx++ {
		if raw[idx] < '0' || raw[idx] > '9' {
			return false
		}
	}
	return true
}

func normalizeLoginIdentifier(rawAccount string, rawEmail string) (string, error) {
	ident := strings.TrimSpace(rawAccount)
	if ident == "" {
		ident = strings.TrimSpace(rawEmail)
	}
	if ident == "" {
		return "", apperr.BadRequest("请输入登录账号、手机号或邮箱")
	}
	return strings.ToLower(ident), nil
}

func normalizeAndValidateEmail(rawEmail string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(rawEmail))
	parsedAddr, err := mail.ParseAddress(trimmed)
	if err != nil || parsedAddr.Address != trimmed {
		return "", apperr.BadRequest("联系邮箱格式不正确")
	}
	return trimmed, nil
}

func validatePasswordAgainstPolicy(plainPassword string, settings PortalSettings) error {
	runeLen := len([]rune(plainPassword))
	if runeLen < settings.PasswordMinLen || runeLen > MAX_PASSWORD_LEN {
		return apperr.BadRequest(fmt.Sprintf("password length must be between %d and %d characters", settings.PasswordMinLen, MAX_PASSWORD_LEN))
	}
	hasUpper, hasDigit, hasSymbol := inspectPasswordRunes(plainPassword)
	if settings.ShouldRequireUpper && !hasUpper {
		return apperr.BadRequest("password must contain at least one uppercase letter")
	}
	if settings.ShouldRequireDigit && !hasDigit {
		return apperr.BadRequest("password must contain at least one digit")
	}
	if settings.ShouldRequireSymbol && !hasSymbol {
		return apperr.BadRequest("password must contain at least one symbol")
	}
	return nil
}

func inspectPasswordRunes(plainPassword string) (bool, bool, bool) {
	hasUpper := false
	hasDigit := false
	hasSymbol := false
	for _, ch := range plainPassword {
		switch {
		case unicode.IsUpper(ch):
			hasUpper = true
		case unicode.IsDigit(ch):
			hasDigit = true
		case unicode.IsPunct(ch) || unicode.IsSymbol(ch):
			hasSymbol = true
		}
	}
	return hasUpper, hasDigit, hasSymbol
}
