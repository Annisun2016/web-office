/**
 * 插入 → 分页 / 页面布局 → 分隔符：分页符、分栏符、换行符与四种分节符。依据见 docs/writer-provenance.json 的 InsertBreaks 条目。
 * 文档目前只有一节且为单栏：分栏符与“下一页”分节符按换页处理，奇数页 / 偶数页分节符换到下一个奇数 / 偶数页，
 * 连续分节符只插入分节标记，不换页。
 */
import { t } from "../i18n";
import { insertBlockHtmlAtActiveCaret, restoreWriterSelection } from "./WriterSelectionEngine";

export type WriterBreakKind = "page" | "column" | "textWrapping" | "sectionNextPage" | "sectionContinuous" | "sectionOddPage" | "sectionEvenPage";

const BREAK_KIND_BY_COMMAND: Readonly<Record<string, WriterBreakKind>> = {
  insertbreaks: "page",
  insertpagebreak: "page",
  insertcolumnbreakininserttab: "column",
  insertcolumnbreakinpagelayouttab: "column",
  inserttextwrappingbreak: "textWrapping",
  rbinserttextwrappingbreak: "textWrapping",
  insertnextpagesectionbreak: "sectionNextPage",
  insertcontinuoussectionbreak: "sectionContinuous",
  rbinsertcontinuoussectionbreak: "sectionContinuous",
  insertoddpagesectionbreak: "sectionOddPage",
  rbinsertoddpagesectionbreak: "sectionOddPage",
  insertevenpagesectionbreak: "sectionEvenPage"
};

interface BreakMarkerSpec {
  /** data-wo-page-break 的值；连续分节符不换页，为空。 */
  pageBreakValue: string;
  sectionValue: string;
  labelKey: string;
}

const MARKER_SPECS: Readonly<Record<Exclude<WriterBreakKind, "textWrapping">, BreakMarkerSpec>> = {
  page: { pageBreakValue: "1", sectionValue: "", labelKey: "writer.breaks.page" },
  column: { pageBreakValue: "column", sectionValue: "", labelKey: "writer.breaks.column" },
  sectionNextPage: { pageBreakValue: "nextPage", sectionValue: "nextPage", labelKey: "writer.breaks.sectionNextPage" },
  sectionContinuous: { pageBreakValue: "", sectionValue: "continuous", labelKey: "writer.breaks.sectionContinuous" },
  sectionOddPage: { pageBreakValue: "oddPage", sectionValue: "oddPage", labelKey: "writer.breaks.sectionOddPage" },
  sectionEvenPage: { pageBreakValue: "evenPage", sectionValue: "evenPage", labelKey: "writer.breaks.sectionEvenPage" }
};

const MARKER_CSS = "margin:12px 0;padding:4px 0;border-top:2px dashed #94a3b8;text-align:center;font-size:9pt;color:#646a73;user-select:none;";
const UNSPLITTABLE_TAGS = new Set(["UL", "OL", "TABLE", "DIV"]);

export function resolveBreakKind(normCmd: string): WriterBreakKind | null {
  return BREAK_KIND_BY_COMMAND[normCmd] ?? null;
}

function buildBreakMarker(kind: Exclude<WriterBreakKind, "textWrapping">): HTMLElement {
  const spec = MARKER_SPECS[kind];
  const marker = document.createElement("div");
  marker.contentEditable = "false";
  if (spec.pageBreakValue) marker.dataset.woPageBreak = spec.pageBreakValue;
  if (spec.sectionValue) marker.dataset.woSectionBreak = spec.sectionValue;
  marker.style.cssText = MARKER_CSS;
  marker.textContent = t(spec.labelKey);
  return marker;
}

function findTopLevelBlock(pageEl: HTMLElement, node: Node): HTMLElement | null {
  let cursor: Node | null = node;
  while (cursor && cursor.parentNode !== pageEl) cursor = cursor.parentNode;
  return cursor instanceof HTMLElement ? cursor : null;
}

function ensureNotEmpty(block: HTMLElement): void {
  if (!block.textContent && !block.querySelector("img, br, svg, table")) block.appendChild(document.createElement("br"));
}

function placeCaretAtStart(target: HTMLElement): void {
  const range = document.createRange();
  range.setStart(target, 0);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** 在光标处把所在段落一分为二，中间放分隔标记；光标移到后半段开头。 */
function insertBlockBreak(pageEl: HTMLElement, kind: Exclude<WriterBreakKind, "textWrapping">): void {
  const range = restoreWriterSelection(pageEl);
  range.deleteContents();
  const marker = buildBreakMarker(kind);
  const block = findTopLevelBlock(pageEl, range.startContainer);
  const tailBlock = document.createElement(block && !UNSPLITTABLE_TAGS.has(block.tagName) ? block.tagName : "P");
  if (block && !UNSPLITTABLE_TAGS.has(block.tagName)) {
    const tailRange = document.createRange();
    tailRange.setStart(range.startContainer, range.startOffset);
    tailRange.setEnd(block, block.childNodes.length);
    for (const attr of Array.from(block.attributes)) tailBlock.setAttribute(attr.name, attr.value);
    tailBlock.appendChild(tailRange.extractContents());
    ensureNotEmpty(block);
  }
  ensureNotEmpty(tailBlock);
  if (block) block.after(marker, tailBlock);
  else pageEl.append(marker, tailBlock);
  placeCaretAtStart(tailBlock);
}

/** 插入独立纸张方向（横向或竖向）的分节空白页，段中自动切分且文末不产生冗余空页。 */
export function insertDirectionalBlankPage(
  pageEl: HTMLElement,
  targetOrientation: "portrait" | "landscape",
  restoreOrientation: "portrait" | "landscape"
): void {
  const enterBreak = buildBreakMarker("sectionNextPage");
  enterBreak.dataset.woSectionOrientation = targetOrientation;
  const badgeKey = targetOrientation === "landscape" ? "writer.sectionNav.badgeLandscape" : "writer.sectionNav.badgePortrait";
  enterBreak.textContent = `${t(MARKER_SPECS.sectionNextPage.labelKey)} (${t(badgeKey)})`;
  const blankPara = document.createElement("p");
  blankPara.appendChild(document.createElement("br"));
  const insertedPara = insertBlockHtmlAtActiveCaret(pageEl, `${enterBreak.outerHTML}${blankPara.outerHTML}`);
  if (insertedPara && insertedPara.nextElementSibling) {
    const exitBreak = buildBreakMarker("sectionNextPage");
    exitBreak.dataset.woSectionOrientation = restoreOrientation;
    insertedPara.after(exitBreak);
  }
  if (insertedPara) placeCaretAtStart(insertedPara);
}

/** 换行符：段内手动换行（与 Shift+Enter 相同）。 */
function insertTextWrappingBreak(pageEl: HTMLElement): void {
  restoreWriterSelection(pageEl);
  pageEl.focus();
  if (document.execCommand("insertLineBreak")) return;
  const range = restoreWriterSelection(pageEl);
  range.deleteContents();
  const lineBreak = document.createElement("br");
  range.insertNode(lineBreak);
  range.setStartAfter(lineBreak);
  range.collapse(true);
}

export function insertWriterBreak(pageEl: HTMLElement, kind: WriterBreakKind): void {
  if (kind === "textWrapping") insertTextWrappingBreak(pageEl);
  else insertBlockBreak(pageEl, kind);
}
