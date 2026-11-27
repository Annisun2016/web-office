import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { compareChineseStringsByMode } from "./WoWordToolsAndChineseEngine";
import { getSelectedBlockElements, peekWriterRange } from "./WriterSelectionEngine";

export type SortKeyType = "pinyin" | "stroke" | "number" | "date";
export type SortDirection = "asc" | "desc";
export type SortSeparatorKind = "tab" | "comma" | "other";

export interface SortKeySpec {
  fieldIndex: number;
  type: SortKeyType;
  direction: SortDirection;
}

export interface SortDialogOptions {
  keys: [SortKeySpec, SortKeySpec, SortKeySpec];
  hasHeaderRow: boolean;
  separatorKind: SortSeparatorKind;
  customSeparator: string;
  isSortColumnOnly: boolean;
  isCaseSensitive: boolean;
  sortLocale: string;
}

export interface SortContextInfo {
  kind: "table" | "blocks";
  tableEl: HTMLTableElement | null;
  targetColumnIndex: number;
  blocks: HTMLElement[];
  fieldCount: number;
  defaultHasHeader: boolean;
  headerSampleFields: string[];
}

export function createDefaultSortOptions(defaultHasHeader = false): SortDialogOptions {
  return {
    keys: [
      { fieldIndex: 0, type: "pinyin", direction: "asc" },
      { fieldIndex: -1, type: "pinyin", direction: "asc" },
      { fieldIndex: -1, type: "pinyin", direction: "asc" }
    ],
    hasHeaderRow: defaultHasHeader,
    separatorKind: "tab",
    customSeparator: "-",
    isSortColumnOnly: false,
    isCaseSensitive: false,
    sortLocale: "zh-CN"
  };
}

export function splitRowIntoFields(rawText: string, sepKind: SortSeparatorKind, customSep: string): string[] {
  const clean = rawText.replace(/\r?\n/g, " ").trim();
  if (!clean) return [""];
  const sep = sepKind === "comma" ? "," : sepKind === "other" ? (customSep || " ") : "\t";
  return clean.split(sep).map((part) => part.trim());
}

export function parseSortableNumber(rawText: string): number {
  const match = rawText.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!match) return Number.NaN;
  const num = Number.parseFloat(match[0]);
  return Number.isFinite(num) ? num : Number.NaN;
}

export function parseSortableDate(rawText: string): number {
  const clean = rawText.trim();
  if (!clean) return Number.NaN;
  const cnDate = clean.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (cnDate) {
    return Date.UTC(Number(cnDate[1]), Number(cnDate[2]) - 1, Number(cnDate[3]));
  }
  const isoLike = clean.match(/(\d{4})[./-](\d{1,2})[./-](\d{1,2})/);
  if (isoLike) {
    return Date.UTC(Number(isoLike[1]), Number(isoLike[2]) - 1, Number(isoLike[3]));
  }
  const parsed = Date.parse(clean);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function compareTextValues(leftVal: string, rightVal: string, type: SortKeyType, opts: Pick<SortDialogOptions, "isCaseSensitive" | "sortLocale">): number {
  const baseLoc = opts.sortLocale || "zh-CN";
  if (type === "stroke" && baseLoc.startsWith("zh")) {
    const strokeCmp = compareChineseStringsByMode(leftVal, rightVal, "stroke", true);
    if (strokeCmp !== 0) return strokeCmp;
  }
  const collator = new Intl.Collator(baseLoc, {
    sensitivity: opts.isCaseSensitive ? "variant" : "base",
    numeric: true
  });
  const cmp = collator.compare(leftVal, rightVal);
  if (cmp !== 0) return cmp;
  if (opts.isCaseSensitive && leftVal !== rightVal) return leftVal < rightVal ? -1 : 1;
  return 0;
}

export function compareSortValues(
  leftVal: string,
  rightVal: string,
  spec: SortKeySpec,
  opts: Pick<SortDialogOptions, "isCaseSensitive" | "sortLocale">
): number {
  let result = 0;
  if (spec.type === "number") {
    const leftNum = parseSortableNumber(leftVal);
    const rightNum = parseSortableNumber(rightVal);
    if (Number.isNaN(leftNum) && Number.isNaN(rightNum)) result = leftVal.localeCompare(rightVal);
    else if (Number.isNaN(leftNum)) result = 1;
    else if (Number.isNaN(rightNum)) result = -1;
    else result = leftNum - rightNum;
  } else if (spec.type === "date") {
    const leftDate = parseSortableDate(leftVal);
    const rightDate = parseSortableDate(rightVal);
    if (Number.isNaN(leftDate) && Number.isNaN(rightDate)) result = leftVal.localeCompare(rightVal);
    else if (Number.isNaN(leftDate)) result = 1;
    else if (Number.isNaN(rightDate)) result = -1;
    else result = leftDate - rightDate;
  } else {
    result = compareTextValues(leftVal, rightVal, spec.type, opts);
  }
  return spec.direction === "desc" ? -result : result;
}

export function sortRowsByMultiKeys<T>(
  rows: readonly T[],
  getFields: (row: T) => string[],
  opts: SortDialogOptions
): T[] {
  if (rows.length <= 1) return [...rows];
  const header = opts.hasHeaderRow ? [rows[0]] : [];
  const body = opts.hasHeaderRow ? rows.slice(1) : [...rows];
  const activeKeys = opts.keys.filter((key) => key.fieldIndex >= 0);
  if (activeKeys.length === 0) return [...rows];

  const indexed = body.map((row, idx) => ({ row, fields: getFields(row), idx }));
  indexed.sort((leftItem, rightItem) => {
    for (const keySpec of activeKeys) {
      const leftField = leftItem.fields[keySpec.fieldIndex] ?? "";
      const rightField = rightItem.fields[keySpec.fieldIndex] ?? "";
      const cmp = compareSortValues(leftField, rightField, keySpec, opts);
      if (cmp !== 0) return cmp;
    }
    return leftItem.idx - rightItem.idx;
  });
  return [...header, ...indexed.map((item) => item.row)];
}

export function inspectSortContext(pageEl: HTMLElement): SortContextInfo {
  const range = peekWriterRange(pageEl);
  const startEl = range
    ? (range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement)
    : null;
  const activeCell = startEl?.closest<HTMLTableCellElement>("td, th");
  const tableEl = activeCell?.closest("table") ?? null;
  if (tableEl && pageEl.contains(tableEl)) {
    const rows = Array.from(tableEl.rows);
    const firstCells = rows[0] ? Array.from(rows[0].cells) : [];
    return {
      kind: "table",
      tableEl,
      targetColumnIndex: activeCell?.cellIndex ?? 0,
      blocks: [],
      fieldCount: Math.max(1, firstCells.length),
      defaultHasHeader: Boolean(tableEl.querySelector("thead, th")),
      headerSampleFields: firstCells.map((cell) => (cell.textContent ?? "").trim())
    };
  }
  const selected = getSelectedBlockElements(pageEl).filter((blk) => blk !== pageEl && !blk.closest("table"));
  let blocks = selected;
  if (blocks.length < 2) {
    const listParent = selected[0]?.closest("ul, ol");
    if (listParent) blocks = Array.from(listParent.querySelectorAll<HTMLElement>(":scope > li"));
    else blocks = Array.from(pageEl.children).filter((child): child is HTMLElement => child instanceof HTMLElement && /^(P|H[1-6]|BLOCKQUOTE)$/i.test(child.tagName));
  }
  const sampleFields = blocks[0] ? splitRowIntoFields(blocks[0].textContent ?? "", "tab", "-") : [];
  return {
    kind: "blocks",
    tableEl: null,
    targetColumnIndex: 0,
    blocks,
    fieldCount: Math.max(1, sampleFields.length),
    defaultHasHeader: false,
    headerSampleFields: sampleFields
  };
}

function reorderTableElement(tableEl: HTMLTableElement, targetColIdx: number, opts: SortDialogOptions): number {
  const allRows = Array.from(tableEl.rows);
  if (allRows.length < 2) return 0;
  if (opts.isSortColumnOnly) {
    const startIdx = opts.hasHeaderRow ? 1 : 0;
    const bodyCells = allRows.slice(startIdx).map((rowEl) => rowEl.cells[targetColIdx]).filter((cell): cell is HTMLTableCellElement => Boolean(cell));
    const sortedValues = sortRowsByMultiKeys(bodyCells.map((cell) => cell.innerHTML), (htmlStr) => [htmlStr.replace(/<[^>]+>/g, "").trim()], { ...opts, hasHeaderRow: false });
    bodyCells.forEach((cell, idx) => { cell.innerHTML = sortedValues[idx]; });
    return bodyCells.length;
  }
  const sortedRows = sortRowsByMultiKeys(allRows, (rowEl) => Array.from(rowEl.cells).map((cell) => (cell.textContent ?? "").trim()), opts);
  const startMoveIdx = opts.hasHeaderRow ? 1 : 0;
  const bodyParent = allRows[startMoveIdx]?.parentElement;
  if (bodyParent) sortedRows.slice(startMoveIdx).forEach((rowEl) => bodyParent.appendChild(rowEl));
  return sortedRows.length - startMoveIdx;
}

function reorderBlockElements(blocks: HTMLElement[], opts: SortDialogOptions): number {
  if (blocks.length < 2) return 0;
  const sorted = sortRowsByMultiKeys(
    blocks,
    (blk) => splitRowIntoFields(blk.textContent ?? "", opts.separatorKind, opts.customSeparator),
    opts
  );
  const anchorNode = blocks[0];
  const parent = anchorNode.parentElement;
  if (!parent) return 0;
  const marker = document.createComment("wo-sort-anchor");
  parent.insertBefore(marker, anchorNode);
  sorted.forEach((blk) => parent.insertBefore(blk, marker));
  marker.remove();
  return opts.hasHeaderRow ? sorted.length - 1 : sorted.length;
}

export function applySortOptionsToPage(ctx: SortContextInfo, opts: SortDialogOptions): boolean {
  const count = ctx.kind === "table" && ctx.tableEl
    ? reorderTableElement(ctx.tableEl, ctx.targetColumnIndex, opts)
    : reorderBlockElements(ctx.blocks, opts);
  if (count < 2) {
    showCommandExecutionToast(t("writer.sortDialog.nothingToSortToast"));
    return false;
  }
  showCommandExecutionToast(t("writer.sortDialog.sortedToast", { count }));
  return true;
}
