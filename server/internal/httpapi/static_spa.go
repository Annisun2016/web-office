package httpapi

import (
	"compress/gzip"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
)

const (
	IMMUTABLE_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable"
	SPA_INDEX_CACHE_CONTROL       = "no-cache"
	STATIC_DEFAULT_CACHE_CONTROL  = "public, max-age=3600"
)

var compressibleStaticExtensions = map[string]bool{
	".js":   true,
	".mjs":  true,
	".css":  true,
	".html": true,
	".json": true,
	".svg":  true,
	".wasm": true,
}

var staticGzipWriterPool = sync.Pool{
	New: func() any {
		return gzip.NewWriter(io.Discard)
	},
}

type staticGzipResponseWriter struct {
	http.ResponseWriter
	gzWriter      *gzip.Writer
	isHeadMethod  bool
	wroteHeader   bool
	gzipActivated bool
}

func (wrapper *staticGzipResponseWriter) WriteHeader(statusCode int) {
	if wrapper.wroteHeader {
		return
	}
	wrapper.wroteHeader = true
	if statusCode == http.StatusOK {
		wrapper.Header().Del("Content-Length")
		wrapper.Header().Set("Content-Encoding", "gzip")
		if !wrapper.isHeadMethod {
			wrapper.gzWriter.Reset(wrapper.ResponseWriter)
			wrapper.gzipActivated = true
		}
	}
	wrapper.ResponseWriter.WriteHeader(statusCode)
}

func (wrapper *staticGzipResponseWriter) Write(payload []byte) (int, error) {
	if !wrapper.wroteHeader {
		wrapper.WriteHeader(http.StatusOK)
	}
	if wrapper.isHeadMethod {
		return len(payload), nil
	}
	if wrapper.gzipActivated {
		return wrapper.gzWriter.Write(payload)
	}
	return wrapper.ResponseWriter.Write(payload)
}

func (wrapper *staticGzipResponseWriter) Flush() {
	if wrapper.gzipActivated {
		if err := wrapper.gzWriter.Flush(); err != nil {
			return
		}
	}
	if flusher, isFlusher := wrapper.ResponseWriter.(http.Flusher); isFlusher {
		flusher.Flush()
	}
}

func (wrapper *staticGzipResponseWriter) finishGzipStream() {
	if wrapper.gzipActivated {
		if closeErr := wrapper.gzWriter.Close(); closeErr != nil {
			return
		}
	}
}

func (srv *Server) registerStaticWebSpaRoutes(mux *http.ServeMux, webDir string) {
	cleanDir := filepath.Clean(webDir)
	mux.HandleFunc("GET /", func(writer http.ResponseWriter, req *http.Request) {
		serveStaticOrSpaFallback(writer, req, cleanDir)
	})
}

func serveStaticOrSpaFallback(writer http.ResponseWriter, req *http.Request, cleanDir string) {
	cleanURLPath := path.Clean("/" + req.URL.Path)
	if cleanURLPath == "/" || cleanURLPath == "/index.html" {
		serveSingleStaticDiskFile(writer, req, filepath.Join(cleanDir, "index.html"), SPA_INDEX_CACHE_CONTROL)
		return
	}
	candidate, isSafe := resolveSafeStaticCandidatePath(cleanDir, cleanURLPath)
	if !isSafe {
		http.NotFound(writer, req)
		return
	}
	if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() {
		cacheHeader := resolveStaticCacheControlHeader(cleanURLPath)
		serveOpenedStaticCandidate(writer, req, candidate, info, cacheHeader)
		return
	}
	if isStaticAssetRequestPath(req.URL.Path) {
		http.NotFound(writer, req)
		return
	}
	serveSingleStaticDiskFile(writer, req, filepath.Join(cleanDir, "index.html"), SPA_INDEX_CACHE_CONTROL)
}

func resolveSafeStaticCandidatePath(cleanDir string, cleanURLPath string) (string, bool) {
	relPath := strings.TrimPrefix(cleanURLPath, "/")
	candidate := filepath.Join(cleanDir, filepath.FromSlash(relPath))
	relCheck, err := filepath.Rel(cleanDir, candidate)
	if err != nil || strings.HasPrefix(relCheck, "..") {
		return "", false
	}
	if _, lstatErr := os.Lstat(candidate); lstatErr == nil {
		if !isResolvedSymlinkInsideRoot(cleanDir, candidate) {
			return "", false
		}
	}
	return candidate, true
}

func isResolvedSymlinkInsideRoot(cleanDir string, candidate string) bool {
	realRoot, rootErr := filepath.EvalSymlinks(cleanDir)
	if rootErr != nil {
		return false
	}
	realTarget, targetErr := filepath.EvalSymlinks(candidate)
	if targetErr != nil {
		return false
	}
	relReal, relErr := filepath.Rel(realRoot, realTarget)
	if relErr != nil || relReal == ".." || strings.HasPrefix(relReal, ".."+string(filepath.Separator)) {
		return false
	}
	return true
}

func resolveStaticCacheControlHeader(cleanURLPath string) string {
	if strings.HasPrefix(cleanURLPath, "/assets/") && isHashedAssetFileName(path.Base(cleanURLPath)) {
		return IMMUTABLE_ASSET_CACHE_CONTROL
	}
	if strings.ToLower(path.Ext(cleanURLPath)) == ".html" {
		return SPA_INDEX_CACHE_CONTROL
	}
	return STATIC_DEFAULT_CACHE_CONTROL
}

func isHashedAssetFileName(fileName string) bool {
	ext := path.Ext(fileName)
	stem := strings.TrimSuffix(fileName, ext)
	sepIdx := strings.LastIndexAny(stem, "-.")
	if sepIdx <= 0 || sepIdx >= len(stem)-6 {
		return false
	}
	hashPart := stem[sepIdx+1:]
	if len(hashPart) < 6 {
		return false
	}
	for idx := 0; idx < len(hashPart); idx++ {
		ch := hashPart[idx]
		isAlphaNum := (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch == '_'
		if !isAlphaNum {
			return false
		}
	}
	return true
}

func serveSingleStaticDiskFile(writer http.ResponseWriter, req *http.Request, diskPath string, cacheControl string) {
	info, err := os.Stat(diskPath)
	if err != nil || info.IsDir() {
		http.NotFound(writer, req)
		return
	}
	serveOpenedStaticCandidate(writer, req, diskPath, info, cacheControl)
}

func serveOpenedStaticCandidate(
	writer http.ResponseWriter,
	req *http.Request,
	diskPath string,
	info os.FileInfo,
	cacheControl string,
) {
	handle, err := os.Open(diskPath)
	if err != nil {
		http.NotFound(writer, req)
		return
	}
	defer handle.Close()

	ext := strings.ToLower(filepath.Ext(info.Name()))
	isCompressible := compressibleStaticExtensions[ext]
	if isCompressible {
		appendVaryHeaderValue(writer.Header(), "Accept-Encoding")
	}
	canGzip := isCompressible &&
		(req.Method == http.MethodGet || req.Method == http.MethodHead) &&
		strings.TrimSpace(req.Header.Get("Range")) == "" &&
		acceptsGzipEncoding(req.Header.Get("Accept-Encoding"))

	writer.Header().Set("Cache-Control", cacheControl)
	writer.Header().Set("ETag", formatStaticFileETag(info, canGzip))
	if !canGzip {
		http.ServeContent(writer, req, info.Name(), info.ModTime(), handle)
		return
	}
	pooledWriter := staticGzipWriterPool.Get().(*gzip.Writer)
	defer func() {
		pooledWriter.Reset(io.Discard)
		staticGzipWriterPool.Put(pooledWriter)
	}()
	gzWrapper := &staticGzipResponseWriter{
		ResponseWriter: writer,
		gzWriter:       pooledWriter,
		isHeadMethod:   req.Method == http.MethodHead,
	}
	http.ServeContent(gzWrapper, req, info.Name(), info.ModTime(), handle)
	gzWrapper.finishGzipStream()
}

func formatStaticFileETag(info os.FileInfo, isGzipVariant bool) string {
	suffix := ""
	if isGzipVariant {
		suffix = "-gz"
	}
	return fmt.Sprintf("\"%x-%x%s\"", info.Size(), info.ModTime().UTC().UnixNano(), suffix)
}

func appendVaryHeaderValue(headers http.Header, token string) {
	existing := headers.Values("Vary")
	for _, val := range existing {
		for _, part := range strings.Split(val, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return
			}
		}
	}
	headers.Add("Vary", token)
}

func acceptsGzipEncoding(acceptHeader string) bool {
	if strings.TrimSpace(acceptHeader) == "" {
		return false
	}
	for _, segment := range strings.Split(acceptHeader, ",") {
		parts := strings.Split(strings.TrimSpace(segment), ";")
		coding := strings.ToLower(strings.TrimSpace(parts[0]))
		if coding != "gzip" {
			continue
		}
		if hasZeroQualityFactor(parts[1:]) {
			return false
		}
		return true
	}
	return false
}

func hasZeroQualityFactor(params []string) bool {
	for _, rawParam := range params {
		kv := strings.SplitN(strings.TrimSpace(rawParam), "=", 2)
		if len(kv) == 2 && strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
			qVal := strings.TrimSpace(kv[1])
			return qVal == "0" || qVal == "0.0" || qVal == "0.00" || qVal == "0.000"
		}
	}
	return false
}
