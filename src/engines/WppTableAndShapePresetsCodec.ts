import { resolveDrawingMlColorHex, resolveMajorOrMinorThemeFont, type PptxThemeMasterContext } from "./PptxThemeAndMasterCodec";
import { sanitizeXml10Text } from "./Xml10Sanitizer";

export type WppBulletMode = "none" | "char" | "autoNum";

export interface WppRichRun {
  text: string;
  fontFamily?: string;
  fontSizePt?: number;
  textColor?: string;
  highlightHex?: string;
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isStrikethrough?: boolean;
  hasTextShadow?: boolean;
  scriptMode?: "super" | "sub";
  hyperlinkUrl?: string;
}

export interface WppRichParagraph {
  runs: WppRichRun[];
  textAlign?: "left" | "center" | "right";
  justifyMode?: "justify" | "distribute";
  indentLevel?: number;
  lineSpacingRatio?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  bulletMode?: WppBulletMode;
  bulletChar?: string;
  bulletAutoNumType?: string;
  bulletStartAt?: number;
}

export type WppShapePreset =
  | "rect"
  | "oval"
  | "roundRect"
  | "triangle"
  | "diamond"
  | "star5"
  | "rightArrow"
  | "quadArrow"
  | "flowchartProcess"
  | "flowchartDecision"
  | "flowchartTerminator"
  | "line"
  | "straightConnector1"
  | "bentConnector3"
  | "curvedConnector3";

export type WppConnectorEndType = "none" | "triangle" | "stealth" | "diamond" | "oval" | "arrow";

export interface WppTableMergeRange {
  minR: number;
  minC: number;
  maxR: number;
  maxC: number;
}

export interface WppTableMutableTarget {
  widthPx: number;
  heightPx: number;
  tableMatrix?: string[][];
  mergedCells?: string[];
  rowHeightsPx?: number[];
  colWidthsPx?: number[];
}

const DEFAULT_ROW_STEP_PX = 34;
const DEFAULT_COL_STEP_PX = 96;
const MIN_TABLE_HEIGHT_PX = 48;
const MIN_TABLE_WIDTH_PX = 96;
const KAPPA_BEZIER = 0.55228475;

function colLettersToZeroIndex(colLetters: string): number {
  let colIdx = 0;
  const upper = colLetters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    colIdx = colIdx * 26 + (upper.charCodeAt(i) - 64);
  }
  return Math.max(0, colIdx - 1);
}

export function parseWppTableMergeRange(rawSpec: string, maxCols: number): WppTableMergeRange | null {
  const trimmed = rawSpec.trim();
  if (!trimmed) return null;
  const a1Match = trimmed.match(/^([A-Za-z]+)(\d+)\s*:\s*([A-Za-z]+)(\d+)$/);
  if (a1Match) {
    const [row1, col1] = [Math.max(0, Number(a1Match[2]) - 1), colLettersToZeroIndex(a1Match[1])];
    const [row2, col2] = [Math.max(0, Number(a1Match[4]) - 1), colLettersToZeroIndex(a1Match[3])];
    return { minR: Math.min(row1, row2), minC: Math.min(col1, col2), maxR: Math.max(row1, row2), maxC: Math.max(col1, col2) };
  }
  const rcMatch = trimmed.match(/^R?(\d+)[:,]C?(\d+)\s*[:-]\s*R?(\d+)[:,]C?(\d+)$/i);
  if (rcMatch) {
    const [row1, col1, row2, col2] = [Number(rcMatch[1]), Number(rcMatch[2]), Number(rcMatch[3]), Number(rcMatch[4])];
    return { minR: Math.min(row1, row2), minC: Math.min(col1, col2), maxR: Math.max(row1, row2), maxC: Math.max(col1, col2) };
  }
  const spanMatch = trimmed.match(/^(\d+),(\d+),(\d+),(\d+)$/);
  if (spanMatch) {
    const [row0, col0, rowSpan, colSpan] = [Number(spanMatch[1]), Number(spanMatch[2]), Number(spanMatch[3]), Number(spanMatch[4])];
    return { minR: row0, minC: col0, maxR: row0 + Math.max(1, rowSpan) - 1, maxC: col0 + Math.max(1, colSpan) - 1 };
  }
  const pairMatch = trimmed.match(/^(\d+)[:,](\d+)$/);
  if (pairMatch) {
    const [row0, col0] = [Number(pairMatch[1]), Number(pairMatch[2])];
    return col0 + 1 < maxCols ? { minR: row0, minC: col0, maxR: row0, maxC: col0 + 1 } : null;
  }
  return null;
}

export function serializeWppMergeRanges(
  ranges: readonly WppTableMergeRange[],
  rows: number,
  cols: number
): string[] | undefined {
  const safeRows = Math.max(1, rows);
  const safeCols = Math.max(1, cols);
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of ranges) {
    const minR = Math.max(0, Math.min(safeRows - 1, item.minR));
    const maxR = Math.max(minR, Math.min(safeRows - 1, item.maxR));
    const minC = Math.max(0, Math.min(safeCols - 1, item.minC));
    const maxC = Math.max(minC, Math.min(safeCols - 1, item.maxC));
    if (minR === maxR && minC === maxC) continue;
    const token = `${minR},${minC}:${maxR},${maxC}`;
    if (!seen.has(token)) {
      seen.add(token);
      normalized.push(token);
    }
  }
  return normalized.length > 0 ? normalized : undefined;
}

export function parseActiveWppMergeRanges(
  mergedCells: readonly string[] | undefined,
  rows: number,
  cols: number
): WppTableMergeRange[] {
  const safeRows = Math.max(1, rows);
  const safeCols = Math.max(1, cols);
  const out: WppTableMergeRange[] = [];
  for (const rawSpec of mergedCells ?? []) {
    const parsed = parseWppTableMergeRange(rawSpec, safeCols);
    if (!parsed) continue;
    const minR = Math.max(0, Math.min(safeRows - 1, parsed.minR));
    const maxR = Math.max(minR, Math.min(safeRows - 1, parsed.maxR));
    const minC = Math.max(0, Math.min(safeCols - 1, parsed.minC));
    const maxC = Math.max(minC, Math.min(safeCols - 1, parsed.maxC));
    if (minR === maxR && minC === maxC) continue;
    out.push({ minR, minC, maxR, maxC });
  }
  return out;
}

function ensureTableMatrix(target: WppTableMutableTarget): string[][] {
  if (!target.tableMatrix || target.tableMatrix.length === 0) {
    target.tableMatrix = [["A1", "B1"], ["A2", "B2"]];
  }
  return target.tableMatrix;
}

export function insertWppTableRowUnified(
  target: WppTableMutableTarget,
  focusRow: number,
  position: "above" | "below"
): void {
  const mat = ensureTableMatrix(target);
  const oldRows = mat.length;
  const cols = Math.max(1, mat[0]?.length ?? 1);
  const safeFocus = Math.max(0, Math.min(focusRow, oldRows - 1));
  const insertAt = position === "above" ? safeFocus : safeFocus + 1;
  const oldRanges = parseActiveWppMergeRanges(target.mergedCells, oldRows, cols);
  mat.splice(insertAt, 0, Array.from({ length: cols }, () => ""));
  if (target.rowHeightsPx && target.rowHeightsPx.length > 0) {
    const refHeight = target.rowHeightsPx[safeFocus] ?? DEFAULT_ROW_STEP_PX;
    target.rowHeightsPx.splice(insertAt, 0, refHeight);
    target.heightPx += refHeight;
  } else {
    target.heightPx += DEFAULT_ROW_STEP_PX;
  }
  const shifted = oldRanges.map((rg) => {
    if (insertAt <= rg.minR) return { ...rg, minR: rg.minR + 1, maxR: rg.maxR + 1 };
    if (insertAt > rg.minR && insertAt <= rg.maxR) return { ...rg, maxR: rg.maxR + 1 };
    return rg;
  });
  target.mergedCells = serializeWppMergeRanges(shifted, mat.length, cols);
}

export function insertWppTableColUnified(
  target: WppTableMutableTarget,
  focusCol: number,
  position: "left" | "right",
  headerText: string
): void {
  const mat = ensureTableMatrix(target);
  const rows = mat.length;
  const oldCols = Math.max(1, mat[0]?.length ?? 1);
  const safeFocus = Math.max(0, Math.min(focusCol, oldCols - 1));
  const insertAt = position === "left" ? safeFocus : safeFocus + 1;
  const oldRanges = parseActiveWppMergeRanges(target.mergedCells, rows, oldCols);
  mat.forEach((rowCells, rowIdx) => {
    rowCells.splice(insertAt, 0, rowIdx === 0 ? headerText : "");
  });
  if (target.colWidthsPx && target.colWidthsPx.length > 0) {
    const refWidth = target.colWidthsPx[safeFocus] ?? DEFAULT_COL_STEP_PX;
    target.colWidthsPx.splice(insertAt, 0, refWidth);
    target.widthPx += refWidth;
  } else {
    target.widthPx += DEFAULT_COL_STEP_PX;
  }
  const newCols = Math.max(1, mat[0]?.length ?? 1);
  const shifted = oldRanges.map((rg) => {
    if (insertAt <= rg.minC) return { ...rg, minC: rg.minC + 1, maxC: rg.maxC + 1 };
    if (insertAt > rg.minC && insertAt <= rg.maxC) return { ...rg, maxC: rg.maxC + 1 };
    return rg;
  });
  target.mergedCells = serializeWppMergeRanges(shifted, rows, newCols);
}

export function deleteWppTableRowUnified(target: WppTableMutableTarget, focusRow: number): boolean {
  const mat = ensureTableMatrix(target);
  if (mat.length <= 1) return false;
  const oldRows = mat.length;
  const cols = Math.max(1, mat[0]?.length ?? 1);
  const delRow = Math.max(0, Math.min(focusRow, oldRows - 1));
  const oldRanges = parseActiveWppMergeRanges(target.mergedCells, oldRows, cols);
  for (const rg of oldRanges) {
    if (delRow === rg.minR && rg.maxR > rg.minR && mat[rg.minR + 1]) {
      const anchorVal = mat[rg.minR]?.[rg.minC] ?? "";
      const belowVal = mat[rg.minR + 1]?.[rg.minC] ?? "";
      mat[rg.minR + 1][rg.minC] = [anchorVal, belowVal].filter(Boolean).join(" ");
    }
  }
  mat.splice(delRow, 1);
  const removedH = target.rowHeightsPx?.[delRow] ?? DEFAULT_ROW_STEP_PX;
  if (target.rowHeightsPx && delRow < target.rowHeightsPx.length) {
    target.rowHeightsPx.splice(delRow, 1);
  }
  target.heightPx = Math.max(MIN_TABLE_HEIGHT_PX, target.heightPx - removedH);
  const shrunk: WppTableMergeRange[] = [];
  for (const rg of oldRanges) {
    if (rg.minR === delRow && rg.maxR === delRow) continue;
    if (delRow < rg.minR) shrunk.push({ ...rg, minR: rg.minR - 1, maxR: rg.maxR - 1 });
    else if (delRow >= rg.minR && delRow <= rg.maxR) shrunk.push({ ...rg, maxR: rg.maxR - 1 });
    else shrunk.push(rg);
  }
  target.mergedCells = serializeWppMergeRanges(shrunk, mat.length, cols);
  return true;
}

export function deleteWppTableColUnified(target: WppTableMutableTarget, focusCol: number): boolean {
  const mat = ensureTableMatrix(target);
  const rows = mat.length;
  const oldCols = Math.max(1, mat[0]?.length ?? 1);
  if (oldCols <= 1) return false;
  const delCol = Math.max(0, Math.min(focusCol, oldCols - 1));
  const oldRanges = parseActiveWppMergeRanges(target.mergedCells, rows, oldCols);
  for (const rg of oldRanges) {
    if (delCol === rg.minC && rg.maxC > rg.minC && mat[rg.minR]) {
      const anchorVal = mat[rg.minR][rg.minC] ?? "";
      const rightVal = mat[rg.minR][rg.minC + 1] ?? "";
      mat[rg.minR][rg.minC + 1] = [anchorVal, rightVal].filter(Boolean).join(" ");
    }
  }
  mat.forEach((rowCells) => rowCells.splice(delCol, 1));
  const removedW = target.colWidthsPx?.[delCol] ?? DEFAULT_COL_STEP_PX;
  if (target.colWidthsPx && delCol < target.colWidthsPx.length) {
    target.colWidthsPx.splice(delCol, 1);
  }
  target.widthPx = Math.max(MIN_TABLE_WIDTH_PX, target.widthPx - removedW);
  const shrunk: WppTableMergeRange[] = [];
  for (const rg of oldRanges) {
    if (rg.minC === delCol && rg.maxC === delCol) continue;
    if (delCol < rg.minC) shrunk.push({ ...rg, minC: rg.minC - 1, maxC: rg.maxC - 1 });
    else if (delCol >= rg.minC && delCol <= rg.maxC) shrunk.push({ ...rg, maxC: rg.maxC - 1 });
    else shrunk.push(rg);
  }
  target.mergedCells = serializeWppMergeRanges(shrunk, rows, Math.max(1, mat[0]?.length ?? 1));
  return true;
}

function doRangesOverlap(first: WppTableMergeRange, second: WppTableMergeRange): boolean {
  return !(second.maxR < first.minR || second.minR > first.maxR || second.maxC < first.minC || second.minC > first.maxC);
}

function fuseOverlappingMergeRanges(
  seedBox: WppTableMergeRange,
  existing: readonly WppTableMergeRange[]
): { fused: WppTableMergeRange; untouched: WppTableMergeRange[] } {
  let box = { ...seedBox };
  let remaining = [...existing];
  let didGrow = true;
  while (didGrow) {
    didGrow = false;
    const stillSeparate: WppTableMergeRange[] = [];
    for (const cand of remaining) {
      if (doRangesOverlap(box, cand)) {
        box = {
          minR: Math.min(box.minR, cand.minR),
          minC: Math.min(box.minC, cand.minC),
          maxR: Math.max(box.maxR, cand.maxR),
          maxC: Math.max(box.maxC, cand.maxC)
        };
        didGrow = true;
      } else {
        stillSeparate.push(cand);
      }
    }
    remaining = stillSeparate;
  }
  return { fused: box, untouched: remaining };
}

function resolveDefaultNeighborMergeSeed(
  existing: readonly WppTableMergeRange[],
  safeRow: number,
  safeCol: number,
  rows: number,
  cols: number
): WppTableMergeRange | null {
  const hostRange = existing.find(
    (rg) => safeRow >= rg.minR && safeRow <= rg.maxR && safeCol >= rg.minC && safeCol <= rg.maxC
  );
  const base = hostRange ?? { minR: safeRow, minC: safeCol, maxR: safeRow, maxC: safeCol };
  if (base.maxC + 1 < cols) return { ...base, maxC: base.maxC + 1 };
  if (base.maxR + 1 < rows) return { ...base, maxR: base.maxR + 1 };
  if (base.minC > 0) return { ...base, minC: base.minC - 1 };
  if (base.minR > 0) return { ...base, minR: base.minR - 1 };
  return null;
}

export function mergeWppTableCellsUnified(
  target: WppTableMutableTarget,
  focusRow: number,
  focusCol: number,
  explicitRangeSpec?: string
): boolean {
  const mat = ensureTableMatrix(target);
  const rows = mat.length;
  const cols = Math.max(1, mat[0]?.length ?? 1);
  const safeRow = Math.max(0, Math.min(focusRow, rows - 1));
  const safeCol = Math.max(0, Math.min(focusCol, cols - 1));
  const existing = parseActiveWppMergeRanges(target.mergedCells, rows, cols);
  const explicitSeed = explicitRangeSpec ? parseWppTableMergeRange(explicitRangeSpec, cols) : null;
  const seed = explicitSeed ?? resolveDefaultNeighborMergeSeed(existing, safeRow, safeCol, rows, cols);
  if (!seed) return false;
  const { fused, untouched } = fuseOverlappingMergeRanges(seed, existing);
  const collectedTexts: string[] = [];
  for (let i = fused.minR; i <= fused.maxR && i < rows; i += 1) {
    for (let j = fused.minC; j <= fused.maxC && j < cols; j += 1) {
      const cellText = (mat[i]?.[j] ?? "").trim();
      if (cellText) collectedTexts.push(cellText);
      if (mat[i]) mat[i][j] = "";
    }
  }
  if (mat[fused.minR]) mat[fused.minR][fused.minC] = collectedTexts.join(" ");
  target.mergedCells = serializeWppMergeRanges([...untouched, fused], rows, cols);
  return true;
}

export function splitWppTableCellUnified(
  target: WppTableMutableTarget,
  focusRow: number,
  focusCol: number,
  splitColHeader: string
): "unmerged" | "split_column" {
  const mat = ensureTableMatrix(target);
  const rows = mat.length;
  const cols = Math.max(1, mat[0]?.length ?? 1);
  const safeRow = Math.max(0, Math.min(focusRow, rows - 1));
  const safeCol = Math.max(0, Math.min(focusCol, cols - 1));
  const existing = parseActiveWppMergeRanges(target.mergedCells, rows, cols);
  const hitIndex = existing.findIndex(
    (rg) => safeRow >= rg.minR && safeRow <= rg.maxR && safeCol >= rg.minC && safeCol <= rg.maxC
  );
  if (hitIndex >= 0) {
    const remaining = existing.filter((_item, idx) => idx !== hitIndex);
    target.mergedCells = serializeWppMergeRanges(remaining, rows, cols);
    return "unmerged";
  }
  const srcText = mat[safeRow]?.[safeCol] ?? "";
  const midPos = Math.ceil(srcText.length / 2);
  const hasSpace = srcText.includes(" ");
  const leftPart = hasSpace ? srcText.split(" ")[0] ?? "" : srcText.slice(0, midPos);
  const rightPart = hasSpace ? srcText.split(" ").slice(1).join(" ") : srcText.slice(midPos);
  insertWppTableColUnified(target, safeCol, "right", splitColHeader);
  if (mat[safeRow]) {
    mat[safeRow][safeCol] = leftPart;
    mat[safeRow][safeCol + 1] = rightPart;
  }
  return "split_column";
}

function escapeXmlRichText(raw: string): string {
  return sanitizeXml10Text(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeXmlRichText(encoded: string): string {
  return encoded.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(quot|apos|lt|gt|amp));/gi,
    (full, dec?: string, hex?: string, named?: string) => {
      if (dec !== undefined) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
      const low = (named ?? "").toLowerCase();
      if (low === "quot") return '"';
      if (low === "apos") return "'";
      if (low === "lt") return "<";
      if (low === "gt") return ">";
      if (low === "amp") return "&";
      return full;
    }
  );
}

function parseSingleRichRunProps(
  rPrAttrs: string,
  rPrBody: string,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>
): Omit<WppRichRun, "text"> {
  const szRaw = rPrAttrs.match(/\bsz="(\d+)"/i)?.[1];
  const baselineRaw = rPrAttrs.match(/\bbaseline="(-?\d+)"/i)?.[1];
  const baselineNum = baselineRaw ? Number.parseInt(baselineRaw, 10) : 0;
  const rawFace = rPrBody.match(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/i)?.[1];
  const fontFamily = resolveMajorOrMinorThemeFont(rawFace ? unescapeXmlRichText(rawFace) : undefined, themeCtx);
  const hlRgb = rPrBody.match(/<a:highlight>\s*<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
  const fillBody = rPrBody.replace(/<a:highlight>[\s\S]*?<\/a:highlight>/gi, "");
  return {
    ...(fontFamily ? { fontFamily } : {}),
    ...(szRaw ? { fontSizePt: Math.round(Number(szRaw) / 100) } : {}),
    textColor: resolveDrawingMlColorHex(fillBody, themeCtx, clrMap),
    ...(hlRgb ? { highlightHex: `#${hlRgb.toLowerCase()}` } : {}),
    ...(rPrAttrs ? {
      isBold: /\bb="(?:1|true)"/i.test(rPrAttrs) ? true : /\bb="(?:0|false)"/i.test(rPrAttrs) ? false : undefined,
      isItalic: /\bi="(?:1|true)"/i.test(rPrAttrs) ? true : /\bi="(?:0|false)"/i.test(rPrAttrs) ? false : undefined,
      isUnderline: /\bu="(?!none)[^"]+"/i.test(rPrAttrs) ? true : undefined,
      isStrikethrough: /\bstrike="(?!noStrike)[^"]+"/i.test(rPrAttrs) ? true : undefined
    } : {}),
    ...(rPrBody && /<a:outerShdw\b/i.test(rPrBody) ? { hasTextShadow: true } : {}),
    ...(baselineNum > 0 ? { scriptMode: "super" as const } : baselineNum < 0 ? { scriptMode: "sub" as const } : {})
  };
}

function parseParagraphPropsAndBullet(pInnerXml: string): Omit<WppRichParagraph, "runs"> {
  const pPrMatch = pInnerXml.match(/<a:pPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:pPr>)/i);
  const attrs = pPrMatch?.[1] ?? "";
  const body = pPrMatch?.[2] ?? "";
  const algn = attrs.match(/\balgn="([^"]+)"/i)?.[1];
  const lvlRaw = attrs.match(/\blvl="(\d+)"/i)?.[1];
  const spcVal = body.match(/<a:spcPct\b[^>]*\bval="(\d+)"/i)?.[1];
  const buCharAttr = body.match(/<a:buChar\b[^>]*\bchar="([^"]+)"/i)?.[1];
  const buAutoTag = body.match(/<a:buAutoNum\b([^>]*)\/?>/i)?.[1];
  const hasBuNone = /<a:buNone\b/i.test(body);
  const bulletMode: WppBulletMode | undefined = hasBuNone
    ? "none"
    : buAutoTag !== undefined
      ? "autoNum"
      : buCharAttr !== undefined
        ? "char"
        : undefined;
  const startAtRaw = buAutoTag?.match(/\bstartAt="(\d+)"/i)?.[1];
  return {
    textAlign: algn === "ctr" ? "center" : algn === "r" ? "right" : algn === "l" ? "left" : undefined,
    justifyMode: algn === "dist" ? "distribute" : algn === "just" ? "justify" : undefined,
    indentLevel: lvlRaw ? Number.parseInt(lvlRaw, 10) : undefined,
    lineSpacingRatio: spcVal ? Math.round((Number(spcVal) / 100000) * 100) / 100 : undefined,
    textDirection: /\brtl="(?:1|true)"/i.test(attrs) ? "rtl" : undefined,
    bulletMode,
    bulletChar: buCharAttr ? unescapeXmlRichText(buCharAttr) : undefined,
    bulletAutoNumType: buAutoTag?.match(/\btype="([^"]+)"/i)?.[1],
    bulletStartAt: startAtRaw ? Number.parseInt(startAtRaw, 10) : undefined
  };
}

export function parseOoxmlRichParagraphs(
  xmlChunk: string,
  themeCtx?: PptxThemeMasterContext,
  clrMap?: Readonly<Record<string, string>>,
  resolveRunHlink?: (rPrBody: string) => string | undefined
): WppRichParagraph[] {
  const paragraphs: WppRichParagraph[] = [];
  for (const pMatch of xmlChunk.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)) {
    const pInner = pMatch[1] ?? "";
    const runs: WppRichRun[] = [];
    const tokenRe = /<a:(r|fld)\b[^>]*>([\s\S]*?)<\/a:\1>|<a:br\b[^>]*\/?>/gi;
    for (let tok = tokenRe.exec(pInner); tok !== null; tok = tokenRe.exec(pInner)) {
      if (!tok[1]) {
        runs.push({ text: "\n" });
        continue;
      }
      const runBody = tok[2] ?? "";
      const tVal = runBody.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/i)?.[1];
      if (tVal === undefined) continue;
      const rPr = runBody.match(/<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/i);
      const rPrBody = rPr?.[2] ?? "";
      const hlinkUrl = resolveRunHlink ? resolveRunHlink(rPrBody) : undefined;
      runs.push({
        text: unescapeXmlRichText(tVal),
        ...parseSingleRichRunProps(rPr?.[1] ?? "", rPrBody, themeCtx, clrMap),
        ...(hlinkUrl ? { hyperlinkUrl: hlinkUrl } : {})
      });
    }
    const paraMeta = parseParagraphPropsAndBullet(pInner);
    if (runs.length > 0 || paraMeta.bulletMode !== undefined) {
      paragraphs.push({ ...paraMeta, runs: runs.length > 0 ? runs : [{ text: "" }] });
    }
  }
  return paragraphs;
}

export function flattenRichParagraphsToPlainText(paras?: readonly WppRichParagraph[]): string {
  if (!paras || paras.length === 0) return "";
  return paras.map((para) => para.runs.map((runItem) => runItem.text).join("")).join("\n");
}

export function resolveEffectiveRichParagraphsForText(
  richParas: readonly WppRichParagraph[] | undefined,
  plainText: string | undefined
): WppRichParagraph[] | undefined {
  if (!richParas || richParas.length === 0) return undefined;
  if (plainText === undefined || flattenRichParagraphsToPlainText(richParas) === plainText) {
    return richParas.map((para) => ({ ...para, runs: para.runs.map((runItem) => ({ ...runItem })) }));
  }
  const lines = plainText.split(/\r?\n/);
  return lines.map((lineText, idx) => {
    const templatePara = richParas[Math.min(idx, richParas.length - 1)]!;
    const templateRun = templatePara.runs[0] ?? { text: "" };
    return {
      ...templatePara,
      runs: [{ ...templateRun, text: lineText }]
    };
  });
}

function buildSolidHexXml(rawHex?: string): string {
  if (!rawHex) return "";
  const clean = rawHex.trim().replace(/^#/, "").toUpperCase();
  const hex6 = /^[0-9A-F]{3}$/.test(clean)
    ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
    : clean.slice(0, 6);
  return /^[0-9A-F]{6}$/.test(hex6) ? `<a:solidFill><a:srgbClr val="${hex6}"/></a:solidFill>` : "";
}

function serializeRichParagraphPropsXml(
  para: WppRichParagraph,
  fallbackOpts: {
    textAlign?: "left" | "center" | "right";
    justifyMode?: "justify" | "distribute";
    indentLevel?: number;
    lineSpacingRatio?: number;
    textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  }
): string {
  const attrs: string[] = [];
  const just = para.justifyMode ?? fallbackOpts.justifyMode;
  const align = para.textAlign ?? fallbackOpts.textAlign;
  if (just === "distribute") attrs.push('algn="dist"');
  else if (just === "justify") attrs.push('algn="just"');
  else if (align === "center") attrs.push('algn="ctr"');
  else if (align === "right") attrs.push('algn="r"');
  else if (align === "left") attrs.push('algn="l"');
  const lvl = para.indentLevel ?? fallbackOpts.indentLevel;
  if (lvl && lvl > 0) attrs.push(`lvl="${Math.min(8, Math.trunc(lvl))}"`);
  if ((para.textDirection ?? fallbackOpts.textDirection) === "rtl") attrs.push('rtl="1"');
  const children: string[] = [];
  const ratio = para.lineSpacingRatio ?? fallbackOpts.lineSpacingRatio;
  if (ratio && ratio > 0) children.push(`<a:lnSpc><a:spcPct val="${Math.round(ratio * 100000)}"/></a:lnSpc>`);
  if (para.bulletMode === "none") children.push("<a:buNone/>");
  else if (para.bulletMode === "char") children.push(`<a:buChar char="${escapeXmlRichText(para.bulletChar || "•")}"/>`);
  else if (para.bulletMode === "autoNum") {
    const startAttr = para.bulletStartAt && para.bulletStartAt > 1 ? ` startAt="${para.bulletStartAt}"` : "";
    children.push(`<a:buAutoNum type="${escapeXmlRichText(para.bulletAutoNumType || "arabicPeriod")}"${startAttr}/>`);
  }
  if (attrs.length === 0 && children.length === 0) return "";
  const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  return children.length > 0 ? `<a:pPr${attrStr}>${children.join("")}</a:pPr>` : `<a:pPr${attrStr}/>`;
}

export function serializeRichParagraphsToOoxmlNodes(
  paras: readonly WppRichParagraph[],
  runLang: string,
  defaultHundredthsPt: number,
  fallbackStyle: {
    fontFamily?: string;
    textColor?: string;
    highlightHex?: string;
    isBold?: boolean;
    isItalic?: boolean;
    isUnderline?: boolean;
    isStrikethrough?: boolean;
    hasTextShadow?: boolean;
    scriptMode?: "super" | "sub";
    textAlign?: "left" | "center" | "right";
    justifyMode?: "justify" | "distribute";
    indentLevel?: number;
    lineSpacingRatio?: number;
    textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
  },
  buildRunHlinkXml?: (hyperlinkUrl: string) => string
): string {
  return paras
    .map((para) => {
      const pPrXml = serializeRichParagraphPropsXml(para, fallbackStyle);
      const runNodes = (para.runs.length > 0 ? para.runs : [{ text: "" }])
        .map((runItem) => {
          const szVal = runItem.fontSizePt ? Math.round(runItem.fontSizePt * 100) : defaultHundredthsPt;
          const boldFlag = runItem.isBold ?? fallbackStyle.isBold;
          const italicFlag = runItem.isItalic ?? fallbackStyle.isItalic;
          const underFlag = runItem.isUnderline ?? (runItem.hyperlinkUrl ? true : fallbackStyle.isUnderline);
          const strikeFlag = runItem.isStrikethrough ?? fallbackStyle.isStrikethrough;
          const script = runItem.scriptMode ?? fallbackStyle.scriptMode;
          const baseAttr = script === "super" ? ' baseline="30000"' : script === "sub" ? ' baseline="-25000"' : "";
          const rAttrs = `lang="${runLang}" sz="${szVal}"${boldFlag ? ' b="1"' : ""}${italicFlag ? ' i="1"' : ""}${underFlag ? ' u="sng"' : ""}${strikeFlag ? ' strike="sngStrike"' : ""}${baseAttr}`;
          const fillXml = buildSolidHexXml(runItem.textColor ?? fallbackStyle.textColor);
          const hlClean = (runItem.highlightHex ?? fallbackStyle.highlightHex ?? "").replace(/^#/, "").toUpperCase();
          const hlXml = /^[0-9A-F]{6}$/.test(hlClean) ? `<a:highlight><a:srgbClr val="${hlClean}"/></a:highlight>` : "";
          const face = runItem.fontFamily ?? fallbackStyle.fontFamily;
          const fontXml = face ? `<a:latin typeface="${escapeXmlRichText(face)}"/><a:ea typeface="${escapeXmlRichText(face)}"/>` : "";
          const shadowXml = (runItem.hasTextShadow ?? fallbackStyle.hasTextShadow) ? `<a:effectLst><a:outerShdw blurRad="38100" dist="25400"/></a:effectLst>` : "";
          const hlinkXml = runItem.hyperlinkUrl && buildRunHlinkXml ? buildRunHlinkXml(runItem.hyperlinkUrl) : "";
          return `<a:r><a:rPr ${rAttrs}>${fillXml}${shadowXml}${hlXml}${fontXml}${hlinkXml}</a:rPr><a:t>${escapeXmlRichText(runItem.text)}</a:t></a:r>`;
        })
        .join("");
      return `<a:p>${pPrXml}${runNodes}</a:p>`;
    })
    .join("");
}

export function formatRichParagraphBulletPrefix(para: WppRichParagraph, paraIdx: number): string {
  if (para.bulletMode === "none" || !para.bulletMode) return "";
  if (para.bulletMode === "char") return `${para.bulletChar || "•"} `;
  const num = (para.bulletStartAt ?? 1) + paraIdx;
  const kind = (para.bulletAutoNumType ?? "arabicPeriod").toLowerCase();
  if (kind.includes("alpha") && kind.includes("uc")) return `${String.fromCharCode(64 + ((num - 1) % 26) + 1)}. `;
  if (kind.includes("alpha")) return `${String.fromCharCode(96 + ((num - 1) % 26) + 1)}. `;
  if (kind.includes("paren")) return `(${num}) `;
  return `${num}. `;
}

function attachRichParagraphDatasetMeta(pDiv: HTMLElement, para: WppRichParagraph, paraIdx: number): void {
  pDiv.dataset.wppPara = "1";
  pDiv.dataset.wppRichPara = String(paraIdx);
  if (para.bulletMode) pDiv.dataset.wppBulletMode = para.bulletMode;
  if (para.bulletChar) pDiv.dataset.wppBulletChar = para.bulletChar;
  if (para.bulletAutoNumType) pDiv.dataset.wppBulletAutoType = para.bulletAutoNumType;
  if (para.bulletStartAt !== undefined) pDiv.dataset.wppBulletStart = String(para.bulletStartAt);
  if (para.indentLevel !== undefined) pDiv.dataset.wppIndent = String(para.indentLevel);
  if (para.lineSpacingRatio !== undefined) pDiv.dataset.wppLineSpacing = String(para.lineSpacingRatio);
  if (para.textAlign) pDiv.dataset.wppAlign = para.textAlign;
  if (para.justifyMode) pDiv.dataset.wppJustify = para.justifyMode;
  if (para.textDirection) pDiv.dataset.wppDir = para.textDirection;
}

function buildRichRunSpanElement(runItem: WppRichRun): HTMLSpanElement {
  const span = document.createElement("span");
  span.dataset.wppRun = "1";
  const styles: string[] = [];
  if (runItem.fontFamily) { styles.push(`font-family:"${runItem.fontFamily}",sans-serif`); span.dataset.rFf = runItem.fontFamily; }
  if (runItem.fontSizePt) { styles.push(`font-size:${runItem.fontSizePt}pt`); span.dataset.rSz = String(runItem.fontSizePt); }
  if (runItem.textColor) { styles.push(`color:${runItem.textColor}`); span.dataset.rCol = runItem.textColor; }
  if (runItem.highlightHex) { styles.push(`background:${runItem.highlightHex}`); span.dataset.rHl = runItem.highlightHex; }
  if (runItem.isBold !== undefined) { styles.push(`font-weight:${runItem.isBold ? "700" : "400"}`); span.dataset.rB = runItem.isBold ? "1" : "0"; }
  if (runItem.isItalic !== undefined) { styles.push(`font-style:${runItem.isItalic ? "italic" : "normal"}`); span.dataset.rI = runItem.isItalic ? "1" : "0"; }
  const hasUnder = runItem.isUnderline ?? Boolean(runItem.hyperlinkUrl);
  if (runItem.isUnderline !== undefined) span.dataset.rU = runItem.isUnderline ? "1" : "0";
  if (runItem.isStrikethrough !== undefined) span.dataset.rS = runItem.isStrikethrough ? "1" : "0";
  if (runItem.hasTextShadow) span.dataset.rShdw = "1";
  if (runItem.scriptMode) span.dataset.rScript = runItem.scriptMode;
  if (runItem.hyperlinkUrl) {
    span.dataset.wppAction = runItem.hyperlinkUrl;
    span.dataset.wppHlink = runItem.hyperlinkUrl;
    styles.push("cursor:pointer");
  }
  const decors = [hasUnder ? "underline" : "", runItem.isStrikethrough ? "line-through" : ""].filter(Boolean);
  if (decors.length > 0) styles.push(`text-decoration:${decors.join(" ")}`);
  if (styles.length > 0) span.style.cssText = styles.join(";");
  span.textContent = runItem.text;
  return span;
}

export function populateDomWithRichParagraphs(
  editableEl: HTMLElement,
  paras: readonly WppRichParagraph[]
): void {
  editableEl.innerHTML = "";
  paras.forEach((para, paraIdx) => {
    const pDiv = document.createElement("div");
    attachRichParagraphDatasetMeta(pDiv, para, paraIdx);
    const alignCss = para.justifyMode ? "text-align:justify;" : para.textAlign ? `text-align:${para.textAlign};` : "";
    const padCss = para.indentLevel ? `padding-left:${para.indentLevel * 18}px;` : "";
    const lhCss = para.lineSpacingRatio ? `line-height:${para.lineSpacingRatio};` : "";
    pDiv.style.cssText = `margin:0;${alignCss}${padCss}${lhCss}`;
    const prefix = formatRichParagraphBulletPrefix(para, paraIdx);
    if (prefix) {
      const buSpan = document.createElement("span");
      buSpan.dataset.wppBulletPrefix = "1";
      buSpan.contentEditable = "false";
      buSpan.textContent = prefix;
      pDiv.appendChild(buSpan);
    }
    let hasNonEmptyText = false;
    para.runs.forEach((runItem) => {
      if (runItem.text.length > 0) hasNonEmptyText = true;
      pDiv.appendChild(buildRichRunSpanElement(runItem));
    });
    if (!hasNonEmptyText) {
      const placeholderBr = document.createElement("br");
      placeholderBr.dataset.wppEmptyBr = "1";
      pDiv.appendChild(placeholderBr);
    }
    editableEl.appendChild(pDiv);
  });
}

function normalizeCssColorToHex(rawCssColor: string | undefined): string | undefined {
  const trimmed = (rawCssColor ?? "").trim();
  if (!trimmed || trimmed === "transparent" || trimmed === "inherit") return undefined;
  if (trimmed.startsWith("#")) return trimmed.toLowerCase();
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!rgbMatch) return undefined;
  const toHex2 = (numStr: string): string => Math.max(0, Math.min(255, Number.parseInt(numStr, 10))).toString(16).padStart(2, "0");
  return `#${toHex2(rgbMatch[1])}${toHex2(rgbMatch[2])}${toHex2(rgbMatch[3])}`;
}

function parseInlineCssFontSizePt(rawFontSize: string | undefined): number | undefined {
  const trimmed = (rawFontSize ?? "").trim().toLowerCase();
  if (!trimmed) return undefined;
  const ptHit = trimmed.match(/^(\d+(?:\.\d+)?)pt$/);
  if (ptHit) return Math.round(Number.parseFloat(ptHit[1]) * 100) / 100;
  const pxHit = trimmed.match(/^(\d+(?:\.\d+)?)px$/);
  if (pxHit) return Math.round(Number.parseFloat(pxHit[1]) * 0.75 * 100) / 100;
  return undefined;
}

function resolveMergedElementRunStyle(el: HTMLElement, parentStyle: Omit<WppRichRun, "text">): Omit<WppRichRun, "text"> {
  const nextStyle: Omit<WppRichRun, "text"> = { ...parentStyle };
  const tagUp = el.tagName.toUpperCase();
  if (tagUp === "B" || tagUp === "STRONG") nextStyle.isBold = true;
  if (tagUp === "I" || tagUp === "EM") nextStyle.isItalic = true;
  if (tagUp === "U") nextStyle.isUnderline = true;
  if (tagUp === "S" || tagUp === "STRIKE" || tagUp === "DEL") nextStyle.isStrikethrough = true;
  const ds = el.dataset;
  const ffVal = ds.rFf || el.style.fontFamily?.replace(/["']/g, "").split(",")[0]?.trim();
  if (ffVal) nextStyle.fontFamily = ffVal;
  const szVal = ds.rSz ? Number.parseFloat(ds.rSz) : parseInlineCssFontSizePt(el.style.fontSize);
  if (szVal && Number.isFinite(szVal)) nextStyle.fontSizePt = szVal;
  const colVal = ds.rCol || normalizeCssColorToHex(el.style.color);
  if (colVal) nextStyle.textColor = colVal;
  const hlVal = ds.rHl || normalizeCssColorToHex(el.style.backgroundColor || el.style.background);
  if (hlVal) nextStyle.highlightHex = hlVal;
  const fw = el.style.fontWeight;
  if (ds.rB !== undefined) nextStyle.isBold = ds.rB === "1";
  else if (fw === "bold" || Number.parseInt(fw, 10) >= 600) nextStyle.isBold = true;
  else if (fw === "normal" || fw === "400") nextStyle.isBold = false;
  if (ds.rI !== undefined) nextStyle.isItalic = ds.rI === "1";
  else if (el.style.fontStyle === "italic") nextStyle.isItalic = true;
  const td = el.style.textDecoration || el.style.textDecorationLine || "";
  if (ds.rU !== undefined) nextStyle.isUnderline = ds.rU === "1";
  else if (td.includes("underline")) nextStyle.isUnderline = true;
  if (ds.rS !== undefined) nextStyle.isStrikethrough = ds.rS === "1";
  else if (td.includes("line-through")) nextStyle.isStrikethrough = true;
  if (ds.rShdw === "1") nextStyle.hasTextShadow = true;
  if (ds.rScript === "super" || ds.rScript === "sub") nextStyle.scriptMode = ds.rScript;
  const hrefAttr = tagUp === "A" ? el.getAttribute("href") : null;
  const hlink = ds.wppHlink || ds.wppAction || hrefAttr || undefined;
  if (hlink) nextStyle.hyperlinkUrl = hlink;
  return nextStyle;
}

function areRichRunStylesEqual(first: Omit<WppRichRun, "text">, second: Omit<WppRichRun, "text">): boolean {
  return (
    first.fontFamily === second.fontFamily &&
    first.fontSizePt === second.fontSizePt &&
    first.textColor === second.textColor &&
    first.highlightHex === second.highlightHex &&
    first.isBold === second.isBold &&
    first.isItalic === second.isItalic &&
    first.isUnderline === second.isUnderline &&
    first.isStrikethrough === second.isStrikethrough &&
    first.hasTextShadow === second.hasTextShadow &&
    first.scriptMode === second.scriptMode &&
    first.hyperlinkUrl === second.hyperlinkUrl
  );
}

function appendStyledTextToLineRuns(bucket: WppRichRun[], rawText: string, style: Omit<WppRichRun, "text">): void {
  const cleanText = rawText.replace(/\r\n/g, "\n");
  if (cleanText.length === 0) return;
  const prev = bucket[bucket.length - 1];
  if (prev && areRichRunStylesEqual(prev, style)) {
    prev.text += cleanText;
    return;
  }
  bucket.push({ ...style, text: cleanText });
}

function nodeHasFollowingVisibleContent(startNode: ChildNode): boolean {
  for (let sib = startNode.nextSibling; sib !== null; sib = sib.nextSibling) {
    if (sib.nodeType === 3 && (sib.nodeValue ?? "").length > 0) return true;
    if (sib.nodeType === 1) {
      const sibEl = sib as HTMLElement;
      if (sibEl.dataset?.wppBulletPrefix === "1" || sibEl.dataset?.wppEmptyBr === "1") continue;
      if (sibEl.tagName.toUpperCase() === "BR" || (sibEl.textContent ?? "").length > 0) return true;
    }
  }
  return false;
}

function collectInlineRunsSplittingBr(
  container: Node,
  inheritedStyle: Omit<WppRichRun, "text">,
  lineBuckets: WppRichRun[][]
): void {
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === 3) {
      const textStr = (child.nodeValue ?? "").replace(/\r\n/g, "\n");
      const parts = textStr.split("\n");
      parts.forEach((seg, segIdx) => {
        if (segIdx > 0) lineBuckets.push([]);
        appendStyledTextToLineRuns(lineBuckets[lineBuckets.length - 1]!, seg, inheritedStyle);
      });
      continue;
    }
    if (child.nodeType !== 1) continue;
    const childEl = child as HTMLElement;
    if (childEl.dataset?.wppBulletPrefix === "1" || childEl.dataset?.wppEmptyBr === "1") continue;
    if (childEl.tagName.toUpperCase() === "BR") {
      if (nodeHasFollowingVisibleContent(child)) {
        lineBuckets.push([]);
      }
      continue;
    }
    const nextStyle = resolveMergedElementRunStyle(childEl, inheritedStyle);
    collectInlineRunsSplittingBr(childEl, nextStyle, lineBuckets);
  }
}

function extractParagraphMetaFromBlockEl(
  blockEl: HTMLElement,
  prevParas?: readonly WppRichParagraph[]
): Omit<WppRichParagraph, "runs"> {
  const ds = blockEl.dataset;
  const origIdx = ds.wppRichPara !== undefined ? Number.parseInt(ds.wppRichPara, 10) : -1;
  const basePara = origIdx >= 0 && prevParas?.[origIdx] ? prevParas[origIdx] : undefined;
  const bulletMode = (ds.wppBulletMode as WppBulletMode | undefined) ?? basePara?.bulletMode;
  const indentNum = ds.wppIndent !== undefined ? Number.parseInt(ds.wppIndent, 10) : basePara?.indentLevel;
  const spcNum = ds.wppLineSpacing !== undefined ? Number.parseFloat(ds.wppLineSpacing) : basePara?.lineSpacingRatio;
  const startNum = ds.wppBulletStart !== undefined ? Number.parseInt(ds.wppBulletStart, 10) : basePara?.bulletStartAt;
  return {
    textAlign: (ds.wppAlign as WppRichParagraph["textAlign"]) ?? basePara?.textAlign,
    justifyMode: (ds.wppJustify as WppRichParagraph["justifyMode"]) ?? basePara?.justifyMode,
    indentLevel: indentNum !== undefined && Number.isFinite(indentNum) ? indentNum : undefined,
    lineSpacingRatio: spcNum !== undefined && Number.isFinite(spcNum) ? spcNum : undefined,
    textDirection: (ds.wppDir as WppRichParagraph["textDirection"]) ?? basePara?.textDirection,
    bulletMode,
    bulletChar: ds.wppBulletChar ?? basePara?.bulletChar,
    bulletAutoNumType: ds.wppBulletAutoType ?? basePara?.bulletAutoNumType,
    bulletStartAt: startNum !== undefined && Number.isFinite(startNum) ? startNum : undefined
  };
}

function extractPlainElementlessLines(
  editableEl: HTMLElement,
  prevParas?: readonly WppRichParagraph[]
): WppRichParagraph[] {
  const rawLines = (editableEl.textContent ?? "").replace(/\r\n/g, "\n").split("\n");
  return rawLines.map((lineText, idx) => {
    const tplPara = prevParas?.[Math.min(idx, (prevParas?.length ?? 1) - 1)];
    const tplRun = tplPara?.runs[0];
    const { text: _unusedPrevText, ...runStyle } = tplRun ?? { text: "" };
    const { runs: _unusedPrevRuns, ...paraMeta } = tplPara ?? { runs: [] };
    return { ...paraMeta, runs: [{ ...runStyle, text: lineText }] };
  });
}

export function extractRichParagraphsFromEditableDom(
  editableEl: HTMLElement,
  prevParas?: readonly WppRichParagraph[]
): WppRichParagraph[] {
  if (editableEl.children.length === 0) return extractPlainElementlessLines(editableEl, prevParas);
  const resultParas: WppRichParagraph[] = [];
  let inlineBuffer: WppRichRun[][] | null = null;
  const flushInlineBuffer = (): void => {
    if (!inlineBuffer) return;
    const fallbackMeta = prevParas?.[Math.min(resultParas.length, (prevParas?.length ?? 1) - 1)];
    const { runs: _unusedRuns, ...metaOnly } = fallbackMeta ?? { runs: [] };
    for (const runList of inlineBuffer) resultParas.push({ ...metaOnly, runs: runList.length > 0 ? runList : [{ text: "" }] });
    inlineBuffer = null;
  };
  for (const topNode of Array.from(editableEl.childNodes)) {
    if (topNode.nodeType === 1 && /^(?:DIV|P|LI)$/i.test((topNode as HTMLElement).tagName)) {
      flushInlineBuffer();
      const paraMeta = extractParagraphMetaFromBlockEl(topNode as HTMLElement, prevParas);
      const blockLines: WppRichRun[][] = [[]];
      collectInlineRunsSplittingBr(topNode, {}, blockLines);
      for (const runList of blockLines) resultParas.push({ ...paraMeta, runs: runList.length > 0 ? runList : [{ text: "" }] });
      continue;
    }
    if (!inlineBuffer) inlineBuffer = [[]];
    if (topNode.nodeType === 1 && (topNode as HTMLElement).tagName.toUpperCase() === "BR") {
      if (nodeHasFollowingVisibleContent(topNode)) inlineBuffer.push([]);
      continue;
    }
    const wrapper = document.createElement("span");
    wrapper.appendChild(topNode.cloneNode(true));
    collectInlineRunsSplittingBr(wrapper, {}, inlineBuffer);
  }
  flushInlineBuffer();
  return resultParas.length > 0 ? resultParas : [{ runs: [{ text: "" }] }];
}

const OOXML_TO_WPP_PRESET: Readonly<Record<string, WppShapePreset>> = {
  rect: "rect",
  ellipse: "oval",
  oval: "oval",
  roundrect: "roundRect",
  triangle: "triangle",
  rtriangle: "triangle",
  diamond: "diamond",
  star5: "star5",
  rightarrow: "rightArrow",
  quadarrow: "quadArrow",
  flowchartprocess: "flowchartProcess",
  flowchartdecision: "flowchartDecision",
  flowchartterminator: "flowchartTerminator",
  line: "line",
  straightconnector1: "straightConnector1",
  bentconnector2: "bentConnector3",
  bentconnector3: "bentConnector3",
  bentconnector4: "bentConnector3",
  bentconnector5: "bentConnector3",
  curvedconnector2: "curvedConnector3",
  curvedconnector3: "curvedConnector3",
  curvedconnector4: "curvedConnector3",
  curvedconnector5: "curvedConnector3"
};

const WPP_PRESET_TO_OOXML: Readonly<Record<WppShapePreset, string>> = {
  rect: "rect",
  oval: "ellipse",
  roundRect: "roundRect",
  triangle: "triangle",
  diamond: "diamond",
  star5: "star5",
  rightArrow: "rightArrow",
  quadArrow: "quadArrow",
  flowchartProcess: "flowChartProcess",
  flowchartDecision: "flowChartDecision",
  flowchartTerminator: "flowChartTerminator",
  line: "line",
  straightConnector1: "straightConnector1",
  bentConnector3: "bentConnector3",
  curvedConnector3: "curvedConnector3"
};

export function mapOoxmlPrstToWppPreset(
  prstVal: string,
  isConnector = false
): { shapePreset: WppShapePreset; rawOoxmlPreset?: string } {
  const clean = prstVal.trim();
  const mapped = OOXML_TO_WPP_PRESET[clean.toLowerCase()];
  if (mapped) {
    const canonicalOoxml = WPP_PRESET_TO_OOXML[mapped];
    return {
      shapePreset: mapped,
      ...(clean && clean !== canonicalOoxml ? { rawOoxmlPreset: clean } : {})
    };
  }
  return {
    shapePreset: isConnector ? "straightConnector1" : "rect",
    ...(clean ? { rawOoxmlPreset: clean } : {})
  };
}

export function mapWppPresetToOoxmlPrst(
  shapePreset?: WppShapePreset,
  rawOoxmlPreset?: string,
  isConnector = false
): string {
  if (rawOoxmlPreset && rawOoxmlPreset.trim()) return rawOoxmlPreset.trim();
  if (shapePreset) return WPP_PRESET_TO_OOXML[shapePreset] ?? "rect";
  return isConnector ? "straightConnector1" : "rect";
}

export function normalizeConnectorEndType(rawType?: string): WppConnectorEndType | undefined {
  if (!rawType) return undefined;
  const low = rawType.trim().toLowerCase();
  if (low === "none" || low === "triangle" || low === "stealth" || low === "diamond" || low === "oval" || low === "arrow") {
    return low;
  }
  return undefined;
}

export function inferWppShapePresetFromCommand(
  normCmd: string,
  payloadValue?: string
): {
  shapePreset: WppShapePreset;
  isConnector?: boolean;
  headEndType?: WppConnectorEndType;
  tailEndType?: WppConnectorEndType;
} {
  const token = `${normCmd} ${(payloadValue ?? "").toLowerCase()}`;
  if (token.includes("curvedconnector")) return { shapePreset: "curvedConnector3", isConnector: true, tailEndType: "triangle" };
  if (token.includes("bentconnector") || token.includes("elbow")) return { shapePreset: "bentConnector3", isConnector: true, tailEndType: "triangle" };
  if (token.includes("connector") || token.includes("linearrow")) {
    const biDir = token.includes("double") || token.includes("both");
    return { shapePreset: "straightConnector1", isConnector: true, headEndType: biDir ? "triangle" : "none", tailEndType: "triangle" };
  }
  if (token === "line" || token.includes("shape_line")) return { shapePreset: "line", isConnector: true, tailEndType: "none" };
  if (token.includes("quadarrow")) return { shapePreset: "quadArrow" };
  if (token.includes("rightarrow") || token.includes("arrow")) return { shapePreset: "rightArrow" };
  if (token.includes("star")) return { shapePreset: "star5" };
  if (token.includes("flowchartdecision")) return { shapePreset: "flowchartDecision" };
  if (token.includes("flowchartterminator")) return { shapePreset: "flowchartTerminator" };
  if (token.includes("flowchart")) return { shapePreset: "flowchartProcess" };
  if (token.includes("diamond")) return { shapePreset: "diamond" };
  if (token.includes("triangle")) return { shapePreset: "triangle" };
  if (token.includes("roundrect")) return { shapePreset: "roundRect" };
  if (token.includes("oval") || token.includes("ellipse") || token.includes("circle")) return { shapePreset: "oval" };
  return { shapePreset: "rect" };
}

export function isExtendedSvgShapePreset(preset?: WppShapePreset, isConnector?: boolean): boolean {
  if (isConnector) return true;
  if (!preset || preset === "rect" || preset === "oval" || preset === "roundRect") return false;
  return true;
}

function buildStar5PolygonPoints(width: number, height: number): Array<[number, number]> {
  const cx = width / 2;
  const cy = height / 2;
  const outerRx = width * 0.48;
  const outerRy = height * 0.48;
  const innerRx = outerRx * 0.382;
  const innerRy = outerRy * 0.382;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const rx = i % 2 === 0 ? outerRx : innerRx;
    const ry = i % 2 === 0 ? outerRy : innerRy;
    pts.push([Number((cx + Math.cos(angle) * rx).toFixed(2)), Number((cy + Math.sin(angle) * ry).toFixed(2))]);
  }
  return pts;
}

function buildQuadArrowPoints(width: number, height: number): Array<[number, number]> {
  const [cx, cy] = [width / 2, height / 2];
  const [hw, hh] = [width * 0.18, height * 0.18];
  const [barX, barY] = [width * 0.08, height * 0.08];
  return [
    [cx, 2], [cx + hw, hh + 2], [cx + barX, hh + 2], [cx + barX, cy - barY],
    [width - hw - 2, cy - barY], [width - hw - 2, cy - hh], [width - 2, cy],
    [width - hw - 2, cy + hh], [width - hw - 2, cy + barY], [cx + barX, cy + barY],
    [cx + barX, height - hh - 2], [cx + hw, height - hh - 2], [cx, height - 2],
    [cx - hw, height - hh - 2], [cx - barX, height - hh - 2], [cx - barX, cy + barY],
    [hw + 2, cy + barY], [hw + 2, cy + hh], [2, cy],
    [hw + 2, cy - hh], [hw + 2, cy - barY], [cx - barX, cy - barY],
    [cx - barX, hh + 2], [cx - hw, hh + 2]
  ];
}

function buildPolygonPointsForPreset(preset: WppShapePreset, width: number, height: number): Array<[number, number]> | null {
  if (preset === "triangle") return [[width / 2, 2], [width - 2, height - 2], [2, height - 2]];
  if (preset === "diamond" || preset === "flowchartDecision") {
    return [[width / 2, 2], [width - 2, height / 2], [width / 2, height - 2], [2, height / 2]];
  }
  if (preset === "star5") return buildStar5PolygonPoints(width, height);
  if (preset === "rightArrow") {
    const headX = width * 0.68;
    const shaftTop = height * 0.26;
    const shaftBot = height * 0.74;
    return [[2, shaftTop], [headX, shaftTop], [headX, 2], [width - 2, height / 2], [headX, height - 2], [headX, shaftBot], [2, shaftBot]];
  }
  if (preset === "quadArrow") return buildQuadArrowPoints(width, height);
  return null;
}

export function buildWppExtendedShapeSvgElement(opts: {
  layerId: string;
  widthPx: number;
  heightPx: number;
  shapePreset?: WppShapePreset;
  isConnector?: boolean;
  headEndType?: WppConnectorEndType;
  tailEndType?: WppConnectorEndType;
  fillHex?: string;
  borderHex?: string;
}): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const width = Math.max(8, opts.widthPx);
  const height = Math.max(8, opts.heightPx);
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.dataset.wppShapeSvg = "1";
  svg.dataset.wppPreset = opts.shapePreset ?? (opts.isConnector ? "straightConnector1" : "rect");
  svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;";
  const stroke = opts.borderHex && opts.borderHex !== "transparent" ? opts.borderHex : "#2563eb";
  const fill = opts.fillHex && opts.fillHex !== "transparent" ? opts.fillHex : "none";
  const isConn = Boolean(opts.isConnector || opts.shapePreset === "line" || opts.shapePreset?.includes("Connector"));
  if (isConn) {
    appendConnectorSvgContent(svg, ns, width, height, stroke, opts);
    return svg;
  }
  appendClosedPresetSvgContent(svg, ns, width, height, fill, stroke, opts.shapePreset ?? "rect");
  return svg;
}

function appendConnectorSvgContent(
  svg: SVGSVGElement,
  ns: string,
  width: number,
  height: number,
  stroke: string,
  opts: { layerId: string; shapePreset?: WppShapePreset; headEndType?: WppConnectorEndType; tailEndType?: WppConnectorEndType }
): void {
  const safeId = opts.layerId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const defs = document.createElementNS(ns, "defs");
  const makeMarker = (mId: string): Element => {
    const marker = document.createElementNS(ns, "marker");
    marker.setAttribute("id", mId);
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "8");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("orient", "auto-start-reverse");
    const tip = document.createElementNS(ns, "path");
    tip.setAttribute("d", "M 0 1 L 10 5 L 0 9 z");
    tip.setAttribute("fill", stroke);
    marker.appendChild(tip);
    return marker;
  };
  const hasHead = Boolean(opts.headEndType && opts.headEndType !== "none");
  const hasTail = Boolean(opts.tailEndType && opts.tailEndType !== "none");
  if (hasHead) defs.appendChild(makeMarker(`wpp-head-${safeId}`));
  if (hasTail) defs.appendChild(makeMarker(`wpp-tail-${safeId}`));
  if (hasHead || hasTail) svg.appendChild(defs);
  const path = document.createElementNS(ns, "path");
  const yStart = height <= 12 ? height / 2 : 2;
  const yEnd = height <= 12 ? height / 2 : height - 2;
  const midX = (width / 2).toFixed(1);
  const dAttr = opts.shapePreset === "bentConnector3"
    ? `M 2 ${yStart} L ${midX} ${yStart} L ${midX} ${yEnd} L ${width - 2} ${yEnd}`
    : opts.shapePreset === "curvedConnector3"
      ? `M 2 ${yStart} C ${midX} ${yStart}, ${midX} ${yEnd}, ${width - 2} ${yEnd}`
      : `M 2 ${yStart} L ${width - 2} ${yEnd}`;
  path.setAttribute("d", dAttr);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", stroke);
  path.setAttribute("stroke-width", "2");
  if (hasHead) path.setAttribute("marker-start", `url(#wpp-head-${safeId})`);
  if (hasTail) path.setAttribute("marker-end", `url(#wpp-tail-${safeId})`);
  svg.appendChild(path);
}

function appendClosedPresetSvgContent(
  svg: SVGSVGElement,
  ns: string,
  width: number,
  height: number,
  fill: string,
  stroke: string,
  preset: WppShapePreset
): void {
  const polyPts = buildPolygonPointsForPreset(preset, width, height);
  if (polyPts) {
    const poly = document.createElementNS(ns, "polygon");
    poly.setAttribute("points", polyPts.map((pt) => `${pt[0]},${pt[1]}`).join(" "));
    poly.setAttribute("fill", fill);
    poly.setAttribute("stroke", stroke);
    poly.setAttribute("stroke-width", "1.8");
    svg.appendChild(poly);
    return;
  }
  const rectEl = document.createElementNS(ns, "rect");
  rectEl.setAttribute("x", "2");
  rectEl.setAttribute("y", "2");
  rectEl.setAttribute("width", String(Math.max(2, width - 4)));
  rectEl.setAttribute("height", String(Math.max(2, height - 4)));
  if (preset === "flowchartTerminator") {
    const rx = Math.min(width, height) * 0.46;
    rectEl.setAttribute("rx", rx.toFixed(1));
    rectEl.setAttribute("ry", rx.toFixed(1));
  }
  rectEl.setAttribute("fill", fill);
  rectEl.setAttribute("stroke", stroke);
  rectEl.setAttribute("stroke-width", "1.8");
  svg.appendChild(rectEl);
}

function buildOvalPdfPathOp(boxX: number, boxY: number, boxW: number, boxH: number): string {
  const rx = boxW / 2;
  const ry = boxH / 2;
  const cx = boxX + rx;
  const cy = boxY + ry;
  const ox = rx * KAPPA_BEZIER;
  const oy = ry * KAPPA_BEZIER;
  return [
    `${(cx + rx).toFixed(2)} ${cy.toFixed(2)} m`,
    `${(cx + rx).toFixed(2)} ${(cy + oy).toFixed(2)} ${(cx + ox).toFixed(2)} ${(cy + ry).toFixed(2)} ${cx.toFixed(2)} ${(cy + ry).toFixed(2)} c`,
    `${(cx - ox).toFixed(2)} ${(cy + ry).toFixed(2)} ${(cx - rx).toFixed(2)} ${(cy + oy).toFixed(2)} ${(cx - rx).toFixed(2)} ${cy.toFixed(2)} c`,
    `${(cx - rx).toFixed(2)} ${(cy - oy).toFixed(2)} ${(cx - ox).toFixed(2)} ${(cy - ry).toFixed(2)} ${cx.toFixed(2)} ${(cy - ry).toFixed(2)} c`,
    `${(cx + ox).toFixed(2)} ${(cy - ry).toFixed(2)} ${(cx + rx).toFixed(2)} ${(cy - oy).toFixed(2)} ${(cx + rx).toFixed(2)} ${cy.toFixed(2)} c h`
  ].join(" ");
}

function buildRoundRectPdfPathOp(boxX: number, boxY: number, boxW: number, boxH: number, radius: number): string {
  const rad = Math.max(1, Math.min(radius, boxW / 2, boxH / 2));
  const kp = rad * KAPPA_BEZIER;
  const [x0, y0, x1, y1] = [boxX, boxY, boxX + boxW, boxY + boxH];
  return [
    `${(x0 + rad).toFixed(2)} ${y0.toFixed(2)} m`,
    `${(x1 - rad).toFixed(2)} ${y0.toFixed(2)} l`,
    `${(x1 - rad + kp).toFixed(2)} ${y0.toFixed(2)} ${x1.toFixed(2)} ${(y0 + rad - kp).toFixed(2)} ${x1.toFixed(2)} ${(y0 + rad).toFixed(2)} c`,
    `${x1.toFixed(2)} ${(y1 - rad).toFixed(2)} l`,
    `${x1.toFixed(2)} ${(y1 - rad + kp).toFixed(2)} ${(x1 - rad + kp).toFixed(2)} ${y1.toFixed(2)} ${(x1 - rad).toFixed(2)} ${y1.toFixed(2)} c`,
    `${(x0 + rad).toFixed(2)} ${y1.toFixed(2)} l`,
    `${(x0 + rad - kp).toFixed(2)} ${y1.toFixed(2)} ${x0.toFixed(2)} ${(y1 - rad + kp).toFixed(2)} ${x0.toFixed(2)} ${(y1 - rad).toFixed(2)} c`,
    `${x0.toFixed(2)} ${(y0 + rad).toFixed(2)} l`,
    `${x0.toFixed(2)} ${(y0 + rad - kp).toFixed(2)} ${(x0 + rad - kp).toFixed(2)} ${y0.toFixed(2)} ${(x0 + rad).toFixed(2)} ${y0.toFixed(2)} c h`
  ].join(" ");
}

function appendPdfArrowHead(ops: string[], tipX: number, tipY: number, fromX: number, fromY: number, strokeRgb: string): void {
  const angle = Math.atan2(tipY - fromY, tipX - fromX);
  const headLen = 7;
  const spread = 0.48;
  const p1x = (tipX - headLen * Math.cos(angle - spread)).toFixed(2);
  const p1y = (tipY - headLen * Math.sin(angle - spread)).toFixed(2);
  const p2x = (tipX - headLen * Math.cos(angle + spread)).toFixed(2);
  const p2y = (tipY - headLen * Math.sin(angle + spread)).toFixed(2);
  ops.push(`q ${strokeRgb} rg ${tipX.toFixed(2)} ${tipY.toFixed(2)} m ${p1x} ${p1y} l ${p2x} ${p2y} l h f Q`);
}

export function buildWppShapeVectorPdfOps(
  shapeSpec: {
    shapePreset?: WppShapePreset;
    isConnector?: boolean;
    headEndType?: WppConnectorEndType;
    tailEndType?: WppConnectorEndType;
  },
  rect: { boxX: number; boxY: number; boxW: number; boxH: number },
  fillRgb: string | null,
  strokeRgb: string | null
): string[] {
  const ops: string[] = [];
  const { boxX, boxY, boxW, boxH } = rect;
  const preset = shapeSpec.shapePreset ?? (shapeSpec.isConnector ? "straightConnector1" : "rect");
  const isConn = Boolean(shapeSpec.isConnector || preset === "line" || preset.includes("Connector"));
  if (isConn) {
    const lineRgb = strokeRgb ?? "0.145 0.388 0.922";
    const startX = boxX;
    const startY = boxH <= 8 ? boxY + boxH / 2 : boxY + boxH;
    const endX = boxX + boxW;
    const endY = boxH <= 8 ? boxY + boxH / 2 : boxY;
    const midX = boxX + boxW / 2;
    const pathCmd = preset === "bentConnector3"
      ? `${startX.toFixed(2)} ${startY.toFixed(2)} m ${midX.toFixed(2)} ${startY.toFixed(2)} l ${midX.toFixed(2)} ${endY.toFixed(2)} l ${endX.toFixed(2)} ${endY.toFixed(2)} l S`
      : preset === "curvedConnector3"
        ? `${startX.toFixed(2)} ${startY.toFixed(2)} m ${midX.toFixed(2)} ${startY.toFixed(2)} ${midX.toFixed(2)} ${endY.toFixed(2)} ${endX.toFixed(2)} ${endY.toFixed(2)} c S`
        : `${startX.toFixed(2)} ${startY.toFixed(2)} m ${endX.toFixed(2)} ${endY.toFixed(2)} l S`;
    ops.push(`q ${lineRgb} RG 1.5 w ${pathCmd} Q`);
    if (shapeSpec.headEndType && shapeSpec.headEndType !== "none") appendPdfArrowHead(ops, startX, startY, midX, startY, lineRgb);
    if (shapeSpec.tailEndType && shapeSpec.tailEndType !== "none") appendPdfArrowHead(ops, endX, endY, midX, endY, lineRgb);
    return ops;
  }
  let pathOp = `${boxX} ${boxY} ${boxW} ${boxH} re`;
  if (preset === "oval") pathOp = buildOvalPdfPathOp(boxX, boxY, boxW, boxH);
  else if (preset === "roundRect" || preset === "flowchartTerminator") {
    pathOp = buildRoundRectPdfPathOp(boxX, boxY, boxW, boxH, preset === "flowchartTerminator" ? Math.min(boxW, boxH) * 0.45 : 12);
  } else {
    const polyPts = buildPolygonPointsForPreset(preset, boxW, boxH);
    if (polyPts && polyPts.length >= 3) {
      const mapped = polyPts.map((pt, idx) => `${(boxX + pt[0]).toFixed(2)} ${(boxY + boxH - pt[1]).toFixed(2)} ${idx === 0 ? "m" : "l"}`);
      pathOp = `${mapped.join(" ")} h`;
    }
  }
  if (fillRgb) ops.push(`q ${fillRgb} rg ${pathOp} f Q`);
  if (strokeRgb) ops.push(`q ${strokeRgb} RG 1.2 w ${pathOp} S Q`);
  return ops;
}
