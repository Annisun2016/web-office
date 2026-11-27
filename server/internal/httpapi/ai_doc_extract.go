package httpapi

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"compress/zlib"
	"encoding/hex"
	"encoding/xml"
	"html"
	"io"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	MAX_PDF_SCAN_WINDOW_BYTES = 16 * 1024 * 1024
	MAX_EXCEL_COL_SAFE_LIMIT  = 16384
)

var (
	xmlTagStripRegexp        = regexp.MustCompile(`<[^>]+>`)
	trailingBrokenTagRegexp  = regexp.MustCompile(`<[^>]*$`)
	docxInstrTextRegexp      = regexp.MustCompile(`(?is)<w:instrText\b[^>]*>.*?</w:instrText>`)
	docxInstrTailRegexp      = regexp.MustCompile(`(?is)<w:instrText\b[^>]*>.*$`)
	docxLineBreakRegexp      = regexp.MustCompile(`(?i)</w:p>|</w:tr>|<w:br[^>]*/?>|<w:cr[^>]*/?>`)
	docxTabCellRegexp        = regexp.MustCompile(`(?i)</w:tc>|<w:tab[^>]*/?>`)
	pptxLineBreakRegexp      = regexp.MustCompile(`(?i)</a:p>|</a:tr>|<a:br[^>]*/?>`)
	pptxTabCellRegexp        = regexp.MustCompile(`(?i)</a:tc>|<a:tab[^>]*/?>`)
	htmlCommentRegexp        = regexp.MustCompile(`(?s)<!--.*?-->`)
	htmlScriptStyleRegexp    = regexp.MustCompile(`(?is)<(script|style)\b[^>]*>.*?</(script|style)>`)
	htmlUnclosedScriptRegexp = regexp.MustCompile(`(?is)<(script|style)\b[^>]*>.*$`)
	htmlCellEndRegexp        = regexp.MustCompile(`(?i)</t[dh]>`)
	htmlBlockBreakRegexp     = regexp.MustCompile(`(?i)<br\b[^>]*/?>|</p>|</div>|</tr>|</li>|</h[1-6]>|</section>|</article>|</header>|</footer>|</blockquote>|</pre>`)
	horizSpaceRegexp         = regexp.MustCompile(`[ \r\f\v]+`)
	slideNumRegexp           = regexp.MustCompile(`(\d+)\.xml$`)
	pdfBTETBlockRegexp       = regexp.MustCompile(`(?s)\bBT\b(.*?)\bET\b`)
	pdfObjHeaderRegexp       = regexp.MustCompile(`(\d+)\s+\d+\s+obj\b`)
	pdfToUnicodeRefRegexp    = regexp.MustCompile(`/ToUnicode\s+(\d+)\s+\d+\s+R`)
	pdfFontResRefRegexp      = regexp.MustCompile(`(/[A-Za-z0-9_.-]+)\s+(\d+)\s+\d+\s+R`)
	pdfBFCharBlockRegexp     = regexp.MustCompile(`(?s)beginbfchar\s*(.*?)\s*endbfchar`)
	pdfBFRangeBlockRegexp    = regexp.MustCompile(`(?s)beginbfrange\s*(.*?)\s*endbfrange`)
	pdfHexPairRegexp         = regexp.MustCompile(`<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>`)
)

type xlsxSIXML struct {
	Text string `xml:"t"`
	Runs []struct {
		Text string `xml:"t"`
	} `xml:"r"`
}

type xlsxRowXML struct {
	RowNum int           `xml:"r,attr"`
	Cells  []xlsxCellXML `xml:"c"`
}

type xlsxCellXML struct {
	Ref      string    `xml:"r,attr"`
	Type     string    `xml:"t,attr"`
	Value    string    `xml:"v"`
	InlineIs xlsxSIXML `xml:"is"`
}

type xlsxWorkbookXML struct {
	Sheets []struct {
		Name    string `xml:"name,attr"`
		SheetID string `xml:"sheetId,attr"`
		RelID   string `xml:"id,attr"`
	} `xml:"sheets>sheet"`
}

type xlsxRelationshipsXML struct {
	Rels []struct {
		ID     string `xml:"Id,attr"`
		Target string `xml:"Target,attr"`
	} `xml:"Relationship"`
}

func extractPlainTextFromOpenFile(handle *os.File, ext string, maxBytes int64) string {
	stat, err := handle.Stat()
	if err != nil || stat.Size() == 0 {
		return ""
	}
	fileSize := stat.Size()
	headerBuf := make([]byte, 64)
	readCount, _ := handle.ReadAt(headerBuf, 0)
	headerSlice := headerBuf[:readCount]
	if bytes.HasPrefix(headerSlice, []byte("DOCSPACE_INITIAL_DOCUMENT_V1:")) {
		rawSeed := decodeTextBytesWithBOM(readHandleBoundedBytes(handle, maxBytes))
		return strings.TrimSpace(strings.TrimPrefix(rawSeed, "DOCSPACE_INITIAL_DOCUMENT_V1:"))
	}
	lowerExt := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(ext), "."))
	switch lowerExt {
	case "docx", "xlsx", "pptx":
		return extractOpenXMLFromReaderAt(handle, fileSize, lowerExt)
	case "pdf":
		pdfScanLimit := maxInt64(maxBytes, MAX_PDF_SCAN_WINDOW_BYTES)
		return extractReadablePDFStrings(readHandleBoundedBytes(handle, pdfScanLimit))
	case "html", "htm":
		return extractPlainTextFromHTML(decodeTextBytesWithBOM(readHandleBoundedBytes(handle, maxBytes)))
	case "txt", "md", "csv", "json", "xml", "yaml", "yml":
		return strings.TrimSpace(decodeTextBytesWithBOM(readHandleBoundedBytes(handle, maxBytes)))
	default:
		if len(headerSlice) >= 2 && headerSlice[0] == 'P' && headerSlice[1] == 'K' {
			return extractOpenXMLFromReaderAt(handle, fileSize, "docx")
		}
		return ""
	}
}

func readHandleBoundedBytes(handle *os.File, maxBytes int64) []byte {
	if _, seekErr := handle.Seek(0, io.SeekStart); seekErr != nil {
		return nil
	}
	rawBytes, err := io.ReadAll(io.LimitReader(handle, maxBytes))
	if err != nil {
		return nil
	}
	return rawBytes
}

func decodeTextBytesWithBOM(raw []byte) string {
	if len(raw) >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
		return decodeUTF16Bytes(raw[2:], true)
	}
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		return decodeUTF16Bytes(raw[2:], false)
	}
	if len(raw) >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
		return string(raw[3:])
	}
	return string(raw)
}

func decodeUTF16Bytes(body []byte, littleEndian bool) string {
	pairCount := len(body) / 2
	units := make([]uint16, pairCount)
	for i := 0; i < pairCount; i++ {
		b0, b1 := body[i*2], body[i*2+1]
		if littleEndian {
			units[i] = uint16(b0) | (uint16(b1) << 8)
		} else {
			units[i] = (uint16(b0) << 8) | uint16(b1)
		}
	}
	return string(utf16.Decode(units))
}

func extractPlainTextFromHTML(rawHTML string) string {
	if strings.TrimSpace(rawHTML) == "" {
		return ""
	}
	cleaned := htmlCommentRegexp.ReplaceAllString(rawHTML, "")
	cleaned = htmlScriptStyleRegexp.ReplaceAllString(cleaned, "")
	cleaned = htmlUnclosedScriptRegexp.ReplaceAllString(cleaned, "")
	cleaned = htmlCellEndRegexp.ReplaceAllString(cleaned, "\t")
	cleaned = htmlBlockBreakRegexp.ReplaceAllString(cleaned, "\n")
	cleaned = xmlTagStripRegexp.ReplaceAllString(cleaned, "")
	cleaned = trailingBrokenTagRegexp.ReplaceAllString(cleaned, "")
	unescaped := strings.ReplaceAll(html.UnescapeString(cleaned), "\u00a0", " ")
	return normalizeMultilineText(unescaped)
}

func extractOpenXMLText(zipBytes []byte, kind string) string {
	return extractOpenXMLFromReaderAt(bytes.NewReader(zipBytes), int64(len(zipBytes)), kind)
}

func extractOpenXMLFromReaderAt(readerAt io.ReaderAt, totalSize int64, kind string) string {
	if totalSize <= 0 {
		return ""
	}
	zipReader, err := zip.NewReader(readerAt, totalSize)
	if err != nil {
		return ""
	}
	switch kind {
	case "xlsx":
		return extractSpreadsheetXMLText(zipReader)
	case "pptx":
		return extractPresentationSlidesText(zipReader)
	default:
		return extractWordDocumentText(zipReader)
	}
}

func extractWordDocumentText(zipReader *zip.Reader) string {
	var out strings.Builder
	for _, entry := range zipReader.File {
		if entry.Name != "word/document.xml" {
			continue
		}
		rawXML := readZipEntryRawXML(entry)
		if rawXML == "" {
			continue
		}
		noField := docxInstrTextRegexp.ReplaceAllString(rawXML, "")
		noField = docxInstrTailRegexp.ReplaceAllString(noField, "")
		withTabs := docxTabCellRegexp.ReplaceAllString(noField, "\t")
		withBreaks := docxLineBreakRegexp.ReplaceAllString(withTabs, "\n")
		noTags := xmlTagStripRegexp.ReplaceAllString(withBreaks, "")
		noTags = trailingBrokenTagRegexp.ReplaceAllString(noTags, "")
		stripped := strings.ReplaceAll(html.UnescapeString(noTags), "\u00a0", " ")
		out.WriteString(normalizeMultilineText(stripped))
	}
	return strings.TrimSpace(out.String())
}

func normalizeMultilineText(raw string) string {
	rawLines := strings.Split(raw, "\n")
	cleaned := make([]string, 0, len(rawLines))
	for _, line := range rawLines {
		collapsed := horizSpaceRegexp.ReplaceAllString(line, " ")
		trimmed := strings.Trim(collapsed, " \r\f\v")
		if strings.TrimSpace(trimmed) != "" {
			cleaned = append(cleaned, trimmed)
		}
	}
	return strings.Join(cleaned, "\n")
}

func extractPresentationSlidesText(zipReader *zip.Reader) string {
	var slides []*zip.File
	notesMap := map[int]*zip.File{}
	var orphanNotes []*zip.File
	for _, entry := range zipReader.File {
		if strings.HasPrefix(entry.Name, "ppt/slides/slide") && strings.HasSuffix(entry.Name, ".xml") {
			slides = append(slides, entry)
		} else if strings.HasPrefix(entry.Name, "ppt/notesSlides/notesSlide") && strings.HasSuffix(entry.Name, ".xml") {
			num := parseTrailingXMLNumber(entry.Name)
			notesMap[num] = entry
		}
	}
	sort.Slice(slides, func(i int, j int) bool {
		return parseTrailingXMLNumber(slides[i].Name) < parseTrailingXMLNumber(slides[j].Name)
	})
	return joinPresentationSlideAndNotesText(slides, notesMap, orphanNotes)
}

func joinPresentationSlideAndNotesText(slides []*zip.File, notesMap map[int]*zip.File, _ []*zip.File) string {
	var out strings.Builder
	consumedNotes := map[int]bool{}
	for _, slideFile := range slides {
		slideNum := parseTrailingXMLNumber(slideFile.Name)
		if plain := readPresentationXMLPlain(slideFile); plain != "" {
			out.WriteString(plain + "\n")
		}
		if noteFile, ok := notesMap[slideNum]; ok {
			consumedNotes[slideNum] = true
			if notePlain := readPresentationXMLPlain(noteFile); notePlain != "" {
				out.WriteString(notePlain + "\n")
			}
		}
	}
	remNums := make([]int, 0)
	for num := range notesMap {
		if !consumedNotes[num] {
			remNums = append(remNums, num)
		}
	}
	sort.Ints(remNums)
	for _, num := range remNums {
		if notePlain := readPresentationXMLPlain(notesMap[num]); notePlain != "" {
			out.WriteString(notePlain + "\n")
		}
	}
	return strings.TrimSpace(out.String())
}

func parseTrailingXMLNumber(entryName string) int {
	matched := slideNumRegexp.FindStringSubmatch(entryName)
	if len(matched) > 1 {
		if numVal, err := strconv.Atoi(matched[1]); err == nil {
			return numVal
		}
	}
	return 999999
}

func readPresentationXMLPlain(file *zip.File) string {
	raw := readZipEntryRawXML(file)
	if raw == "" {
		return ""
	}
	withTabs := pptxTabCellRegexp.ReplaceAllString(raw, "\t")
	withBreaks := pptxLineBreakRegexp.ReplaceAllString(withTabs, "\n")
	noTags := xmlTagStripRegexp.ReplaceAllString(withBreaks, "")
	noTags = trailingBrokenTagRegexp.ReplaceAllString(noTags, "")
	stripped := strings.ReplaceAll(html.UnescapeString(noTags), "\u00a0", " ")
	return normalizeMultilineText(stripped)
}

func readZipEntryRawXML(file *zip.File) string {
	rc, openErr := file.Open()
	if openErr != nil {
		return ""
	}
	xmlBytes, readErr := io.ReadAll(io.LimitReader(rc, MAX_AI_DOC_READ_BYTES))
	if closeErr := rc.Close(); closeErr != nil || readErr != nil {
		return ""
	}
	return decodeTextBytesWithBOM(xmlBytes)
}

func extractSpreadsheetXMLText(zipReader *zip.Reader) string {
	shared := parseXlsxSharedStrings(zipReader)
	sheetFiles := collectSortedWorksheetFiles(zipReader)
	pathToTitle, orderedTitles := parseWorkbookSheetTitles(zipReader)
	var out strings.Builder
	for idx, sheetFile := range sheetFiles {
		sheetRows := parseSingleWorksheetRows(sheetFile, shared)
		if len(sheetRows) == 0 {
			continue
		}
		sheetTitle := pathToTitle[sheetFile.Name]
		if sheetTitle == "" && idx < len(orderedTitles) {
			sheetTitle = orderedTitles[idx]
		}
		if sheetTitle != "" {
			out.WriteString("[Sheet: " + sheetTitle + "]\n")
		}
		for _, row := range sheetRows {
			out.WriteString(strings.Join(row, "\t") + "\n")
		}
	}
	return strings.TrimSpace(out.String())
}

func parseWorkbookSheetTitles(zipReader *zip.Reader) (map[string]string, []string) {
	relTargets := map[string]string{}
	var wb xlsxWorkbookXML
	for _, entry := range zipReader.File {
		if entry.Name == "xl/_rels/workbook.xml.rels" {
			var rels xlsxRelationshipsXML
			if xml.Unmarshal([]byte(readZipEntryRawXML(entry)), &rels) == nil {
				for _, rel := range rels.Rels {
					cleanTarget := strings.TrimPrefix(path.Clean("xl/"+strings.TrimPrefix(rel.Target, "/xl/")), "/")
					relTargets[rel.ID] = cleanTarget
				}
			}
		} else if entry.Name == "xl/workbook.xml" {
			if decErr := xml.Unmarshal([]byte(readZipEntryRawXML(entry)), &wb); decErr != nil {
				wb = xlsxWorkbookXML{}
			}
		}
	}
	pathMap := map[string]string{}
	ordered := make([]string, 0, len(wb.Sheets))
	for _, sh := range wb.Sheets {
		name := strings.TrimSpace(sh.Name)
		ordered = append(ordered, name)
		if targetPath := relTargets[sh.RelID]; targetPath != "" && name != "" {
			pathMap[targetPath] = name
		}
	}
	return pathMap, ordered
}

func collectSortedWorksheetFiles(zipReader *zip.Reader) []*zip.File {
	var sheetFiles []*zip.File
	for _, entry := range zipReader.File {
		if strings.HasPrefix(entry.Name, "xl/worksheets/sheet") && strings.HasSuffix(entry.Name, ".xml") {
			sheetFiles = append(sheetFiles, entry)
		}
	}
	sort.Slice(sheetFiles, func(i int, j int) bool {
		return parseTrailingXMLNumber(sheetFiles[i].Name) < parseTrailingXMLNumber(sheetFiles[j].Name)
	})
	return sheetFiles
}

func extractSpreadsheetRowsFromReaderAt(readerAt io.ReaderAt, totalSize int64) [][]string {
	if totalSize <= 0 {
		return nil
	}
	zipReader, err := zip.NewReader(readerAt, totalSize)
	if err != nil {
		return nil
	}
	return extractSpreadsheetRowsFromZip(zipReader)
}

func extractSpreadsheetRowsFromZip(zipReader *zip.Reader) [][]string {
	shared := parseXlsxSharedStrings(zipReader)
	sheetFiles := collectSortedWorksheetFiles(zipReader)
	var allRows [][]string
	for _, sheetFile := range sheetFiles {
		sheetRows := parseSingleWorksheetRows(sheetFile, shared)
		allRows = append(allRows, sheetRows...)
	}
	return allRows
}

func parseXlsxSharedStrings(zipReader *zip.Reader) []string {
	for _, entry := range zipReader.File {
		if entry.Name == "xl/sharedStrings.xml" {
			return streamDecodeSharedStringsEntry(entry)
		}
	}
	return nil
}

func streamDecodeSharedStringsEntry(entry *zip.File) []string {
	readerCloser, openErr := entry.Open()
	if openErr != nil {
		return nil
	}
	defer readerCloser.Close()
	decoder := xml.NewDecoder(io.LimitReader(readerCloser, MAX_AI_DOC_READ_BYTES))
	var shared []string
	for {
		tok, tokErr := decoder.Token()
		if tokErr != nil {
			break
		}
		startElem, isStart := tok.(xml.StartElement)
		if !isStart || startElem.Name.Local != "si" {
			continue
		}
		var item xlsxSIXML
		if decErr := decoder.DecodeElement(&item, &startElem); decErr != nil {
			break
		}
		shared = append(shared, flattenRichStringItem(item))
	}
	return shared
}

func flattenRichStringItem(item xlsxSIXML) string {
	if len(item.Runs) == 0 {
		return item.Text
	}
	var sb strings.Builder
	for _, run := range item.Runs {
		sb.WriteString(run.Text)
	}
	return sb.String()
}

func parseSingleWorksheetRows(sheetFile *zip.File, shared []string) [][]string {
	readerCloser, openErr := sheetFile.Open()
	if openErr != nil {
		return nil
	}
	defer readerCloser.Close()
	decoder := xml.NewDecoder(io.LimitReader(readerCloser, MAX_AI_DOC_READ_BYTES))
	var rowsOut [][]string
	for {
		tok, tokErr := decoder.Token()
		if tokErr != nil {
			break
		}
		startElem, isStart := tok.(xml.StartElement)
		if !isStart || startElem.Name.Local != "row" {
			continue
		}
		var rowNode xlsxRowXML
		if decErr := decoder.DecodeElement(&rowNode, &startElem); decErr != nil {
			break
		}
		rowSlice := decodeWorksheetRowCells(rowNode, shared)
		if hasNonEmptyCell(rowSlice) {
			rowsOut = append(rowsOut, rowSlice)
		}
	}
	return rowsOut
}

func decodeWorksheetRowCells(rowNode xlsxRowXML, shared []string) []string {
	maxCol := -1
	colValues := make(map[int]string, len(rowNode.Cells))
	nextCol := 0
	for _, cell := range rowNode.Cells {
		colIdx := parseExcelColRef(cell.Ref, nextCol)
		if colIdx < 0 || colIdx >= MAX_EXCEL_COL_SAFE_LIMIT {
			continue
		}
		valStr := resolveXlsxCellDisplayValue(cell, shared)
		colValues[colIdx] = valStr
		if colIdx > maxCol {
			maxCol = colIdx
		}
		nextCol = colIdx + 1
	}
	if maxCol < 0 {
		return nil
	}
	rowOut := make([]string, maxCol+1)
	for colIdx, valStr := range colValues {
		if colIdx >= 0 && colIdx <= maxCol {
			rowOut[colIdx] = valStr
		}
	}
	return trimTrailingEmptyCells(rowOut)
}

func parseExcelColRef(cellRef string, fallbackIdx int) int {
	colNum := 0
	hasLetters := false
	for _, ch := range strings.ToUpper(strings.TrimSpace(cellRef)) {
		if ch >= 'A' && ch <= 'Z' {
			hasLetters = true
			colNum = colNum*26 + int(ch-'A'+1)
		} else {
			break
		}
	}
	if !hasLetters || colNum <= 0 {
		return fallbackIdx
	}
	return colNum - 1
}

func resolveXlsxCellDisplayValue(cell xlsxCellXML, shared []string) string {
	switch cell.Type {
	case "s":
		idx, err := strconv.Atoi(strings.TrimSpace(cell.Value))
		if err == nil && idx >= 0 && idx < len(shared) {
			return strings.TrimSpace(shared[idx])
		}
		return ""
	case "inlineStr":
		return strings.TrimSpace(flattenRichStringItem(cell.InlineIs))
	case "b":
		if strings.TrimSpace(cell.Value) == "1" {
			return "TRUE"
		}
		return "FALSE"
	default:
		return strings.TrimSpace(cell.Value)
	}
}

func trimTrailingEmptyCells(cells []string) []string {
	end := len(cells)
	for end > 0 && cells[end-1] == "" {
		end--
	}
	return cells[:end]
}

func hasNonEmptyCell(cells []string) bool {
	for _, val := range cells {
		if val != "" {
			return true
		}
	}
	return false
}

type pdfCMapTable struct {
	hexToUnicode map[string]string
	hasTwoByte   bool
	hasOneByte   bool
}

type pdfDecodedObjectStream struct {
	objID   int
	dictStr string
	content string
}

func extractReadablePDFStrings(rawBytes []byte) string {
	streams := collectDecodedPDFStreams(rawBytes)
	fontCMaps, fallbackCMap := buildPDFToUnicodeRegistry(rawBytes, streams)
	var out strings.Builder
	for _, item := range streams {
		if isPDFMetadataOrCMapStream(item.dictStr, item.content) {
			continue
		}
		appendPDFContentText(&out, item.content, fontCMaps, fallbackCMap)
	}
	if strings.TrimSpace(out.String()) == "" {
		appendPDFContentText(&out, string(rawBytes), fontCMaps, fallbackCMap)
	}
	return normalizeMultilineText(out.String())
}

func isPDFMetadataOrCMapStream(dictStr string, content string) bool {
	if strings.Contains(dictStr, "/Subtype /XML") || strings.Contains(dictStr, "/Type /Metadata") {
		return true
	}
	return strings.Contains(content, "begincmap") || strings.Contains(content, "beginbfchar") || strings.Contains(content, "beginbfrange") || strings.Contains(content, "<?xpacket")
}

func collectDecodedPDFStreams(rawBytes []byte) []pdfDecodedObjectStream {
	var streams []pdfDecodedObjectStream
	cursor := 0
	streamStartTag := []byte("stream")
	streamEndTag := []byte("endstream")
	for cursor < len(rawBytes) {
		relIdx := bytes.Index(rawBytes[cursor:], streamStartTag)
		if relIdx < 0 {
			break
		}
		tagPos := cursor + relIdx
		if tagPos > 0 && isASCIILetterByte(rawBytes[tagPos-1]) {
			cursor = tagPos + len(streamStartTag)
			continue
		}
		bodyStart := skipPDFStreamNewline(rawBytes, tagPos+len(streamStartTag))
		endRel := bytes.Index(rawBytes[bodyStart:], streamEndTag)
		if endRel < 0 {
			break
		}
		bodyEnd := bodyStart + endRel
		objID, dictStr := locatePrecedingPDFObjAndDict(rawBytes, tagPos)
		if decoded := decodeSinglePDFStream(dictStr, rawBytes[bodyStart:bodyEnd]); decoded != "" {
			streams = append(streams, pdfDecodedObjectStream{objID: objID, dictStr: dictStr, content: decoded})
		}
		cursor = bodyEnd + len(streamEndTag)
	}
	return streams
}

func isASCIILetterByte(ch byte) bool {
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
}

func locatePrecedingPDFObjAndDict(rawBytes []byte, streamPos int) (int, string) {
	winStart := maxInt(0, streamPos-2048)
	window := string(rawBytes[winStart:streamPos])
	objMatches := pdfObjHeaderRegexp.FindAllStringSubmatchIndex(window, -1)
	objID := 0
	dictSlice := window
	if len(objMatches) > 0 {
		last := objMatches[len(objMatches)-1]
		if parsedID, convErr := strconv.Atoi(window[last[2]:last[3]]); convErr == nil {
			objID = parsedID
		}
		dictSlice = window[last[1]:]
	} else if idx := strings.LastIndex(window, "<<"); idx >= 0 {
		dictSlice = window[idx:]
	}
	return objID, dictSlice
}

func skipPDFStreamNewline(raw []byte, pos int) int {
	for pos < len(raw) && (raw[pos] == ' ' || raw[pos] == '\t') {
		pos++
	}
	if pos < len(raw) && raw[pos] == '\r' {
		pos++
	}
	if pos < len(raw) && raw[pos] == '\n' {
		pos++
	}
	return pos
}

func decodeSinglePDFStream(dictStr string, bodyBytes []byte) string {
	trimmedBody := bytes.TrimRight(bodyBytes, "\r\n ")
	if len(trimmedBody) == 0 {
		return ""
	}
	if strings.Contains(dictStr, "/DCTDecode") || strings.Contains(dictStr, "/JPXDecode") || strings.Contains(dictStr, "/Subtype /Image") || strings.Contains(dictStr, "/Subtype/Image") {
		return ""
	}
	if strings.Contains(dictStr, "/FlateDecode") {
		return tryInflatePDFBytes(trimmedBody)
	}
	return string(trimmedBody)
}

func tryInflatePDFBytes(compressed []byte) string {
	if zReader, err := zlib.NewReader(bytes.NewReader(compressed)); err == nil {
		out, readErr := io.ReadAll(io.LimitReader(zReader, MAX_AI_DOC_READ_BYTES*4))
		closeErr := zReader.Close()
		if readErr == nil && (closeErr == nil || len(out) > 0) && len(out) > 0 {
			return string(out)
		}
	}
	fReader := flate.NewReader(bytes.NewReader(compressed))
	out, readErr := io.ReadAll(io.LimitReader(fReader, MAX_AI_DOC_READ_BYTES*4))
	closeErr := fReader.Close()
	if readErr == nil && (closeErr == nil || len(out) > 0) && len(out) > 0 {
		return string(out)
	}
	return ""
}

func buildPDFToUnicodeRegistry(rawBytes []byte, streams []pdfDecodedObjectStream) (map[string]*pdfCMapTable, *pdfCMapTable) {
	cmapByObj := map[int]*pdfCMapTable{}
	merged := &pdfCMapTable{hexToUnicode: map[string]string{}}
	for _, st := range streams {
		if strings.Contains(st.content, "beginbfchar") || strings.Contains(st.content, "beginbfrange") {
			tbl := parsePDFToUnicodeCMap(st.content)
			if len(tbl.hexToUnicode) > 0 {
				if st.objID > 0 {
					cmapByObj[st.objID] = tbl
				}
				mergePDFCMapInto(merged, tbl)
			}
		}
	}
	fontCMaps := linkPDFFontNamesToCMaps(string(rawBytes), cmapByObj)
	if len(merged.hexToUnicode) == 0 {
		return fontCMaps, nil
	}
	return fontCMaps, merged
}

func linkPDFFontNamesToCMaps(rawPDF string, cmapByObj map[int]*pdfCMapTable) map[string]*pdfCMapTable {
	fontCMaps := map[string]*pdfCMapTable{}
	if len(cmapByObj) == 0 {
		return fontCMaps
	}
	fontObjToCMap := map[int]*pdfCMapTable{}
	objLocs := pdfObjHeaderRegexp.FindAllStringSubmatchIndex(rawPDF, -1)
	for i, loc := range objLocs {
		objID, _ := strconv.Atoi(rawPDF[loc[2]:loc[3]])
		endPos := len(rawPDF)
		if i+1 < len(objLocs) {
			endPos = objLocs[i+1][0]
		}
		seg := rawPDF[loc[1]:minIntVal(endPos, loc[1]+4096)]
		if match := pdfToUnicodeRefRegexp.FindStringSubmatch(seg); len(match) > 1 {
			tuID, _ := strconv.Atoi(match[1])
			if tbl := cmapByObj[tuID]; tbl != nil {
				fontObjToCMap[objID] = tbl
			}
		}
	}
	for _, match := range pdfFontResRefRegexp.FindAllStringSubmatch(rawPDF, -1) {
		targetObj, _ := strconv.Atoi(match[2])
		if tbl := fontObjToCMap[targetObj]; tbl != nil {
			fontCMaps[match[1]] = tbl
		}
	}
	return fontCMaps
}

func mergePDFCMapInto(dst *pdfCMapTable, src *pdfCMapTable) {
	for k, v := range src.hexToUnicode {
		if _, exists := dst.hexToUnicode[k]; !exists {
			dst.hexToUnicode[k] = v
		}
	}
	dst.hasOneByte = dst.hasOneByte || src.hasOneByte
	dst.hasTwoByte = dst.hasTwoByte || src.hasTwoByte
}

func parsePDFToUnicodeCMap(cmapText string) *pdfCMapTable {
	tbl := &pdfCMapTable{hexToUnicode: map[string]string{}}
	for _, blk := range pdfBFCharBlockRegexp.FindAllStringSubmatch(cmapText, -1) {
		for _, pair := range pdfHexPairRegexp.FindAllStringSubmatch(blk[1], -1) {
			srcHex := normalizeHexKey(pair[1])
			dstStr := decodeCMapTargetHex(pair[2])
			recordCMapEntry(tbl, srcHex, dstStr)
		}
	}
	for _, blk := range pdfBFRangeBlockRegexp.FindAllStringSubmatch(cmapText, -1) {
		parseBFRangeSection(tbl, blk[1])
	}
	return tbl
}

func parseBFRangeSection(tbl *pdfCMapTable, body string) {
	idx := 0
	for idx < len(body) {
		loHex, nextIdx, ok1 := nextCMapAngleHex(body, idx)
		if !ok1 {
			break
		}
		hiHex, nextIdx2, ok2 := nextCMapAngleHex(body, nextIdx)
		if !ok2 {
			break
		}
		idx = skipPDFSpaces(body, nextIdx2)
		if idx >= len(body) {
			break
		}
		if body[idx] == '[' {
			idx = applyBFRangeArray(tbl, loHex, hiHex, body, idx+1)
		} else if dstHex, afterDst, ok3 := nextCMapAngleHex(body, idx); ok3 {
			applyBFRangeSequential(tbl, loHex, hiHex, dstHex)
			idx = afterDst
		} else {
			idx++
		}
	}
}

func applyBFRangeArray(tbl *pdfCMapTable, loHex string, hiHex string, body string, pos int) int {
	loVal, err1 := strconv.ParseUint(loHex, 16, 32)
	hiVal, err2 := strconv.ParseUint(hiHex, 16, 32)
	keyWidth := len(loHex)
	curCode := loVal
	for pos < len(body) {
		pos = skipPDFSpaces(body, pos)
		if pos >= len(body) || body[pos] == ']' {
			return pos + 1
		}
		itemHex, nextPos, ok := nextCMapAngleHex(body, pos)
		if !ok {
			return pos + 1
		}
		if err1 == nil && err2 == nil && curCode <= hiVal {
			key := formatHexWithWidth(uint32(curCode), keyWidth)
			recordCMapEntry(tbl, key, decodeCMapTargetHex(itemHex))
			curCode++
		}
		pos = nextPos
	}
	return pos
}

func applyBFRangeSequential(tbl *pdfCMapTable, loHex string, hiHex string, dstLoHex string) {
	loVal, err1 := strconv.ParseUint(loHex, 16, 32)
	hiVal, err2 := strconv.ParseUint(hiHex, 16, 32)
	if err1 != nil || err2 != nil || hiVal < loVal || hiVal-loVal > 4096 {
		return
	}
	baseStr := decodeCMapTargetHex(dstLoHex)
	baseRunes := []rune(baseStr)
	if len(baseRunes) == 0 {
		return
	}
	keyWidth := len(loHex)
	for offset := uint64(0); offset <= hiVal-loVal; offset++ {
		curRunes := append([]rune(nil), baseRunes...)
		curRunes[len(curRunes)-1] = rune(uint32(curRunes[len(curRunes)-1]) + uint32(offset))
		recordCMapEntry(tbl, formatHexWithWidth(uint32(loVal+offset), keyWidth), string(curRunes))
	}
}

func recordCMapEntry(tbl *pdfCMapTable, srcHex string, dst string) {
	if srcHex == "" || dst == "" {
		return
	}
	tbl.hexToUnicode[srcHex] = dst
	if len(srcHex) == 4 {
		tbl.hasTwoByte = true
	} else if len(srcHex) == 2 {
		tbl.hasOneByte = true
	}
}

func nextCMapAngleHex(text string, start int) (string, int, bool) {
	openRel := strings.IndexByte(text[start:], '<')
	if openRel < 0 {
		return "", len(text), false
	}
	openPos := start + openRel
	closeRel := strings.IndexByte(text[openPos+1:], '>')
	if closeRel < 0 {
		return "", len(text), false
	}
	closePos := openPos + 1 + closeRel
	return normalizeHexKey(text[openPos+1 : closePos]), closePos + 1, true
}

func normalizeHexKey(raw string) string {
	var sb strings.Builder
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F') {
			if ch >= 'a' && ch <= 'f' {
				ch = ch - 'a' + 'A'
			}
			sb.WriteByte(ch)
		}
	}
	res := sb.String()
	if len(res)%2 != 0 {
		res = "0" + res
	}
	return res
}

func formatHexWithWidth(code uint32, width int) string {
	raw := strings.ToUpper(strconv.FormatUint(uint64(code), 16))
	for len(raw) < width {
		raw = "0" + raw
	}
	return raw
}

func decodeCMapTargetHex(hexStr string) string {
	clean := normalizeHexKey(hexStr)
	raw, err := hex.DecodeString(clean)
	if err != nil || len(raw) == 0 {
		return ""
	}
	if len(raw)%2 == 0 {
		units := make([]uint16, len(raw)/2)
		for i := 0; i < len(units); i++ {
			units[i] = (uint16(raw[i*2]) << 8) | uint16(raw[i*2+1])
		}
		return string(utf16.Decode(units))
	}
	return string(raw)
}

func appendPDFContentText(
	out *strings.Builder,
	content string,
	fontCMaps map[string]*pdfCMapTable,
	fallbackCMap *pdfCMapTable,
) {
	blocks := pdfBTETBlockRegexp.FindAllStringSubmatch(content, -1)
	if len(blocks) == 0 {
		scanPDFOperatorsInOrder(out, content, fontCMaps, fallbackCMap)
		return
	}
	for _, blk := range blocks {
		scanPDFOperatorsInOrder(out, blk[1], fontCMaps, fallbackCMap)
		out.WriteByte('\n')
	}
}

func scanPDFOperatorsInOrder(
	out *strings.Builder,
	block string,
	fontCMaps map[string]*pdfCMapTable,
	fallbackCMap *pdfCMapTable,
) {
	activeCMap := fallbackCMap
	pendingFont := ""
	lastNum := 0.0
	pos := 0
	for pos < len(block) {
		pos = skipPDFSpaces(block, pos)
		if pos >= len(block) {
			break
		}
		ch := block[pos]
		switch {
		case ch == '%':
			pos = skipToPDFLineEnd(block, pos)
		case ch == '(':
			litBytes, nextPos := scanPDFLiteralStringBytes(block, pos+1)
			appendDecodedPDFPiece(out, decodePDFLiteralBytes(litBytes, activeCMap))
			pos = nextPos
		case ch == '<' && (pos+1 >= len(block) || block[pos+1] != '<'):
			hexContent, nextPos := scanPDFHexTokenString(block, pos+1)
			appendDecodedPDFPiece(out, decodePDFHexTokenWithCMap(hexContent, activeCMap, fallbackCMap))
			pos = nextPos
		case ch == '[':
			arrText, nextPos := scanPDFTJArray(block, pos+1, activeCMap, fallbackCMap)
			appendDecodedPDFPiece(out, arrText)
			pos = nextPos
		case ch == '/':
			pendingFont, pos = scanPDFNameToken(block, pos)
		default:
			tok, nextPos := scanPDFBareWord(block, pos)
			pos = nextPos
			activeCMap, lastNum = handlePDFOperatorWord(out, tok, pendingFont, lastNum, activeCMap, fontCMaps, fallbackCMap)
		}
	}
}

func handlePDFOperatorWord(
	out *strings.Builder,
	tok string,
	pendingFont string,
	lastNum float64,
	activeCMap *pdfCMapTable,
	fontCMaps map[string]*pdfCMapTable,
	fallbackCMap *pdfCMapTable,
) (*pdfCMapTable, float64) {
	if num, err := strconv.ParseFloat(tok, 64); err == nil {
		return activeCMap, num
	}
	switch tok {
	case "Tf":
		if mapped := fontCMaps[pendingFont]; mapped != nil {
			return mapped, 0
		}
		return fallbackCMap, 0
	case "T*", "'", `"`:
		out.WriteByte('\n')
	case "Td", "TD":
		if lastNum < -0.5 || lastNum > 0.5 {
			out.WriteByte('\n')
		}
	}
	return activeCMap, 0
}

func scanPDFTJArray(
	block string,
	pos int,
	activeCMap *pdfCMapTable,
	fallbackCMap *pdfCMapTable,
) (string, int) {
	var arrBuf strings.Builder
	for pos < len(block) {
		pos = skipPDFSpaces(block, pos)
		if pos >= len(block) {
			break
		}
		ch := block[pos]
		if ch == ']' {
			return arrBuf.String(), pos + 1
		}
		if ch == '(' {
			litBytes, nextPos := scanPDFLiteralStringBytes(block, pos+1)
			arrBuf.WriteString(decodePDFLiteralBytes(litBytes, activeCMap))
			pos = nextPos
		} else if ch == '<' && (pos+1 >= len(block) || block[pos+1] != '<') {
			hexStr, nextPos := scanPDFHexTokenString(block, pos+1)
			arrBuf.WriteString(decodePDFHexTokenWithCMap(hexStr, activeCMap, fallbackCMap))
			pos = nextPos
		} else {
			tok, nextPos := scanPDFBareWord(block, pos)
			if kernVal, err := strconv.ParseFloat(tok, 64); err == nil && kernVal < -120 {
				arrBuf.WriteByte(' ')
			}
			pos = nextPos
		}
	}
	return arrBuf.String(), pos
}

func appendDecodedPDFPiece(out *strings.Builder, txt string) {
	if !isCleanPrintablePDFText(txt) {
		return
	}
	trimmed := strings.TrimSpace(txt)
	if strings.HasPrefix(trimmed, "Adobe") || trimmed == "Identity" || trimmed == "UCS" {
		return
	}
	out.WriteString(txt)
}

func scanPDFLiteralStringBytes(block string, pos int) ([]byte, int) {
	var buf []byte
	depth := 1
	for pos < len(block) && depth > 0 {
		ch := block[pos]
		if ch == '\\' {
			pos++
			if pos >= len(block) {
				break
			}
			decodedByte, nextPos, hasByte := unescapeSinglePDFBackslash(block, pos)
			if hasByte {
				buf = append(buf, decodedByte)
			}
			pos = nextPos
			continue
		}
		if ch == '(' {
			depth++
			buf = append(buf, ch)
		} else if ch == ')' {
			depth--
			if depth > 0 {
				buf = append(buf, ch)
			}
		} else {
			buf = append(buf, ch)
		}
		pos++
	}
	return buf, pos
}

func unescapeSinglePDFBackslash(block string, pos int) (byte, int, bool) {
	esc := block[pos]
	if esc >= '0' && esc <= '7' {
		octVal := int(esc - '0')
		end := pos + 1
		for count := 1; count < 3 && end < len(block) && block[end] >= '0' && block[end] <= '7'; count++ {
			octVal = octVal*8 + int(block[end]-'0')
			end++
		}
		return byte(octVal & 0xFF), end, true
	}
	switch esc {
	case 'n':
		return '\n', pos + 1, true
	case 'r':
		return '\r', pos + 1, true
	case 't':
		return '\t', pos + 1, true
	case 'b':
		return '\b', pos + 1, true
	case 'f':
		return '\f', pos + 1, true
	case '\r':
		if pos+1 < len(block) && block[pos+1] == '\n' {
			return 0, pos + 2, false
		}
		return 0, pos + 1, false
	case '\n':
		return 0, pos + 1, false
	default:
		return esc, pos + 1, true
	}
}

func decodePDFLiteralBytes(raw []byte, cmap *pdfCMapTable) string {
	if len(raw) == 0 {
		return ""
	}
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		return decodeUTF16Bytes(raw[2:], false)
	}
	if cmap != nil && len(cmap.hexToUnicode) > 0 {
		if mapped, ok := mapRawBytesViaCMap(raw, cmap); ok {
			return mapped
		}
	}
	if utf8.Valid(raw) {
		return string(raw)
	}
	runes := make([]rune, len(raw))
	for i, b := range raw {
		runes[i] = rune(b)
	}
	return string(runes)
}

func decodePDFHexTokenWithCMap(hexStr string, activeCMap *pdfCMapTable, fallbackCMap *pdfCMapTable) string {
	clean := normalizeHexKey(hexStr)
	if clean == "" {
		return ""
	}
	decoded, err := hex.DecodeString(clean)
	if err != nil || len(decoded) == 0 {
		return ""
	}
	if activeCMap != nil {
		if mapped, ok := mapRawBytesViaCMap(decoded, activeCMap); ok {
			return mapped
		}
	}
	if fallbackCMap != nil && fallbackCMap != activeCMap {
		if mapped, ok := mapRawBytesViaCMap(decoded, fallbackCMap); ok {
			return mapped
		}
	}
	if len(decoded) >= 2 && decoded[0] == 0xFE && decoded[1] == 0xFF {
		return decodeUTF16Bytes(decoded[2:], false)
	}
	if len(decoded)%2 == 0 && (decoded[0] == 0 || !utf8.Valid(decoded)) {
		return decodeUTF16Bytes(decoded, false)
	}
	if utf8.Valid(decoded) {
		return string(decoded)
	}
	return ""
}

func mapRawBytesViaCMap(raw []byte, cmap *pdfCMapTable) (string, bool) {
	if cmap == nil || len(cmap.hexToUnicode) == 0 {
		return "", false
	}
	if cmap.hasTwoByte && len(raw)%2 == 0 {
		var sb strings.Builder
		hits := 0
		for i := 0; i < len(raw); i += 2 {
			key := strings.ToUpper(hex.EncodeToString(raw[i : i+2]))
			if val, ok := cmap.hexToUnicode[key]; ok {
				sb.WriteString(val)
				hits++
			}
		}
		if hits > 0 && hits*2 >= len(raw)/2 {
			return sb.String(), true
		}
	}
	if cmap.hasOneByte {
		var sb strings.Builder
		hits := 0
		for i := 0; i < len(raw); i++ {
			key := strings.ToUpper(hex.EncodeToString(raw[i : i+1]))
			if val, ok := cmap.hexToUnicode[key]; ok {
				sb.WriteString(val)
				hits++
			}
		}
		if hits > 0 && hits*2 >= len(raw) {
			return sb.String(), true
		}
	}
	return "", false
}

func scanPDFHexTokenString(block string, pos int) (string, int) {
	start := pos
	for pos < len(block) && block[pos] != '>' {
		pos++
	}
	if pos < len(block) {
		return block[start:pos], pos + 1
	}
	return block[start:], pos
}

func scanPDFNameToken(block string, pos int) (string, int) {
	start := pos
	pos++
	for pos < len(block) && !isPDFDelimiterOrSpace(block[pos]) {
		pos++
	}
	return block[start:pos], pos
}

func scanPDFBareWord(block string, pos int) (string, int) {
	start := pos
	for pos < len(block) && !isPDFDelimiterOrSpace(block[pos]) {
		pos++
	}
	if pos == start {
		return block[start : start+1], start + 1
	}
	return block[start:pos], pos
}

func isPDFDelimiterOrSpace(ch byte) bool {
	switch ch {
	case ' ', '\t', '\r', '\n', '\f', 0, '(', ')', '<', '>', '[', ']', '{', '}', '/', '%':
		return true
	default:
		return false
	}
}

func skipPDFSpaces(text string, pos int) int {
	for pos < len(text) {
		ch := text[pos]
		if ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' || ch == '\f' || ch == 0 {
			pos++
		} else {
			break
		}
	}
	return pos
}

func skipToPDFLineEnd(text string, pos int) int {
	for pos < len(text) && text[pos] != '\n' && text[pos] != '\r' {
		pos++
	}
	return pos
}

func isCleanPrintablePDFText(txt string) bool {
	trimmed := strings.TrimSpace(txt)
	if trimmed == "" {
		return false
	}
	total, printable := 0, 0
	for _, ch := range trimmed {
		total++
		if ch == '\uFFFD' {
			return false
		}
		if unicode.IsPrint(ch) || ch == '\n' || ch == '\t' {
			printable++
		}
	}
	return total > 0 && printable*4 >= total*3
}

func maxInt(left int, right int) int {
	if left > right {
		return left
	}
	return right
}

func maxInt64(left int64, right int64) int64 {
	if left > right {
		return left
	}
	return right
}
