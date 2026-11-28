import { t } from "../i18n";
import type { DocumentTabItem } from "../types/woBundle";
import type { DocxHeaderFooterData, DocxImportedDocument } from "./DocxCodec";
import { decodeBase64ToBytes, encodeBytesToBase64 } from "./docx/DocxStylesAndNumberingCodec";
import { buildCellCoordString } from "./EtFormulaEvaluator";
import type { EtSpreadsheetState } from "./EtSpreadsheetCanvas";
import type { TextDirectionMode } from "./TextDirectionSettings";
import type { WppSlideData, WppStageLayer } from "./WppPresentationCanvas";

export interface WriterTabUiExtra {
  isTrackChangesOn?: boolean;
  isEyeCareGreen?: boolean;
  isGridlineVisible?: boolean;
  isGenkoEnabled?: boolean;
  customPaperBackgroundCss?: string;
  zoomPercent?: number;
  textDirection?: TextDirectionMode;
  customPaperWidthCm?: number;
  customPaperHeightCm?: number;
  watermarkJson?: string;
  pageBorderJson?: string;
  genkoJson?: string;
  sectionHeadersJson?: string;
  sectionFootersJson?: string;
  notesSettingsJson?: string;
  activeThmxThemeId?: string;
  headingOutlineSpec?: string;
}

export interface PdfTabSnapshot {
  activePageIdx: number;
  rotationDeg: number;
  initialRotationDeg?: number;
  initialPageCount?: number;
  blobUrl?: string;
  pagesJson?: string;
  bookmarksJson?: string;
  viewLayout?: "single" | "double" | "continuous";
  sidebarTab?: "thumbs" | "bookmarks";
  toolMode?: string;
  rawIframe?: boolean;
  watermarkText?: string;
  annotationsHidden?: boolean;
  ebookFontMode?: "sans" | "serif" | "kai";
  measureStateJson?: string;
  signatureText?: string;
}

export interface PerTabDocumentRecord {
  tabId: string;
  writerHtml?: string;
  writerSetup?: DocxImportedDocument;
  writerUiExtra?: WriterTabUiExtra;
  etState?: EtSpreadsheetState;
  wppSlides?: WppSlideData[];
  activeSlideIndex?: number;
  wppViewMode?: "normal" | "sorter";
  wppZoomPercent?: number;
  wppMasterJson?: string;
  pdfZoom?: number;
  pdfState?: PdfTabSnapshot;
  rawPdfBytes?: Uint8Array;
}

export interface PersistedWorkspacePayload {
  savedAtIso: string;
  activeDocTabId: string;
  docTabs: DocumentTabItem[];
  recordsByTabId: Record<string, PerTabDocumentRecord>;
}

interface HistoryStringDeltaPatch {
  readonly prefixLen: number;
  readonly suffixLen: number;
  readonly middleText: string;
}

interface HistorySnapshotEntry {
  serializedRecord?: string;
  deltaFromPrev?: HistoryStringDeltaPatch;
  byteLength: number;
}

const IDB_DATABASE_NAME = "web_office_workspace_db";
const IDB_STORE_NAME = "workspace_snapshots";
const IDB_PRIMARY_KEY = "active_workspace_v1";
const IDB_VERSION = 1;
const MAX_HISTORY_STEPS = 50;
const MIN_RETAINED_HISTORY_STEPS = 2;
export const MAX_TAB_HISTORY_BYTES = 24 * 1024 * 1024;
const DELTA_COMPRESSION_RATIO_LIMIT = 0.75;

const undoStacksByTab = new Map<string, HistorySnapshotEntry[]>();
const redoStacksByTab = new Map<string, HistorySnapshotEntry[]>();
const rawPdfBytesCacheByTab = new Map<string, Uint8Array>();

function measureUtf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function computeStringDeltaPatch(baseStr: string, targetStr: string): HistoryStringDeltaPatch {
  const minLen = Math.min(baseStr.length, targetStr.length);
  let prefixLen = 0;
  while (prefixLen < minLen && baseStr.charCodeAt(prefixLen) === targetStr.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }
  let suffixLen = 0;
  const maxSuffix = minLen - prefixLen;
  while (
    suffixLen < maxSuffix &&
    baseStr.charCodeAt(baseStr.length - 1 - suffixLen) === targetStr.charCodeAt(targetStr.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }
  return {
    prefixLen,
    suffixLen,
    middleText: targetStr.slice(prefixLen, targetStr.length - suffixLen)
  };
}

function applyStringDeltaPatch(baseStr: string, patch: HistoryStringDeltaPatch): string {
  const tail = patch.suffixLen > 0 ? baseStr.slice(baseStr.length - patch.suffixLen) : "";
  return `${baseStr.slice(0, patch.prefixLen)}${patch.middleText}${tail}`;
}

function materializeHistoryStackStrings(stack: readonly HistorySnapshotEntry[]): string[] {
  const result: string[] = [];
  let prev = "";
  for (const entry of stack) {
    const fullStr = entry.serializedRecord ?? (entry.deltaFromPrev ? applyStringDeltaPatch(prev, entry.deltaFromPrev) : "");
    result.push(fullStr);
    prev = fullStr;
  }
  return result;
}

const DELTA_MAX_SOURCE_CHARS = 4 * 1024 * 1024;

function createHistoryEntry(serializedRecord: string, prevSerialized?: string): HistorySnapshotEntry {
  if (
    prevSerialized !== undefined &&
    prevSerialized.length > 0 &&
    serializedRecord.length <= DELTA_MAX_SOURCE_CHARS
  ) {
    const patch = computeStringDeltaPatch(prevSerialized, serializedRecord);
    if (patch.middleText.length < serializedRecord.length * DELTA_COMPRESSION_RATIO_LIMIT) {
      return { deltaFromPrev: patch, byteLength: measureUtf8ByteLength(patch.middleText) + 16 };
    }
  }
  return { serializedRecord, byteLength: measureUtf8ByteLength(serializedRecord) };
}

function shiftHistoryStackSafely(stack: HistorySnapshotEntry[]): number {
  const dropped = stack.shift();
  if (!dropped) return 0;
  let bytesDelta = -dropped.byteLength;
  const nextBase = stack[0];
  if (nextBase && nextBase.serializedRecord === undefined && nextBase.deltaFromPrev) {
    const restoredFull = applyStringDeltaPatch(dropped.serializedRecord ?? "", nextBase.deltaFromPrev);
    const oldBytes = nextBase.byteLength;
    nextBase.serializedRecord = restoredFull;
    nextBase.deltaFromPrev = undefined;
    nextBase.byteLength = measureUtf8ByteLength(restoredFull);
    bytesDelta += nextBase.byteLength - oldBytes;
  }
  return bytesDelta;
}

function sumStackBytes(stack: readonly HistorySnapshotEntry[] | undefined): number {
  if (!stack) return 0;
  let total = 0;
  for (const item of stack) total += item.byteLength;
  return total;
}

export function getTabHistoryByteUsage(tabId: string): number {
  return sumStackBytes(undoStacksByTab.get(tabId)) + sumStackBytes(redoStacksByTab.get(tabId));
}

function enforceTabHistoryByteBudget(tabId: string): void {
  const undoStack = undoStacksByTab.get(tabId) ?? [];
  const redoStack = redoStacksByTab.get(tabId) ?? [];
  let totalBytes = sumStackBytes(undoStack) + sumStackBytes(redoStack);
  while (totalBytes > MAX_TAB_HISTORY_BYTES && undoStack.length > MIN_RETAINED_HISTORY_STEPS) {
    totalBytes += shiftHistoryStackSafely(undoStack);
  }
  while (
    totalBytes > MAX_TAB_HISTORY_BYTES &&
    redoStack.length > 0 &&
    undoStack.length + redoStack.length > MIN_RETAINED_HISTORY_STEPS
  ) {
    totalBytes += shiftHistoryStackSafely(redoStack);
  }
}

interface SerializedContainerBox {
  __woBoxKind: "Map" | "Set" | "Uint8Array";
  entries?: Array<[unknown, unknown]>;
  values?: unknown[];
  base64?: string;
}

function isPlainRecordObject(candidate: unknown): candidate is Record<string, unknown> {
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) return false;
  const proto = Object.getPrototypeOf(candidate);
  return proto === Object.prototype || proto === null;
}

function coerceUnknownToUint8Array(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw) && raw.every((item) => typeof item === "number")) {
    return Uint8Array.from(raw);
  }
  if (!isPlainRecordObject(raw)) return null;
  if (raw.__woBoxKind === "Uint8Array" && typeof raw.base64 === "string") {
    return decodeBase64ToBytes(raw.base64);
  }
  const keys = Object.keys(raw);
  if (keys.length === 0 || !keys.every((keyName) => /^\d+$/.test(keyName))) return null;
  const out = new Uint8Array(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const numVal = raw[String(i)];
    if (typeof numVal !== "number") return null;
    out[i] = numVal & 255;
  }
  return out;
}

function normalizeEmbeddingsField(raw: unknown): Map<string, Uint8Array> | undefined {
  if (raw === undefined || raw === null) return undefined;
  const out = new Map<string, Uint8Array>();
  if (raw instanceof Map) {
    for (const [partKey, byteVal] of raw.entries()) {
      const coerced = coerceUnknownToUint8Array(byteVal);
      if (typeof partKey === "string" && coerced) out.set(partKey, coerced);
    }
    return out;
  }
  if (isPlainRecordObject(raw)) {
    if (raw.__woBoxKind === "Map" && Array.isArray(raw.entries)) {
      for (const pair of raw.entries) {
        if (!Array.isArray(pair) || typeof pair[0] !== "string") continue;
        const coerced = coerceUnknownToUint8Array(pair[1]);
        if (coerced) out.set(pair[0], coerced);
      }
      return out;
    }
    for (const [partKey, byteVal] of Object.entries(raw)) {
      const coerced = coerceUnknownToUint8Array(byteVal);
      if (coerced) out.set(partKey, coerced);
    }
    return out;
  }
  return out;
}

function normalizeRawHfPartBundles(
  rawBundles: DocxHeaderFooterData["rawHeaderParts"]
): DocxHeaderFooterData["rawHeaderParts"] {
  if (!rawBundles || typeof rawBundles !== "object") return rawBundles;
  for (const bundle of Object.values(rawBundles)) {
    if (!bundle || !Array.isArray(bundle.mediaEntries)) continue;
    bundle.mediaEntries = bundle.mediaEntries
      .map((entry) => {
        const coerced = coerceUnknownToUint8Array(entry?.bytes);
        return entry && coerced ? { ...entry, bytes: coerced } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }
  return rawBundles;
}

export function normalizeHydratedTabRecord(record: PerTabDocumentRecord): PerTabDocumentRecord {
  if (record.rawPdfBytes !== undefined) {
    const hydratedPdf = coerceUnknownToUint8Array(record.rawPdfBytes) ?? undefined;
    record.rawPdfBytes = hydratedPdf;
    if (hydratedPdf && record.tabId) rawPdfBytesCacheByTab.set(record.tabId, hydratedPdf);
  }
  const setup = record.writerSetup;
  if (!setup) return record;
  if (setup.embeddings !== undefined) {
    setup.embeddings = normalizeEmbeddingsField(setup.embeddings);
  }
  if (setup.headerFooter?.rawHeaderParts) {
    setup.headerFooter.rawHeaderParts = normalizeRawHfPartBundles(setup.headerFooter.rawHeaderParts);
  }
  if (setup.headerFooter?.rawFooterParts) {
    setup.headerFooter.rawFooterParts = normalizeRawHfPartBundles(setup.headerFooter.rawFooterParts);
  }
  if (Array.isArray(setup.signatureFiles)) {
    setup.signatureFiles = setup.signatureFiles
      .map((sigEntry) => {
        const coerced = coerceUnknownToUint8Array(sigEntry?.bytes);
        return sigEntry && coerced ? { fileName: sigEntry.fileName, bytes: coerced } : null;
      })
      .filter((item): item is { fileName: string; bytes: Uint8Array } => item !== null);
  }
  return record;
}

function replacerForTabRecord(_key: string, value: unknown): unknown {
  if (value instanceof Map) {
    return { __woBoxKind: "Map", entries: Array.from(value.entries()) } satisfies SerializedContainerBox;
  }
  if (value instanceof Set) {
    return { __woBoxKind: "Set", values: Array.from(value.values()) } satisfies SerializedContainerBox;
  }
  if (value instanceof Uint8Array) {
    return { __woBoxKind: "Uint8Array", base64: encodeBytesToBase64(value) } satisfies SerializedContainerBox;
  }
  return value;
}

function reviverForTabRecord(_key: string, value: unknown): unknown {
  if (!isPlainRecordObject(value) || typeof value.__woBoxKind !== "string") return value;
  if (value.__woBoxKind === "Map" && Array.isArray(value.entries)) {
    return new Map(value.entries as Array<[unknown, unknown]>);
  }
  if (value.__woBoxKind === "Set" && Array.isArray(value.values)) {
    return new Set(value.values);
  }
  if (value.__woBoxKind === "Uint8Array" && typeof value.base64 === "string") {
    return decodeBase64ToBytes(value.base64);
  }
  return value;
}

function serializeTabRecordForHistory(tabId: string, record: PerTabDocumentRecord): string {
  if (record.rawPdfBytes) {
    const coerced = coerceUnknownToUint8Array(record.rawPdfBytes);
    if (coerced) rawPdfBytesCacheByTab.set(tabId, coerced);
    const slimRecord: PerTabDocumentRecord = { ...record, rawPdfBytes: undefined };
    return JSON.stringify(slimRecord, replacerForTabRecord);
  }
  return JSON.stringify(record, replacerForTabRecord);
}

function deserializeTabRecordFromHistory(
  tabId: string,
  serialized: string,
  fallbackRawPdf?: Uint8Array
): PerTabDocumentRecord {
  const parsed = JSON.parse(serialized, reviverForTabRecord) as PerTabDocumentRecord;
  const hydrated = normalizeHydratedTabRecord(parsed);
  if (!hydrated.rawPdfBytes) {
    const cached = fallbackRawPdf ?? rawPdfBytesCacheByTab.get(tabId);
    if (cached) hydrated.rawPdfBytes = cached;
  }
  return hydrated;
}

function rebuildHistoryStackFromStrings(stack: HistorySnapshotEntry[], fullStrings: readonly string[]): void {
  stack.length = 0;
  let prevStr: string | undefined;
  for (const fullStr of fullStrings) {
    stack.push(createHistoryEntry(fullStr, prevStr));
    prevStr = fullStr;
  }
}

export function pushTabUndoSnapshot(tabId: string, currentRecord: PerTabDocumentRecord): void {
  const serialized = serializeTabRecordForHistory(tabId, currentRecord);
  const stack = undoStacksByTab.get(tabId) ?? [];
  const materialized = stack.length > 0 ? materializeHistoryStackStrings(stack) : [];
  const topSerialized = materialized[materialized.length - 1];
  if (topSerialized !== undefined && topSerialized === serialized) {
    return;
  }
  stack.push(createHistoryEntry(serialized, topSerialized));
  if (stack.length > MAX_HISTORY_STEPS) {
    shiftHistoryStackSafely(stack);
  }
  undoStacksByTab.set(tabId, stack);
  redoStacksByTab.set(tabId, []);
  enforceTabHistoryByteBudget(tabId);
}

export function performTabUndo(
  tabId: string,
  currentRecord: PerTabDocumentRecord
): PerTabDocumentRecord | null {
  const undoStack = undoStacksByTab.get(tabId);
  if (!undoStack || undoStack.length === 0) return null;
  const materializedUndo = materializeHistoryStackStrings(undoStack);
  const previousSerialized = materializedUndo[materializedUndo.length - 1];
  undoStack.pop();
  if (previousSerialized === undefined) return null;
  const redoStack = redoStacksByTab.get(tabId) ?? [];
  const redoPrev = redoStack.length > 0 ? materializeHistoryStackStrings(redoStack).pop() : undefined;
  redoStack.push(createHistoryEntry(serializeTabRecordForHistory(tabId, currentRecord), redoPrev));
  if (redoStack.length > MAX_HISTORY_STEPS) shiftHistoryStackSafely(redoStack);
  redoStacksByTab.set(tabId, redoStack);
  enforceTabHistoryByteBudget(tabId);
  return deserializeTabRecordFromHistory(tabId, previousSerialized, currentRecord.rawPdfBytes);
}

export function performTabRedo(
  tabId: string,
  currentRecord: PerTabDocumentRecord
): PerTabDocumentRecord | null {
  const redoStack = redoStacksByTab.get(tabId);
  if (!redoStack || redoStack.length === 0) return null;
  const materializedRedo = materializeHistoryStackStrings(redoStack);
  const nextSerialized = materializedRedo[materializedRedo.length - 1];
  redoStack.pop();
  if (nextSerialized === undefined) return null;
  const undoStack = undoStacksByTab.get(tabId) ?? [];
  const undoPrev = undoStack.length > 0 ? materializeHistoryStackStrings(undoStack).pop() : undefined;
  undoStack.push(createHistoryEntry(serializeTabRecordForHistory(tabId, currentRecord), undoPrev));
  if (undoStack.length > MAX_HISTORY_STEPS) shiftHistoryStackSafely(undoStack);
  undoStacksByTab.set(tabId, undoStack);
  enforceTabHistoryByteBudget(tabId);
  return deserializeTabRecordFromHistory(tabId, nextSerialized, currentRecord.rawPdfBytes);
}

export function getTabHistoryCounts(tabId: string): { undoCount: number; redoCount: number } {
  return {
    undoCount: undoStacksByTab.get(tabId)?.length ?? 0,
    redoCount: redoStacksByTab.get(tabId)?.length ?? 0
  };
}

export function clearTabHistory(tabId: string): void {
  undoStacksByTab.delete(tabId);
  redoStacksByTab.delete(tabId);
  rawPdfBytesCacheByTab.delete(tabId);
}

function patchHistoryStackForRemoteEtCell(
  tabId: string,
  stack: HistorySnapshotEntry[] | undefined,
  sheetIdx: number,
  targetCoord: string,
  cellValue: string,
  sheetName?: string
): void {
  if (!stack || stack.length === 0) return;
  const fullStrings = materializeHistoryStackStrings(stack);
  let didMutate = false;
  for (let i = 0; i < fullStrings.length; i += 1) {
    try {
      const parsed = deserializeTabRecordFromHistory(tabId, fullStrings[i]!);
      const sheets = parsed.etState?.sheets;
      if (!sheets || sheets.length === 0) continue;
      const matchedByName = sheetName ? sheets.find((item) => item.sheetName === sheetName) : undefined;
      const targetSheet = matchedByName ?? sheets[sheetIdx] ?? sheets[parsed.etState?.activeSheetIndex ?? 0];
      if (!targetSheet) continue;
      if (cellValue === "") delete targetSheet.cells[targetCoord];
      else targetSheet.cells[targetCoord] = cellValue;
      delete targetSheet.externalFormulaCache?.[targetCoord];
      fullStrings[i] = serializeTabRecordForHistory(tabId, parsed);
      didMutate = true;
    } catch (patchErr: unknown) {
      if (patchErr instanceof Error && patchErr.message.length < 0) return;
    }
  }
  if (didMutate) rebuildHistoryStackFromStrings(stack, fullStrings);
}

export function patchTabHistoryForRemoteEtCell(
  tabId: string,
  sheetIdx: number,
  row: number,
  col: number,
  cellValue: string,
  explicitCoord?: string,
  sheetName?: string
): void {
  const normalizedRow = row >= 1 ? row : 1;
  const targetCoord =
    explicitCoord && explicitCoord.trim().length > 0
      ? explicitCoord.trim().toUpperCase()
      : buildCellCoordString(normalizedRow, Math.max(0, col));
  patchHistoryStackForRemoteEtCell(tabId, undoStacksByTab.get(tabId), sheetIdx, targetCoord, cellValue, sheetName);
  patchHistoryStackForRemoteEtCell(tabId, redoStacksByTab.get(tabId), sheetIdx, targetCoord, cellValue, sheetName);
  enforceTabHistoryByteBudget(tabId);
}

function mutateHistoryStacksInPlace(
  tabId: string,
  mutator: (parsed: PerTabDocumentRecord) => boolean
): void {
  for (const stack of [undoStacksByTab.get(tabId), redoStacksByTab.get(tabId)]) {
    if (!stack || stack.length === 0) continue;
    const fullStrings = materializeHistoryStackStrings(stack);
    let didMutate = false;
    for (let i = 0; i < fullStrings.length; i += 1) {
      try {
        const parsed = deserializeTabRecordFromHistory(tabId, fullStrings[i]!);
        if (!mutator(parsed)) continue;
        fullStrings[i] = serializeTabRecordForHistory(tabId, parsed);
        didMutate = true;
      } catch (err: unknown) {
        if (err instanceof Error && err.message.length < 0) return;
      }
    }
    if (didMutate) rebuildHistoryStackFromStrings(stack, fullStrings);
  }
  enforceTabHistoryByteBudget(tabId);
}

const HTML_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function readHtmlTagEndOffset(html: string, openIdx: number): number {
  if (html.slice(openIdx, openIdx + 4) === "<!--") {
    const closeComment = html.indexOf("-->", openIdx + 4);
    return closeComment >= 0 ? closeComment + 3 : html.length;
  }
  let quoteChar = "";
  for (let i = openIdx + 1; i < html.length; i += 1) {
    const ch = html[i]!;
    if (quoteChar) {
      if (ch === quoteChar) quoteChar = "";
      continue;
    }
    if (ch === '"' || ch === "'") quoteChar = ch;
    else if (ch === ">") return i + 1;
  }
  return -1;
}

export function splitTopLevelHtmlBlocks(html: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let chunkStart = 0;
  let cursor = 0;
  while (cursor < html.length) {
    const ltPos = html.indexOf("<", cursor);
    if (ltPos < 0) break;
    if (html.slice(ltPos, ltPos + 4) === "<!--") {
      cursor = readHtmlTagEndOffset(html, ltPos);
      continue;
    }
    const tagMatch = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b/.exec(html.slice(ltPos, ltPos + 64));
    const endPos = tagMatch ? readHtmlTagEndOffset(html, ltPos) : -1;
    if (!tagMatch || endPos < 0) {
      cursor = ltPos + 1;
      continue;
    }
    if (depth === 0 && chunkStart < ltPos) {
      const leadText = html.slice(chunkStart, ltPos);
      if (leadText.trim()) blocks.push(leadText);
      chunkStart = ltPos;
    }
    const fullTag = html.slice(ltPos, endPos);
    const isClose = fullTag.startsWith("</");
    const isSelfClose = !isClose && (fullTag.endsWith("/>") || HTML_VOID_TAGS.has(tagMatch[1]!.toLowerCase()));
    if (!isClose && !isSelfClose) depth += 1;
    else if (isClose && depth > 0) depth -= 1;
    cursor = endPos;
    if (depth === 0) {
      blocks.push(html.slice(chunkStart, endPos));
      chunkStart = endPos;
    }
  }
  if (chunkStart < html.length) {
    const tail = html.slice(chunkStart);
    if (tail.trim()) blocks.push(tail);
  }
  return blocks;
}

function buildMultisetCounts(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

function solveMidLcsPairs(midLeft: readonly string[], midRight: readonly string[], offsetL: number, offsetR: number): Array<[number, number]> {
  const lenL = midLeft.length;
  const lenR = midRight.length;
  if (lenL === 0 || lenR === 0) return [];
  if (lenL * lenR > 250000) {
    const fallbackPairs: Array<[number, number]> = [];
    let rightCursor = 0;
    for (let i = 0; i < lenL && rightCursor < lenR; i += 1) {
      const foundAt = midRight.indexOf(midLeft[i]!, rightCursor);
      if (foundAt >= 0) {
        fallbackPairs.push([offsetL + i, offsetR + foundAt]);
        rightCursor = foundAt + 1;
      }
    }
    return fallbackPairs;
  }
  const stride = lenR + 1;
  const dp = new Uint16Array((lenL + 1) * stride);
  for (let i = lenL - 1; i >= 0; i -= 1) {
    for (let j = lenR - 1; j >= 0; j -= 1) {
      dp[i * stride + j] =
        midLeft[i] === midRight[j]
          ? dp[(i + 1) * stride + (j + 1)]! + 1
          : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let idxL = 0;
  let idxR = 0;
  while (idxL < lenL && idxR < lenR) {
    if (midLeft[idxL] === midRight[idxR]) {
      pairs.push([offsetL + idxL, offsetR + idxR]);
      idxL += 1;
      idxR += 1;
    } else if (dp[(idxL + 1) * stride + idxR]! >= dp[idxL * stride + (idxR + 1)]!) {
      idxL += 1;
    } else {
      idxR += 1;
    }
  }
  return pairs;
}

function computeAnchorLcsPairs(leftKeys: readonly string[], rightKeys: readonly string[]): Array<[number, number]> {
  let prefixLen = 0;
  while (prefixLen < leftKeys.length && prefixLen < rightKeys.length && leftKeys[prefixLen] === rightKeys[prefixLen]) {
    prefixLen += 1;
  }
  let suffixLen = 0;
  while (
    leftKeys.length - 1 - suffixLen >= prefixLen &&
    rightKeys.length - 1 - suffixLen >= prefixLen &&
    leftKeys[leftKeys.length - 1 - suffixLen] === rightKeys[rightKeys.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < prefixLen; i += 1) pairs.push([i, i]);
  const midPairs = solveMidLcsPairs(
    leftKeys.slice(prefixLen, leftKeys.length - suffixLen),
    rightKeys.slice(prefixLen, rightKeys.length - suffixLen),
    prefixLen,
    prefixLen
  );
  pairs.push(...midPairs);
  for (let i = suffixLen - 1; i >= 0; i -= 1) {
    pairs.push([leftKeys.length - 1 - i, rightKeys.length - 1 - i]);
  }
  return pairs;
}

interface SequenceGapSlot<T> {
  removedKeys: string[];
  addedItems: T[];
}

function buildOrderedSequenceGapPlan<T>(
  prevItems: readonly T[],
  remItems: readonly T[],
  getKey: (item: T) => string
): { anchorKeys: string[]; anchorRemItems: T[]; slots: SequenceGapSlot<T>[] } {
  const prevKeys = prevItems.map(getKey);
  const remKeys = remItems.map(getKey);
  const lcsPairs = computeAnchorLcsPairs(prevKeys, remKeys);
  const anchorKeys: string[] = [];
  const anchorRemItems: T[] = [];
  const slots: SequenceGapSlot<T>[] = [];
  let prevCursor = 0;
  let remCursor = 0;
  for (const [prevIdx, remIdx] of lcsPairs) {
    slots.push({
      removedKeys: prevKeys.slice(prevCursor, prevIdx),
      addedItems: remItems.slice(remCursor, remIdx)
    });
    anchorKeys.push(prevKeys[prevIdx]!);
    anchorRemItems.push(remItems[remIdx]!);
    prevCursor = prevIdx + 1;
    remCursor = remIdx + 1;
  }
  slots.push({
    removedKeys: prevKeys.slice(prevCursor),
    addedItems: remItems.slice(remCursor)
  });
  return { anchorKeys, anchorRemItems, slots };
}

function mergeAlignedGapSegment<T>(
  histSeg: readonly T[],
  segSlots: readonly SequenceGapSlot<T>[],
  getKey: (item: T) => string,
  mapAddedItem: (remItem: T) => T,
  mapKeptHistItem: (histItem: T) => T,
  out: T[]
): void {
  const delBySlot = segSlots.map((slot) => buildMultisetCounts(slot.removedKeys));
  const emittedSlots = new Array<boolean>(segSlots.length).fill(false);
  const emitUpToSlot = (maxSlotIdx: number): void => {
    for (let i = 0; i <= maxSlotIdx; i += 1) {
      if (emittedSlots[i]) continue;
      emittedSlots[i] = true;
      for (const addItem of segSlots[i]!.addedItems) out.push(mapAddedItem(addItem));
    }
  };
  for (const histItem of histSeg) {
    const itemKey = getKey(histItem);
    const matchedSlotIdx = delBySlot.findIndex((counts) => (counts.get(itemKey) ?? 0) > 0);
    if (matchedSlotIdx >= 0) {
      const slotMap = delBySlot[matchedSlotIdx]!;
      slotMap.set(itemKey, (slotMap.get(itemKey) ?? 1) - 1);
      emitUpToSlot(matchedSlotIdx);
      continue;
    }
    out.push(mapKeptHistItem(histItem));
  }
  emitUpToSlot(segSlots.length - 1);
}

function applySequenceGapPlanToHistory<T>(
  histItems: readonly T[],
  plan: { anchorKeys: string[]; anchorRemItems: T[]; slots: SequenceGapSlot<T>[] },
  getKey: (item: T) => string,
  mapAddedItem: (remItem: T) => T,
  mergeMatchedAnchor: (histItem: T, remAnchor: T) => T
): T[] {
  const histKeys = histItems.map(getKey);
  const histAnchorPairs = computeAnchorLcsPairs(plan.anchorKeys, histKeys);
  const remAnchorByKey = new Map<string, T>();
  plan.anchorKeys.forEach((keyVal, idx) => remAnchorByKey.set(keyVal, plan.anchorRemItems[idx]!));
  const out: T[] = [];
  let prevAnchorIdx = -1;
  let prevHistIdx = -1;
  for (const [anchorIdx, histIdx] of histAnchorPairs) {
    mergeAlignedGapSegment(
      histItems.slice(prevHistIdx + 1, histIdx),
      plan.slots.slice(prevAnchorIdx + 1, anchorIdx + 1),
      getKey,
      mapAddedItem,
      (keptHist) => {
        const maybeRem = remAnchorByKey.get(getKey(keptHist));
        return maybeRem ? mergeMatchedAnchor(keptHist, maybeRem) : keptHist;
      },
      out
    );
    out.push(mergeMatchedAnchor(histItems[histIdx]!, plan.anchorRemItems[anchorIdx]!));
    prevAnchorIdx = anchorIdx;
    prevHistIdx = histIdx;
  }
  mergeAlignedGapSegment(
    histItems.slice(prevHistIdx + 1),
    plan.slots.slice(prevAnchorIdx + 1),
    getKey,
    mapAddedItem,
    (keptHist) => {
      const maybeRem = remAnchorByKey.get(getKey(keptHist));
      return maybeRem ? mergeMatchedAnchor(keptHist, maybeRem) : keptHist;
    },
    out
  );
  return out;
}

export function patchTabHistoryForRemoteWriterHtml(
  tabId: string,
  prevLocalHtml: string,
  remoteHtml: string
): void {
  if (!tabId || prevLocalHtml === remoteHtml) return;
  const prevBlocks = splitTopLevelHtmlBlocks(prevLocalHtml);
  const remBlocks = splitTopLevelHtmlBlocks(remoteHtml);
  const gapPlan = buildOrderedSequenceGapPlan(prevBlocks, remBlocks, (blk) => blk);
  const hasDelta = gapPlan.slots.some((slot) => slot.removedKeys.length > 0 || slot.addedItems.length > 0);
  mutateHistoryStacksInPlace(tabId, (parsed) => {
    const curHist = parsed.writerHtml ?? "";
    if (curHist === remoteHtml) return false;
    if (curHist === prevLocalHtml) {
      parsed.writerHtml = remoteHtml;
      return true;
    }
    if (!hasDelta) return false;
    const histBlocks = splitTopLevelHtmlBlocks(curHist);
    const mergedBlocks = applySequenceGapPlanToHistory(
      histBlocks,
      gapPlan,
      (blk) => blk,
      (remBlk) => remBlk,
      (histBlk) => histBlk
    );
    const merged = mergedBlocks.join("");
    if (merged === curHist) return false;
    parsed.writerHtml = merged;
    return true;
  });
}

function reconcileStageLayersForRemoteHistory(
  histLayers: readonly WppStageLayer[] | undefined,
  prevLayers: readonly WppStageLayer[] | undefined,
  remLayers: readonly WppStageLayer[] | undefined
): WppStageLayer[] | undefined {
  const prevById = new Map((prevLayers ?? []).map((ly) => [ly.layerId, JSON.stringify(ly)]));
  const histById = new Map((histLayers ?? []).map((ly) => [ly.layerId, ly]));
  const gapPlan = buildOrderedSequenceGapPlan(prevLayers ?? [], remLayers ?? [], (ly) => ly.layerId);
  const resolveLayer = (histLy: WppStageLayer | undefined, remLy: WppStageLayer): WppStageLayer => {
    const prevSer = prevById.get(remLy.layerId);
    if (!histLy || prevSer === undefined || JSON.stringify(remLy) !== prevSer) {
      return JSON.parse(JSON.stringify(remLy)) as WppStageLayer;
    }
    return histLy;
  };
  const nextLayers = applySequenceGapPlanToHistory(
    histLayers ?? [],
    gapPlan,
    (ly) => ly.layerId,
    (remLy) => resolveLayer(histById.get(remLy.layerId), remLy),
    (histLy, remLy) => resolveLayer(histLy, remLy)
  );
  return nextLayers.length > 0 ? nextLayers : undefined;
}

function reconcileSingleWppSlideWithRemoteDelta(
  localHist: WppSlideData,
  prevSlide: WppSlideData,
  remSlide: WppSlideData
): WppSlideData {
  const merged = JSON.parse(JSON.stringify(localHist)) as WppSlideData;
  const scalarKeys = Object.keys({ ...prevSlide, ...remSlide }) as Array<keyof WppSlideData>;
  for (const key of scalarKeys) {
    if (key === "stageLayers" || key === "slideId") continue;
    if (JSON.stringify(prevSlide[key]) !== JSON.stringify(remSlide[key])) {
      const clonedVal = remSlide[key] !== undefined ? (JSON.parse(JSON.stringify(remSlide[key])) as never) : undefined;
      (merged as unknown as Record<string, unknown>)[key] = clonedVal;
    }
  }
  if (JSON.stringify(prevSlide.stageLayers ?? []) !== JSON.stringify(remSlide.stageLayers ?? [])) {
    merged.stageLayers = reconcileStageLayersForRemoteHistory(localHist.stageLayers, prevSlide.stageLayers, remSlide.stageLayers);
  }
  return merged;
}

export function patchTabHistoryForRemoteWppSlides(
  tabId: string,
  prevSlides: readonly WppSlideData[] | undefined,
  remoteSlides: readonly WppSlideData[],
  masterJson?: string
): void {
  if (!tabId) return;
  const prevById = new Map<string, WppSlideData>((prevSlides ?? []).map((sld) => [sld.slideId, sld]));
  const gapPlan = buildOrderedSequenceGapPlan(prevSlides ?? [], remoteSlides, (sld) => sld.slideId);
  const mergeSlide = (histSlide: WppSlideData | undefined, remSlide: WppSlideData): WppSlideData => {
    const prevSlide = prevById.get(remSlide.slideId);
    if (!histSlide || !prevSlide) return JSON.parse(JSON.stringify(remSlide)) as WppSlideData;
    if (JSON.stringify(prevSlide) === JSON.stringify(remSlide)) return histSlide;
    return reconcileSingleWppSlideWithRemoteDelta(histSlide, prevSlide, remSlide);
  };
  mutateHistoryStacksInPlace(tabId, (parsed) => {
    if (!parsed.wppSlides) return false;
    const beforeSer = JSON.stringify(parsed.wppSlides);
    const histById = new Map(parsed.wppSlides.map((sld) => [sld.slideId, sld]));
    const nextDeck = applySequenceGapPlanToHistory(
      parsed.wppSlides,
      gapPlan,
      (sld) => sld.slideId,
      (remSlide) => mergeSlide(histById.get(remSlide.slideId), remSlide),
      (histSlide, remSlide) => mergeSlide(histSlide, remSlide)
    );
    let changed = JSON.stringify(nextDeck) !== beforeSer;
    if (changed) parsed.wppSlides = nextDeck;
    if (masterJson !== undefined && parsed.wppMasterJson !== masterJson) {
      parsed.wppMasterJson = masterJson;
      changed = true;
    }
    return changed;
  });
}

function reconcilePageStrokesWithRemoteDelta(
  histStrokes: readonly unknown[],
  prevStrokes: readonly unknown[],
  remStrokes: readonly unknown[]
): { nextStrokes: unknown[]; didChange: boolean } {
  const prevCounts = buildMultisetCounts(prevStrokes.map((st) => JSON.stringify(st)));
  const remSers = remStrokes.map((st) => JSON.stringify(st));
  const remCounts = buildMultisetCounts(remSers);
  const removedCounts = new Map<string, number>();
  for (const [sig, pCnt] of prevCounts.entries()) {
    if (pCnt > (remCounts.get(sig) ?? 0)) removedCounts.set(sig, pCnt - (remCounts.get(sig) ?? 0));
  }
  const addedSigs: string[] = [];
  const addedTracker = new Map(prevCounts);
  for (const sig of remSers) {
    const avail = addedTracker.get(sig) ?? 0;
    if (avail > 0) addedTracker.set(sig, avail - 1);
    else addedSigs.push(sig);
  }
  if (removedCounts.size === 0 && addedSigs.length === 0) {
    return { nextStrokes: [...histStrokes], didChange: false };
  }
  const out: unknown[] = [];
  const delRemain = new Map(removedCounts);
  const histCounts = new Map<string, number>();
  for (const hSt of histStrokes) {
    const sig = JSON.stringify(hSt);
    const toDrop = delRemain.get(sig) ?? 0;
    if (toDrop > 0) {
      delRemain.set(sig, toDrop - 1);
      continue;
    }
    out.push(hSt);
    histCounts.set(sig, (histCounts.get(sig) ?? 0) + 1);
  }
  for (const addSig of addedSigs) {
    const targetCnt = remCounts.get(addSig) ?? 1;
    const curCnt = histCounts.get(addSig) ?? 0;
    if (curCnt < targetCnt) {
      out.push(JSON.parse(addSig) as unknown);
      histCounts.set(addSig, curCnt + 1);
    }
  }
  return { nextStrokes: out, didChange: JSON.stringify(out) !== JSON.stringify(histStrokes) };
}

export function patchTabHistoryForRemotePdfStrokes(
  tabId: string,
  prevStrokesByPage: ReadonlyArray<readonly unknown[]>,
  remoteStrokesByPage: ReadonlyArray<readonly unknown[]>
): void {
  if (!tabId) return;
  mutateHistoryStacksInPlace(tabId, (parsed) => {
    if (!parsed.pdfState?.pagesJson) return false;
    const pages = JSON.parse(parsed.pdfState.pagesJson) as Array<{ strokes?: unknown[] }>;
    let changed = false;
    pages.forEach((pg, pageIdx) => {
      const remList = remoteStrokesByPage[pageIdx];
      if (!Array.isArray(remList)) return;
      const prevList = prevStrokesByPage[pageIdx] ?? [];
      if (JSON.stringify(prevList) === JSON.stringify(remList)) return;
      const reconciled = reconcilePageStrokesWithRemoteDelta(pg.strokes ?? [], prevList, remList);
      if (reconciled.didChange) {
        pg.strokes = reconciled.nextStrokes;
        changed = true;
      }
    });
    if (changed) parsed.pdfState.pagesJson = JSON.stringify(pages);
    return changed;
  });
}

function openWorkspaceIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error(t("writer.codec.idbUnsupported")));
      return;
    }
    const req = indexedDB.open(IDB_DATABASE_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        db.createObjectStore(IDB_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(
        new Error(
          t("writer.codec.idbOpenFailed", {
            name: IDB_DATABASE_NAME,
            detail: req.error?.message ?? t("writer.codec.idbUnknownError")
          })
        )
      );
  });
}

function extractErrorDiagnosticFields(rawErr: unknown): { name: string; message: string; code: number } {
  if (!rawErr || typeof rawErr !== "object") {
    return { name: "", message: String(rawErr ?? ""), code: 0 };
  }
  const errRecord = rawErr as { name?: unknown; message?: unknown; code?: unknown };
  return {
    name: typeof errRecord.name === "string" ? errRecord.name : "",
    message: typeof errRecord.message === "string" ? errRecord.message : "",
    code: typeof errRecord.code === "number" ? errRecord.code : 0
  };
}

export function isQuotaExceededPersistenceError(rawErr: unknown): boolean {
  const primary = extractErrorDiagnosticFields(rawErr);
  const causeVal = rawErr && typeof rawErr === "object" ? (rawErr as { cause?: unknown }).cause : undefined;
  const nested = extractErrorDiagnosticFields(causeVal);
  for (const info of [primary, nested]) {
    if (info.name === "QuotaExceededError" || info.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
    if (info.code === 22 || info.code === 1014) return true;
    const lowerMsg = info.message.toLowerCase();
    if (
      lowerMsg.includes("quotaexceeded") ||
      lowerMsg.includes("quota exceeded") ||
      lowerMsg.includes("storage quota")
    ) {
      return true;
    }
  }
  return false;
}

function stripHeavyHfMediaBundles(
  rawBundles: DocxHeaderFooterData["rawHeaderParts"]
): DocxHeaderFooterData["rawHeaderParts"] {
  if (!rawBundles || typeof rawBundles !== "object") return rawBundles;
  const slimBundles: NonNullable<DocxHeaderFooterData["rawHeaderParts"]> = {};
  for (const [partName, bundle] of Object.entries(rawBundles)) {
    if (!bundle) continue;
    slimBundles[partName] = { ...bundle, mediaEntries: [] };
  }
  return slimBundles;
}

function buildSlimmedTabRecordForQuota(tabId: string, record: PerTabDocumentRecord): PerTabDocumentRecord {
  if (record.rawPdfBytes) {
    const cachedBytes = coerceUnknownToUint8Array(record.rawPdfBytes);
    if (cachedBytes) rawPdfBytesCacheByTab.set(tabId, cachedBytes);
  }
  const slimRecord: PerTabDocumentRecord = { ...record, rawPdfBytes: undefined };
  if (!record.writerSetup) return slimRecord;
  const slimSetup: DocxImportedDocument = {
    ...record.writerSetup,
    embeddings: undefined,
    signatureFiles: undefined
  };
  if (slimSetup.headerFooter) {
    slimSetup.headerFooter = {
      ...slimSetup.headerFooter,
      rawHeaderParts: stripHeavyHfMediaBundles(slimSetup.headerFooter.rawHeaderParts),
      rawFooterParts: stripHeavyHfMediaBundles(slimSetup.headerFooter.rawFooterParts)
    };
  }
  slimRecord.writerSetup = slimSetup;
  return slimRecord;
}

export function buildSlimmedWorkspacePayloadForQuotaFallback(
  payload: PersistedWorkspacePayload
): PersistedWorkspacePayload {
  const slimRecordsByTab: Record<string, PerTabDocumentRecord> = {};
  for (const [tabId, tabRec] of Object.entries(payload.recordsByTabId ?? {})) {
    if (!tabRec) continue;
    slimRecordsByTab[tabId] = buildSlimmedTabRecordForQuota(tabId, tabRec);
  }
  return {
    ...payload,
    recordsByTabId: slimRecordsByTab
  };
}

function wrapIdbWriteTransactionError(rawErr: unknown): Error {
  const detailText =
    rawErr && typeof rawErr === "object" && typeof (rawErr as { message?: unknown }).message === "string"
      ? (rawErr as { message: string }).message
      : t("writer.codec.idbTxAborted");
  const wrapped = new Error(
    t("writer.codec.idbWriteFailed", {
      key: IDB_PRIMARY_KEY,
      detail: detailText || t("writer.codec.idbTxAborted")
    })
  );
  if (isQuotaExceededPersistenceError(rawErr)) {
    wrapped.name = "QuotaExceededError";
  }
  (wrapped as Error & { cause?: unknown }).cause = rawErr;
  return wrapped;
}

function writeWorkspacePayloadToIdbOnce(db: IDBDatabase, payload: PersistedWorkspacePayload): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let isSettled = false;
    const settleReject = (reason: unknown): void => {
      if (isSettled) return;
      isSettled = true;
      reject(wrapIdbWriteTransactionError(reason));
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(IDB_STORE_NAME, "readwrite");
    } catch (txErr: unknown) {
      settleReject(txErr);
      return;
    }
    tx.oncomplete = () => {
      if (isSettled) return;
      isSettled = true;
      resolve();
    };
    tx.onerror = () => settleReject(tx.error);
    tx.onabort = () => settleReject(tx.error);
    try {
      const store = tx.objectStore(IDB_STORE_NAME);
      if (typeof store.get === "function") {
        const readReq = store.get(IDB_PRIMARY_KEY);
        readReq.onsuccess = () => {
          const existing = readReq.result as PersistedWorkspacePayload | undefined;
          store.put(mergeConcurrentWindowTabsIntoPayload(existing, payload), IDB_PRIMARY_KEY);
        };
        readReq.onerror = () => store.put(payload, IDB_PRIMARY_KEY);
      } else {
        store.put(payload, IDB_PRIMARY_KEY);
      }
    } catch (putErr: unknown) {
      settleReject(putErr);
    }
  });
}

const IDB_SYNC_CHANNEL_NAME = "wo-idb-workspace-sync";

function mergeConcurrentWindowTabsIntoPayload(
  existing: PersistedWorkspacePayload | undefined,
  incoming: PersistedWorkspacePayload
): PersistedWorkspacePayload {
  const existingMs = existing?.savedAtIso ? Date.parse(existing.savedAtIso) : 0;
  const incomingMs = incoming.savedAtIso ? Date.parse(incoming.savedAtIso) : 0;
  if (!existing || existingMs <= incomingMs || !existing.recordsByTabId) return incoming;
  const incomingTabIds = new Set(incoming.docTabs.map((tab) => tab.tabId));
  const preservedTabs = existing.docTabs.filter((tab) => !incomingTabIds.has(tab.tabId));
  if (preservedTabs.length === 0) return incoming;
  const mergedRecords: Record<string, PerTabDocumentRecord> = { ...incoming.recordsByTabId };
  for (const tab of preservedTabs) {
    const rec = existing.recordsByTabId[tab.tabId];
    if (rec) mergedRecords[tab.tabId] = rec;
  }
  return {
    ...incoming,
    docTabs: [...incoming.docTabs, ...preservedTabs],
    recordsByTabId: mergedRecords,
    savedAtIso: new Date(Math.max(incomingMs, existingMs) + 1).toISOString()
  };
}

function broadcastWorkspaceSavedTimestamp(savedAtIso: string): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(IDB_SYNC_CHANNEL_NAME);
    channel.postMessage({ type: "workspace_saved", savedAtIso });
    channel.close();
  } catch (bcErr: unknown) {
    void bcErr;
  }
}

export async function saveWorkspaceToIndexedDb(payload: PersistedWorkspacePayload): Promise<void> {
  const db = await openWorkspaceIndexedDb();
  try {
    try {
      await writeWorkspacePayloadToIdbOnce(db, payload);
    } catch (firstErr: unknown) {
      if (!isQuotaExceededPersistenceError(firstErr)) {
        throw firstErr;
      }
      const slimmedPayload = buildSlimmedWorkspacePayloadForQuotaFallback(payload);
      await writeWorkspacePayloadToIdbOnce(db, slimmedPayload);
    }
    broadcastWorkspaceSavedTimestamp(payload.savedAtIso);
  } finally {
    db.close();
  }
}

export async function loadWorkspaceFromIndexedDb(): Promise<PersistedWorkspacePayload | null> {
  const db = await openWorkspaceIndexedDb();
  try {
    return await new Promise<PersistedWorkspacePayload | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, "readonly");
      const store = tx.objectStore(IDB_STORE_NAME);
      const getReq = store.get(IDB_PRIMARY_KEY);
      getReq.onsuccess = () => {
        const result = getReq.result as PersistedWorkspacePayload | undefined;
        if (result?.recordsByTabId && typeof result.recordsByTabId === "object") {
          for (const tabKey of Object.keys(result.recordsByTabId)) {
            const rec = result.recordsByTabId[tabKey];
            if (rec) result.recordsByTabId[tabKey] = normalizeHydratedTabRecord(rec);
          }
        }
        resolve(result ?? null);
      };
      getReq.onerror = () =>
        reject(
          new Error(
            t("writer.codec.idbReadFailed", {
              key: IDB_PRIMARY_KEY,
              detail: getReq.error?.message ?? t("writer.codec.idbReadAborted")
            })
          )
        );
    });
  } finally {
    db.close();
  }
}
