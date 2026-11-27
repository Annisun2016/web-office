package storage

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	DIR_PERM_MODE  = 0o750
	FILE_PERM_MODE = 0o640
)

// StoredBlob 描述一次原子流式写入完成后的物理对象指纹与大小。
type StoredBlob struct {
	BlobKey   string `json:"blobKey"`
	SHA256Hex string `json:"sha256Hex"`
	SizeBytes int64  `json:"sizeBytes"`
}

// BlobStorage 管理本地磁盘上的两级哈希目录对象存储、临时分片区、临时打包归档区与协同崩溃兜底区。
type BlobStorage struct {
	rootDir      string
	blobsDir     string
	tempDir      string
	archivesDir  string
	crashDir     string
	objMu        sync.Mutex
	inFlightPins map[string]int
}

// NewBlobStorage 初始化对象存储目录树并校验可写性。
func NewBlobStorage(rootDir string) (*BlobStorage, error) {
	cleanRoot := filepath.Clean(strings.TrimSpace(rootDir))
	if cleanRoot == "" || cleanRoot == "." {
		return nil, fmt.Errorf("storage.NewBlobStorage: invalid empty rootDir")
	}
	store := &BlobStorage{
		rootDir:      cleanRoot,
		blobsDir:     filepath.Join(cleanRoot, "objects"),
		tempDir:      filepath.Join(cleanRoot, "tmp"),
		archivesDir:  filepath.Join(cleanRoot, "tmp", "archives"),
		crashDir:     filepath.Join(cleanRoot, "save_crash"),
		inFlightPins: make(map[string]int),
	}
	for _, subDir := range []string{store.blobsDir, store.tempDir, store.archivesDir, store.crashDir} {
		if err := os.MkdirAll(subDir, DIR_PERM_MODE); err != nil {
			return nil, fmt.Errorf("storage.NewBlobStorage mkdir %s: %w", subDir, err)
		}
	}
	return store, nil
}

// TempDir 返回分片上传工作区路径。
func (store *BlobStorage) TempDir() string {
	return store.tempDir
}

// ArchivesDir 返回批量打包下载临时 ZIP 归档目录路径。
func (store *BlobStorage) ArchivesDir() string {
	return store.archivesDir
}

// BlobKeyFromSHA256 根据 64 位十六进制 SHA-256 生成标准两级内容寻址键。
func BlobKeyFromSHA256(sha256Hex string) (string, error) {
	cleanHex := strings.ToLower(strings.TrimSpace(sha256Hex))
	if len(cleanHex) < 4 || strings.ContainsAny(cleanHex, "/\\..") {
		return "", fmt.Errorf("storage.BlobKeyFromSHA256 invalid sha256 %q", sha256Hex)
	}
	return cleanHex[:2] + "/" + cleanHex[2:4] + "/" + cleanHex, nil
}

// WriteStream 流式读取输入数据写入临时文件，计算 SHA-256 后原子重命名归入内容寻址路径。
func (store *BlobStorage) WriteStream(reader io.Reader) (StoredBlob, error) {
	stored, unpin, err := store.WriteStreamPinned(reader)
	if err != nil {
		return StoredBlob{}, err
	}
	unpin()
	return stored, nil
}

// WriteStreamPinned 流式落盘并在返回前原子增加进程内引用计数护栏，调用方在写库事务结束后必须调用返回的 unpin 函数。
func (store *BlobStorage) WriteStreamPinned(reader io.Reader) (StoredBlob, func(), error) {
	tempPath, tempFile, err := store.createTempFile("stream-")
	if err != nil {
		return StoredBlob{}, nil, err
	}
	hasher := sha256.New()
	multiWriter := io.MultiWriter(tempFile, hasher)
	writtenBytes, copyErr := io.Copy(multiWriter, reader)
	closeErr := tempFile.Close()
	if copyErr != nil {
		removeQuietly(tempPath)
		return StoredBlob{}, nil, fmt.Errorf("storage.WriteStream copy stream: %w", copyErr)
	}
	if closeErr != nil {
		removeQuietly(tempPath)
		return StoredBlob{}, nil, fmt.Errorf("storage.WriteStream close temp file: %w", closeErr)
	}
	sumHex := hex.EncodeToString(hasher.Sum(nil))
	return store.PromoteTempFilePinned(tempPath, sumHex, writtenBytes)
}

// PromoteTempFile 将已完成写入并算出哈希的临时文件原子迁入正式内容寻址目录。
func (store *BlobStorage) PromoteTempFile(tempPath string, sha256Hex string, sizeBytes int64) (StoredBlob, error) {
	stored, unpin, err := store.PromoteTempFilePinned(tempPath, sha256Hex, sizeBytes)
	if err != nil {
		return StoredBlob{}, err
	}
	unpin()
	return stored, nil
}

// PromoteTempFilePinned 在互斥锁保护下将临时文件原子晋升至正式对象池并登记 in-flight 引用护栏，杜绝与并发 GC 的 TOCTOU 竞态。
func (store *BlobStorage) PromoteTempFilePinned(tempPath string, sha256Hex string, sizeBytes int64) (StoredBlob, func(), error) {
	cleanHex := strings.ToLower(strings.TrimSpace(sha256Hex))
	blobKey, keyErr := BlobKeyFromSHA256(cleanHex)
	if keyErr != nil {
		removeQuietly(tempPath)
		return StoredBlob{}, nil, keyErr
	}
	destPath, err := store.resolveSafeObjectPath(blobKey)
	if err != nil {
		removeQuietly(tempPath)
		return StoredBlob{}, nil, err
	}
	store.objMu.Lock()
	defer store.objMu.Unlock()
	if err := placeOrReuseObjectFileLocked(tempPath, destPath); err != nil {
		return StoredBlob{}, nil, err
	}
	store.inFlightPins[cleanHex]++
	var unpinOnce sync.Once
	unpinFn := func() {
		unpinOnce.Do(func() { store.UnpinBlob(cleanHex) })
	}
	return StoredBlob{BlobKey: blobKey, SHA256Hex: cleanHex, SizeBytes: sizeBytes}, unpinFn, nil
}

func placeOrReuseObjectFileLocked(tempPath string, destPath string) error {
	if err := os.MkdirAll(filepath.Dir(destPath), DIR_PERM_MODE); err != nil {
		removeQuietly(tempPath)
		return fmt.Errorf("storage.PromoteTempFile mkdir parent: %w", err)
	}
	if _, statErr := os.Stat(destPath); statErr == nil {
		removeQuietly(tempPath)
		return nil
	}
	if err := os.Rename(tempPath, destPath); err != nil {
		removeQuietly(tempPath)
		return fmt.Errorf("storage.PromoteTempFile rename to %s: %w", destPath, err)
	}
	return nil
}

// UnpinBlob 释放一次进程内 in-flight 对象引用护栏。
func (store *BlobStorage) UnpinBlob(sha256Hex string) {
	cleanHex := strings.ToLower(strings.TrimSpace(sha256Hex))
	if cleanHex == "" {
		return
	}
	store.objMu.Lock()
	defer store.objMu.Unlock()
	cur := store.inFlightPins[cleanHex]
	if cur <= 1 {
		delete(store.inFlightPins, cleanHex)
		return
	}
	store.inFlightPins[cleanHex] = cur - 1
}

// HasObject 校验给定 SHA-256 对应的物理 Blob 文件是否真实存在于磁盘上。
func (store *BlobStorage) HasObject(sha256Hex string) bool {
	blobKey, err := BlobKeyFromSHA256(sha256Hex)
	if err != nil {
		return false
	}
	fullPath, err := store.resolveSafeObjectPath(blobKey)
	if err != nil {
		return false
	}
	store.objMu.Lock()
	defer store.objMu.Unlock()
	info, statErr := os.Stat(fullPath)
	return statErr == nil && !info.IsDir()
}

// OpenStream 打开正式存储对象的只读文件句柄，调用方必须负责 Close。
func (store *BlobStorage) OpenStream(blobKey string) (*os.File, error) {
	fullPath, err := store.resolveSafeObjectPath(blobKey)
	if err != nil {
		return nil, err
	}
	fileHandle, err := os.Open(fullPath)
	if err != nil {
		return nil, fmt.Errorf("storage.OpenStream open %s: %w", blobKey, err)
	}
	return fileHandle, nil
}

// OpenBlobReader 按 SHA-256 指纹打开只读 *os.File 与文件元信息，支撑 http.ServeContent 零拷贝 Range 响应。
func (store *BlobStorage) OpenBlobReader(sha256Hex string) (*os.File, os.FileInfo, error) {
	blobKey, err := BlobKeyFromSHA256(sha256Hex)
	if err != nil {
		return nil, nil, err
	}
	return store.OpenStreamWithInfo(blobKey)
}

// OpenStreamWithInfo 按 blobKey 打开只读 *os.File 并同时返回 os.FileInfo。
func (store *BlobStorage) OpenStreamWithInfo(blobKey string) (*os.File, os.FileInfo, error) {
	handle, err := store.OpenStream(blobKey)
	if err != nil {
		return nil, nil, err
	}
	info, statErr := handle.Stat()
	if statErr != nil {
		closeQuietly(handle)
		return nil, nil, fmt.Errorf("storage.OpenStreamWithInfo stat %s: %w", blobKey, statErr)
	}
	return handle, info, nil
}

// RemoveObjectBySHA256 在满足最小保护期条件且无并发 in-flight 引用护栏时安全删除磁盘物理 Blob 对象。
func (store *BlobStorage) RemoveObjectBySHA256(sha256Hex string, minAge time.Duration) (bool, error) {
	cleanHex := strings.ToLower(strings.TrimSpace(sha256Hex))
	blobKey, err := BlobKeyFromSHA256(cleanHex)
	if err != nil {
		return false, err
	}
	fullPath, err := store.resolveSafeObjectPath(blobKey)
	if err != nil {
		return false, err
	}
	store.objMu.Lock()
	defer store.objMu.Unlock()
	if store.inFlightPins[cleanHex] > 0 {
		return false, nil
	}
	info, statErr := os.Stat(fullPath)
	if os.IsNotExist(statErr) {
		return false, nil
	}
	if statErr != nil {
		return false, fmt.Errorf("storage.RemoveObjectBySHA256 stat %s: %w", blobKey, statErr)
	}
	if minAge > 0 && time.Since(info.ModTime()) < minAge {
		return false, nil
	}
	if rmErr := os.Remove(fullPath); rmErr != nil && !os.IsNotExist(rmErr) {
		return false, fmt.Errorf("storage.RemoveObjectBySHA256 remove %s: %w", blobKey, rmErr)
	}
	return true, nil
}

// RemoveTempArchive 同步删除指定异步操作已生成的 tmp/archives/{opId}.zip 归档包。
func (store *BlobStorage) RemoveTempArchive(opID string) {
	safeID := filepath.Base(strings.TrimSpace(opID))
	if safeID == "" || safeID == "." || safeID == ".." {
		return
	}
	removeQuietly(filepath.Join(store.archivesDir, safeID+".zip"))
}

// CreateTempArchiveFile 在 tmp/archives 下创建供流式 ZIP 打包写入的临时归档文件。
func (store *BlobStorage) CreateTempArchiveFile(opID string) (string, *os.File, error) {
	safeID := filepath.Base(strings.TrimSpace(opID))
	if safeID == "" || safeID == "." || safeID == ".." {
		return "", nil, fmt.Errorf("storage.CreateTempArchiveFile invalid opID %q", opID)
	}
	if err := os.MkdirAll(store.archivesDir, DIR_PERM_MODE); err != nil {
		return "", nil, fmt.Errorf("storage.CreateTempArchiveFile mkdir: %w", err)
	}
	archivePath := filepath.Join(store.archivesDir, safeID+".zip")
	handle, err := os.OpenFile(archivePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, FILE_PERM_MODE)
	if err != nil {
		return "", nil, fmt.Errorf("storage.CreateTempArchiveFile open %s: %w", archivePath, err)
	}
	return archivePath, handle, nil
}

// OpenTempArchive 打开已完成打包的临时 ZIP 归档文件只读句柄与元信息。
func (store *BlobStorage) OpenTempArchive(opID string) (*os.File, os.FileInfo, error) {
	safeID := filepath.Base(strings.TrimSpace(opID))
	if safeID == "" || safeID == "." || safeID == ".." {
		return nil, nil, fmt.Errorf("storage.OpenTempArchive invalid opID %q", opID)
	}
	archivePath := filepath.Join(store.archivesDir, safeID+".zip")
	handle, err := os.Open(archivePath)
	if err != nil {
		return nil, nil, fmt.Errorf("storage.OpenTempArchive open %s: %w", safeID, err)
	}
	info, statErr := handle.Stat()
	if statErr != nil {
		closeQuietly(handle)
		return nil, nil, fmt.Errorf("storage.OpenTempArchive stat %s: %w", safeID, statErr)
	}
	return handle, info, nil
}

// CleanupExpiredTempArchives 清理 tmp/archives 中超过 maxAge 的过期临时打包归档。
func (store *BlobStorage) CleanupExpiredTempArchives(maxAge time.Duration) (int, error) {
	entries, err := os.ReadDir(store.archivesDir)
	if os.IsNotExist(err) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("storage.CleanupExpiredTempArchives readdir: %w", err)
	}
	cutoff := time.Now().Add(-maxAge)
	removedCount := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".zip") {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr == nil && info.ModTime().Before(cutoff) {
			removeQuietly(filepath.Join(store.archivesDir, entry.Name()))
			removedCount++
		}
	}
	return removedCount, nil
}

// SaveCrashSnapshot 在协同保存异常时将未落库快照写入 save_crash 兜底目录防丢稿。
func (store *BlobStorage) SaveCrashSnapshot(fileID string, payload []byte) (string, error) {
	safeName := filepath.Base(strings.TrimSpace(fileID)) + ".crash"
	crashPath := filepath.Join(store.crashDir, safeName)
	if err := os.WriteFile(crashPath, payload, FILE_PERM_MODE); err != nil {
		return "", fmt.Errorf("storage.SaveCrashSnapshot write %s: %w", crashPath, err)
	}
	return crashPath, nil
}

// SaveCrashSnapshotFromBlob 将已落盘对象流式复制到 save_crash 兜底目录，避免大文件缓冲进堆内存。
func (store *BlobStorage) SaveCrashSnapshotFromBlob(fileID string, blobKey string) (string, error) {
	srcHandle, err := store.OpenStream(blobKey)
	if err != nil {
		return "", err
	}
	defer closeQuietly(srcHandle)
	safeName := filepath.Base(strings.TrimSpace(fileID)) + ".crash"
	crashPath := filepath.Join(store.crashDir, safeName)
	dstHandle, openErr := os.OpenFile(crashPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, FILE_PERM_MODE)
	if openErr != nil {
		return "", fmt.Errorf("storage.SaveCrashSnapshotFromBlob create %s: %w", crashPath, openErr)
	}
	_, copyErr := io.Copy(dstHandle, srcHandle)
	closeErr := dstHandle.Close()
	if copyErr != nil {
		removeQuietly(crashPath)
		return "", fmt.Errorf("storage.SaveCrashSnapshotFromBlob copy %s: %w", crashPath, copyErr)
	}
	if closeErr != nil {
		removeQuietly(crashPath)
		return "", fmt.Errorf("storage.SaveCrashSnapshotFromBlob close %s: %w", crashPath, closeErr)
	}
	return crashPath, nil
}

// CleanupExpiredCrashSnapshots 扫描清理 save_crash 目录下超过 maxAge 的历史崩溃快照文件。
func (store *BlobStorage) CleanupExpiredCrashSnapshots(maxAge time.Duration) (int, error) {
	entries, err := os.ReadDir(store.crashDir)
	if os.IsNotExist(err) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("storage.CleanupExpiredCrashSnapshots readdir: %w", err)
	}
	cutoff := time.Now().Add(-maxAge)
	removedCount := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".crash") {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr == nil && info.ModTime().Before(cutoff) {
			removeQuietly(filepath.Join(store.crashDir, entry.Name()))
			removedCount++
		}
	}
	return removedCount, nil
}

func (store *BlobStorage) createTempFile(prefix string) (string, *os.File, error) {
	randBytes := make([]byte, 12)
	if _, err := rand.Read(randBytes); err != nil {
		return "", nil, fmt.Errorf("storage.createTempFile rand: %w", err)
	}
	tempPath := filepath.Join(store.tempDir, prefix+hex.EncodeToString(randBytes)+".part")
	handle, err := os.OpenFile(tempPath, os.O_CREATE|os.O_WRONLY|os.O_EXCL, FILE_PERM_MODE)
	if err != nil {
		return "", nil, fmt.Errorf("storage.createTempFile open %s: %w", tempPath, err)
	}
	return tempPath, handle, nil
}

func (store *BlobStorage) resolveSafeObjectPath(blobKey string) (string, error) {
	cleanRel := filepath.Clean(filepath.FromSlash(strings.TrimSpace(blobKey)))
	if strings.HasPrefix(cleanRel, "..") || filepath.IsAbs(cleanRel) {
		return "", fmt.Errorf("storage.resolveSafeObjectPath unsafe blobKey %q", blobKey)
	}
	joined := filepath.Join(store.blobsDir, cleanRel)
	relCheck, err := filepath.Rel(store.blobsDir, joined)
	if err != nil || strings.HasPrefix(relCheck, "..") {
		return "", fmt.Errorf("storage.resolveSafeObjectPath path traversal rejected %q", blobKey)
	}
	return joined, nil
}

func removeQuietly(targetPath string) {
	if err := os.Remove(targetPath); err != nil && !os.IsNotExist(err) {
		slog.Warn("remove temporary storage file failed", "path", targetPath, "err", err)
	}
}

func closeQuietly(handle *os.File) {
	if closeErr := handle.Close(); closeErr != nil {
		slog.Warn("close storage file handle failed", "err", closeErr)
	}
}
