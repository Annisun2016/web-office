package storage_test

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"weboffice/docspace-server/internal/storage"
)

func TestChunkUploadConcurrentFinalizeAndOrphanSweepRaceFree(testObj *testing.T) {
	blobStore, err := storage.NewBlobStorage(testObj.TempDir())
	if err != nil {
		testObj.Fatalf("NewBlobStorage failed: %v", err)
	}
	chunkMgr := storage.NewChunkUploadManager(blobStore)
	youngOrphan, expiredOrphan := seedOrphanPartFixtures(testObj, blobStore.TempDir(), -3*time.Hour)
	stopSweeper := startConcurrentPartSweeper(testObj, chunkMgr, time.Hour)

	content := bytes.Repeat([]byte("chunk-payload-block-"), 1024)
	for round := 0; round < 12; round++ {
		runSingleChunkSessionRound(testObj, chunkMgr, round, content, stopSweeper)
	}
	stopSweeper()

	if _, statErr := os.Stat(youngOrphan); statErr != nil {
		testObj.Fatalf("expected young .part preserved before cutoff, err=%v", statErr)
	}
	if _, statErr := os.Stat(expiredOrphan); !os.IsNotExist(statErr) {
		testObj.Fatalf("expected expired orphan .part removed, err=%v", statErr)
	}
}

func seedOrphanPartFixtures(testObj *testing.T, tempDir string, staleOffset time.Duration) (string, string) {
	testObj.Helper()
	youngOrphan := filepath.Join(tempDir, "fresh-untracked.part")
	if err := os.WriteFile(youngOrphan, []byte("fresh"), 0o600); err != nil {
		testObj.Fatalf("write young orphan failed: %v", err)
	}
	expiredOrphan := filepath.Join(tempDir, "old-untracked.part")
	if err := os.WriteFile(expiredOrphan, []byte("expired"), 0o600); err != nil {
		testObj.Fatalf("write expired orphan failed: %v", err)
	}
	staleStamp := time.Now().UTC().Add(staleOffset)
	if err := os.Chtimes(expiredOrphan, staleStamp, staleStamp); err != nil {
		testObj.Fatalf("chtimes expired orphan failed: %v", err)
	}
	return youngOrphan, expiredOrphan
}

func startConcurrentPartSweeper(testObj *testing.T, chunkMgr *storage.ChunkUploadManager, ttl time.Duration) func() {
	stopCh := make(chan struct{})
	var stopOnce sync.Once
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stopCh:
				return
			default:
				if _, sweepErr := chunkMgr.CleanupExpiredUploadParts(context.Background(), ttl); sweepErr != nil {
					testObj.Errorf("CleanupExpiredUploadParts failed: %v", sweepErr)
					return
				}
			}
		}
	}()
	return func() {
		stopOnce.Do(func() { close(stopCh) })
		wg.Wait()
	}
}

func runSingleChunkSessionRound(testObj *testing.T, chunkMgr *storage.ChunkUploadManager, round int, content []byte, stopSweeper func()) {
	testObj.Helper()
	meta, createErr := chunkMgr.CreateSession("owner-u1", "", "folder-1", int64(len(content)), storage.CONFLICT_DUPLICATE)
	if createErr != nil {
		stopSweeper()
		testObj.Fatalf("CreateSession round=%d failed: %v", round, createErr)
	}
	if _, appendErr := chunkMgr.AppendChunk(meta.SessionID, "owner-u1", 0, bytes.NewReader(content)); appendErr != nil {
		stopSweeper()
		testObj.Fatalf("AppendChunk round=%d failed: %v", round, appendErr)
	}
	if _, stored, finErr := chunkMgr.FinalizeSession(meta.SessionID, "owner-u1"); finErr != nil || stored.SizeBytes != int64(len(content)) {
		stopSweeper()
		testObj.Fatalf("FinalizeSession round=%d failed: %v", round, finErr)
	}
}
