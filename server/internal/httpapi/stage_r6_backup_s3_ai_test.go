package httpapi_test

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"weboffice/docspace-server/internal/auth"
	"weboffice/docspace-server/internal/security"
	"weboffice/docspace-server/internal/vfs"
)

func buildCorruptedSnapshotTarGz(testObj *testing.T) []byte {
	testObj.Helper()
	var outBuf bytes.Buffer
	gzWriter := gzip.NewWriter(&outBuf)
	tarWriter := tar.NewWriter(gzWriter)
	brokenJSON := []byte(`{"tables":{"users":[{"id":"not-a-valid-uuid","email":"broken@r6.local"}]}}`)
	hdr := &tar.Header{Name: "metadata_snapshot.json", Mode: 0o640, Size: int64(len(brokenJSON))}
	if err := tarWriter.WriteHeader(hdr); err != nil {
		testObj.Fatalf("tar header err: %v", err)
	}
	if _, err := tarWriter.Write(brokenJSON); err != nil {
		testObj.Fatalf("tar write err: %v", err)
	}
	if err := tarWriter.Close(); err != nil {
		testObj.Fatalf("tar close err: %v", err)
	}
	if err := gzWriter.Close(); err != nil {
		testObj.Fatalf("gz close err: %v", err)
	}
	return outBuf.Bytes()
}

func TestStageR6SSRFBackupS3V4AndStreamingAIMCP(testObj *testing.T) {
	harness, ownerTok := setupStageR6HarnessWithSchema(testObj, "stage_r6_infra_ai_it")

	verifyR6StrictSSRFBlockingByDefault(testObj, harness, ownerTok)
	verifyR6ExternalStorageS3V4ImportExportAndPluginMount(testObj, harness, ownerTok)
	verifyR6StreamingAIErrorThreadsToolLoopAndTruncatedXLSX(testObj, harness, ownerTok)
	verifyR6Full35TableAtomicBackupAndLargeBlobRestore(testObj, harness, ownerTok)
}

func verifyR6StrictSSRFBlockingByDefault(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(false)
	for _, forbiddenURL := range []string{
		"http://localhost:8090/internal",
		"http://127.0.0.1:6379/keys",
		"http://10.0.0.12/admin",
		"http://192.168.1.25/secret",
		"http://169.254.169.254/latest/meta-data/",
	} {
		if err := security.ValidateSafeOutboundURL(forbiddenURL); err == nil {
			testObj.Fatalf("ValidateSafeOutboundURL must reject %s", forbiddenURL)
		}
	}
	if _, tcpErr := security.DialSafeOutboundTCP(context.Background(), "192.168.1.1", 389, 2*time.Second); tcpErr == nil {
		testObj.Fatalf("DialSafeOutboundTCP must reject private network IP 192.168.1.1")
	}
	taskCode, _ := harness.reqWithHeaders(http.MethodPut, "/api/v1/ai/task-settings", ownerTok, nil, map[string]any{
		"taskModels": map[string]string{},
		"webSearch":  map[string]any{"enabled": true, "provider": "custom", "endpointUrl": "http://127.0.0.1:9200/search"},
	})
	if taskCode != http.StatusForbidden {
		testObj.Fatalf("handleUpdateAITaskSettings must reject loopback webSearch endpoint (403), got %d", taskCode)
	}
}

func verifyR6ExternalStorageS3V4ImportExportAndPluginMount(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	var sawSigV4 atomic.Bool
	var exportedBytes atomic.Value
	s3Mock := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		authHdr := req.Header.Get("Authorization")
		if strings.HasPrefix(authHdr, "AWS4-HMAC-SHA256 ") && req.Header.Get("X-Amz-Content-Sha256") != "" && req.Header.Get("X-Amz-Date") != "" {
			sawSigV4.Store(true)
		} else {
			writer.WriteHeader(http.StatusForbidden)
			return
		}
		if req.Method == http.MethodPut {
			raw, _ := io.ReadAll(req.Body)
			exportedBytes.Store(string(raw))
			writer.WriteHeader(http.StatusOK)
			return
		}
		if strings.Contains(req.URL.RawQuery, "list-type=2") {
			writer.WriteHeader(http.StatusOK)
			_, _ = writer.Write([]byte(`<ListBucketResult><Contents><Key>docs/remote.txt</Key><Size>12</Size></Contents></ListBucketResult>`))
			return
		}
		writer.WriteHeader(http.StatusOK)
		_, _ = writer.Write([]byte("s3-v4-object-content"))
	}))
	defer s3Mock.Close()

	assertR6S3StorageAndPluginUpdate(testObj, harness, ownerTok, s3Mock.URL, &sawSigV4, &exportedBytes)
}

func assertR6S3StorageAndPluginUpdate(
	testObj *testing.T,
	harness *r5TestHarness,
	ownerTok string,
	s3URL string,
	sawSigV4 *atomic.Bool,
	exportedBytes *atomic.Value,
) {
	testObj.Helper()
	_, stEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external", ownerTok, nil, map[string]any{
		"provider": "s3", "name": "MinIO S3", "endpointUrl": s3URL,
		"bucketOrPath": "corp-bucket", "accessKey": "AKIA_TEST", "secretKey": "SECRET_KEY_V4_TEST",
	})
	storageID := decodeData[map[string]any](testObj, stEnv)["id"].(string)

	_, testEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external/"+storageID+"/test", ownerTok, nil, nil)
	if decodeData[map[string]string](testObj, testEnv)["status"] != "connected" || !sawSigV4.Load() {
		testObj.Fatalf("expected S3 SigV4 probe connected")
	}
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID

	impCode, impEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external/"+storageID+"/import", ownerTok, nil, map[string]string{
		"remotePath": "docs/remote.txt", "targetFolderId": myRootID,
	})
	importedFile := decodeData[vfs.FileEntry](testObj, impEnv)
	if impCode != http.StatusCreated || importedFile.Title != "remote.txt" {
		testObj.Fatalf("S3 import failed: code=%d file=%+v", impCode, importedFile)
	}
	expCode, _ := harness.reqWithHeaders(http.MethodPost, "/api/v1/storages/external/"+storageID+"/export", ownerTok, nil, map[string]string{
		"fileId": importedFile.ID, "remotePath": "backups/exported.txt",
	})
	if expCode != http.StatusOK || exportedBytes.Load() != "s3-v4-object-content" {
		testObj.Fatalf("S3 export failed: code=%d body=%v", expCode, exportedBytes.Load())
	}
	assertR6PluginMountPointUpdate(testObj, harness, ownerTok)
}

func assertR6PluginMountPointUpdate(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, plgEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/plugins", ownerTok, nil, map[string]any{
		"pluginKey": "ocr-helper", "name": "OCR", "entryUrl": "https://plugins.example.com/ocr.js", "mountPoint": "sidebar",
	})
	plgID := decodeData[map[string]any](testObj, plgEnv)["id"].(string)
	_, updEnv := harness.reqWithHeaders(http.MethodPatch, "/api/v1/plugins/"+plgID, ownerTok, nil, map[string]any{
		"mountPoint": "editor",
	})
	if decodeData[map[string]any](testObj, updEnv)["mountPoint"] != "editor" {
		testObj.Fatalf("expected plugin mountPoint updated to 'editor'")
	}
}

func verifyR6StreamingAIErrorThreadsToolLoopAndTruncatedXLSX(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	security.SetAllowLoopbackForTesting(true)
	defer security.SetAllowLoopbackForTesting(false)

	verifyR6AIThreadScopeIsolation(testObj, harness, ownerTok)
	mcpGood, mcpBad := startR6MockMCPServers(testObj)
	defer mcpGood.Close()
	defer mcpBad.Close()

	_, badEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/mcp/servers", ownerTok, nil, auth.UpsertMCPServerInput{
		Name: "Broken MCP", Transport: "sse", ServerURL: mcpBad.URL,
	})
	badID := decodeData[auth.MCPServerView](testObj, badEnv).ID
	_, probeBad := harness.reqWithHeaders(http.MethodPost, "/api/v1/mcp/servers/"+badID+"/probe", ownerTok, nil, nil)
	if decodeData[auth.MCPServerView](testObj, probeBad).LastStatus != "protocol_error" {
		testObj.Fatalf("malformed MCP response must be marked protocol_error")
	}
	harness.reqWithHeaders(http.MethodDelete, "/api/v1/mcp/servers/"+badID, ownerTok, nil, nil)

	_, goodEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/mcp/servers", ownerTok, nil, auth.UpsertMCPServerInput{
		Name: "SSE MCP", Transport: "sse", ServerURL: mcpGood.URL,
	})
	goodID := decodeData[auth.MCPServerView](testObj, goodEnv).ID
	_, probeGood := harness.reqWithHeaders(http.MethodPost, "/api/v1/mcp/servers/"+goodID+"/probe", ownerTok, nil, nil)
	if len(decodeData[auth.MCPServerView](testObj, probeGood).Tools) != 1 {
		testObj.Fatalf("expected SSE MCP probe to parse tools/list from data: frame")
	}
	assertR6StreamingToolLoopFallbackAndTruncatedXLSX(testObj, harness, ownerTok)
}

func startR6MockMCPServers(testObj *testing.T) (*httptest.Server, *httptest.Server) {
	testObj.Helper()
	goodSrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		raw, _ := io.ReadAll(req.Body)
		writer.Header().Set("Content-Type", "text/event-stream")
		if strings.Contains(string(raw), `"tools/list"`) {
			_, _ = writer.Write([]byte("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"tools\":[{\"name\":\"lookup_kpi\",\"description\":\"KPI\"}]}}\n\n"))
			return
		}
		_, _ = writer.Write([]byte("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"content\":[{\"type\":\"text\",\"text\":\"KPI=99.9%\"}]}}\n\n"))
	}))
	badSrv := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.Header().Set("Content-Type", "text/html")
		_, _ = writer.Write([]byte("<html>not jsonrpc</html>"))
	}))
	return goodSrv, badSrv
}

func verifyR6AIThreadScopeIsolation(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	doc := harness.uploadRawBytes(myRootID, "scoped.txt", ownerTok, []byte("doc"))

	harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/threads", ownerTok, nil, map[string]any{
		"title": "Global Thread", "messages": []map[string]string{{"role": "user", "content": "hi"}},
	})
	harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/threads", ownerTok, nil, map[string]any{
		"fileId": doc.ID, "title": "Private File Thread", "messages": []map[string]string{{"role": "user", "content": "secret"}},
	})
	_, listEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/ai/threads", ownerTok, nil, nil)
	threads := decodeData[[]map[string]any](testObj, listEnv)
	if len(threads) != 1 || threads[0]["title"] != "Global Thread" {
		testObj.Fatalf("global thread query must strictly exclude file/room/folder scoped threads: %+v", threads)
	}
}

func assertR6StreamingToolLoopFallbackAndTruncatedXLSX(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	var callIdx atomic.Int32
	llmSrv := startR6MockLLMServer(testObj, &callIdx)
	defer llmSrv.Close()

	enabled := true
	harness.reqWithHeaders(http.MethodPatch, "/api/v1/ai/settings", ownerTok, nil, auth.UpdateAIGatewayInput{
		IsEnabled: &enabled, BaseURL: llmSrv.URL, APIKey: "sk-test-r6", ChatModel: "main-model-v1",
	})
	harness.reqWithHeaders(http.MethodPut, "/api/v1/ai/task-settings", ownerTok, nil, map[string]any{
		"taskModels": map[string]string{"summary": "missing-submodel-404"},
	})

	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	bigXlsx := buildOver1MBXLSXWithHeadRows(testObj)
	sheetDoc := harness.uploadRawBytes(myRootID, "giant-sheet.xlsx", ownerTok, bigXlsx)

	sseStream := postRawAIStream(testObj, harness, ownerTok, map[string]any{
		"fileId": sheetDoc.ID, "stream": true,
		"messages": []map[string]string{{"role": "user", "content": "请总结表格并查询 KPI"}},
	})
	if !strings.Contains(sseStream, `"type":"delta"`) || !strings.Contains(sseStream, "KPI=99.9%") {
		testObj.Fatalf("expected SSE streaming with MCP tool loop & primary model fallback, got: %s", sseStream)
	}
	errStream := postRawAIStream(testObj, harness, ownerTok, map[string]any{
		"stream": true, "messages": []map[string]string{{"role": "user", "content": "TRIGGER_UPSTREAM_ERROR"}},
	})
	if !strings.Contains(errStream, `"type":"error"`) || strings.Contains(errStream, `"type":"done"`) {
		testObj.Fatalf("upstream SSE error frame must emit type=error without type=done, got: %s", errStream)
	}
}

func startR6MockLLMServer(testObj *testing.T, callIdx *atomic.Int32) *httptest.Server {
	testObj.Helper()
	return httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, req *http.Request) {
		raw, _ := io.ReadAll(req.Body)
		bodyStr := string(raw)
		if strings.Contains(bodyStr, `"missing-submodel-404"`) {
			writer.WriteHeader(http.StatusNotFound)
			_, _ = writer.Write([]byte(`{"error":"model not found"}`))
			return
		}
		if strings.Contains(bodyStr, "TRIGGER_UPSTREAM_ERROR") {
			writer.Header().Set("Content-Type", "text/event-stream")
			_, _ = writer.Write([]byte("data: {\"error\":{\"message\":\"rate_limit_exceeded\"}}\n\n"))
			return
		}
		if !strings.Contains(bodyStr, "HeadRowTokenR6") && strings.Contains(bodyStr, "请总结表格") {
			writer.WriteHeader(http.StatusBadRequest)
			_, _ = writer.Write([]byte(`{"error":"truncated xlsx lost head rows"}`))
			return
		}
		step := callIdx.Add(1)
		if step == 1 {
			writer.Header().Set("Content-Type", "application/json")
			_, _ = writer.Write([]byte(`{"choices":[{"message":{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"mcp_1_lookup_kpi","arguments":"{}"}}]}}]}`))
			return
		}
		writer.Header().Set("Content-Type", "text/event-stream")
		_, _ = writer.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"Summary OK: KPI=99.9%\"}}]}\n\ndata: [DONE]\n\n"))
	}))
}

func buildOver1MBXLSXWithHeadRows(testObj *testing.T) []byte {
	testObj.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	writeZipFileEntry(testObj, zw, "xl/sharedStrings.xml", `<?xml version="1.0" encoding="UTF-8"?><sst><si><t>HeadRowTokenR6</t></si></sst>`)
	var sheet strings.Builder
	sheet.WriteString(`<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>`)
	sheet.WriteString(`<row r="1"><c r="A1" t="s"><v>0</v></c></row>`)
	padText := strings.Repeat("PADDING_CELL_VALUE_1234567890_", 40)
	for rowIdx := 2; rowIdx <= 1100; rowIdx++ {
		sheet.WriteString(fmt.Sprintf(`<row r="%d"><c r="A%d" t="inlineStr"><is><t>%s</t></is></c></row>`, rowIdx, rowIdx, padText))
	}
	sheet.WriteString(`</sheetData></worksheet>`)
	writeZipFileEntry(testObj, zw, "xl/worksheets/sheet1.xml", sheet.String())
	if err := zw.Close(); err != nil {
		testObj.Fatalf("close giant xlsx failed: %v", err)
	}
	return buf.Bytes()
}

func postRawAIStream(testObj *testing.T, harness *r5TestHarness, bearer string, payload any) string {
	testObj.Helper()
	rawBody, err := encodePayloadBytes(payload)
	if err != nil {
		testObj.Fatalf("encode stream req failed: %v", err)
	}
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/ai/chat", bytes.NewReader(rawBody))
	if err != nil {
		testObj.Fatalf("new stream req failed: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+bearer)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		testObj.Fatalf("do stream req failed: %v", err)
	}
	defer closeRespBody(testObj, resp.Body)
	if resp.StatusCode != http.StatusOK {
		rawErr, _ := io.ReadAll(resp.Body)
		testObj.Fatalf("expected HTTP 200 SSE, got %d: %s", resp.StatusCode, string(rawErr))
	}
	data, _ := io.ReadAll(resp.Body)
	return string(data)
}

func verifyR6Full35TableAtomicBackupAndLargeBlobRestore(testObj *testing.T, harness *r5TestHarness, ownerTok string) {
	testObj.Helper()
	_, myEnv := harness.reqWithHeaders(http.MethodGet, "/api/v1/sections/@my", ownerTok, nil, nil)
	myRootID := decodeData[vfs.FolderListing](testObj, myEnv).CurrentFolder.ID
	largePayload := bytes.Repeat([]byte("L"), 17*1024*1024)
	bigFile := harness.uploadRawBytes(myRootID, "large-17mb.bin", ownerTok, largePayload)
	harness.reqWithHeaders(http.MethodPost, "/api/v1/ai/prompts", ownerTok, nil, map[string]string{
		"title": "Saved Prompt", "promptText": "Summarize concisely",
	})

	bCode, bEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/admin/backups", ownerTok, nil, nil)
	if bCode != http.StatusCreated {
		testObj.Fatalf("create backup failed: %d %+v", bCode, bEnv.Error)
	}
	backupRec := decodeData[map[string]any](testObj, bEnv)
	countsMap, _ := backupRec["tableCounts"].(map[string]any)
	if len(countsMap) < 35 {
		testObj.Fatalf("expected >= 35 persisted tables in backup tableCounts, got %d", len(countsMap))
	}
	backupID := backupRec["id"].(string)
	archiveBytes := downloadRawPathBytes(testObj, harness, "/api/v1/admin/backups/"+backupID+"/download", ownerTok)

	harness.uploadRawBytes(myRootID, "ephemeral-dirty.txt", ownerTok, []byte("should-disappear-after-restore"))
	assertR6AtomicRestoreInvalidatesOldSession(testObj, harness, ownerTok, []byte(archiveBytes), bigFile.ID)
}

func assertR6AtomicRestoreInvalidatesOldSession(
	testObj *testing.T,
	harness *r5TestHarness,
	oldOwnerTok string,
	archiveBytes []byte,
	bigFileID string,
) {
	testObj.Helper()
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader(archiveBytes))
	if err != nil {
		testObj.Fatalf("build restore req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+oldOwnerTok)
	code, env := harness.doAndDecode(req, http.MethodPost, "/api/v1/admin/backups/restore")
	if code != http.StatusOK {
		testObj.Fatalf("atomic backup restore failed: %d %+v", code, env.Error)
	}
	if meCode, _ := harness.reqWithHeaders(http.MethodGet, "/api/v1/auth/me", oldOwnerTok, nil, nil); meCode != http.StatusUnauthorized {
		testObj.Fatalf("restore must clear auth_sessions and bump tenant_cookie_gen invalidating old JWT (401), got %d", meCode)
	}
	_, loginEnv := harness.reqWithHeaders(http.MethodPost, "/api/v1/auth/login", "", nil, auth.LoginInput{
		Email: "owner@r6.local", Password: "OwnerPass#2026",
	})
	freshTok := decodeData[auth.LoginResult](testObj, loginEnv).AccessToken
	restoredBody := downloadRawPathBytes(testObj, harness, "/api/v1/files/"+bigFileID+"/download", freshTok)
	if len(restoredBody) != 17*1024*1024 {
		testObj.Fatalf("expected >16MB blob (17MB) to survive tar streaming backup/restore, got %d bytes", len(restoredBody))
	}
	assertR6CorruptedRestoreRollsBackAtomically(testObj, harness, freshTok, bigFileID)
}

func assertR6CorruptedRestoreRollsBackAtomically(testObj *testing.T, harness *r5TestHarness, freshTok string, existingFileID string) {
	testObj.Helper()
	badArchive := buildCorruptedSnapshotTarGz(testObj)
	req, err := http.NewRequest(http.MethodPost, harness.httpSrv.URL+"/api/v1/admin/backups/restore", bytes.NewReader(badArchive))
	if err != nil {
		testObj.Fatalf("build corrupted restore req failed: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+freshTok)
	code, _ := harness.doAndDecode(req, http.MethodPost, "/api/v1/admin/backups/restore")
	if code < 400 {
		testObj.Fatalf("expected corrupted snapshot restore to fail with 4xx, got %d", code)
	}
	if checkCode := downloadRawStatus(testObj, harness, "/api/v1/files/"+existingFileID+"/download", freshTok, nil); checkCode != http.StatusOK {
		testObj.Fatalf("failed restore must atomically rollback and preserve existing database state, got %d", checkCode)
	}
}
