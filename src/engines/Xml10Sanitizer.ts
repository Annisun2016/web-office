/**
 * W3C XML 1.0 (Fifth Edition) 文本清洗与 ECMA-376 工作表名称规范化纯函数集
 * - 剥离 XML 1.0 禁止的控制字符 [\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]
 * - 线性校验 UTF-16 代理对，剥离孤立高/低代理项 (0xD800..0xDBFF / 0xDC00..0xDFFF)
 * - ECMA-376 工作表名校验、唯一名生成与工作簿导出批量去重规范化
 */

export const MAX_ET_WORKSHEET_NAME_LENGTH = 31;

const FAST_NEEDS_XML10_CLEAN_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/;
const INVALID_WORKSHEET_CHARS_RE = /[\\/?*:[\]]/;
const INVALID_WORKSHEET_CHARS_GLOBAL_RE = /[\\/?*:[\]]+/g;
const EDGE_WHITESPACE_OR_QUOTE_RE = /^[\s']+|[\s']+$/g;
const RESERVED_HISTORY_LOWER = "history";

const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;
const LOW_SURROGATE_MIN = 0xdc00;
const LOW_SURROGATE_MAX = 0xdfff;

export type EtWorksheetNameErrorReason =
  | "empty"
  | "too_long"
  | "invalid_chars"
  | "edge_apostrophe"
  | "reserved_history"
  | "duplicate";

export interface EtWorksheetNameValidationResult {
  valid: boolean;
  normalizedName: string;
  reason?: EtWorksheetNameErrorReason;
}

function isForbiddenXml10BmpCodeUnit(codeUnit: number): boolean {
  if (codeUnit <= 0x08) return true;
  if (codeUnit === 0x0b || codeUnit === 0x0c) return true;
  if (codeUnit >= 0x0e && codeUnit <= 0x1f) return true;
  return codeUnit === 0xfffe || codeUnit === 0xffff;
}

export function sanitizeXml10Text(raw: string): string {
  if (!raw || !FAST_NEEDS_XML10_CLEAN_RE.test(raw)) return raw;
  const chunks: string[] = [];
  let safeSliceStart = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const codeUnit = raw.charCodeAt(i);
    if (codeUnit >= HIGH_SURROGATE_MIN && codeUnit <= HIGH_SURROGATE_MAX) {
      const nextCode = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (nextCode >= LOW_SURROGATE_MIN && nextCode <= LOW_SURROGATE_MAX) {
        i += 1;
        continue;
      }
      if (i > safeSliceStart) chunks.push(raw.slice(safeSliceStart, i));
      safeSliceStart = i + 1;
      continue;
    }
    if ((codeUnit >= LOW_SURROGATE_MIN && codeUnit <= LOW_SURROGATE_MAX) || isForbiddenXml10BmpCodeUnit(codeUnit)) {
      if (i > safeSliceStart) chunks.push(raw.slice(safeSliceStart, i));
      safeSliceStart = i + 1;
    }
  }
  if (safeSliceStart === 0) return raw;
  if (safeSliceStart < raw.length) chunks.push(raw.slice(safeSliceStart));
  return chunks.join("");
}

function sliceSafeWorksheetPrefix(source: string, maxUnits: number): string {
  if (maxUnits <= 0) return "";
  if (source.length <= maxUnits) return source.replace(EDGE_WHITESPACE_OR_QUOTE_RE, "");
  let cutEnd = maxUnits;
  const lastCode = source.charCodeAt(cutEnd - 1);
  if (lastCode >= HIGH_SURROGATE_MIN && lastCode <= HIGH_SURROGATE_MAX) {
    cutEnd -= 1;
  }
  return source.slice(0, cutEnd).replace(EDGE_WHITESPACE_OR_QUOTE_RE, "");
}

function normalizeWorksheetStemCandidate(rawName: string, fallbackStem = "Sheet1"): string {
  const cleaned = sanitizeXml10Text(rawName)
    .replace(/[\r\n\t]+/g, " ")
    .replace(INVALID_WORKSHEET_CHARS_GLOBAL_RE, "_")
    .replace(EDGE_WHITESPACE_OR_QUOTE_RE, "");
  const nonEmpty = cleaned || fallbackStem;
  const safeReserved = nonEmpty.toLowerCase() === RESERVED_HISTORY_LOWER ? "History_1" : nonEmpty;
  const truncated = sliceSafeWorksheetPrefix(safeReserved, MAX_ET_WORKSHEET_NAME_LENGTH);
  if (!truncated || truncated.toLowerCase() === RESERVED_HISTORY_LOWER) {
    return fallbackStem;
  }
  return truncated;
}

export function validateEtWorksheetName(
  rawName: string,
  existingNames: readonly string[],
  excludeIndex?: number
): EtWorksheetNameValidationResult {
  const sanitizedRaw = sanitizeXml10Text(rawName);
  const trimmed = sanitizedRaw.trim();
  if (!trimmed) {
    return { valid: false, normalizedName: "", reason: "empty" };
  }
  if (trimmed.length > MAX_ET_WORKSHEET_NAME_LENGTH) {
    return { valid: false, normalizedName: trimmed, reason: "too_long" };
  }
  if (INVALID_WORKSHEET_CHARS_RE.test(trimmed)) {
    return { valid: false, normalizedName: trimmed, reason: "invalid_chars" };
  }
  if (trimmed.startsWith("'") || trimmed.endsWith("'")) {
    return { valid: false, normalizedName: trimmed, reason: "edge_apostrophe" };
  }
  if (trimmed.toLowerCase() === RESERVED_HISTORY_LOWER) {
    return { valid: false, normalizedName: trimmed, reason: "reserved_history" };
  }
  const targetLower = trimmed.toLowerCase();
  const hasDuplicate = existingNames.some(
    (existingItem, idx) => idx !== excludeIndex && sanitizeXml10Text(existingItem).trim().toLowerCase() === targetLower
  );
  if (hasDuplicate) {
    return { valid: false, normalizedName: trimmed, reason: "duplicate" };
  }
  return { valid: true, normalizedName: trimmed };
}

export function generateUniqueEtWorksheetName(
  baseName: string,
  existingNames: readonly string[]
): string {
  const takenLower = new Set(
    existingNames.map((existingItem) => sanitizeXml10Text(existingItem).trim().toLowerCase()).filter(Boolean)
  );
  const initialCandidate = normalizeWorksheetStemCandidate(baseName);
  if (!takenLower.has(initialCandidate.toLowerCase())) {
    return initialCandidate;
  }

  const strippedRoot = initialCandidate.replace(/\s*\(\d+\)$/, "");
  const rootStem = normalizeWorksheetStemCandidate(strippedRoot, "Sheet");
  let suffixNum = 2;
  while (suffixNum < 100_000) {
    const suffixText = ` (${suffixNum})`;
    const maxStemUnits = MAX_ET_WORKSHEET_NAME_LENGTH - suffixText.length;
    const clippedStem = sliceSafeWorksheetPrefix(rootStem, maxStemUnits) || "S";
    const candidate = `${clippedStem}${suffixText}`;
    if (!takenLower.has(candidate.toLowerCase()) && candidate.toLowerCase() !== RESERVED_HISTORY_LOWER) {
      return candidate;
    }
    suffixNum += 1;
  }
  return `Sheet_${Date.now()}`.slice(0, MAX_ET_WORKSHEET_NAME_LENGTH);
}

export function sanitizeWorkbookSheetNamesForExport(rawNames: readonly string[]): string[] {
  const assignedNames: string[] = [];
  for (let i = 0; i < rawNames.length; i += 1) {
    const rawEntry = sanitizeXml10Text(rawNames[i] ?? "").trim();
    const seedName = rawEntry || `Sheet${i + 1}`;
    const uniqueSafeName = generateUniqueEtWorksheetName(seedName, assignedNames);
    assignedNames.push(uniqueSafeName);
  }
  return assignedNames;
}
