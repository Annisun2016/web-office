/**
 * 「字体」对话框与编辑器之间的桥接：从当前选区读取字符格式，确定后写回所选文字。
 * 依据见 docs/writer-provenance.json 的 Font 条目。
 */

import {
  FONT_DIALOG_MANAGED_PROPS,
  buildFontCssMap,
  readFontDialogState,
  type FontComputedSnapshot,
  type FontDialogState
} from "./FontDialogSettings";
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { openFontDialog } from "./WriterFontDialog";
import { applyInlineCssToSelection, getCurrentWriterRange } from "./WriterSelectionEngine";
import { openWriterTextEffectsDialog } from "./WriterTextEffectsDialog";

const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, blockquote, pre, li, td, th";

/** 选区起点所在的元素；有选中文字时取第一个选中文字所在的元素。 */
function resolveProbeElement(page: HTMLElement): HTMLElement {
  const range = getCurrentWriterRange(page);
  if (!range) return page.querySelector<HTMLElement>("p, h1") ?? page;
  if (!range.collapsed && range.startContainer.nodeType === Node.ELEMENT_NODE) {
    const startEl = range.startContainer as HTMLElement;
    const child = startEl.childNodes[range.startOffset];
    if (child) return child.nodeType === Node.ELEMENT_NODE ? (child as HTMLElement) : (child.parentElement ?? page);
  }
  const node = range.startContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return element && page.contains(element) ? element : page;
}

interface NonInheritedDecor {
  line: string;
  style: string;
  color: string;
  thickness: string;
  verticalAlign: string;
}

/** 文字装饰与垂直对齐不是继承属性：从文字所在元素向上找到块元素为止，取最近的设置。 */
function readNonInheritedDecor(el: HTMLElement, page: HTMLElement): NonInheritedDecor {
  const decor: NonInheritedDecor = { line: "none", style: "solid", color: "", thickness: "auto", verticalAlign: "baseline" };
  const block = el.closest(BLOCK_SELECTOR) ?? page;
  const lines = new Set<string>();
  for (let cur: HTMLElement | null = el; cur && cur !== page; cur = cur.parentElement) {
    const cs = window.getComputedStyle(cur);
    for (const part of cs.textDecorationLine.split(" ")) {
      if (part !== "none" && !lines.has(part)) {
        lines.add(part);
        if (decor.color === "") { decor.style = cs.textDecorationStyle; decor.color = cs.textDecorationColor; decor.thickness = cs.textDecorationThickness; }
      }
    }
    if (decor.verticalAlign === "baseline" && cs.verticalAlign !== "baseline") decor.verticalAlign = cs.verticalAlign;
    if (cur === block) break;
  }
  if (lines.size > 0) decor.line = [...lines].join(" ");
  return decor;
}

export function readFontSnapshotFromElement(el: HTMLElement, page: HTMLElement): FontComputedSnapshot {
  const cs = window.getComputedStyle(el);
  const decor = readNonInheritedDecor(el, page);
  return {
    fontFamily: cs.fontFamily,
    fontWeight: cs.fontWeight,
    fontStyle: cs.fontStyle,
    fontSizePx: Number.parseFloat(cs.fontSize) || 14,
    color: cs.color,
    textDecorationLine: decor.line,
    textDecorationStyle: decor.style,
    textDecorationColor: decor.color || cs.color,
    textDecorationThickness: decor.thickness,
    textEmphasisStyle: cs.getPropertyValue("text-emphasis-style"),
    verticalAlign: decor.verticalAlign,
    fontVariantCaps: cs.fontVariantCaps,
    textTransform: cs.textTransform,
    textShadow: cs.textShadow,
    textStroke: cs.getPropertyValue("-webkit-text-stroke-width") || "0px",
    letterSpacing: cs.letterSpacing,
    fontKerning: cs.fontKerning,
    transform: cs.transform
  };
}

export function applyFontDialogStateToSelection(page: HTMLElement, state: FontDialogState): void {
  applyInlineCssToSelection(page, buildFontCssMap(state), [...FONT_DIALOG_MANAGED_PROPS]);
}

const DEFAULT_FONT_STORAGE_KEY = "wo_writer_default_font_v1";

export function openWriterFontDialogForSelection(
  page: HTMLElement,
  onApplied: () => void,
  initialTabIndex: 0 | 1 = 0
): void {
  const probe = resolveProbeElement(page);
  const initial = readFontDialogState(readFontSnapshotFromElement(probe, page));
  openFontDialog(
    initial,
    (next) => {
      applyFontDialogStateToSelection(page, next);
      onApplied();
    },
    {
      initialTabIndex,
      onSetDefault: (next) => {
        try {
          window.localStorage.setItem(DEFAULT_FONT_STORAGE_KEY, JSON.stringify(next));
        } catch (err: unknown) {
          if (err instanceof Error && err.message.length === 0) return;
        }
        applyFontDialogStateToSelection(page, next);
        onApplied();
        showCommandExecutionToast(t("writer.fontDialog.defaultSavedToast"));
      },
      onOpenTextEffects: () => openWriterTextEffectsDialog(page, onApplied)
    }
  );
}
