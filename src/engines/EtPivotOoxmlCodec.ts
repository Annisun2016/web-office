/**
 * 电子表格 (ET) 数据透视表动态探测、残留清理与标准 OOXML 双向编解码引擎
 * 支持（动态源范围、旧 targetRange 清理、多字段/列总计、标准 pivotTable/pivotCache XML 往返）
 * 以及工作簿 <calcPr> 迭代计算配置解析与序列化
 */

import { ensureWorksheetRuntimeObjects, type IEtRuntimePivotEntry } from "./EtContextualTabActivator";
import { buildCellCoordString, evaluateFormulaCellWithAst, parseCellCoordString } from "./EtFormulaEvaluator";
import type { PivotSummaryType } from "./EtPivotTableEngine";
import type { EtWorkbookIterativeCalcConfig } from "./EtIterativeAndLambdaEngine";
import type { EtNormalizedRect, EtSpreadsheetState, EtWorksheetData } from "./EtSpreadsheetCanvas";
import { decodeXmlEntities, readXmlAttr } from "./EtXlsxStyleAndMetaHelper";
import { sanitizeXml10Text } from "./Xml10Sanitizer";
import type { ZipFileEntryInput } from "./ZipArchiveCodec";

export interface IEtExtendedPivotEntry extends IEtRuntimePivotEntry {
  rowFields?: string[];
  colFields?: string[];
  valueFields?: Array<{ field: string; summaryType: PivotSummaryType }>;
}

const NS_SHEET_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_DOC_RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_PIVOT_TABLE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable";
const REL_PIVOT_CACHE_DEF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
const MIME_PIVOT_TABLE = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml";
const MIME_PIVOT_CACHE_DEF = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml";

function escapePivotXml(raw: string): string {
  return sanitizeXml10Text(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isLikelyAutoTotalRow(sheet: EtWorksheetData, rowNum: number, minCol: number, maxCol: number): boolean {
  const firstLabel = (sheet.cells[buildCellCoordString(rowNum, minCol)] ?? "").trim();
  const hasSummaryWord = /(?:合计|总计|平均|小计|^total\b|^grand\s+total|^average\b|^subtotal\b)/i.test(firstLabel);
  if (hasSummaryWord) return true;
  for (let j = minCol; j <= maxCol; j += 1) {
    const rawCell = (sheet.cells[buildCellCoordString(rowNum, j)] ?? "").trim().toUpperCase();
    if (/^=\s*(?:SUM|SUBTOTAL|AVERAGE)\s*\(/.test(rawCell)) return true;
  }
  return false;
}

function computeSheetNonEmptyBounds(
  srcSheet: EtWorksheetData
): { minRow: number; maxRow: number; minCol: number; maxCol: number } | null {
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = 0;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = -1;
  for (const [coordKey, rawText] of Object.entries(srcSheet.cells)) {
    if (!rawText || rawText.trim() === "") continue;
    const pos = parseCellCoordString(coordKey);
    if (!pos) continue;
    if (pos.row < minRow) minRow = pos.row;
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col < minCol) minCol = pos.col;
    if (pos.col > maxCol) maxCol = pos.col;
  }
  return Number.isFinite(minRow) && maxCol >= minCol ? { minRow, maxRow, minCol, maxCol } : null;
}

export function detectDynamicPivotSourceRange(state: EtSpreadsheetState, srcSheet: EtWorksheetData): string {
  const selPos = parseCellCoordString(state.selectedCoord) ?? { row: 1, col: 0 };
  const endPos = parseCellCoordString(state.selectionEndCoord || state.selectedCoord) ?? selPos;
  const isMultiCellSelection =
    state.sheets[state.activeSheetIndex] === srcSheet &&
    Math.abs(selPos.col - endPos.col) >= 1 &&
    Math.abs(selPos.row - endPos.row) >= 1;
  if (isMultiCellSelection) {
    const sCoord = buildCellCoordString(Math.min(selPos.row, endPos.row), Math.min(selPos.col, endPos.col));
    const eCoord = buildCellCoordString(Math.max(selPos.row, endPos.row), Math.max(selPos.col, endPos.col));
    return `${sCoord}:${eCoord}`;
  }
  const bounds = computeSheetNonEmptyBounds(srcSheet);
  if (!bounds) return "A1:B2";
  const { minRow, maxRow, minCol, maxCol } = bounds;
  let contiguousEndRow = minRow;
  for (let rIdx = minRow + 1; rIdx <= maxRow; rIdx += 1) {
    let rowHasData = false;
    for (let cIdx = minCol; cIdx <= maxCol; cIdx += 1) {
      if ((srcSheet.cells[buildCellCoordString(rIdx, cIdx)] ?? "").trim() !== "") {
        rowHasData = true;
        break;
      }
    }
    if (!rowHasData) break;
    contiguousEndRow = rIdx;
  }
  while (contiguousEndRow > minRow + 1 && isLikelyAutoTotalRow(srcSheet, contiguousEndRow, minCol, maxCol)) {
    contiguousEndRow -= 1;
  }
  return `${buildCellCoordString(minRow, minCol)}:${buildCellCoordString(Math.max(minRow + 1, contiguousEndRow), maxCol)}`;
}

export function clearPreviousPivotTargetRange(targetSheet: EtWorksheetData, previousTargetRange: string | undefined): void {
  if (!previousTargetRange) return;
  const cleanRange = (previousTargetRange.includes("!") ? previousTargetRange.split("!").pop()! : previousTargetRange)
    .replace(/\$/g, "")
    .trim()
    .toUpperCase();
  const parts = cleanRange.split(":");
  const p1 = parseCellCoordString(parts[0] ?? "");
  const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
  if (!p1 || !p2) return;
  const rect: EtNormalizedRect = {
    minRow: Math.min(p1.row, p2.row),
    maxRow: Math.max(p1.row, p2.row),
    minCol: Math.min(p1.col, p2.col),
    maxCol: Math.max(p1.col, p2.col)
  };
  for (let i = rect.minRow; i <= rect.maxRow; i += 1) {
    for (let j = rect.minCol; j <= rect.maxCol; j += 1) {
      const coord = buildCellCoordString(i, j);
      delete targetSheet.cells[coord];
      delete targetSheet.styles[coord];
    }
  }
}

export function pickInitialPivotHeaderFields(
  srcSheet: EtWorksheetData | undefined,
  sourceRange: string,
  allSheetsMap?: Record<string, Record<string, string>>,
  definedNames?: Record<string, string>
): { rowField: string; valueField: string } {
  if (!srcSheet) return { rowField: "Col1", valueField: "Col2" };
  const parts = sourceRange.replace(/\$/g, "").toUpperCase().split(":");
  const p1 = parseCellCoordString(parts[0] ?? "A1") ?? { row: 1, col: 0 };
  const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "B2") ?? { row: 2, col: 1 };
  const minR = Math.min(p1.row, p2.row);
  const minC = Math.min(p1.col, p2.col);
  const maxC = Math.max(p1.col, p2.col);
  const headers: string[] = [];
  for (let j = minC; j <= maxC; j += 1) {
    const hdr = evaluateFormulaCellWithAst(buildCellCoordString(minR, j), srcSheet.cells, false, 0, allSheetsMap, definedNames).trim();
    headers.push(hdr || `Col${j + 1}`);
  }
  return {
    rowField: headers[0] ?? "Col1",
    valueField: headers[Math.min(1, Math.max(0, headers.length - 1))] ?? headers[0] ?? "Col1"
  };
}

function mapSummaryTypeToOoxmlSubtotal(summaryType: PivotSummaryType): string {
  if (summaryType === "COUNT") return "count";
  if (summaryType === "AVERAGE") return "average";
  if (summaryType === "MAX") return "max";
  if (summaryType === "MIN") return "min";
  return "sum";
}

function mapOoxmlSubtotalToSummaryType(rawAttr: string | undefined): PivotSummaryType {
  const low = (rawAttr ?? "sum").trim().toLowerCase();
  if (low === "count" || low === "countnums") return "COUNT";
  if (low === "average") return "AVERAGE";
  if (low === "max") return "MAX";
  if (low === "min") return "MIN";
  return "SUM";
}

function extractPivotSourceHeaderNames(sheet: EtWorksheetData | undefined, sourceRange: string): string[] {
  const parts = sourceRange.replace(/\$/g, "").toUpperCase().split(":");
  const p1 = parseCellCoordString(parts[0] ?? "A1") ?? { row: 1, col: 0 };
  const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "B2") ?? { row: 2, col: 1 };
  const minR = Math.min(p1.row, p2.row);
  const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
  const out: string[] = [];
  for (let j = minC; j <= maxC; j += 1) {
    const raw = (sheet?.cells[buildCellCoordString(minR, j)] ?? "").trim();
    out.push(raw && !raw.startsWith("=") ? raw : `Col${j + 1}`);
  }
  return out;
}

function buildSinglePivotCacheDefXml(pt: IEtRuntimePivotEntry, fieldNames: readonly string[]): string {
  const cacheFieldsXml = fieldNames
    .map((fName) => `<cacheField name="${escapePivotXml(fName)}" numFmtId="0"><sharedItems/></cacheField>`)
    .join("");
  const cleanRef = pt.sourceRange.replace(/\$/g, "").toUpperCase();
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<pivotCacheDefinition xmlns="${NS_SHEET_MAIN}" xmlns:r="${NS_DOC_RELS}" recordCount="0">` +
    `<cacheSource type="worksheet"><worksheetSource ref="${escapePivotXml(cleanRef)}" sheet="${escapePivotXml(pt.sourceSheetName)}"/></cacheSource>` +
    `<cacheFields count="${fieldNames.length}">${cacheFieldsXml}</cacheFields>` +
    `</pivotCacheDefinition>`
  );
}

function buildSinglePivotTableDefXml(pt: IEtExtendedPivotEntry, cacheId: number, fieldNames: readonly string[]): string {
  const rowFieldsList = pt.rowFields && pt.rowFields.length > 0 ? pt.rowFields : [pt.rowField];
  const colFieldsList = pt.colFields && pt.colFields.length > 0 ? pt.colFields : (pt.colField ? [pt.colField] : []);
  const valFieldsList = pt.valueFields && pt.valueFields.length > 0
    ? pt.valueFields
    : [{ field: pt.valueField, summaryType: pt.summaryType }];
  const allNames = Array.from(new Set([...fieldNames, ...rowFieldsList, ...colFieldsList, ...valFieldsList.map((vf) => vf.field)]));
  const idxOf = (name: string): number => Math.max(0, allNames.indexOf(name));

  const pFieldsXml = allNames.map((fName) => {
    const axisAttr = rowFieldsList.includes(fName) ? ' axis="axisRow"' : colFieldsList.includes(fName) ? ' axis="axisCol"' : "";
    const dataAttr = valFieldsList.some((vf) => vf.field === fName) ? ' dataField="1"' : "";
    return `<pivotField${axisAttr}${dataAttr} showAll="0"/>`;
  }).join("");
  const rowXml = `<rowFields count="${rowFieldsList.length}">${rowFieldsList.map((rf) => `<field x="${idxOf(rf)}"/>`).join("")}</rowFields>`;
  const colXml = colFieldsList.length > 0
    ? `<colFields count="${colFieldsList.length}">${colFieldsList.map((cf) => `<field x="${idxOf(cf)}"/>`).join("")}</colFields>`
    : "";
  const dataXml = `<dataFields count="${valFieldsList.length}">${valFieldsList.map((vf) => `<dataField name="${escapePivotXml(vf.field)}" fld="${idxOf(vf.field)}" subtotal="${mapSummaryTypeToOoxmlSubtotal(vf.summaryType)}"/>`).join("")}</dataFields>`;
  const locRef = escapePivotXml((pt.targetRange || "A1:B4").replace(/\$/g, "").toUpperCase());
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<pivotTableDefinition xmlns="${NS_SHEET_MAIN}" name="${escapePivotXml(pt.name || "PivotTable1")}" cacheId="${cacheId}" dataCaption="Values">` +
    `<location ref="${locRef}" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/>` +
    `<pivotFields count="${allNames.length}">${pFieldsXml}</pivotFields>${rowXml}${colXml}${dataXml}</pivotTableDefinition>`
  );
}

export interface PivotOoxmlExportBundle {
  zipEntries: ZipFileEntryInput[];
  contentTypeOverrides: string[];
  workbookPivotCachesXml: string;
  workbookRelNodes: string[];
  sheetExtraRelNodesByIndex: Map<number, string[]>;
}

function collectMergedPivotFieldList(pt: IEtExtendedPivotEntry, srcSheet: EtWorksheetData): string[] {
  const cacheHeaders = extractPivotSourceHeaderNames(srcSheet, pt.sourceRange);
  const rowFieldsList = pt.rowFields && pt.rowFields.length > 0 ? pt.rowFields : [pt.rowField];
  const colFieldsList = pt.colFields && pt.colFields.length > 0 ? pt.colFields : (pt.colField ? [pt.colField] : []);
  const valFieldsList = pt.valueFields && pt.valueFields.length > 0 ? pt.valueFields.map((vf) => vf.field) : [pt.valueField];
  return Array.from(new Set([...cacheHeaders, ...rowFieldsList, ...colFieldsList, ...valFieldsList]));
}

export function buildWorkbookPivotOoxmlExportBundle(
  activeSheets: readonly EtWorksheetData[],
  encoder: TextEncoder
): PivotOoxmlExportBundle {
  const zipEntries: ZipFileEntryInput[] = [];
  const contentTypeOverrides: string[] = [];
  const wbCacheNodes: string[] = [];
  const workbookRelNodes: string[] = [];
  const sheetExtraRelNodesByIndex = new Map<number, string[]>();
  let pivotSeq = 1;

  activeSheets.forEach((sheetItem, sheetIdx) => {
    const pivots = (sheetItem.runtimeObjects?.pivotTables ?? []) as IEtExtendedPivotEntry[];
    for (const pt of pivots) {
      if (!pt.sourceSheetName || pt.sourceSheetName === "#REF!") continue;
      const srcSheet = activeSheets.find((sh) => sh.sheetName === pt.sourceSheetName);
      if (!srcSheet) continue;
      const curId = pivotSeq++;
      const mergedFields = collectMergedPivotFieldList(pt, srcSheet);
      const [cachePath, tablePath] = [`xl/pivotCache/pivotCacheDefinition${curId}.xml`, `xl/pivotTables/pivotTable${curId}.xml`];
      zipEntries.push(
        { fileName: cachePath, content: encoder.encode(buildSinglePivotCacheDefXml(pt, mergedFields)) },
        { fileName: tablePath, content: encoder.encode(buildSinglePivotTableDefXml(pt, curId, mergedFields)) },
        { fileName: `xl/pivotTables/_rels/pivotTable${curId}.xml.rels`, content: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_RELS}"><Relationship Id="rId1" Type="${REL_PIVOT_CACHE_DEF}" Target="../pivotCache/pivotCacheDefinition${curId}.xml"/></Relationships>`) }
      );
      contentTypeOverrides.push(`<Override PartName="/${cachePath}" ContentType="${MIME_PIVOT_CACHE_DEF}"/>`, `<Override PartName="/${tablePath}" ContentType="${MIME_PIVOT_TABLE}"/>`);
      wbCacheNodes.push(`<pivotCache cacheId="${curId}" r:id="rIdPivotCache${curId}"/>`);
      workbookRelNodes.push(`<Relationship Id="rIdPivotCache${curId}" Type="${REL_PIVOT_CACHE_DEF}" Target="pivotCache/pivotCacheDefinition${curId}.xml"/>`);
      const relList = sheetExtraRelNodesByIndex.get(sheetIdx) ?? [];
      relList.push(`<Relationship Id="rIdPt${curId}" Type="${REL_PIVOT_TABLE}" Target="../pivotTables/pivotTable${curId}.xml"/>`);
      sheetExtraRelNodesByIndex.set(sheetIdx, relList);
    }
  });
  return { zipEntries, contentTypeOverrides, workbookPivotCachesXml: wbCacheNodes.length > 0 ? `<pivotCaches>${wbCacheNodes.join("")}</pivotCaches>` : "", workbookRelNodes, sheetExtraRelNodesByIndex };
}

interface ParsedPivotCacheMeta {
  sourceSheetName: string;
  sourceRange: string;
  fieldNames: string[];
}

function resolveZipRelativePath(basePartPath: string, relTarget: string): string {
  if (relTarget.startsWith("/")) return relTarget.replace(/^\/+/, "");
  if (relTarget.startsWith("xl/")) return relTarget;
  const dirSegs = basePartPath.split("/").slice(0, -1);
  for (const seg of relTarget.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") dirSegs.pop();
    else dirSegs.push(seg);
  }
  return dirSegs.join("/");
}

function parsePivotCacheCatalogFromFiles(
  files: Map<string, Uint8Array>,
  wbXml: string,
  wbRelsMap: Map<string, string>
): Map<string, ParsedPivotCacheMeta> {
  const byCacheIdOrPath = new Map<string, ParsedPivotCacheMeta>();
  const decodeCacheXml = (cachePath: string): ParsedPivotCacheMeta | null => {
    const bytes = files.get(cachePath);
    if (!bytes) return null;
    const xml = new TextDecoder("utf-8").decode(bytes);
    const wsSrc = xml.match(/<worksheetSource\b([^>]*)\/?>/i)?.[1] ?? "";
    const sourceSheetName = decodeXmlEntities(readXmlAttr(wsSrc, "sheet") ?? "");
    const sourceRange = decodeXmlEntities(readXmlAttr(wsSrc, "ref") ?? "A1:B2").toUpperCase();
    const fieldNames = Array.from(xml.matchAll(/<cacheField\b([^>]*?)(?:\/>|>)/gi)).map((mItem) =>
      decodeXmlEntities(readXmlAttr(mItem[1], "name") ?? "")
    );
    return { sourceSheetName, sourceRange, fieldNames };
  };

  for (const pcMatch of wbXml.matchAll(/<pivotCache\b([^>]*)\/?>/gi)) {
    const cacheId = readXmlAttr(pcMatch[1], "cacheId") ?? "";
    const rId = readXmlAttr(pcMatch[1], "r:id") ?? "";
    const targetPath = wbRelsMap.get(rId);
    if (cacheId && targetPath) {
      const parsed = decodeCacheXml(targetPath);
      if (parsed) {
        byCacheIdOrPath.set(`id:${cacheId}`, parsed);
        byCacheIdOrPath.set(`path:${targetPath}`, parsed);
      }
    }
  }
  for (const fileKey of files.keys()) {
    if (/^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/i.test(fileKey) && !byCacheIdOrPath.has(`path:${fileKey}`)) {
      const parsed = decodeCacheXml(fileKey);
      if (parsed) byCacheIdOrPath.set(`path:${fileKey}`, parsed);
    }
  }
  return byCacheIdOrPath;
}

function resolvePivotCacheMetaForTable(
  ptPath: string,
  cacheId: string,
  files: Map<string, Uint8Array>,
  cacheCatalog: Map<string, ParsedPivotCacheMeta>
): ParsedPivotCacheMeta | undefined {
  const byId = cacheCatalog.get(`id:${cacheId}`);
  if (byId) return byId;
  const baseFile = ptPath.split("/").pop() ?? "";
  const relBytes = files.get(`xl/pivotTables/_rels/${baseFile}.rels`);
  if (!relBytes) return undefined;
  const relXml = new TextDecoder("utf-8").decode(relBytes);
  for (const rMatch of relXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    if ((readXmlAttr(rMatch[1], "Type") ?? "").endsWith("/pivotCacheDefinition")) {
      const resolvedCache = resolveZipRelativePath(ptPath, readXmlAttr(rMatch[1], "Target") ?? "");
      return cacheCatalog.get(`path:${resolvedCache}`);
    }
  }
  return undefined;
}

function readAxisFieldNamesFromPtXml(ptXml: string, tag: string, fieldNames: readonly string[]): string[] {
  const inner = ptXml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] ?? "";
  return Array.from(inner.matchAll(/<field\b([^>]*)\/?>/gi))
    .map((mField) => Number.parseInt(readXmlAttr(mField[1], "x") ?? "-1", 10))
    .filter((idx) => idx >= 0 && Boolean(fieldNames[idx]))
    .map((idx) => fieldNames[idx]!);
}

function parseSingleStandardPivotTablePart(
  ptPath: string,
  files: Map<string, Uint8Array>,
  cacheCatalog: Map<string, ParsedPivotCacheMeta>,
  seqNum: number
): IEtExtendedPivotEntry | null {
  const ptBytes = files.get(ptPath);
  if (!ptBytes) return null;
  const ptXml = new TextDecoder("utf-8").decode(ptBytes);
  const defAttrs = ptXml.match(/<pivotTableDefinition\b([^>]*)>/i)?.[1] ?? "";
  const ptName = decodeXmlEntities(readXmlAttr(defAttrs, "name") ?? `PivotTable${seqNum}`);
  const cacheMeta = resolvePivotCacheMetaForTable(ptPath, readXmlAttr(defAttrs, "cacheId") ?? "", files, cacheCatalog);
  if (!cacheMeta || !cacheMeta.sourceSheetName) return null;

  const locAttrs = ptXml.match(/<location\b([^>]*)\/?>/i)?.[1] ?? "";
  const targetRange = decodeXmlEntities(readXmlAttr(locAttrs, "ref") ?? "A1:B4").toUpperCase();
  const rowFields = readAxisFieldNamesFromPtXml(ptXml, "rowFields", cacheMeta.fieldNames);
  const colFields = readAxisFieldNamesFromPtXml(ptXml, "colFields", cacheMeta.fieldNames);
  const dataInner = ptXml.match(/<dataFields\b[^>]*>([\s\S]*?)<\/dataFields>/i)?.[1] ?? "";
  const valueFields = Array.from(dataInner.matchAll(/<dataField\b([^>]*)\/?>/gi)).map((mData) => {
    const fldIdx = Number.parseInt(readXmlAttr(mData[1], "fld") ?? "0", 10);
    return {
      field: cacheMeta.fieldNames[fldIdx] ?? decodeXmlEntities(readXmlAttr(mData[1], "name") ?? "Col2"),
      summaryType: mapOoxmlSubtotalToSummaryType(readXmlAttr(mData[1], "subtotal"))
    };
  });
  const primaryRow = rowFields[0] ?? cacheMeta.fieldNames[0] ?? "Col1";
  const primaryVal = valueFields[0] ?? { field: cacheMeta.fieldNames[1] ?? primaryRow, summaryType: "SUM" as const };
  return {
    id: `imp_pt_${seqNum}`,
    name: ptName,
    sourceSheetName: cacheMeta.sourceSheetName,
    sourceRange: cacheMeta.sourceRange,
    targetRange,
    rowField: primaryRow,
    colField: colFields[0],
    valueField: primaryVal.field,
    summaryType: primaryVal.summaryType,
    ...(rowFields.length > 1 ? { rowFields } : {}),
    ...(colFields.length > 1 ? { colFields } : {}),
    ...(valueFields.length > 1 ? { valueFields } : {})
  };
}

export function restoreStandardOoxmlPivotTablesIntoSheets(
  files: Map<string, Uint8Array>,
  wbXml: string,
  wbRelsMap: Map<string, string>,
  orderedPaths: readonly string[],
  sheets: EtWorksheetData[]
): void {
  const cacheCatalog = parsePivotCacheCatalogFromFiles(files, wbXml, wbRelsMap);
  if (cacheCatalog.size === 0) return;
  let seq = 1;
  orderedPaths.forEach((sheetPath, idx) => {
    const targetSheet = sheets[idx];
    if (!targetSheet || (targetSheet.runtimeObjects?.pivotTables?.length ?? 0) > 0) return;
    const baseName = sheetPath.split("/").pop() ?? "";
    const relsBytes = files.get(`xl/worksheets/_rels/${baseName}.rels`);
    if (!relsBytes) return;
    const relsXml = new TextDecoder("utf-8").decode(relsBytes);
    for (const rMatch of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
      if (!(readXmlAttr(rMatch[1], "Type") ?? "").endsWith("/pivotTable")) continue;
      const ptTarget = resolveZipRelativePath(sheetPath, decodeXmlEntities(readXmlAttr(rMatch[1], "Target") ?? ""));
      const parsedEntry = parseSingleStandardPivotTablePart(ptTarget, files, cacheCatalog, seq);
      if (parsedEntry) {
        seq += 1;
        ensureWorksheetRuntimeObjects(targetSheet).pivotTables.push(parsedEntry);
      }
    }
  });
}

export function parseCalcPrIterativeConfigFromWorkbookXml(wbXml: string): EtWorkbookIterativeCalcConfig | undefined {
  const calcMatch = wbXml.match(/<calcPr\b([^>]*)\/?>/i);
  if (!calcMatch) return undefined;
  const attrs = calcMatch[1] ?? "";
  const iterRaw = readXmlAttr(attrs, "iterate")?.toLowerCase();
  if (iterRaw !== "1" && iterRaw !== "true") return undefined;
  const countNum = Number.parseInt(readXmlAttr(attrs, "iterateCount") ?? "100", 10);
  const deltaNum = Number.parseFloat(readXmlAttr(attrs, "iterateDelta") ?? "0.001");
  return {
    enabled: true,
    maxIterations: Number.isFinite(countNum) && countNum > 0 ? countNum : 100,
    maxChange: Number.isFinite(deltaNum) && deltaNum >= 0 ? deltaNum : 0.001
  };
}

export function buildWorkbookCalcPrXmlBlock(iterCfg?: EtWorkbookIterativeCalcConfig): string {
  if (!iterCfg?.enabled) return "";
  const maxCount = Math.max(1, Math.min(32767, Math.trunc(iterCfg.maxIterations ?? 100)));
  const maxDelta = Number.isFinite(iterCfg.maxChange) && (iterCfg.maxChange ?? 0) >= 0 ? iterCfg.maxChange! : 0.001;
  return `<calcPr iterate="1" iterateCount="${maxCount}" iterateDelta="${maxDelta}"/>`;
}
