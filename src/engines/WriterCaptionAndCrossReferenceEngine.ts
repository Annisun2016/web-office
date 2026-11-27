/**
 * 图表自动题注（Captions）与正文交叉引用（Cross-References）引擎。
 * 遵循 ECMA-376 规范，支持按图/表/公式类别与章节前缀动态编号，并在正文交叉引用中保持级联一致。
 */

import { isEnglishLocale } from "../i18n";
import { resolveElementPageNumber } from "./WriterTocDialog";

export interface CaptionItem {
  id: string;
  category: "figure" | "table" | "equation";
  chapterNumber?: number;
  sequenceIndex: number;
  label: string;
  captionText: string;
}

export interface CrossReferenceRef {
  refId: string;
  targetCaptionId: string;
  displayMode: "full" | "labelOnly" | "pageNumber";
}

const CATEGORY_PREFIXES_ZH: Readonly<Record<string, string>> = {
  figure: "图",
  table: "表",
  equation: "公式"
};

const CATEGORY_PREFIXES_EN: Readonly<Record<string, string>> = {
  figure: "Figure",
  table: "Table",
  equation: "Equation"
};

function resolveCategoryPrefix(category: "figure" | "table" | "equation"): string {
  if (isEnglishLocale()) return CATEGORY_PREFIXES_EN[category] ?? "Figure";
  return CATEGORY_PREFIXES_ZH[category] ?? "图";
}

/**
 * 格式化题注显示文本（如 "图 1-2 总体系统架构"）。
 */
export function formatCaptionLabel(
  category: "figure" | "table" | "equation",
  sequenceIndex: number,
  chapterNumber?: number,
  captionText = ""
): string {
  const prefix = resolveCategoryPrefix(category);
  const numPart = chapterNumber !== undefined ? `${chapterNumber}-${sequenceIndex}` : `${sequenceIndex}`;
  const trimmed = captionText.trim();
  return trimmed ? `${prefix} ${numPart} ${trimmed}` : `${prefix} ${numPart}`;
}

/**
 * 扫描页面或文档根节点，提取所有标注有 data-wo-caption 的题注对象。
 */
export function extractCaptionsFromDom(container: HTMLElement): CaptionItem[] {
  const elements = Array.from(container.querySelectorAll<HTMLElement>("[data-wo-caption]"));
  const counters: Record<string, number> = { figure: 0, table: 0, equation: 0 };

  return elements.map((el, index) => {
    const category = (el.dataset.woCaptionCategory as CaptionItem["category"]) || "figure";
    const chapter = el.dataset.woChapter ? Number(el.dataset.woChapter) : undefined;
    counters[category] = (counters[category] ?? 0) + 1;
    const sequenceIndex = counters[category];
    const captionId = el.dataset.woCaptionId || `cap_${category}_${index + 1}`;
    const rawText = el.dataset.woCaptionText ?? el.textContent?.trim() ?? "";
    const label = formatCaptionLabel(category, sequenceIndex, chapter, rawText);

    el.dataset.woCaptionId = captionId;
    el.dataset.woCaptionSeq = String(sequenceIndex);
    if (!el.dataset.woBookmark) {
      el.dataset.woBookmark = `_Ref_${captionId.replace(/[^A-Za-z0-9_]/g, "_")}`;
    }
    if (!el.id) el.id = el.dataset.woBookmark;
    return { id: captionId, category, chapterNumber: chapter, sequenceIndex, label, captionText: rawText };
  });
}

function findCaptionElementById(container: HTMLElement, targetId: string): HTMLElement | null {
  for (const elItem of Array.from(container.querySelectorAll<HTMLElement>("[data-wo-caption]"))) {
    if (elItem.dataset.woCaptionId === targetId || elItem.dataset.woBookmark === targetId || elItem.id === targetId) {
      return elItem;
    }
  }
  return null;
}

/**
 * 级联刷新文档中所有交叉引用节点（[data-wo-cross-ref]），使其与最新题注编号与真实页码保持同步。
 */
export function refreshCrossReferencesInDom(container: HTMLElement): number {
  const captions = extractCaptionsFromDom(container);
  const captionMap = new Map<string, CaptionItem>(captions.map((cap) => [cap.id, cap]));
  const refElements = Array.from(container.querySelectorAll<HTMLElement>("[data-wo-cross-ref]"));
  let updatedCount = 0;

  for (const refEl of refElements) {
    const targetId = refEl.dataset.woTargetCaptionId;
    if (!targetId) continue;
    const target = captionMap.get(targetId);
    const targetDomEl = findCaptionElementById(container, targetId);
    if (!target) {
      refEl.textContent = isEnglishLocale() ? "Error! Reference source not found." : "错误! 未找到引用源。";
      refEl.style.color = "#dc2626";
      continue;
    }

    const displayMode = (refEl.dataset.woRefMode as CrossReferenceRef["displayMode"]) || "full";
    const prefix = resolveCategoryPrefix(target.category);
    const numPart = target.chapterNumber !== undefined ? `${target.chapterNumber}-${target.sequenceIndex}` : `${target.sequenceIndex}`;

    if (displayMode === "pageNumber") {
      const pageNum = targetDomEl ? resolveElementPageNumber(container, targetDomEl) : 1;
      refEl.textContent = String(pageNum);
    } else if (displayMode === "labelOnly") {
      refEl.textContent = `${prefix} ${numPart}`;
    } else {
      refEl.textContent = target.label;
    }
    refEl.style.color = "";
    updatedCount += 1;
  }
  return updatedCount;
}

/**
 * 构造插入题注的 HTML 片段。
 */
export function buildCaptionHtml(
  captionId: string,
  category: "figure" | "table" | "equation",
  captionText: string,
  sequenceIndex = 1,
  chapterNumber?: number
): string {
  const label = formatCaptionLabel(category, sequenceIndex, chapterNumber, captionText);
  const bookmarkName = `_Ref_${captionId.replace(/[^A-Za-z0-9_]/g, "_")}`;
  return `<p id="${bookmarkName}" class="wo-caption-paragraph" data-wo-caption="1" data-wo-bookmark="${bookmarkName}" data-wo-caption-id="${captionId}" data-wo-caption-category="${category}" data-wo-caption-text="${captionText}" style="text-align:center;font-size:10.5pt;font-family:SimSun,serif;margin:4pt 0;color:#334155;">${label}</p>`;
}

/**
 * 构造正文交叉引用链接的 HTML 片段。
 */
export function buildCrossReferenceHtml(
  targetCaptionId: string,
  displayText: string,
  displayMode: CrossReferenceRef["displayMode"] = "full"
): string {
  const bookmarkName = targetCaptionId.startsWith("_Ref")
    ? targetCaptionId
    : `_Ref_${targetCaptionId.replace(/[^A-Za-z0-9_]/g, "_")}`;
  const fieldCode = displayMode === "pageNumber"
    ? `PAGEREF ${bookmarkName} \\h`
    : displayMode === "labelOnly"
      ? `REF ${bookmarkName} \\n \\h`
      : `REF ${bookmarkName} \\h`;
  return `<a href="#${bookmarkName}" class="wo-cross-ref" data-wo-cross-ref="1" data-wo-target-caption-id="${targetCaptionId}" data-wo-ref-mode="${displayMode}" data-wo-field-code="${fieldCode}" style="color:#2563eb;text-decoration:none;cursor:pointer;">${displayText}</a>`;
}
