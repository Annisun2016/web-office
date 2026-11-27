package httpapi

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"

	"weboffice/docspace-server/internal/apperr"
	"weboffice/docspace-server/internal/storage"
	"weboffice/docspace-server/internal/vfs"
	"weboffice/docspace-server/internal/xlsxgen"
)

const (
	MAX_CONVERT_SOURCE_BYTES = 8 * 1024 * 1024
	LINES_PER_PDF_PAGE       = 42
	MAX_PDF_TOTAL_LINES      = 4200
	XLSX_CONVERT_MIME        = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
)

type convertFileToFolderPayload struct {
	TargetFolderID   string                         `json:"targetFolderId"`
	FolderID         string                         `json:"folderId"`
	Format           string                         `json:"format"`
	TargetFormat     string                         `json:"targetFormat"`
	Title            string                         `json:"title"`
	FileName         string                         `json:"fileName"`
	ConflictStrategy storage.UploadConflictStrategy `json:"conflictStrategy"`
}

func (srv *Server) handleDownloadFileAsFormat(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	targetFmt := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(req.URL.Query().Get("format")), "."))
	if targetFmt == "" {
		writeAppError(writer, apperr.BadRequest("format query parameter is required"))
		return
	}
	fileMeta, fileHandle, err := srv.vfsSvc.OpenFileForDownload(req.Context(), actor, fileID)
	if err != nil {
		writeAppError(writer, err)
		return
	}
	defer fileHandle.Close()

	sourceExt := strings.ToLower(strings.TrimPrefix(filepath.Ext(fileMeta.Title), "."))
	outBytes, contentType, convErr := convertOpenFileToTargetFormat(fileHandle, fileMeta.Title, sourceExt, targetFmt)
	if convErr != nil {
		writeAppError(writer, convErr)
		return
	}
	outName := buildConvertedOutputName(fileMeta.Title, "", targetFmt)
	writer.Header().Set("Content-Type", contentType)
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", outName))
	writer.WriteHeader(http.StatusOK)
	if _, writeErr := writer.Write(outBytes); writeErr != nil {
		return
	}
}

func (srv *Server) handleConvertFileToFolder(writer http.ResponseWriter, req *http.Request, actor vfs.AccessContext) {
	fileID := req.PathValue("fileId")
	var payload convertFileToFolderPayload
	if req.ContentLength != 0 {
		if err := decodeJSONBody(writer, req, &payload); err != nil {
			writeAppError(writer, err)
			return
		}
	}
	targetFmt, destFolderID, customTitle := resolveConvertRequestFields(req, payload)
	if targetFmt == "" {
		writeAppError(writer, apperr.BadRequest("target format is required"))
		return
	}
	outBytes, fileMeta, resolvedDestID, convErr := srv.readAndConvertSourceFile(req.Context(), actor, fileID, destFolderID, targetFmt)
	if convErr != nil {
		writeAppError(writer, convErr)
		return
	}
	outName := buildConvertedOutputName(fileMeta.Title, customTitle, targetFmt)
	created, saveErr := srv.vfsSvc.UploadOrCreateFile(req.Context(), actor, resolvedDestID, outName, payload.ConflictStrategy, bytes.NewReader(outBytes))
	if saveErr != nil {
		writeAppError(writer, saveErr)
		return
	}
	srv.notifyConvertedFileCreated(req, actor, resolvedDestID, created)
	writeJSONSuccess(writer, http.StatusCreated, created)
}

func (srv *Server) readAndConvertSourceFile(
	ctx context.Context,
	actor vfs.AccessContext,
	fileID string,
	destFolderID string,
	targetFmt string,
) ([]byte, vfs.FileEntry, string, error) {
	fileMeta, resolvedDestID, fileHandle, err := srv.vfsSvc.OpenFileForConvertToFolder(ctx, actor, fileID, destFolderID)
	if err != nil {
		return nil, vfs.FileEntry{}, "", err
	}
	defer fileHandle.Close()
	sourceExt := strings.ToLower(strings.TrimPrefix(filepath.Ext(fileMeta.Title), "."))
	outBytes, _, convErr := convertOpenFileToTargetFormat(fileHandle, fileMeta.Title, sourceExt, targetFmt)
	return outBytes, fileMeta, resolvedDestID, convErr
}

func (srv *Server) notifyConvertedFileCreated(req *http.Request, actor vfs.AccessContext, folderID string, created vfs.FileEntry) {
	if srv.workspaceHub != nil {
		srv.workspaceHub.PublishEntryNudge(req.Context(), "folder:content_created", "folder", folderID, map[string]any{
			"fileId": created.ID, "title": created.Title,
		})
	}
	srv.emitWebhookEvent("file.created", map[string]any{
		"fileId": created.ID, "folderId": folderID, "title": created.Title, "actorId": actor.UserID,
	})
}

func resolveConvertRequestFields(req *http.Request, payload convertFileToFolderPayload) (string, string, string) {
	rawFmt := firstNonBlankString(payload.Format, payload.TargetFormat, req.URL.Query().Get("format"))
	targetFmt := strings.ToLower(strings.TrimPrefix(rawFmt, "."))
	destFolder := firstNonBlankString(payload.TargetFolderID, payload.FolderID, req.URL.Query().Get("targetFolderId"))
	customTitle := firstNonBlankString(payload.FileName, payload.Title)
	return targetFmt, destFolder, customTitle
}

func firstNonBlankString(candidates ...string) string {
	for _, item := range candidates {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func buildConvertedOutputName(sourceTitle string, customName string, targetFmt string) string {
	extSuffix := "." + targetFmt
	if trimmedCustom := strings.TrimSpace(customName); trimmedCustom != "" {
		if strings.EqualFold(filepath.Ext(trimmedCustom), extSuffix) {
			return trimmedCustom
		}
		return strings.TrimSuffix(trimmedCustom, filepath.Ext(trimmedCustom)) + extSuffix
	}
	baseName := strings.TrimSuffix(sourceTitle, filepath.Ext(sourceTitle))
	if strings.TrimSpace(baseName) == "" {
		baseName = "document"
	}
	return baseName + extSuffix
}

func convertOpenFileToTargetFormat(handle *os.File, title string, sourceExt string, targetFmt string) ([]byte, string, error) {
	isTabularSrc := sourceExt == "xlsx" || sourceExt == "csv" || sourceExt == "tsv"
	if isTabularSrc && (targetFmt == "csv" || targetFmt == "xlsx" || targetFmt == "html" || targetFmt == "md") {
		rows := extractTabularRowsFromOpenFile(handle, sourceExt)
		return renderTabularTargetFormat(title, rows, targetFmt)
	}
	plainText := extractPlainTextFromOpenFile(handle, sourceExt, MAX_CONVERT_SOURCE_BYTES)
	if targetFmt == "xlsx" {
		rows := parseDelimitedTextToRows(plainText, sourceExt)
		return renderTabularTargetFormat(title, rows, "xlsx")
	}
	return convertPlainTextToTargetFormat(title, sourceExt, plainText, targetFmt)
}

func extractTabularRowsFromOpenFile(handle *os.File, sourceExt string) [][]string {
	if sourceExt == "xlsx" {
		if stat, err := handle.Stat(); err == nil && stat.Size() > 0 {
			if rows := extractSpreadsheetRowsFromReaderAt(handle, stat.Size()); len(rows) > 0 {
				return rows
			}
		}
	}
	rawBytes := readHandleBoundedBytes(handle, MAX_CONVERT_SOURCE_BYTES)
	rawText := strings.TrimPrefix(string(rawBytes), "\xEF\xBB\xBF")
	if strings.HasPrefix(rawText, "DOCSPACE_INITIAL_DOCUMENT_V1:") {
		rawText = strings.TrimSpace(strings.TrimPrefix(rawText, "DOCSPACE_INITIAL_DOCUMENT_V1:"))
	}
	return parseDelimitedTextToRows(rawText, sourceExt)
}

func parseDelimitedTextToRows(rawText string, sourceExt string) [][]string {
	cleaned := strings.ReplaceAll(strings.TrimPrefix(rawText, "\xEF\xBB\xBF"), "\r\n", "\n")
	if strings.TrimSpace(cleaned) == "" {
		return nil
	}
	delim := ','
	if sourceExt == "tsv" || (strings.Contains(cleaned, "\t") && !strings.Contains(cleaned, ",")) {
		delim = '\t'
	}
	reader := csv.NewReader(strings.NewReader(cleaned))
	reader.Comma = delim
	reader.FieldsPerRecord = -1
	reader.LazyQuotes = true
	records, err := reader.ReadAll()
	if err == nil && len(records) > 0 {
		return records
	}
	lines := strings.Split(strings.TrimSpace(cleaned), "\n")
	fallback := make([][]string, 0, len(lines))
	for _, line := range lines {
		fallback = append(fallback, strings.Split(line, string(delim)))
	}
	return fallback
}

func renderTabularTargetFormat(title string, rows [][]string, targetFmt string) ([]byte, string, error) {
	switch targetFmt {
	case "csv":
		return encodeRowsAsRFC4180CSV(rows), "text/csv; charset=utf-8", nil
	case "xlsx":
		sheetName := strings.TrimSuffix(title, filepath.Ext(title))
		xlsxBytes, err := xlsxgen.BuildSimpleWorkbook(sheetName, rows)
		if err != nil {
			return nil, "", apperr.Internal("convert xlsx", err)
		}
		return xlsxBytes, XLSX_CONVERT_MIME, nil
	case "html":
		return []byte(renderTabularHTMLDocument(title, rows)), "text/html; charset=utf-8", nil
	case "md":
		return []byte(renderTabularMarkdownDocument(title, rows)), "text/markdown; charset=utf-8", nil
	default:
		return nil, "", apperr.BadRequest("unsupported target format: " + targetFmt)
	}
}

func renderTabularHTMLDocument(title string, rows [][]string) string {
	maxCols := computeMaxRowColumns(rows)
	var tableBuf strings.Builder
	tableBuf.WriteString("<table><thead>")
	if len(rows) > 0 {
		writeHTMLTableRow(&tableBuf, rows[0], maxCols, "th")
	}
	tableBuf.WriteString("</thead><tbody>")
	for rowIdx := 1; rowIdx < len(rows); rowIdx++ {
		writeHTMLTableRow(&tableBuf, rows[rowIdx], maxCols, "td")
	}
	tableBuf.WriteString("</tbody></table>")
	escTitle := html.EscapeString(title)
	const tpl = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>%s</title>" +
		"<style>body{font-family:system-ui,sans-serif;max-width:1040px;margin:40px auto;padding:0 24px;}" +
		"table{border-collapse:collapse;width:100%%;}th,td{border:1px solid #cbd5e1;padding:8px 12px;text-align:left;}th{background:#f8fafc;}</style>" +
		"</head><body><h1>%s</h1>%s</body></html>"
	return fmt.Sprintf(tpl, escTitle, escTitle, tableBuf.String())
}

func writeHTMLTableRow(buf *strings.Builder, cells []string, maxCols int, tag string) {
	buf.WriteString("<tr>")
	for colIdx := 0; colIdx < maxCols; colIdx++ {
		cellVal := ""
		if colIdx < len(cells) {
			cellVal = cells[colIdx]
		}
		buf.WriteString("<" + tag + ">" + html.EscapeString(cellVal) + "</" + tag + ">")
	}
	buf.WriteString("</tr>")
}

func renderTabularMarkdownDocument(title string, rows [][]string) string {
	var out strings.Builder
	out.WriteString("# " + title + "\n\n")
	if len(rows) == 0 {
		return out.String()
	}
	maxCols := computeMaxRowColumns(rows)
	writeMarkdownPipeRow(&out, rows[0], maxCols)
	seps := make([]string, maxCols)
	for idx := 0; idx < maxCols; idx++ {
		seps[idx] = "---"
	}
	out.WriteString("| " + strings.Join(seps, " | ") + " |\n")
	for rowIdx := 1; rowIdx < len(rows); rowIdx++ {
		writeMarkdownPipeRow(&out, rows[rowIdx], maxCols)
	}
	return out.String()
}

func writeMarkdownPipeRow(buf *strings.Builder, cells []string, maxCols int) {
	escaped := make([]string, maxCols)
	for colIdx := 0; colIdx < maxCols; colIdx++ {
		val := ""
		if colIdx < len(cells) {
			val = cells[colIdx]
		}
		clean := strings.NewReplacer("|", `\|`, "\r", " ", "\n", " ").Replace(val)
		escaped[colIdx] = clean
	}
	buf.WriteString("| " + strings.Join(escaped, " | ") + " |\n")
}

func computeMaxRowColumns(rows [][]string) int {
	maxCols := 1
	for _, row := range rows {
		if len(row) > maxCols {
			maxCols = len(row)
		}
	}
	return maxCols
}

func convertPlainTextToTargetFormat(title string, sourceExt string, plainText string, targetFmt string) ([]byte, string, error) {
	switch targetFmt {
	case "txt":
		return []byte(plainText), "text/plain; charset=utf-8", nil
	case "md":
		md := fmt.Sprintf("# %s\n\n%s\n", title, plainText)
		return []byte(md), "text/markdown; charset=utf-8", nil
	case "html":
		body := strings.ReplaceAll(html.EscapeString(plainText), "\n", "<br/>\n")
		doc := fmt.Sprintf("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>%s</title><style>body{font-family:system-ui,sans-serif;max-width:860px;margin:40px auto;line-height:1.7;padding:0 24px;}</style></head><body><h1>%s</h1><div>%s</div></body></html>",
			html.EscapeString(title), html.EscapeString(title), body)
		return []byte(doc), "text/html; charset=utf-8", nil
	case "csv":
		return encodePlainTextAsRFC4180CSV(plainText), "text/csv; charset=utf-8", nil
	case "json":
		payload, err := json.MarshalIndent(map[string]any{
			"title":         title,
			"sourceFormat":  sourceExt,
			"extractedText": plainText,
			"lines":         strings.Split(plainText, "\n"),
		}, "", "  ")
		if err != nil {
			return nil, "", apperr.Internal("convert json", err)
		}
		return payload, "application/json; charset=utf-8", nil
	case "pdf":
		return buildMinimalUTF8SafePDF(title, plainText), "application/pdf", nil
	default:
		return nil, "", apperr.BadRequest("unsupported target format: " + targetFmt)
	}
}

func encodePlainTextAsRFC4180CSV(plainText string) []byte {
	trimmed := strings.TrimSpace(plainText)
	if trimmed == "" {
		return encodeRowsAsRFC4180CSV(nil)
	}
	rawLines := strings.Split(trimmed, "\n")
	rows := make([][]string, 0, len(rawLines))
	for _, line := range rawLines {
		if strings.Contains(line, "\t") {
			rows = append(rows, strings.Split(line, "\t"))
		} else {
			rows = append(rows, []string{strings.TrimSpace(line)})
		}
	}
	return encodeRowsAsRFC4180CSV(rows)
}

func encodeRowsAsRFC4180CSV(rows [][]string) []byte {
	var buf bytes.Buffer
	buf.WriteString("\xEF\xBB\xBF")
	csvWriter := csv.NewWriter(&buf)
	for _, row := range rows {
		if err := csvWriter.Write(row); err != nil {
			continue
		}
	}
	csvWriter.Flush()
	return buf.Bytes()
}

func buildMinimalUTF8SafePDF(title string, text string) []byte {
	allLines := collectPDFLines(title, text)
	pages := paginatePDFLines(allLines, LINES_PER_PDF_PAGE)
	objs := buildMultiPagePDFObjects(pages)

	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.4\n")
	offsets := make([]int, len(objs)+1)
	for i, obj := range objs {
		offsets[i+1] = pdf.Len()
		pdf.WriteString(obj)
	}
	xrefOffset := pdf.Len()
	pdf.WriteString(fmt.Sprintf("xref\n0 %d\n0000000000 65535 f \n", len(objs)+1))
	for i := 1; i <= len(objs); i++ {
		pdf.WriteString(fmt.Sprintf("%010d 00000 n \n", offsets[i]))
	}
	pdf.WriteString(fmt.Sprintf("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objs)+1, xrefOffset))
	return pdf.Bytes()
}

func paginatePDFLines(lines []string, perPage int) [][]string {
	if len(lines) == 0 {
		return [][]string{{""}}
	}
	var pages [][]string
	for i := 0; i < len(lines); i += perPage {
		end := i + perPage
		if end > len(lines) {
			end = len(lines)
		}
		pages = append(pages, lines[i:end])
	}
	return pages
}

func buildMultiPagePDFObjects(pages [][]string) []string {
	kidsRefs := make([]string, 0, len(pages))
	for i := range pages {
		pageObjNum := 5 + i*2
		kidsRefs = append(kidsRefs, fmt.Sprintf("%d 0 R", pageObjNum))
	}
	objs := []string{
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		fmt.Sprintf("2 0 obj\n<< /Type /Pages /Kids [%s] /Count %d >>\nendobj\n", strings.Join(kidsRefs, " "), len(pages)),
		"3 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] >>\nendobj\n",
		"4 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>\nendobj\n",
	}
	for i, pageLines := range pages {
		pageObjNum := 5 + i*2
		streamObjNum := 6 + i*2
		streamData := renderPDFTextStream(pageLines)
		pageObj := fmt.Sprintf("%d 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>\nendobj\n", pageObjNum, streamObjNum)
		streamObj := fmt.Sprintf("%d 0 obj\n<< /Length %d >>\nstream\n%sendstream\nendobj\n", streamObjNum, len(streamData), streamData)
		objs = append(objs, pageObj, streamObj)
	}
	return objs
}

func collectPDFLines(title string, text string) []string {
	lines := []string{truncatePDFLine(title, 48)}
	for _, rawLine := range strings.Split(text, "\n") {
		clean := strings.TrimSpace(rawLine)
		if clean == "" {
			continue
		}
		for _, chunk := range splitRunesChunks(clean, 44) {
			lines = append(lines, chunk)
			if len(lines) >= MAX_PDF_TOTAL_LINES {
				return lines
			}
		}
	}
	return lines
}

func renderPDFTextStream(lines []string) string {
	var stream strings.Builder
	stream.WriteString("BT\n/F1 11 Tf\n48 784 Td\n17 TL\n")
	for idx, line := range lines {
		hexStr := encodePDFUTF16BEHex(line)
		if idx == 0 {
			stream.WriteString(fmt.Sprintf("<%s> Tj\n", hexStr))
		} else {
			stream.WriteString(fmt.Sprintf("T* <%s> Tj\n", hexStr))
		}
	}
	stream.WriteString("ET\n")
	return stream.String()
}

func encodePDFUTF16BEHex(text string) string {
	units := utf16.Encode([]rune(text))
	raw := make([]byte, len(units)*2)
	for i, unitVal := range units {
		raw[i*2] = byte(unitVal >> 8)
		raw[i*2+1] = byte(unitVal & 0xFF)
	}
	return strings.ToUpper(hex.EncodeToString(raw))
}

func truncatePDFLine(text string, maxRunes int) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) <= maxRunes {
		return string(runes)
	}
	return string(runes[:maxRunes])
}

func splitRunesChunks(text string, chunkSize int) []string {
	runes := []rune(text)
	if len(runes) <= chunkSize {
		return []string{text}
	}
	chunks := make([]string, 0, (len(runes)/chunkSize)+1)
	for i := 0; i < len(runes); i += chunkSize {
		end := i + chunkSize
		if end > len(runes) {
			end = len(runes)
		}
		chunks = append(chunks, string(runes[i:end]))
	}
	return chunks
}
