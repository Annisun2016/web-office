import {
  DEFAULT_PAGE_NUMBERING,
  formatPageNumber,
  mapOoxmlPageNumFmtToStyleId,
  resolveAlignForPage,
  resolveFrameTextForPage,
  resolvePageFieldText,
  resolveZoneTemplateForPage,
  type PageNumberFrame,
  type PageNumberingState
} from "../PageNumberFormat";
import type { LineNumberingState } from "../LineNumbering";
import { getColumnLeftTw, getColumnWidthTw } from "./TypoColumns";
import { collectDirectTableRows } from "./TypoDomModelExtractor";
import { applyCellVerticalAlignmentStyles } from "./TypoTableCellVerticalAlign";
import { paintTypoLineNumbers } from "./TypoLineNumberPainter";
import type { TypoJustification, TypoParagraph, TypoParagraphProps, TypoTableSlice } from "./TypoModel";
import {
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  getBodyWidthTw,
  resolveSectionMarginsForPage
} from "./TypoNormalDotmBaseline";
import { resolveEnvForOrientation, type TypoPage, type TypoPageItem } from "./TypoPaginator";
import { layoutTypoParagraph, type TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { paintTypoLineAt, paintTypoListMarker, paintTypoParagraph } from "./TypoParagraphPainter";
import {
  getFloatingZoneMeta,
  isRunPropsSectionPages,
  measureExactFootnotesReserveTw,
  type SubRowSliceSpec
} from "./TypoSectionAndFootnoteLayout";
import { twipsToCssPx } from "./TypoUnits";
import { isVerticalSectionDirection, paintVerticalPageBody } from "./TypoVerticalRenderer";
import {
  applyPaperSurfaceBackground,
  paintGenkoGrid,
  paintPageBorderFrame,
  paintPageBreakEditingMark,
  paintPageDrawingGrid,
  paintPageParagraphBoxes,
  paintPageWatermark,
  type TypoDrawingGridConfig,
  type TypoGenkoConfig,
  type TypoPageBorderConfig,
  type TypoWatermarkConfig
} from "./TypoSurfaceDecorations";

/**
 * 物理纸张绘制：每页独立的纸张、版心四角裁切线、页眉/页脚 (w:pgMar header=851 / footer=992)、逐页水印。
 * 假设 (Normal.dotm 未定义页眉页脚样式)：页眉页脚按 Word 简体中文内置样式取 小五 9pt、居中、不对齐网格，
 * 页眉下边框 0.75pt、距文字 1pt。
 */

export interface TypoPageDecorations {
  headerText: string;
  /** 支持 {PAGE} 与 {NUMPAGES} 占位符。 */
  footerTemplate: string;
  headerAlign?: "left" | "center" | "right";
  footerAlign?: "left" | "center" | "right";
  firstHeaderText?: string;
  firstFooterTemplate?: string;
  evenHeaderText?: string;
  evenFooterTemplate?: string;
  sectionHeaderByIdx?: Readonly<Record<number, string>>;
  sectionFooterByIdx?: Readonly<Record<number, string>>;
  headerBottomRule: boolean;
  watermarkText: string;
  /** 版心四角裁切线属于编辑标记：页面视图显示，打印预览与打印输出不显示。 */
  showCropMarks: boolean;
  /** 页码样式与编号；缺省为阿拉伯数字、从 1 开始、首页显示。 */
  pageNumbering?: PageNumberingState;
  /** 插入页码产生的页码行（页眉或页脚中单独一行）。 */
  pageNumberFrame?: PageNumberFrame | null;
  /** 行号设置；缺省或未启用时不显示。 */
  lineNumbering?: LineNumberingState;
  isFirstPageDifferent?: boolean;
  isOddEvenDifferent?: boolean;
  /** 是否绘制段落标记、空格、制表符等编辑标记。 */
  showFormattingMarks?: boolean;
  /** 纸张背景 CSS 与护眼模式标记。 */
  paperBackgroundCss?: string;
  isEyeCareMode?: boolean;
  /** 页面边框配置。 */
  pageBorder?: TypoPageBorderConfig;
  /** 结构化水印配置。 */
  watermarkConfig?: TypoWatermarkConfig;
  /** 稿纸网格设置。 */
  genkoConfig?: TypoGenkoConfig;
  /** 绘图参考网格设置。 */
  drawingGrid?: TypoDrawingGridConfig;
  /** 是否隐藏当页脚注分隔短横线。 */
  hideNoteSeparator?: boolean;
}

export interface ZoneLine {
  text: string;
  jc: TypoJustification;
}

export interface EffectivePageDisplayInfo {
  readonly sectionIndex: number;
  readonly isSectionFirst: boolean;
  readonly effectivePageNumber: number;
  readonly sectionTotalPages: number;
  readonly effectiveNumbering: PageNumberingState;
}

export function resolveEffectivePageDisplayInfo(
  page: TypoPage,
  totalPages: number,
  deco: TypoPageDecorations
): EffectivePageDisplayInfo {
  const sectionIndex = page.sectionIndex ?? 0;
  const isSectionFirst = page.index === 0 || Boolean(page.startedNewSection);
  const baseNum = deco.pageNumbering ?? DEFAULT_PAGE_NUMBERING;
  const fmtStyle = mapOoxmlPageNumFmtToStyleId(page.pageNumberFormat);
  const effectiveNumbering: PageNumberingState = fmtStyle !== undefined ? { ...baseNum, styleId: fmtStyle } : baseNum;
  const effectivePageNumber = page.hasExplicitSectionStart
    ? (page.pageNumberDisplay ?? 1)
    : baseNum.startAt !== null
      ? baseNum.startAt + page.index
      : (page.pageNumberDisplay ?? page.index + 1);
  return {
    sectionIndex,
    isSectionFirst,
    effectivePageNumber,
    sectionTotalPages: page.sectionTotalPages ?? totalPages,
    effectiveNumbering
  };
}

const HEADER_FOOTER_HALF_PT = 18;
const HEADER_RULE_GAP_TW = 20;
const HEADER_RULE_COLOR = "#000000";
const CROP_MARK_PX = 16;

function px(tw: number): string {
  return `${twipsToCssPx(tw)}px`;
}

function buildHeaderFooterParagraph(text: string, jc: TypoJustification = "center"): TypoParagraph {
  const props: TypoParagraphProps = { ...NORMAL_PARAGRAPH_PROPS, jc, snapToGrid: false };
  const runProps = { ...NORMAL_RUN_PROPS, fontSizeHalfPt: HEADER_FOOTER_HALF_PT };
  return { runs: text ? [{ text, props: runProps }] : [], props, markProps: runProps };
}

function appendCropMarks(pageEl: HTMLElement, env: TypoLayoutEnvironment, pageIndex = 0): void {
  const s = env.section;
  const m = resolveSectionMarginsForPage(s, pageIndex);
  const corners: Array<[string, number, number]> = [
    ["crop-tl", twipsToCssPx(m.leftTw) - CROP_MARK_PX, twipsToCssPx(m.topTw) - CROP_MARK_PX],
    ["crop-tr", twipsToCssPx(s.pageWidthTw - m.rightTw), twipsToCssPx(m.topTw) - CROP_MARK_PX],
    ["crop-bl", twipsToCssPx(m.leftTw) - CROP_MARK_PX, twipsToCssPx(s.pageHeightTw - m.bottomTw)],
    ["crop-br", twipsToCssPx(s.pageWidthTw - m.rightTw), twipsToCssPx(s.pageHeightTw - m.bottomTw)]
  ];
  for (const [cls, left, top] of corners) {
    const mark = document.createElement("div");
    mark.className = `wo-crop-mark ${cls}`;
    mark.style.left = `${left}px`;
    mark.style.top = `${top}px`;
    pageEl.appendChild(mark);
  }
}

/** 页眉页脚不分栏，按整个版心宽度排版。 */
function fullWidthEnv(env: TypoLayoutEnvironment): TypoLayoutEnvironment {
  return { ...env, columnWidthTw: getBodyWidthTw(env.section), columns: undefined };
}

/** 依次绘制若干行页眉页脚段落，返回总高度 (twips)。 */
function paintZoneLines(pageEl: HTMLElement, env: TypoLayoutEnvironment, lines: readonly ZoneLine[], topTw: number, pageIndex = 0): number {
  let cursorTw = topTw;
  const zoneEnv = fullWidthEnv(env);
  const leftTw = resolveSectionMarginsForPage(env.section, pageIndex).leftTw;
  for (const zoneLine of lines) {
    const para = buildHeaderFooterParagraph(zoneLine.text, zoneLine.jc);
    const layout = layoutTypoParagraph(para, zoneEnv);
    paintTypoParagraph(pageEl, layout, para, { leftPx: twipsToCssPx(leftTw), topPx: twipsToCssPx(cursorTw) }, env.measurer, env.settings.defaultTabStopTw);
    cursorTw += layout.linesHeightTw;
  }
  return cursorTw - topTw;
}

function measureZoneLines(env: TypoLayoutEnvironment, lines: readonly ZoneLine[]): number {
  const zoneEnv = fullWidthEnv(env);
  return lines.reduce((sumTw, zoneLine) => sumTw + layoutTypoParagraph(buildHeaderFooterParagraph(zoneLine.text, zoneLine.jc), zoneEnv).linesHeightTw, 0);
}

function buildFrameLine(
  zone: "header" | "footer",
  pageIndex: number,
  deco: TypoPageDecorations,
  info: EffectivePageDisplayInfo
): ZoneLine | null {
  const frame = deco.pageNumberFrame;
  if (!frame || frame.zone !== zone) return null;
  const text = resolveFrameTextForPage(pageIndex, info.effectiveNumbering, info.effectivePageNumber, info.isSectionFirst);
  return text ? { text, jc: resolveAlignForPage(frame.align, info.effectivePageNumber) } : null;
}

function selectActiveZoneTemplate(
  zone: "header" | "footer",
  pageIndex: number,
  deco: TypoPageDecorations,
  sectionIndex = 0,
  isSectionFirst = pageIndex === 0,
  effectivePageNumber = pageIndex + 1
): string | null {
  const secMap = (zone === "header" ? deco.sectionHeaderByIdx : deco.sectionFooterByIdx) as Record<string, string> | undefined;
  if (deco.isFirstPageDifferent && isSectionFirst) {
    for (let secCursor = sectionIndex; secCursor >= 1; secCursor -= 1) {
      if (secMap?.[`${secCursor}:first`] !== undefined) return secMap[`${secCursor}:first`] || null;
    }
    const firstTpl = zone === "header" ? (deco.firstHeaderText ?? "") : (deco.firstFooterTemplate ?? "");
    return firstTpl ? firstTpl : null;
  }
  if (deco.isOddEvenDifferent && effectivePageNumber % 2 === 0) {
    for (let secCursor = sectionIndex; secCursor >= 1; secCursor -= 1) {
      if (secMap?.[`${secCursor}:even`] !== undefined) return secMap[`${secCursor}:even`];
    }
    const evenTpl = zone === "header" ? deco.evenHeaderText : deco.evenFooterTemplate;
    if (evenTpl !== undefined) return evenTpl;
  }
  for (let secCursor = sectionIndex; secCursor >= 1; secCursor -= 1) {
    const secOverride = secMap?.[String(secCursor)];
    if (secOverride !== undefined) return secOverride;
  }
  return zone === "header" ? deco.headerText : deco.footerTemplate;
}

export function collectZoneLinesForPage(
  zone: "header" | "footer",
  pageIndex: number,
  totalPages: number,
  deco: TypoPageDecorations,
  info: EffectivePageDisplayInfo
): ZoneLine[] {
  const template = selectActiveZoneTemplate(zone, pageIndex, deco, info.sectionIndex, info.isSectionFirst, info.effectivePageNumber);
  const explicitAlign = zone === "header" ? deco.headerAlign : deco.footerAlign;
  const jc: "left" | "center" | "right" =
    explicitAlign ?? (deco.isOddEvenDifferent ? (info.effectivePageNumber % 2 === 1 ? "right" : "left") : "center");
  const text = template !== null
    ? resolveZoneTemplateForPage(
        template,
        pageIndex,
        totalPages,
        info.effectiveNumbering,
        info.effectivePageNumber,
        info.sectionTotalPages,
        info.isSectionFirst
      )
    : "";
  const textLine: ZoneLine | null = text ? { text, jc } : null;
  const frameLine = template === null && deco.isFirstPageDifferent && info.isSectionFirst && !info.effectiveNumbering.isFirstPageShown
    ? null
    : buildFrameLine(zone, pageIndex, deco, info);
  const ordered = zone === "header" ? [frameLine, textLine] : [textLine, frameLine];
  return ordered.filter((zoneLine): zoneLine is ZoneLine => zoneLine !== null);
}

function paintHeader(
  pageEl: HTMLElement,
  env: TypoLayoutEnvironment,
  deco: TypoPageDecorations,
  pageIndex: number,
  totalPages: number,
  info: EffectivePageDisplayInfo
): void {
  const lines = collectZoneLinesForPage("header", pageIndex, totalPages, deco, info);
  if (lines.length === 0) return;
  const sec = env.section;
  const leftTw = resolveSectionMarginsForPage(sec, pageIndex).leftTw;
  const heightTw = paintZoneLines(pageEl, env, lines, sec.headerTw, pageIndex);
  if (!deco.headerBottomRule) return;
  const rule = document.createElement("div");
  rule.className = "wo-typo-header-rule";
  rule.style.cssText = `position:absolute;left:${px(leftTw)};width:${px(getBodyWidthTw(sec))};top:${px(sec.headerTw + heightTw + HEADER_RULE_GAP_TW)};border-top:1px solid ${HEADER_RULE_COLOR};`;
  pageEl.appendChild(rule);
}

function paintFooter(
  pageEl: HTMLElement,
  env: TypoLayoutEnvironment,
  deco: TypoPageDecorations,
  pageIndex: number,
  totalPages: number,
  info: EffectivePageDisplayInfo
): void {
  const lines = collectZoneLinesForPage("footer", pageIndex, totalPages, deco, info);
  if (lines.length === 0) return;
  const sec = env.section;
  paintZoneLines(pageEl, env, lines, sec.pageHeightTw - sec.footerTw - measureZoneLines(env, lines), pageIndex);
}

/** 克隆根节点继承这些属性时取编辑器中的计算值，使克隆与编辑器里的排版 (高度) 一致。 */
const INHERITED_TEXT_PROPS = ["font-family", "font-size", "line-height", "color", "overflow-wrap", "word-break", "letter-spacing"];

function copyInheritedTextStyle(source: HTMLElement, clone: HTMLElement): void {
  const parent = source.parentElement;
  if (!parent) return;
  const cs = window.getComputedStyle(parent);
  for (const prop of INHERITED_TEXT_PROPS) {
    if (!source.style.getPropertyValue(prop)) clone.style.setProperty(prop, cs.getPropertyValue(prop));
  }
}

function collectPreSliceRowSpanMap(
  rows: HTMLTableRowElement[],
  startRow: number,
  bodyStartIndex = 0
): Map<string, { remaining: number; colSpan: number; styleText: string; originRow: number; originCellIdx: number }> {
  const occupied = new Map<string, { remaining: number; colSpan: number; styleText: string; originRow: number; originCellIdx: number }>();
  for (let i = bodyStartIndex; i < startRow && i < rows.length; i += 1) {
    let col = 0;
    const rowCells = Array.from(rows[i].cells);
    for (let cellIdx = 0; cellIdx < rowCells.length; cellIdx += 1) {
      const cell = rowCells[cellIdx];
      while (occupied.has(`${i}:${col}`)) col += 1;
      const rSpan = Math.max(1, cell.rowSpan || 1);
      const cSpan = Math.max(1, cell.colSpan || 1);
      for (let dr = 0; dr < rSpan; dr += 1) {
        for (let dc = 0; dc < cSpan; dc += 1) {
          occupied.set(`${i + dr}:${col + dc}`, {
            remaining: i + rSpan - startRow,
            colSpan: dc === 0 ? cSpan : 0,
            styleText: cell.style.cssText,
            originRow: i,
            originCellIdx: cellIdx
          });
        }
      }
      col += cSpan;
    }
  }
  return occupied;
}

function injectCarryOverRowSpanPlaceholders(
  rows: HTMLTableRowElement[],
  startRow: number,
  endRow: number,
  repeatHeaderCount = 0
): void {
  if (startRow <= 0 || startRow >= rows.length) return;
  const bodyStartIndex = repeatHeaderCount > 0 && startRow > repeatHeaderCount ? repeatHeaderCount : 0;
  const occupied = collectPreSliceRowSpanMap(rows, startRow, bodyStartIndex);
  const firstVisibleTr = rows[startRow];
  const existingCells = Array.from(firstVisibleTr.cells);
  let domCursor = 0;
  let gridCol = 0;
  while (domCursor < existingCells.length || occupied.has(`${startRow}:${gridCol}`)) {
    const carry = occupied.get(`${startRow}:${gridCol}`);
    if (carry && carry.remaining > 0) {
      if (carry.colSpan > 0) {
        const padTd = document.createElement("td");
        padTd.dataset.typoSpanPad = "1";
        padTd.dataset.originRow = String(carry.originRow);
        padTd.dataset.originCell = String(carry.originCellIdx);
        padTd.rowSpan = Math.min(carry.remaining, Math.max(1, endRow - startRow));
        if (carry.colSpan > 1) padTd.colSpan = carry.colSpan;
        padTd.style.cssText = carry.styleText;
        firstVisibleTr.insertBefore(padTd, existingCells[domCursor] ?? null);
      }
      gridCol += Math.max(1, carry.colSpan);
      continue;
    }
    if (domCursor >= existingCells.length) break;
    gridCol += Math.max(1, existingCells[domCursor].colSpan || 1);
    domCursor += 1;
  }
}

function clampSliceCellRowSpans(rows: HTMLTableRowElement[], slice: TypoTableSlice): void {
  for (let rowIdx = slice.startRow; rowIdx < slice.endRow && rowIdx < rows.length; rowIdx += 1) {
    const maxAllowedSpan = Math.max(1, slice.endRow - rowIdx);
    for (const cell of Array.from(rows[rowIdx].cells)) {
      if ((cell.rowSpan || 1) > maxAllowedSpan) {
        cell.rowSpan = maxAllowedSpan;
        cell.dataset.typoRowspanContinued = "1";
        if (!cell.style.borderBottom) cell.style.borderBottom = "1px solid rgba(148,163,184,0.65)";
      }
    }
  }
  if (slice.repeatHeaderCount > 0 && slice.startRow > slice.repeatHeaderCount) {
    for (let hdrIdx = 0; hdrIdx < slice.repeatHeaderCount && hdrIdx < rows.length; hdrIdx += 1) {
      const maxHdrSpan = Math.max(1, slice.repeatHeaderCount - hdrIdx);
      for (const cell of Array.from(rows[hdrIdx].cells)) {
        if ((cell.rowSpan || 1) > maxHdrSpan) cell.rowSpan = maxHdrSpan;
      }
    }
  }
}

function applyTableSliceVisibility(clone: HTMLElement, slice: TypoTableSlice | undefined): void {
  if (!slice || !(clone instanceof HTMLTableElement)) return;
  clone.dataset.typoRowStart = String(slice.startRow);
  clone.dataset.typoRowEnd = String(slice.endRow);
  const rows = collectDirectTableRows(clone);
  injectCarryOverRowSpanPlaceholders(rows, slice.startRow, slice.endRow, slice.repeatHeaderCount);
  clampSliceCellRowSpans(rows, slice);
  rows.forEach((rowEl, rowIdx) => {
    const isRepeatedHeader = rowIdx < slice.repeatHeaderCount;
    const isInBodySlice = rowIdx >= slice.startRow && rowIdx < slice.endRow;
    if (!isRepeatedHeader && !isInBodySlice) rowEl.style.display = "none";
  });
  if (slice.endRow < rows.length && slice.endRow > 0) {
    const lastVisibleRow = rows[slice.endRow - 1];
    if (lastVisibleRow) {
      for (const cell of Array.from(lastVisibleRow.cells)) {
        if (!cell.style.borderBottom) cell.style.borderBottom = "1px solid rgba(148,163,184,0.65)";
      }
    }
  }
  applyCellVerticalAlignmentStyles(clone);
}

function cloneOpaqueSource(
  source: HTMLElement,
  blockIndex: number,
  leftPx: number,
  topPx: number,
  widthPx: number,
  tableSlice?: TypoTableSlice,
  subRowSlice?: SubRowSliceSpec,
  itemHeightTw?: number
): HTMLElement {
  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  clone.removeAttribute("contenteditable");
  clone.classList.add("wo-typo-opaque");
  clone.dataset.typoBlock = String(blockIndex);
  applyTableSliceVisibility(clone, tableSlice);
  copyInheritedTextStyle(source, clone);
  if (subRowSlice && itemHeightTw !== undefined) {
    const viewport = document.createElement("div");
    viewport.className = "wo-typo-opaque wo-typo-subrow-viewport";
    viewport.dataset.typoBlock = String(blockIndex);
    viewport.dataset.typoSubrowOffsetTw = String(subRowSlice.offsetTw);
    viewport.style.cssText = `position:absolute;left:${leftPx}px;top:${topPx}px;width:${widthPx}px;height:${twipsToCssPx(itemHeightTw)}px;overflow:hidden;box-sizing:border-box;`;
    clone.classList.remove("wo-typo-opaque");
    clone.style.cssText += `;position:relative;left:0;top:-${twipsToCssPx(subRowSlice.offsetTw)}px;width:${widthPx}px;margin:0;box-sizing:border-box;`;
    viewport.appendChild(clone);
    return viewport;
  }
  clone.style.position = "absolute";
  clone.style.left = `${leftPx}px`;
  clone.style.top = `${topPx}px`;
  clone.style.width = `${widthPx}px`;
  clone.style.margin = "0";
  clone.style.boxSizing = "border-box";
  return clone;
}

function paintParagraphFloatingObjects(
  pageEl: HTMLElement,
  item: Extract<TypoPageItem, { kind: "line" }>,
  colLeftPx: number,
  colWidthPx: number,
  topPx: number
): void {
  const zones = item.paragraph.floatingZones;
  if (!zones || zones.length === 0) return;
  for (const zone of zones) {
    if (!zone.source) continue;
    const widthPx = twipsToCssPx(zone.widthTw);
    const meta = getFloatingZoneMeta(zone);
    const floatLeftPx = meta?.offsetXTw !== undefined
      ? colLeftPx + twipsToCssPx(meta.offsetXTw)
      : zone.side === "right"
        ? colLeftPx + Math.max(0, colWidthPx - widthPx)
        : zone.side === "both"
          ? colLeftPx + Math.max(0, (colWidthPx - widthPx) / 2)
          : colLeftPx;
    const cloned = cloneOpaqueSource(zone.source, item.blockIndex, floatLeftPx, topPx, widthPx);
    cloned.style.height = `${twipsToCssPx(zone.heightTw)}px`;
    cloned.style.zIndex = zone.layerMode === "behind" ? "0" : zone.layerMode === "inFront" ? "5" : "2";
    pageEl.appendChild(cloned);
  }
}

function paintSimilarSelectedLineHighlight(
  pageEl: HTMLElement,
  item: Extract<TypoPageItem, { kind: "line" }>,
  colLeftPx: number,
  topPx: number
): void {
  if (!item.paragraph.isSimilarSelected) return;
  const box = document.createElement("div");
  box.className = "wo-typo-similar-highlight";
  const boxLeft = colLeftPx + twipsToCssPx(item.line.leftTw);
  const boxWidth = Math.max(8, twipsToCssPx(item.line.availableTw));
  const boxHeight = Math.max(12, twipsToCssPx(item.line.heightTw));
  box.style.cssText = `position:absolute;left:${boxLeft}px;top:${topPx}px;width:${boxWidth}px;height:${boxHeight}px;pointer-events:none;z-index:1;`;
  pageEl.appendChild(box);
}

function paintParagraphDropCap(
  pageEl: HTMLElement,
  item: Extract<TypoPageItem, { kind: "line" }>,
  colLeftPx: number,
  topPx: number
): void {
  const dc = item.paragraph.dropCap;
  if (!dc) return;
  const span = document.createElement("span");
  span.className = "wo-typo-drop-cap";
  const fontSizePt = Math.round(dc.lines * 13);
  const boxWidthPx = twipsToCssPx(dc.lines * 260);
  const baseLeftPx = colLeftPx + twipsToCssPx(item.paragraph.props.indLeftTw);
  const dropLeftPx = dc.mode === "margin" ? baseLeftPx - boxWidthPx - twipsToCssPx(dc.distTw) : baseLeftPx;
  span.style.cssText = `position:absolute;left:${dropLeftPx}px;top:${topPx}px;width:${boxWidthPx}px;font-size:${fontSizePt}pt;line-height:0.9;font-weight:700;font-family:'${dc.fontFamily}',serif;color:${item.paragraph.markProps.color || "#0f172a"};pointer-events:none;z-index:3;`;
  span.textContent = dc.charText;
  pageEl.appendChild(span);
}

function paintBodyItem(
  pageEl: HTMLElement,
  item: TypoPageItem,
  env: TypoLayoutEnvironment,
  showFormattingMarks = false,
  pageIndex = 0
): void {
  const itemEnv: TypoLayoutEnvironment = item.columnsOverride
    ? { ...env, columns: item.columnsOverride.widthsTw.length > 1 ? item.columnsOverride : undefined, columnWidthTw: item.columnsOverride.widthsTw[0] ?? env.columnWidthTw }
    : env;
  const margins = resolveSectionMarginsForPage(itemEnv.section, pageIndex);
  const leftPx = twipsToCssPx(getColumnLeftTw(itemEnv, item.columnIndex, pageIndex));
  const colWidthPx = twipsToCssPx(getColumnWidthTw(itemEnv, item.columnIndex));
  const baseTopPx = twipsToCssPx(margins.topTw + item.topTw);
  if (item.kind === "opaque") {
    if (item.source) {
      pageEl.appendChild(cloneOpaqueSource(item.source, item.blockIndex, leftPx, baseTopPx, colWidthPx, item.tableSlice, item.subRowSlice, item.heightTw));
    }
    return;
  }
  const floatDropTw = item.isParagraphFirstLine ? Math.max(0, item.line.topTw - item.paragraph.props.spacingBeforeTw) : 0;
  const floatTopPx = item.floatAnchorTopTw !== undefined ? twipsToCssPx(margins.topTw + item.floatAnchorTopTw) : baseTopPx;
  const textTopPx = item.floatAnchorTopTw !== undefined ? baseTopPx : twipsToCssPx(margins.topTw + item.topTw + floatDropTw);
  if (item.isParagraphFirstLine) {
    paintParagraphFloatingObjects(pageEl, item, leftPx, colWidthPx, floatTopPx);
    paintParagraphDropCap(pageEl, item, leftPx, textTopPx);
  }
  paintSimilarSelectedLineHighlight(pageEl, item, leftPx, textTopPx);
  const childCountBefore = pageEl.children.length;
  paintTypoLineAt(pageEl, item.line, item.paragraph, { leftPx, topPx: textTopPx }, env.measurer, { showFormattingMarks });
  if (item.line.glyphs.some((glyph) => isRunPropsSectionPages(item.paragraph.runs[glyph.runIndex]?.props))) {
    for (let idx = childCountBefore; idx < pageEl.children.length; idx += 1) {
      const addedEl = pageEl.children[idx] as HTMLElement;
      if (addedEl.dataset?.woDynamicField === "NUMPAGES") {
        addedEl.dataset.woDynamicField = "SECTIONPAGES";
      }
    }
  }
  if (item.isParagraphFirstLine) {
    paintTypoListMarker(pageEl, item.line, item.paragraph, { leftPx, topPx: textTopPx }, env.measurer, env.settings.defaultTabStopTw);
  }
}

const COLUMN_SEPARATOR_COLOR = "#000000";

function drawSeparatorLinesForCols(
  pageEl: HTMLElement,
  env: TypoLayoutEnvironment,
  cols: NonNullable<TypoLayoutEnvironment["columns"]>,
  pageIndex: number,
  topTw: number,
  heightTw: number
): void {
  const effEnv = { ...env, columns: cols };
  const topPx = twipsToCssPx(topTw);
  const heightPx = twipsToCssPx(Math.max(0, heightTw));
  for (let i = 0; i < cols.spacingsTw.length; i += 1) {
    const centerTw = getColumnLeftTw(effEnv, i, pageIndex) + cols.widthsTw[i] + cols.spacingsTw[i] / 2;
    const rule = document.createElement("div");
    rule.className = "wo-typo-column-separator";
    rule.style.cssText = `position:absolute;left:${twipsToCssPx(centerTw)}px;top:${topPx}px;height:${heightPx}px;border-left:1px solid ${COLUMN_SEPARATOR_COLOR};pointer-events:none;`;
    pageEl.appendChild(rule);
  }
}

/** 分隔线：画在各栏间距的正中；混排连续分节时严格按多栏区间的纵向范围裁剪，不穿破单栏区。 */
function paintColumnSeparators(pageEl: HTMLElement, page: TypoPage, env: TypoLayoutEnvironment): void {
  if (page.usedHeightTw <= 0) return;
  if (!page.items.some((it) => Boolean(it.columnsOverride))) {
    if (env.columns && env.columns.widthsTw.length > 1 && env.columns.hasLineBetween) {
      drawSeparatorLinesForCols(pageEl, env, env.columns, page.index, env.section.marginTopTw, page.usedHeightTw);
    }
    return;
  }
  const bands: Array<{ cols: NonNullable<TypoLayoutEnvironment["columns"]>; minTopTw: number; maxBotTw: number }> = [];
  for (const item of page.items) {
    const cols = item.columnsOverride ?? env.columns;
    const itemH = item.kind === "line" ? item.line.heightTw : item.heightTw;
    if (!cols || cols.widthsTw.length <= 1 || !cols.hasLineBetween) continue;
    const prevBand = bands[bands.length - 1];
    if (prevBand && prevBand.cols === cols) {
      prevBand.minTopTw = Math.min(prevBand.minTopTw, item.topTw);
      prevBand.maxBotTw = Math.max(prevBand.maxBotTw, item.topTw + itemH);
    } else {
      bands.push({ cols, minTopTw: item.topTw, maxBotTw: item.topTw + itemH });
    }
  }
  for (const band of bands) {
    drawSeparatorLinesForCols(pageEl, env, band.cols, page.index, env.section.marginTopTw + band.minTopTw, band.maxBotTw - band.minTopTw);
  }
}

export function resolveFooterText(template: string, pageNumber: number, totalPages: number, numbering: PageNumberingState = DEFAULT_PAGE_NUMBERING): string {
  return resolvePageFieldText(template, pageNumber - 1, totalPages, numbering);
}

function applyDynamicPageFieldsInPage(
  pageEl: HTMLElement,
  info: EffectivePageDisplayInfo,
  totalPages: number
): void {
  const formattedPage = formatPageNumber(info.effectivePageNumber, info.effectiveNumbering.styleId);
  pageEl.querySelectorAll<HTMLElement>("[data-wo-dynamic-field='PAGE']").forEach((el) => {
    el.textContent = formattedPage;
  });
  pageEl.querySelectorAll<HTMLElement>("[data-wo-dynamic-field='NUMPAGES']").forEach((el) => {
    el.textContent = String(totalPages);
  });
  pageEl.querySelectorAll<HTMLElement>("[data-wo-dynamic-field='SECTIONPAGES']").forEach((el) => {
    el.textContent = String(info.sectionTotalPages);
  });
  pageEl.querySelectorAll<HTMLElement>("[data-wo-field-code]").forEach((el) => {
    const code = (el.dataset.woFieldCode ?? "").trim();
    if (/^PAGE\b/i.test(code)) el.textContent = formattedPage;
    else if (/^NUMPAGES\b/i.test(code)) el.textContent = String(totalPages);
    else if (/^SECTIONPAGES\b/i.test(code)) el.textContent = String(info.sectionTotalPages);
  });
}

function paintPageFootnotes(
  pageEl: HTMLElement,
  page: TypoPage,
  env: TypoLayoutEnvironment,
  shouldHideSeparator: boolean
): void {
  if (!page.footnotes || page.footnotes.length === 0) return;
  const sec = env.section;
  const wrap = document.createElement("div");
  wrap.className = "wo-typo-page-footnotes";
  const bodyWidthTw = getBodyWidthTw(sec);
  const reserveTw = measureExactFootnotesReserveTw(page.footnotes, bodyWidthTw);
  const margins = resolveSectionMarginsForPage(sec, page.index);
  const fnPos = sec.notesConfig?.footnotePos;
  const isBelowText = fnPos === "belowText" || fnPos === "beneathText";
  const pageBottomTopTw = sec.pageHeightTw - sec.marginBottomTw - reserveTw;
  const rawTopTw = isBelowText ? Math.min(pageBottomTopTw, margins.topTw + page.usedHeightTw + 120) : pageBottomTopTw;
  const topTw = Math.max(margins.topTw, rawTopTw);
  wrap.style.cssText = `position:absolute;left:${px(margins.leftTw)};width:${px(bodyWidthTw)};top:${px(topTw)};font-size:9pt;color:#334155;line-height:1.45;pointer-events:auto;`;
  if (!shouldHideSeparator) {
    const sep = document.createElement("div");
    sep.className = "wo-typo-footnote-sep";
    sep.style.cssText = "width:140px;border-top:1px solid #64748b;margin-bottom:4px;";
    wrap.appendChild(sep);
  }
  for (const fn of page.footnotes) {
    const row = document.createElement("div");
    row.className = "wo-typo-footnote-item";
    row.dataset.footnoteId = fn.id;
    row.style.cssText = "white-space:normal;word-break:break-word;cursor:pointer;";
    row.textContent = fn.marker ? `${fn.marker} ${fn.text}` : fn.text;
    wrap.appendChild(row);
  }
  pageEl.appendChild(wrap);
}

export function renderTypoPage(
  page: TypoPage,
  totalPages: number,
  env: TypoLayoutEnvironment,
  deco: TypoPageDecorations,
  lineNumbers: ReadonlyArray<number | null> | null = null
): HTMLElement {
  const effectiveEnv = resolveEnvForOrientation(env, page.orientationOverride, page.sectionWidthTw, page.sectionHeightTw, page.sectionMarginsTw);
  const sec = effectiveEnv.section;
  const displayInfo = resolveEffectivePageDisplayInfo(page, totalPages, deco);
  const pageEl = document.createElement("div");
  pageEl.className = "wo-typo-page";
  pageEl.dataset.pageNumber = String(displayInfo.effectivePageNumber);
  pageEl.dataset.orientation = page.orientationOverride ?? (sec.pageWidthTw > sec.pageHeightTw ? "landscape" : "portrait");
  pageEl.style.width = px(page.sectionWidthTw ?? sec.pageWidthTw);
  pageEl.style.height = px(page.sectionHeightTw ?? sec.pageHeightTw);
  applyPaperSurfaceBackground(pageEl, deco.paperBackgroundCss, deco.isEyeCareMode);
  if (deco.showCropMarks) appendCropMarks(pageEl, effectiveEnv, page.index);
  pageEl.dataset.sectionIndex = String(displayInfo.sectionIndex);
  pageEl.dataset.sectionFirst = displayInfo.isSectionFirst ? "1" : "0";
  paintPageDrawingGrid(pageEl, effectiveEnv, deco.drawingGrid);
  paintGenkoGrid(pageEl, effectiveEnv, deco.genkoConfig);
  paintPageWatermark(pageEl, deco.watermarkText, deco.watermarkConfig);
  paintPageBorderFrame(pageEl, effectiveEnv, page.index, deco.pageBorder);
  paintPageParagraphBoxes(pageEl, page, effectiveEnv);
  paintHeader(pageEl, effectiveEnv, deco, page.index, totalPages, displayInfo);
  if (isVerticalSectionDirection(sec.writingDirection)) {
    paintVerticalPageBody(pageEl, page, effectiveEnv, effectiveEnv.measurer, (src, bIdx, lPx, tPx, wPx) =>
      cloneOpaqueSource(src, bIdx, lPx, tPx, wPx)
    );
  } else {
    for (const item of page.items) paintBodyItem(pageEl, item, effectiveEnv, Boolean(deco.showFormattingMarks), page.index);
  }
  paintColumnSeparators(pageEl, page, effectiveEnv);
  paintPageBreakEditingMark(pageEl, page, effectiveEnv, Boolean(deco.showFormattingMarks));
  if (lineNumbers && deco.lineNumbering) paintTypoLineNumbers(pageEl, page, effectiveEnv, lineNumbers, deco.lineNumbering);
  paintPageFootnotes(pageEl, page, effectiveEnv, Boolean(deco.hideNoteSeparator));
  paintFooter(pageEl, effectiveEnv, deco, page.index, totalPages, displayInfo);
  applyDynamicPageFieldsInPage(pageEl, displayInfo, totalPages);
  return pageEl;
}
