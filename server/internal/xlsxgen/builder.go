package xlsxgen

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// BuildSimpleWorkbook 接收工作表名与二维字符串行（首行为表头），输出标准 OpenXML .xlsx 字节流。
func BuildSimpleWorkbook(sheetName string, rows [][]string) ([]byte, error) {
	safeSheet := sanitizeSheetTitle(sheetName)
	sheetXML, err := renderWorksheetXML(rows)
	if err != nil {
		return nil, err
	}
	var outBuf bytes.Buffer
	zipWriter := zip.NewWriter(&outBuf)
	files := map[string]string{
		"[Content_Types].xml":        contentTypesXML,
		"_rels/.rels":                rootRelsXML,
		"xl/workbook.xml":            buildWorkbookXML(safeSheet),
		"xl/_rels/workbook.xml.rels": workbookRelsXML,
		"xl/worksheets/sheet1.xml":   sheetXML,
	}
	for entryPath, xmlContent := range files {
		entryWriter, createErr := zipWriter.Create(entryPath)
		if createErr != nil {
			return nil, fmt.Errorf("xlsxgen.BuildSimpleWorkbook create %s: %w", entryPath, createErr)
		}
		if _, writeErr := entryWriter.Write([]byte(xmlContent)); writeErr != nil {
			return nil, fmt.Errorf("xlsxgen.BuildSimpleWorkbook write %s: %w", entryPath, writeErr)
		}
	}
	if err := zipWriter.Close(); err != nil {
		return nil, fmt.Errorf("xlsxgen.BuildSimpleWorkbook close zip: %w", err)
	}
	return outBuf.Bytes(), nil
}

func sanitizeSheetTitle(rawTitle string) string {
	trimmed := strings.TrimSpace(rawTitle)
	replacer := strings.NewReplacer(":", "_", "\\", "_", "/", "_", "?", "_", "*", "_", "[", "(", "]", ")")
	cleaned := replacer.Replace(trimmed)
	if cleaned == "" {
		return "Sheet1"
	}
	runes := []rune(cleaned)
	if len(runes) > 31 {
		return string(runes[:31])
	}
	return cleaned
}

func renderWorksheetXML(rows [][]string) (string, error) {
	var bodyBuf bytes.Buffer
	bodyBuf.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`)
	bodyBuf.WriteString(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`)
	for rowIdx, rowCells := range rows {
		rowNum := rowIdx + 1
		bodyBuf.WriteString(fmt.Sprintf(`<row r="%d">`, rowNum))
		for colIdx, cellVal := range rowCells {
			cellRef := fmt.Sprintf("%s%d", columnIndexToLetters(colIdx), rowNum)
			cellXML, err := renderSingleWorksheetCellXML(cellRef, cellVal)
			if err != nil {
				return "", err
			}
			bodyBuf.WriteString(cellXML)
		}
		bodyBuf.WriteString(`</row>`)
	}
	bodyBuf.WriteString(`</sheetData></worksheet>`)
	return bodyBuf.String(), nil
}

func renderSingleWorksheetCellXML(cellRef string, cellVal string) (string, error) {
	if isFiniteDecimalCell(cellVal) {
		return fmt.Sprintf(`<c r="%s"><v>%s</v></c>`, cellRef, cellVal), nil
	}
	escapedVal, err := escapeXMLText(cellVal)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(`<c r="%s" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>`, cellRef, escapedVal), nil
}

func isFiniteDecimalCell(raw string) bool {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return false
	}
	unsigned := strings.TrimPrefix(raw, "-")
	if unsigned == "" {
		return false
	}
	parts := strings.Split(unsigned, ".")
	if len(parts) > 2 || parts[0] == "" {
		return false
	}
	if len(parts[0]) > 1 && parts[0][0] == '0' {
		return false
	}
	if len(parts) == 2 && parts[1] == "" {
		return false
	}
	if !isAllASCIIDigits(parts[0]) || (len(parts) == 2 && !isAllASCIIDigits(parts[1])) {
		return false
	}
	sigDigits := len(parts[0])
	if len(parts) == 2 {
		sigDigits += len(parts[1])
	}
	if sigDigits > 15 {
		return false
	}
	parsed, err := strconv.ParseFloat(raw, 64)
	return err == nil && !math.IsNaN(parsed) && !math.IsInf(parsed, 0)
}

func isAllASCIIDigits(seg string) bool {
	for idx := 0; idx < len(seg); idx++ {
		if seg[idx] < '0' || seg[idx] > '9' {
			return false
		}
	}
	return len(seg) > 0
}

func columnIndexToLetters(zeroBasedCol int) string {
	num := zeroBasedCol + 1
	var chars []byte
	for num > 0 {
		rem := (num - 1) % 26
		chars = append([]byte{byte('A' + rem)}, chars...)
		num = (num - 1) / 26
	}
	return string(chars)
}

func escapeXMLText(raw string) (string, error) {
	var buf bytes.Buffer
	if err := xml.EscapeText(&buf, []byte(raw)); err != nil {
		return "", fmt.Errorf("xlsxgen.escapeXMLText: %w", err)
	}
	return buf.String(), nil
}

func buildWorkbookXML(sheetName string) string {
	escaped, err := escapeXMLText(sheetName)
	if err != nil {
		escaped = "Sheet1"
	}
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
		`xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
		`<sheets><sheet name="` + escaped + `" sheetId="1" r:id="rId1"/></sheets></workbook>`
}

const contentTypesXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`

const rootRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

const workbookRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`
