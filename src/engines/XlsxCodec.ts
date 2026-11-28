import { t } from "../i18n";
import {
  findLastUnquotedBangIndex,
  formatScopedDefinedNameKey,
  splitScopedDefinedNameKey,
  unquoteAndUnescapeSheetName
} from "./EtSheetNameAndTableRefHelper";
import {
  buildCellCoordString,
  buildUnifiedFormulaCalcOptions,
  computeWorksheetSpillCacheCells,
  evaluateFormulaCellWithAst,
  evaluateFormulaRawValueWithAst,
  hasExternalWorkbookReference,
  isSafeLosslessNumericLiteral,
  parseCellCoordString,
  shiftFormulaReferences,
  type EtFormulaCalcOptions,
  type EtNumberFormatKind,
  type EtWorkbookIterativeCalcConfig
} from "./EtFormulaEvaluator";
import type { EtScalar } from "./EtExtendedFunctions";
import {
  buildWorkbookCalcPrXmlBlock,
  buildWorkbookPivotOoxmlExportBundle,
  parseCalcPrIterativeConfigFromWorkbookXml,
  restoreStandardOoxmlPivotTablesIntoSheets
} from "./EtPivotOoxmlCodec";
import { EtSharedStringsCodec } from "./EtSharedStringsCodec";
import {
  buildOoxmlDefinedPrintAreaFormula,
  buildOoxmlDefinedPrintTitlesFormula,
  ensureSheetPrintSetup,
  normalizePrintAreaRef,
  parsePrintTitleRowsRange
} from "./EtPrintAndVectorPdfEngine";
import type {
  EtCellStyle,
  EtMergeSpan,
  EtSpreadsheetState,
  EtWorkbookProtectionMeta,
  EtWorksheetData
} from "./EtSpreadsheetCanvas";
import type { EtSheetProtectionMeta } from "./EtSheetProtectionEngine";
import {
  buildAutoFilterXml,
  buildWorkbookStylesXml,
  buildWorksheetPrintXmlBlocks,
  classifyImportedHiddenRows,
  decodeXmlEntities,
  formatImportedNumericOrDateCell,
  normalizeHexRgb,
  parseAutoFilterFromXml,
  parseWorkbookStylesXml,
  parseWorksheetPrintXmlIntoSheet,
  readXmlAttr,
  resolveExportCellEffectiveStyle,
  restoreSheetMetadataFromExtXml,
  rgbAttrToCssHex,
  serializeSheetMetadataExtXml,
  type ParsedStylesCatalog
} from "./EtXlsxStyleAndMetaHelper";
import {
  buildConditionalFormattingXmlBlocks,
  buildDataValidationsXmlBlock,
  createXlsxDxfBuilder,
  parseStandardValidationsAndCfIntoSheet
} from "./EtXlsxValidationAndCfCodec";
import { rewriteFormulaSheetReferences } from "./EtWorksheetActions";
import { parseExternalLinkXml, type ExternalWorkbookLink } from "./EtFrontierAnalyticsAndSolverEngine";
import { sanitizeWorkbookSheetNamesForExport, sanitizeXml10Text } from "./Xml10Sanitizer";
import { decodeZipArchive, encodeZipStoreArchive, type ZipFileEntryInput } from "./ZipArchiveCodec";

const PKG_BASE = "http://schemas.openxmlformats.org";
const NS_CONTENT_TYPES = `${PKG_BASE}/package/2006/content-types`;
const NS_PKG_RELS = `${PKG_BASE}/package/2006/relationships`;
const NS_OFFICE_DOC = `${PKG_BASE}/officeDocument/2006/relationships/officeDocument`;
const NS_WS_REL = `${PKG_BASE}/officeDocument/2006/relationships/worksheet`;
const NS_STYLES_REL = `${PKG_BASE}/officeDocument/2006/relationships/styles`;
const NS_SST_REL = `${PKG_BASE}/officeDocument/2006/relationships/sharedStrings`;
const NS_HLINK_REL = `${PKG_BASE}/officeDocument/2006/relationships/hyperlink`;
const NS_COMMENTS_REL = `${PKG_BASE}/officeDocument/2006/relationships/comments`;
const NS_VML_DRAWING_REL = `${PKG_BASE}/officeDocument/2006/relationships/vmlDrawing`;
const NS_SHEET_MAIN = `${PKG_BASE}/spreadsheetml/2006/main`;
const NS_DOC_RELS = `${PKG_BASE}/officeDocument/2006/relationships`;
const MIME_WB_MAIN = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const MIME_WS_XML = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const MIME_STYLES_XML = "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml";
const MIME_SST_XML = "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml";
const MIME_COMMENTS_XML = "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml";
const MIME_VML_DRAWING = "application/vnd.openxmlformats-officedocument.vmlDrawing";

function escapeXmlText(raw: string): string {
  return sanitizeXml10Text(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const DYNAMIC_ARRAY_FORMULA_RE = /\b(?:FILTER|UNIQUE|SORT|SORTBY|SEQUENCE|RANDARRAY|XMATCH|XLOOKUP|TOCOL|TOROW|VSTACK|HSTACK|CHOOSECOLS|CHOOSEROWS|TAKE|DROP|EXPAND|TEXTSPLIT)\s*\(/i;
const MIME_SHEET_METADATA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml";
const NS_SHEET_METADATA_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata";

function buildDynamicArrayMetadataXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<metadata xmlns="${NS_SHEET_MAIN}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">` +
    `<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>` +
    `<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{BDBED569-4797-4DF1-A0F4-644CD9F7467C}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>` +
    `<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>` +
    `</metadata>`
  );
}

function hasAnyDynamicArrayFormulaInSheets(sheets: readonly EtWorksheetData[]): boolean {
  for (const sheet of sheets) {
    for (const rawVal of Object.values(sheet.cells)) {
      if (rawVal.trim().startsWith("=") && DYNAMIC_ARRAY_FORMULA_RE.test(rawVal)) return true;
    }
  }
  return false;
}

function isExportableNumericLiteral(trimmed: string): boolean {
  return isSafeLosslessNumericLiteral(trimmed);
}

function restoreImportedStringCellValue(text: string, hasQuotePrefix = false): string {
  if (text === "") return hasQuotePrefix ? "'" : "";
  return hasQuotePrefix || text.trimStart().startsWith("=") ? `'${text}` : text;
}

function serializeSingleCellXml(
  coord: string,
  rawVal: string | undefined,
  styleIdx: number,
  sst: EtSharedStringsCodec,
  sheetCells: Record<string, string>,
  allSheetsMap: Record<string, Record<string, string>>,
  definedNames?: Record<string, string>,
  calcOptions?: EtFormulaCalcOptions,
  externalFormulaCache?: Readonly<Record<string, string>>,
  externalFormulaStrCoords?: Readonly<Record<string, boolean>>
): string {
  const sAttr = styleIdx > 0 ? ` s="${styleIdx}"` : "";
  if (rawVal === undefined || rawVal === "") {
    return styleIdx > 0 ? `<c r="${coord}"${sAttr}/>` : "";
  }
  if (rawVal.startsWith("'")) {
    const sstIdx = sst.addString(rawVal.slice(1));
    return `<c r="${coord}" t="s"${sAttr}><v>${sstIdx}</v></c>`;
  }
  const trimmed = rawVal.trim();
  if (trimmed.startsWith("=")) {
    const isExtRef = hasExternalWorkbookReference(trimmed);
    const extCached = isExtRef ? externalFormulaCache?.[coord] : undefined;
    const isForcedExtStr = Boolean(isExtRef && externalFormulaStrCoords?.[coord]);
    const cachedVal = extCached ?? evaluateFormulaCellWithAst(coord, sheetCells, false, 0, allSheetsMap, definedNames, calcOptions);
    const fXml = `<f>${escapeXmlText(trimmed.slice(1))}</f>`;
    if (isForcedExtStr) return `<c r="${coord}"${sAttr} t="str">${fXml}<v>${escapeXmlText(cachedVal)}</v></c>`;
    if (cachedVal.startsWith("#")) return `<c r="${coord}"${sAttr} t="e">${fXml}<v>${escapeXmlText(cachedVal)}</v></c>`;
    if (cachedVal === "TRUE" || cachedVal === "FALSE") return `<c r="${coord}"${sAttr} t="b">${fXml}<v>${cachedVal === "TRUE" ? "1" : "0"}</v></c>`;
    if (isExportableNumericLiteral(cachedVal)) {
      return `<c r="${coord}"${sAttr}>${fXml}<v>${cachedVal}</v></c>`;
    }
    return `<c r="${coord}"${sAttr} t="str">${fXml}<v>${escapeXmlText(cachedVal)}</v></c>`;
  }
  if (trimmed === "TRUE" || trimmed === "FALSE") {
    return `<c r="${coord}"${sAttr} t="b"><v>${trimmed === "TRUE" ? "1" : "0"}</v></c>`;
  }
  if (isExportableNumericLiteral(trimmed)) {
    return `<c r="${coord}"${sAttr}><v>${trimmed}</v></c>`;
  }
  const sstIdx = sst.addString(rawVal);
  return `<c r="${coord}"${sAttr} t="s"><v>${sstIdx}</v></c>`;
}

function buildMergeCellsXmlBlock(merges: Record<string, EtMergeSpan> | undefined): string {
  if (!merges) return "";
  const items: string[] = [];
  for (const [topLeft, span] of Object.entries(merges)) {
    const pos = parseCellCoordString(topLeft);
    if (!pos) continue;
    const bottomRight = buildCellCoordString(pos.row + span.rowSpan - 1, pos.col + span.colSpan - 1);
    items.push(`<mergeCell ref="${topLeft}:${bottomRight}"/>`);
  }
  return items.length > 0 ? `<mergeCells count="${items.length}">${items.join("")}</mergeCells>` : "";
}

function buildColsXmlBlock(sheet: EtWorksheetData): string {
  const colIndices = new Set<number>([
    ...Object.keys(sheet.colWidths ?? {}).map(Number),
    ...Object.keys(sheet.hiddenCols ?? {}).map(Number)
  ]);
  const items: string[] = [];
  for (const colIdx of Array.from(colIndices).sort((left, right) => left - right)) {
    if (colIdx < 0) continue;
    const colOne = colIdx + 1;
    const pxWidth = sheet.colWidths?.[colIdx] ?? 96;
    const charWidth = Number((pxWidth / 8).toFixed(2));
    const hiddenAttr = sheet.hiddenCols?.[colIdx] ? ' hidden="1"' : "";
    items.push(`<col min="${colOne}" max="${colOne}" width="${charWidth}" customWidth="1"${hiddenAttr}/>`);
  }
  return items.length > 0 ? `<cols>${items.join("")}</cols>` : "";
}

function buildSheetViewsFreezeBlock(sheet: EtWorksheetData): string {
  const mode = sheet.freezeMode;
  const fRows = sheet.frozenRows ?? (mode === "topRow" || mode === "both" ? 1 : 0);
  const fCols = sheet.frozenCols ?? (mode === "firstCol" || mode === "both" ? 1 : 0);
  if (fRows <= 0 && fCols <= 0) return "";
  const topLeft = buildCellCoordString(fRows + 1, fCols);
  const activePane = fRows > 0 && fCols > 0 ? "bottomRight" : fRows > 0 ? "bottomLeft" : "topRight";
  return `<sheetViews><sheetView workbookViewId="0"><pane xSplit="${fCols}" ySplit="${fRows}" topLeftCell="${topLeft}" activePane="${activePane}" state="frozen"/></sheetView></sheetViews>`;
}

function serializeSpillCachedCellXml(
  coord: string,
  spillVal: EtScalar,
  styleIdx: number,
  sst: EtSharedStringsCodec
): string {
  const sAttr = styleIdx > 0 ? ` s="${styleIdx}"` : "";
  if (typeof spillVal === "boolean") {
    return `<c r="${coord}"${sAttr} t="b"><v>${spillVal ? "1" : "0"}</v></c>`;
  }
  if (typeof spillVal === "number") {
    if (!Number.isFinite(spillVal)) return `<c r="${coord}"${sAttr} t="e"><v>#VALUE!</v></c>`;
    const numText = Number.isInteger(spillVal) ? String(spillVal) : String(Number(spillVal.toPrecision(15)));
    return `<c r="${coord}"${sAttr}><v>${numText}</v></c>`;
  }
  if (spillVal === "") return styleIdx > 0 ? `<c r="${coord}"${sAttr}/>` : "";
  if (spillVal.startsWith("#")) {
    return `<c r="${coord}"${sAttr} t="e"><v>${escapeXmlText(spillVal)}</v></c>`;
  }
  const sstIdx = sst.addString(spillVal);
  return `<c r="${coord}"${sAttr} t="s"><v>${sstIdx}</v></c>`;
}

function buildCommentsVmlDrawingXml(commentCoords: readonly string[], sheetNum: number): string {
  const shapeNodes: string[] = [];
  commentCoords.forEach((coord, idx) => {
    const pos = parseCellCoordString(coord);
    if (!pos) return;
    const zeroRow = Math.max(0, pos.row - 1);
    const zeroCol = Math.max(0, pos.col);
    const shapeId = `_x0000_s${sheetNum * 1024 + idx + 1}`;
    const anchorSpec = `${zeroCol + 1}, 15, ${Math.max(0, zeroRow - 1)}, 10, ${zeroCol + 3}, 15, ${zeroRow + 3}, 4`;
    shapeNodes.push(
      `<v:shape id="${shapeId}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:${idx + 1};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:textbox/><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${anchorSpec}</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${zeroRow}</x:Row><x:Column>${zeroCol}</x:Column></x:ClientData></v:shape>`
    );
  });
  const shapeTypeXml =
    `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${sheetNum}"/></o:shapelayout>` +
    `<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>`;
  return `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">${shapeTypeXml}${shapeNodes.join("")}</xml>`;
}

export function isAllowedImportedXlsxHyperlink(rawTarget: string): boolean {
  const trimmed = rawTarget.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  const collapsed = trimmed.replace(/\s+/g, "");
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(collapsed)) return false;
  if (trimmed.startsWith("#")) return trimmed.length > 1;
  if (/^https?:\/\/\S+/i.test(trimmed)) return true;
  if (/^(?:mailto:|tel:)\S+/i.test(trimmed)) return true;
  if (trimmed.includes(":")) {
    return /^(?:(?:'(?:''|[^'])+'|[A-Za-z0-9_.\u4e00-\u9fa5]+)!)?\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+$/.test(trimmed);
  }
  if (trimmed.startsWith("/")) return false;
  return /^(?:(?:'(?:''|[^'])+'|[A-Za-z0-9_.\u4e00-\u9fa5]+)!)?\$?[A-Za-z0-9_.\u4e00-\u9fa5]+$/.test(trimmed);
}

function buildHyperlinksAndCommentsParts(
  sheet: EtWorksheetData,
  sheetNum: number,
  extraRelNodes?: readonly string[]
): {
  hlinksXml: string;
  legacyDrawingXml: string;
  sheetRelsXml?: string;
  commentsXml?: string;
  vmlDrawingXml?: string;
} {
  const relItems: string[] = [...(extraRelNodes ?? [])];
  const hlinkNodes: string[] = [];
  let hSeq = 1;
  for (const [coord, url] of Object.entries(sheet.hyperlinks ?? {})) {
    if (!url || !isAllowedImportedXlsxHyperlink(url)) continue;
    if (url.startsWith("#")) {
      hlinkNodes.push(`<hyperlink ref="${coord}" location="${escapeXmlText(url.slice(1))}"/>`);
    } else {
      const rId = `rIdHl${hSeq}`;
      hSeq += 1;
      hlinkNodes.push(`<hyperlink ref="${coord}" r:id="${rId}"/>`);
      relItems.push(`<Relationship Id="${rId}" Type="${NS_HLINK_REL}" Target="${escapeXmlText(url)}" TargetMode="External"/>`);
    }
  }
  const commentEntries = Object.entries(sheet.comments ?? {}).filter(([, txt]) => Boolean(txt));
  let commentsXml: string | undefined;
  let vmlDrawingXml: string | undefined;
  let legacyDrawingXml = "";
  if (commentEntries.length > 0) {
    relItems.push(`<Relationship Id="rIdCmt1" Type="${NS_COMMENTS_REL}" Target="../comments${sheetNum}.xml"/>`);
    relItems.push(`<Relationship Id="rIdVml1" Type="${NS_VML_DRAWING_REL}" Target="../drawings/vmlDrawing${sheetNum}.vml"/>`);
    const cNodes = commentEntries.map(([coord, txt]) => `<comment ref="${coord}" authorId="0"><text><r><t xml:space="preserve">${escapeXmlText(txt)}</t></r></text></comment>`).join("");
    commentsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="${NS_SHEET_MAIN}"><authors><author>Web Office</author></authors><commentList>${cNodes}</commentList></comments>`;
    vmlDrawingXml = buildCommentsVmlDrawingXml(commentEntries.map(([coord]) => coord), sheetNum);
    legacyDrawingXml = `<legacyDrawing r:id="rIdVml1"/>`;
  }
  const hlinksXml = hlinkNodes.length > 0 ? `<hyperlinks>${hlinkNodes.join("")}</hyperlinks>` : "";
  const sheetRelsXml = relItems.length > 0 ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_RELS}">${relItems.join("")}</Relationships>` : undefined;
  return { hlinksXml, legacyDrawingXml, sheetRelsXml, commentsXml, vmlDrawingXml };
}

function formatSheetDataRowsFromMap(
  rowsMap: Map<number, Array<{ col: number; xml: string }>>,
  sheet: EtWorksheetData
): string {
  for (const rKey of [...Object.keys(sheet.rowHeights ?? {}), ...Object.keys(sheet.hiddenRows ?? {}), ...Object.keys(sheet.filterHiddenRows ?? {})]) {
    const rNum = Number(rKey);
    if (rNum >= 1 && !rowsMap.has(rNum)) rowsMap.set(rNum, []);
  }
  return Array.from(rowsMap.keys())
    .sort((leftRow, rightRow) => leftRow - rightRow)
    .map((rowNum) => {
      const cells = (rowsMap.get(rowNum) ?? []).sort((leftCell, rightCell) => leftCell.col - rightCell.col);
      const htPx = sheet.rowHeights?.[rowNum];
      const htAttr = htPx ? ` ht="${Number((htPx * 0.75).toFixed(2))}" customHeight="1"` : "";
      const hidAttr = sheet.hiddenRows?.[rowNum] || sheet.filterHiddenRows?.[rowNum] ? ' hidden="1"' : "";
      return `<row r="${rowNum}"${htAttr}${hidAttr}>${cells.map((item) => item.xml).join("")}</row>`;
    })
    .join("");
}

function buildSheetDataRowsXml(
  sheet: EtWorksheetData,
  sst: EtSharedStringsCodec,
  getStyleXfIndex: (style?: EtCellStyle) => number,
  allSheetsMap: Record<string, Record<string, string>>,
  activeSheets: readonly EtWorksheetData[],
  definedNames?: Record<string, string>,
  iterativeCalc?: EtWorkbookIterativeCalcConfig
): string {
  const calcOpts = buildUnifiedFormulaCalcOptions(sheet, activeSheets, { iterativeCalc });
  const spillCacheMap = computeWorksheetSpillCacheCells(sheet.cells, allSheetsMap, definedNames, calcOpts);
  const allCoords = new Set<string>([...Object.keys(sheet.cells), ...Object.keys(sheet.styles ?? {}), ...Object.keys(spillCacheMap)]);
  const rowsMap = new Map<number, Array<{ col: number; xml: string }>>();
  for (const coord of allCoords) {
    const pos = parseCellCoordString(coord);
    if (!pos) continue;
    const rawVal = sheet.cells[coord];
    const xfIndex = getStyleXfIndex(resolveExportCellEffectiveStyle(rawVal, sheet.styles?.[coord]));
    const cellXml = (rawVal === undefined || rawVal === "") && spillCacheMap[coord] !== undefined
      ? serializeSpillCachedCellXml(coord, spillCacheMap[coord], xfIndex, sst)
      : serializeSingleCellXml(coord, rawVal, xfIndex, sst, sheet.cells, allSheetsMap, definedNames, calcOpts, sheet.externalFormulaCache, sheet.externalFormulaStrCoords);
    if (!cellXml) continue;
    const list = rowsMap.get(pos.row) ?? [];
    list.push({ col: pos.col, xml: cellXml });
    rowsMap.set(pos.row, list);
  }
  return formatSheetDataRowsFromMap(rowsMap, sheet);
}

function buildSheetProtectionXmlBlock(sheet: EtWorksheetData): string {
  if (!sheet.isProtected) return "";
  const meta = sheet.sheetProtection;
  const attrs: string[] = [];
  if (meta?.algorithmName) attrs.push(`algorithmName="${escapeXmlText(meta.algorithmName)}"`);
  if (meta?.hashValue) attrs.push(`hashValue="${escapeXmlText(meta.hashValue)}"`);
  if (meta?.saltValue) attrs.push(`saltValue="${escapeXmlText(meta.saltValue)}"`);
  if (meta?.spinCount !== undefined && Number.isFinite(meta.spinCount)) {
    attrs.push(`spinCount="${Math.max(0, Math.trunc(meta.spinCount))}"`);
  }
  if (meta?.password) attrs.push(`password="${escapeXmlText(meta.password)}"`);
  attrs.push('sheet="1"', 'objects="1"', 'scenarios="1"');
  return `<sheetProtection ${attrs.join(" ")}/>`;
}

function buildWorksheetXmlString(
  sheet: EtWorksheetData,
  sst: EtSharedStringsCodec,
  getStyleXfIndex: (style?: EtCellStyle) => number,
  allSheetsMap: Record<string, Record<string, string>>,
  activeSheets: readonly EtWorksheetData[],
  hlinksXml: string,
  legacyDrawingXml: string,
  registerDxf: (bgHex: string, textHex?: string) => number,
  definedNames?: Record<string, string>,
  iterativeCalc?: EtWorkbookIterativeCalcConfig
): string {
  const rowXmlJoined = buildSheetDataRowsXml(sheet, sst, getStyleXfIndex, allSheetsMap, activeSheets, definedNames, iterativeCalc);
  const tabRgb = normalizeHexRgb(sheet.tabColor);
  const sheetPrBlock = tabRgb ? `<sheetPr><tabColor rgb="${tabRgb}"/></sheetPr>` : "";
  const viewsBlock = buildSheetViewsFreezeBlock(sheet);
  const colsBlock = buildColsXmlBlock(sheet);
  const autoFilterBlock = buildAutoFilterXml(sheet, allSheetsMap, definedNames);
  const mergeBlock = buildMergeCellsXmlBlock(sheet.merges);
  const protBlock = buildSheetProtectionXmlBlock(sheet);
  const cfBlock = buildConditionalFormattingXmlBlocks(sheet, registerDxf);
  const dvBlock = buildDataValidationsXmlBlock(sheet);
  const printBlock = buildWorksheetPrintXmlBlocks(sheet);
  const extBlock = serializeSheetMetadataExtXml(sheet);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${NS_SHEET_MAIN}" xmlns:r="${NS_DOC_RELS}">${sheetPrBlock}${viewsBlock}${colsBlock}<sheetData>${rowXmlJoined}</sheetData>${protBlock}${autoFilterBlock}${mergeBlock}${cfBlock}${dvBlock}${hlinksXml}${printBlock}${legacyDrawingXml}${extBlock}</worksheet>`;
}

function appendAllWorksheetZipEntries(
  activeSheets: EtWorksheetData[],
  sst: EtSharedStringsCodec,
  encoder: TextEncoder,
  allSheetsMap: Record<string, Record<string, string>>,
  getStyleXfIndex: (style?: EtCellStyle) => number,
  registerDxf: (bgHex: string, textHex?: string) => number,
  overrides: string[],
  wbSheetNodes: string[],
  wbRelNodes: string[],
  sheetExtraRelNodesByIndex: ReadonlyMap<number, readonly string[]>,
  definedNames?: Record<string, string>,
  iterativeCalc?: EtWorkbookIterativeCalcConfig
): { entries: ZipFileEntryInput[]; hasVmlDrawing: boolean } {
  const entries: ZipFileEntryInput[] = [];
  let hasVmlDrawing = false;
  activeSheets.forEach((sheetItem, idx) => {
    const sheetNum = idx + 1;
    const safeName = escapeXmlText(sheetItem.sheetName || t("et.sheets.newSheetDefaultName", { index: sheetNum }));
    const hiddenAttr = sheetItem.sheetVisibility === "veryHidden"
      ? ' state="veryHidden"'
      : sheetItem.isHidden
        ? ' state="hidden"'
        : "";
    overrides.push(`<Override PartName="/xl/worksheets/sheet${sheetNum}.xml" ContentType="${MIME_WS_XML}"/>`);
    wbSheetNodes.push(`<sheet name="${safeName}" sheetId="${sheetNum}"${hiddenAttr} r:id="rId${sheetNum}"/>`);
    wbRelNodes.push(`<Relationship Id="rId${sheetNum}" Type="${NS_WS_REL}" Target="worksheets/sheet${sheetNum}.xml"/>`);
    const parts = buildHyperlinksAndCommentsParts(sheetItem, sheetNum, sheetExtraRelNodesByIndex.get(idx));
    entries.push({
      fileName: `xl/worksheets/sheet${sheetNum}.xml`,
      content: encoder.encode(buildWorksheetXmlString(sheetItem, sst, getStyleXfIndex, allSheetsMap, activeSheets, parts.hlinksXml, parts.legacyDrawingXml, registerDxf, definedNames, iterativeCalc))
    });
    if (parts.sheetRelsXml) entries.push({ fileName: `xl/worksheets/_rels/sheet${sheetNum}.xml.rels`, content: encoder.encode(parts.sheetRelsXml) });
    if (parts.commentsXml) {
      overrides.push(`<Override PartName="/xl/comments${sheetNum}.xml" ContentType="${MIME_COMMENTS_XML}"/>`);
      entries.push({ fileName: `xl/comments${sheetNum}.xml`, content: encoder.encode(parts.commentsXml) });
    }
    if (parts.vmlDrawingXml) {
      hasVmlDrawing = true;
      entries.push({ fileName: `xl/drawings/vmlDrawing${sheetNum}.vml`, content: encoder.encode(parts.vmlDrawingXml) });
    }
  });
  return { entries, hasVmlDrawing };
}

function collectPrintDefinedNameNodes(activeSheets: readonly EtWorksheetData[]): string[] {
  const printNodes: string[] = [];
  activeSheets.forEach((sheetItem, idx) => {
    const sheetTitle = sheetItem.sheetName || t("et.sheets.newSheetDefaultName", { index: idx + 1 });
    const areaExpr = buildOoxmlDefinedPrintAreaFormula(sheetTitle, sheetItem.printSetup?.printArea);
    if (areaExpr) {
      printNodes.push(`<definedName name="_xlnm.Print_Area" localSheetId="${idx}">${escapeXmlText(areaExpr)}</definedName>`);
    }
    const titleExpr = buildOoxmlDefinedPrintTitlesFormula(sheetTitle, sheetItem.printSetup?.printTitleRows);
    if (titleExpr) {
      printNodes.push(`<definedName name="_xlnm.Print_Titles" localSheetId="${idx}">${escapeXmlText(titleExpr)}</definedName>`);
    }
  });
  return printNodes;
}

function buildDefinedNamesXmlBlock(
  definedNames: Record<string, string> | undefined,
  activeSheets: readonly EtWorksheetData[]
): string {
  const dnEntries = Object.entries(definedNames ?? {}).filter(([dnKey, dnVal]) => Boolean(dnKey && dnVal));
  const userNodes = dnEntries.map(([rawKey, rawExpr]) => {
    const parsedKey = splitScopedDefinedNameKey(rawKey);
    if (parsedKey.scopeSheetName && parsedKey.bareName) {
      const scopeLower = parsedKey.scopeSheetName.toLowerCase();
      const localIdx = activeSheets.findIndex((sh) => sh.sheetName.toLowerCase() === scopeLower);
      if (localIdx >= 0) {
        return `<definedName name="${escapeXmlText(parsedKey.bareName)}" localSheetId="${localIdx}">${escapeXmlText(rawExpr.replace(/^=/, ""))}</definedName>`;
      }
    }
    return `<definedName name="${escapeXmlText(rawKey)}">${escapeXmlText(rawExpr.replace(/^=/, ""))}</definedName>`;
  });
  const allNodes = [...userNodes, ...collectPrintDefinedNameNodes(activeSheets)];
  return allNodes.length > 0 ? `<definedNames>${allNodes.join("")}</definedNames>` : "";
}

interface SheetNameRenamePair {
  fromName: string;
  toName: string;
}

function applySheetRenamePairsToExpr(rawExpr: string, renamePairs: readonly SheetNameRenamePair[]): string {
  if (renamePairs.length === 0) return rawExpr;
  const hasLeadingEq = rawExpr.startsWith("=");
  let exprBody = hasLeadingEq ? rawExpr.slice(1) : rawExpr;
  for (const pair of renamePairs) {
    exprBody = rewriteFormulaSheetReferences(exprBody, pair.fromName, pair.toName);
  }
  return hasLeadingEq ? `=${exprBody}` : exprBody;
}

function remapDefinedNamesForExport(
  definedNames: Record<string, string> | undefined,
  rawNames: readonly string[],
  safeNames: readonly string[],
  renamePairs: readonly SheetNameRenamePair[]
): Record<string, string> | undefined {
  if (!definedNames) return undefined;
  const mapped: Record<string, string> = {};
  for (const [rawKey, rawExpr] of Object.entries(definedNames)) {
    if (!rawKey || !rawExpr) continue;
    let nextKey = rawKey;
    const parsedKey = splitScopedDefinedNameKey(rawKey);
    if (parsedKey.scopeSheetName && parsedKey.bareName) {
      const scopeLower = parsedKey.scopeSheetName.toLowerCase();
      const rawIdx = rawNames.findIndex((item) => item.toLowerCase() === scopeLower);
      const safeIdx = rawIdx >= 0 ? rawIdx : safeNames.findIndex((item) => item.toLowerCase() === scopeLower);
      if (safeIdx >= 0) {
        nextKey = formatScopedDefinedNameKey(safeNames[safeIdx]!, parsedKey.bareName);
      }
    }
    mapped[nextKey] = applySheetRenamePairsToExpr(rawExpr, renamePairs);
  }
  return mapped;
}

function sanitizeRuntimeObjectsSheetNames(
  runtime: EtWorksheetData["runtimeObjects"],
  renamePairs: readonly SheetNameRenamePair[]
): EtWorksheetData["runtimeObjects"] {
  if (!runtime || renamePairs.length === 0) return runtime;
  const cloned = JSON.parse(JSON.stringify(runtime)) as NonNullable<EtWorksheetData["runtimeObjects"]>;
  for (const pt of cloned.pivotTables ?? []) {
    const matchedPair = renamePairs.find((pair) => pair.fromName.trim().toLowerCase() === pt.sourceSheetName.trim().toLowerCase());
    if (matchedPair) pt.sourceSheetName = matchedPair.toName;
  }
  for (const cf of cloned.conditionalRules ?? []) {
    if (cf.formulaExpr?.startsWith("=")) cf.formulaExpr = applySheetRenamePairsToExpr(cf.formulaExpr, renamePairs);
  }
  for (const dv of Object.values(cloned.validationRules ?? {})) {
    if (dv.formula1?.startsWith("=")) dv.formula1 = applySheetRenamePairsToExpr(dv.formula1, renamePairs);
    if (dv.formula2?.startsWith("=")) dv.formula2 = applySheetRenamePairsToExpr(dv.formula2, renamePairs);
  }
  for (const vr of cloned.validationRanges ?? []) {
    if (vr.rule.formula1?.startsWith("=")) vr.rule.formula1 = applySheetRenamePairsToExpr(vr.rule.formula1, renamePairs);
    if (vr.rule.formula2?.startsWith("=")) vr.rule.formula2 = applySheetRenamePairsToExpr(vr.rule.formula2, renamePairs);
  }
  return cloned;
}
function prepareSanitizedExportWorkbook(
  sheets: EtWorksheetData[],
  definedNames?: Record<string, string>
): {
  activeSheets: EtWorksheetData[];
  allSheetsMap: Record<string, Record<string, string>>;
  exportDefinedNames?: Record<string, string>;
} {
  const defaultSheetName = t("et.sheets.newSheetDefaultName", { index: 1 });
  const baseSheets: EtWorksheetData[] = sheets.length > 0 ? sheets : [{ sheetName: defaultSheetName, cells: {}, styles: {} }];
  const rawNames = baseSheets.map((sheetItem, idx) => sheetItem.sheetName || t("et.sheets.newSheetDefaultName", { index: idx + 1 }));
  const safeNames = sanitizeWorkbookSheetNamesForExport(rawNames);
  const lowerCounts = new Map<string, number>();
  for (const rawItem of rawNames) {
    const keyLower = rawItem.trim().toLowerCase();
    lowerCounts.set(keyLower, (lowerCounts.get(keyLower) ?? 0) + 1);
  }
  const renamePairs: SheetNameRenamePair[] = [];
  rawNames.forEach((rawItem, idx) => {
    const safeItem = safeNames[idx]!;
    if (rawItem.trim() && rawItem !== safeItem && (lowerCounts.get(rawItem.trim().toLowerCase()) ?? 0) === 1) {
      renamePairs.push({ fromName: rawItem, toName: safeItem });
    }
  });
  const activeSheets = baseSheets.map((sheetItem, idx) => {
    const nextCells: Record<string, string> = {};
    for (const [coord, cellVal] of Object.entries(sheetItem.cells)) {
      nextCells[coord] = cellVal.startsWith("=") ? applySheetRenamePairsToExpr(cellVal, renamePairs) : cellVal;
    }
    const nextRuntime = sanitizeRuntimeObjectsSheetNames(sheetItem.runtimeObjects, renamePairs);
    return { ...sheetItem, sheetName: safeNames[idx]!, cells: nextCells, ...(nextRuntime ? { runtimeObjects: nextRuntime } : {}) };
  });
  const allSheetsMap: Record<string, Record<string, string>> = {};
  activeSheets.forEach((sheetItem, idx) => {
    const rawOrigin = rawNames[idx];
    if (rawOrigin && !allSheetsMap[rawOrigin]) allSheetsMap[rawOrigin] = sheetItem.cells;
    allSheetsMap[sheetItem.sheetName] = sheetItem.cells;
  });
  return {
    activeSheets,
    allSheetsMap,
    exportDefinedNames: remapDefinedNamesForExport(definedNames, rawNames, safeNames, renamePairs)
  };
}

export interface XlsxWorkbookExportOptions {
  isBookProtected?: boolean;
  workbookProtection?: EtWorkbookProtectionMeta;
  iterativeCalc?: EtWorkbookIterativeCalcConfig;
}

export type ExportEtXlsxOptions = XlsxWorkbookExportOptions;

function buildWorkbookProtectionXmlBlock(
  activeSheets: readonly EtWorksheetData[],
  options?: XlsxWorkbookExportOptions
): string {
  const sheetMeta = activeSheets.find((sh) => sh.workbookProtection !== undefined)?.workbookProtection;
  const meta = options?.workbookProtection ?? (options?.isBookProtected === false ? undefined : sheetMeta);
  const isBookLocked = options?.isBookProtected ?? Boolean(meta?.lockStructure ?? activeSheets.some((sh) => Boolean(sh.isWorkbookStructureProtected)));
  if (!meta && !isBookLocked) return "";
  const attrs: string[] = [];
  const lockStructVal = meta?.lockStructure ?? isBookLocked;
  if (lockStructVal) attrs.push('lockStructure="1"');
  else if (meta?.lockStructure === false) attrs.push('lockStructure="0"');
  if (meta?.lockWindows !== undefined) attrs.push(`lockWindows="${meta.lockWindows ? "1" : "0"}"`);
  if (meta?.lockRevision !== undefined) attrs.push(`lockRevision="${meta.lockRevision ? "1" : "0"}"`);
  if (meta?.workbookPassword) attrs.push(`workbookPassword="${escapeXmlText(meta.workbookPassword)}"`);
  if (meta?.revisionsPassword) attrs.push(`revisionsPassword="${escapeXmlText(meta.revisionsPassword)}"`);
  if (meta?.workbookAlgorithmName) attrs.push(`workbookAlgorithmName="${escapeXmlText(meta.workbookAlgorithmName)}"`);
  if (meta?.workbookHashValue) attrs.push(`workbookHashValue="${escapeXmlText(meta.workbookHashValue)}"`);
  if (meta?.workbookSaltValue) attrs.push(`workbookSaltValue="${escapeXmlText(meta.workbookSaltValue)}"`);
  if (meta?.workbookSpinCount !== undefined && Number.isFinite(meta.workbookSpinCount)) {
    attrs.push(`workbookSpinCount="${Math.max(0, Math.trunc(meta.workbookSpinCount))}"`);
  }
  if (meta?.revisionsAlgorithmName) attrs.push(`revisionsAlgorithmName="${escapeXmlText(meta.revisionsAlgorithmName)}"`);
  if (meta?.revisionsHashValue) attrs.push(`revisionsHashValue="${escapeXmlText(meta.revisionsHashValue)}"`);
  if (meta?.revisionsSaltValue) attrs.push(`revisionsSaltValue="${escapeXmlText(meta.revisionsSaltValue)}"`);
  if (meta?.revisionsSpinCount !== undefined && Number.isFinite(meta.revisionsSpinCount)) {
    attrs.push(`revisionsSpinCount="${Math.max(0, Math.trunc(meta.revisionsSpinCount))}"`);
  }
  return attrs.length > 0 ? `<workbookProtection ${attrs.join(" ")}/>` : "";
}

export function exportEtSheetsToXlsxBytes(
  sheets: EtWorksheetData[],
  definedNames?: Record<string, string>,
  options?: XlsxWorkbookExportOptions
): Uint8Array {
  const { activeSheets, allSheetsMap, exportDefinedNames } = prepareSanitizedExportWorkbook(sheets, definedNames);
  const dxfBuilder = createXlsxDxfBuilder();
  const baseStyleBuild = buildWorkbookStylesXml(activeSheets);
  const sst = new EtSharedStringsCodec();
  const encoder = new TextEncoder();
  const pivotBundle = buildWorkbookPivotOoxmlExportBundle(activeSheets, encoder);
  const overrides: string[] = [
    `<Override PartName="/xl/workbook.xml" ContentType="${MIME_WB_MAIN}"/>`,
    `<Override PartName="/xl/styles.xml" ContentType="${MIME_STYLES_XML}"/>`,
    `<Override PartName="/xl/sharedStrings.xml" ContentType="${MIME_SST_XML}"/>`,
    ...pivotBundle.contentTypeOverrides
  ];
  const wbSheetNodes: string[] = [];
  const wbRelNodes: string[] = [`<Relationship Id="rIdStyles" Type="${NS_STYLES_REL}" Target="styles.xml"/>`, `<Relationship Id="rIdSst" Type="${NS_SST_REL}" Target="sharedStrings.xml"/>`, ...pivotBundle.workbookRelNodes];
  const { entries, hasVmlDrawing } = appendAllWorksheetZipEntries(activeSheets, sst, encoder, allSheetsMap, baseStyleBuild.getStyleXfIndex, dxfBuilder.registerHighlightDxf, overrides, wbSheetNodes, wbRelNodes, pivotBundle.sheetExtraRelNodesByIndex, exportDefinedNames, options?.iterativeCalc);
  entries.push(...pivotBundle.zipEntries);
  const hasDynamicArrays = hasAnyDynamicArrayFormulaInSheets(activeSheets);
  if (hasDynamicArrays) {
    overrides.push(`<Override PartName="/xl/metadata.xml" ContentType="${MIME_SHEET_METADATA}"/>`);
    wbRelNodes.push(`<Relationship Id="rIdMeta" Type="${NS_SHEET_METADATA_REL}" Target="metadata.xml"/>`);
    entries.push({ fileName: "xl/metadata.xml", content: encoder.encode(buildDynamicArrayMetadataXml()) });
  }
  const wbExtraXml = `${buildDefinedNamesXmlBlock(exportDefinedNames, activeSheets)}${buildWorkbookProtectionXmlBlock(activeSheets, options)}${pivotBundle.workbookPivotCachesXml}${buildWorkbookCalcPrXmlBlock(options?.iterativeCalc)}`;
  const vmlDefaultXml = hasVmlDrawing ? `<Default Extension="vml" ContentType="${MIME_VML_DRAWING}"/>` : "";
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS_CONTENT_TYPES}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${vmlDefaultXml}${overrides.join("")}</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_RELS}"><Relationship Id="rId1" Type="${NS_OFFICE_DOC}" Target="xl/workbook.xml"/></Relationships>`;
  const wbMainXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS_SHEET_MAIN}" xmlns:r="${NS_DOC_RELS}"><sheets>${wbSheetNodes.join("")}</sheets>${wbExtraXml}</workbook>`;
  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_RELS}">${wbRelNodes.join("")}</Relationships>`;
  const finalStyleBuild = buildWorkbookStylesXml(activeSheets, dxfBuilder.buildDxfsXml());
  entries.unshift(
    { fileName: "[Content_Types].xml", content: encoder.encode(contentTypes) },
    { fileName: "_rels/.rels", content: encoder.encode(rootRels) },
    { fileName: "xl/workbook.xml", content: encoder.encode(wbMainXml) },
    { fileName: "xl/_rels/workbook.xml.rels", content: encoder.encode(wbRelsXml) },
    { fileName: "xl/styles.xml", content: encoder.encode(finalStyleBuild.stylesXml) },
    { fileName: "xl/sharedStrings.xml", content: encoder.encode(sst.encodeToXml()) }
  );
  return encodeZipStoreArchive(entries);
}

export function exportEtStateToXlsxBytes(state: EtSpreadsheetState): Uint8Array {
  return exportEtSheetsToXlsxBytes(state.sheets, state.definedNames, {
    isBookProtected: Boolean(state.isBookProtected),
    workbookProtection: state.workbookProtection,
    iterativeCalc: state.iterativeCalc
  });
}

function parseSharedStringsList(files: Map<string, Uint8Array>): string[] {
  const sstBytes = files.get("xl/sharedStrings.xml");
  if (!sstBytes) return [];
  const xml = new TextDecoder("utf-8").decode(sstBytes);
  const sst = new EtSharedStringsCodec();
  sst.decodeFromXml(xml);
  const out: string[] = [];
  for (let i = 0; i < sst.getCount(); i += 1) {
    out.push(sst.getStringByIndex(i)?.text ?? "");
  }
  return out;
}

function stripModernFormulaCompatibilityPrefixes(rawExprBody: string): string {
  return rawExprBody.replace(/(^|[^A-Za-z0-9_$.])(?:_xlfn\.|_xlws\.)+(?=[A-Za-z0-9_.]+\s*\()/gi, "$1");
}

function prescanSharedFormulaMastersFromXml(xml: string): Map<string, { coord: string; expr: string }> {
  const sharedFormulas = new Map<string, { coord: string; expr: string }>();
  for (const cMatch of xml.matchAll(/<c\b([^>]*?)>([\s\S]*?)<\/c>/gi)) {
    const coord = (readXmlAttr(cMatch[1] ?? "", "r") ?? "").trim().toUpperCase();
    if (!coord) continue;
    const fTagMatch = (cMatch[2] ?? "").match(/<f\b([^>]*?)>([\s\S]*?)<\/f>/i);
    if (!fTagMatch) continue;
    const fAttrs = fTagMatch[1] ?? "";
    const fBody = (fTagMatch[2] ?? "").trim();
    const isShared = (readXmlAttr(fAttrs, "t") ?? "").toLowerCase() === "shared";
    const sharedIdx = readXmlAttr(fAttrs, "si") ?? "";
    if (isShared && sharedIdx !== "" && fBody !== "") {
      const expr = `=${stripModernFormulaCompatibilityPrefixes(decodeXmlEntities(fBody))}`;
      sharedFormulas.set(sharedIdx, { coord, expr });
    }
  }
  return sharedFormulas;
}

function extractRowsAndCellsFromXml(
  xml: string,
  sharedStrings: string[],
  stylesCatalog: ParsedStylesCatalog,
  isDate1904: boolean
): {
  cells: Record<string, string>;
  styles: Record<string, EtCellStyle>;
  rowHeights: Record<number, number>;
  hiddenRows: Record<number, boolean>;
  formulaCachedVals: Record<string, string>;
  externalFormulaCache: Record<string, string>;
  externalFormulaStrCoords: Record<string, boolean>;
  nonFormulaCoords: Set<string>;
} {
  const cells: Record<string, string> = {};
  const styles: Record<string, EtCellStyle> = {};
  const rowHeights: Record<number, number> = {};
  const hiddenRows: Record<number, boolean> = {};
  const formulaCachedVals: Record<string, string> = {};
  const externalFormulaCache: Record<string, string> = {};
  const externalFormulaStrCoords: Record<string, boolean> = {};
  const nonFormulaCoords = new Set<string>();
  const sharedFormulas = prescanSharedFormulaMastersFromXml(xml);

  for (const rowMatch of xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?row>)/gi)) {
    const rAttrs = rowMatch[1];
    const rNum = Number(readXmlAttr(rAttrs, "r") ?? "0");
    const htVal = Number(readXmlAttr(rAttrs, "ht") ?? "0");
    if (rNum >= 1 && htVal > 0) rowHeights[rNum] = Math.round(htVal / 0.75);
    if (rNum >= 1 && (readXmlAttr(rAttrs, "hidden") === "1" || readXmlAttr(rAttrs, "hidden") === "true")) {
      hiddenRows[rNum] = true;
    }
    const rowBody = rowMatch[2] ?? "";
    for (const cMatch of rowBody.matchAll(/<(?:[a-zA-Z0-9_-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?c>)/gi)) {
      parseSingleCellTagMatch(cMatch[1], cMatch[2] ?? "", sharedStrings, stylesCatalog, isDate1904, cells, styles, sharedFormulas, formulaCachedVals, externalFormulaCache, externalFormulaStrCoords, nonFormulaCoords);
    }
  }
  return { cells, styles, rowHeights, hiddenRows, formulaCachedVals, externalFormulaCache, externalFormulaStrCoords, nonFormulaCoords };
}

function resolveCellFormulaFromTag(
  coord: string,
  cInner: string,
  sharedFormulas: Map<string, { coord: string; expr: string }>
): string | null {
  const fTagMatch = cInner.match(/<(?:[a-zA-Z0-9_-]+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?f>)/i);
  if (!fTagMatch) return null;
  const fAttrs = fTagMatch[1] ?? "";
  const fBody = (fTagMatch[2] ?? "").trim();
  const isShared = (readXmlAttr(fAttrs, "t") ?? "").toLowerCase() === "shared";
  const sharedIdx = readXmlAttr(fAttrs, "si") ?? "";
  if (fBody !== "") {
    const expr = `=${stripModernFormulaCompatibilityPrefixes(decodeXmlEntities(fBody))}`;
    if (isShared && sharedIdx !== "") sharedFormulas.set(sharedIdx, { coord, expr });
    return expr;
  }
  if (isShared && sharedIdx !== "") {
    const master = sharedFormulas.get(sharedIdx);
    const curPos = parseCellCoordString(coord);
    const masterPos = master ? parseCellCoordString(master.coord) : null;
    if (master && curPos && masterPos) {
      return shiftFormulaReferences(master.expr, curPos.row - masterPos.row, curPos.col - masterPos.col);
    }
  }
  return null;
}

function applyNonFormulaCellScalarValue(
  coord: string,
  cType: string,
  cInner: string,
  vRaw: string | undefined,
  sharedStrings: readonly string[],
  isDateXf: boolean,
  isDate1904: boolean,
  hasQuotePrefix: boolean,
  cells: Record<string, string>,
  numFmtKind?: EtNumberFormatKind
): void {
  if (cType === "s" && vRaw !== undefined) {
    const rawStr = sharedStrings[Number.parseInt(vRaw, 10)] ?? "";
    cells[coord] = restoreImportedStringCellValue(rawStr, hasQuotePrefix);
  } else if (cType === "b" && vRaw !== undefined) {
    const boolStr = vRaw.trim() === "1" ? "TRUE" : "FALSE";
    cells[coord] = hasQuotePrefix ? `'${boolStr}` : boolStr;
  } else if (cType === "inlineStr" || cType === "str") {
    const withoutPhonetics = cInner.replace(/<(?:[a-zA-Z0-9_-]+:)?rPh\b[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?rPh>/gi, "");
    const tNodes = Array.from(withoutPhonetics.matchAll(/<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/gi)).map((mItem) => decodeXmlEntities(mItem[1]));
    const joined = tNodes.length > 0 ? tNodes.join("") : decodeXmlEntities(vRaw ?? "");
    cells[coord] = restoreImportedStringCellValue(joined, hasQuotePrefix);
  } else if (cType === "e" && vRaw !== undefined) {
    cells[coord] = decodeXmlEntities(vRaw);
  } else if (vRaw !== undefined && vRaw !== "") {
    const formattedNum = formatImportedNumericOrDateCell(decodeXmlEntities(vRaw), isDateXf, isDate1904, numFmtKind);
    cells[coord] = hasQuotePrefix ? `'${formattedNum}` : formattedNum;
  }
}

function parseSingleCellTagMatch(
  cAttrs: string,
  cInner: string,
  sharedStrings: string[],
  stylesCatalog: ParsedStylesCatalog,
  isDate1904: boolean,
  cells: Record<string, string>,
  styles: Record<string, EtCellStyle>,
  sharedFormulas: Map<string, { coord: string; expr: string }>,
  formulaCachedVals: Record<string, string>,
  externalFormulaCache: Record<string, string>,
  externalFormulaStrCoords: Record<string, boolean>,
  nonFormulaCoords: Set<string>
): void {
  const coord = (readXmlAttr(cAttrs, "r") ?? "").toUpperCase();
  if (!coord) return;
  const xfIdx = Number(readXmlAttr(cAttrs, "s") ?? "0");
  const mappedStyle = stylesCatalog.xfStyles[xfIdx];
  const hasQuotePrefix = Boolean(mappedStyle?.quotePrefix);
  if (mappedStyle) {
    const cleanStyle: EtCellStyle = { ...mappedStyle };
    delete cleanStyle.quotePrefix;
    if (Object.keys(cleanStyle).length > 0) styles[coord] = cleanStyle;
  }
  const cType = readXmlAttr(cAttrs, "t") ?? "";
  const resolvedFormula = resolveCellFormulaFromTag(coord, cInner, sharedFormulas);
  const vMatch = cInner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
  if (resolvedFormula !== null) {
    cells[coord] = resolvedFormula;
    if (vMatch) {
      const rawVText = decodeXmlEntities(vMatch[1]);
      const cached = cType === "str" ? rawVText : rawVText.trim();
      const normalizedCached = cType === "b" ? (cached === "1" || cached.toLowerCase() === "true" ? "TRUE" : "FALSE") : cached;
      formulaCachedVals[coord] = normalizedCached;
      if (hasExternalWorkbookReference(resolvedFormula)) {
        externalFormulaCache[coord] = cType === "s" ? (sharedStrings[Number.parseInt(cached, 10)] ?? cached) : normalizedCached;
        if (cType === "str" || cType === "s") externalFormulaStrCoords[coord] = true;
      }
    }
    return;
  }
  nonFormulaCoords.add(coord);
  applyNonFormulaCellScalarValue(
    coord, cType, cInner, vMatch?.[1], sharedStrings,
    stylesCatalog.dateXfIndices.has(xfIdx), isDate1904, hasQuotePrefix, cells, mappedStyle?.numFmt
  );
}

function applyCommentsBytesToSheet(cmtBytes: Uint8Array | undefined, sheet: EtWorksheetData): void {
  if (!cmtBytes) return;
  const cmtXml = new TextDecoder("utf-8").decode(cmtBytes);
  const comments: Record<string, string> = {};
  for (const cMatch of cmtXml.matchAll(/<comment\b([^>]*)>([\s\S]*?)<\/comment>/gi)) {
    const ref = (readXmlAttr(cMatch[1], "ref") ?? "").toUpperCase();
    const cleanCmtBody = cMatch[2].replace(/<rPh\b[\s\S]*?<\/rPh>/gi, "");
    const txt = Array.from(cleanCmtBody.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)).map((tMatch) => decodeXmlEntities(tMatch[1])).join("");
    if (ref && txt) comments[ref] = txt;
  }
  if (Object.keys(comments).length > 0) sheet.comments = comments;
}

function parseStandardSheetAuxParts(
  sheetXml: string,
  sheetPath: string,
  files: Map<string, Uint8Array>,
  sheet: EtWorksheetData
): void {
  const tabColMatch = sheetXml.match(/<sheetPr\b[\s\S]*?<tabColor\b([^>]*)\/?>/i);
  const tabHex = rgbAttrToCssHex(readXmlAttr(tabColMatch?.[1] ?? "", "rgb"));
  if (tabHex) sheet.tabColor = tabHex;

  const baseName = sheetPath.split("/").pop() ?? "";
  const relsBytes = files.get(`xl/worksheets/_rels/${baseName}.rels`);
  const relMap = new Map<string, string>();
  let commentsTarget = "";
  if (relsBytes) {
    const relsXml = new TextDecoder("utf-8").decode(relsBytes);
    for (const rMatch of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
      const rId = readXmlAttr(rMatch[1], "Id") ?? "";
      const target = decodeXmlEntities(readXmlAttr(rMatch[1], "Target") ?? "");
      const rType = readXmlAttr(rMatch[1], "Type") ?? "";
      if (rId && target) relMap.set(rId, target);
      if (rType.endsWith("/comments") && target) {
        commentsTarget = target.startsWith("xl/") ? target : `xl/${target.replace(/^(\.\.\/)+/, "").replace(/^\/+/, "")}`;
      }
    }
  }
  const hlinks: Record<string, string> = {};
  for (const hMatch of sheetXml.matchAll(/<hyperlink\b([^>]*)\/?>/gi)) {
    const ref = (readXmlAttr(hMatch[1], "ref") ?? "").toUpperCase();
    const loc = readXmlAttr(hMatch[1], "location");
    const rId = readXmlAttr(hMatch[1], "r:id") ?? "";
    const resolved = loc ? `#${decodeXmlEntities(loc)}` : relMap.get(rId);
    if (ref && resolved && isAllowedImportedXlsxHyperlink(resolved)) {
      hlinks[ref] = resolved.trim();
    }
  }
  if (Object.keys(hlinks).length > 0) sheet.hyperlinks = hlinks;
  applyCommentsBytesToSheet(commentsTarget ? files.get(commentsTarget) : undefined, sheet);
}

function extractColsAndMergesFromSheetXml(xml: string): {
  colWidths: Record<number, number>;
  hiddenCols: Record<number, boolean>;
  merges: Record<string, EtMergeSpan>;
} {
  const colWidths: Record<number, number> = {};
  const hiddenCols: Record<number, boolean> = {};
  for (const colMatch of xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?col\b([^>]*)\/?>/gi)) {
    const minCol = Number.parseInt(readXmlAttr(colMatch[1], "min") ?? "0", 10);
    const maxCol = Number.parseInt(readXmlAttr(colMatch[1], "max") ?? String(minCol), 10);
    const widthChars = Number.parseFloat(readXmlAttr(colMatch[1], "width") ?? "0");
    const isHid = readXmlAttr(colMatch[1], "hidden") === "1" || readXmlAttr(colMatch[1], "hidden") === "true";
    for (let cOne = minCol; cOne <= Math.min(maxCol, minCol + 1024); cOne += 1) {
      if (cOne >= 1 && widthChars > 0) colWidths[cOne - 1] = Math.round(widthChars * 8);
      if (cOne >= 1 && isHid) hiddenCols[cOne - 1] = true;
    }
  }
  const merges: Record<string, EtMergeSpan> = {};
  for (const mMatch of xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?mergeCell\b([^>]*)\/?>/gi)) {
    const refParts = (readXmlAttr(mMatch[1], "ref") ?? "").toUpperCase().split(":");
    const pStart = parseCellCoordString(refParts[0] ?? "");
    const pEnd = parseCellCoordString(refParts[1] ?? "");
    if (pStart && pEnd) merges[refParts[0]] = { rowSpan: pEnd.row - pStart.row + 1, colSpan: pEnd.col - pStart.col + 1 };
  }
  return { colWidths, hiddenCols, merges };
}

interface PendingImportedSheet {
  xml: string;
  hiddenRows: Record<number, boolean>;
  formulaCachedVals: Record<string, string>;
  nonFormulaCoords: Set<string>;
  sheet: EtWorksheetData;
}

function parseSheetProtectionFromXml(xml: string): { isProtected: boolean; meta?: EtSheetProtectionMeta } {
  const protMatch = xml.match(/<sheetProtection\b([^>]*)\/?>/i);
  if (!protMatch) return { isProtected: false };
  const attrs = protMatch[1] ?? "";
  const sheetAttr = readXmlAttr(attrs, "sheet")?.toLowerCase();
  if (sheetAttr === "0" || sheetAttr === "false") return { isProtected: false };
  const meta: EtSheetProtectionMeta = {};
  const algName = readXmlAttr(attrs, "algorithmName");
  const hashVal = readXmlAttr(attrs, "hashValue");
  const saltVal = readXmlAttr(attrs, "saltValue");
  const spinRaw = readXmlAttr(attrs, "spinCount");
  const pwdRaw = readXmlAttr(attrs, "password");
  if (algName) meta.algorithmName = decodeXmlEntities(algName);
  if (hashVal) meta.hashValue = decodeXmlEntities(hashVal);
  if (saltVal) meta.saltValue = decodeXmlEntities(saltVal);
  if (spinRaw !== undefined && Number.isFinite(Number(spinRaw))) meta.spinCount = Number.parseInt(spinRaw, 10);
  if (pwdRaw) meta.password = decodeXmlEntities(pwdRaw);
  return {
    isProtected: true,
    meta: Object.keys(meta).length > 0 ? meta : undefined
  };
}

function parseSingleSheetBase(
  xmlBytes: Uint8Array,
  sheetPath: string,
  files: Map<string, Uint8Array>,
  sheetName: string,
  visibility: "visible" | "hidden" | "veryHidden",
  sharedStrings: string[],
  stylesCatalog: ParsedStylesCatalog,
  isDate1904: boolean
): PendingImportedSheet {
  const xml = new TextDecoder("utf-8").decode(xmlBytes);
  const { cells, styles, rowHeights, hiddenRows, formulaCachedVals, externalFormulaCache, externalFormulaStrCoords, nonFormulaCoords } = extractRowsAndCellsFromXml(xml, sharedStrings, stylesCatalog, isDate1904);
  const { colWidths, hiddenCols, merges } = extractColsAndMergesFromSheetXml(xml);
  const paneMatch = xml.match(/<pane\b([^>]*)\/?>/i);
  const paneState = readXmlAttr(paneMatch?.[1] ?? "", "state") ?? "";
  const isFrozenPane = paneState === "frozen" || paneState === "frozenSplit";
  const xSplit = isFrozenPane ? Number(readXmlAttr(paneMatch?.[1] ?? "", "xSplit") ?? "0") : 0;
  const ySplit = isFrozenPane ? Number(readXmlAttr(paneMatch?.[1] ?? "", "ySplit") ?? "0") : 0;
  const freezeMode = xSplit > 0 && ySplit > 0 ? "both" : ySplit > 0 ? "topRow" : xSplit > 0 ? "firstCol" : "none";
  const parsedProt = parseSheetProtectionFromXml(xml);
  const isHidden = visibility !== "visible";

  const sheet: EtWorksheetData = {
    sheetName,
    cells,
    styles,
    merges,
    colWidths,
    rowHeights,
    hiddenCols: Object.keys(hiddenCols).length > 0 ? hiddenCols : undefined,
    freezeMode: freezeMode !== "none" ? freezeMode : undefined,
    frozenRows: ySplit > 0 ? ySplit : undefined,
    frozenCols: xSplit > 0 ? xSplit : undefined,
    isHidden: isHidden || undefined,
    sheetVisibility: visibility !== "visible" ? visibility : undefined,
    externalFormulaCache: Object.keys(externalFormulaCache).length > 0 ? externalFormulaCache : undefined,
    externalFormulaStrCoords: Object.keys(externalFormulaStrCoords).length > 0 ? externalFormulaStrCoords : undefined,
    isProtected: parsedProt.isProtected,
    sheetProtection: parsedProt.meta
  };
  parseStandardSheetAuxParts(xml, sheetPath, files, sheet);
  parseWorksheetPrintXmlIntoSheet(xml, sheet);
  parseStandardValidationsAndCfIntoSheet(xml, stylesCatalog.dxfColors, sheet);
  return { xml, hiddenRows, formulaCachedVals, nonFormulaCoords, sheet };
}

function resolveTargetSheetForPrintDefinedName(
  localAttr: string | undefined,
  expr: string,
  sheets: EtWorksheetData[]
): EtWorksheetData | undefined {
  if (localAttr !== undefined) {
    const localIdx = Number.parseInt(localAttr, 10);
    if (localIdx >= 0 && localIdx < sheets.length) return sheets[localIdx];
  }
  const firstClause = expr.split(",")[0]?.trim().replace(/^=/, "") ?? "";
  const bangIdx = findLastUnquotedBangIndex(firstClause);
  if (bangIdx > 0) {
    const rawName = unquoteAndUnescapeSheetName(firstClause.slice(0, bangIdx));
    const matched = sheets.find((sh) => sh.sheetName.toLowerCase() === rawName.toLowerCase());
    if (matched) return matched;
  }
  return sheets[0];
}

export interface ImportedXlsxWorkbook {
  sheets: EtWorksheetData[];
  definedNames: Record<string, string>;
  isBookProtected?: boolean;
  workbookProtection?: EtWorkbookProtectionMeta;
  iterativeCalc?: EtWorkbookIterativeCalcConfig;
  externalLinks?: ExternalWorkbookLink[];
}

function parseBoolXmlFlag(rawVal: string | undefined): boolean | undefined {
  if (rawVal === undefined) return undefined;
  const low = rawVal.toLowerCase();
  return low !== "0" && low !== "false";
}

function parseWorkbookProtectionFromXml(wbXml: string): {
  isBookProtected: boolean;
  meta?: EtWorkbookProtectionMeta;
} {
  const wbProtMatch = wbXml.match(/<workbookProtection\b([^>]*)\/?>/i);
  if (!wbProtMatch) return { isBookProtected: false };
  const attrs = wbProtMatch[1] ?? "";
  const lockStruct = parseBoolXmlFlag(readXmlAttr(attrs, "lockStructure"));
  const lockWin = parseBoolXmlFlag(readXmlAttr(attrs, "lockWindows"));
  const lockRev = parseBoolXmlFlag(readXmlAttr(attrs, "lockRevision"));
  const meta: EtWorkbookProtectionMeta = {};
  if (lockStruct !== undefined) meta.lockStructure = lockStruct;
  if (lockWin !== undefined) meta.lockWindows = lockWin;
  if (lockRev !== undefined) meta.lockRevision = lockRev;
  const strFields = [
    "workbookPassword", "revisionsPassword", "workbookAlgorithmName",
    "workbookHashValue", "workbookSaltValue", "revisionsAlgorithmName",
    "revisionsHashValue", "revisionsSaltValue"
  ] as const;
  for (const key of strFields) {
    const val = readXmlAttr(attrs, key);
    if (val) meta[key] = decodeXmlEntities(val);
  }
  const wbSpin = readXmlAttr(attrs, "workbookSpinCount");
  if (wbSpin !== undefined && Number.isFinite(Number(wbSpin))) meta.workbookSpinCount = Number.parseInt(wbSpin, 10);
  const revSpin = readXmlAttr(attrs, "revisionsSpinCount");
  if (revSpin !== undefined && Number.isFinite(Number(revSpin))) meta.revisionsSpinCount = Number.parseInt(revSpin, 10);
  const isBookProtected = lockStruct !== undefined ? lockStruct : (lockWin === undefined && lockRev === undefined);
  return { isBookProtected, meta: Object.keys(meta).length > 0 ? meta : { lockStructure: isBookProtected } };
}

function applyWorkbookPrintDefinedNames(wbXml: string, sheets: EtWorksheetData[]): void {
  if (!wbXml || sheets.length === 0) return;
  for (const dnMatch of wbXml.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/gi)) {
    const nameLower = decodeXmlEntities(readXmlAttr(dnMatch[1], "name") ?? "").trim().toLowerCase();
    const expr = decodeXmlEntities(dnMatch[2] ?? "").trim();
    if (!expr || (nameLower !== "_xlnm.print_area" && nameLower !== "_xlnm.print_titles")) continue;
    const targetSheet = resolveTargetSheetForPrintDefinedName(readXmlAttr(dnMatch[1], "localSheetId"), expr, sheets);
    if (!targetSheet) continue;
    if (nameLower === "_xlnm.print_area") {
      const areaRef = normalizePrintAreaRef(expr);
      if (areaRef) ensureSheetPrintSetup(targetSheet).printArea = areaRef;
    } else if (nameLower === "_xlnm.print_titles") {
      const titleRange = parsePrintTitleRowsRange(expr);
      if (titleRange) {
        ensureSheetPrintSetup(targetSheet).printTitleRows = `${titleRange.startRow}:${titleRange.endRow}`;
      }
    }
  }
}

function extractDefinedNamesFromWorkbookXml(wbXml: string): Record<string, string> {
  const sheetNames: string[] = [];
  for (const sMatch of wbXml.matchAll(/<sheet\b([^>]*)\/?>/gi)) {
    const sName = decodeXmlEntities(readXmlAttr(sMatch[1], "name") ?? "").trim();
    if (sName) sheetNames.push(sName);
  }
  const out: Record<string, string> = {};
  for (const dnMatch of wbXml.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/gi)) {
    const name = decodeXmlEntities(readXmlAttr(dnMatch[1], "name") ?? "").trim();
    const localAttr = readXmlAttr(dnMatch[1], "localSheetId");
    const expr = decodeXmlEntities(dnMatch[2] ?? "").trim();
    if (!name || !expr || name.startsWith("_xlnm.")) continue;
    const localIdx = localAttr !== undefined ? Number.parseInt(localAttr, 10) : -1;
    const scopedKey = localIdx >= 0 && sheetNames[localIdx] ? formatScopedDefinedNameKey(sheetNames[localIdx]!, name) : name;
    out[scopedKey] = expr.startsWith("=") ? expr : `=${expr}`;
  }
  return out;
}

export async function importXlsxDefinedNamesFromBytes(xlsxBytes: Uint8Array): Promise<Record<string, string>> {
  const files = await decodeZipArchive(xlsxBytes);
  const wbBytes = files.get("xl/workbook.xml");
  if (!wbBytes) return {};
  return extractDefinedNamesFromWorkbookXml(new TextDecoder("utf-8").decode(wbBytes));
}

function collectOrderedWorksheetDefs(
  files: Map<string, Uint8Array>,
  relsTargetById: Map<string, string>,
  wbXml: string
): Array<{ name: string; path: string; visibility: "visible" | "hidden" | "veryHidden" }> {
  const orderedDefs: Array<{ name: string; path: string; visibility: "visible" | "hidden" | "veryHidden" }> = [];
  if (wbXml) {
    let seq = 1;
    for (const sMatch of wbXml.matchAll(/<sheet\b([^>]*)\/?>/gi)) {
      const name = decodeXmlEntities(readXmlAttr(sMatch[1], "name") ?? t("et.sheets.newSheetDefaultName", { index: seq }));
      const rId = readXmlAttr(sMatch[1], "r:id") ?? `rId${seq}`;
      const stateAttr = readXmlAttr(sMatch[1], "state");
      const visibility = stateAttr === "veryHidden" ? "veryHidden" : stateAttr === "hidden" ? "hidden" : "visible";
      const path = relsTargetById.get(rId) ?? `xl/worksheets/sheet${seq}.xml`;
      if (files.has(path)) orderedDefs.push({ name, path, visibility });
      seq += 1;
    }
  }
  if (orderedDefs.length === 0) {
    Array.from(files.keys())
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .sort((leftKey, rightKey) => leftKey.localeCompare(rightKey, undefined, { numeric: true }))
      .forEach((path, idx) => orderedDefs.push({ name: t("et.sheets.newSheetDefaultName", { index: idx + 1 }), path, visibility: "visible" }));
  }
  return orderedDefs;
}

function parseWorkbookRelsTargetMap(files: Map<string, Uint8Array>): Map<string, string> {
  const relsTargetById = new Map<string, string>();
  const relsBytes = files.get("xl/_rels/workbook.xml.rels");
  if (!relsBytes) return relsTargetById;
  const relsXml = new TextDecoder("utf-8").decode(relsBytes);
  for (const rMatch of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const rId = readXmlAttr(rMatch[1], "Id");
    const target = readXmlAttr(rMatch[1], "Target");
    if (rId && target) {
      relsTargetById.set(rId, target.startsWith("xl/") ? target : `xl/${target.replace(/^\/+/, "")}`);
    }
  }
  return relsTargetById;
}

function sanitizeSheetHyperlinksInPlace(sheet: EtWorksheetData): void {
  if (!sheet.hyperlinks) return;
  const safeMap: Record<string, string> = {};
  for (const [coord, targetUrl] of Object.entries(sheet.hyperlinks)) {
    if (targetUrl && isAllowedImportedXlsxHyperlink(targetUrl)) {
      safeMap[coord] = targetUrl.trim();
    }
  }
  sheet.hyperlinks = Object.keys(safeMap).length > 0 ? safeMap : undefined;
}

function formatExpectedSpillScalarText(val: EtScalar): string {
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return "#VALUE!";
    return Number.isInteger(val) ? String(val) : String(Number(val.toPrecision(15)));
  }
  return val.trimStart().startsWith("=") ? `'${val}` : val;
}

function restoreDynamicSpillGhostCellsOnImport(
  item: PendingImportedSheet,
  allSheetsMap: Record<string, Record<string, string>>,
  definedNames?: Record<string, string>
): void {
  const { sheet, formulaCachedVals, nonFormulaCoords } = item;
  for (const [anchorCoord, rawVal] of Object.entries(sheet.cells)) {
    if (!rawVal.startsWith("=") || formulaCachedVals[anchorCoord] === "#SPILL!") continue;
    const anchorPos = parseCellCoordString(anchorCoord);
    if (!anchorPos) continue;
    const probeCells: Record<string, string> = {};
    for (const [coordKey, cellText] of Object.entries(sheet.cells)) {
      if (!nonFormulaCoords.has(coordKey)) probeCells[coordKey] = cellText;
    }
    const probeSheets = { ...allSheetsMap, [sheet.sheetName]: probeCells };
    const rawOut = evaluateFormulaRawValueWithAst(anchorCoord, probeCells, 0, probeSheets, definedNames, { currentSheetName: sheet.sheetName });
    if (!Array.isArray(rawOut)) continue;
    const matrix: EtScalar[][] = Array.isArray(rawOut[0]) ? (rawOut as EtScalar[][]) : [rawOut as EtScalar[]];
    if (matrix.length <= 1 && (matrix[0]?.length ?? 0) <= 1) continue;
    const ghostCoords: string[] = [];
    let allMatched = true;
    for (let i = 0; i < matrix.length && allMatched; i += 1) {
      for (let j = 0; j < matrix[i].length; j += 1) {
        if (i === 0 && j === 0) continue;
        const dstCoord = buildCellCoordString(anchorPos.row + i, anchorPos.col + j);
        const expectedText = formatExpectedSpillScalarText(matrix[i][j] ?? "");
        if (!nonFormulaCoords.has(dstCoord) || (sheet.cells[dstCoord] ?? "") !== expectedText) {
          allMatched = false;
          break;
        }
        ghostCoords.push(dstCoord);
      }
    }
    if (allMatched) {
      for (const ghostCoord of ghostCoords) delete sheet.cells[ghostCoord];
    }
  }
}

function parseExternalLinksFromArchive(files: ReadonlyMap<string, Uint8Array>): ExternalWorkbookLink[] {
  const links: ExternalWorkbookLink[] = [];
  const decoder = new TextDecoder("utf-8");
  for (const [entryPath, bytes] of files.entries()) {
    const match = entryPath.match(/^xl\/externalLinks\/externalLink(\d+)\.xml$/i);
    if (!match) continue;
    links.push(parseExternalLinkXml(decoder.decode(bytes), Number.parseInt(match[1], 10), entryPath));
  }
  return links.sort((leftLink, rightLink) => leftLink.linkIndex - rightLink.linkIndex);
}

export async function importXlsxWorkbookFromBytes(xlsxBytes: Uint8Array): Promise<ImportedXlsxWorkbook> {
  const files = await decodeZipArchive(xlsxBytes);
  const sharedStrings = parseSharedStringsList(files);
  const stylesCatalog = parseWorkbookStylesXml(files.get("xl/styles.xml"), files.get("xl/theme/theme1.xml"));
  const relsTargetById = parseWorkbookRelsTargetMap(files);
  const wbBytes = files.get("xl/workbook.xml");
  const wbXml = wbBytes ? new TextDecoder("utf-8").decode(wbBytes) : "";
  const d1904Attr = readXmlAttr(wbXml.match(/<workbookPr\b([^>]*)\/?>/i)?.[1] ?? "", "date1904")?.toLowerCase();
  const isDate1904 = d1904Attr === "1" || d1904Attr === "true";
  const wbProtInfo = wbXml ? parseWorkbookProtectionFromXml(wbXml) : { isBookProtected: false };
  const definedNames = wbXml ? extractDefinedNamesFromWorkbookXml(wbXml) : {};
  const definedNamesForEval = Object.keys(definedNames).length > 0 ? definedNames : undefined;
  const orderedDefs = collectOrderedWorksheetDefs(files, relsTargetById, wbXml);
  if (orderedDefs.length === 0) throw new Error(t("et.xlsx.missingWorksheetError"));

  const pendingList = orderedDefs.map((def) => parseSingleSheetBase(files.get(def.path)!, def.path, files, def.name, def.visibility, sharedStrings, stylesCatalog, isDate1904));
  applyWorkbookPrintDefinedNames(wbXml, pendingList.map((item) => item.sheet));
  const allSheetsMap = Object.fromEntries(pendingList.map((item) => [item.sheet.sheetName, item.sheet.cells]));
  for (const item of pendingList) restoreDynamicSpillGhostCellsOnImport(item, allSheetsMap, definedNamesForEval);
  const sheets = pendingList.map((item) => {
    parseAutoFilterFromXml(item.xml, item.sheet, allSheetsMap, definedNamesForEval);
    classifyImportedHiddenRows(item.hiddenRows, item.sheet, allSheetsMap, definedNamesForEval);
    restoreSheetMetadataFromExtXml(item.xml, item.sheet);
    sanitizeSheetHyperlinksInPlace(item.sheet);
    if (wbProtInfo.isBookProtected) item.sheet.isWorkbookStructureProtected = true;
    if (wbProtInfo.meta) item.sheet.workbookProtection = { ...wbProtInfo.meta };
    return item.sheet;
  });
  restoreStandardOoxmlPivotTablesIntoSheets(files, wbXml, relsTargetById, orderedDefs.map((def) => def.path), sheets);
  const parsedIterCalc = wbXml ? parseCalcPrIterativeConfigFromWorkbookXml(wbXml) : undefined;
  const externalLinks = parseExternalLinksFromArchive(files);
  return {
    sheets, definedNames,
    ...(wbProtInfo.isBookProtected ? { isBookProtected: true } : {}),
    ...(wbProtInfo.meta ? { workbookProtection: wbProtInfo.meta } : {}),
    ...(parsedIterCalc ? { iterativeCalc: parsedIterCalc } : {}),
    ...(externalLinks.length > 0 ? { externalLinks } : {})
  };
}

export async function importXlsxBytesToEtSheets(xlsxBytes: Uint8Array): Promise<EtWorksheetData[]> {
  const workbook = await importXlsxWorkbookFromBytes(xlsxBytes);
  return workbook.sheets;
}
