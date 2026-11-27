/**
 * 多级编号与自定义单级编号的 DOM 落盘、重算与列表级别升降辅助模块。
 */

import {
  ORIGINAL_OUTLINE_PRESETS,
  OUTLINE_LEVEL_COUNT,
  TWIPS_PER_CM,
  computeOutlineSequence,
  formatCustomNumberedItem,
  type CustomNumberedSpec,
  type OutlineLevelSpec
} from "./OutlineNumberingModel";

function cmStrFromTw(twips: number): string {
  return `${Math.round((twips / TWIPS_PER_CM) * 100) / 100}cm`;
}

function quoteCssString(raw: string): string {
  const escaped = raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function parseOutlineSpecFromElement(el: HTMLElement | null): OutlineLevelSpec[] | undefined {
  const raw = el?.dataset.woOutlineSpec ?? el?.dataset.woHeadingOutlineSpec;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length === OUTLINE_LEVEL_COUNT ? (parsed as OutlineLevelSpec[]) : undefined;
  } catch (err) {
    console.warn("解析多级编号配置失败，忽略无效属性:", err);
    return undefined;
  }
}

export function parseCustomNumberedFromElement(el: HTMLElement | null): CustomNumberedSpec | undefined {
  const raw = el?.dataset.woCustomNum;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<CustomNumberedSpec>;
    return typeof parsed.formatTemplate === "string" && typeof parsed.startAt === "number"
      ? (parsed as CustomNumberedSpec)
      : undefined;
  } catch (err) {
    console.warn("解析自定义编号配置失败，忽略无效属性:", err);
    return undefined;
  }
}

/** 清理列表及子项上的多级/自定义编号内联属性，供切换回常规列表时调用。 */
export function clearOutlineAndCustomAttrs(listEl: HTMLElement): void {
  delete listEl.dataset.woOutlineSpec;
  delete listEl.dataset.woOutlinePreset;
  delete listEl.dataset.woCustomNum;
  Array.from(listEl.children).forEach((child) => {
    if (!(child instanceof HTMLElement) || child.tagName !== "LI") return;
    child.style.removeProperty("list-style-type");
    child.style.removeProperty("list-style-position");
    child.style.removeProperty("margin-left");
    child.style.removeProperty("text-indent");
    delete child.dataset.woNumberPositionTw;
    delete child.dataset.woOutlineMarker;
    delete child.dataset.woListLevel;
  });
}

function applyOutlineItemGeometry(liEl: HTMLElement, spec: OutlineLevelSpec, markerText: string): void {
  const isHanging = spec.firstLineIndentTw < 0;
  liEl.dataset.woOutlineMarker = markerText;
  liEl.style.setProperty("list-style-type", quoteCssString(markerText));
  liEl.style.listStylePosition = isHanging ? "outside" : "inside";
  liEl.style.marginLeft = spec.leftIndentTw > 0 ? cmStrFromTw(spec.leftIndentTw) : "0cm";
  liEl.style.textIndent = !isHanging && spec.firstLineIndentTw > 0 ? cmStrFromTw(spec.firstLineIndentTw) : "";
  if (isHanging) {
    liEl.dataset.woNumberPositionTw = String(Math.max(0, spec.leftIndentTw + spec.firstLineIndentTw));
  } else {
    delete liEl.dataset.woNumberPositionTw;
  }
}

/** 根据 `<ol data-wo-list="outline">` 上的 9 级定义与每个 `<li>` 的级别重算编号及缩进。 */
export function refreshOutlineListDom(listEl: HTMLElement): void {
  const levels = parseOutlineSpecFromElement(listEl) ?? ORIGINAL_OUTLINE_PRESETS[4].levels;
  const items = Array.from(listEl.children).filter(
    (child): child is HTMLElement => Boolean(child && child.tagName === "LI")
  );
  if (items.length === 0) return;
  listEl.style.paddingLeft = "0px";
  listEl.style.textIndent = "";
  delete listEl.dataset.woNumberPositionTw;
  const itemLevels = items.map((liEl) => {
    const parsed = Number.parseInt(liEl.dataset.woListLevel ?? "0", 10);
    const clamped = Number.isFinite(parsed) ? Math.min(OUTLINE_LEVEL_COUNT - 1, Math.max(0, parsed)) : 0;
    liEl.dataset.woListLevel = String(clamped);
    return clamped;
  });
  const markers = computeOutlineSequence(levels, itemLevels, true);
  items.forEach((liEl, idx) => {
    applyOutlineItemGeometry(liEl, levels[itemLevels[idx]], markers[idx]);
  });
}

/** 根据 `<ol data-wo-list="num-custom">` 上的单级自定义定义重算每个 `<li>` 的编号与缩进。 */
export function refreshCustomNumberedListDom(listEl: HTMLElement): void {
  const spec = parseCustomNumberedFromElement(listEl);
  if (!spec) return;
  const items = Array.from(listEl.children).filter(
    (child): child is HTMLElement => Boolean(child && child.tagName === "LI")
  );
  listEl.style.paddingLeft = "0px";
  listEl.style.textIndent = "";
  delete listEl.dataset.woNumberPositionTw;
  items.forEach((liEl, idx) => {
    const markerText = formatCustomNumberedItem(spec, idx);
    liEl.dataset.woOutlineMarker = markerText;
    liEl.style.setProperty("list-style-type", quoteCssString(markerText));
    liEl.style.listStylePosition = "outside";
    liEl.style.marginLeft = cmStrFromTw(Math.max(0, spec.textIndentTw));
    liEl.dataset.woNumberPositionTw = String(Math.max(0, spec.alignedAtTw));
  });
}

/** 升降多级列表中选中项的级别（delta 为 +1 或 -1），返回是否命中并处理了多级列表项。 */
export function adjustSelectedOutlineItemLevels(blocks: readonly HTMLElement[], delta: 1 | -1): boolean {
  const touchedLists = new Set<HTMLElement>();
  for (const blk of blocks) {
    const liEl = blk.closest<HTMLElement>("li");
    const parentList = liEl?.parentElement;
    if (!liEl || !parentList || parentList.dataset.woList !== "outline") continue;
    const curLevel = Number.parseInt(liEl.dataset.woListLevel ?? "0", 10) || 0;
    const nextLevel = Math.min(OUTLINE_LEVEL_COUNT - 1, Math.max(0, curLevel + delta));
    liEl.dataset.woListLevel = String(nextLevel);
    touchedLists.add(parentList);
  }
  touchedLists.forEach((listEl) => refreshOutlineListDom(listEl));
  return touchedLists.size > 0;
}

/** 清除页面上所有标题的多级章节号属性。 */
export function clearPageHeadingOutlineMarkers(pageEl: HTMLElement): void {
  delete pageEl.dataset.woHeadingOutlineSpec;
  delete pageEl.dataset.woHeadingOutlinePreset;
  pageEl.querySelectorAll<HTMLElement>("[data-wo-heading-marker]").forEach((el) => {
    delete el.dataset.woHeadingMarker;
    if (el.dataset.woHeadingOutlineIndented === "1") {
      el.style.removeProperty("margin-left");
      el.style.removeProperty("text-indent");
      delete el.dataset.woNumberPositionTw;
      delete el.dataset.woFollowWith;
      delete el.dataset.woHeadingOutlineIndented;
    }
  });
}

function applyHeadingOutlineGeometry(headingEl: HTMLElement, spec: OutlineLevelSpec, markerText: string): void {
  headingEl.dataset.woHeadingMarker = markerText;
  headingEl.dataset.woFollowWith = spec.followWith;
  if (spec.leftIndentTw > 0 && spec.firstLineIndentTw < 0) {
    headingEl.style.marginLeft = cmStrFromTw(spec.leftIndentTw);
    headingEl.style.removeProperty("text-indent");
    headingEl.dataset.woNumberPositionTw = String(Math.max(0, spec.leftIndentTw + spec.firstLineIndentTw));
    headingEl.dataset.woHeadingOutlineIndented = "1";
    return;
  }
  if (headingEl.dataset.woHeadingOutlineIndented === "1") {
    headingEl.style.removeProperty("margin-left");
    delete headingEl.dataset.woNumberPositionTw;
    delete headingEl.dataset.woHeadingOutlineIndented;
  }
  if (spec.firstLineIndentTw > 0) {
    headingEl.style.textIndent = cmStrFromTw(spec.firstLineIndentTw);
  }
}

/** 根据页面保存的标题多级编号定义，重算全文 H1..H6 的章节多级编号与悬挂缩进对齐。 */
export function refreshPageHeadingOutlineMarkers(pageEl: HTMLElement): void {
  const levels = parseOutlineSpecFromElement(pageEl);
  if (!levels) return;
  const headings = Array.from(
    pageEl.querySelectorAll<HTMLElement>(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6")
  );
  const matchedHeadings: HTMLElement[] = [];
  const itemLevels: number[] = [];
  for (const headingEl of headings) {
    const hNum = Number.parseInt(headingEl.tagName.slice(1), 10);
    const levelIdx = levels.findIndex((spec) => spec.linkedHeadingLevel === hNum);
    if (levelIdx >= 0) {
      matchedHeadings.push(headingEl);
      itemLevels.push(levelIdx);
    } else {
      delete headingEl.dataset.woHeadingMarker;
    }
  }
  const markers = computeOutlineSequence(levels, itemLevels, true);
  matchedHeadings.forEach((headingEl, idx) => {
    applyHeadingOutlineGeometry(headingEl, levels[itemLevels[idx]], markers[idx]);
  });
}
