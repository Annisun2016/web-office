package security

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	TOTP_SECRET_BYTE_SIZE = 20
	TOTP_PERIOD_SECONDS   = 30
	TOTP_DIGITS_MODULO    = 1000000
	TOTP_SKEW_STEPS       = 1
	BACKUP_CODE_COUNT     = 8
	BACKUP_CODE_BYTE_SIZE = 5
	BCRYPT_DEFAULT_COST   = 10
)

// TOTPSetupBundle 包含为用户首次开启双因素认证生成的密钥、扫码 URI 及一次性恢复码。
type TOTPSetupBundle struct {
	SecretBase32     string
	OtpAuthURI       string
	PlainBackupCodes []string
	BackupCodeHashes []string
}

// GenerateTOTPSetupBundle 生成符合 RFC 6238 的 Base32 密钥、otpauth URI 与 8 组一次性恢复码。
func GenerateTOTPSetupBundle(issuer string, accountEmail string) (TOTPSetupBundle, error) {
	secretBytes := make([]byte, TOTP_SECRET_BYTE_SIZE)
	if _, err := rand.Read(secretBytes); err != nil {
		return TOTPSetupBundle{}, fmt.Errorf("security.GenerateTOTPSetupBundle read rand secret: %w", err)
	}
	encoder := base32.StdEncoding.WithPadding(base32.NoPadding)
	secretBase32 := encoder.EncodeToString(secretBytes)

	plainCodes, codeHashes, err := generateBackupCodes()
	if err != nil {
		return TOTPSetupBundle{}, err
	}
	otpURI := buildOtpAuthURI(issuer, accountEmail, secretBase32)
	return TOTPSetupBundle{
		SecretBase32:     secretBase32,
		OtpAuthURI:       otpURI,
		PlainBackupCodes: plainCodes,
		BackupCodeHashes: codeHashes,
	}, nil
}

func generateBackupCodes() ([]string, []string, error) {
	plainCodes := make([]string, 0, BACKUP_CODE_COUNT)
	codeHashes := make([]string, 0, BACKUP_CODE_COUNT)
	rawBuf := make([]byte, BACKUP_CODE_BYTE_SIZE)
	for i := 0; i < BACKUP_CODE_COUNT; i++ {
		if _, err := rand.Read(rawBuf); err != nil {
			return nil, nil, fmt.Errorf("security.generateBackupCodes read rand #%d: %w", i, err)
		}
		rawHex := strings.ToUpper(hex.EncodeToString(rawBuf))
		formatted := rawHex[:5] + "-" + rawHex[5:]
		plainCodes = append(plainCodes, formatted)
		codeHashes = append(codeHashes, HashBackupCode(formatted))
	}
	return plainCodes, codeHashes, nil
}

func buildOtpAuthURI(issuer string, accountEmail string, secretBase32 string) string {
	cleanIssuer := strings.TrimSpace(issuer)
	if cleanIssuer == "" {
		cleanIssuer = "WebOffice DocSpace"
	}
	label := url.PathEscape(cleanIssuer + ":" + strings.TrimSpace(accountEmail))
	query := url.Values{}
	query.Set("secret", secretBase32)
	query.Set("issuer", cleanIssuer)
	query.Set("algorithm", "SHA1")
	query.Set("digits", "6")
	query.Set("period", "30")
	return "otpauth://totp/" + label + "?" + query.Encode()
}

// ComputeTOTPCodeAt 按 RFC 6238 计算指定时刻的 6 位动态口令（供验证与单测共用）。
func ComputeTOTPCodeAt(secretBase32 string, at time.Time) (string, error) {
	secretBytes, err := decodeTOTPSecretBytes(secretBase32)
	if err != nil {
		return "", fmt.Errorf("security.ComputeTOTPCodeAt decode base32: %w", err)
	}
	counter := uint64(at.Unix() / TOTP_PERIOD_SECONDS)
	return hotpSixDigits(secretBytes, counter), nil
}

func decodeTOTPSecretBytes(secretBase32 string) ([]byte, error) {
	cleanSecret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secretBase32), " ", ""))
	if cleanSecret == "" {
		return nil, fmt.Errorf("empty TOTP secret")
	}
	encoder := base32.StdEncoding.WithPadding(base32.NoPadding)
	return encoder.DecodeString(cleanSecret)
}

func hotpSixDigits(secret []byte, counter uint64) string {
	var counterBytes [8]byte
	binary.BigEndian.PutUint64(counterBytes[:], counter)
	mac := hmac.New(sha1.New, secret)
	mac.Write(counterBytes[:])
	digest := mac.Sum(nil)
	offset := digest[len(digest)-1] & 0x0f
	truncated := (uint32(digest[offset]&0x7f) << 24) |
		(uint32(digest[offset+1]) << 16) |
		(uint32(digest[offset+2]) << 8) |
		uint32(digest[offset+3])
	codeValue := truncated % TOTP_DIGITS_MODULO
	return fmt.Sprintf("%06d", codeValue)
}

// VerifyTOTPWithStep 校验 6 位动态码并返回命中的 RFC 6238 时间步编号（用于同时间步防重放）。
func VerifyTOTPWithStep(secretBase32 string, submittedCode string, now time.Time) (int64, bool) {
	trimmedCode := strings.TrimSpace(submittedCode)
	if len(trimmedCode) != 6 {
		return 0, false
	}
	secretBytes, err := decodeTOTPSecretBytes(secretBase32)
	if err != nil {
		return 0, false
	}
	baseStep := now.Unix() / TOTP_PERIOD_SECONDS
	for offset := int64(-TOTP_SKEW_STEPS); offset <= int64(TOTP_SKEW_STEPS); offset++ {
		candidateStep := baseStep + offset
		if candidateStep < 0 {
			continue
		}
		expected := hotpSixDigits(secretBytes, uint64(candidateStep))
		if hmac.Equal([]byte(expected), []byte(trimmedCode)) {
			return candidateStep, true
		}
	}
	return 0, false
}

// IsValidTOTPCode 校验用户输入的 6 位动态码（允许前后 1 个 30 秒时间步防时钟漂移）。
func IsValidTOTPCode(secretBase32 string, submittedCode string, now time.Time) bool {
	_, isValid := VerifyTOTPWithStep(secretBase32, submittedCode, now)
	return isValid
}

// HashBackupCode 对恢复码执行大小写与连字符无关的 SHA-256 摘要。
func HashBackupCode(rawCode string) string {
	normalized := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(rawCode), "-", ""))
	sum := sha256.Sum256([]byte("docspace-backup:" + normalized))
	return hex.EncodeToString(sum[:])
}

// ConsumeBackupCode 校验并一次性核销匹配的恢复码哈希，返回核销后的剩余哈希列表与是否命中。
func ConsumeBackupCode(existingHashes []string, submittedCode string) ([]string, bool) {
	targetHash := HashBackupCode(submittedCode)
	remaining := make([]string, 0, len(existingHashes))
	isMatched := false
	for _, stored := range existingHashes {
		if !isMatched && hmac.Equal([]byte(stored), []byte(targetHash)) {
			isMatched = true
			continue
		}
		remaining = append(remaining, stored)
	}
	return remaining, isMatched
}

// HashPassword 使用 bcrypt 生成安全密码哈希。
func HashPassword(plainPassword string) (string, error) {
	hashedBytes, err := bcrypt.GenerateFromPassword([]byte(plainPassword), BCRYPT_DEFAULT_COST)
	if err != nil {
		return "", fmt.Errorf("security.HashPassword bcrypt: %w", err)
	}
	return string(hashedBytes), nil
}

// IsPasswordMatch 恒定时间验证明文密码与 bcrypt 哈希。
func IsPasswordMatch(passwordHash string, plainPassword string) bool {
	return bcrypt.CompareHashAndPassword([]byte(passwordHash), []byte(plainPassword)) == nil
}
