package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DEFAULT_ENV_MODE         = "development"
	ENV_MODE_PRODUCTION      = "production"
	DEFAULT_HTTP_ADDR        = "127.0.0.1:8090"
	DEFAULT_DATABASE_URL     = "postgres://docspace:docspace_dev_secret@127.0.0.1:5432/docspace?sslmode=disable"
	DEFAULT_JWT_SECRET       = "weboffice-docspace-dev-hmac-secret-minimum-32-bytes"
	INSECURE_DEV_DB_SECRET   = "docspace_dev_secret"
	DEFAULT_STORAGE_DIR      = "./data/blobs"
	DEFAULT_SHUTDOWN_SEC     = 15
	MIN_JWT_SECRET_BYTE_SIZE = 32
	DEFAULT_DB_MAX_CONNS     = 48
	DEFAULT_DB_MIN_CONNS     = 2
)

// ServerConfig 保存服务端启动与运行所需的强类型配置。
type ServerConfig struct {
	Environment     string
	HTTPAddr        string
	DatabaseURL     string
	JWTSecret       string
	StorageRootDir  string
	WebDistDir      string
	ShutdownTimeout time.Duration
	DBMaxConns      int32
	DBMinConns      int32
	CookieName      string
	IsSecureCookie  bool
}

// IsProduction 判断当前服务端是否运行于显式生产环境模式。
func (cfg ServerConfig) IsProduction() bool {
	return strings.EqualFold(strings.TrimSpace(cfg.Environment), ENV_MODE_PRODUCTION)
}

// LoadFromEnv 从环境变量读取服务端配置并执行合法性校验。
func LoadFromEnv() (ServerConfig, error) {
	shutdownSec, err := readEnvPositiveInt("DOCSPACE_SHUTDOWN_SEC", DEFAULT_SHUTDOWN_SEC)
	if err != nil {
		return ServerConfig{}, err
	}
	maxConns, err := readEnvPositiveInt("DOCSPACE_DB_MAX_CONNS", DEFAULT_DB_MAX_CONNS)
	if err != nil {
		return ServerConfig{}, err
	}
	envMode := strings.ToLower(readEnvString("DOCSPACE_ENV", DEFAULT_ENV_MODE))
	isProd := envMode == ENV_MODE_PRODUCTION
	cfg := ServerConfig{
		Environment:     envMode,
		HTTPAddr:        readEnvString("DOCSPACE_HTTP_ADDR", DEFAULT_HTTP_ADDR),
		DatabaseURL:     readEnvString("DOCSPACE_DATABASE_URL", DEFAULT_DATABASE_URL),
		JWTSecret:       readEnvString("DOCSPACE_JWT_SECRET", DEFAULT_JWT_SECRET),
		StorageRootDir:  readEnvString("DOCSPACE_STORAGE_DIR", DEFAULT_STORAGE_DIR),
		WebDistDir:      readEnvString("DOCSPACE_WEB_DIST_DIR", ""),
		ShutdownTimeout: time.Duration(shutdownSec) * time.Second,
		DBMaxConns:      int32(maxConns),
		DBMinConns:      DEFAULT_DB_MIN_CONNS,
		CookieName:      "docspace_auth_token",
		IsSecureCookie:  readEnvBool("DOCSPACE_SECURE_COOKIE", isProd),
	}
	if err := cfg.Validate(); err != nil {
		return ServerConfig{}, err
	}
	return cfg, nil
}

// Validate 校验核心配置项完整性与安全底线。
func (cfg ServerConfig) Validate() error {
	if !isValidEnvironmentMode(cfg.Environment) {
		return fmt.Errorf("config.Validate: unsupported DOCSPACE_ENV %q", cfg.Environment)
	}
	if strings.TrimSpace(cfg.HTTPAddr) == "" {
		return fmt.Errorf("config.Validate: HTTPAddr must not be empty")
	}
	if !strings.HasPrefix(cfg.DatabaseURL, "postgres://") && !strings.HasPrefix(cfg.DatabaseURL, "postgresql://") {
		return fmt.Errorf("config.Validate: DatabaseURL must start with postgres:// or postgresql://")
	}
	if len(cfg.JWTSecret) < MIN_JWT_SECRET_BYTE_SIZE {
		return fmt.Errorf("config.Validate: JWTSecret must be at least %d bytes", MIN_JWT_SECRET_BYTE_SIZE)
	}
	if cfg.DBMaxConns < cfg.DBMinConns {
		return fmt.Errorf("config.Validate: DBMaxConns (%d) < DBMinConns (%d)", cfg.DBMaxConns, cfg.DBMinConns)
	}
	return validateProductionSecurity(cfg)
}

func isValidEnvironmentMode(rawMode string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(rawMode))
	return trimmed == "" || trimmed == "development" || trimmed == "staging" || trimmed == "production" || trimmed == "test"
}

func validateProductionSecurity(cfg ServerConfig) error {
	if !cfg.IsProduction() {
		return nil
	}
	if strings.TrimSpace(cfg.JWTSecret) == DEFAULT_JWT_SECRET {
		return fmt.Errorf("config.Validate: production mode forbids default development DOCSPACE_JWT_SECRET")
	}
	if strings.Contains(cfg.DatabaseURL, INSECURE_DEV_DB_SECRET) {
		return fmt.Errorf("config.Validate: production mode forbids default development database password")
	}
	return nil
}

func readEnvString(envKey string, fallback string) string {
	rawValue := strings.TrimSpace(os.Getenv(envKey))
	if rawValue == "" {
		return fallback
	}
	return rawValue
}

func readEnvPositiveInt(envKey string, fallback int) (int, error) {
	rawValue := strings.TrimSpace(os.Getenv(envKey))
	if rawValue == "" {
		return fallback, nil
	}
	parsedValue, err := strconv.Atoi(rawValue)
	if err != nil || parsedValue <= 0 {
		return 0, fmt.Errorf("config.readEnvPositiveInt %s=%q: must be positive integer", envKey, rawValue)
	}
	return parsedValue, nil
}

func readEnvBool(envKey string, fallback bool) bool {
	rawValue := strings.TrimSpace(strings.ToLower(os.Getenv(envKey)))
	if rawValue == "" {
		return fallback
	}
	return rawValue == "1" || rawValue == "true" || rawValue == "yes"
}
