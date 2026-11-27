/**
 * 当前文档的行号设置（单节文档，整篇共用一份）。
 */
import { DEFAULT_LINE_NUMBERING, type LineNumberingState } from "./LineNumbering";

let activeLineNumbering: LineNumberingState = { ...DEFAULT_LINE_NUMBERING };

export function getLineNumberingState(): LineNumberingState {
  return { ...activeLineNumbering };
}

export function setLineNumberingState(next: LineNumberingState): void {
  activeLineNumbering = { ...next };
}

const SUPPRESS_ATTR = "data-wo-line-num-suppress";
const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre";

/** 禁止用于当前段落：对选区所在的段落切换禁止标记；返回是否找到段落。 */
export function toggleLineNumberSuppressAtSelection(pageEl: HTMLElement): boolean {
  const selection = window.getSelection();
  const anchor = selection && selection.rangeCount > 0 ? selection.anchorNode : null;
  if (!anchor || !pageEl.contains(anchor)) return false;
  const anchorEl = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as HTMLElement) : anchor.parentElement;
  const block = anchorEl?.closest<HTMLElement>(BLOCK_SELECTOR);
  if (!block || !pageEl.contains(block)) return false;
  if (block.hasAttribute(SUPPRESS_ATTR)) block.removeAttribute(SUPPRESS_ATTR);
  else block.setAttribute(SUPPRESS_ATTR, "1");
  return true;
}

export function isBlockLineNumberSuppressed(block: HTMLElement): boolean {
  return block.getAttribute(SUPPRESS_ATTR) === "1";
}
