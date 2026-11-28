import { getLocale } from "../i18n";
import { excelSerial1900ToIsoDate } from "./EtCellInputAndDateSystem";
import { evaluateComprehensiveEtFunction } from "./EtComprehensiveFunctions";
import {
  addSubWithExcelPrecision15,
  formatExcelSerialAsIsoDateTime,
  formatExcelSerialAsIsoTime,
  formatScalarByOoxmlNumFmtCode,
  normalizeExcelPrecision15
} from "./EtOoxmlNumFmtFormatter";
import {
  binarySearchLookupIndex,
  coerceEtScalarToNumber,
  collectNumericList,
  compileExcelWildcardRegex,
  evaluateConditionalStatFunctions,
  evaluateExtendedDateFunctions,
  evaluateExtendedTextFunctions,
  evaluateInfoAndFinanceFunctions,
  evaluateModernLookupFunctions,
  extractFirstEtScalar,
  findFirstErrorInCalcArgs,
  findLookupIndexByModes,
  flattenEtValueToList,
  hasCircularErrorInValues,
  isScalarFormulaError,
  parseAndValidateXLookupModes,
  sliceXlookupReturnValue,
  type EtCalcValue,
  type EtRangeRefMeta,
  type EtScalar
} from "./EtExtendedFunctions";
import {
  bumpEtCalcEpoch,
  buildUnifiedFormulaCalcOptions,
  getEtCalcEpoch,
  computeStreamingWorkbookSignature,
  evaluateLambdaHelperFunction,
  invokeLambdaClosureWithArgs,
  nextEtFrameConsistentRandom,
  solveWorkbookIterativeConvergence,
  withDeterministicFrameRandomScope,
  type EtLambdaClosure,
  type EtLexicalBinding,
  type EtLexicalEnv,
  type EtWorkbookIterativeCalcConfig,
  type EtWorksheetCalcSourceLike
} from "./EtIterativeAndLambdaEngine";
import {
  evaluateDenseConditionalStatWithBlankSemantics,
  tryEvaluateSparseConditionalStatExact
} from "./EtConditionalBlankCriteriaHelper";
import {
  applyImplicitIntersectionOperator,
  combineRangeOperatorEndpoints,
  resolveStructuredTableReferenceMeta,
  split3DSheetSpanNames,
  splitScopedDefinedNameKey,
  tryReadStructuredTableRefToken,
  unquoteAndUnescapeSheetName,
  type EtCalcTableMeta
} from "./EtSheetNameAndTableRefHelper";

export {
  bumpEtCalcEpoch,
  buildUnifiedFormulaCalcOptions,
  type EtWorkbookIterativeCalcConfig,
  type EtWorksheetCalcSourceLike
};

const ASCII_CODE_A = 65;
const MAX_FORMULA_RECURSION_DEPTH = 4096;
const PERCENT_FACTOR = 100;
const MAX_EXCEL_ROW = 1_048_576;
const MAX_EXCEL_COL_ZERO = 16_383;
const SPARSE_RANGE_SCAN_THRESHOLD = 4_096;
const MAX_RANGE_MATRIX_CELLS = 100_000;

export interface SparseCellPos {
  coord: string;
  row: number;
  col: number;
}

export interface SheetSparseIndex {
  entries: SparseCellPos[];
  hasAnyCell: boolean;
  minUsedRow: number;
  maxUsedRow: number;
  minUsedCol: number;
  maxUsedCol: number;
  maxUsedRowByCol?: ReadonlyMap<number, number>;
  maxUsedColByRow?: ReadonlyMap<number, number>;
}

export interface SheetSpillProjection {
  displayMap: Record<string, string>;
  scalarValueMap: Map<string, EtScalar>;
  validSpillMatrices: Map<string, EtScalar[][]>;
  blockedAnchors: Set<string>;
}

export type EtNumberFormatKind =
  | "general"
  | "number"
  | "comma"
  | "currency"
  | "accounting"
  | "percent"
  | "scientific"
  | "date"
  | "time"
  | "datetime"
  | "text";

export interface FormattedEtCellDisplay {
  formattedText: string;
  autoAlign: "left" | "center" | "right";
  isErrorValue: boolean;
}

interface FormulaToken {
  kind: "num" | "str" | "ident" | "sheetRef" | "structRef" | "err" | "op" | "paren" | "brace" | "comma" | "semi" | "colon";
  text: string;
  wsBefore?: boolean;
}

function colLettersToZeroIndex(letters: string): number {
  let colIdx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    colIdx = colIdx * 26 + (letters.charCodeAt(i) - ASCII_CODE_A + 1);
  }
  return colIdx - 1;
}

export function zeroIndexToColLetters(colIdx: number): string {
  let num = colIdx + 1;
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(ASCII_CODE_A + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return out;
}

export function parseCellCoordString(coord: string): { row: number; col: number } | null {
  const match = coord.trim().replace(/\$/g, "").toUpperCase().match(/^([A-Z]{1,3})(\d+)$/);
  if (!match || match[2].startsWith("0")) return null;
  const col = colLettersToZeroIndex(match[1]);
  const row = Number.parseInt(match[2], 10);
  if (col < 0 || col > MAX_EXCEL_COL_ZERO || row < 1 || row > MAX_EXCEL_ROW) return null;
  return { col, row };
}

export function hasExternalWorkbookReference(rawFormula: string): boolean {
  if (!rawFormula.startsWith("=")) return false;
  const stripped = rawFormula.slice(1).replace(/"(?:""|[^"])*"/g, "");
  return /\[\d+\]/.test(stripped) || /\[[^[\]]+\][^![\]]*!/.test(stripped);
}

export function hasIdentifierLeftBoundary(formula: string, matchOffset: number, firstChar: string): boolean {
  if (matchOffset <= 0) return false;
  const prevCh = formula[matchOffset - 1] ?? "";
  if (/[A-Za-z0-9_.\u4e00-\u9fff]/.test(prevCh)) return true;
  if (prevCh === "$") {
    if (firstChar === "$") return true;
    return matchOffset >= 2 && /[A-Za-z0-9_.\u4e00-\u9fff$]/.test(formula[matchOffset - 2] ?? "");
  }
  return false;
}

export function buildCellCoordString(row: number, col: number): string {
  return `${zeroIndexToColLetters(Math.max(0, col))}${Math.max(1, row)}`;
}

export function normalizeWholeRowColOrCellRange(
  leftRaw: string,
  rightRaw: string
): { startCoord: string; endCoord: string } | null {
  const cleanL = leftRaw.trim().replace(/\$/g, "").toUpperCase();
  const cleanR = rightRaw.trim().replace(/\$/g, "").toUpperCase();
  if (/^[A-Z]{1,3}$/.test(cleanL) && /^[A-Z]{1,3}$/.test(cleanR)) {
    const c1 = colLettersToZeroIndex(cleanL);
    const c2 = colLettersToZeroIndex(cleanR);
    if (c1 < 0 || c1 > MAX_EXCEL_COL_ZERO || c2 < 0 || c2 > MAX_EXCEL_COL_ZERO) return null;
    const [minC, maxC] = [Math.min(c1, c2), Math.max(c1, c2)];
    return { startCoord: `${zeroIndexToColLetters(minC)}1`, endCoord: `${zeroIndexToColLetters(maxC)}${MAX_EXCEL_ROW}` };
  }
  if (/^\d+$/.test(cleanL) && /^\d+$/.test(cleanR)) {
    const r1 = Number.parseInt(cleanL, 10);
    const r2 = Number.parseInt(cleanR, 10);
    if (r1 < 1 || r1 > MAX_EXCEL_ROW || r2 < 1 || r2 > MAX_EXCEL_ROW) return null;
    const [minR, maxR] = [Math.min(r1, r2), Math.max(r1, r2)];
    return { startCoord: `A${minR}`, endCoord: `XFD${maxR}` };
  }
  if (parseCellCoordString(cleanL) && parseCellCoordString(cleanR)) {
    return { startCoord: cleanL, endCoord: cleanR };
  }
  return null;
}

const FORMULA_REF_LEX_REGEX =
  /("(?:""|[^"])*"|[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_.\u4e00-\u9fff]*\[(?:[^[\]]|\[[^[\]]*\])*\]|\[\s*@[A-Za-z0-9_.\s\u4e00-\u9fff[\]]*\])|('(?:''|[^'])*'(?::(?:'(?:''|[^'])*'|[A-Za-z0-9_.\u4e00-\u9fff]+))?\s*!)|([A-Za-z0-9_.\u4e00-\u9fff]+(?::(?:'(?:''|[^'])*'|[A-Za-z0-9_.\u4e00-\u9fff]+))?\s*!)|(\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)(?![A-Za-z0-9_$.\u4e00-\u9fff!(:])|(\$?[A-Za-z]{1,3}\$?\d+)(?![A-Za-z0-9_$.\u4e00-\u9fff!(]|:(?![A-Za-z_][A-Za-z0-9_.]*\s*\(|\s*\())/g;

export interface FormulaCoordTokenRewriteInfo {
  sheetPrefix: string;
  isExternalWorkbook?: boolean;
  colAbs: string;
  colLetters: string;
  rowAbs: string;
  rowDigits: string;
  isRangeEndpoint: boolean;
}

function parseSingleRefAtom(atom: string): { colAbs: string; colLetters: string; rowAbs: string; rowDigits: string } | null {
  const atomMatch = atom.match(/^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/);
  if (!atomMatch) return null;
  const colIdx = colLettersToZeroIndex(atomMatch[2].toUpperCase());
  const rowNum = Number.parseInt(atomMatch[4], 10);
  if (colIdx < 0 || colIdx > 16383 || rowNum < 1 || rowNum > 1048576) return null;
  return { colAbs: atomMatch[1], colLetters: atomMatch[2], rowAbs: atomMatch[3], rowDigits: atomMatch[4] };
}

function shiftWholeAxisEndpoint(atom: string, rowDelta: number, colDelta: number): string | null {
  const colM = atom.match(/^(\$?)([A-Za-z]{1,3})$/);
  if (colM) {
    const colIdx = colLettersToZeroIndex(colM[2].toUpperCase());
    if (colIdx < 0 || colIdx > MAX_EXCEL_COL_ZERO) return null;
    const nextCol = colM[1] ? colIdx : colIdx + colDelta;
    if (nextCol < 0 || nextCol > MAX_EXCEL_COL_ZERO) return "#REF!";
    return `${colM[1]}${zeroIndexToColLetters(nextCol)}`;
  }
  const rowM = atom.match(/^(\$?)(\d+)$/);
  if (rowM) {
    const rowNum = Number.parseInt(rowM[2], 10);
    if (rowNum < 1 || rowNum > MAX_EXCEL_ROW) return null;
    const nextRow = rowM[1] ? rowNum : rowNum + rowDelta;
    if (nextRow < 1 || nextRow > MAX_EXCEL_ROW) return "#REF!";
    return `${rowM[1]}${nextRow}`;
  }
  return null;
}

function resolveLexedSheetPrefix(
  rawFormula: string,
  matchOffset: number,
  quotedSheet: string | undefined,
  bareSheet: string | undefined
): string {
  if (quotedSheet) return String(quotedSheet);
  const bareText = String(bareSheet ?? "");
  return matchOffset > 0 && rawFormula[matchOffset - 1] === "]" ? `]${bareText}` : bareText;
}

export function rewriteFormulaCellTokensSafely(
  rawFormula: string,
  replacer: (info: FormulaCoordTokenRewriteInfo) => string,
  rangeReplacer?: (sheetPrefix: string, leftRaw: string, rightRaw: string) => string | null
): string {
  if (!rawFormula.startsWith("=")) return rawFormula;
  let pendingSheetPrefix = "";
  let lastSheetMatchEnd = -1;
  return rawFormula.replace(
    FORMULA_REF_LEX_REGEX,
    (fullMatch, strLit, quotedSheet, bareSheet, rangeToken, singleToken, matchOffset: number) => {
      if (strLit) {
        pendingSheetPrefix = "";
        return String(strLit);
      }
      if (quotedSheet || bareSheet) {
        pendingSheetPrefix = resolveLexedSheetPrefix(rawFormula, Number(matchOffset), quotedSheet, bareSheet);
        lastSheetMatchEnd = Number(matchOffset) + fullMatch.length;
        return fullMatch;
      }
      const activePrefix = Number(matchOffset) === lastSheetMatchEnd ? pendingSheetPrefix : "";
      pendingSheetPrefix = "";
      if (activePrefix === "" && hasIdentifierLeftBoundary(rawFormula, Number(matchOffset), fullMatch[0] ?? "")) {
        return fullMatch;
      }
      const isExternalWorkbook = activePrefix.startsWith("]") || /^'\[[^\]]+\]/.test(activePrefix);
      if (rangeToken) {
        const [leftRaw, rightRaw] = String(rangeToken).split(":");
        if (rangeReplacer) {
          const customRange = rangeReplacer(activePrefix, leftRaw, rightRaw);
          if (customRange !== null) return customRange;
        }
        const pLeft = parseSingleRefAtom(leftRaw);
        const pRight = parseSingleRefAtom(rightRaw);
        if (!pLeft || !pRight) return fullMatch;
        const nextL = replacer({ sheetPrefix: activePrefix, isExternalWorkbook, ...pLeft, isRangeEndpoint: true });
        const nextR = replacer({ sheetPrefix: activePrefix, isExternalWorkbook, ...pRight, isRangeEndpoint: true });
        if (nextL === "#REF!" || nextR === "#REF!") return "#REF!";
        return `${nextL}:${nextR}`;
      }
      const pSingle = parseSingleRefAtom(String(singleToken));
      if (!pSingle) return fullMatch;
      return replacer({ sheetPrefix: activePrefix, isExternalWorkbook, ...pSingle, isRangeEndpoint: false });
    }
  );
}

export function shiftFormulaReferences(rawFormula: string, rowDelta: number, colDelta: number): string {
  if (!rawFormula.startsWith("=") || (rowDelta === 0 && colDelta === 0)) return rawFormula;
  const rewritten = rewriteFormulaCellTokensSafely(
    rawFormula,
    ({ colAbs, colLetters, rowAbs, rowDigits }) => {
      const origCol = colLettersToZeroIndex(colLetters.toUpperCase());
      const origRow = Number.parseInt(rowDigits, 10);
      const nextCol = colAbs ? origCol : origCol + colDelta;
      const nextRow = rowAbs ? origRow : origRow + rowDelta;
      if (nextCol < 0 || nextCol > MAX_EXCEL_COL_ZERO || nextRow < 1 || nextRow > MAX_EXCEL_ROW) {
        return "#REF!";
      }
      return `${colAbs}${zeroIndexToColLetters(nextCol)}${rowAbs}${nextRow}`;
    },
    (_prefix, leftRaw, rightRaw) => {
      const sLeft = shiftWholeAxisEndpoint(leftRaw, rowDelta, colDelta);
      const sRight = shiftWholeAxisEndpoint(rightRaw, rowDelta, colDelta);
      if (!sLeft || !sRight) return null;
      return sLeft === "#REF!" || sRight === "#REF!" ? "#REF!" : `${sLeft}:${sRight}`;
    }
  );
  return rewritten.replace(/(?:'(?:[^']|'')+'|[A-Za-z0-9_\u4e00-\u9fa5.]+)!#REF!/g, "#REF!");
}

function readQuotedOrSheetToken(expr: string, startPos: number, quoteChar: string): { text: string; nextPos: number } {
  let cursor = startPos + 1;
  let collected = "";
  while (cursor < expr.length) {
    if (expr[cursor] === quoteChar) {
      if (expr[cursor + 1] === quoteChar) {
        collected += quoteChar;
        cursor += 2;
        continue;
      }
      return { text: collected, nextPos: cursor + 1 };
    }
    collected += expr[cursor];
    cursor += 1;
  }
  return { text: collected, nextPos: cursor };
}

function readDelimiterOrOpToken(expr: string, cursor: number): { token: FormulaToken; step: number } {
  const ch = expr[cursor];
  if (ch === "(" || ch === ")") return { token: { kind: "paren", text: ch }, step: 1 };
  if (ch === "{" || ch === "}") return { token: { kind: "brace", text: ch }, step: 1 };
  if (ch === ",") return { token: { kind: "comma", text: ch }, step: 1 };
  if (ch === ";") return { token: { kind: "semi", text: ch }, step: 1 };
  if (ch === ":") return { token: { kind: "colon", text: ch }, step: 1 };
  const twoChar = expr.slice(cursor, cursor + 2);
  const isTwoOp = twoChar === ">=" || twoChar === "<=" || twoChar === "<>";
  return { token: { kind: "op", text: isTwoOp ? twoChar : ch }, step: isTwoOp ? 2 : 1 };
}

function readIdentOrSheetToken(expr: string, cursor: number): { token: FormulaToken; nextPos: number } {
  const bareToQuoted3D = expr.slice(cursor).match(/^([A-Za-z0-9_$.\u4e00-\u9fff]+:'(?:''|[^'])*')!/);
  if (bareToQuoted3D) {
    return { token: { kind: "sheetRef", text: bareToQuoted3D[1] }, nextPos: cursor + bareToQuoted3D[0].length };
  }
  const sliceSheetMatch = expr.slice(cursor).match(/^([A-Za-z0-9_$.\u4e00-\u9fff]+:[A-Za-z0-9_$.\u4e00-\u9fff]+)!/);
  if (sliceSheetMatch) {
    return { token: { kind: "sheetRef", text: sliceSheetMatch[1] }, nextPos: cursor + sliceSheetMatch[0].length };
  }
  const structHit = tryReadStructuredTableRefToken(expr, cursor);
  if (structHit) {
    return { token: { kind: "structRef", text: structHit.rawStruct }, nextPos: structHit.nextPos };
  }
  const idMatch = expr.slice(cursor).match(/^[A-Za-z0-9_$.\u4e00-\u9fff]+/);
  const rawId = idMatch ? idMatch[0] : expr[cursor];
  if (expr[cursor + rawId.length] === "!") {
    return { token: { kind: "sheetRef", text: rawId }, nextPos: cursor + rawId.length + 1 };
  }
  let normIdent = rawId.replace(/\$/g, "").toUpperCase();
  if (expr[cursor + rawId.length] === "(") {
    normIdent = normIdent.replace(/^(?:_XLFN\.|_XLWS\.)+/, "");
  }
  return { token: { kind: "ident", text: normIdent }, nextPos: cursor + rawId.length };
}

function readSingleQuotedSheetOrStrToken(expr: string, cursor: number): { token: FormulaToken; nextPos: number } {
  const sheetRes = readQuotedOrSheetToken(expr, cursor, "'");
  if (expr[sheetRes.nextPos] === "!") {
    return { token: { kind: "sheetRef", text: sheetRes.text }, nextPos: sheetRes.nextPos + 1 };
  }
  if (expr[sheetRes.nextPos] === ":") {
    const afterColon = sheetRes.nextPos + 1;
    if (expr[afterColon] === "'") {
      const secondQuoted = readQuotedOrSheetToken(expr, afterColon, "'");
      if (expr[secondQuoted.nextPos] === "!") {
        const spanText = `'${sheetRes.text.replace(/'/g, "''")}':'${secondQuoted.text.replace(/'/g, "''")}'`;
        return { token: { kind: "sheetRef", text: spanText }, nextPos: secondQuoted.nextPos + 1 };
      }
    } else {
      const bareTail = expr.slice(afterColon).match(/^([A-Za-z0-9_$.\u4e00-\u9fff]+)!/);
      if (bareTail) {
        const spanText = `'${sheetRes.text.replace(/'/g, "''")}':${bareTail[1]}`;
        return { token: { kind: "sheetRef", text: spanText }, nextPos: afterColon + bareTail[0].length };
      }
    }
  }
  return { token: { kind: "str", text: sheetRes.text }, nextPos: sheetRes.nextPos };
}

function readNextFormulaToken(expr: string, cursor: number): { token: FormulaToken; nextPos: number } {
  const ch = expr[cursor];
  if (ch === '"') {
    const strRes = readQuotedOrSheetToken(expr, cursor, '"');
    return { token: { kind: "str", text: strRes.text }, nextPos: strRes.nextPos };
  }
  if (ch === "'") return readSingleQuotedSheetOrStrToken(expr, cursor);
  if (ch === "[") {
    const structShort = tryReadStructuredTableRefToken(expr, cursor);
    if (structShort) return { token: { kind: "structRef", text: structShort.rawStruct }, nextPos: structShort.nextPos };
  }
  if (ch === "#") {
    const errMatch = expr.slice(cursor).match(/^#[A-Z0-9][A-Z0-9/!?]*/i);
    if (errMatch) return { token: { kind: "err", text: errMatch[0].toUpperCase() }, nextPos: cursor + errMatch[0].length };
    return { token: { kind: "op", text: "#" }, nextPos: cursor + 1 };
  }
  if (/[0-9.]/.test(ch)) {
    const numMatch = expr.slice(cursor).match(/^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?%?/);
    if (numMatch) return { token: { kind: "num", text: numMatch[0] }, nextPos: cursor + numMatch[0].length };
  }
  if (/[A-Za-z_$\u4e00-\u9fff]/.test(ch)) return readIdentOrSheetToken(expr, cursor);
  const symRes = readDelimiterOrOpToken(expr, cursor);
  return { token: symRes.token, nextPos: cursor + symRes.step };
}

function tokenizeFormulaExpression(expr: string): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  let cursor = 0;
  let hadSpace = false;
  while (cursor < expr.length) {
    if (/\s/.test(expr[cursor])) {
      hadSpace = true;
      cursor += 1;
      continue;
    }
    const nextItem = readNextFormulaToken(expr, cursor);
    tokens.push(hadSpace ? { ...nextItem.token, wsBefore: true } : nextItem.token);
    hadSpace = false;
    cursor = nextItem.nextPos;
  }
  return tokens;
}

function toBroadcastMatrix(val: EtCalcValue): EtScalar[][] {
  if (!Array.isArray(val)) return [[val]];
  return Array.isArray(val[0]) ? (val as EtScalar[][]) : [val as EtScalar[]];
}

function readBroadcastCell(mat: EtScalar[][], rIdx: number, cIdx: number): EtScalar | undefined {
  const rowCnt = mat.length;
  const colCnt = mat[0]?.length ?? 0;
  const effRow = rowCnt === 1 ? 0 : rIdx;
  const effCol = colCnt === 1 ? 0 : cIdx;
  if (effRow >= rowCnt || effCol >= colCnt) return undefined;
  return mat[effRow]?.[effCol];
}

function applyBinaryScalarOrBroadcast(
  leftVal: EtCalcValue,
  rightVal: EtCalcValue,
  scalarOp: (leftScalar: EtScalar, rightScalar: EtScalar) => EtScalar
): EtCalcValue {
  if (!Array.isArray(leftVal) && !Array.isArray(rightVal)) {
    return scalarOp(leftVal, rightVal);
  }
  const lMat = toBroadcastMatrix(leftVal);
  const rMat = toBroadcastMatrix(rightVal);
  const outRows = Math.max(lMat.length, rMat.length);
  const outCols = Math.max(lMat[0]?.length ?? 1, rMat[0]?.length ?? 1);
  const outMat: EtScalar[][] = [];
  for (let i = 0; i < outRows; i += 1) {
    const rowArr: EtScalar[] = [];
    for (let j = 0; j < outCols; j += 1) {
      const lCell = readBroadcastCell(lMat, i, j);
      const rCell = readBroadcastCell(rMat, i, j);
      rowArr.push(lCell === undefined || rCell === undefined ? "#N/A" : scalarOp(lCell, rCell));
    }
    outMat.push(rowArr);
  }
  return outMat;
}

function isLookupExactMatch(cand: EtScalar, keyRaw: EtScalar, wildcardRe: RegExp | null): boolean {
  if (typeof cand === "string" && cand.startsWith("#")) return false;
  if (typeof keyRaw === "number") return typeof cand === "number" && cand === keyRaw;
  if (typeof keyRaw === "boolean") return typeof cand === "boolean" && cand === keyRaw;
  if (typeof cand !== "string") return false;
  if (wildcardRe) return (cand !== "" || keyRaw === "") && wildcardRe.test(cand);
  return cand.toLowerCase() === keyRaw.toLowerCase();
}

function resolveCellBlankAsZero(
  coord: string,
  sheetName: string | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtScalar {
  const val = resolveCell(coord, sheetName);
  if (val !== "") return val;
  const raw = resolveRawFormula ? resolveRawFormula(coord, sheetName) : "";
  return raw === "" ? 0 : "";
}

function lookupSparseExactInSheetRange(
  isHorz: boolean,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  idxOne: number,
  keyRaw: EtScalar,
  wildcardRe: RegExp | null,
  sheetName: string | undefined,
  sparseIdx: SheetSparseIndex,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtScalar {
  const candidates = sparseIdx.entries
    .filter((entry) =>
      isHorz
        ? entry.row === minRow && entry.col >= minCol && entry.col <= maxCol
        : entry.col === minCol && entry.row >= minRow && entry.row <= maxRow
    )
    .sort((leftItem, rightItem) => (isHorz ? leftItem.col - rightItem.col : leftItem.row - rightItem.row));
  for (const candEntry of candidates) {
    if (isLookupExactMatch(resolveCell(candEntry.coord, sheetName), keyRaw, wildcardRe)) {
      const targetCoord = isHorz
        ? buildCellCoordString(minRow + idxOne - 1, candEntry.col)
        : buildCellCoordString(candEntry.row, minCol + idxOne - 1);
      return resolveCellBlankAsZero(targetCoord, sheetName, resolveCell, resolveRawFormula);
    }
  }
  return "#N/A";
}

function resolveSparseAxisMaxUsed(
  sparseIdx: SheetSparseIndex,
  isHorz: boolean,
  fixedLineIdx: number,
  minAxis: number,
  maxAxis: number
): number {
  if (!sparseIdx.hasAnyCell) return minAxis - 1;
  const lineMap = isHorz ? sparseIdx.maxUsedColByRow : sparseIdx.maxUsedRowByCol;
  if (lineMap) {
    const mappedMax = lineMap.get(fixedLineIdx);
    if (mappedMax === undefined || mappedMax < minAxis) return minAxis - 1;
    if (mappedMax <= maxAxis) return mappedMax;
  }
  let bestAxis = minAxis - 1;
  for (const entry of sparseIdx.entries) {
    const lineVal = isHorz ? entry.row : entry.col;
    const axisVal = isHorz ? entry.col : entry.row;
    if (lineVal === fixedLineIdx && axisVal >= minAxis && axisVal <= maxAxis && axisVal > bestAxis) {
      bestAxis = axisVal;
    }
  }
  return bestAxis;
}

function lookupApproxInSheetRange(
  isHorz: boolean,
  minRow: number,
  minCol: number,
  startIdx: number,
  endIdx: number,
  idxOne: number,
  keyRaw: EtScalar,
  sheetName: string | undefined,
  sparseIdx: SheetSparseIndex | null,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtScalar {
  let clampedEnd = endIdx;
  if (sparseIdx) {
    const axisMax = resolveSparseAxisMaxUsed(sparseIdx, isHorz, isHorz ? minRow : minCol, startIdx, endIdx);
    if (axisMax < startIdx) {
      if (keyRaw !== "") return "#N/A";
      clampedEnd = startIdx;
    } else {
      clampedEnd = Math.min(endIdx, axisMax);
    }
  }
  const hitOff = binarySearchLookupIndex(
    clampedEnd - startIdx + 1,
    (off) => resolveCell(isHorz ? buildCellCoordString(minRow, startIdx + off) : buildCellCoordString(startIdx + off, minCol), sheetName),
    keyRaw,
    -1,
    false
  );
  if (hitOff < 0) return "#N/A";
  const hitPos = startIdx + hitOff;
  const approxTarget = isHorz ? buildCellCoordString(minRow + idxOne - 1, hitPos) : buildCellCoordString(hitPos, minCol + idxOne - 1);
  return resolveCellBlankAsZero(approxTarget, sheetName, resolveCell, resolveRawFormula);
}

function lookupInSheetRangeMeta(
  fnName: string,
  meta: EtRangeRefMeta,
  keyRaw: EtScalar,
  idxOne: number,
  isApprox: boolean,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtScalar {
  const pStart = parseCellCoordString(meta.startCoord);
  const pEnd = parseCellCoordString(meta.endCoord);
  if (!pStart || !pEnd) return "#VALUE!";
  const [minRow, maxRow] = [Math.min(pStart.row, pEnd.row), Math.max(pStart.row, pEnd.row)];
  const [minCol, maxCol] = [Math.min(pStart.col, pEnd.col), Math.max(pStart.col, pEnd.col)];
  const isHorz = fnName === "HLOOKUP";
  if (idxOne > (isHorz ? maxRow - minRow + 1 : maxCol - minCol + 1)) return "#REF!";
  const startIdx = isHorz ? minCol : minRow;
  const endIdx = isHorz ? maxCol : maxRow;
  const sparseIdx = endIdx - startIdx + 1 > SPARSE_RANGE_SCAN_THRESHOLD ? (resolveSparseIndex?.(meta.sheetName) ?? null) : null;
  if (isApprox) {
    return lookupApproxInSheetRange(isHorz, minRow, minCol, startIdx, endIdx, idxOne, keyRaw, meta.sheetName, sparseIdx, resolveCell, resolveRawFormula);
  }
  const wc = typeof keyRaw === "string" ? compileExcelWildcardRegex(keyRaw) : null;
  const wildcardRe = wc && (wc.hasUnescapedWildcard || String(keyRaw).includes("~")) ? wc.regex : null;
  if (sparseIdx && keyRaw !== "") {
    return lookupSparseExactInSheetRange(isHorz, minRow, maxRow, minCol, maxCol, idxOne, keyRaw, wildcardRe, meta.sheetName, sparseIdx, resolveCell, resolveRawFormula);
  }
  for (let cur = startIdx; cur <= endIdx; cur += 1) {
    const probeCoord = isHorz ? buildCellCoordString(minRow, cur) : buildCellCoordString(cur, minCol);
    if (isLookupExactMatch(resolveCell(probeCoord, meta.sheetName), keyRaw, wildcardRe)) {
      const hitTarget = isHorz ? buildCellCoordString(minRow + idxOne - 1, cur) : buildCellCoordString(cur, minCol + idxOne - 1);
      return resolveCellBlankAsZero(hitTarget, meta.sheetName, resolveCell, resolveRawFormula);
    }
  }
  return "#N/A";
}

function lookupInLiteralMatrix(
  fnName: string,
  mat: EtScalar[][],
  keyRaw: EtScalar,
  idxOne: number,
  isApprox: boolean
): EtScalar {
  const isHorz = fnName === "HLOOKUP";
  const spanCount = isHorz ? mat.length : (mat[0]?.length ?? 0);
  if (idxOne > spanCount) return "#REF!";
  const total = isHorz ? (mat[0]?.length ?? 0) : mat.length;
  if (isApprox) {
    const approxIdx = binarySearchLookupIndex(
      total,
      (i) => (isHorz ? (mat[0]?.[i] ?? "") : (mat[i]?.[0] ?? "")),
      keyRaw,
      -1,
      false
    );
    return approxIdx >= 0 ? ((isHorz ? mat[idxOne - 1]?.[approxIdx] : mat[approxIdx]?.[idxOne - 1]) ?? "#REF!") : "#N/A";
  }
  const wc = typeof keyRaw === "string" ? compileExcelWildcardRegex(keyRaw) : null;
  const wildcardRe = wc && (wc.hasUnescapedWildcard || String(keyRaw).includes("~")) ? wc.regex : null;
  for (let i = 0; i < total; i += 1) {
    const cand = isHorz ? (mat[0]?.[i] ?? "") : (mat[i]?.[0] ?? "");
    if (isLookupExactMatch(cand, keyRaw, wildcardRe)) {
      return (isHorz ? mat[idxOne - 1]?.[i] : mat[i]?.[idxOne - 1]) ?? "#REF!";
    }
  }
  return "#N/A";
}

function evaluateVlookupOrHlookup(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtScalar {
  const keyRaw = extractFirstEtScalar(args[0]);
  if (isEtErrorScalar(keyRaw)) return keyRaw;
  if (typeof args[1] === "string" && isEtErrorScalar(args[1]) && !rangeMetas[1]) return args[1];
  const idxRaw = extractFirstEtScalar(args[2] ?? 1);
  if (isEtErrorScalar(idxRaw)) return idxRaw;
  const idxNum = coerceEtScalarToNumber(idxRaw);
  if (Number.isNaN(idxNum)) return "#VALUE!";
  const idxOne = Math.floor(idxNum);
  const fourthVal = args[3] === undefined ? undefined : extractFirstEtScalar(args[3]);
  if (fourthVal !== undefined && isEtErrorScalar(fourthVal)) return fourthVal;
  const isApprox = fourthVal === undefined
    ? true
    : Boolean(fourthVal) && String(fourthVal) !== "0" && String(fourthVal).toUpperCase() !== "FALSE";
  if (idxOne < 1) return "#VALUE!";
  if (rangeMetas[1]) {
    return lookupInSheetRangeMeta(fnName, rangeMetas[1], keyRaw, idxOne, isApprox, resolveCell, resolveSparseIndex, resolveRawFormula);
  }
  if (Array.isArray(args[1]) && Array.isArray(args[1][0])) {
    return lookupInLiteralMatrix(fnName, args[1] as EtScalar[][], keyRaw, idxOne, isApprox);
  }
  return "#N/A";
}

function resolveIndirectDefinedNameChain(
  rawRefExpr: string,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  definedNames?: Readonly<Record<string, string>>,
  currentSheetName?: string,
  visitingDefinedNames?: ReadonlySet<string>
): { circularError: boolean; effectiveRef: string; defaultSheet?: string; hitDefinedName: boolean } {
  let currentExpr = rawRefExpr.trim();
  let activeSheet = currentSheetName;
  const seenKeys = new Set<string>(visitingDefinedNames);
  let hitDefinedName = false;
  for (let step = 0; step <= MAX_FORMULA_RECURSION_DEPTH; step += 1) {
    const entry = resolveDefinedNameEntry(definedNames, currentExpr, activeSheet);
    if (!entry) {
      if (hitDefinedName && currentExpr) {
        const probeEval = new FormulaAstEvaluator(
          tokenizeFormulaExpression(currentExpr),
          resolveCell,
          undefined,
          definedNames,
          undefined,
          undefined,
          { currentSheetName: activeSheet, visitingDefinedNames: seenKeys }
        );
        if (extractFirstEtScalar(probeEval.parseComparison()) === "#CIRCULAR!") {
          return { circularError: true, effectiveRef: "", hitDefinedName: true };
        }
      }
      return { circularError: false, effectiveRef: currentExpr, defaultSheet: activeSheet, hitDefinedName };
    }
    hitDefinedName = true;
    if (seenKeys.has(entry.canonicalKey)) {
      return { circularError: true, effectiveRef: "", hitDefinedName: true };
    }
    seenKeys.add(entry.canonicalKey);
    currentExpr = entry.expression.trim().replace(/^=+/, "").trim();
    if (entry.scopeSheetName) activeSheet = entry.scopeSheetName;
  }
  return { circularError: true, effectiveRef: "", hitDefinedName: true };
}

function buildClampedOrSparseRangeMatrix(
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number,
  sheetName: string | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  sparseIdx?: SheetSparseIndex | null
): EtScalar[][] {
  const totalCells = (maxRow - minRow + 1) * (maxCol - minCol + 1);
  if (totalCells <= SPARSE_RANGE_SCAN_THRESHOLD || !sparseIdx) {
    if (totalCells > MAX_RANGE_MATRIX_CELLS) return [["#VALUE!"]];
    const denseMat: EtScalar[][] = [];
    for (let i = minRow; i <= maxRow; i += 1) {
      const rowItems: EtScalar[] = [];
      for (let j = minCol; j <= maxCol; j += 1) {
        rowItems.push(resolveCell(buildCellCoordString(i, j), sheetName));
      }
      denseMat.push(rowItems);
    }
    return denseMat;
  }
  let effMaxRow = maxRow;
  let effMaxCol = maxCol;
  if (totalCells > MAX_RANGE_MATRIX_CELLS) {
    if (!sparseIdx.hasAnyCell || sparseIdx.maxUsedRow < minRow || sparseIdx.maxUsedCol < minCol) return [[""]];
    effMaxRow = Math.min(maxRow, Math.max(minRow, sparseIdx.maxUsedRow));
    effMaxCol = Math.min(maxCol, Math.max(minCol, sparseIdx.maxUsedCol));
    if ((effMaxRow - minRow + 1) * (effMaxCol - minCol + 1) > MAX_RANGE_MATRIX_CELLS) return [["#VALUE!"]];
  }
  const rowCount = effMaxRow - minRow + 1;
  const colCount = effMaxCol - minCol + 1;
  const matrix = Array.from({ length: rowCount }, () => new Array<EtScalar>(colCount).fill(""));
  for (const entry of sparseIdx.entries) {
    if (entry.row >= minRow && entry.row <= effMaxRow && entry.col >= minCol && entry.col <= effMaxCol) {
      matrix[entry.row - minRow][entry.col - minCol] = resolveCell(entry.coord, sheetName);
    }
  }
  return matrix;
}

function findSheetSeparatorBangIndex(refText: string): number {
  let inQuotes = false;
  for (let i = 0; i < refText.length; i += 1) {
    const ch = refText[i];
    if (ch === "'") {
      if (inQuotes && refText[i + 1] === "'") {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
    } else if (ch === "!" && !inQuotes) {
      return i;
    }
  }
  return -1;
}

function parseIndirectA1StyleArg(args: EtCalcValue[], omittedIndices?: ReadonlySet<number>): boolean | string {
  if (args.length < 2 || omittedIndices?.has(1) || args[1] === undefined) return true;
  const flagScalar = extractFirstEtScalar(args[1]);
  if (typeof flagScalar === "string" && flagScalar.startsWith("#")) return flagScalar;
  if (typeof flagScalar === "boolean") return flagScalar;
  if (typeof flagScalar === "number") return Number.isNaN(flagScalar) ? "#VALUE!" : flagScalar !== 0;
  const trimmed = flagScalar.trim();
  if (trimmed === "") return false;
  if (trimmed.toUpperCase() === "TRUE") return true;
  if (trimmed.toUpperCase() === "FALSE") return false;
  const num = coerceEtScalarToNumber(trimmed);
  return Number.isNaN(num) ? "#VALUE!" : num !== 0;
}

function resolveSingleR1C1AxisSpec(rawSpec: string | undefined, baseOne: number, maxOne: number): number | null {
  if (rawSpec === undefined || rawSpec === "") return baseOne;
  if (rawSpec.startsWith("[") && rawSpec.endsWith("]")) {
    const delta = Number.parseInt(rawSpec.slice(1, -1), 10);
    if (!Number.isFinite(delta)) return null;
    const shifted = baseOne + delta;
    return shifted >= 1 && shifted <= maxOne ? shifted : null;
  }
  if (!/^\d+$/.test(rawSpec)) return null;
  const absVal = Number.parseInt(rawSpec, 10);
  return absVal >= 1 && absVal <= maxOne ? absVal : null;
}

function parseSingleR1C1TokenBounds(
  token: string,
  baseRow: number,
  baseColOne: number
): { minRow: number; maxRow: number; minCol: number; maxCol: number } | null {
  const upper = token.trim().toUpperCase();
  const rcMatch = upper.match(/^R(\[[-+]?\d+\]|\d*)C(\[[-+]?\d+\]|\d*)$/);
  if (rcMatch) {
    const rowOne = resolveSingleR1C1AxisSpec(rcMatch[1], baseRow, MAX_EXCEL_ROW);
    const colOne = resolveSingleR1C1AxisSpec(rcMatch[2], baseColOne, MAX_EXCEL_COL_ZERO + 1);
    if (rowOne === null || colOne === null) return null;
    return { minRow: rowOne, maxRow: rowOne, minCol: colOne - 1, maxCol: colOne - 1 };
  }
  const rOnly = upper.match(/^R(\[[-+]?\d+\]|\d*)$/);
  if (rOnly) {
    const rowOne = resolveSingleR1C1AxisSpec(rOnly[1], baseRow, MAX_EXCEL_ROW);
    return rowOne === null ? null : { minRow: rowOne, maxRow: rowOne, minCol: 0, maxCol: MAX_EXCEL_COL_ZERO };
  }
  const cOnly = upper.match(/^C(\[[-+]?\d+\]|\d*)$/);
  if (cOnly) {
    const colOne = resolveSingleR1C1AxisSpec(cOnly[1], baseColOne, MAX_EXCEL_COL_ZERO + 1);
    return colOne === null ? null : { minRow: 1, maxRow: MAX_EXCEL_ROW, minCol: colOne - 1, maxCol: colOne - 1 };
  }
  return null;
}

function parseR1C1CoordBodyToRange(coordBody: string, selfCoord?: string): { startCoord: string; endCoord: string } | null {
  const selfPos = parseCellCoordString(selfCoord ?? "A1") ?? { row: 1, col: 0 };
  const parts = coordBody.trim().split(":");
  if (parts.length < 1 || parts.length > 2) return null;
  const leftBox = parseSingleR1C1TokenBounds(parts[0] ?? "", selfPos.row, selfPos.col + 1);
  const rightBox = parts.length === 2 ? parseSingleR1C1TokenBounds(parts[1] ?? "", selfPos.row, selfPos.col + 1) : leftBox;
  if (!leftBox || !rightBox) return null;
  const minR = Math.min(leftBox.minRow, rightBox.minRow);
  const maxR = Math.max(leftBox.maxRow, rightBox.maxRow);
  const minC = Math.min(leftBox.minCol, rightBox.minCol);
  const maxC = Math.max(leftBox.maxCol, rightBox.maxCol);
  return { startCoord: buildCellCoordString(minR, minC), endCoord: buildCellCoordString(maxR, maxC) };
}

function resolveIndirectTargetMeta(
  rawRefExpr: string,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula: ((coord: string, sheetName?: string) => string) | undefined,
  definedNames?: Readonly<Record<string, string>>,
  currentSheetName?: string,
  visitingDefinedNames?: ReadonlySet<string>,
  isA1Style = true,
  selfCoord?: string
): { err?: string; meta?: EtRangeRefMeta } {
  const chain = resolveIndirectDefinedNameChain(rawRefExpr, resolveCell, definedNames, currentSheetName, visitingDefinedNames);
  if (chain.circularError) return { err: "#CIRCULAR!" };
  const effectiveRef = chain.effectiveRef;
  if (!effectiveRef) return { err: "#REF!" };
  const bangIdx = findSheetSeparatorBangIndex(effectiveRef);
  if (bangIdx === 0) return { err: "#REF!" };
  const explicitSheet = bangIdx > 0 ? effectiveRef.slice(0, bangIdx).trim().replace(/^'|'$/g, "").replace(/''/g, "'") : undefined;
  const sheetName = explicitSheet ?? (chain.defaultSheet !== currentSheetName ? chain.defaultSheet : undefined);
  const rawTail = (bangIdx > 0 ? effectiveRef.slice(bangIdx + 1) : effectiveRef).trim();
  if (!rawTail) return { err: "#REF!" };
  if (!isA1Style && !chain.hitDefinedName) {
    const r1c1Pair = parseR1C1CoordBodyToRange(rawTail, selfCoord);
    if (!r1c1Pair) return { err: "#REF!" };
    const probeErr = sheetName ? (resolveRawFormula ? resolveRawFormula(r1c1Pair.startCoord, sheetName) : resolveCell(r1c1Pair.startCoord, sheetName)) : "";
    return sheetName && probeErr === "#REF!" ? { err: "#REF!" } : { meta: { sheetName, startCoord: r1c1Pair.startCoord, endCoord: r1c1Pair.endCoord } };
  }
  const coordBody = rawTail.replace(/\$/g, "").toUpperCase();
  const parts = coordBody.split(":");
  if (parts.length === 1) {
    if (!parseCellCoordString(parts[0])) return { err: "#REF!" };
    if (sheetName && (resolveRawFormula ? resolveRawFormula(parts[0], sheetName) : resolveCell(parts[0], sheetName)) === "#REF!") {
      return { err: "#REF!" };
    }
    return { meta: { sheetName, startCoord: parts[0], endCoord: parts[0] } };
  }
  if (parts.length === 2) {
    const normPair = normalizeWholeRowColOrCellRange(parts[0], parts[1]);
    if (!normPair || !parseCellCoordString(normPair.startCoord) || !parseCellCoordString(normPair.endCoord)) return { err: "#REF!" };
    const probeErr = sheetName ? (resolveRawFormula ? resolveRawFormula(normPair.startCoord, sheetName) : resolveCell(normPair.startCoord, sheetName)) : "";
    return sheetName && probeErr === "#REF!" ? { err: "#REF!" } : { meta: { sheetName, startCoord: normPair.startCoord, endCoord: normPair.endCoord } };
  }
  return { err: "#REF!" };
}

function expandIndirectRangeOrScalar(
  rawRefExpr: string,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  definedNames?: Readonly<Record<string, string>>,
  currentSheetName?: string,
  visitingDefinedNames?: ReadonlySet<string>,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  isA1Style = true,
  selfCoord?: string
): EtCalcValue {
  const parsed = resolveIndirectTargetMeta(rawRefExpr, resolveCell, resolveRawFormula, definedNames, currentSheetName, visitingDefinedNames, isA1Style, selfCoord);
  if (parsed.err || !parsed.meta) return parsed.err ?? "#REF!";
  const { sheetName, startCoord, endCoord } = parsed.meta;
  if (startCoord === endCoord) return resolveCellBlankAsZero(startCoord, sheetName, resolveCell, resolveRawFormula);
  const p1 = parseCellCoordString(startCoord)!;
  const p2 = parseCellCoordString(endCoord)!;
  const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
  const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
  return buildClampedOrSparseRangeMatrix(minR, maxR, minC, maxC, sheetName, resolveCell, resolveSparseIndex?.(sheetName));
}

function evaluateRowsOrColumnsCount(fnName: string, firstArg: EtCalcValue | undefined, meta0: EtRangeRefMeta | null): EtCalcValue {
  if (meta0) {
    if ((meta0.areaCount ?? 1) > 1) return "#REF!";
    const p1 = parseCellCoordString(meta0.startCoord);
    const p2 = parseCellCoordString(meta0.endCoord);
    if (!p1 || !p2) return 1;
    return fnName === "ROWS" ? Math.abs(p2.row - p1.row) + 1 : Math.abs(p2.col - p1.col) + 1;
  }
  if (typeof firstArg === "string" && isEtErrorScalar(firstArg)) return firstArg;
  if (Array.isArray(firstArg)) {
    if (Array.isArray(firstArg[0])) return fnName === "ROWS" ? firstArg.length : firstArg[0].length;
    return fnName === "ROWS" ? 1 : firstArg.length;
  }
  return 1;
}

function evaluateCoordAndIndirectRef(
  fnName: string,
  args: EtCalcValue[],
  meta0: EtRangeRefMeta | null,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  selfCoord?: string,
  definedNames?: Readonly<Record<string, string>>,
  currentSheetName?: string,
  visitingDefinedNames?: ReadonlySet<string>,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  if (fnName === "AREAS") {
    if (args.length !== 1) return "#VALUE!";
    const firstArgErr = !meta0 ? findFirstErrorInCalcArgs([args[0]]) : null;
    if (firstArgErr) return firstArgErr;
    return meta0 ? (meta0.areaCount ?? (meta0.areas ? meta0.areas.length : 1)) : "#VALUE!";
  }
  if (fnName === "COLUMN") {
    const pos = parseCellCoordString(meta0 ? meta0.startCoord : (selfCoord ?? "A1"));
    return pos ? pos.col + 1 : 1;
  }
  if (fnName === "ROW") {
    const pos = parseCellCoordString(meta0 ? meta0.startCoord : (selfCoord ?? "A1"));
    return pos ? pos.row : 1;
  }
  if (fnName === "ROWS" || fnName === "COLUMNS") {
    return evaluateRowsOrColumnsCount(fnName, args[0], meta0);
  }
  if (fnName === "INDIRECT") {
    const rawSc = extractFirstEtScalar(args[0]);
    if (isEtErrorScalar(rawSc)) return rawSc;
    const a1Mode = parseIndirectA1StyleArg(args, omittedIndices);
    if (typeof a1Mode === "string") return a1Mode;
    return expandIndirectRangeOrScalar(String(rawSc).trim(), resolveCell, definedNames, currentSheetName, visitingDefinedNames, resolveSparseIndex, resolveRawFormula, a1Mode, selfCoord);
  }
  if (fnName === "ADDRESS") {
    const rNum = Math.max(1, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[0]))));
    const cNum = Math.max(1, Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1]))));
    return `$${zeroIndexToColLetters(cNum - 1)}$${rNum}`;
  }
  return null;
}

function resolveClassicLookupVectors(args: EtCalcValue[]): { lookupVec: EtScalar[]; resultVec: EtScalar[] } {
  if (args.length === 2 && Array.isArray(args[1]) && Array.isArray(args[1][0])) {
    const mat = args[1] as EtScalar[][];
    const rows = mat.length;
    const cols = mat[0]?.length ?? 0;
    if (rows > 1 && cols > 1) {
      if (cols >= rows) {
        return { lookupVec: mat[0] ?? [], resultVec: mat[rows - 1] ?? [] };
      }
      return {
        lookupVec: mat.map((rowArr) => rowArr[0] ?? ""),
        resultVec: mat.map((rowArr) => rowArr[cols - 1] ?? "")
      };
    }
  }
  const lookupVec = flattenEtValueToList(args[1]);
  const resultVec = args[2] !== undefined ? flattenEtValueToList(args[2]) : lookupVec;
  return { lookupVec, resultVec };
}

function evaluateClassicLookup(args: EtCalcValue[]): EtScalar {
  const targetRaw = extractFirstEtScalar(args[0]);
  if (isEtErrorScalar(targetRaw)) return targetRaw;
  if (typeof args[1] === "string" && isEtErrorScalar(args[1])) return args[1];
  if (args[2] !== undefined && typeof args[2] === "string" && isEtErrorScalar(args[2])) return args[2];
  const { lookupVec, resultVec } = resolveClassicLookupVectors(args);
  const matchedIdx = binarySearchLookupIndex(lookupVec.length, (i) => lookupVec[i], targetRaw, -1, false);
  if (matchedIdx < 0) return "#N/A";
  const hit = resultVec[matchedIdx];
  return hit === undefined || hit === "" ? 0 : hit;
}

function findSparseLinearInOneDimBounds(
  bounds: SparseAreaBounds,
  isHorz: boolean,
  targetVal: EtScalar,
  matchMode: number,
  reverseSearch: boolean,
  sparseIdx: SheetSparseIndex,
  resolveCell: (coord: string, sheetName?: string) => EtScalar
): number {
  const startAxis = isHorz ? bounds.minCol : bounds.minRow;
  const totalLen = isHorz ? bounds.colSpan : bounds.rowSpan;
  const entries = sparseIdx.entries
    .filter((entry) => entry.row >= bounds.minRow && entry.row <= bounds.maxRow && entry.col >= bounds.minCol && entry.col <= bounds.maxCol)
    .sort((leftEntry, rightEntry) => {
      const diff = isHorz ? leftEntry.col - rightEntry.col : leftEntry.row - rightEntry.row;
      return reverseSearch ? -diff : diff;
    });
  if (targetVal === "" && (matchMode === 0 || matchMode === 2)) {
    const occupied = new Set(entries.filter((entry) => resolveCell(entry.coord, bounds.sheetName) !== "").map((entry) => (isHorz ? entry.col : entry.row) - startAxis));
    if (!reverseSearch) {
      for (let off = 0; off < totalLen; off += 1) { if (!occupied.has(off)) return off; }
    } else {
      for (let off = totalLen - 1; off >= 0; off -= 1) { if (!occupied.has(off)) return off; }
    }
    return -1;
  }
  const vals = entries.map((entry) => resolveCell(entry.coord, bounds.sheetName));
  const hitLocal = findLookupIndexByModes(vals, targetVal, matchMode, false);
  if (hitLocal < 0) return -1;
  const picked = entries[hitLocal]!;
  return (isHorz ? picked.col : picked.row) - startAxis;
}

function findIndexInOneDimBounds(
  bounds: SparseAreaBounds,
  targetVal: EtScalar,
  matchMode: number,
  searchMode: number,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): number {
  const isHorz = bounds.rowSpan === 1 && bounds.colSpan > 1;
  const totalLen = isHorz ? bounds.colSpan : bounds.rowSpan;
  const startAxis = isHorz ? bounds.minCol : bounds.minRow;
  const coordAt = (off: number): string => (isHorz ? buildCellCoordString(bounds.minRow, startAxis + off) : buildCellCoordString(startAxis + off, bounds.minCol));
  const sparseIdx = totalLen > SPARSE_RANGE_SCAN_THRESHOLD ? (resolveSparseIndex?.(bounds.sheetName) ?? null) : null;
  if (searchMode === 2 || searchMode === -2) {
    let effLen = totalLen;
    if (sparseIdx && targetVal !== "") {
      const axisMax = resolveSparseAxisMaxUsed(sparseIdx, isHorz, isHorz ? bounds.minRow : bounds.minCol, startAxis, startAxis + totalLen - 1);
      if (axisMax < startAxis) return -1;
      effLen = Math.min(totalLen, axisMax - startAxis + 1);
    }
    return effLen <= 0 ? -1 : binarySearchLookupIndex(effLen, (off) => resolveCell(coordAt(off), bounds.sheetName), targetVal, matchMode, searchMode === -2);
  }
  if (sparseIdx) {
    return findSparseLinearInOneDimBounds(bounds, isHorz, targetVal, matchMode, searchMode === -1, sparseIdx, resolveCell);
  }
  const denseVals = Array.from({ length: totalLen }, (_unused, off) => resolveCell(coordAt(off), bounds.sheetName));
  return findLookupIndexByModes(denseVals, targetVal, matchMode, searchMode === -1);
}

function evaluateMatchOrXmatchWithMeta(
  fnName: "MATCH" | "XMATCH",
  args: EtCalcValue[],
  meta1: EtRangeRefMeta | null | undefined,
  omittedIndices: ReadonlySet<number> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtScalar | null {
  if (!meta1) return null;
  const targetVal = extractFirstEtScalar(args[0]);
  if (isEtErrorScalar(targetVal)) return targetVal;
  const bounds = parseSingleAreaBounds(meta1);
  if (!bounds || (bounds.minRow !== bounds.maxRow && bounds.minCol !== bounds.maxCol)) return "#N/A";
  if (fnName === "MATCH") {
    let matchType = 1;
    if (args[2] !== undefined && !omittedIndices?.has(2)) {
      const mSc = extractFirstEtScalar(args[2]);
      if (isEtErrorScalar(mSc)) return mSc;
      const mNum = coerceEtScalarToNumber(mSc);
      if (Number.isNaN(mNum)) return "#VALUE!";
      matchType = Math.trunc(mNum);
    }
    const hasWild = matchType === 0 && typeof targetVal === "string" && /[*?~]/.test(targetVal);
    const hit = matchType === 0
      ? findIndexInOneDimBounds(bounds, targetVal, hasWild ? 2 : 0, 1, resolveCell, resolveSparseIndex)
      : findIndexInOneDimBounds(bounds, targetVal, matchType > 0 ? -1 : 1, matchType > 0 ? 2 : -2, resolveCell, resolveSparseIndex);
    return hit >= 0 ? hit + 1 : "#N/A";
  }
  const mSc = args[2] !== undefined && !omittedIndices?.has(2) ? extractFirstEtScalar(args[2]) : 0;
  const sSc = args[3] !== undefined && !omittedIndices?.has(3) ? extractFirstEtScalar(args[3]) : 1;
  const modes = parseAndValidateXLookupModes(mSc, sSc);
  if (modes.err) return modes.err;
  const hit = findIndexInOneDimBounds(bounds, targetVal, modes.matchMode, modes.searchMode, resolveCell, resolveSparseIndex);
  return hit >= 0 ? hit + 1 : "#N/A";
}

function computeIndexSlicedAreaMeta(
  bounds: SparseAreaBounds,
  rawRow: number,
  rawCol: number | undefined
): { err?: string; meta?: EtRangeRefMeta } {
  const wholeMeta = (): { meta: EtRangeRefMeta } => ({
    meta: { sheetName: bounds.sheetName, startCoord: buildCellCoordString(bounds.minRow, bounds.minCol), endCoord: buildCellCoordString(bounds.maxRow, bounds.maxCol) }
  });
  if (rawRow === 0 && rawCol === 0) return wholeMeta();
  if (bounds.rowSpan === 1 && rawCol === undefined) {
    if (rawRow === 0) return wholeMeta();
    if (rawRow > bounds.colSpan) return { err: "#REF!" };
    const coord = buildCellCoordString(bounds.minRow, bounds.minCol + rawRow - 1);
    return { meta: { sheetName: bounds.sheetName, startCoord: coord, endCoord: coord } };
  }
  if (bounds.colSpan === 1 && rawCol === undefined) {
    if (rawRow === 0) return wholeMeta();
    if (rawRow > bounds.rowSpan) return { err: "#REF!" };
    const coord = buildCellCoordString(bounds.minRow + rawRow - 1, bounds.minCol);
    return { meta: { sheetName: bounds.sheetName, startCoord: coord, endCoord: coord } };
  }
  if (bounds.rowSpan > 1 && bounds.colSpan > 1 && rawCol === undefined) return { err: "#REF!" };
  if (rawRow === 0 && rawCol !== undefined && rawCol >= 1) {
    if (rawCol > bounds.colSpan) return { err: "#REF!" };
    const targetCol = bounds.minCol + rawCol - 1;
    return { meta: { sheetName: bounds.sheetName, startCoord: buildCellCoordString(bounds.minRow, targetCol), endCoord: buildCellCoordString(bounds.maxRow, targetCol) } };
  }
  if (rawCol === 0 && rawRow >= 1) {
    if (rawRow > bounds.rowSpan) return { err: "#REF!" };
    const targetRow = bounds.minRow + rawRow - 1;
    return { meta: { sheetName: bounds.sheetName, startCoord: buildCellCoordString(targetRow, bounds.minCol), endCoord: buildCellCoordString(targetRow, bounds.maxCol) } };
  }
  const rOne = Math.max(1, rawRow);
  const cOne = Math.max(1, rawCol ?? 1);
  if (rOne > bounds.rowSpan || cOne > bounds.colSpan) return { err: "#REF!" };
  const singleCoord = buildCellCoordString(bounds.minRow + rOne - 1, bounds.minCol + cOne - 1);
  return { meta: { sheetName: bounds.sheetName, startCoord: singleCoord, endCoord: singleCoord } };
}

function resolveIndexTargetMeta(
  args: EtCalcValue[],
  meta0: EtRangeRefMeta | null | undefined,
  omittedIndices?: ReadonlySet<number>
): { err?: string; meta?: EtRangeRefMeta } | null {
  if (!meta0) return null;
  let activeArea: EtRangeRefMeta = meta0;
  if ((meta0.areaCount ?? 1) > 1 || (args[3] !== undefined && !omittedIndices?.has(3))) {
    const areaSc = args[3] !== undefined && !omittedIndices?.has(3) ? extractFirstEtScalar(args[3]) : 1;
    if (isScalarFormulaError(areaSc)) return { err: areaSc };
    const areaNum = Math.trunc(coerceEtScalarToNumber(areaSc));
    if (Number.isNaN(areaNum)) return { err: "#VALUE!" };
    const subAreas = meta0.areas && meta0.areas.length > 0 ? meta0.areas : [meta0];
    if (areaNum < 1 || areaNum > subAreas.length) return { err: "#REF!" };
    activeArea = subAreas[areaNum - 1]!;
  }
  const rowSc = args[1] !== undefined && !omittedIndices?.has(1) ? extractFirstEtScalar(args[1]) : 0;
  if (isScalarFormulaError(rowSc)) return { err: rowSc };
  const colSc = args[2] !== undefined && !omittedIndices?.has(2) ? extractFirstEtScalar(args[2]) : undefined;
  if (colSc !== undefined && isScalarFormulaError(colSc)) return { err: colSc };
  const rawRow = Math.trunc(coerceEtScalarToNumber(rowSc));
  const rawCol = colSc !== undefined ? Math.trunc(coerceEtScalarToNumber(colSc)) : undefined;
  if (Number.isNaN(rawRow) || rawRow < 0 || (rawCol !== undefined && (Number.isNaN(rawCol) || rawCol < 0))) return { err: "#VALUE!" };
  const bounds = parseSingleAreaBounds(activeArea);
  return bounds ? computeIndexSlicedAreaMeta(bounds, rawRow, rawCol) : { err: "#REF!" };
}

function evaluateIndexWithMeta(
  args: EtCalcValue[],
  meta0: EtRangeRefMeta | null | undefined,
  omittedIndices: ReadonlySet<number> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtCalcValue | null {
  const sliced = resolveIndexTargetMeta(args, meta0, omittedIndices);
  if (!sliced) return null;
  if (sliced.err || !sliced.meta) return sliced.err ?? "#REF!";
  const { sheetName, startCoord, endCoord } = sliced.meta;
  if (startCoord === endCoord) return resolveCellBlankAsZero(startCoord, sheetName, resolveCell, resolveRawFormula);
  const p1 = parseCellCoordString(startCoord)!;
  const p2 = parseCellCoordString(endCoord)!;
  return buildClampedOrSparseRangeMatrix(
    Math.min(p1.row, p2.row),
    Math.max(p1.row, p2.row),
    Math.min(p1.col, p2.col),
    Math.max(p1.col, p2.col),
    sheetName,
    resolveCell,
    resolveSparseIndex?.(sheetName) ?? null
  );
}

function extractXlookupReturnFromBounds(
  rBounds: SparseAreaBounds,
  isHorzLookup: boolean,
  foundIdx: number,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtCalcValue {
  if (isHorzLookup) {
    const targetCol = rBounds.minCol + foundIdx;
    if (rBounds.rowSpan === 1) {
      return resolveCellBlankAsZero(buildCellCoordString(rBounds.minRow, targetCol), rBounds.sheetName, resolveCell, resolveRawFormula);
    }
    if (rBounds.rowSpan > MAX_RANGE_MATRIX_CELLS) return "#VALUE!";
    return Array.from({ length: rBounds.rowSpan }, (_unused, i) => [
      resolveCellBlankAsZero(buildCellCoordString(rBounds.minRow + i, targetCol), rBounds.sheetName, resolveCell, resolveRawFormula)
    ]);
  }
  const targetRow = rBounds.minRow + foundIdx;
  if (rBounds.colSpan === 1) {
    return resolveCellBlankAsZero(buildCellCoordString(targetRow, rBounds.minCol), rBounds.sheetName, resolveCell, resolveRawFormula);
  }
  if (rBounds.colSpan > MAX_RANGE_MATRIX_CELLS) return "#VALUE!";
  return [
    Array.from({ length: rBounds.colSpan }, (_unused, j) =>
      resolveCellBlankAsZero(buildCellCoordString(targetRow, rBounds.minCol + j), rBounds.sheetName, resolveCell, resolveRawFormula)
    )
  ];
}

function areXlookupShapesCompatible(lDim: { rows: number; cols: number }, rDim: { rows: number; cols: number }): boolean {
  if (lDim.rows > 1 && lDim.cols > 1) return false;
  if (lDim.rows === 1 && lDim.cols > 1) return rDim.cols === lDim.cols;
  if (lDim.cols === 1 && lDim.rows > 1) return rDim.rows === lDim.rows;
  return rDim.rows === 1 && rDim.cols === 1;
}

function evaluateXlookupWithMeta(
  args: EtCalcValue[],
  meta1: EtRangeRefMeta | null | undefined,
  meta2: EtRangeRefMeta | null | undefined,
  omittedIndices: ReadonlySet<number> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtCalcValue | null {
  if (!meta1 && !meta2) return null;
  const targetVal = extractFirstEtScalar(args[0]);
  if (isEtErrorScalar(targetVal)) return targetVal;
  if (!meta1 && typeof args[1] === "string" && isEtErrorScalar(args[1])) return args[1];
  if (!meta2 && typeof args[2] === "string" && isEtErrorScalar(args[2])) return args[2];
  if ((meta1 && (meta1.areaCount ?? 1) > 1) || (meta2 && (meta2.areaCount ?? 1) > 1)) return "#VALUE!";
  const lBounds = parseSingleAreaBounds(meta1);
  const rBounds = parseSingleAreaBounds(meta2);
  const lDim = lBounds ? { rows: lBounds.rowSpan, cols: lBounds.colSpan } : measureCalcArrayShape(args[1]);
  const rDim = rBounds ? { rows: rBounds.rowSpan, cols: rBounds.colSpan } : measureCalcArrayShape(args[2]);
  if (!areXlookupShapesCompatible(lDim, rDim)) return "#VALUE!";
  const notFoundVal: EtCalcValue = args.length < 4 || Boolean(omittedIndices?.has(3)) ? "#N/A" : args[3];
  const modes = parseAndValidateXLookupModes(
    args[4] !== undefined && !omittedIndices?.has(4) ? extractFirstEtScalar(args[4]) : 0,
    args[5] !== undefined && !omittedIndices?.has(5) ? extractFirstEtScalar(args[5]) : 1
  );
  if (modes.err) return modes.err;
  const foundIdx = lBounds
    ? findIndexInOneDimBounds(lBounds, targetVal, modes.matchMode, modes.searchMode, resolveCell, resolveSparseIndex)
    : (() => {
        const flat = flattenEtValueToList(args[1]);
        return modes.searchMode === 2 || modes.searchMode === -2
          ? binarySearchLookupIndex(flat.length, (i) => flat[i], targetVal, modes.matchMode, modes.searchMode === -2)
          : findLookupIndexByModes(flat, targetVal, modes.matchMode, modes.searchMode === -1);
      })();
  if (foundIdx < 0) return notFoundVal;
  if (rBounds) return extractXlookupReturnFromBounds(rBounds, lDim.rows === 1 && lDim.cols > 1, foundIdx, resolveCell, resolveRawFormula);
  const synLookup: EtCalcValue = lDim.rows === 1 && lDim.cols > 1 ? [new Array<EtScalar>(lDim.cols).fill("")] : [];
  return sliceXlookupReturnValue(synLookup, args[2], foundIdx, Math.max(lDim.rows, lDim.cols), extractFirstEtScalar(notFoundVal));
}

function evaluateLookupAndRefFunctions(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  omittedIndices?: ReadonlySet<number>,
  selfCoord?: string,
  definedNames?: Readonly<Record<string, string>>,
  currentSheetName?: string,
  visitingDefinedNames?: ReadonlySet<string>,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtCalcValue | null {
  if (fnName === "VLOOKUP" || fnName === "HLOOKUP") {
    return evaluateVlookupOrHlookup(fnName, args, rangeMetas, resolveCell, resolveSparseIndex, resolveRawFormula);
  }
  if (fnName === "LOOKUP") return evaluateClassicLookup(args);
  if (fnName === "MATCH" || fnName === "XMATCH") {
    const metaMatch = evaluateMatchOrXmatchWithMeta(fnName, args, rangeMetas[1], omittedIndices, resolveCell, resolveSparseIndex);
    if (metaMatch !== null) return metaMatch;
  }
  if (fnName === "INDEX") {
    const metaIndex = evaluateIndexWithMeta(args, rangeMetas[0], omittedIndices, resolveCell, resolveRawFormula, resolveSparseIndex);
    if (metaIndex !== null) return metaIndex;
  }
  if (fnName === "XLOOKUP") {
    const metaXlookup = evaluateXlookupWithMeta(args, rangeMetas[1], rangeMetas[2], omittedIndices, resolveCell, resolveRawFormula, resolveSparseIndex);
    if (metaXlookup !== null) return metaXlookup;
  }
  const coordRes = evaluateCoordAndIndirectRef(
    fnName, args, rangeMetas[0] ?? null, resolveCell, selfCoord, definedNames, currentSheetName, visitingDefinedNames, resolveSparseIndex, resolveRawFormula, omittedIndices
  );
  if (coordRes !== null) return coordRes;
  return evaluateModernLookupFunctions(fnName, args, omittedIndices);
}

function mapCalcValueScalars(val: EtCalcValue, mapper: (item: EtScalar) => EtScalar): EtCalcValue {
  if (!Array.isArray(val)) return mapper(val);
  return val.map((rowOrItem) => (Array.isArray(rowOrItem) ? rowOrItem.map(mapper) : mapper(rowOrItem))) as EtCalcValue;
}

function isEtErrorScalar(val: EtScalar): val is string {
  return typeof val === "string" && val.startsWith("#");
}

function scalarToEtText(val: EtScalar): string {
  return typeof val === "boolean" ? (val ? "TRUE" : "FALSE") : String(val);
}

function compareEtScalars(
  leftRaw: EtScalar,
  rightRaw: EtScalar,
  op: string,
  leftBlank = false,
  rightBlank = false
): EtScalar {
  if (isEtErrorScalar(leftRaw)) return leftRaw;
  if (isEtErrorScalar(rightRaw)) return rightRaw;
  let lVal: EtScalar = leftRaw;
  let rVal: EtScalar = rightRaw;
  if (leftBlank && !rightBlank) {
    lVal = typeof rVal === "number" ? 0 : typeof rVal === "boolean" ? false : "";
  } else if (rightBlank && !leftBlank) {
    rVal = typeof lVal === "number" ? 0 : typeof lVal === "boolean" ? false : "";
  }
  const rankOf = (scalarItem: EtScalar): number => (typeof scalarItem === "number" ? 1 : typeof scalarItem === "string" ? 2 : 3);
  const lRank = rankOf(lVal);
  const rRank = rankOf(rVal);
  let cmp = lRank - rRank;
  if (cmp === 0) {
    if (lRank === 1) cmp = normalizeExcelPrecision15(lVal as number) - normalizeExcelPrecision15(rVal as number);
    else if (lRank === 3) cmp = Number(lVal) - Number(rVal);
    else {
      const lLow = (lVal as string).toLowerCase();
      const rLow = (rVal as string).toLowerCase();
      cmp = lLow < rLow ? -1 : lLow > rLow ? 1 : 0;
    }
  }
  if (op === "=") return cmp === 0;
  if (op === "<>") return cmp !== 0;
  if (op === ">") return cmp > 0;
  if (op === "<") return cmp < 0;
  if (op === ">=") return cmp >= 0;
  return cmp <= 0;
}

function coerceConditionToBoolOrErr(val: EtScalar): boolean | string {
  if (isEtErrorScalar(val)) return val;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return Number.isNaN(val) ? "#VALUE!" : val !== 0;
  if (val === "") return false;
  const parsed = coerceEtScalarToNumber(val);
  return Number.isNaN(parsed) ? "#VALUE!" : parsed !== 0;
}

function collectLogicalGateBooleans(
  args: EtCalcValue[],
  rangeMetas?: Array<EtRangeRefMeta | null>
): boolean[] | string {
  const bools: boolean[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const isRefOrArr = Array.isArray(arg) || Boolean(rangeMetas?.[i]);
    for (const item of flattenEtValueToList(arg)) {
      if (isEtErrorScalar(item)) return item;
      if (typeof item === "boolean") bools.push(item);
      else if (typeof item === "number") bools.push(item !== 0);
      else if (!isRefOrArr) {
        const num = item === "" ? Number.NaN : coerceEtScalarToNumber(item);
        if (Number.isNaN(num)) return "#VALUE!";
        bools.push(num !== 0);
      }
    }
  }
  return bools.length === 0 ? "#VALUE!" : bools;
}

function evaluateIfsOrSwitch(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (fnName === "IFS") {
    for (let i = 0; i + 1 < args.length; i += 2) {
      const cond = coerceConditionToBoolOrErr(extractFirstEtScalar(args[i]));
      if (typeof cond === "string") return cond;
      if (cond) return args[i + 1];
    }
    return "#N/A";
  }
  if (fnName === "SWITCH") {
    const firstSc = extractFirstEtScalar(args[0]);
    if (isEtErrorScalar(firstSc)) return firstSc;
    const exprVal = scalarToEtText(firstSc).toLowerCase();
    for (let i = 1; i + 1 < args.length; i += 2) {
      if (scalarToEtText(extractFirstEtScalar(args[i])).toLowerCase() === exprVal) return args[i + 1];
    }
    return args.length % 2 === 0 ? args[args.length - 1] : "#N/A";
  }
  return null;
}

function evaluateLogicalFunctions(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas?: Array<EtRangeRefMeta | null>,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue | null {
  if (fnName === "IF") {
    const cond = coerceConditionToBoolOrErr(extractFirstEtScalar(args[0] ?? false));
    if (typeof cond === "string") return cond;
    if (cond) return args.length < 2 || omittedIndices?.has(1) ? 0 : args[1];
    if (args.length < 3) return false;
    return omittedIndices?.has(2) ? 0 : args[2];
  }
  const multiBranch = evaluateIfsOrSwitch(fnName, args);
  if (multiBranch !== null) return multiBranch;
  if (fnName === "AND" || fnName === "OR" || fnName === "XOR") {
    const gateBools = collectLogicalGateBooleans(args, rangeMetas);
    if (typeof gateBools === "string") return gateBools;
    if (fnName === "AND") return gateBools.every(Boolean);
    if (fnName === "OR") return gateBools.some(Boolean);
    return gateBools.filter(Boolean).length % 2 === 1;
  }
  if (fnName === "NOT") {
    const cond = coerceConditionToBoolOrErr(extractFirstEtScalar(args[0]));
    return typeof cond === "string" ? cond : !cond;
  }
  if (fnName === "IFERROR") {
    if (hasCircularErrorInValues(args)) return "#CIRCULAR!";
    const fallback = extractFirstEtScalar(args[1] ?? "");
    if (Array.isArray(args[0])) return mapCalcValueScalars(args[0], (scalarItem) => (isEtErrorScalar(scalarItem) ? fallback : scalarItem));
    return isEtErrorScalar(extractFirstEtScalar(args[0])) ? (args[1] ?? "") : args[0];
  }
  if (fnName === "IFNA") {
    const fallback = extractFirstEtScalar(args[1] ?? "");
    if (Array.isArray(args[0])) return mapCalcValueScalars(args[0], (sc) => (sc === "#N/A" ? fallback : sc));
    return extractFirstEtScalar(args[0]) === "#N/A" ? (args[1] ?? "") : args[0];
  }
  return null;
}

function shiftDecimalExponent(absVal: number, expShift: number): number {
  if (absVal === 0 || !Number.isFinite(absVal)) return absVal;
  const [mantissa, rawExp] = absVal.toExponential(14).split("e");
  return Number(`${mantissa}e${Number.parseInt(rawExp, 10) + expShift}`);
}

function decimalShiftRound(num: number, rawDigits: number, mode: "halfAway" | "up" | "down"): EtScalar {
  if (Number.isNaN(num) || Number.isNaN(rawDigits)) return "#VALUE!";
  if (num === 0) return 0;
  const digits = Math.trunc(rawDigits);
  const sign = num < 0 ? -1 : 1;
  const shifted = shiftDecimalExponent(Math.abs(num), digits);
  const intPart =
    mode === "halfAway"
      ? Math.floor(shifted + 0.5 + 1e-12)
      : mode === "up"
        ? Math.ceil(shifted - 1e-12)
        : Math.floor(shifted + 1e-12);
  return sign * shiftDecimalExponent(intPart, -digits);
}

const ROUNDING_POWER_FN_SET = new Set([
  "ROUND", "ROUNDUP", "ROUNDDOWN", "TRUNC", "INT", "CEILING", "FLOOR",
  "MOD", "ABS", "SIGN", "POWER", "SQRT", "EXP", "LN", "LOG10", "LOG", "PI", "RAND", "RANDBETWEEN"
]);

function evaluatePowerAndLogMath(fnName: string, firstNum: number, secondNum: number, hasSecondArg: boolean): EtCalcValue | null {
  if (fnName === "MOD") return secondNum === 0 ? "#DIV/0!" : firstNum - secondNum * Math.floor(firstNum / secondNum);
  if (fnName === "ABS") return Math.abs(firstNum);
  if (fnName === "SIGN") return Math.sign(firstNum);
  if (fnName === "POWER") return firstNum === 0 && secondNum < 0 ? "#DIV/0!" : firstNum ** secondNum;
  if (fnName === "SQRT") return firstNum < 0 ? "#NUM!" : Math.sqrt(firstNum);
  if (fnName === "EXP") return Math.exp(firstNum);
  if (fnName === "LN") return firstNum <= 0 ? "#NUM!" : Math.log(firstNum);
  if (fnName === "LOG10") return firstNum <= 0 ? "#NUM!" : Math.log10(firstNum);
  if (fnName === "LOG") return firstNum <= 0 ? "#NUM!" : Math.log(firstNum) / Math.log(hasSecondArg ? secondNum : 10);
  if (fnName === "PI") return Math.PI;
  if (fnName === "RAND") return nextEtFrameConsistentRandom("RAND", 0);
  if (fnName === "RANDBETWEEN") {
    const unitRand = nextEtFrameConsistentRandom("RANDBETWEEN", 0);
    return Math.floor(unitRand * (secondNum - firstNum + 1)) + Math.ceil(firstNum);
  }
  return null;
}

function evaluateRoundingAndPowerMath(fnName: string, args: EtCalcValue[]): EtCalcValue | null {
  if (!ROUNDING_POWER_FN_SET.has(fnName)) return null;
  const firstSc = extractFirstEtScalar(args[0] ?? 0);
  const secondSc = extractFirstEtScalar(args[1] ?? 0);
  if (isEtErrorScalar(firstSc)) return firstSc;
  if (args.length > 1 && isEtErrorScalar(secondSc)) return secondSc;
  const firstNum = coerceEtScalarToNumber(firstSc);
  const secondNum = coerceEtScalarToNumber(secondSc);
  if (fnName === "ROUND") {
    return applyBinaryScalarOrBroadcast(args[0] ?? 0, secondNum, (scalarItem) =>
      isEtErrorScalar(scalarItem) ? scalarItem : decimalShiftRound(coerceEtScalarToNumber(scalarItem), secondNum, "halfAway")
    );
  }
  if (fnName === "ROUNDUP") return decimalShiftRound(firstNum, secondNum, "up");
  if (fnName === "ROUNDDOWN") return decimalShiftRound(firstNum, secondNum, "down");
  if (fnName === "TRUNC") return args[1] !== undefined ? decimalShiftRound(firstNum, secondNum, "down") : Math.trunc(firstNum);
  if (fnName === "INT") return Math.floor(firstNum);
  if (fnName === "CEILING") {
    if (secondNum === 0) return 0;
    return firstNum > 0 && secondNum < 0 ? "#NUM!" : Math.ceil(firstNum / secondNum - 1e-12) * secondNum;
  }
  if (fnName === "FLOOR") {
    if (secondNum === 0) return "#DIV/0!";
    return firstNum > 0 && secondNum < 0 ? "#NUM!" : Math.floor(firstNum / secondNum + 1e-12) * secondNum;
  }
  return evaluatePowerAndLogMath(fnName, firstNum, secondNum, args[1] !== undefined);
}

function measureCalcArrayShape(val: EtCalcValue): { rows: number; cols: number } {
  if (!Array.isArray(val)) return { rows: 1, cols: 1 };
  if (Array.isArray(val[0])) return { rows: val.length, cols: val[0].length };
  return { rows: 1, cols: val.length };
}

function evaluateSparseSumProductAreas(
  areaBounds: readonly SparseAreaBounds[],
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex: (sheetName?: string) => SheetSparseIndex | null
): EtScalar {
  for (const area of areaBounds) {
    const sp = resolveSparseIndex(area.sheetName);
    if (!sp) continue;
    for (const entry of sp.entries) {
      if (entry.row < area.minRow || entry.row > area.maxRow || entry.col < area.minCol || entry.col > area.maxCol) continue;
      const cellVal = resolveCell(entry.coord, area.sheetName);
      if (isEtErrorScalar(cellVal)) return cellVal;
    }
  }
  const offsets = collectSparseUnionOffsets(areaBounds, resolveSparseIndex);
  let total = 0;
  for (const off of offsets) {
    let prod = 1;
    for (const area of areaBounds) {
      const val = resolveCell(buildCellCoordString(area.minRow + off.rowOff, area.minCol + off.colOff), area.sheetName);
      if (isEtErrorScalar(val)) return val;
      prod *= typeof val === "number" && Number.isFinite(val) ? val : 0;
    }
    total = addSubWithExcelPrecision15(total, prod, false);
  }
  return normalizeExcelPrecision15(total);
}

function evaluateSumProductArgs(
  args: EtCalcValue[],
  rangeMetas?: Array<EtRangeRefMeta | null>,
  resolveCell?: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtScalar {
  if (args.length === 0) return 0;
  const parsedBounds = args.map((_unused, idx) => parseSingleAreaBounds(rangeMetas?.[idx]));
  const hasAnyMeta = rangeMetas?.some((metaItem) => metaItem !== null) ?? false;
  if (hasAnyMeta) {
    if (rangeMetas?.some((metaItem) => metaItem !== null && (metaItem.areaCount ?? 1) > 1)) return "#VALUE!";
    const shapes = args.map((arg, idx) =>
      parsedBounds[idx] ? { rows: parsedBounds[idx]!.rowSpan, cols: parsedBounds[idx]!.colSpan } : measureCalcArrayShape(arg)
    );
    for (let k = 0; k < args.length; k += 1) {
      if (!parsedBounds[k]) {
        const nonRefErr = findFirstErrorInCalcArgs([args[k]]);
        if (nonRefErr) return nonRefErr;
      }
    }
    if (shapes.some((sh) => sh.rows !== shapes[0]!.rows || sh.cols !== shapes[0]!.cols)) return "#VALUE!";
    if (resolveCell && resolveSparseIndex && parsedBounds.every((bnd): bnd is SparseAreaBounds => bnd !== null)) {
      return evaluateSparseSumProductAreas(parsedBounds, resolveCell, resolveSparseIndex);
    }
  }
  const firstErr = findFirstErrorInCalcArgs(args);
  if (firstErr) return firstErr;
  const baseShape = measureCalcArrayShape(args[0]);
  for (let i = 1; i < args.length; i += 1) {
    const curShape = measureCalcArrayShape(args[i]);
    if (curShape.rows !== baseShape.rows || curShape.cols !== baseShape.cols) return "#VALUE!";
  }
  const arrays = args.map((item) => flattenEtValueToList(item).map((elemVal) => (typeof elemVal === "number" ? elemVal : Number.NaN)));
  const maxLen = arrays[0]?.length ?? 0;
  let total = 0;
  for (let i = 0; i < maxLen; i += 1) {
    let prod = 1;
    for (const arr of arrays) {
      const val = arr[i] ?? 0;
      prod *= Number.isNaN(val) ? 0 : val;
    }
    total = addSubWithExcelPrecision15(total, prod, false);
  }
  return normalizeExcelPrecision15(total);
}

export interface EtFormulaCalcOptions {
  selfCoord?: string;
  currentSheetName?: string;
  visitingDefinedNames?: ReadonlySet<string>;
  filterHiddenRows?: ReadonlySet<number>;
  manualHiddenRows?: ReadonlySet<number>;
  hiddenRowsBySheet?: Readonly<Record<string, { filterHiddenRows?: ReadonlySet<number>; manualHiddenRows?: ReadonlySet<number> }>>;
  externalFormulaCache?: Readonly<Record<string, string>>;
  externalFormulaCacheBySheet?: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
  externalFormulaStrCoords?: Readonly<Record<string, boolean>>;
  externalFormulaStrCoordsBySheet?: Readonly<Record<string, Readonly<Record<string, boolean>> | undefined>>;
  tables?: readonly EtCalcTableMeta[];
  tablesBySheet?: Readonly<Record<string, readonly EtCalcTableMeta[] | undefined>>;
  iterativeCalc?: EtWorkbookIterativeCalcConfig;
  iterativeOverrides?: ReadonlyMap<string, EtScalar>;
}

function hasNestedSubtotalCall(rawFormula: string): boolean {
  if (!rawFormula.startsWith("=")) return false;
  const withoutStrings = rawFormula.replace(/"(?:""|[^"])*"/g, "");
  return /\bSUBTOTAL\s*\(/i.test(withoutStrings);
}

function resolveSheetHiddenRowSets(
  sheetName: string | undefined,
  calcOptions?: EtFormulaCalcOptions
): { filterHiddenRows?: ReadonlySet<number>; manualHiddenRows?: ReadonlySet<number> } {
  if (!sheetName) return { filterHiddenRows: calcOptions?.filterHiddenRows, manualHiddenRows: calcOptions?.manualHiddenRows };
  const clean = unquoteAndUnescapeSheetName(sheetName);
  const map = calcOptions?.hiddenRowsBySheet;
  if (map) {
    const exact = map[clean];
    if (exact) return exact;
    const matchedKey = Object.keys(map).find((shKey) => shKey.toLowerCase() === clean.toLowerCase());
    if (matchedKey) return map[matchedKey]!;
  }
  const curClean = unquoteAndUnescapeSheetName(calcOptions?.currentSheetName ?? "");
  if (curClean && curClean.toLowerCase() === clean.toLowerCase()) {
    return { filterHiddenRows: calcOptions?.filterHiddenRows, manualHiddenRows: calcOptions?.manualHiddenRows };
  }
  return {};
}

function computeSubtotalByBaseCode(baseCode: number, allScalars: EtScalar[]): EtCalcValue {
  for (const item of allScalars) {
    if (isScalarFormulaError(item)) return item;
  }
  if (baseCode === 3) return allScalars.filter((item) => item !== "").length;
  const nums = allScalars.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
  if (baseCode === 1) return nums.length === 0 ? "#DIV/0!" : normalizeExcelPrecision15(nums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0) / nums.length);
  if (baseCode === 2) return nums.length;
  if (baseCode === 4) return nums.length > 0 ? Math.max(...nums) : 0;
  if (baseCode === 5) return nums.length > 0 ? Math.min(...nums) : 0;
  if (baseCode === 6) return nums.length === 0 ? 0 : normalizeExcelPrecision15(nums.reduce((acc, cur) => acc * cur, 1));
  if (baseCode === 9) return nums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0);
  const isSample = baseCode === 7 || baseCode === 10;
  if ((isSample && nums.length < 2) || nums.length < 1) return "#DIV/0!";
  const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
  const variance = nums.reduce((acc, cur) => acc + (cur - mean) ** 2, 0) / (isSample ? nums.length - 1 : nums.length);
  return baseCode === 7 || baseCode === 8 ? Math.sqrt(variance) : variance;
}

function collectVisibleAreaSubtotalScalars(
  area: EtRangeRefMeta,
  shouldIgnoreManualHidden: boolean,
  collected: EtScalar[],
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  calcOptions?: EtFormulaCalcOptions,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): void {
  const p1 = parseCellCoordString(area.startCoord);
  const p2 = parseCellCoordString(area.endCoord);
  if (!p1 || !p2) return;
  const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
  const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
  const hiddenSets = resolveSheetHiddenRowSets(area.sheetName, calcOptions);
  const sparseIdx = (maxR - minR + 1) * (maxC - minC + 1) > SPARSE_RANGE_SCAN_THRESHOLD
    ? (resolveSparseIndex?.(area.sheetName) ?? null)
    : null;
  if (sparseIdx) {
    for (const entry of sparseIdx.entries) {
      if (entry.row < minR || entry.row > maxR || entry.col < minC || entry.col > maxC) continue;
      if (hiddenSets.filterHiddenRows?.has(entry.row)) continue;
      if (shouldIgnoreManualHidden && hiddenSets.manualHiddenRows?.has(entry.row)) continue;
      const rawExpr = resolveRawFormula ? resolveRawFormula(entry.coord, area.sheetName).trim() : "";
      if (hasNestedSubtotalCall(rawExpr)) continue;
      collected.push(resolveCell(entry.coord, area.sheetName));
    }
    return;
  }
  for (let i = minR; i <= maxR; i += 1) {
    if (hiddenSets.filterHiddenRows?.has(i)) continue;
    if (shouldIgnoreManualHidden && hiddenSets.manualHiddenRows?.has(i)) continue;
    for (let j = minC; j <= maxC; j += 1) {
      const coord = buildCellCoordString(i, j);
      const rawExpr = resolveRawFormula ? resolveRawFormula(coord, area.sheetName).trim() : "";
      if (hasNestedSubtotalCall(rawExpr)) continue;
      collected.push(resolveCell(coord, area.sheetName));
    }
  }
}

function evaluateNativeSubtotal(
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  calcOptions?: EtFormulaCalcOptions,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtCalcValue {
  const firstScalar = extractFirstEtScalar(args[0]);
  if (isScalarFormulaError(firstScalar)) return firstScalar;
  const rawCode = Math.trunc(coerceEtScalarToNumber(firstScalar));
  const baseCode = rawCode >= 101 && rawCode <= 111 ? rawCode - 100 : rawCode >= 1 && rawCode <= 11 ? rawCode : 0;
  if (baseCode === 0) return "#VALUE!";
  const shouldIgnoreManualHidden = rawCode >= 100;
  const collected: EtScalar[] = [];

  for (let k = 1; k < args.length; k += 1) {
    const meta = rangeMetas[k] ?? null;
    if (!meta) {
      collected.push(...flattenEtValueToList(args[k]));
      continue;
    }
    const subAreas = meta.areas && meta.areas.length > 0 ? meta.areas : [meta];
    for (const area of subAreas) {
      collectVisibleAreaSubtotalScalars(area, shouldIgnoreManualHidden, collected, resolveCell, resolveRawFormula, calcOptions, resolveSparseIndex);
    }
  }
  return computeSubtotalByBaseCode(baseCode, collected);
}

function countAreaNonEmptyCellsSparse(
  area: EtRangeRefMeta,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): number | "#CIRCULAR!" {
  const p1 = parseCellCoordString(area.startCoord);
  const p2 = parseCellCoordString(area.endCoord);
  if (!p1 || !p2) return 0;
  const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
  const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
  const sparseIdx = resolveSparseIndex?.(area.sheetName) ?? null;
  if (sparseIdx) {
    let areaCount = 0;
    for (const entry of sparseIdx.entries) {
      if (entry.row < minR || entry.row > maxR || entry.col < minC || entry.col > maxC) continue;
      const cellVal = resolveCell(entry.coord, area.sheetName);
      if (cellVal === "#CIRCULAR!") return "#CIRCULAR!";
      const hasRaw = resolveRawFormula ? resolveRawFormula(entry.coord, area.sheetName) !== "" : false;
      if (hasRaw || cellVal !== "") areaCount += 1;
    }
    return areaCount;
  }
  let denseCount = 0;
  for (let i = minR; i <= maxR; i += 1) {
    for (let j = minC; j <= maxC; j += 1) {
      const coord = buildCellCoordString(i, j);
      const cellVal = resolveCell(coord, area.sheetName);
      if (cellVal === "#CIRCULAR!") return "#CIRCULAR!";
      if ((resolveRawFormula && resolveRawFormula(coord, area.sheetName) !== "") || cellVal !== "") denseCount += 1;
    }
  }
  return denseCount;
}

function countNonEmptyWithMeta(
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): number | "#CIRCULAR!" {
  let count = 0;
  for (let idx = 0; idx < args.length; idx += 1) {
    const meta = rangeMetas?.[idx];
    if (meta) {
      const subAreas = meta.areas && meta.areas.length > 0 ? meta.areas : [meta];
      for (const area of subAreas) {
        const subCount = countAreaNonEmptyCellsSparse(area, resolveCell, resolveRawFormula, resolveSparseIndex);
        if (subCount === "#CIRCULAR!") return "#CIRCULAR!";
        count += subCount;
      }
      continue;
    }
    if (hasCircularErrorInValues([args[idx]])) return "#CIRCULAR!";
    count += flattenEtValueToList(args[idx]).filter((valItem) => valItem !== "").length;
  }
  return count;
}

function countBlankWithSparseMath(
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): number | "#CIRCULAR!" {
  let blankTotal = 0;
  for (let idx = 0; idx < args.length; idx += 1) {
    const meta = rangeMetas?.[idx];
    if (!meta) {
      if (hasCircularErrorInValues([args[idx]])) return "#CIRCULAR!";
      blankTotal += flattenEtValueToList(args[idx]).filter((valItem) => valItem === "").length;
      continue;
    }
    const subAreas = meta.areas && meta.areas.length > 0 ? meta.areas : [meta];
    for (const area of subAreas) {
      const p1 = parseCellCoordString(area.startCoord);
      const p2 = parseCellCoordString(area.endCoord);
      if (!p1 || !p2) continue;
      const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
      const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
      const totalRectCells = (maxR - minR + 1) * (maxC - minC + 1);
      const sparseIdx = resolveSparseIndex?.(area.sheetName) ?? null;
      if (!sparseIdx) {
        if (hasCircularErrorInValues([args[idx]])) return "#CIRCULAR!";
        blankTotal += flattenEtValueToList(args[idx]).filter((valItem) => valItem === "").length;
        continue;
      }
      let nonBlankCount = 0;
      for (const entry of sparseIdx.entries) {
        if (entry.row < minR || entry.row > maxR || entry.col < minC || entry.col > maxC) continue;
        const val = resolveCell(entry.coord, area.sheetName);
        if (val === "#CIRCULAR!") return "#CIRCULAR!";
        if (val !== "") nonBlankCount += 1;
      }
      blankTotal += totalRectCells - nonBlankCount;
    }
  }
  return blankTotal;
}

function replaceLargeRangeArgsWithSparseValues(
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtCalcValue[] {
  if (!rangeMetas || !resolveSparseIndex) return args;
  return args.map((argVal, idx) => {
    const meta = rangeMetas[idx];
    if (!meta) return argVal;
    const subAreas = meta.areas && meta.areas.length > 0 ? meta.areas : [meta];
    const isHuge = subAreas.some((area) => {
      const p1 = parseCellCoordString(area.startCoord);
      const p2 = parseCellCoordString(area.endCoord);
      return p1 !== null && p2 !== null && (Math.abs(p2.row - p1.row) + 1) * (Math.abs(p2.col - p1.col) + 1) > SPARSE_RANGE_SCAN_THRESHOLD;
    });
    if (!isHuge) return argVal;
    const sparseVals: EtScalar[] = [];
    for (const area of subAreas) {
      const p1 = parseCellCoordString(area.startCoord);
      const p2 = parseCellCoordString(area.endCoord);
      const sparseIdx = resolveSparseIndex(area.sheetName);
      if (!p1 || !p2 || !sparseIdx) continue;
      const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
      const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
      for (const entry of sparseIdx.entries) {
        if (entry.row >= minR && entry.row <= maxR && entry.col >= minC && entry.col <= maxC) {
          sparseVals.push(resolveCell(entry.coord, area.sheetName));
        }
      }
    }
    return sparseVals;
  });
}

function collectAllAStatsNums(args: EtCalcValue[], rangeMetas?: Array<EtRangeRefMeta | null>): number[] {
  const out: number[] = [];
  args.forEach((argItem, idx) => {
    const isRef = Array.isArray(argItem) || Boolean(rangeMetas?.[idx]);
    for (const item of flattenEtValueToList(argItem)) {
      if (item === "") continue;
      if (typeof item === "boolean") { out.push(item ? 1 : 0); continue; }
      if (typeof item === "number") { out.push(item); continue; }
      if (isRef) out.push(0);
      else {
        const parsed = coerceEtScalarToNumber(item);
        if (!Number.isNaN(parsed)) out.push(parsed);
      }
    }
  });
  return out;
}

function evaluateCoreStatAndSumFunctions(
  fnName: string,
  rawArgs: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null> | undefined,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtCalcValue {
  if (fnName === "SUMPRODUCT") return evaluateSumProductArgs(rawArgs, rangeMetas, resolveCell, resolveSparseIndex);
  if (fnName === "COUNTA") return countNonEmptyWithMeta(rawArgs, rangeMetas, resolveCell, resolveRawFormula, resolveSparseIndex);
  if (fnName === "COUNTBLANK") return countBlankWithSparseMath(rawArgs, rangeMetas, resolveCell, resolveSparseIndex);
  const args = replaceLargeRangeArgsWithSparseValues(rawArgs, rangeMetas, resolveCell, resolveSparseIndex);
  if (fnName === "COUNT" && hasCircularErrorInValues(args)) {
    return "#CIRCULAR!";
  }

  const nums = collectNumericList(args, rangeMetas);
  if (fnName === "COUNT") return nums.length;
  const firstErr = findFirstErrorInCalcArgs(args);
  if (firstErr && fnName !== "#NAME?") return firstErr;
  if (fnName === "SUM") return nums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0);
  if (fnName === "PRODUCT") return nums.length === 0 ? 0 : normalizeExcelPrecision15(nums.reduce((acc, cur) => acc * cur, 1));
  if (fnName === "AVERAGE") {
    return nums.length === 0 ? "#DIV/0!" : normalizeExcelPrecision15(nums.reduce((acc, cur) => addSubWithExcelPrecision15(acc, cur, false), 0) / nums.length);
  }
  if (fnName === "AVERAGEA") {
    const aNums = collectAllAStatsNums(args, rangeMetas);
    return aNums.length === 0 ? "#DIV/0!" : aNums.reduce((acc, cur) => acc + cur, 0) / aNums.length;
  }
  if (fnName === "MAX") return nums.length === 0 ? 0 : Math.max(...nums);
  if (fnName === "MIN") return nums.length === 0 ? 0 : Math.min(...nums);
  if (fnName === "MAXA" || fnName === "MINA") {
    const aNums = collectAllAStatsNums(args, rangeMetas);
    return aNums.length === 0 ? 0 : (fnName === "MAXA" ? Math.max(...aNums) : Math.min(...aNums));
  }
  return evaluateRankAndDispersionStats(fnName, args, nums, rangeMetas);
}

function evaluateRankAndDispersionStats(
  fnName: string,
  args: EtCalcValue[],
  nums: number[],
  rangeMetas?: Array<EtRangeRefMeta | null>
): EtCalcValue {
  if (fnName === "MEDIAN") {
    if (nums.length === 0) return "#NUM!";
    const sorted = [...nums].sort((left, right) => left - right);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  if (fnName === "LARGE" || fnName === "SMALL") {
    const listNums = collectNumericList([args[0]], rangeMetas ? [rangeMetas[0] ?? null] : undefined);
    const rankNum = Math.floor(coerceEtScalarToNumber(extractFirstEtScalar(args[1] ?? 1)));
    const sorted = [...listNums].sort((left, right) => (fnName === "LARGE" ? right - left : left - right));
    return rankNum >= 1 && rankNum <= sorted.length ? sorted[rankNum - 1] : "#NUM!";
  }
  if (fnName === "RANK" || fnName === "RANK.EQ") {
    const rawTarget = extractFirstEtScalar(args[0]);
    if (isEtErrorScalar(rawTarget)) return rawTarget;
    const isEmptyOrBool = typeof rawTarget === "boolean" || (typeof rawTarget === "string" && rawTarget === "");
    const target = isEmptyOrBool ? Number.NaN : coerceEtScalarToNumber(rawTarget);
    if (Number.isNaN(target)) return "#VALUE!";
    const refNums = collectNumericList([args[1]], rangeMetas ? [rangeMetas[1] ?? null] : undefined);
    const isAsc = coerceEtScalarToNumber(extractFirstEtScalar(args[2] ?? 0)) !== 0;
    const sorted = [...refNums].sort((left, right) => (isAsc ? left - right : right - left));
    const idx = sorted.indexOf(target);
    return idx >= 0 ? idx + 1 : "#N/A";
  }
  if (fnName === "VAR" || fnName === "VAR.S" || fnName === "STDEV" || fnName === "STDEV.S") {
    if (nums.length < 2) return "#DIV/0!";
    const mean = nums.reduce((acc, cur) => acc + cur, 0) / nums.length;
    const variance = nums.reduce((acc, curVal) => acc + (curVal - mean) ** 2, 0) / (nums.length - 1);
    return fnName.startsWith("STDEV") ? Math.sqrt(variance) : variance;
  }
  return "#NAME?";
}

interface SparseAreaBounds {
  sheetName?: string;
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
  rowSpan: number;
  colSpan: number;
}

function parseSingleAreaBounds(meta: EtRangeRefMeta | null | undefined): SparseAreaBounds | null {
  if (!meta || (meta.areaCount ?? 1) > 1) return null;
  const p1 = parseCellCoordString(meta.startCoord);
  const p2 = parseCellCoordString(meta.endCoord);
  if (!p1 || !p2) return null;
  const [minRow, maxRow] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
  const [minCol, maxCol] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
  return { sheetName: meta.sheetName, minRow, maxRow, minCol, maxCol, rowSpan: maxRow - minRow + 1, colSpan: maxCol - minCol + 1 };
}

function collectSparseUnionOffsets(
  areas: readonly SparseAreaBounds[],
  resolveSparseIndex: (sheetName?: string) => SheetSparseIndex | null
): Array<{ rowOff: number; colOff: number }> {
  const seenKeys = new Set<string>();
  const offsets: Array<{ rowOff: number; colOff: number }> = [];
  for (const area of areas) {
    const sparseIdx = resolveSparseIndex(area.sheetName);
    if (!sparseIdx) continue;
    for (const entry of sparseIdx.entries) {
      const rowOff = entry.row - area.minRow;
      const colOff = entry.col - area.minCol;
      if (rowOff < 0 || rowOff >= area.rowSpan || colOff < 0 || colOff >= area.colSpan) continue;
      const offKey = `${rowOff}:${colOff}`;
      if (!seenKeys.has(offKey)) {
        seenKeys.add(offKey);
        offsets.push({ rowOff, colOff });
      }
    }
  }
  return offsets;
}

function resolveConditionalStatArgsWithAnchor(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  omittedIndices?: ReadonlySet<number>
): EtCalcValue[] {
  if ((fnName !== "SUMIF" && fnName !== "AVERAGEIF") || args.length < 3 || omittedIndices?.has(2)) return args;
  if (isScalarFormulaError(args[0]) || isScalarFormulaError(args[2])) return args;
  const meta0 = rangeMetas[0];
  const meta2 = rangeMetas[2];
  if (!meta0 || !meta2 || (meta0.areaCount ?? 1) > 1 || (meta2.areaCount ?? 1) > 1) return args;
  const p0Start = parseCellCoordString(meta0.startCoord);
  const p0End = parseCellCoordString(meta0.endCoord);
  const p2Start = parseCellCoordString(meta2.startCoord);
  const p2End = parseCellCoordString(meta2.endCoord);
  if (!p0Start || !p0End || !p2Start || !p2End) return args;
  const rowSpan = Math.abs(p0End.row - p0Start.row) + 1;
  const colSpan = Math.abs(p0End.col - p0Start.col) + 1;
  if (rowSpan * colSpan > MAX_RANGE_MATRIX_CELLS) return args;
  if (Math.abs(p2End.row - p2Start.row) + 1 === rowSpan && Math.abs(p2End.col - p2Start.col) + 1 === colSpan) return args;
  const anchorRow = Math.min(p2Start.row, p2End.row);
  const anchorCol = Math.min(p2Start.col, p2End.col);
  const expandedThirdArg: EtScalar[][] = [];
  for (let i = 0; i < rowSpan; i += 1) {
    const rowVals: EtScalar[] = [];
    for (let j = 0; j < colSpan; j += 1) {
      rowVals.push(resolveCell(buildCellCoordString(anchorRow + i, anchorCol + j), meta2.sheetName));
    }
    expandedThirdArg.push(rowVals);
  }
  return [args[0], args[1], expandedThirdArg, ...args.slice(3)];
}

const META_DIRECT_LARGE_RANGE_FN_SET = new Set([
  "SUM", "SUMPRODUCT", "PRODUCT", "COUNT", "COUNTA", "COUNTBLANK",
  "AVERAGE", "AVERAGEA", "MAX", "MAXA", "MIN", "MINA",
  "MEDIAN", "LARGE", "SMALL", "RANK", "RANK.EQ", "VAR", "VAR.S", "STDEV", "STDEV.S",
  "SUBTOTAL", "COUNTIF", "COUNTIFS", "SUMIF", "AVERAGEIF", "SUMIFS", "AVERAGEIFS", "MAXIFS", "MINIFS",
  "VLOOKUP", "HLOOKUP", "MATCH", "XMATCH", "INDEX", "XLOOKUP",
  "ROWS", "COLUMNS", "ROW", "COLUMN", "AREAS", "OFFSET", "ISREF", "ISFORMULA", "FORMULATEXT"
]);

function isLargeRangeFastMetaAllowedForArg(fnName: string, argIdx: number): boolean {
  if (!META_DIRECT_LARGE_RANGE_FN_SET.has(fnName)) return false;
  if (fnName === "VLOOKUP" || fnName === "HLOOKUP" || fnName === "MATCH" || fnName === "XMATCH") return argIdx === 1;
  if (fnName === "XLOOKUP") return argIdx === 1 || argIdx === 2;
  if (fnName === "INDEX" || fnName === "OFFSET" || fnName === "ISREF" || fnName === "ISFORMULA" || fnName === "FORMULATEXT") {
    return argIdx === 0;
  }
  return true;
}

function tryExtractDirectLargeRangeMeta(
  fnName: string,
  argIdx: number,
  tokens: readonly FormulaToken[],
  span: LazyArgTokenSpan,
  resolveRawFormula?: (coord: string, sheetName?: string) => string
): EtRangeRefMeta | null {
  if (!isLargeRangeFastMetaAllowedForArg(fnName, argIdx)) return null;
  const len = span.end - span.start;
  let sheetName: string | undefined;
  let startText = "";
  let endText = "";
  const isAtomKind = (k?: FormulaToken["kind"]): boolean => k === "ident" || k === "num";
  if (len === 3 && isAtomKind(tokens[span.start]?.kind) && tokens[span.start + 1]?.kind === "colon" && isAtomKind(tokens[span.start + 2]?.kind)) {
    startText = tokens[span.start].text;
    endText = tokens[span.start + 2].text;
  } else if (len === 4 && tokens[span.start]?.kind === "sheetRef" && !tokens[span.start].text.includes(":") && isAtomKind(tokens[span.start + 1]?.kind) && tokens[span.start + 2]?.kind === "colon" && isAtomKind(tokens[span.start + 3]?.kind)) {
    sheetName = tokens[span.start].text;
    startText = tokens[span.start + 1].text;
    endText = tokens[span.start + 3].text;
  } else {
    return null;
  }
  const normPair = normalizeWholeRowColOrCellRange(startText, endText);
  if (!normPair) return null;
  if (sheetName && resolveRawFormula?.(normPair.startCoord, sheetName) === "#REF!") return null;
  const p1 = parseCellCoordString(normPair.startCoord);
  const p2 = parseCellCoordString(normPair.endCoord);
  if (!p1 || !p2) return null;
  if ((Math.abs(p2.row - p1.row) + 1) * (Math.abs(p2.col - p1.col) + 1) <= SPARSE_RANGE_SCAN_THRESHOLD) return null;
  return {
    sheetName,
    startCoord: normPair.startCoord,
    endCoord: normPair.endCoord,
    areaCount: 1,
    areas: [{ sheetName, startCoord: normPair.startCoord, endCoord: normPair.endCoord }]
  };
}

function materializeDeferredMetaArgsForCondFallback(
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null
): EtCalcValue[] {
  return args.map((argItem, idx) => {
    const meta = rangeMetas[idx];
    if (!meta || !Array.isArray(argItem) || argItem.length > 0) return argItem;
    const p1 = parseCellCoordString(meta.startCoord);
    const p2 = parseCellCoordString(meta.endCoord);
    if (!p1 || !p2) return argItem;
    return buildClampedOrSparseRangeMatrix(
      Math.min(p1.row, p2.row),
      Math.max(p1.row, p2.row),
      Math.min(p1.col, p2.col),
      Math.max(p1.col, p2.col),
      meta.sheetName,
      resolveCell,
      resolveSparseIndex?.(meta.sheetName) ?? null
    );
  });
}
const COND_STAT_FN_SET = new Set([
  "COUNTIF", "COUNTIFS", "SUMIF", "AVERAGEIF", "SUMIFS", "AVERAGEIFS", "MAXIFS", "MINIFS"
]);
const CORE_STAT_FN_SET = new Set([
  "SUM", "SUMPRODUCT", "PRODUCT", "COUNT", "COUNTA", "COUNTBLANK",
  "AVERAGE", "AVERAGEA", "MAX", "MAXA", "MIN", "MINA",
  "MEDIAN", "LARGE", "SMALL", "RANK", "RANK.EQ", "VAR", "VAR.S", "STDEV", "STDEV.S"
]);

function invokeSpreadsheetFunction(
  fnName: string,
  args: EtCalcValue[],
  rangeMetas: Array<EtRangeRefMeta | null>,
  resolveCell: (coord: string, sheetName?: string) => EtScalar,
  resolveRawFormula?: (coord: string, sheetName?: string) => string,
  calcOptions?: EtFormulaCalcOptions,
  omittedIndices?: ReadonlySet<number>,
  definedNames?: Readonly<Record<string, string>>,
  resolveSparseIndex?: (sheetName?: string) => SheetSparseIndex | null,
  isCellTrulyBlank?: (coord: string, sheetName?: string) => boolean
): EtCalcValue {
  if (fnName === "SUBTOTAL") return evaluateNativeSubtotal(args, rangeMetas, resolveCell, resolveRawFormula, calcOptions, resolveSparseIndex);
  if (CORE_STAT_FN_SET.has(fnName)) return evaluateCoreStatAndSumFunctions(fnName, args, rangeMetas, resolveCell, resolveRawFormula, resolveSparseIndex);
  const blankCheck = isCellTrulyBlank ?? ((coord: string, sh?: string): boolean => (resolveRawFormula ? resolveRawFormula(coord, sh) === "" && resolveCell(coord, sh) === "" : false));
  if (COND_STAT_FN_SET.has(fnName) && resolveSparseIndex) {
    const sparseCondRes = tryEvaluateSparseConditionalStatExact(fnName, args, rangeMetas, SPARSE_RANGE_SCAN_THRESHOLD, resolveCell, resolveSparseIndex, blankCheck, omittedIndices);
    if (sparseCondRes !== null) return sparseCondRes;
  }
  if ((fnName === "AND" || fnName === "OR" || fnName === "XOR") && resolveSparseIndex) {
    const gateRes = evaluateLogicalFunctions(fnName, replaceLargeRangeArgsWithSparseValues(args, rangeMetas, resolveCell, resolveSparseIndex), rangeMetas, omittedIndices);
    if (gateRes !== null) return gateRes;
  }
  if (COND_STAT_FN_SET.has(fnName)) {
    const eagerCondArgs = materializeDeferredMetaArgsForCondFallback(args, rangeMetas, resolveCell, resolveSparseIndex);
    const condArgs = resolveConditionalStatArgsWithAnchor(fnName, eagerCondArgs, rangeMetas, resolveCell, omittedIndices);
    const denseCondRes = evaluateDenseConditionalStatWithBlankSemantics(fnName, condArgs, rangeMetas, blankCheck);
    if (denseCondRes !== null) return denseCondRes;
  }
  const res =
    evaluateLogicalFunctions(fnName, args, rangeMetas, omittedIndices) ??
    evaluateConditionalStatFunctions(fnName, args) ??
    evaluateLookupAndRefFunctions(fnName, args, rangeMetas, resolveCell, omittedIndices, calcOptions?.selfCoord, definedNames, calcOptions?.currentSheetName, calcOptions?.visitingDefinedNames, resolveSparseIndex, resolveRawFormula) ??
    evaluateExtendedDateFunctions(fnName, args) ??
    evaluateExtendedTextFunctions(fnName, args) ??
    evaluateInfoAndFinanceFunctions(fnName, args, rangeMetas, resolveRawFormula) ??
    evaluateRoundingAndPowerMath(fnName, args) ??
    evaluateComprehensiveEtFunction(fnName, args, rangeMetas, { resolveCell, resolveRawFormula, parseCoord: parseCellCoordString, buildCoord: buildCellCoordString }, omittedIndices);
  return res !== null ? res : evaluateCoreStatAndSumFunctions(fnName, args, rangeMetas, resolveCell, resolveRawFormula, resolveSparseIndex);
}

interface ResolvedDefinedNameEntry {
  canonicalKey: string;
  expression: string;
  scopeSheetName?: string;
}

function parseCanonicalDefinedNameKey(rawKey: string): { canonicalKey: string; scopeSheetName?: string } {
  const splitInfo = splitScopedDefinedNameKey(rawKey);
  if (splitInfo.scopeSheetName !== undefined && splitInfo.bareName) {
    return {
      canonicalKey: `${splitInfo.scopeSheetName.toLowerCase()}!${splitInfo.bareName.toLowerCase()}`,
      scopeSheetName: splitInfo.scopeSheetName
    };
  }
  return { canonicalKey: rawKey.trim().toLowerCase() };
}

function resolveDefinedNameEntry(
  definedNames: Readonly<Record<string, string>> | undefined,
  identText: string,
  currentSheetName?: string
): ResolvedDefinedNameEntry | undefined {
  if (!definedNames) return undefined;
  const trimmedIdent = identText.trim();
  if (!trimmedIdent) return undefined;
  const identSplit = splitScopedDefinedNameKey(trimmedIdent);
  if (identSplit.scopeSheetName !== undefined) {
    const targetInfo = parseCanonicalDefinedNameKey(trimmedIdent);
    for (const [rawKey, exprVal] of Object.entries(definedNames)) {
      const keyInfo = parseCanonicalDefinedNameKey(rawKey);
      if (keyInfo.canonicalKey === targetInfo.canonicalKey) {
        return { canonicalKey: keyInfo.canonicalKey, expression: exprVal, scopeSheetName: keyInfo.scopeSheetName };
      }
    }
    return undefined;
  }
  const identLower = trimmedIdent.toLowerCase();
  if (currentSheetName) {
    const cleanSheet = unquoteAndUnescapeSheetName(currentSheetName);
    const expectedScoped = `${cleanSheet.toLowerCase()}!${identLower}`;
    for (const [rawKey, exprVal] of Object.entries(definedNames)) {
      const keyInfo = parseCanonicalDefinedNameKey(rawKey);
      if (keyInfo.canonicalKey === expectedScoped) {
        return { canonicalKey: keyInfo.canonicalKey, expression: exprVal, scopeSheetName: keyInfo.scopeSheetName ?? cleanSheet };
      }
    }
  }
  for (const [rawKey, exprVal] of Object.entries(definedNames)) {
    const keyInfo = parseCanonicalDefinedNameKey(rawKey);
    if (keyInfo.scopeSheetName !== undefined) continue;
    if (keyInfo.canonicalKey === identLower) {
      return { canonicalKey: keyInfo.canonicalKey, expression: exprVal };
    }
  }
  return undefined;
}

export function lookupDefinedNameExpression(
  definedNames: Readonly<Record<string, string>> | undefined,
  identText: string,
  currentSheetName?: string
): string | undefined {
  return resolveDefinedNameEntry(definedNames, identText, currentSheetName)?.expression;
}

export function parseNamedRangeMetaFromExpr(rawDefinedExpr: string): EtRangeRefMeta | null {
  const body = rawDefinedExpr.trim().replace(/^=+/, "").trim();
  const bangPos = findSheetSeparatorBangIndex(body);
  const sheetPart = bangPos > 0 ? body.slice(0, bangPos).trim().replace(/^'|'$/g, "").replace(/''/g, "'") : undefined;
  const coordPart = (bangPos > 0 ? body.slice(bangPos + 1) : body).trim().replace(/\$/g, "").toUpperCase();
  const segs = coordPart.split(":");
  if (segs.length === 1 && parseCellCoordString(segs[0])) {
    return { sheetName: sheetPart, startCoord: segs[0], endCoord: segs[0] };
  }
  if (segs.length === 2) {
    const normPair = normalizeWholeRowColOrCellRange(segs[0], segs[1]);
    if (normPair) return { sheetName: sheetPart, startCoord: normPair.startCoord, endCoord: normPair.endCoord };
  }
  return null;
}

function intersectRangeMetaPair(
  left: EtRangeRefMeta,
  right: EtRangeRefMeta,
  defaultSheet?: string
): EtRangeRefMeta | null {
  const normSheet = (sh?: string): string => (sh ?? defaultSheet ?? "").trim().replace(/^'|'$/g, "").toLowerCase();
  if (normSheet(left.sheetName) !== normSheet(right.sheetName)) return null;
  const lp1 = parseCellCoordString(left.startCoord);
  const lp2 = parseCellCoordString(left.endCoord);
  const rp1 = parseCellCoordString(right.startCoord);
  const rp2 = parseCellCoordString(right.endCoord);
  if (!lp1 || !lp2 || !rp1 || !rp2) return null;
  const minR = Math.max(Math.min(lp1.row, lp2.row), Math.min(rp1.row, rp2.row));
  const maxR = Math.min(Math.max(lp1.row, lp2.row), Math.max(rp1.row, rp2.row));
  const minC = Math.max(Math.min(lp1.col, lp2.col), Math.min(rp1.col, rp2.col));
  const maxC = Math.min(Math.max(lp1.col, lp2.col), Math.max(rp1.col, rp2.col));
  if (minR > maxR || minC > maxC) return null;
  return {
    sheetName: left.sheetName ?? right.sheetName,
    startCoord: buildCellCoordString(minR, minC),
    endCoord: buildCellCoordString(maxR, maxC)
  };
}

function intersectAreaMetaLists(
  leftList: EtRangeRefMeta[],
  rightList: EtRangeRefMeta[],
  defaultSheet?: string
): EtRangeRefMeta[] {
  const intersected: EtRangeRefMeta[] = [];
  for (const lArea of leftList) {
    for (const rArea of rightList) {
      const hit = intersectRangeMetaPair(lArea, rArea, defaultSheet);
      if (hit) intersected.push(hit);
    }
  }
  return intersected;
}

function parseAstOffsetIntArg(rawArg: EtCalcValue | undefined, isOmitted: boolean, defaultVal: number): number | string {
  if (rawArg === undefined || isOmitted) return defaultVal;
  const sc = extractFirstEtScalar(rawArg);
  if (typeof sc === "string") {
    if (sc.startsWith("#")) return sc;
    if (sc.trim() === "") return 0;
  }
  const num = coerceEtScalarToNumber(sc);
  return Number.isNaN(num) ? "#VALUE!" : Math.trunc(num);
}

function resolveOffsetTargetMeta(
  args: EtCalcValue[],
  meta0: EtRangeRefMeta | null,
  omittedIndices: ReadonlySet<number>
): { err?: string; meta?: EtRangeRefMeta } {
  const firstSc = extractFirstEtScalar(args[0]);
  if (isEtErrorScalar(firstSc) && !meta0) return { err: firstSc };
  if (!meta0 || (meta0.areaCount ?? 1) > 1) return { err: "#VALUE!" };
  const pStart = parseCellCoordString(meta0.startCoord);
  const pEnd = parseCellCoordString(meta0.endCoord);
  if (!pStart || !pEnd) return { err: "#REF!" };
  const rOff = parseAstOffsetIntArg(args[1], omittedIndices.has(1), 0);
  if (typeof rOff === "string") return { err: rOff };
  const cOff = parseAstOffsetIntArg(args[2], omittedIndices.has(2), 0);
  if (typeof cOff === "string") return { err: cOff };
  const height = parseAstOffsetIntArg(args[3], omittedIndices.has(3), Math.abs(pEnd.row - pStart.row) + 1);
  if (typeof height === "string") return { err: height };
  const width = parseAstOffsetIntArg(args[4], omittedIndices.has(4), Math.abs(pEnd.col - pStart.col) + 1);
  if (typeof width === "string") return { err: width };
  if (height === 0 || width === 0) return { err: "#REF!" };
  const baseRow = Math.min(pStart.row, pEnd.row) + rOff;
  const baseCol = Math.min(pStart.col, pEnd.col) + cOff;
  const startRow = height > 0 ? baseRow : baseRow + height + 1;
  const endRow = height > 0 ? baseRow + height - 1 : baseRow;
  const startCol = width > 0 ? baseCol : baseCol + width + 1;
  const endCol = width > 0 ? baseCol + width - 1 : baseCol;
  if (startRow < 1 || startCol < 0 || endRow > MAX_EXCEL_ROW || endCol > MAX_EXCEL_COL_ZERO) {
    return { err: "#REF!" };
  }
  return {
    meta: {
      sheetName: meta0.sheetName,
      startCoord: buildCellCoordString(startRow, startCol),
      endCoord: buildCellCoordString(endRow, endCol)
    }
  };
}

interface LazyArgTokenSpan {
  start: number;
  end: number;
  isOmitted: boolean;
}

interface LazyEvaluatedArg {
  val: EtCalcValue;
  areas: EtRangeRefMeta[] | null;
  closure?: EtLambdaClosure<FormulaToken> | null;
}

function scanFunctionArgumentTokenSpans(
  tokens: readonly FormulaToken[],
  startPos: number
): { spans: LazyArgTokenSpan[]; nextPos: number } {
  const spans: LazyArgTokenSpan[] = [];
  let cursor = startPos;
  let segStart = startPos;
  let parenDepth = 0;
  let braceDepth = 0;
  let sawAnyInside = false;
  while (cursor < tokens.length) {
    const tok = tokens[cursor];
    if (tok.kind === "paren" && tok.text === "(") { parenDepth += 1; sawAnyInside = true; cursor += 1; continue; }
    if (tok.kind === "paren" && tok.text === ")") {
      if (parenDepth === 0 && braceDepth === 0) {
        if (sawAnyInside || spans.length > 0) spans.push({ start: segStart, end: cursor, isOmitted: segStart === cursor });
        return { spans, nextPos: cursor + 1 };
      }
      parenDepth = Math.max(0, parenDepth - 1);
      cursor += 1;
      continue;
    }
    if (tok.kind === "brace") braceDepth = Math.max(0, braceDepth + (tok.text === "{" ? 1 : -1));
    if (tok.kind === "comma" && parenDepth === 0 && braceDepth === 0) {
      spans.push({ start: segStart, end: cursor, isOmitted: segStart === cursor });
      segStart = cursor + 1;
      sawAnyInside = true;
      cursor += 1;
      continue;
    }
    sawAnyInside = true;
    cursor += 1;
  }
  if (sawAnyInside || spans.length > 0) spans.push({ start: segStart, end: cursor, isOmitted: segStart === cursor });
  return { spans, nextPos: cursor };
}

function evalLazyArrayIf(
  condMat: EtScalar[][],
  spans: readonly LazyArgTokenSpan[],
  evalSpan: (span: LazyArgTokenSpan) => LazyEvaluatedArg
): LazyEvaluatedArg {
  let needsTrue = false;
  let needsFalse = false;
  for (const rowArr of condMat) {
    for (const item of rowArr) {
      const coerced = coerceConditionToBoolOrErr(item);
      if (coerced === true) needsTrue = true;
      else if (coerced === false) needsFalse = true;
    }
  }
  const trueVal: EtCalcValue = needsTrue ? (spans.length < 2 || spans[1].isOmitted ? 0 : evalSpan(spans[1]).val) : 0;
  const falseVal: EtCalcValue = needsFalse ? (spans.length < 3 ? false : (spans[2].isOmitted ? 0 : evalSpan(spans[2]).val)) : false;
  if (hasCircularErrorInValues([trueVal, falseVal])) return { val: "#CIRCULAR!", areas: null };
  const tMat = toBroadcastMatrix(trueVal);
  const fMat = toBroadcastMatrix(falseVal);
  const outRows = Math.max(condMat.length, needsTrue ? tMat.length : 1, needsFalse ? fMat.length : 1);
  const outCols = Math.max(condMat[0]?.length ?? 1, needsTrue ? (tMat[0]?.length ?? 1) : 1, needsFalse ? (fMat[0]?.length ?? 1) : 1);
  const outMat: EtScalar[][] = Array.from({ length: outRows }, (_unusedRow, i) =>
    Array.from({ length: outCols }, (_unusedCol, j) => {
      const cSc = readBroadcastCell(condMat, i, j);
      if (cSc === undefined) return "#N/A";
      const condRes = coerceConditionToBoolOrErr(cSc);
      if (typeof condRes === "string") return condRes;
      const picked = condRes ? readBroadcastCell(tMat, i, j) : readBroadcastCell(fMat, i, j);
      return picked === undefined ? "#N/A" : picked;
    })
  );
  return { val: outMat, areas: null };
}

function evalLazyIfShortCircuit(
  spans: readonly LazyArgTokenSpan[],
  evalSpan: (span: LazyArgTokenSpan) => LazyEvaluatedArg
): LazyEvaluatedArg {
  if (spans.length === 0) return { val: "#VALUE!", areas: null };
  const condEvaluated = evalSpan(spans[0]);
  if (Array.isArray(condEvaluated.val)) {
    return evalLazyArrayIf(toBroadcastMatrix(condEvaluated.val), spans, evalSpan);
  }
  const cond = coerceConditionToBoolOrErr(condEvaluated.val);
  if (typeof cond === "string") return { val: cond, areas: null };
  if (cond) {
    if (spans.length < 2 || spans[1].isOmitted) return { val: 0, areas: null };
    return evalSpan(spans[1]);
  }
  if (spans.length < 3) return { val: false, areas: null };
  if (spans[2].isOmitted) return { val: 0, areas: null };
  return evalSpan(spans[2]);
}

function evalLazyIfsOrSwitchShortCircuit(
  fnName: string,
  spans: readonly LazyArgTokenSpan[],
  evalSpan: (span: LazyArgTokenSpan) => LazyEvaluatedArg
): LazyEvaluatedArg {
  if (fnName === "IFS") {
    if (spans.length < 2 || spans.length % 2 !== 0) return { val: "#VALUE!", areas: null };
    for (let i = 0; i + 1 < spans.length; i += 2) {
      const cond = coerceConditionToBoolOrErr(extractFirstEtScalar(evalSpan(spans[i]).val));
      if (typeof cond === "string") return { val: cond, areas: null };
      if (cond) return spans[i + 1].isOmitted ? { val: 0, areas: null } : evalSpan(spans[i + 1]);
    }
    return { val: "#N/A", areas: null };
  }
  if (spans.length < 3) return { val: "#VALUE!", areas: null };
  const firstSc = extractFirstEtScalar(evalSpan(spans[0]).val);
  if (isEtErrorScalar(firstSc)) return { val: firstSc, areas: null };
  const exprKey = scalarToEtText(firstSc).toLowerCase();
  for (let i = 1; i + 1 < spans.length; i += 2) {
    const caseSc = extractFirstEtScalar(evalSpan(spans[i]).val);
    if (isEtErrorScalar(caseSc)) return { val: caseSc, areas: null };
    if (scalarToEtText(caseSc).toLowerCase() === exprKey) {
      return spans[i + 1].isOmitted ? { val: 0, areas: null } : evalSpan(spans[i + 1]);
    }
  }
  if (spans.length % 2 === 0) {
    const defSpan = spans[spans.length - 1];
    return defSpan.isOmitted ? { val: 0, areas: null } : evalSpan(defSpan);
  }
  return { val: "#N/A", areas: null };
}

function evalLazyChooseShortCircuit(
  spans: readonly LazyArgTokenSpan[],
  evalSpan: (span: LazyArgTokenSpan) => LazyEvaluatedArg
): LazyEvaluatedArg {
  if (spans.length < 2) return { val: "#VALUE!", areas: null };
  const idxEvaluated = evalSpan(spans[0]).val;
  const firstSc = extractFirstEtScalar(idxEvaluated);
  if (isEtErrorScalar(firstSc)) return { val: firstSc, areas: null };
  const idxOne = Math.floor(coerceEtScalarToNumber(firstSc));
  if (Number.isNaN(idxOne) || idxOne < 1 || idxOne >= spans.length) return { val: "#VALUE!", areas: null };
  return spans[idxOne].isOmitted ? { val: 0, areas: null } : evalSpan(spans[idxOne]);
}

function evalLazyIfErrorOrIfNaShortCircuit(
  fnName: string,
  spans: readonly LazyArgTokenSpan[],
  evalSpan: (span: LazyArgTokenSpan) => LazyEvaluatedArg
): LazyEvaluatedArg {
  if (spans.length < 2) return { val: "#VALUE!", areas: null };
  const primary = evalSpan(spans[0]);
  if (hasCircularErrorInValues([primary.val])) return { val: "#CIRCULAR!", areas: null };
  const isTargetErr = (sc: EtScalar): boolean => (fnName === "IFNA" ? sc === "#N/A" : isEtErrorScalar(sc));
  if (Array.isArray(primary.val)) {
    const hasAnyErr = flattenEtValueToList(primary.val).some(isTargetErr);
    if (!hasAnyErr) return primary;
    const fbRes = spans[1].isOmitted ? { val: 0 as EtCalcValue, areas: null } : evalSpan(spans[1]);
    if (hasCircularErrorInValues([fbRes.val])) return { val: "#CIRCULAR!", areas: null };
    const fbScalar = extractFirstEtScalar(fbRes.val);
    return { val: mapCalcValueScalars(primary.val, (sc) => (isTargetErr(sc) ? fbScalar : sc)), areas: null };
  }
  if (!isTargetErr(primary.val)) return primary;
  if (spans[1].isOmitted) return { val: 0, areas: null };
  return evalSpan(spans[1]);
}

function isMetaOnlyRefArg(fnName: string, argIdx: number): boolean {
  if (fnName === "ROWS" || fnName === "COLUMNS" || fnName === "ROW" || fnName === "COLUMN" || fnName === "AREAS") {
    return true;
  }
  if (fnName === "ISREF" || fnName === "ISFORMULA" || fnName === "FORMULATEXT" || fnName === "OFFSET") {
    return argIdx === 0;
  }
  return false;
}

function hasHugeAreaInList(areas: readonly EtRangeRefMeta[]): boolean {
  return areas.some((area) => {
    const p1 = parseCellCoordString(area.startCoord);
    const p2 = parseCellCoordString(area.endCoord);
    return p1 !== null && p2 !== null && (Math.abs(p2.row - p1.row) + 1) * (Math.abs(p2.col - p1.col) + 1) > SPARSE_RANGE_SCAN_THRESHOLD;
  });
}

const LAMBDA_HIGHER_ORDER_FN_SET = new Set(["MAP", "BYROW", "BYCOL", "REDUCE", "SCAN", "MAKEARRAY"]);

class FormulaAstEvaluator {
  private pos = 0;
  private lastExprAreas: EtRangeRefMeta[] | null = null;
  private lastExprClosure: EtLambdaClosure<FormulaToken> | null = null;
  private suppressAreaMaterializationDepth = 0;

  constructor(
    private readonly tokens: FormulaToken[],
    private readonly resolveCell: (coord: string, sheetName?: string, overrideOptions?: EtFormulaCalcOptions) => EtScalar,
    private readonly resolveRawFormula?: (coord: string, sheetName?: string) => string,
    private readonly definedNames?: Readonly<Record<string, string>>,
    private readonly sheetNamesInOrder?: readonly string[],
    private readonly resolveSpillRange?: (coord: string, sheetName?: string, overrideOptions?: EtFormulaCalcOptions) => EtCalcValue,
    private readonly calcOptions?: EtFormulaCalcOptions,
    private readonly cyclicDefinedNameMemo?: Set<string>,
    private readonly resolveSparseIndex?: (sheetName?: string, overrideOptions?: EtFormulaCalcOptions) => SheetSparseIndex | null,
    private readonly deferLargeAreaMaterialization = false,
    private readonly metaOnlyTopLevel = false,
    private readonly lexicalEnv?: EtLexicalEnv<FormulaToken>,
    private readonly lambdaCallDepth = 0,
    private readonly isCellTrulyBlank?: (coord: string, sheetName?: string, overrideOptions?: EtFormulaCalcOptions) => boolean
  ) {}

  public hasUnconsumedTokens(): boolean {
    return this.pos !== this.tokens.length;
  }

  public parseFullFormula(): EtCalcValue {
    if (this.tokens.length === 0) return 0;
    const out = this.parseComparison();
    if (this.pos !== this.tokens.length) {
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      return typeof out === "string" && isEtErrorScalar(out) ? out : "#ERROR!";
    }
    return out;
  }

  private peek(): FormulaToken | undefined {
    return this.tokens[this.pos];
  }

  private consume(): FormulaToken {
    const tok = this.tokens[this.pos];
    this.pos += 1;
    return tok;
  }

  private isBlankCellTokenSlice(startIdx: number, endIdx: number): boolean {
    if (!this.resolveRawFormula) return false;
    if (endIdx - startIdx === 1 && this.tokens[startIdx]?.kind === "ident") {
      const ident = this.tokens[startIdx].text;
      if (parseCellCoordString(ident)) return this.resolveRawFormula(ident) === "";
    }
    if (endIdx - startIdx === 2 && this.tokens[startIdx]?.kind === "sheetRef" && this.tokens[startIdx + 1]?.kind === "ident") {
      const ident = this.tokens[startIdx + 1].text;
      if (parseCellCoordString(ident)) return this.resolveRawFormula(ident, this.tokens[startIdx].text) === "";
    }
    return false;
  }

  public parseComparison(): EtCalcValue {
    const leftStart = this.pos;
    let left = this.parseConcat();
    let leftBlank = this.isBlankCellTokenSlice(leftStart, this.pos);
    while (this.peek()?.kind === "op" && ["=", "<>", ">", "<", ">=", "<="].includes(this.peek()!.text)) {
      const op = this.consume().text;
      const rightStart = this.pos;
      const right = this.parseConcat();
      const rightBlank = this.isBlankCellTokenSlice(rightStart, this.pos);
      left = applyBinaryScalarOrBroadcast(left, right, (lScalar, rScalar) =>
        compareEtScalars(lScalar, rScalar, op, leftBlank, rightBlank)
      );
      this.lastExprAreas = null;
      leftBlank = false;
    }
    return left;
  }

  private parseConcat(): EtCalcValue {
    let left = this.parseAdditive();
    while (this.peek()?.kind === "op" && this.peek()!.text === "&") {
      this.consume();
      const right = this.parseAdditive();
      left = applyBinaryScalarOrBroadcast(left, right, (leftItem, rightItem) => {
        if (isEtErrorScalar(leftItem)) return leftItem;
        if (isEtErrorScalar(rightItem)) return rightItem;
        return `${scalarToEtText(leftItem)}${scalarToEtText(rightItem)}`;
      });
      this.lastExprAreas = null;
    }
    return left;
  }

  public getResolvedAreas(): EtRangeRefMeta[] | null {
    return this.lastExprAreas;
  }

  private parseAdditive(): EtCalcValue {
    let left = this.parseMultiplicative();
    while (this.peek()?.kind === "op" && (this.peek()!.text === "+" || this.peek()!.text === "-")) {
      const op = this.consume().text;
      const right = this.parseMultiplicative();
      left = applyBinaryScalarOrBroadcast(left, right, (leftItem, rightItem) => {
        if (isEtErrorScalar(leftItem)) return leftItem;
        if (isEtErrorScalar(rightItem)) return rightItem;
        const lNum = coerceEtScalarToNumber(leftItem);
        const rNum = coerceEtScalarToNumber(rightItem);
        if (Number.isNaN(lNum) || Number.isNaN(rNum)) return "#VALUE!";
        return addSubWithExcelPrecision15(lNum, rNum, op === "-");
      });
      this.lastExprAreas = null;
    }
    return left;
  }

  private parseMultiplicative(): EtCalcValue {
    let left = this.parseExponent();
    while (this.peek()?.kind === "op" && (this.peek()!.text === "*" || this.peek()!.text === "/")) {
      const op = this.consume().text;
      const right = this.parseExponent();
      left = applyBinaryScalarOrBroadcast(left, right, (leftItem, rightItem) => {
        if (isEtErrorScalar(leftItem)) return leftItem;
        if (isEtErrorScalar(rightItem)) return rightItem;
        const lNum = coerceEtScalarToNumber(leftItem);
        const rNum = coerceEtScalarToNumber(rightItem);
        if (Number.isNaN(lNum) || Number.isNaN(rNum)) return "#VALUE!";
        if (op === "/") return rNum === 0 ? "#DIV/0!" : lNum / rNum;
        return lNum * rNum;
      });
      this.lastExprAreas = null;
    }
    return left;
  }

  private parseExponent(): EtCalcValue {
    let left = this.parseUnary();
    while (this.peek()?.kind === "op" && this.peek()!.text === "^") {
      this.consume();
      const right = this.parseUnary();
      left = applyBinaryScalarOrBroadcast(left, right, (leftItem, rightItem) => {
        if (isEtErrorScalar(leftItem)) return leftItem;
        if (isEtErrorScalar(rightItem)) return rightItem;
        const lNum = coerceEtScalarToNumber(leftItem);
        const rNum = coerceEtScalarToNumber(rightItem);
        if (Number.isNaN(lNum) || Number.isNaN(rNum)) return "#VALUE!";
        if (lNum === 0 && rNum < 0) return "#DIV/0!";
        if (lNum === 0 && rNum === 0) return "#NUM!";
        const out = lNum ** rNum;
        return Number.isNaN(out) || !Number.isFinite(out) ? "#NUM!" : out;
      });
      this.lastExprAreas = null;
    }
    return left;
  }

  private parseUnary(): EtCalcValue {
    if (this.peek()?.kind === "op" && this.peek()!.text === "@") {
      this.consume();
      let innerVal: EtCalcValue;
      let innerAreas: EtRangeRefMeta[] | null = null;
      this.suppressAreaMaterializationDepth += 1;
      try {
        innerVal = this.parseUnary();
        innerAreas = this.lastExprAreas ? [...this.lastExprAreas] : null;
      } finally {
        this.suppressAreaMaterializationDepth -= 1;
      }
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      return applyImplicitIntersectionOperator(
        innerVal,
        innerAreas,
        this.calcOptions?.selfCoord,
        (coord, sh) => this.resolveCell(coord, sh, this.calcOptions)
      );
    }
    if (this.peek()?.kind === "op" && (this.peek()!.text === "-" || this.peek()!.text === "+")) {
      const op = this.consume().text;
      const inner = this.parseUnary();
      this.lastExprAreas = null;
      return applyBinaryScalarOrBroadcast(inner, 0, (valItem) => {
        if (isEtErrorScalar(valItem)) return valItem;
        const num = coerceEtScalarToNumber(valItem);
        if (Number.isNaN(num)) return "#VALUE!";
        return op === "-" ? -num : num;
      });
    }
    return this.parsePostfix();
  }

  private parseRangeEndpointAtom(): EtCalcValue {
    let baseVal = this.parsePrimary();
    while (this.peek()?.kind === "paren" && this.peek()!.text === "(") {
      this.consume();
      const activeClosure = this.lastExprClosure;
      this.lastExprClosure = null;
      if (!activeClosure) {
        const skipped = scanFunctionArgumentTokenSpans(this.tokens, this.pos);
        this.pos = skipped.nextPos;
        this.lastExprAreas = null;
        return "#VALUE!";
      }
      baseVal = this.invokeParsedLambdaClosure(activeClosure);
    }
    return baseVal;
  }

  private parseRefRange(): EtCalcValue {
    let curVal = this.parseRangeEndpointAtom();
    let curAreas = this.lastExprAreas ? [...this.lastExprAreas] : null;
    while (this.peek()?.kind === "colon") {
      this.consume();
      if (this.lastExprClosure) {
        this.lastExprClosure = null;
        this.lastExprAreas = null;
        return "#VALUE!";
      }
      const rhsVal = this.parseRangeEndpointAtom();
      const rhsAreas = this.lastExprAreas ? [...this.lastExprAreas] : null;
      const combined = combineRangeOperatorEndpoints(curVal, curAreas, rhsVal, rhsAreas, this.calcOptions?.currentSheetName);
      if (combined.err || !combined.meta) {
        this.lastExprAreas = null;
        return combined.err ?? "#VALUE!";
      }
      curAreas = [combined.meta];
      curVal = this.peek()?.kind === "colon" ? 0 : this.resolveRangeOrDeferredArea(combined.meta);
    }
    if (curAreas) this.lastExprAreas = curAreas;
    return curVal;
  }

  private parsePostfix(): EtCalcValue {
    let baseVal = this.parseRefIntersection();
    while (this.peek()?.kind === "op" && this.peek()!.text === "%") {
      this.consume();
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      baseVal = applyBinaryScalarOrBroadcast(baseVal, PERCENT_FACTOR, (valItem) => {
        if (isEtErrorScalar(valItem)) return valItem;
        const num = coerceEtScalarToNumber(valItem);
        return Number.isNaN(num) ? "#VALUE!" : num / PERCENT_FACTOR;
      });
    }
    return baseVal;
  }

  private canNextStartRefIntersection(): boolean {
    const next = this.peek();
    if (!next || !next.wsBefore) return false;
    if (next.kind === "sheetRef" || next.kind === "structRef") return true;
    if (next.kind === "paren" && next.text === "(") return true;
    if (next.kind === "ident" && next.text !== "TRUE" && next.text !== "FALSE") {
      const after = this.tokens[this.pos + 1];
      return !(after?.kind === "paren" && after.text === "(");
    }
    return false;
  }

  private parseRefIntersection(): EtCalcValue {
    const baseVal = this.parseRefRange();
    let curAreas = this.lastExprAreas;
    if (!curAreas || !this.canNextStartRefIntersection()) {
      return baseVal;
    }
    let hasError: string | null = typeof baseVal === "string" && isEtErrorScalar(baseVal) ? baseVal : null;
    while (this.canNextStartRefIntersection()) {
      const rhsVal = this.parseRefRange();
      const rhsAreas = this.lastExprAreas;
      if (hasError) continue;
      if (typeof rhsVal === "string" && isEtErrorScalar(rhsVal)) {
        hasError = rhsVal;
        continue;
      }
      if (!curAreas || !rhsAreas) {
        hasError = "#VALUE!";
        continue;
      }
      curAreas = intersectAreaMetaLists(curAreas, rhsAreas, this.calcOptions?.currentSheetName);
      if (curAreas.length === 0) hasError = "#NULL!";
    }
    if (hasError || !curAreas || curAreas.length === 0) {
      this.lastExprAreas = null;
      return hasError ?? "#NULL!";
    }
    return this.materializeAreasValue(curAreas);
  }

  private materializeAreasValue(areas: EtRangeRefMeta[]): EtCalcValue {
    for (const area of areas) {
      if (area.sheetName && !area.sheetName.includes(":") && this.resolveRawFormula?.(area.startCoord, area.sheetName) === "#REF!") {
        this.lastExprAreas = null;
        return "#REF!";
      }
    }
    if (this.suppressAreaMaterializationDepth > 0 || this.peek()?.kind === "colon") {
      this.lastExprAreas = areas;
      return 0;
    }
    if (this.pos >= this.tokens.length && (this.metaOnlyTopLevel || (this.deferLargeAreaMaterialization && hasHugeAreaInList(areas)))) {
      this.lastExprAreas = areas;
      return [];
    }
    if (areas.length === 1) {
      const single = areas[0];
      const val = single.startCoord === single.endCoord && !single.sheetName?.includes(":")
        ? this.resolveCell(single.startCoord, single.sheetName, this.calcOptions)
        : this.expandCellRangeMatrix(single.startCoord, single.endCoord, single.sheetName);
      this.lastExprAreas = [single];
      return val;
    }
    const flatOut: EtScalar[] = [];
    for (const area of areas) {
      if (area.startCoord === area.endCoord && !area.sheetName?.includes(":")) {
        flatOut.push(this.resolveCell(area.startCoord, area.sheetName, this.calcOptions));
      } else {
        flatOut.push(...flattenEtValueToList(this.expandCellRangeMatrix(area.startCoord, area.endCoord, area.sheetName)));
      }
    }
    this.lastExprAreas = areas;
    return flatOut;
  }

  private parseArrayConstant(): EtScalar[][] {
    this.consume();
    const matrix: EtScalar[][] = [];
    let currentRow: EtScalar[] = [];
    while (this.peek() && !(this.peek()!.kind === "brace" && this.peek()!.text === "}")) {
      const elem = extractFirstEtScalar(this.parseComparison());
      currentRow.push(elem);
      if (this.peek()?.kind === "comma") {
        this.consume();
      } else if (this.peek()?.kind === "semi") {
        this.consume();
        matrix.push(currentRow);
        currentRow = [];
      }
    }
    if (currentRow.length > 0) matrix.push(currentRow);
    if (this.peek()?.kind === "brace") this.consume();
    this.lastExprAreas = null;
    return matrix;
  }

  private evaluateArgTokenSpan(
    span: LazyArgTokenSpan,
    deferLarge = false,
    metaOnly = false,
    overrideEnv?: EtLexicalEnv<FormulaToken>
  ): LazyEvaluatedArg {
    if (span.isOmitted) return { val: 0, areas: null, closure: null };
    const subEval = new FormulaAstEvaluator(
      this.tokens.slice(span.start, span.end),
      this.resolveCell,
      this.resolveRawFormula,
      this.definedNames,
      this.sheetNamesInOrder,
      this.resolveSpillRange,
      this.calcOptions,
      this.cyclicDefinedNameMemo,
      this.resolveSparseIndex,
      deferLarge,
      metaOnly,
      overrideEnv ?? this.lexicalEnv,
      this.lambdaCallDepth,
      this.isCellTrulyBlank
    );
    const val = subEval.parseFullFormula();
    return { val, areas: subEval.lastExprAreas, closure: subEval.lastExprClosure };
  }

  private evaluateSubTokensWithEnv(
    subTokens: readonly FormulaToken[],
    nextEnv: EtLexicalEnv<FormulaToken>,
    nextDepth: number
  ): LazyEvaluatedArg {
    if (nextDepth > MAX_FORMULA_RECURSION_DEPTH) return { val: "#NUM!", areas: null, closure: null };
    const subEval = new FormulaAstEvaluator(
      [...subTokens],
      this.resolveCell,
      this.resolveRawFormula,
      this.definedNames,
      this.sheetNamesInOrder,
      this.resolveSpillRange,
      this.calcOptions,
      this.cyclicDefinedNameMemo,
      this.resolveSparseIndex,
      false,
      false,
      nextEnv,
      nextDepth,
      this.isCellTrulyBlank
    );
    const val = subEval.parseFullFormula();
    return { val, areas: subEval.lastExprAreas, closure: subEval.lastExprClosure };
  }

  private evaluateLetForm(spans: readonly LazyArgTokenSpan[]): LazyEvaluatedArg {
    if (spans.length < 3 || spans.length % 2 === 0) return { val: "#VALUE!", areas: null, closure: null };
    const envMap = new Map<string, EtLexicalBinding<FormulaToken>>(this.lexicalEnv);
    for (let i = 0; i + 1 < spans.length - 1; i += 2) {
      const nameSpan = spans[i]!;
      if (nameSpan.end - nameSpan.start !== 1 || this.tokens[nameSpan.start]?.kind !== "ident") {
        return { val: "#NAME?", areas: null, closure: null };
      }
      const varIdent = this.tokens[nameSpan.start]!.text;
      const valEval = this.evaluateArgTokenSpan(spans[i + 1]!, false, false, envMap);
      if (valEval.closure) {
        envMap.set(varIdent, { closure: valEval.closure, value: "#CALC!", areas: null });
      } else {
        envMap.set(varIdent, { value: valEval.val, areas: valEval.areas });
      }
    }
    return this.evaluateArgTokenSpan(spans[spans.length - 1]!, false, false, envMap);
  }

  private evaluateLambdaForm(spans: readonly LazyArgTokenSpan[]): LazyEvaluatedArg {
    if (spans.length < 1) return { val: "#VALUE!", areas: null, closure: null };
    const paramNames: string[] = [];
    for (let i = 0; i < spans.length - 1; i += 1) {
      const pSpan = spans[i]!;
      if (pSpan.end - pSpan.start !== 1 || this.tokens[pSpan.start]?.kind !== "ident") {
        return { val: "#VALUE!", areas: null, closure: null };
      }
      paramNames.push(this.tokens[pSpan.start]!.text);
    }
    const bodySpan = spans[spans.length - 1]!;
    if (bodySpan.isOmitted) return { val: "#VALUE!", areas: null, closure: null };
    const closureObj: EtLambdaClosure<FormulaToken> = {
      __etLambdaBrand: true,
      paramNames,
      bodyTokens: this.tokens.slice(bodySpan.start, bodySpan.end),
      capturedEnv: new Map(this.lexicalEnv)
    };
    return { val: "#CALC!", areas: null, closure: closureObj };
  }

  private invokeParsedLambdaClosure(closure: EtLambdaClosure<FormulaToken>): EtCalcValue {
    const scanned = scanFunctionArgumentTokenSpans(this.tokens, this.pos);
    this.pos = scanned.nextPos;
    if (this.lambdaCallDepth + 1 > MAX_FORMULA_RECURSION_DEPTH) {
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      return "#NUM!";
    }
    const evalArgs = scanned.spans.map((spanItem) => {
      if (spanItem.isOmitted) return { val: 0 as EtCalcValue, areas: null, isOmitted: true };
      const argRes = this.evaluateArgTokenSpan(spanItem);
      return { val: argRes.val, areas: argRes.areas, isOmitted: false };
    });
    let capturedClosure: EtLambdaClosure<FormulaToken> | null = null;
    const out = invokeLambdaClosureWithArgs(closure, evalArgs, (bodyToks, nextEnv) => {
      const bodyRes = this.evaluateSubTokensWithEnv(bodyToks, nextEnv, this.lambdaCallDepth + 1);
      capturedClosure = bodyRes.closure ?? null;
      return { val: bodyRes.val, areas: bodyRes.areas };
    });
    this.lastExprAreas = out.areas;
    this.lastExprClosure = capturedClosure;
    return out.val;
  }

  private evaluateHigherOrderLambdaCall(fnName: string, spans: readonly LazyArgTokenSpan[]): EtCalcValue {
    if (spans.length < 2) return "#VALUE!";
    const lastEval = this.evaluateArgTokenSpan(spans[spans.length - 1]!);
    if (!lastEval.closure) return "#VALUE!";
    const activeClosure = lastEval.closure;
    const prefixVals = spans.slice(0, -1).map((spanItem) => (spanItem.isOmitted ? undefined : this.evaluateArgTokenSpan(spanItem).val));
    const orderedVals: EtCalcValue[] = fnName === "REDUCE" || fnName === "SCAN"
      ? [prefixVals[0] ?? 0, prefixVals[1] ?? ""]
      : prefixVals.map((item) => item ?? "");
    return evaluateLambdaHelperFunction(fnName, orderedVals, activeClosure, (stepArgs) => {
      const wrapped = stepArgs.map((argVal) => ({ val: argVal, areas: null, isOmitted: false }));
      return invokeLambdaClosureWithArgs(activeClosure, wrapped, (bodyToks, nextEnv) => {
        const res = this.evaluateSubTokensWithEnv(bodyToks, nextEnv, this.lambdaCallDepth + 1);
        return { val: res.val, areas: res.areas };
      }).val;
    });
  }

  private tryEvaluateLazyBranchFunction(
    fnName: string,
    spans: readonly LazyArgTokenSpan[]
  ): LazyEvaluatedArg | null {
    const evalFn = (span: LazyArgTokenSpan): LazyEvaluatedArg => this.evaluateArgTokenSpan(span);
    if (fnName === "IF") return evalLazyIfShortCircuit(spans, evalFn);
    if (fnName === "IFS" || fnName === "SWITCH") return evalLazyIfsOrSwitchShortCircuit(fnName, spans, evalFn);
    if (fnName === "CHOOSE") return evalLazyChooseShortCircuit(spans, evalFn);
    if (fnName === "IFERROR" || fnName === "IFNA") return evalLazyIfErrorOrIfNaShortCircuit(fnName, spans, evalFn);
    return null;
  }

  private expandCellRangeMatrix(startCoord: string, endCoord: string, sheetName?: string): EtScalar[][] {
    if (sheetName && sheetName.includes(":") && this.sheetNamesInOrder && this.sheetNamesInOrder.length > 0) {
      return this.expand3DSheetRangeMatrix(sheetName, startCoord, endCoord);
    }
    const p1 = parseCellCoordString(startCoord);
    const p2 = parseCellCoordString(endCoord);
    if (!p1 || !p2) return [[0]];
    const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
    const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
    const sparseIdx = this.resolveSparseIndex ? this.resolveSparseIndex(sheetName, this.calcOptions) : null;
    return buildClampedOrSparseRangeMatrix(
      minR,
      maxR,
      minC,
      maxC,
      sheetName,
      (coord, targetSh) => this.resolveCell(coord, targetSh, this.calcOptions),
      sparseIdx
    );
  }

  private expand3DSheetRangeMatrix(sheetSpanText: string, startCoord: string, endCoord: string): EtScalar[][] {
    const pair = split3DSheetSpanNames(sheetSpanText);
    if (!pair) return [["#REF!"]];
    const names = this.sheetNamesInOrder ?? [];
    const idx1 = names.findIndex((sh) => sh.toLowerCase() === pair[0].toLowerCase());
    const idx2 = names.findIndex((sh) => sh.toLowerCase() === pair[1].toLowerCase());
    if (idx1 < 0 || idx2 < 0) return [["#REF!"]];
    const p1 = parseCellCoordString(startCoord);
    const p2 = parseCellCoordString(endCoord);
    if (!p1 || !p2) return [["#REF!"]];
    const [minR, maxR] = [Math.min(p1.row, p2.row), Math.max(p1.row, p2.row)];
    const [minC, maxC] = [Math.min(p1.col, p2.col), Math.max(p1.col, p2.col)];
    const collectedRows: EtScalar[][] = [];
    for (let k = Math.min(idx1, idx2); k <= Math.max(idx1, idx2); k += 1) {
      const shName = names[k];
      const subMat = buildClampedOrSparseRangeMatrix(
        minR,
        maxR,
        minC,
        maxC,
        shName,
        (coord, targetSh) => this.resolveCell(coord, targetSh, this.calcOptions),
        this.resolveSparseIndex?.(shName, this.calcOptions)
      );
      collectedRows.push(...subMat);
    }
    return collectedRows;
  }

  private resolveSpillRefValueAndMeta(anchorText: string, targetSheet?: string): EtCalcValue {
    this.lastExprClosure = null;
    if (!this.resolveSpillRange) {
      this.lastExprAreas = null;
      return this.resolveCell(anchorText, targetSheet, this.calcOptions);
    }
    const spillVal = this.resolveSpillRange(anchorText, targetSheet, this.calcOptions);
    if (!Array.isArray(spillVal)) {
      this.lastExprAreas = null;
      return spillVal;
    }
    const normAnchor = anchorText.trim().replace(/\$/g, "").toUpperCase();
    const anchorPos = parseCellCoordString(normAnchor);
    if (!anchorPos) {
      this.lastExprAreas = null;
      return spillVal;
    }
    const rowCnt = Math.max(1, spillVal.length);
    const colCnt = Math.max(1, Array.isArray(spillVal[0]) ? spillVal[0].length : 1);
    const endCoord = buildCellCoordString(anchorPos.row + rowCnt - 1, anchorPos.col + colCnt - 1);
    this.lastExprAreas = [{ sheetName: targetSheet, startCoord: normAnchor, endCoord }];
    return spillVal;
  }
  private resolveRangeOrDeferredArea(meta: EtRangeRefMeta): EtCalcValue {
    this.lastExprClosure = null;
    if (this.canNextStartRefIntersection()) {
      this.lastExprAreas = [meta];
      return 0;
    }
    return this.materializeAreasValue([meta]);
  }

  private canConsumeSimpleStaticRangePair(leftText: string, targetSheet?: string): boolean {
    if (this.tokens[this.pos]?.kind !== "colon") return false;
    const endTok = this.tokens[this.pos + 1];
    if (!endTok || (endTok.kind !== "ident" && endTok.kind !== "num")) return false;
    const afterEnd = this.tokens[this.pos + 2];
    if (afterEnd?.kind === "paren" && afterEnd.text === "(") return false;
    if (afterEnd?.kind === "op" && afterEnd.text === "#") return false;
    if (endTok.kind === "ident" && !targetSheet) {
      const hasLexOrName =
        Boolean(this.lexicalEnv?.has(endTok.text)) ||
        resolveDefinedNameEntry(this.definedNames, endTok.text, this.calcOptions?.currentSheetName) !== undefined;
      if (hasLexOrName) return false;
    }
    return normalizeWholeRowColOrCellRange(leftText, endTok.text) !== null;
  }

  private parseSheetSingleOrNamedRef(targetSheet: string, identText: string): EtCalcValue {
    if (split3DSheetSpanNames(targetSheet) !== null) {
      this.lastExprAreas = null;
      return this.expandCellRangeMatrix(identText, identText, targetSheet);
    }
    const scopedLookup = `'${targetSheet.replace(/'/g, "''")}'!${identText}`;
    const scopedEntry = resolveDefinedNameEntry(this.definedNames, scopedLookup);
    if (scopedEntry !== undefined) return this.evaluateNamedRefEntry(scopedEntry);
    if (!parseCellCoordString(identText)) {
      this.lastExprAreas = null;
      return "#NAME?";
    }
    return this.resolveRangeOrDeferredArea({ sheetName: targetSheet, startCoord: identText, endCoord: identText });
  }

  private parseSheetQualifiedRef(): EtCalcValue {
    const targetSheet = this.consume().text;
    const nextIdent = this.peek();
    if (nextIdent?.kind === "err") {
      this.consume();
      this.lastExprAreas = null;
      return nextIdent.text;
    }
    if (!nextIdent || (nextIdent.kind !== "ident" && nextIdent.kind !== "num")) {
      this.lastExprAreas = null;
      return "#REF!";
    }
    this.consume();
    if (this.canConsumeSimpleStaticRangePair(nextIdent.text, targetSheet)) {
      this.consume();
      const endIdent = this.consume();
      const normPair = normalizeWholeRowColOrCellRange(nextIdent.text, endIdent?.text ?? nextIdent.text);
      if (!normPair) { this.lastExprAreas = null; return "#NAME?"; }
      return this.resolveRangeOrDeferredArea({ sheetName: targetSheet, startCoord: normPair.startCoord, endCoord: normPair.endCoord });
    }
    if (this.peek()?.kind === "op" && this.peek()!.text === "#") {
      this.consume();
      return this.resolveSpillRefValueAndMeta(nextIdent.text, targetSheet);
    }
    return this.parseSheetSingleOrNamedRef(targetSheet, nextIdent.text);
  }

  private evaluateNamedRangeRefWithOptions(
    scopedMeta: EtRangeRefMeta,
    nextCalcOptions: EtFormulaCalcOptions,
    cycleSet: Set<string>
  ): EtCalcValue {
    if (this.canNextStartRefIntersection()) {
      this.lastExprAreas = [scopedMeta];
      return 0;
    }
    const rangeEval = new FormulaAstEvaluator(
      [],
      this.resolveCell,
      this.resolveRawFormula,
      this.definedNames,
      this.sheetNamesInOrder,
      this.resolveSpillRange,
      nextCalcOptions,
      cycleSet,
      this.resolveSparseIndex
    );
    const rangeVal = rangeEval.materializeAreasValue([scopedMeta]);
    this.lastExprAreas = rangeEval.lastExprAreas;
    return rangeVal;
  }

  private evaluateNamedRefEntry(entry: ResolvedDefinedNameEntry): EtCalcValue {
    const cycleSet = this.cyclicDefinedNameMemo ?? new Set<string>();
    const activeVisiting = this.calcOptions?.visitingDefinedNames;
    if (cycleSet.has(entry.canonicalKey) || activeVisiting?.has(entry.canonicalKey)) {
      cycleSet.add(entry.canonicalKey);
      this.lastExprAreas = null;
      return "#CIRCULAR!";
    }
    const nextVisiting = new Set(activeVisiting);
    if (nextVisiting.size >= MAX_FORMULA_RECURSION_DEPTH) {
      this.lastExprAreas = null;
      return "#CIRCULAR!";
    }
    nextVisiting.add(entry.canonicalKey);
    const nextSheet = entry.scopeSheetName ?? this.calcOptions?.currentSheetName;
    const nextCalcOptions: EtFormulaCalcOptions = { ...(this.calcOptions ?? {}), currentSheetName: nextSheet, visitingDefinedNames: nextVisiting };
    const refMeta = parseNamedRangeMetaFromExpr(entry.expression);
    if (refMeta) {
      const scopedMeta = !refMeta.sheetName && entry.scopeSheetName ? { ...refMeta, sheetName: entry.scopeSheetName } : refMeta;
      return this.evaluateNamedRangeRefWithOptions(scopedMeta, nextCalcOptions, cycleSet);
    }
    const subTokens = tokenizeFormulaExpression(entry.expression.trim().replace(/^=+/, ""));
    const subEval = new FormulaAstEvaluator(subTokens, this.resolveCell, this.resolveRawFormula, this.definedNames, this.sheetNamesInOrder, this.resolveSpillRange, nextCalcOptions, cycleSet, this.resolveSparseIndex, false, false, undefined, 0, this.isCellTrulyBlank);
    const evaluatedVal = subEval.parseFullFormula();
    if (cycleSet.has(entry.canonicalKey)) {
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      return "#CIRCULAR!";
    }
    this.lastExprAreas = subEval.lastExprAreas;
    this.lastExprClosure = subEval.lastExprClosure;
    return evaluatedVal;
  }

  private evaluateAllEagerArgumentSpans(fnName: string, spans: readonly LazyArgTokenSpan[]): {
    args: EtCalcValue[];
    metas: Array<EtRangeRefMeta | null>;
    omittedIndices: Set<number>;
  } {
    const args: EtCalcValue[] = [];
    const metas: Array<EtRangeRefMeta | null> = [];
    const omittedIndices = new Set<number>();
    spans.forEach((span, idx) => {
      if (span.isOmitted) {
        omittedIndices.add(idx);
        args.push(0);
        metas.push(null);
        return;
      }
      const fastMeta = tryExtractDirectLargeRangeMeta(fnName, idx, this.tokens, span, this.resolveRawFormula);
      if (fastMeta) {
        args.push([]);
        metas.push(fastMeta);
        return;
      }
      const evaluated = this.evaluateArgTokenSpan(
        span,
        isLargeRangeFastMetaAllowedForArg(fnName, idx),
        isMetaOnlyRefArg(fnName, idx)
      );
      args.push(evaluated.val);
      metas.push(
        evaluated.areas && evaluated.areas.length > 0
          ? { ...evaluated.areas[0], areaCount: evaluated.areas.length, areas: [...evaluated.areas] }
          : null
      );
    });
    return { args, metas, omittedIndices };
  }

  private tryResolveDynamicAreaProducingCall(
    fnName: string,
    args: EtCalcValue[],
    metas: Array<EtRangeRefMeta | null>,
    omittedIndices: ReadonlySet<number>
  ): EtCalcValue | undefined {
    if (fnName === "INDIRECT") {
      const rawSc = extractFirstEtScalar(args[0]);
      if (isEtErrorScalar(rawSc)) return rawSc;
      const a1Mode = parseIndirectA1StyleArg(args, omittedIndices);
      if (typeof a1Mode === "string") return a1Mode;
      const indTarget = resolveIndirectTargetMeta(
        String(rawSc).trim(),
        (coord, sh) => this.resolveCell(coord, sh, this.calcOptions),
        this.resolveRawFormula,
        this.definedNames,
        this.calcOptions?.currentSheetName,
        this.calcOptions?.visitingDefinedNames,
        a1Mode,
        this.calcOptions?.selfCoord
      );
      return indTarget.err || !indTarget.meta ? (indTarget.err ?? "#REF!") : this.resolveRangeOrDeferredArea(indTarget.meta);
    }
    if (fnName === "OFFSET") {
      const offTarget = resolveOffsetTargetMeta(args, metas[0] ?? null, omittedIndices);
      return offTarget.err || !offTarget.meta ? (offTarget.err ?? "#REF!") : this.resolveRangeOrDeferredArea(offTarget.meta);
    }
    if (fnName === "INDEX") {
      const idxTarget = resolveIndexTargetMeta(args, metas[0] ?? null, omittedIndices);
      if (idxTarget) return idxTarget.err || !idxTarget.meta ? (idxTarget.err ?? "#REF!") : this.resolveRangeOrDeferredArea(idxTarget.meta);
    }
    return undefined;
  }

  private tryEvaluateSpecialLexicalCall(fnName: string, spans: readonly LazyArgTokenSpan[]): EtCalcValue | undefined {
    if (fnName === "LET") {
      const letRes = this.evaluateLetForm(spans);
      this.lastExprAreas = letRes.areas;
      this.lastExprClosure = letRes.closure ?? null;
      return letRes.val;
    }
    if (fnName === "LAMBDA") {
      const lamRes = this.evaluateLambdaForm(spans);
      this.lastExprAreas = null;
      this.lastExprClosure = lamRes.closure ?? null;
      return lamRes.val;
    }
    if (fnName === "ISOMITTED") {
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      if (spans.length !== 1 || spans[0]!.end - spans[0]!.start !== 1 || this.tokens[spans[0]!.start]?.kind !== "ident") {
        return false;
      }
      return Boolean(this.lexicalEnv?.get(this.tokens[spans[0]!.start]!.text)?.isOmittedParam);
    }
    if (LAMBDA_HIGHER_ORDER_FN_SET.has(fnName)) {
      this.lastExprAreas = null;
      this.lastExprClosure = null;
      return this.evaluateHigherOrderLambdaCall(fnName, spans);
    }
    return undefined;
  }

  private invokeParsedFunctionCall(fnName: string): EtCalcValue {
    const scanned = scanFunctionArgumentTokenSpans(this.tokens, this.pos);
    this.pos = scanned.nextPos;
    const lexOut = this.tryEvaluateSpecialLexicalCall(fnName, scanned.spans);
    if (lexOut !== undefined) return lexOut;
    const lazyRes = this.tryEvaluateLazyBranchFunction(fnName, scanned.spans);
    if (lazyRes !== null) {
      this.lastExprAreas = lazyRes.areas;
      this.lastExprClosure = lazyRes.closure ?? null;
      return lazyRes.val;
    }
    const { args, metas, omittedIndices } = this.evaluateAllEagerArgumentSpans(fnName, scanned.spans);
    this.lastExprAreas = null;
    this.lastExprClosure = null;
    if (fnName === "OFFSET" && metas[0] !== null && Array.isArray(args[0]) && Array.isArray(args[0][0]) && args[0][0][0] === "#VALUE!") {
      args[0] = 0;
    }
    const dynRefVal = this.tryResolveDynamicAreaProducingCall(fnName, args, metas, omittedIndices);
    if (dynRefVal !== undefined) return dynRefVal;
    return invokeSpreadsheetFunction(
      fnName,
      args,
      metas,
      (coord, sheetName) => this.resolveCell(coord, sheetName, this.calcOptions),
      this.resolveRawFormula,
      this.calcOptions,
      omittedIndices,
      this.definedNames,
      this.resolveSparseIndex ? (shName) => this.resolveSparseIndex!(shName, this.calcOptions) : undefined,
      this.isCellTrulyBlank ? (coord, shName) => this.isCellTrulyBlank!(coord, shName, this.calcOptions) : undefined
    );
  }

  private tryInvokeNamedLambdaEntry(identText: string): EtCalcValue | undefined {
    const namedEntry = resolveDefinedNameEntry(this.definedNames, identText, this.calcOptions?.currentSheetName);
    if (!namedEntry) return undefined;
    const cleanExpr = namedEntry.expression.trim().replace(/^=+/, "").replace(/^(?:_xlfn\.|_xlws\.)+/i, "");
    if (!/^LAMBDA\s*\(/i.test(cleanExpr)) return undefined;
    this.evaluateNamedRefEntry(namedEntry);
    const namedClosure = this.lastExprClosure;
    this.lastExprClosure = null;
    if (!namedClosure) return undefined;
    return this.invokeParsedLambdaClosure(namedClosure);
  }

  private evalLexicalBindingOrCall(lexBinding: EtLexicalBinding<FormulaToken>): EtCalcValue {
    if (this.peek()?.kind === "paren" && this.peek()!.text === "(") {
      this.consume();
      return lexBinding.closure ? this.invokeParsedLambdaClosure(lexBinding.closure) : "#VALUE!";
    }
    this.lastExprAreas = lexBinding.areas ? [...lexBinding.areas] : null;
    this.lastExprClosure = lexBinding.closure ?? null;
    return lexBinding.closure ? "#CALC!" : (lexBinding.value ?? 0);
  }

  private parseIdentOrSheetRef(tok: FormulaToken): EtCalcValue {
    if (tok.kind === "sheetRef") return this.parseSheetQualifiedRef();
    this.consume();
    this.lastExprClosure = null;
    if (tok.text === "TRUE" || tok.text === "FALSE") {
      this.lastExprAreas = null;
      return tok.text === "TRUE";
    }
    const lexBinding = this.lexicalEnv?.get(tok.text);
    if (lexBinding !== undefined) return this.evalLexicalBindingOrCall(lexBinding);
    if (this.peek()?.kind === "paren" && this.peek()!.text === "(") {
      this.consume();
      return this.tryInvokeNamedLambdaEntry(tok.text) ?? this.invokeParsedFunctionCall(tok.text);
    }
    if (this.canConsumeSimpleStaticRangePair(tok.text)) {
      this.consume();
      const endTok = this.consume();
      const normPair = normalizeWholeRowColOrCellRange(tok.text, endTok?.text ?? tok.text);
      if (!normPair) { this.lastExprAreas = null; return "#NAME?"; }
      return this.resolveRangeOrDeferredArea({ startCoord: normPair.startCoord, endCoord: normPair.endCoord });
    }
    if (this.peek()?.kind === "op" && this.peek()!.text === "#") {
      this.consume();
      return this.resolveSpillRefValueAndMeta(tok.text, undefined);
    }
    const namedEntry = resolveDefinedNameEntry(this.definedNames, tok.text, this.calcOptions?.currentSheetName);
    if (namedEntry !== undefined) return this.evaluateNamedRefEntry(namedEntry);
    if (!parseCellCoordString(tok.text)) { this.lastExprAreas = null; return "#NAME?"; }
    return this.resolveRangeOrDeferredArea({ startCoord: tok.text, endCoord: tok.text });
  }

  private parseStructuredTableRef(tok: FormulaToken): EtCalcValue {
    this.consume();
    this.lastExprClosure = null;
    const resolved = resolveStructuredTableReferenceMeta(
      tok.text,
      this.calcOptions?.selfCoord,
      this.calcOptions?.currentSheetName,
      this.calcOptions?.tables,
      this.calcOptions?.tablesBySheet,
      (coord, sh) => formatScalarToCellString(this.resolveCell(coord, sh, this.calcOptions))
    );
    if (resolved.err || !resolved.meta) {
      this.lastExprAreas = null;
      return resolved.err ?? "#REF!";
    }
    return this.resolveRangeOrDeferredArea(resolved.meta);
  }

  private flattenUnionBranchesWithErrors(branches: ReadonlyArray<{ val: EtCalcValue; areas: EtRangeRefMeta[] | null }>): EtCalcValue {
    const collected: EtScalar[] = [];
    for (const branch of branches) {
      if (branch.areas && branch.areas.length > 0) {
        collected.push(...flattenEtValueToList(this.materializeAreasValue(branch.areas)));
      } else if (typeof branch.val === "string" && isEtErrorScalar(branch.val)) {
        collected.push(branch.val);
      } else {
        this.lastExprAreas = null;
        return "#VALUE!";
      }
    }
    this.lastExprAreas = null;
    return collected;
  }

  private parseGroupedParen(): EtCalcValue {
    this.consume();
    if (this.peek()?.kind === "paren" && this.peek()!.text === ")") {
      this.consume();
      this.lastExprAreas = null;
      return "#ERROR!";
    }
    const firstVal = this.parseComparison();
    const firstAreas = this.lastExprAreas ? [...this.lastExprAreas] : null;
    const firstClosure = this.lastExprClosure;
    if (this.peek()?.kind !== "comma") {
      if (!(this.peek()?.kind === "paren" && this.peek()!.text === ")")) {
        this.lastExprAreas = null;
        this.lastExprClosure = null;
        return "#ERROR!";
      }
      this.consume();
      this.lastExprAreas = firstAreas;
      this.lastExprClosure = firstClosure;
      return firstVal;
    }
    this.lastExprClosure = null;
    const branches: Array<{ val: EtCalcValue; areas: EtRangeRefMeta[] | null }> = [{ val: firstVal, areas: firstAreas }];
    while (this.peek()?.kind === "comma") {
      this.consume();
      const rhsVal = this.parseComparison();
      branches.push({ val: rhsVal, areas: this.lastExprAreas ? [...this.lastExprAreas] : null });
    }
    if (!(this.peek()?.kind === "paren" && this.peek()!.text === ")")) {
      this.lastExprAreas = null;
      return "#ERROR!";
    }
    this.consume();
    if (branches.every((branchItem) => branchItem.areas !== null && branchItem.areas.length > 0)) {
      const mergedAreas = branches.flatMap((branchItem) => branchItem.areas!);
      return this.materializeAreasValue(mergedAreas);
    }
    return this.flattenUnionBranchesWithErrors(branches);
  }

  private parsePrimary(): EtCalcValue {
    const tok = this.peek();
    if (!tok) {
      this.lastExprAreas = null;
      return "#ERROR!";
    }
    if (tok.kind === "paren" && tok.text === "(") {
      return this.parseGroupedParen();
    }
    if (tok.kind === "brace" && tok.text === "{") return this.parseArrayConstant();
    if (tok.kind === "num") {
      this.consume();
      if (/^\d+$/.test(tok.text) && this.canConsumeSimpleStaticRangePair(tok.text)) {
        this.consume();
        const endTok = this.consume();
        const normRowRange = normalizeWholeRowColOrCellRange(tok.text, endTok?.text ?? tok.text);
        if (!normRowRange) {
          this.lastExprAreas = null;
          return "#NAME?";
        }
        return this.resolveRangeOrDeferredArea({ startCoord: normRowRange.startCoord, endCoord: normRowRange.endCoord });
      }
      this.lastExprAreas = null;
      if (tok.text.endsWith("%")) return Number.parseFloat(tok.text.slice(0, -1)) / PERCENT_FACTOR;
      return Number.parseFloat(tok.text);
    }
    if (tok.kind === "str" || tok.kind === "err") {
      this.consume();
      this.lastExprAreas = null;
      return tok.text;
    }
    if (tok.kind === "structRef") {
      return this.parseStructuredTableRef(tok);
    }
    if (tok.kind === "sheetRef" || tok.kind === "ident") {
      return this.parseIdentOrSheetRef(tok);
    }
    this.consume();
    this.lastExprAreas = null;
    return "#ERROR!";
  }
}

interface EtEvalGraphContext {
  visiting: Map<string, number>;
  stackOrder: string[];
  memo: Map<string, EtCalcValue>;
  cycleConfirmedNodes: Set<string>;
  nodeOpenAncestorKey: Map<string, string>;
  activeTouchedMinRank: number;
  spillProjectionBySheet: Map<string, SheetSpillProjection>;
  computingSpillSheets: Set<string>;
  sparseIndexBySheet: Map<string, SheetSparseIndex>;
  ignoreSpillBlockKey?: string;
}

function createEvalGraphContext(): EtEvalGraphContext {
  return {
    visiting: new Map<string, number>(),
    stackOrder: [],
    memo: new Map<string, EtCalcValue>(),
    cycleConfirmedNodes: new Set<string>(),
    nodeOpenAncestorKey: new Map<string, string>(),
    activeTouchedMinRank: Number.POSITIVE_INFINITY,
    spillProjectionBySheet: new Map<string, SheetSpillProjection>(),
    computingSpillSheets: new Set<string>(),
    sparseIndexBySheet: new Map<string, SheetSparseIndex>()
  };
}

function markVisitingCycleFromRank(graphCtx: EtEvalGraphContext, ancestorRank: number): string {
  for (let i = ancestorRank; i < graphCtx.stackOrder.length; i += 1) {
    const memberKey = graphCtx.stackOrder[i];
    if (memberKey) graphCtx.cycleConfirmedNodes.add(memberKey);
  }
  graphCtx.activeTouchedMinRank = Math.min(graphCtx.activeTouchedMinRank, ancestorRank);
  return "#CIRCULAR!";
}

function checkMemoAndPropagateOpenCycle(nodeKey: string, graphCtx: EtEvalGraphContext): EtCalcValue | undefined {
  if (!graphCtx.memo.has(nodeKey)) return undefined;
  const openAncestor = graphCtx.nodeOpenAncestorKey.get(nodeKey);
  if (openAncestor !== undefined && graphCtx.visiting.has(openAncestor)) {
    const ancestorRank = graphCtx.visiting.get(openAncestor)!;
    markVisitingCycleFromRank(graphCtx, ancestorRank);
  }
  return graphCtx.memo.get(nodeKey);
}

const MAX_SAFE_SIGNIFICANT_DIGITS = 15;
const SAFE_NUMERIC_LITERAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function isSafeLosslessNumericLiteral(trimmed: string): boolean {
  if (!SAFE_NUMERIC_LITERAL_PATTERN.test(trimmed)) return false;
  if (/^[+-]?0\d+/.test(trimmed)) return false;
  const [mantissaPart] = trimmed.replace(/^[+-]/, "").split(/[eE]/);
  const significantDigits = (mantissaPart ?? "").replace(".", "").replace(/^0+/, "");
  if (significantDigits.length > MAX_SAFE_SIGNIFICANT_DIGITS) return false;
  const parsedNum = Number(trimmed);
  if (!Number.isFinite(parsedNum)) return false;
  if (significantDigits.length > 0 && parsedNum === 0) return false;
  return true;
}

function parseRawCellScalar(rawVal: string): EtScalar {
  if (rawVal === "") return "";
  if (rawVal.startsWith("'")) return rawVal.slice(1);
  const trimmed = rawVal.trim();
  if (!trimmed) return rawVal;
  if (trimmed.toUpperCase() === "TRUE") return true;
  if (trimmed.toUpperCase() === "FALSE") return false;
  if (isSafeLosslessNumericLiteral(trimmed)) {
    return Number(trimmed);
  }
  return rawVal;
}

function resolveCanonicalSheetKey(
  targetMap: Record<string, string>,
  explicitSheetName: string | undefined,
  allSheetCellsByName?: Record<string, Record<string, string>>
): string {
  if (allSheetCellsByName) {
    const byMapRef = Object.keys(allSheetCellsByName).find((shName) => allSheetCellsByName[shName] === targetMap);
    if (byMapRef) return unquoteAndUnescapeSheetName(byMapRef).toLowerCase();
  }
  if (explicitSheetName) {
    return unquoteAndUnescapeSheetName(explicitSheetName).toLowerCase();
  }
  return "__active__";
}

function resolveTargetSheetCellsMap(
  targetSheetName: string | undefined,
  currentCells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>
): Record<string, string> | null {
  if (!targetSheetName) return currentCells;
  if (!allSheetCellsByName) return currentCells;
  const cleanTarget = unquoteAndUnescapeSheetName(targetSheetName);
  if (allSheetCellsByName[cleanTarget]) return allSheetCellsByName[cleanTarget];
  const lowerTarget = cleanTarget.toLowerCase();
  const matchedKey = Object.keys(allSheetCellsByName).find((shName) => shName.toLowerCase() === lowerTarget);
  return matchedKey ? allSheetCellsByName[matchedKey] : null;
}

function createEmptySpillProjection(): SheetSpillProjection {
  return {
    displayMap: {},
    scalarValueMap: new Map<string, EtScalar>(),
    validSpillMatrices: new Map<string, EtScalar[][]>(),
    blockedAnchors: new Set<string>()
  };
}

function buildSheetSparseIndexData(
  targetMap: Record<string, string>,
  spillProj: SheetSpillProjection
): SheetSparseIndex {
  const entries: SparseCellPos[] = [];
  const seenCoords = new Set<string>();
  const maxUsedRowByCol = new Map<number, number>();
  const maxUsedColByRow = new Map<number, number>();
  let [minUsedRow, maxUsedRow, minUsedCol, maxUsedCol] = [Number.POSITIVE_INFINITY, 0, Number.POSITIVE_INFINITY, -1];
  const registerCoord = (rawKey: string): void => {
    const norm = rawKey.trim().toUpperCase();
    if (seenCoords.has(norm)) return;
    const pos = parseCellCoordString(norm);
    if (!pos) return;
    seenCoords.add(norm);
    entries.push({ coord: norm, row: pos.row, col: pos.col });
    if (pos.row < minUsedRow) minUsedRow = pos.row;
    if (pos.row > maxUsedRow) maxUsedRow = pos.row;
    if (pos.col < minUsedCol) minUsedCol = pos.col;
    if (pos.col > maxUsedCol) maxUsedCol = pos.col;
    if (pos.row > (maxUsedRowByCol.get(pos.col) ?? 0)) maxUsedRowByCol.set(pos.col, pos.row);
    if (pos.col > (maxUsedColByRow.get(pos.row) ?? -1)) maxUsedColByRow.set(pos.row, pos.col);
  };
  for (const [cellCoord, rawVal] of Object.entries(targetMap)) {
    if (rawVal !== "") registerCoord(cellCoord);
  }
  for (const spillCoord of spillProj.scalarValueMap.keys()) {
    registerCoord(spillCoord);
  }
  return {
    entries,
    hasAnyCell: entries.length > 0,
    minUsedRow: entries.length > 0 ? minUsedRow : 1,
    maxUsedRow: entries.length > 0 ? maxUsedRow : 1,
    minUsedCol: entries.length > 0 ? minUsedCol : 0,
    maxUsedCol: entries.length > 0 ? maxUsedCol : 0,
    maxUsedRowByCol,
    maxUsedColByRow
  };
}

const MAX_SPILL_CASCADE_PASSES = 16;

const recentSheetSpillCache = new WeakMap<
  Record<string, string>,
  { signature: string; seedHash: number; projection: SheetSpillProjection }
>();

const recentSheetCellEvalCache = new WeakMap<
  Record<string, string>,
  { signature: string; seedHash: number; cellValues: Map<string, EtCalcValue> }
>();

function computeQuickSheetSpillSignature(
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): { signature: string; seedHash: number } {
  const sigInfo = computeStreamingWorkbookSignature(cells, allSheetCellsByName, definedNames, calcOptions);
  const epoch = getEtCalcEpoch();
  return { signature: `${sigInfo.signature}|ep=${epoch}`, seedHash: (sigInfo.seedHash ^ Math.imul(epoch, 2654435761)) >>> 0 };
}

function areSpillProjectionsEqual(prevProj: SheetSpillProjection, nextProj: SheetSpillProjection): boolean {
  if (prevProj.blockedAnchors.size !== nextProj.blockedAnchors.size) return false;
  if (prevProj.validSpillMatrices.size !== nextProj.validSpillMatrices.size) return false;
  for (const blockedKey of prevProj.blockedAnchors) {
    if (!nextProj.blockedAnchors.has(blockedKey)) return false;
  }
  const prevKeys = Object.keys(prevProj.displayMap);
  const nextKeys = Object.keys(nextProj.displayMap);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const dispKey of prevKeys) {
    if (prevProj.displayMap[dispKey] !== nextProj.displayMap[dispKey]) return false;
  }
  for (const [anchorKey, prevMat] of prevProj.validSpillMatrices.entries()) {
    const nextMat = nextProj.validSpillMatrices.get(anchorKey);
    if (!nextMat || prevMat.length !== nextMat.length) return false;
    for (let i = 0; i < prevMat.length; i += 1) {
      const pRow = prevMat[i]!;
      const nRow = nextMat[i]!;
      if (pRow.length !== nRow.length) return false;
      for (let j = 0; j < pRow.length; j += 1) {
        if (!Object.is(pRow[j], nRow[j])) return false;
      }
    }
  }
  return true;
}

function projectMatrixIntoSheetSpill(
  normAnchor: string,
  anchorPos: { row: number; col: number },
  matrix: EtScalar[][],
  cells: Record<string, string>,
  proj: SheetSpillProjection
): void {
  for (let i = 0; i < matrix.length; i += 1) {
    for (let j = 0; j < matrix[i].length; j += 1) {
      const dstRow = anchorPos.row + i;
      const dstCol = anchorPos.col + j;
      if (dstRow < 1 || dstCol < 0 || dstRow > MAX_EXCEL_ROW || dstCol > MAX_EXCEL_COL_ZERO) {
        proj.displayMap[normAnchor] = "#SPILL!";
        proj.blockedAnchors.add(normAnchor);
        return;
      }
      if (i === 0 && j === 0) continue;
      const dstCoord = buildCellCoordString(dstRow, dstCol);
      const physRaw = cells[dstCoord] ?? "";
      if (physRaw.trim() !== "" || proj.displayMap[dstCoord] !== undefined) {
        proj.displayMap[normAnchor] = "#SPILL!";
        proj.blockedAnchors.add(normAnchor);
        return;
      }
    }
  }
  proj.validSpillMatrices.set(normAnchor, matrix);
  for (let i = 0; i < matrix.length; i += 1) {
    for (let j = 0; j < matrix[i].length; j += 1) {
      const dstCoord = buildCellCoordString(anchorPos.row + i, anchorPos.col + j);
      const scVal = matrix[i][j] ?? "";
      proj.displayMap[dstCoord] = formatScalarToCellString(scVal);
      if (i !== 0 || j !== 0) proj.scalarValueMap.set(dstCoord, scVal);
    }
  }
}

function runSingleSpillProjectionPass(
  targetMap: Record<string, string>,
  sheetKey: string,
  effectiveSheetName: string | undefined,
  seedProjection: SheetSpillProjection,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): SheetSpillProjection {
  const nextProj = createEmptySpillProjection();
  for (const [rawCoord, rawFormula] of Object.entries(targetMap)) {
    if (!rawFormula.startsWith("=")) continue;
    const normAnchor = rawCoord.trim().toUpperCase();
    const anchorPos = parseCellCoordString(normAnchor);
    if (!anchorPos) continue;
    const subGraph = createEvalGraphContext();
    subGraph.spillProjectionBySheet.set(sheetKey, seedProjection);
    subGraph.computingSpillSheets.add(sheetKey);
    subGraph.ignoreSpillBlockKey = `${sheetKey}!${normAnchor}`;
    const anchorOpts: EtFormulaCalcOptions = { ...(calcOptions ?? {}), currentSheetName: effectiveSheetName, selfCoord: normAnchor };
    try {
      const rawOut = evaluateFormulaRawInternal(normAnchor, targetMap, 0, subGraph, allSheetCellsByName, definedNames, anchorOpts);
      if (!Array.isArray(rawOut)) continue;
      const matrix: EtScalar[][] = Array.isArray(rawOut[0]) ? (rawOut as EtScalar[][]) : [rawOut as EtScalar[]];
      if (matrix.length <= 1 && (matrix[0]?.length ?? 0) <= 1) {
        if (anchorPos.row <= MAX_EXCEL_ROW && anchorPos.col <= MAX_EXCEL_COL_ZERO) {
          nextProj.validSpillMatrices.set(normAnchor, matrix);
        } else {
          nextProj.displayMap[normAnchor] = "#SPILL!";
          nextProj.blockedAnchors.add(normAnchor);
        }
        continue;
      }
      projectMatrixIntoSheetSpill(normAnchor, anchorPos, matrix, targetMap, nextProj);
    } catch (spillErr: unknown) {
      const errMsg = spillErr instanceof Error ? spillErr.message : String(spillErr);
      if (errMsg.startsWith("#")) nextProj.displayMap[normAnchor] = errMsg;
    }
  }
  return nextProj;
}

export function computeSpillProjectionForSheet(
  targetMap: Record<string, string>,
  sheetName: string | undefined,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions,
  graphCtx?: EtEvalGraphContext
): SheetSpillProjection {
  const inferredName = sheetName ?? calcOptions?.currentSheetName ?? (allSheetCellsByName ? Object.keys(allSheetCellsByName).find((sh) => allSheetCellsByName[sh] === targetMap) : undefined);
  const sheetKey = resolveCanonicalSheetKey(targetMap, inferredName, allSheetCellsByName);
  const existingInGraph = graphCtx?.spillProjectionBySheet.get(sheetKey);
  if (existingInGraph) return existingInGraph;
  if (graphCtx?.computingSpillSheets.has(sheetKey)) return createEmptySpillProjection();

  const { signature: quickSig, seedHash } = computeQuickSheetSpillSignature(targetMap, allSheetCellsByName, definedNames, calcOptions);
  if (quickSig === "__NO_FORMULAS__") {
    const emptyProj = createEmptySpillProjection();
    graphCtx?.spillProjectionBySheet.set(sheetKey, emptyProj);
    return emptyProj;
  }
  if (!calcOptions?.iterativeOverrides) {
    const cached = recentSheetSpillCache.get(targetMap);
    if (cached && cached.signature === quickSig) {
      graphCtx?.spillProjectionBySheet.set(sheetKey, cached.projection);
      return cached.projection;
    }
  }

  graphCtx?.computingSpillSheets.add(sheetKey);
  try {
    const finalProj = withDeterministicFrameRandomScope(seedHash, () => {
      let curProj = createEmptySpillProjection();
      for (let passIdx = 0; passIdx < MAX_SPILL_CASCADE_PASSES; passIdx += 1) {
        const nextProj = runSingleSpillProjectionPass(targetMap, sheetKey, inferredName, curProj, allSheetCellsByName, definedNames, calcOptions);
        if (areSpillProjectionsEqual(curProj, nextProj)) {
          curProj = nextProj;
          break;
        }
        curProj = nextProj;
      }
      return curProj;
    });
    graphCtx?.spillProjectionBySheet.set(sheetKey, finalProj);
    if (!calcOptions?.iterativeOverrides) {
      recentSheetSpillCache.set(targetMap, { signature: quickSig, seedHash, projection: finalProj });
    }
    return finalProj;
  } finally {
    graphCtx?.computingSpillSheets.delete(sheetKey);
  }
}

function getOrBuildSheetSparseIndex(
  targetMap: Record<string, string>,
  sheetName: string | undefined,
  graphCtx: EtEvalGraphContext,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): SheetSparseIndex {
  const sheetKey = resolveCanonicalSheetKey(targetMap, sheetName, allSheetCellsByName);
  const cached = graphCtx.sparseIndexBySheet.get(sheetKey);
  if (cached) return cached;
  const spillProj = computeSpillProjectionForSheet(targetMap, sheetName, allSheetCellsByName, definedNames, calcOptions, graphCtx);
  const built = buildSheetSparseIndexData(targetMap, spillProj);
  graphCtx.sparseIndexBySheet.set(sheetKey, built);
  return built;
}

export function tryExpandSpillRangeToken(
  spillAnchor: string,
  targetSheetName: string | undefined,
  cells: Record<string, string>,
  depth: number,
  graphCtx: EtEvalGraphContext,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtCalcValue {
  if (depth + 1 > MAX_FORMULA_RECURSION_DEPTH) return "#CIRCULAR!";
  const targetMap = resolveTargetSheetCellsMap(targetSheetName, cells, allSheetCellsByName);
  if (!targetMap) return "#REF!";
  const normAnchor = spillAnchor.trim().replace(/\$/g, "").toUpperCase();
  if (!parseCellCoordString(normAnchor)) return "#REF!";
  const nextSheet = targetSheetName ? unquoteAndUnescapeSheetName(targetSheetName) : calcOptions?.currentSheetName;
  const sheetKey = resolveCanonicalSheetKey(targetMap, nextSheet, allSheetCellsByName);
  const nodeKey = `${sheetKey}!${normAnchor}`;
  if (graphCtx.visiting.has(nodeKey)) {
    return markVisitingCycleFromRank(graphCtx, graphCtx.visiting.get(nodeKey)!);
  }
  const rawAnchorExpr = (targetMap[normAnchor] ?? "").trim();
  if (!rawAnchorExpr.startsWith("=")) return "#REF!";
  const spillProj = computeSpillProjectionForSheet(
    targetMap,
    nextSheet,
    allSheetCellsByName,
    definedNames,
    { ...(calcOptions ?? {}), currentSheetName: nextSheet },
    graphCtx
  );
  if (spillProj.blockedAnchors.has(normAnchor)) return "#SPILL!";
  const validMatrix = spillProj.validSpillMatrices.get(normAnchor);
  if (validMatrix) return validMatrix;
  return "#REF!";
}

function evaluateReferencedFormulaSubCell(
  normCoord: string,
  targetMap: Record<string, string>,
  nextSheetName: string | undefined,
  depth: number,
  graphCtx: EtEvalGraphContext,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtScalar {
  if (depth + 1 > MAX_FORMULA_RECURSION_DEPTH) return "#CIRCULAR!";
  try {
    const rawOut = evaluateFormulaRawInternal(
      normCoord,
      targetMap,
      depth + 1,
      graphCtx,
      allSheetCellsByName,
      definedNames,
      { ...(calcOptions ?? {}), currentSheetName: nextSheetName }
    );
    return extractFirstEtScalar(rawOut);
  } catch (subErr: unknown) {
    const msg = subErr instanceof Error ? subErr.message : String(subErr);
    return msg.startsWith("#") ? msg : "#ERROR!";
  }
}

function resolveReferencedCellScalar(
  refCoord: string,
  targetSheetName: string | undefined,
  cells: Record<string, string>,
  depth: number,
  graphCtx: EtEvalGraphContext,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtScalar {
  const targetMap = resolveTargetSheetCellsMap(targetSheetName, cells, allSheetCellsByName);
  if (!targetMap) return "#REF!";
  const normCoord = refCoord.trim().replace(/\$/g, "").toUpperCase();
  const nextSheetName = targetSheetName ? unquoteAndUnescapeSheetName(targetSheetName) : calcOptions?.currentSheetName;
  const nodeKey = `${resolveCanonicalSheetKey(targetMap, nextSheetName, allSheetCellsByName)}!${normCoord}`;
  const iterOverride = calcOptions?.iterativeOverrides?.get(nodeKey);
  if (iterOverride !== undefined) return iterOverride;
  if (graphCtx.visiting.has(nodeKey)) return markVisitingCycleFromRank(graphCtx, graphCtx.visiting.get(nodeKey)!);
  const memoHit = checkMemoAndPropagateOpenCycle(nodeKey, graphCtx);
  if (memoHit !== undefined) return extractFirstEtScalar(memoHit);

  const subRaw = targetMap[normCoord] ?? "";
  if (subRaw === "") {
    const spillProj = computeSpillProjectionForSheet(targetMap, nextSheetName, allSheetCellsByName, definedNames, calcOptions, graphCtx);
    return spillProj.scalarValueMap.get(normCoord) ?? "";
  }
  if (!subRaw.startsWith("=")) {
    const scalarVal = parseRawCellScalar(subRaw);
    graphCtx.memo.set(nodeKey, scalarVal);
    return scalarVal;
  }
  if (graphCtx.ignoreSpillBlockKey !== nodeKey) {
    const spillProj = computeSpillProjectionForSheet(targetMap, nextSheetName, allSheetCellsByName, definedNames, calcOptions, graphCtx);
    if (spillProj.blockedAnchors.has(normCoord)) return "#SPILL!";
  }
  return evaluateReferencedFormulaSubCell(normCoord, targetMap, nextSheetName, depth, graphCtx, allSheetCellsByName, definedNames, calcOptions);
}

function formatScalarToCellString(outScalar: EtScalar): string {
  if (typeof outScalar === "boolean") return outScalar ? "TRUE" : "FALSE";
  if (typeof outScalar === "number") {
    if (Number.isNaN(outScalar) || !Number.isFinite(outScalar)) return "#VALUE!";
    return Number.isInteger(outScalar) ? String(outScalar) : String(Number(outScalar.toPrecision(15)));
  }
  return String(outScalar);
}

function resolveAstSparseIndexCallback(
  targetSheetName: string | undefined,
  overrideOptions: EtFormulaCalcOptions | undefined,
  cells: Record<string, string>,
  graphCtx: EtEvalGraphContext,
  mergedCalcOptions: EtFormulaCalcOptions,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): SheetSparseIndex | null {
  const targetMap = resolveTargetSheetCellsMap(targetSheetName, cells, allSheetCellsByName);
  if (!targetMap) return null;
  const baseOpts = overrideOptions ?? mergedCalcOptions;
  const nextSheet = targetSheetName ? unquoteAndUnescapeSheetName(targetSheetName) : baseOpts.currentSheetName;
  return getOrBuildSheetSparseIndex(targetMap, nextSheet, graphCtx, allSheetCellsByName, definedNames, baseOpts);
}

function checkCellIsTrulyBlankInSheet(
  refCoord: string,
  targetSheetName: string | undefined,
  overrideOptions: EtFormulaCalcOptions | undefined,
  cells: Record<string, string>,
  graphCtx: EtEvalGraphContext,
  mergedCalcOptions: EtFormulaCalcOptions,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): boolean {
  const targetMap = resolveTargetSheetCellsMap(targetSheetName, cells, allSheetCellsByName);
  if (!targetMap) return false;
  const normCoord = refCoord.trim().replace(/\$/g, "").toUpperCase();
  if ((targetMap[normCoord] ?? "") !== "") return false;
  const baseOpts = overrideOptions ?? mergedCalcOptions;
  const nextSheet = targetSheetName ? unquoteAndUnescapeSheetName(targetSheetName) : baseOpts.currentSheetName;
  const spillProj = computeSpillProjectionForSheet(targetMap, nextSheet, allSheetCellsByName, definedNames, baseOpts, graphCtx);
  return !spillProj.scalarValueMap.has(normCoord);
}

function createSheetAstEvaluator(
  tokens: FormulaToken[],
  cells: Record<string, string>,
  depth: number,
  graphCtx: EtEvalGraphContext,
  mergedCalcOptions: EtFormulaCalcOptions,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>
): FormulaAstEvaluator {
  const sheetOrder = allSheetCellsByName ? Object.keys(allSheetCellsByName) : undefined;
  return new FormulaAstEvaluator(
    tokens,
    (refCoord, targetSheetName, overrideOptions) =>
      resolveReferencedCellScalar(refCoord, targetSheetName, cells, depth, graphCtx, allSheetCellsByName, definedNames, overrideOptions ?? mergedCalcOptions),
    (refCoord, targetSheetName) => {
      const targetMap = resolveTargetSheetCellsMap(targetSheetName, cells, allSheetCellsByName);
      return targetMap ? (targetMap[refCoord.toUpperCase()] ?? "") : "#REF!";
    },
    definedNames,
    sheetOrder,
    (spillAnchor, targetSheetName, overrideOptions) =>
      tryExpandSpillRangeToken(spillAnchor, targetSheetName, cells, depth, graphCtx, allSheetCellsByName, definedNames, overrideOptions ?? mergedCalcOptions),
    mergedCalcOptions,
    undefined,
    (targetSheetName, overrideOptions) =>
      resolveAstSparseIndexCallback(targetSheetName, overrideOptions, cells, graphCtx, mergedCalcOptions, allSheetCellsByName, definedNames),
    false,
    false,
    undefined,
    0,
    (refCoord, targetSheetName, overrideOptions) =>
      checkCellIsTrulyBlankInSheet(refCoord, targetSheetName, overrideOptions, cells, graphCtx, mergedCalcOptions, allSheetCellsByName, definedNames)
  );
}

function finalizeCellGraphFrame(
  nodeKey: string,
  myRank: number,
  outerMinRank: number,
  subtreeMinRank: number,
  rawVal: EtCalcValue,
  graphCtx: EtEvalGraphContext
): EtCalcValue {
  if (subtreeMinRank < myRank) {
    const openAncestorKey = graphCtx.stackOrder[subtreeMinRank];
    if (openAncestorKey) graphCtx.nodeOpenAncestorKey.set(nodeKey, openAncestorKey);
    graphCtx.activeTouchedMinRank = Math.min(outerMinRank, subtreeMinRank);
  } else {
    graphCtx.activeTouchedMinRank = outerMinRank;
  }

  if (graphCtx.cycleConfirmedNodes.has(nodeKey)) {
    graphCtx.memo.set(nodeKey, "#CIRCULAR!");
    return "#CIRCULAR!";
  }

  const touchedUnclosedAncestor = subtreeMinRank < myRank;
  if (!touchedUnclosedAncestor && extractFirstEtScalar(rawVal) !== "#CIRCULAR!") {
    graphCtx.memo.set(nodeKey, rawVal);
  }
  return rawVal;
}

function coerceTopLevelSingleBlankRefToZero(
  rawVal: EtCalcValue,
  areas: EtRangeRefMeta[] | null,
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>
): EtCalcValue {
  if (rawVal !== "" || !areas || areas.length !== 1) return rawVal;
  const single = areas[0];
  if (single.startCoord !== single.endCoord || single.sheetName?.includes(":")) return rawVal;
  const targetMap = resolveTargetSheetCellsMap(single.sheetName, cells, allSheetCellsByName);
  if (!targetMap) return rawVal;
  const refRaw = targetMap[single.startCoord.toUpperCase()] ?? "";
  return refRaw === "" ? 0 : rawVal;
}

function executeGraphTrackedFormulaAst(
  nodeKey: string,
  rawFormula: string,
  normCoord: string,
  inferredSheet: string | undefined,
  cells: Record<string, string>,
  depth: number,
  graphCtx: EtEvalGraphContext,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtCalcValue {
  const tokens = tokenizeFormulaExpression(rawFormula.slice(1));
  const mergedCalcOptions: EtFormulaCalcOptions = { ...(calcOptions ?? {}), selfCoord: normCoord, currentSheetName: inferredSheet };
  const myRank = graphCtx.stackOrder.length;
  const outerMinRank = graphCtx.activeTouchedMinRank;
  graphCtx.activeTouchedMinRank = Number.POSITIVE_INFINITY;
  graphCtx.visiting.set(nodeKey, myRank);
  graphCtx.stackOrder.push(nodeKey);

  let rawVal: EtCalcValue;
  let subtreeMinRank = Number.POSITIVE_INFINITY;
  try {
    const evaluator = createSheetAstEvaluator(tokens, cells, depth, graphCtx, mergedCalcOptions, allSheetCellsByName, definedNames);
    const parsedOut = evaluator.parseFullFormula();
    rawVal = coerceTopLevelSingleBlankRefToZero(parsedOut, evaluator.getResolvedAreas(), cells, allSheetCellsByName);
    subtreeMinRank = graphCtx.activeTouchedMinRank;
  } finally {
    graphCtx.stackOrder.pop();
    graphCtx.visiting.delete(nodeKey);
  }
  return finalizeCellGraphFrame(nodeKey, myRank, outerMinRank, subtreeMinRank, rawVal, graphCtx);
}

function lookupExternalCachedScalar(
  normCoord: string,
  sheetName: string | undefined,
  rawFormula: string,
  calcOptions?: EtFormulaCalcOptions
): EtScalar | undefined {
  if (!hasExternalWorkbookReference(rawFormula)) return undefined;
  let sheetCache: Readonly<Record<string, string>> | undefined;
  let strCoordFlags: Readonly<Record<string, boolean>> | undefined;
  const bySheet = calcOptions?.externalFormulaCacheBySheet;
  const strBySheet = calcOptions?.externalFormulaStrCoordsBySheet;
  if (sheetName && bySheet) {
    const clean = unquoteAndUnescapeSheetName(sheetName);
    const ciKey = bySheet[clean] ? clean : Object.keys(bySheet).find((shKey) => shKey.toLowerCase() === clean.toLowerCase());
    if (ciKey) {
      sheetCache = bySheet[ciKey];
      strCoordFlags = strBySheet?.[ciKey];
    }
  }
  if (!sheetCache && (!sheetName || sheetName === calcOptions?.currentSheetName)) {
    sheetCache = calcOptions?.externalFormulaCache;
    strCoordFlags = calcOptions?.externalFormulaStrCoords;
  }
  const cachedText = sheetCache?.[normCoord];
  if (cachedText === undefined) return undefined;
  if (strCoordFlags?.[normCoord]) return cachedText;
  return parseRawCellScalar(cachedText);
}

function evaluateFormulaRawInternal(
  coord: string,
  cells: Record<string, string>,
  depth: number,
  graphCtx: EtEvalGraphContext,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtCalcValue {
  const normCoord = coord.trim().replace(/\$/g, "").toUpperCase();
  const inferredSheet = calcOptions?.currentSheetName ?? (allSheetCellsByName ? Object.keys(allSheetCellsByName).find((sh) => allSheetCellsByName[sh] === cells) : undefined);
  const nodeKey = `${resolveCanonicalSheetKey(cells, inferredSheet, allSheetCellsByName)}!${normCoord}`;
  const raw = cells[normCoord] ?? cells[coord] ?? "";
  if (!raw) {
    if (graphCtx.ignoreSpillBlockKey !== nodeKey) {
      const spillProj = computeSpillProjectionForSheet(cells, inferredSheet, allSheetCellsByName, definedNames, calcOptions, graphCtx);
      return spillProj.scalarValueMap.get(normCoord) ?? "";
    }
    return "";
  }
  if (!raw.startsWith("=")) return parseRawCellScalar(raw);
  const extCached = lookupExternalCachedScalar(normCoord, inferredSheet, raw, calcOptions);
  if (extCached !== undefined) {
    graphCtx.memo.set(nodeKey, extCached);
    return extCached;
  }
  if (depth > MAX_FORMULA_RECURSION_DEPTH) return "#CIRCULAR!";
  if (graphCtx.ignoreSpillBlockKey !== nodeKey) {
    const spillProj = computeSpillProjectionForSheet(cells, inferredSheet, allSheetCellsByName, definedNames, calcOptions, graphCtx);
    if (spillProj.blockedAnchors.has(normCoord)) return "#SPILL!";
  }
  if (graphCtx.visiting.has(nodeKey)) return markVisitingCycleFromRank(graphCtx, graphCtx.visiting.get(nodeKey)!);
  const memoHit = checkMemoAndPropagateOpenCycle(nodeKey, graphCtx);
  if (memoHit !== undefined) return memoHit;
  return executeGraphTrackedFormulaAst(nodeKey, raw, normCoord, inferredSheet, cells, depth, graphCtx, allSheetCellsByName, definedNames, calcOptions);
}

function tryResolveIterativeCircularValue(
  normCoord: string,
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtScalar | undefined {
  if (!calcOptions?.iterativeCalc?.enabled || calcOptions.iterativeOverrides) return undefined;
  const inferredSheet = calcOptions.currentSheetName ?? (allSheetCellsByName ? Object.keys(allSheetCellsByName).find((sh) => allSheetCellsByName[sh] === cells) : undefined);
  const primaryKey = resolveCanonicalSheetKey(cells, inferredSheet, allSheetCellsByName);
  const { signature, seedHash } = computeQuickSheetSpillSignature(cells, allSheetCellsByName, definedNames, calcOptions);
  const convergedMap = withDeterministicFrameRandomScope(seedHash, () =>
    solveWorkbookIterativeConvergence(
      signature,
      cells,
      primaryKey,
      calcOptions.iterativeCalc!,
      (iterCoord, iterMap, iterSheet, overrides) => {
        const iterGraph = createEvalGraphContext();
        const iterOpts: EtFormulaCalcOptions = { ...calcOptions, currentSheetName: iterSheet, selfCoord: iterCoord, iterativeOverrides: overrides };
        return extractFirstEtScalar(evaluateFormulaRawInternal(iterCoord, iterMap, 0, iterGraph, allSheetCellsByName, definedNames, iterOpts));
      },
      allSheetCellsByName
    )
  );
  return convergedMap.get(`${primaryKey}!${normCoord}`);
}

export function evaluateFormulaRawValueWithAst(
  coord: string,
  cells: Record<string, string>,
  depth = 0,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtCalcValue {
  const normCoord = coord.trim().replace(/\$/g, "").toUpperCase();
  const { signature, seedHash } = computeQuickSheetSpillSignature(cells, allSheetCellsByName, definedNames, calcOptions);
  let frameBucket = recentSheetCellEvalCache.get(cells);
  if (!frameBucket || frameBucket.signature !== signature) {
    frameBucket = { signature, seedHash, cellValues: new Map<string, EtCalcValue>() };
    recentSheetCellEvalCache.set(cells, frameBucket);
  }
  if (depth === 0 && !calcOptions?.iterativeOverrides && frameBucket.cellValues.has(normCoord)) {
    return frameBucket.cellValues.get(normCoord)!;
  }
  const graphCtx = createEvalGraphContext();
  for (const [doneKey, doneVal] of frameBucket.cellValues.entries()) {
    const canonPrefix = resolveCanonicalSheetKey(cells, calcOptions?.currentSheetName, allSheetCellsByName);
    graphCtx.memo.set(`${canonPrefix}!${doneKey}`, doneVal);
  }
  let outVal = withDeterministicFrameRandomScope(seedHash, () =>
    evaluateFormulaRawInternal(normCoord, cells, depth, graphCtx, allSheetCellsByName, definedNames, calcOptions)
  );
  if (extractFirstEtScalar(outVal) === "#CIRCULAR!" && calcOptions?.iterativeCalc?.enabled) {
    const iterVal = tryResolveIterativeCircularValue(normCoord, cells, allSheetCellsByName, definedNames, calcOptions);
    if (iterVal !== undefined) outVal = iterVal;
  }
  if (depth === 0 && !calcOptions?.iterativeOverrides) {
    frameBucket.cellValues.set(normCoord, outVal);
  }
  return outVal;
}

export function evaluateAdhocFormulaExpression(
  rawExpr: string,
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): EtCalcValue {
  const exprBody = rawExpr.trim().replace(/^=+/, "").trim();
  if (!exprBody) return "";
  const graphCtx = createEvalGraphContext();
  const inferredSheet = calcOptions?.currentSheetName ?? (allSheetCellsByName ? Object.keys(allSheetCellsByName).find((sh) => allSheetCellsByName[sh] === cells) : undefined);
  const mergedOpts: EtFormulaCalcOptions = { ...(calcOptions ?? {}), currentSheetName: inferredSheet };
  try {
    const tokens = tokenizeFormulaExpression(exprBody);
    const evaluator = createSheetAstEvaluator(tokens, cells, 0, graphCtx, mergedOpts, allSheetCellsByName, definedNames);
    return evaluator.parseFullFormula();
  } catch (evalErr: unknown) {
    const reason = evalErr instanceof Error ? evalErr.message : String(evalErr);
    return reason.startsWith("#") ? reason : "#ERROR!";
  }
}

export function computeDynamicSpillProjectionMap(
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): Record<string, string> {
  return computeSpillProjectionForSheet(cells, calcOptions?.currentSheetName, allSheetCellsByName, definedNames, calcOptions).displayMap;
}

export function computeWorksheetSpillCacheCells(
  cells: Record<string, string>,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): Record<string, EtScalar> {
  const proj = computeSpillProjectionForSheet(cells, calcOptions?.currentSheetName, allSheetCellsByName, definedNames, calcOptions);
  const cacheOut: Record<string, EtScalar> = {};
  for (const [coord, scVal] of proj.scalarValueMap.entries()) {
    if ((cells[coord] ?? "") === "") {
      cacheOut[coord] = scVal;
    }
  }
  return cacheOut;
}

export function evaluateFormulaCellWithAst(
  coord: string,
  cells: Record<string, string>,
  isRawFormulaShown = false,
  depth = 0,
  allSheetCellsByName?: Record<string, Record<string, string>>,
  definedNames?: Readonly<Record<string, string>>,
  calcOptions?: EtFormulaCalcOptions
): string {
  const normCoord = coord.trim().replace(/\$/g, "").toUpperCase();
  const raw = cells[coord] ?? cells[normCoord] ?? "";
  if (!raw && depth === 0) {
    const spillOverlay = computeDynamicSpillProjectionMap(cells, allSheetCellsByName, definedNames, calcOptions);
    return spillOverlay[normCoord] ?? "";
  }
  if (!raw) return "";
  if (!isRawFormulaShown && raw.startsWith("'")) return raw.slice(1);
  if (isRawFormulaShown || !raw.startsWith("=")) return raw;
  if (depth > MAX_FORMULA_RECURSION_DEPTH) return "#CIRCULAR!";

  try {
    if (depth === 0) {
      const proj = computeSpillProjectionForSheet(cells, calcOptions?.currentSheetName, allSheetCellsByName, definedNames, calcOptions);
      if (proj.displayMap[normCoord] !== undefined) {
        return proj.displayMap[normCoord];
      }
    }
    const rawResult = evaluateFormulaRawValueWithAst(normCoord, cells, depth, allSheetCellsByName, definedNames, calcOptions);
    return formatScalarToCellString(extractFirstEtScalar(rawResult));
  } catch (evalErr: unknown) {
    const reason = evalErr instanceof Error ? evalErr.message : String(evalErr);
    return reason.startsWith("#") ? reason : "#ERROR!";
  }
}

function formatNumericByKind(
  parsedNum: number,
  trimmed: string,
  numFmt: EtNumberFormatKind | undefined,
  decimalPlaces: number,
  rawNumFmtCode?: string
): string {
  if (rawNumFmtCode && rawNumFmtCode.trim() !== "") {
    return formatScalarByOoxmlNumFmtCode(parsedNum, rawNumFmtCode);
  }
  const safeDecimals = Math.max(0, Math.min(10, decimalPlaces));
  if (!numFmt || numFmt === "general") return trimmed;
  if (numFmt === "date") return excelSerial1900ToIsoDate(parsedNum);
  if (numFmt === "time") return formatExcelSerialAsIsoTime(parsedNum);
  if (numFmt === "datetime") return formatExcelSerialAsIsoDateTime(parsedNum);
  if (numFmt === "percent") return `${(parsedNum * PERCENT_FACTOR).toFixed(safeDecimals)}%`;
  if (numFmt === "scientific") return parsedNum.toExponential(safeDecimals).toUpperCase();
  const localeFormatted = parsedNum.toLocaleString(getLocale(), {
    minimumFractionDigits: safeDecimals,
    maximumFractionDigits: safeDecimals
  });
  if (numFmt === "currency") return `¥${localeFormatted}`;
  if (numFmt === "accounting") return `¥ ${localeFormatted}`;
  if (numFmt === "comma") return localeFormatted;
  return parsedNum.toFixed(safeDecimals);
}

export function formatEtCellDisplayByNumFmt(
  evaluatedText: string,
  numFmt: EtNumberFormatKind | undefined,
  decimalPlaces = 2,
  rawNumFmtCode?: string
): FormattedEtCellDisplay {
  const trimmed = evaluatedText.trim();
  if (!trimmed) return { formattedText: "", autoAlign: "left", isErrorValue: false };
  if (trimmed.startsWith("#")) return { formattedText: trimmed, autoAlign: "center", isErrorValue: true };
  if (trimmed === "TRUE" || trimmed === "FALSE") return { formattedText: trimmed, autoAlign: "center", isErrorValue: false };
  if (numFmt === "text") return { formattedText: evaluatedText, autoAlign: "left", isErrorValue: false };

  if (!isSafeLosslessNumericLiteral(trimmed)) {
    const isRightAlignedLit = /^[+-]?\d+(\.\d+)?%$/.test(trimmed) || /^\d{4}-\d{2}-\d{2}/.test(trimmed) || /^\d{1,2}:\d{2}/.test(trimmed);
    const fmtText = rawNumFmtCode ? formatScalarByOoxmlNumFmtCode(evaluatedText, rawNumFmtCode) : evaluatedText;
    return { formattedText: fmtText, autoAlign: isRightAlignedLit ? "right" : "left", isErrorValue: false };
  }
  const parsedNum = Number(trimmed);
  return {
    formattedText: formatNumericByKind(parsedNum, trimmed, numFmt, decimalPlaces, rawNumFmtCode),
    autoAlign: "right",
    isErrorValue: false
  };
}
