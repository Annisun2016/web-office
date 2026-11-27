/**
 * 电子表格 (ET) 特殊工作表名转义、局部名称编解码、结构化智能表引用与隐式交集/动态范围算子辅助模块
 */

import type { EtCalcValue, EtRangeRefMeta, EtScalar } from "./EtExtendedFunctions";

const ASCII_LETTER_A = 65;
const MAX_SHEET_ROW = 1_048_576;
const MAX_SHEET_COL_ZERO = 16_383;
const SIMPLE_BARE_SHEET_RE = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_.\u4e00-\u9fa5]*$/;

export interface EtCalcTableMeta {
  id?: string;
  displayName: string;
  range: string;
  hasHeaderRow: boolean;
  hasTotalRow: boolean;
}

function parseSimpleA1Coord(coord: string): { row: number; col: number } | null {
  const match = coord.trim().replace(/\$/g, "").toUpperCase().match(/^([A-Z]{1,3})(\d+)$/);
  if (!match || match[2].startsWith("0")) return null;
  let colIdx = 0;
  for (let i = 0; i < match[1].length; i += 1) {
    colIdx = colIdx * 26 + (match[1].charCodeAt(i) - ASCII_LETTER_A + 1);
  }
  const col = colIdx - 1;
  const row = Number.parseInt(match[2], 10);
  if (col < 0 || col > MAX_SHEET_COL_ZERO || row < 1 || row > MAX_SHEET_ROW) return null;
  return { row, col };
}

function formatSimpleA1Coord(row: number, col: number): string {
  let num = Math.max(0, col) + 1;
  let letters = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(ASCII_LETTER_A + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return `${letters}${Math.max(1, row)}`;
}

export function findLastUnquotedBangIndex(rawText: string): number {
  let inSingle = false;
  let inDouble = false;
  let lastBang = -1;
  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i];
    if (inSingle) {
      if (ch === "'" && rawText[i + 1] === "'") i += 1;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && rawText[i + 1] === '"') i += 1;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "!") lastBang = i;
  }
  return lastBang;
}

export function unquoteAndUnescapeSheetName(rawSheetPart: string): string {
  const trimmed = rawSheetPart.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed.replace(/''/g, "'");
}

export function quoteSheetNameIfNeeded(sheetName: string): string {
  const cleanName = sheetName.trim();
  if (!cleanName) return "''";
  const upper = cleanName.toUpperCase();
  if (SIMPLE_BARE_SHEET_RE.test(cleanName) && upper !== "TRUE" && upper !== "FALSE") {
    return cleanName;
  }
  return `'${cleanName.replace(/'/g, "''")}'`;
}

export function formatScopedDefinedNameKey(sheetName: string, bareName: string): string {
  const cleanSheet = sheetName.trim();
  const needsQuotedScope = cleanSheet.includes("!") || cleanSheet.startsWith("'") || cleanSheet.endsWith("'");
  const prefix = needsQuotedScope ? `'${cleanSheet.replace(/'/g, "''")}'` : cleanSheet;
  return `${prefix}!${bareName.trim()}`;
}

export function splitScopedDefinedNameKey(rawKey: string): { scopeSheetName?: string; bareName: string } {
  const trimmedKey = rawKey.trim();
  const bangIdx = trimmedKey.startsWith("'") ? findLastUnquotedBangIndex(trimmedKey) : trimmedKey.indexOf("!");
  if (bangIdx > 0) {
    return {
      scopeSheetName: unquoteAndUnescapeSheetName(trimmedKey.slice(0, bangIdx)),
      bareName: trimmedKey.slice(bangIdx + 1).trim()
    };
  }
  return { bareName: trimmedKey };
}

export function splitSqrefSegmentsPreservingQuotes(rawSqref: string): string[] {
  const segments: string[] = [];
  let current = "";
  let inSingleQuote = false;
  for (let i = 0; i < rawSqref.length; i += 1) {
    const ch = rawSqref[i];
    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && rawSqref[i + 1] === "'") {
        current += "'";
        i += 1;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        segments.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export function split3DSheetSpanNames(sheetSpanText: string): [string, string] | null {
  const trimmed = sheetSpanText.trim();
  let inSingle = false;
  let splitColon = -1;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inSingle) {
      if (ch === "'" && trimmed[i + 1] === "'") i += 1;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === ":") {
      splitColon = i;
      break;
    }
  }
  if (splitColon > 0 && splitColon < trimmed.length - 1) {
    return [
      unquoteAndUnescapeSheetName(trimmed.slice(0, splitColon)),
      unquoteAndUnescapeSheetName(trimmed.slice(splitColon + 1))
    ];
  }
  const unquoted = unquoteAndUnescapeSheetName(trimmed);
  const innerColon = unquoted.indexOf(":");
  if (innerColon > 0 && innerColon < unquoted.length - 1) {
    return [unquoted.slice(0, innerColon).trim(), unquoted.slice(innerColon + 1).trim()];
  }
  return null;
}

function scanBalancedBracketSegment(expr: string, bracketStart: number): number {
  if (expr[bracketStart] !== "[") return -1;
  let depth = 0;
  for (let i = bracketStart; i < expr.length; i += 1) {
    if (expr[i] === "'" && i + 1 < expr.length) {
      i += 1;
      continue;
    }
    if (expr[i] === "[") depth += 1;
    else if (expr[i] === "]") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

export function tryReadStructuredTableRefToken(
  expr: string,
  cursor: number
): { rawStruct: string; nextPos: number } | null {
  if (expr[cursor] === "[") {
    const bracketEnd = scanBalancedBracketSegment(expr, cursor);
    if (bracketEnd < 0) return null;
    const afterText = expr.slice(bracketEnd);
    if (/^[^![\],()+\-*/^&=<>:\s]*!/.test(afterText)) return null;
    return { rawStruct: expr.slice(cursor, bracketEnd), nextPos: bracketEnd };
  }
  const idMatch = expr.slice(cursor).match(/^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*/);
  if (!idMatch) return null;
  const bracketStart = cursor + idMatch[0].length;
  if (expr[bracketStart] !== "[") return null;
  const bracketEnd = scanBalancedBracketSegment(expr, bracketStart);
  if (bracketEnd < 0) return null;
  return { rawStruct: expr.slice(cursor, bracketEnd), nextPos: bracketEnd };
}

interface LocatedTableContext {
  table: EtCalcTableMeta;
  sheetName?: string;
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

function parseTableBounds(table: EtCalcTableMeta, sheetName?: string): LocatedTableContext | null {
  const bangIdx = findLastUnquotedBangIndex(table.range);
  const coordPart = (bangIdx >= 0 ? table.range.slice(bangIdx + 1) : table.range).replace(/\$/g, "").toUpperCase();
  const parts = coordPart.split(":");
  const startPos = parseSimpleA1Coord(parts[0] ?? "");
  const endPos = parseSimpleA1Coord(parts[1] ?? parts[0] ?? "");
  if (!startPos || !endPos) return null;
  return {
    table,
    sheetName,
    minRow: Math.min(startPos.row, endPos.row),
    maxRow: Math.max(startPos.row, endPos.row),
    minCol: Math.min(startPos.col, endPos.col),
    maxCol: Math.max(startPos.col, endPos.col)
  };
}

function locateStructuredRefTable(
  explicitTableName: string,
  selfCoord: string | undefined,
  currentSheetName: string | undefined,
  currentSheetTables?: readonly EtCalcTableMeta[],
  tablesBySheet?: Readonly<Record<string, readonly EtCalcTableMeta[] | undefined>>
): { ctx?: LocatedTableContext; err?: string } {
  if (explicitTableName) {
    const targetLower = explicitTableName.trim().toLowerCase();
    for (const tbl of currentSheetTables ?? []) {
      if (tbl.displayName.trim().toLowerCase() === targetLower) {
        const parsed = parseTableBounds(tbl, currentSheetName);
        return parsed ? { ctx: parsed } : { err: "#REF!" };
      }
    }
    for (const [shName, list] of Object.entries(tablesBySheet ?? {})) {
      const hit = (list ?? []).find((tbl) => tbl.displayName.trim().toLowerCase() === targetLower);
      if (hit) {
        const parsed = parseTableBounds(hit, shName);
        return parsed ? { ctx: parsed } : { err: "#REF!" };
      }
    }
    return { err: "#REF!" };
  }
  const selfPos = selfCoord ? parseSimpleA1Coord(selfCoord) : null;
  if (!selfPos) return { err: "#VALUE!" };
  const candidateList = currentSheetTables ?? (currentSheetName ? tablesBySheet?.[currentSheetName] : undefined) ?? [];
  for (const tbl of candidateList) {
    const parsed = parseTableBounds(tbl, currentSheetName);
    if (parsed && selfPos.row >= parsed.minRow && selfPos.row <= parsed.maxRow && selfPos.col >= parsed.minCol && selfPos.col <= parsed.maxCol) {
      return { ctx: parsed };
    }
  }
  return { err: "#VALUE!" };
}

function parseStructuredSpecifiers(bracketBody: string): { section: string; colStart?: string; colEnd?: string; isThisRow: boolean } {
  let inner = bracketBody.trim();
  if (inner.startsWith("[") && inner.endsWith("]")) inner = inner.slice(1, -1).trim();
  if (!inner.startsWith("[")) {
    if (inner.startsWith("@")) {
      const colRaw = inner.slice(1).trim().replace(/^\[|\]$/g, "");
      return { section: "#THIS ROW", colStart: colRaw || undefined, colEnd: colRaw || undefined, isThisRow: true };
    }
    if (inner.startsWith("#")) return { section: inner.toUpperCase(), isThisRow: inner.toUpperCase() === "#THIS ROW" };
    return { section: "#DATA", colStart: inner, colEnd: inner, isThisRow: false };
  }
  const items: string[] = [];
  let cursor = 0;
  while (cursor < inner.length) {
    if (inner[cursor] === "[") {
      const endPos = scanBalancedBracketSegment(inner, cursor);
      if (endPos < 0) break;
      items.push(inner.slice(cursor + 1, endPos - 1).trim());
      cursor = endPos;
    } else cursor += 1;
  }
  let section = "#DATA";
  let isThisRow = false;
  const cols: string[] = [];
  for (const item of items) {
    const upper = item.toUpperCase();
    if (upper === "#ALL" || upper === "#DATA" || upper === "#HEADERS" || upper === "#TOTALS" || upper === "#THIS ROW" || upper === "@") {
      section = upper === "@" ? "#THIS ROW" : upper;
      if (section === "#THIS ROW") isThisRow = true;
    } else cols.push(item);
  }
  return { section, colStart: cols[0], colEnd: cols[cols.length - 1] ?? cols[0], isThisRow };
}

function findTableColumnIndex(
  ctx: LocatedTableContext,
  colName: string,
  resolveHeaderText: (coord: string, sheetName?: string) => string
): number {
  const cleanTarget = colName.replace(/'(.)/g, "$1").trim().toLowerCase();
  for (let colIdx = ctx.minCol; colIdx <= ctx.maxCol; colIdx += 1) {
    const hdrText = ctx.table.hasHeaderRow
      ? resolveHeaderText(formatSimpleA1Coord(ctx.minRow, colIdx), ctx.sheetName).trim()
      : `column${colIdx - ctx.minCol + 1}`;
    const fallbackEn = `column${colIdx - ctx.minCol + 1}`;
    const fallbackZh = `列${colIdx - ctx.minCol + 1}`;
    const normHdr = (hdrText || fallbackEn).toLowerCase();
    if (normHdr === cleanTarget || (!hdrText && fallbackZh === cleanTarget)) return colIdx;
  }
  return -1;
}

function resolveTableSectionRows(
  ctx: LocatedTableContext,
  section: string,
  isThisRow: boolean,
  selfCoord: string | undefined,
  currentSheetName: string | undefined
): { startRow: number; endRow: number } | string {
  const dataStart = ctx.table.hasHeaderRow ? ctx.minRow + 1 : ctx.minRow;
  const dataEnd = ctx.table.hasTotalRow ? ctx.maxRow - 1 : ctx.maxRow;
  if (isThisRow || section === "#THIS ROW") {
    const selfPos = selfCoord ? parseSimpleA1Coord(selfCoord) : null;
    const sameSheet = !ctx.sheetName || !currentSheetName || ctx.sheetName.trim().toLowerCase() === currentSheetName.trim().toLowerCase();
    if (!selfPos || !sameSheet || selfPos.row < dataStart || selfPos.row > dataEnd) return "#VALUE!";
    return { startRow: selfPos.row, endRow: selfPos.row };
  }
  if (section === "#ALL") return { startRow: ctx.minRow, endRow: ctx.maxRow };
  if (section === "#HEADERS") return ctx.table.hasHeaderRow ? { startRow: ctx.minRow, endRow: ctx.minRow } : "#REF!";
  if (section === "#TOTALS") return ctx.table.hasTotalRow ? { startRow: ctx.maxRow, endRow: ctx.maxRow } : "#REF!";
  return dataStart <= dataEnd ? { startRow: dataStart, endRow: dataEnd } : "#REF!";
}

export function resolveStructuredTableReferenceMeta(
  rawStructToken: string,
  selfCoord: string | undefined,
  currentSheetName: string | undefined,
  currentSheetTables: readonly EtCalcTableMeta[] | undefined,
  tablesBySheet: Readonly<Record<string, readonly EtCalcTableMeta[] | undefined>> | undefined,
  resolveHeaderText: (coord: string, sheetName?: string) => string
): { meta?: EtRangeRefMeta; err?: string } {
  const firstBracket = rawStructToken.indexOf("[");
  if (firstBracket < 0) return { err: "#REF!" };
  const explicitTable = rawStructToken.slice(0, firstBracket).trim();
  const located = locateStructuredRefTable(explicitTable, selfCoord, currentSheetName, currentSheetTables, tablesBySheet);
  if (located.err || !located.ctx) return { err: located.err ?? "#REF!" };
  const ctx = located.ctx;
  const spec = parseStructuredSpecifiers(rawStructToken.slice(firstBracket));
  const rowSpan = resolveTableSectionRows(ctx, spec.section, spec.isThisRow, selfCoord, currentSheetName);
  if (typeof rowSpan === "string") return { err: rowSpan };
  let startCol = ctx.minCol;
  let endCol = ctx.maxCol;
  if (spec.colStart !== undefined) {
    const c1 = findTableColumnIndex(ctx, spec.colStart, resolveHeaderText);
    const c2 = spec.colEnd !== undefined ? findTableColumnIndex(ctx, spec.colEnd, resolveHeaderText) : c1;
    if (c1 < 0 || c2 < 0) return { err: "#REF!" };
    startCol = Math.min(c1, c2);
    endCol = Math.max(c1, c2);
  }
  return {
    meta: {
      sheetName: ctx.sheetName,
      startCoord: formatSimpleA1Coord(rowSpan.startRow, startCol),
      endCoord: formatSimpleA1Coord(rowSpan.endRow, endCol)
    }
  };
}

export function applyImplicitIntersectionOperator(
  operandVal: EtCalcValue,
  operandAreas: EtRangeRefMeta[] | null,
  selfCoord: string | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar
): EtCalcValue {
  if (operandAreas && operandAreas.length > 0) {
    if (operandAreas.length > 1) return "#VALUE!";
    const area = operandAreas[0]!;
    if (area.sheetName?.includes(":")) return "#VALUE!";
    const p1 = parseSimpleA1Coord(area.startCoord);
    const p2 = parseSimpleA1Coord(area.endCoord);
    if (!p1 || !p2) return "#REF!";
    const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
    const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
    if (minR === maxR && minC === maxC) return resolveCell(formatSimpleA1Coord(minR, minC), area.sheetName);
    const selfPos = selfCoord ? parseSimpleA1Coord(selfCoord) : null;
    if (!selfPos) return "#VALUE!";
    if (minC === maxC && selfPos.row >= minR && selfPos.row <= maxR) {
      return resolveCell(formatSimpleA1Coord(selfPos.row, minC), area.sheetName);
    }
    if (minR === maxR && selfPos.col >= minC && selfPos.col <= maxC) {
      return resolveCell(formatSimpleA1Coord(minR, selfPos.col), area.sheetName);
    }
    return "#VALUE!";
  }
  if (!Array.isArray(operandVal)) return operandVal;
  if (operandVal.length === 1 && !Array.isArray(operandVal[0])) return operandVal[0]!;
  if (operandVal.length === 1 && Array.isArray(operandVal[0]) && operandVal[0].length === 1) return operandVal[0][0]!;
  return "#VALUE!";
}

export function combineRangeOperatorEndpoints(
  leftVal: EtCalcValue,
  leftAreas: EtRangeRefMeta[] | null,
  rightVal: EtCalcValue,
  rightAreas: EtRangeRefMeta[] | null,
  currentSheetName?: string
): { meta?: EtRangeRefMeta; err?: string } {
  if (!leftAreas && typeof leftVal === "string" && leftVal.startsWith("#")) return { err: leftVal };
  if (!rightAreas && typeof rightVal === "string" && rightVal.startsWith("#")) return { err: rightVal };
  if (!leftAreas || leftAreas.length !== 1 || !rightAreas || rightAreas.length !== 1) return { err: "#VALUE!" };
  const leftMeta = leftAreas[0]!;
  const rightMeta = rightAreas[0]!;
  if (leftMeta.sheetName?.includes(":") || rightMeta.sheetName?.includes(":")) return { err: "#VALUE!" };
  const normSh = (sh?: string): string => unquoteAndUnescapeSheetName(sh ?? currentSheetName ?? "").toLowerCase();
  if (leftMeta.sheetName && rightMeta.sheetName && normSh(leftMeta.sheetName) !== normSh(rightMeta.sheetName)) {
    return { err: "#VALUE!" };
  }
  if ((leftMeta.sheetName || rightMeta.sheetName) && currentSheetName && normSh(leftMeta.sheetName) !== normSh(rightMeta.sheetName)) {
    if (leftMeta.sheetName && rightMeta.sheetName) return { err: "#VALUE!" };
  }
  const lp1 = parseSimpleA1Coord(leftMeta.startCoord);
  const lp2 = parseSimpleA1Coord(leftMeta.endCoord);
  const rp1 = parseSimpleA1Coord(rightMeta.startCoord);
  const rp2 = parseSimpleA1Coord(rightMeta.endCoord);
  if (!lp1 || !lp2 || !rp1 || !rp2) return { err: "#REF!" };
  const minR = Math.min(lp1.row, lp2.row, rp1.row, rp2.row);
  const maxR = Math.max(lp1.row, lp2.row, rp1.row, rp2.row);
  const minC = Math.min(lp1.col, lp2.col, rp1.col, rp2.col);
  const maxC = Math.max(lp1.col, lp2.col, rp1.col, rp2.col);
  return {
    meta: {
      sheetName: leftMeta.sheetName ?? rightMeta.sheetName,
      startCoord: formatSimpleA1Coord(minR, minC),
      endCoord: formatSimpleA1Coord(maxR, maxC)
    }
  };
}

function mapFormulaOutsideQuotes(rawFormula: string, transform: (chunk: string) => string): string {
  if (!rawFormula.startsWith("=")) return rawFormula;
  let out = "=";
  let cursor = 1;
  let segStart = 1;
  while (cursor < rawFormula.length) {
    if (rawFormula[cursor] === '"') {
      out += transform(rawFormula.slice(segStart, cursor));
      let quoteEnd = cursor + 1;
      while (quoteEnd < rawFormula.length) {
        if (rawFormula[quoteEnd] === '"' && rawFormula[quoteEnd + 1] === '"') quoteEnd += 2;
        else if (rawFormula[quoteEnd] === '"') { quoteEnd += 1; break; }
        else quoteEnd += 1;
      }
      out += rawFormula.slice(cursor, quoteEnd);
      cursor = quoteEnd;
      segStart = cursor;
      continue;
    }
    cursor += 1;
  }
  out += transform(rawFormula.slice(segStart));
  return out;
}

export function renameTableInFormulaString(rawFormula: string, oldTableName: string, newTableName: string): string {
  const cleanOld = oldTableName.trim();
  const cleanNew = newTableName.trim();
  if (!cleanOld || !cleanNew || cleanOld.toLowerCase() === cleanNew.toLowerCase()) return rawFormula;
  const escapedOld = cleanOld.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^A-Za-z0-9_.\\u4e00-\\u9fff])(${escapedOld})(?=\\[)`, "gi");
  return mapFormulaOutsideQuotes(rawFormula, (chunk) =>
    chunk.replace(pattern, (_full, prefix: string) => `${prefix}${cleanNew}`)
  );
}

function replaceColInsideBracketSpec(bracketSpec: string, oldLower: string, newColName: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < bracketSpec.length) {
    if (bracketSpec[cursor] === "[") {
      const endIdx = scanBalancedBracketSegment(bracketSpec, cursor);
      if (endIdx < 0) { out += bracketSpec.slice(cursor); break; }
      const inner = bracketSpec.slice(cursor + 1, endIdx - 1);
      if (inner.includes("[")) {
        out += `[${replaceColInsideBracketSpec(inner, oldLower, newColName)}]`;
      } else if (inner.startsWith("@")) {
        const rest = inner.slice(1).trim();
        out += rest.toLowerCase() === oldLower ? `[@${newColName}]` : bracketSpec.slice(cursor, endIdx);
      } else if (inner.trim().toLowerCase() === oldLower) {
        out += `[${newColName}]`;
      } else {
        out += bracketSpec.slice(cursor, endIdx);
      }
      cursor = endIdx;
    } else {
      out += bracketSpec[cursor];
      cursor += 1;
    }
  }
  return out;
}

export function renameTableColumnInFormulaString(
  rawFormula: string,
  tableName: string,
  oldColName: string,
  newColName: string,
  isSameTableCell: boolean
): string {
  const oldLower = oldColName.trim().toLowerCase();
  const cleanNew = newColName.trim();
  if (!oldLower || !cleanNew || oldLower === cleanNew.toLowerCase()) return rawFormula;
  const tableLower = tableName.trim().toLowerCase();
  return mapFormulaOutsideQuotes(rawFormula, (chunk) => {
    let result = "";
    let cursor = 0;
    while (cursor < chunk.length) {
      const tok = tryReadStructuredTableRefToken(chunk, cursor);
      if (!tok) { result += chunk[cursor]; cursor += 1; continue; }
      const brkIdx = tok.rawStruct.indexOf("[");
      const prefixTbl = tok.rawStruct.slice(0, brkIdx).trim();
      const specPart = tok.rawStruct.slice(brkIdx);
      if ((prefixTbl && prefixTbl.toLowerCase() === tableLower) || (!prefixTbl && isSameTableCell)) {
        result += `${prefixTbl}${replaceColInsideBracketSpec(specPart, oldLower, cleanNew)}`;
      } else {
        result += tok.rawStruct;
      }
      cursor = tok.nextPos;
    }
    return result;
  });
}

export function renameTableAcrossWorkbook(
  sheets: ReadonlyArray<{ cells: Record<string, string>; runtimeObjects?: { tables?: EtCalcTableMeta[] } }>,
  definedNames: Record<string, string> | undefined,
  oldTableName: string,
  newTableName: string
): void {
  const cleanOld = oldTableName.trim();
  const cleanNew = newTableName.trim();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;
  for (const sh of sheets) {
    for (const tbl of sh.runtimeObjects?.tables ?? []) {
      if (tbl.displayName.trim().toLowerCase() === cleanOld.toLowerCase()) tbl.displayName = cleanNew;
    }
    for (const [coord, rawVal] of Object.entries(sh.cells)) {
      if (rawVal.startsWith("=")) sh.cells[coord] = renameTableInFormulaString(rawVal, cleanOld, cleanNew);
    }
  }
  if (!definedNames) return;
  for (const [dnKey, dnExpr] of Object.entries(definedNames)) {
    if (dnExpr.startsWith("=")) definedNames[dnKey] = renameTableInFormulaString(dnExpr, cleanOld, cleanNew);
  }
}

export function syncTableHeaderRenameAcrossWorkbook(
  sheets: ReadonlyArray<{ sheetName: string; cells: Record<string, string>; runtimeObjects?: { tables?: EtCalcTableMeta[] } }>,
  targetSheet: { sheetName: string; cells: Record<string, string>; runtimeObjects?: { tables?: EtCalcTableMeta[] } },
  editedCoord: string,
  prevHeaderText: string,
  nextHeaderText: string,
  definedNames?: Record<string, string>
): void {
  const oldTrim = prevHeaderText.trim();
  const newTrim = nextHeaderText.trim();
  if (!oldTrim || !newTrim || oldTrim === newTrim || nextHeaderText.startsWith("=")) return;
  const editPos = parseSimpleA1Coord(editedCoord);
  if (!editPos) return;
  const hitTable = (targetSheet.runtimeObjects?.tables ?? []).find((tbl) => {
    if (!tbl.hasHeaderRow) return false;
    const bounds = parseTableBounds(tbl, targetSheet.sheetName);
    return Boolean(bounds && editPos.row === bounds.minRow && editPos.col >= bounds.minCol && editPos.col <= bounds.maxCol);
  });
  if (!hitTable) return;
  const hitBounds = parseTableBounds(hitTable, targetSheet.sheetName)!;
  for (const sh of sheets) {
    for (const [coord, rawVal] of Object.entries(sh.cells)) {
      if (!rawVal.startsWith("=")) continue;
      const pos = sh === targetSheet ? parseSimpleA1Coord(coord) : null;
      const inTable = Boolean(pos && pos.row >= hitBounds.minRow && pos.row <= hitBounds.maxRow && pos.col >= hitBounds.minCol && pos.col <= hitBounds.maxCol);
      sh.cells[coord] = renameTableColumnInFormulaString(rawVal, hitTable.displayName, oldTrim, newTrim, inTable);
    }
  }
  if (!definedNames) return;
  for (const [dnKey, dnExpr] of Object.entries(definedNames)) {
    if (dnExpr.startsWith("=")) {
      definedNames[dnKey] = renameTableColumnInFormulaString(dnExpr, hitTable.displayName, oldTrim, newTrim, false);
    }
  }
}
