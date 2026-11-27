import {
  assignLineNumbers,
  resolveLineNumberDistanceTw,
  type LineNumberCandidate,
  type LineNumberingState
} from "../LineNumbering";
import { getColumnLeftTw } from "./TypoColumns";
import type { TypoParagraph } from "./TypoModel";
import { NORMAL_RUN_PROPS, resolveSectionMarginsForPage } from "./TypoNormalDotmBaseline";
import type { TypoPage, TypoPageItem } from "./TypoPaginator";
import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { twipsToCssPx } from "./TypoUnits";

/**
 * 页面视图 / 打印预览中的行号：只给正文文字行编号（表格、图片等不透明块不编号），
 * 数字右端对齐到版心左边界减去“距正文”，与该行基线对齐，字号取正文默认字号。
 */

type TypoLineItem = Extract<TypoPageItem, { kind: "line" }>;

const HALF_POINTS_PER_POINT = 2;
const CSS_PX_PER_POINT = 96 / 72;
const ASCENT_RATIO = 0.88;
const LINE_NUMBER_COLOR = "#000000";

function isBlankParagraph(paragraph: TypoParagraph): boolean {
  return paragraph.runs.every((run) => run.text.trim() === "");
}

function toCandidate(item: TypoLineItem, pageSectionIndex?: number): LineNumberCandidate {
  return {
    isSuppressed: paragraphSuppressed(item.paragraph),
    isBlank: isBlankParagraph(item.paragraph),
    sectionIndex: item.sectionIndex ?? pageSectionIndex
  };
}

function paragraphSuppressed(paragraph: TypoParagraph): boolean {
  return paragraph.isLineNumberSuppressed === true;
}

function lineItemsOf(page: TypoPage): TypoLineItem[] {
  return page.items.filter((item): item is TypoLineItem => item.kind === "line");
}

/** 各页正文文字行的显示行号（与该页 line 类条目一一对应）；未启用时返回 null。 */
export function computeTypoLineNumbers(
  pages: readonly TypoPage[],
  state: LineNumberingState | undefined
): Array<Array<number | null>> | null {
  if (!state || !state.isEnabled) return null;
  return assignLineNumbers(pages.map((page) => lineItemsOf(page).map((item) => toCandidate(item, page.sectionIndex))), state);
}

export function paintTypoLineNumbers(
  pageEl: HTMLElement,
  page: TypoPage,
  env: TypoLayoutEnvironment,
  lineNumbers: ReadonlyArray<number | null>,
  state: LineNumberingState
): void {
  const fontPx = (NORMAL_RUN_PROPS.fontSizeHalfPt / HALF_POINTS_PER_POINT) * CSS_PX_PER_POINT;
  const distanceTw = resolveLineNumberDistanceTw(state);
  lineItemsOf(page).forEach((item, idx) => {
    const lineNumber = lineNumbers[idx];
    if (lineNumber === null || lineNumber === undefined) return;
    const itemEnv: TypoLayoutEnvironment = item.columnsOverride
      ? {
          ...env,
          columns: item.columnsOverride.widthsTw.length > 1 ? item.columnsOverride : undefined,
          columnWidthTw: item.columnsOverride.widthsTw[0] ?? env.columnWidthTw
        }
      : env;
    const margins = resolveSectionMarginsForPage(itemEnv.section, page.index);
    // 分栏与对称页边距时每一栏的行号写在该栏实际左侧。
    const rightEdgePx = twipsToCssPx(getColumnLeftTw(itemEnv, item.columnIndex, page.index) - distanceTw);
    const baselinePx = twipsToCssPx(margins.topTw + item.topTw + item.line.baselineTw);
    const numberEl = document.createElement("span");
    numberEl.className = "wo-typo-line-number";
    numberEl.textContent = String(lineNumber);
    numberEl.style.cssText = `position:absolute;right:calc(100% - ${rightEdgePx}px);top:${baselinePx - fontPx * ASCENT_RATIO}px;font-size:${fontPx}px;line-height:1;color:${LINE_NUMBER_COLOR};white-space:nowrap;pointer-events:none;user-select:none;`;
    pageEl.appendChild(numberEl);
  });
}
