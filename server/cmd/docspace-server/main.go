package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"
	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/config"
	"weboffice/docspace-server/internal/db"
	"weboffice/docspace-server/internal/httpapi"
	"weboffice/docspace-server/internal/realtime"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/webhooks"
)

const (
	HTTP_MAX_HEADER_BYTES    = 64 << 10
	HTTP_READ_HEADER_TIMEOUT = 10 * time.Second
	HTTP_READ_TIMEOUT        = 45 * time.Second
	HTTP_WRITE_TIMEOUT       = 90 * time.Second
	HTTP_IDLE_TIMEOUT        = 120 * time.Second
	VDR_SWEEP_INTERVAL       = 30 * time.Minute
	STORAGE_CLEANUP_INTERVAL = 1 * time.Hour
	UPLOAD_PART_MAX_AGE      = 24 * time.Hour
	TEMP_ARCHIVE_ZIP_MAX_AGE = 6 * time.Hour
)

type gracefulStoppable interface {
	Shutdown()
}

type runtimeLifecycleStack struct {
	httpSrv      *http.Server
	collabHub    gracefulStoppable
	workspaceHub gracefulStoppable
	opRunner     *vfs.AsyncTaskRunner
	webhookSvc   gracefulStoppable
	pool         *pgxpool.Pool
	vfsSvc       *vfs.Service
	apiServer    *httpapi.Server
}

func main() {
	if err := runServer(); err != nil {
		slog.Error("docspace server exited with error", "err", err)
		os.Exit(1)
	}
}

func runServer() error {
	sigCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	daemonCtx, cancelDaemons := context.WithCancel(context.Background())
	defer cancelDaemons()

	cfg, err := config.LoadFromEnv()
	if err != nil {
		return fmt.Errorf("main.runServer load config: %w", err)
	}
	stack, initErr := initializeServerStack(sigCtx, daemonCtx, cfg)
	if initErr != nil {
		return initErr
	}
	return serveAndShutdownLayered(sigCtx, daemonCtx, cancelDaemons, stack, cfg.ShutdownTimeout)
}

func initializeServerStack(
	sigCtx context.Context,
	daemonCtx context.Context,
	cfg config.ServerConfig,
) (*runtimeLifecycleStack, error) {
	pool, err := db.OpenPool(sigCtx, cfg.DatabaseURL, cfg.DBMaxConns, cfg.DBMinConns)
	if err != nil {
		return nil, fmt.Errorf("main.runServer open db pool: %w", err)
	}
	if migErr := db.RunMigrations(sigCtx, pool); migErr != nil {
		pool.Close()
		return nil, fmt.Errorf("main.runServer run migrations: %w", migErr)
	}
	blobStore, blobErr := storage.NewBlobStorage(cfg.StorageRootDir)
	if blobErr != nil {
		pool.Close()
		return nil, fmt.Errorf("main.runServer init blob storage: %w", blobErr)
	}
	return assembleRuntimeServices(daemonCtx, cfg, pool, blobStore), nil
}

func assembleRuntimeServices(
	daemonCtx context.Context,
	cfg config.ServerConfig,
	pool *pgxpool.Pool,
	blobStore *storage.BlobStorage,
) *runtimeLifecycleStack {
	chunkMgr := storage.NewChunkUploadManager(blobStore)
	authSvc := auth.NewService(pool, cfg.JWTSecret, security.NewBruteForceLimiter())
	vfsSvc := vfs.NewService(pool, blobStore, chunkMgr, cfg.JWTSecret)
	opRunner := vfs.NewAsyncTaskRunner(daemonCtx, vfsSvc)
	workspaceHub := realtime.NewWorkspaceHub(pool, vfsSvc)
	collabHub := realtime.NewCollabHub(pool, vfsSvc)
	webhookSvc := webhooks.NewService(pool, false)
	apiServer := httpapi.NewServer(cfg, pool, authSvc, vfsSvc, httpapi.ServerDeps{
		BlobStore:    blobStore,
		OpRunner:     opRunner,
		WebhookSvc:   webhookSvc,
		WorkspaceHub: workspaceHub,
		CollabHub:    collabHub,
	})
	return &runtimeLifecycleStack{
		httpSrv:      buildHTTPServer(cfg.HTTPAddr, apiServer.Handler()),
		collabHub:    collabHub,
		workspaceHub: workspaceHub,
		opRunner:     opRunner,
		webhookSvc:   webhookSvc,
		pool:         pool,
		vfsSvc:       vfsSvc,
		apiServer:    apiServer,
	}
}

func buildHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		MaxHeaderBytes:    HTTP_MAX_HEADER_BYTES,
		ReadHeaderTimeout: HTTP_READ_HEADER_TIMEOUT,
		ReadTimeout:       HTTP_READ_TIMEOUT,
		WriteTimeout:      HTTP_WRITE_TIMEOUT,
		IdleTimeout:       HTTP_IDLE_TIMEOUT,
	}
}

func serveAndShutdownLayered(
	sigCtx context.Context,
	daemonCtx context.Context,
	cancelDaemons context.CancelFunc,
	stack *runtimeLifecycleStack,
	shutdownTimeout time.Duration,
) error {
	daemonGroup, daemonGroupCtx := errgroup.WithContext(daemonCtx)
	registerMaintenanceDaemons(daemonGroup, daemonGroupCtx, stack.vfsSvc, stack.apiServer)

	listenErrCh := make(chan error, 1)
	go func() {
		slog.Info("docspace HTTP server listening", "addr", stack.httpSrv.Addr)
		if serveErr := stack.httpSrv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			listenErrCh <- fmt.Errorf("main.serveAndShutdownLayered listen: %w", serveErr)
			return
		}
		listenErrCh <- nil
	}()

	var listenErr error
	hasListenExited := false
	select {
	case <-sigCtx.Done():
	case listenErr = <-listenErrCh:
		hasListenExited = true
	}
	return executeLayeredShutdown(stack, daemonGroup, cancelDaemons, listenErrCh, hasListenExited, listenErr, shutdownTimeout)
}

func executeLayeredShutdown(
	stack *runtimeLifecycleStack,
	daemonGroup *errgroup.Group,
	cancelDaemons context.CancelFunc,
	listenErrCh <-chan error,
	hasListenExited bool,
	initialErr error,
	shutdownTimeout time.Duration,
) error {
	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancelShutdown()

	finalErr := initialErr
	if err := stack.httpSrv.Shutdown(shutdownCtx); err != nil && finalErr == nil {
		finalErr = fmt.Errorf("main.executeLayeredShutdown http shutdown: %w", err)
	}
	if !hasListenExited {
		if listenErr := <-listenErrCh; listenErr != nil && finalErr == nil {
			finalErr = listenErr
		}
	}
	stack.collabHub.Shutdown()
	stack.workspaceHub.Shutdown()

	cancelDaemons()
	stack.opRunner.Shutdown()
	if daemonErr := daemonGroup.Wait(); daemonErr != nil && finalErr == nil {
		finalErr = daemonErr
	}
	stack.webhookSvc.Shutdown()
	stack.pool.Close()
	return finalErr
}

func registerMaintenanceDaemons(
	group *errgroup.Group,
	groupCtx context.Context,
	_ *vfs.Service,
	apiServer *httpapi.Server,
) {
	group.Go(func() error {
		return runVDRLifetimeDaemon(groupCtx, apiServer)
	})
	group.Go(func() error {
		return runStorageCleanupDaemon(groupCtx, apiServer)
	})
	group.Go(func() error {
		return apiServer.RunAutoBackupDaemon(groupCtx)
	})
	group.Go(func() error {
		return apiServer.RunAuditRetentionDaemon(groupCtx)
	})
}

func runVDRLifetimeDaemon(ctx context.Context, apiServer *httpapi.Server) error {
	ticker := time.NewTicker(VDR_SWEEP_INTERVAL)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case now := <-ticker.C:
			if _, err := apiServer.RunGuardedVDRLifetimeSweep(ctx, now.UTC()); err != nil {
				slog.Warn("VDR lifetime sweep warning", "err", err)
			}
		}
	}
}

func runStorageCleanupDaemon(ctx context.Context, apiServer *httpapi.Server) error {
	if _, err := apiServer.RunGuardedStorageAndGovernanceSweep(ctx, time.Now().UTC(), UPLOAD_PART_MAX_AGE, TEMP_ARCHIVE_ZIP_MAX_AGE); err != nil {
		slog.Warn("storage cleanup sweep warning", "err", err)
	}
	ticker := time.NewTicker(STORAGE_CLEANUP_INTERVAL)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case now := <-ticker.C:
			if _, err := apiServer.RunGuardedStorageAndGovernanceSweep(ctx, now.UTC(), UPLOAD_PART_MAX_AGE, TEMP_ARCHIVE_ZIP_MAX_AGE); err != nil {
				slog.Warn("storage cleanup sweep warning", "err", err)
			}
		}
	}
}
