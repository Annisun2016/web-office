package db

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	CONNECT_PING_TIMEOUT     = 10 * time.Second
	MAX_CONN_LIFETIME        = 30 * time.Minute
	MAX_CONN_LIFETIME_JITTER = 5 * time.Minute
	MAX_CONN_IDLE_TIME       = 5 * time.Minute
	HEALTH_CHECK_PERIOD      = 30 * time.Second
	DEFAULT_LOCK_TIMEOUT_MS  = "15000"
	DEFAULT_IDLE_TX_MS       = "60000"
	DEFAULT_STMT_TIMEOUT_MS  = "120000"
)

// Querier 抽象连接池与事务的公共查询接口，便于仓储方法无缝复用于事务内外。
type Querier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// OpenPool 初始化并探活 PostgreSQL 17 连接池。
func OpenPool(ctx context.Context, databaseURL string, maxConns int32, minConns int32) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("db.OpenPool parse url: %w", err)
	}
	applyPoolResilienceDefaults(poolCfg, maxConns, minConns)

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("db.OpenPool create pool: %w", err)
	}
	pingCtx, cancel := context.WithTimeout(ctx, CONNECT_PING_TIMEOUT)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("db.OpenPool ping postgres: %w", err)
	}
	return pool, nil
}

func applyPoolResilienceDefaults(poolCfg *pgxpool.Config, maxConns int32, minConns int32) {
	poolCfg.MaxConns = maxConns
	poolCfg.MinConns = minConns
	poolCfg.MaxConnLifetime = MAX_CONN_LIFETIME
	poolCfg.MaxConnLifetimeJitter = MAX_CONN_LIFETIME_JITTER
	poolCfg.MaxConnIdleTime = MAX_CONN_IDLE_TIME
	poolCfg.HealthCheckPeriod = HEALTH_CHECK_PERIOD
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	setDefaultRuntimeParam(poolCfg.ConnConfig.RuntimeParams, "lock_timeout", DEFAULT_LOCK_TIMEOUT_MS)
	setDefaultRuntimeParam(poolCfg.ConnConfig.RuntimeParams, "idle_in_transaction_session_timeout", DEFAULT_IDLE_TX_MS)
	setDefaultRuntimeParam(poolCfg.ConnConfig.RuntimeParams, "statement_timeout", DEFAULT_STMT_TIMEOUT_MS)
}

func setDefaultRuntimeParam(params map[string]string, paramKey string, fallbackVal string) {
	if _, exists := params[paramKey]; !exists {
		params[paramKey] = fallbackVal
	}
}

// WithTx 在单个显式数据库事务中运行业务回调，确保异常确定性回滚、成功原子提交。
func WithTx(ctx context.Context, pool *pgxpool.Pool, fn func(tx pgx.Tx) error) error {
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return fmt.Errorf("db.WithTx begin transaction: %w", err)
	}
	defer rollbackOnAbort(ctx, tx)

	if err := fn(tx); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("db.WithTx commit transaction: %w", err)
	}
	return nil
}

func rollbackOnAbort(ctx context.Context, tx pgx.Tx) {
	if err := tx.Rollback(ctx); err != nil && !errors.Is(err, pgx.ErrTxClosed) {
		slog.Error("transaction rollback failed", "err", err)
	}
}
