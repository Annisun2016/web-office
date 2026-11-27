/**
 * 大纲视图（CT_Outline）与段落布局（CT_Paragraph）上下文选项卡引擎：
 * - 大纲级别升降（标题1~6与正文文本）、段落上下移、展开/折叠子段落、按级别过滤显示、仅显示首行、显示格式、更新与转到目录
 * - 段落布局模式：行距增减、紧凑/宽松/清除行距、目录级别升降、网格线与网格对齐、段落标记显隐
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { toggleDrawingGridVisibility } from "./WriterDrawingAndObjectDialogs";
import {
  getSelectedBlockElements,
  mutateSelectedBlocksCss,
  selectNodeAndSaveRange
} from "./WriterSelectionEngine";

function getActiveBlockElement(pageEl: HTMLElement): HTMLElement | null {
  return getSelectedBlockElements(pageEl)[0] ?? null;
}

/** 读取块元素的大纲级别：1~9 为标题级别，0 为正文文本。 */
export function readBlockOutlineLevel(blockEl: HTMLElement): number {
  const tagMatch = /^h([1-6])$/i.exec(blockEl.tagName);
  if (tagMatch) return Number.parseInt(tagMatch[1], 10);
  const dataLvl = Number.parseInt(blockEl.dataset.woOutlineLevel ?? "", 10);
  return dataLvl >= 7 && dataLvl <= 9 ? dataLvl : 0;
}

/** 将块元素替换为目标大纲级别（1~6 对应 H1~H6，7~9 保留段落配属性，0 对应正文 P）。 */
export function replaceBlockOutlineLevel(blockEl: HTMLElement, nextLevel: number): HTMLElement {
  const clamped = Math.max(0, Math.min(9, nextLevel));
  const nextTag = clamped >= 1 && clamped <= 6 ? `h${clamped}` : "p";
  let target = blockEl;
  if (blockEl.tagName.toLowerCase() !== nextTag) {
    target = document.createElement(nextTag);
    target.style.cssText = blockEl.style.cssText;
    for (const attr of Array.from(blockEl.attributes)) {
      if (attr.name !== "style") target.setAttribute(attr.name, attr.value);
    }
    target.innerHTML = blockEl.innerHTML;
    blockEl.replaceWith(target);
  }
  if (clamped >= 7) target.dataset.woOutlineLevel = String(clamped);
  else delete target.dataset.woOutlineLevel;
  if (clamped === 0) {
    target.style.removeProperty("font-size");
    target.style.removeProperty("font-weight");
  }
  return target;
}

function applyLevelChangeAndToast(pageEl: HTMLElement, computeNext: (cur: number) => number): boolean {
  const blocks = getSelectedBlockElements(pageEl);
  if (blocks.length === 0) return false;
  let lastLevel = 0;
  let firstUpdated: HTMLElement | null = null;
  for (const block of blocks) {
    lastLevel = Math.max(0, Math.min(9, computeNext(readBlockOutlineLevel(block))));
    const updated = replaceBlockOutlineLevel(block, lastLevel);
    if (!firstUpdated) firstUpdated = updated;
  }
  if (firstUpdated) selectNodeAndSaveRange(firstUpdated);
  const label = lastLevel === 0 ? t("writer.outlineAndPara.levelBodyText") : t("writer.outlineAndPara.levelHeadingN", { n: lastLevel });
  showCommandExecutionToast(t("writer.outlineAndPara.levelAppliedToast", { level: label }));
  return true;
}

function relocateActiveBlock(pageEl: HTMLElement, isMoveUp: boolean): boolean {
  const block = getActiveBlockElement(pageEl);
  if (!block) return false;
  const sibling = isMoveUp ? block.previousElementSibling : block.nextElementSibling;
  if (sibling) {
    if (isMoveUp) sibling.before(block);
    else sibling.after(block);
  }
  pageEl.dataset.woOutlineReloc = String((Number.parseInt(pageEl.dataset.woOutlineReloc ?? "0", 10) || 0) + (isMoveUp ? -1 : 1));
  showCommandExecutionToast(t(isMoveUp ? "writer.outlineAndPara.relocatedUpToast" : "writer.outlineAndPara.relocatedDownToast"));
  return true;
}

function setSubordinateBlocksCollapsed(pageEl: HTMLElement, shouldCollapse: boolean): boolean {
  const block = getActiveBlockElement(pageEl);
  if (!block) return false;
  const curLvl = readBlockOutlineLevel(block);
  let cursor = block.nextElementSibling as HTMLElement | null;
  while (cursor) {
    const sibLvl = readBlockOutlineLevel(cursor);
    if (curLvl > 0 && sibLvl > 0 && sibLvl <= curLvl) break;
    if (curLvl === 0) break;
    cursor.style.display = shouldCollapse ? "none" : "";
    cursor.dataset.woOutlineCollapsed = shouldCollapse ? "1" : "0";
    cursor = cursor.nextElementSibling as HTMLElement | null;
  }
  block.dataset.woSectionFolded = shouldCollapse ? "1" : "0";
  showCommandExecutionToast(t(shouldCollapse ? "writer.outlineAndPara.collapsedToast" : "writer.outlineAndPara.expandedToast"));
  return true;
}

function cycleOutlineShowLevel(pageEl: HTMLElement, payloadValue?: string): void {
  const curMax = Number.parseInt(pageEl.dataset.woOutlineShowLevel ?? "0", 10) || 0;
  const parsed = payloadValue ? Number.parseInt(payloadValue, 10) : NaN;
  const nextMax = Number.isFinite(parsed) ? parsed : curMax === 0 ? 1 : curMax >= 3 ? 0 : curMax + 1;
  pageEl.dataset.woOutlineShowLevel = String(nextMax);
  Array.from(pageEl.children).forEach((child) => {
    if (!(child instanceof HTMLElement)) return;
    const lvl = readBlockOutlineLevel(child);
    if (nextMax === 0) child.style.display = "";
    else child.style.display = lvl > 0 && lvl <= nextMax ? "" : "none";
  });
  const label = nextMax === 0 ? t("writer.outlineAndPara.showAllLevels") : t("writer.outlineAndPara.levelHeadingN", { n: nextMax });
  showCommandExecutionToast(t("writer.outlineAndPara.showLevelToast", { level: label }));
}

function updateOrInsertDocumentToc(pageEl: HTMLElement): void {
  const headings = Array.from(pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"));
  const itemsHtml = headings
    .map((hd, idx) => {
      const lvl = readBlockOutlineLevel(hd);
      const pad = (lvl - 1) * 16;
      return `<div style="padding-left:${pad}px;line-height:1.6;">${idx + 1}. ${(hd.textContent ?? "").trim()}</div>`;
    })
    .join("");
  const existingToc = pageEl.querySelector<HTMLElement>("[data-wo-toc]");
  const inner = `<div style="font-weight:700;margin-bottom:4px;">TOC</div>${itemsHtml || "<div>1. —</div>"}`;
  if (existingToc) {
    existingToc.innerHTML = inner;
  } else {
    const tocBox = document.createElement("div");
    tocBox.dataset.woToc = "1";
    tocBox.contentEditable = "false";
    tocBox.style.cssText = "margin:8px 0 14px;padding:10px 14px;border:1px solid #cbd5e1;border-radius:4px;background:#f8fafc;font-size:12px;";
    tocBox.innerHTML = inner;
    pageEl.prepend(tocBox);
  }
  showCommandExecutionToast(t("writer.outlineAndPara.tocUpdatedToast", { count: headings.length }));
}

function handleOutlineDisplayAndTocCmd(pageEl: HTMLElement, norm: string, payload?: string): boolean {
  if (norm === "showlevelonoutlining") {
    cycleOutlineShowLevel(pageEl, payload);
    return true;
  }
  if (norm === "showfirstlineonly") {
    const isOn = pageEl.classList.toggle("wo-outline-firstline");
    Array.from(pageEl.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6")).forEach((el) => {
      el.style.whiteSpace = isOn ? "nowrap" : "";
      el.style.overflow = isOn ? "hidden" : "";
      el.style.textOverflow = isOn ? "ellipsis" : "";
    });
    showCommandExecutionToast(t(isOn ? "writer.outlineAndPara.firstLineOnlyOnToast" : "writer.outlineAndPara.firstLineOnlyOffToast"));
    return true;
  }
  if (norm === "showformatting") {
    const isHidden = pageEl.classList.toggle("wo-outline-noformat");
    pageEl.style.fontFamily = isHidden ? "system-ui, sans-serif" : "";
    showCommandExecutionToast(t(!isHidden ? "writer.outlineAndPara.showFormattingOnToast" : "writer.outlineAndPara.showFormattingOffToast"));
    return true;
  }
  if (norm === "updatetoconoutliningrainbow") {
    updateOrInsertDocumentToc(pageEl);
    return true;
  }
  if (norm === "gototoconoutlining") {
    const toc = pageEl.querySelector<HTMLElement>("[data-wo-toc]") ?? pageEl.firstElementChild;
    toc?.scrollIntoView({ behavior: "smooth", block: "start" });
    showCommandExecutionToast(t("writer.outlineAndPara.tocLocatedToast"));
    return true;
  }
  return false;
}

function applyLineHeightToSelection(
  pageEl: HTMLElement,
  lh: string,
  marginPx?: string,
  snapGridFlag?: string,
  toastLabel?: string
): boolean {
  mutateSelectedBlocksCss(pageEl, (blk) => {
    blk.style.lineHeight = lh;
    if (marginPx !== undefined) {
      blk.style.marginTop = marginPx;
      blk.style.marginBottom = marginPx;
    }
    if (snapGridFlag !== undefined) blk.dataset.woSnapToGrid = snapGridFlag;
  });
  showCommandExecutionToast(t("writer.outlineAndPara.lineSpacingToast", { value: toastLabel ?? `${lh}x` }));
  return true;
}

function stepBlockLineSpacing(block: HTMLElement, isIncrease: boolean): { lh: string; toast: string } {
  const raw = block.style.lineHeight.trim();
  const ptMatch = /^(\d+(?:\.\d+)?)pt$/i.exec(raw);
  if (ptMatch) {
    const curPt = Number.parseFloat(ptMatch[1]) || 12;
    const nextPt = Math.min(120, Math.max(12, Math.round(curPt + (isIncrease ? 3 : -3))));
    return { lh: `${nextPt}pt`, toast: `${nextPt}pt` };
  }
  const curRatio = raw && Number.isFinite(Number.parseFloat(raw)) ? Number.parseFloat(raw) : 1;
  const nextRatio = Math.min(4, Math.max(1, Number((curRatio + (isIncrease ? 0.25 : -0.25)).toFixed(2))));
  return { lh: String(nextRatio), toast: `${nextRatio}x` };
}

function handleParagraphLineSpacingCmd(pageEl: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (norm === "increaselinespacing" || norm === "reducelinespacing") {
    const isInc = norm === "increaselinespacing";
    let label = "";
    mutateSelectedBlocksCss(pageEl, (blk) => {
      const stepped = stepBlockLineSpacing(blk, isInc);
      blk.style.lineHeight = stepped.lh;
      label = stepped.toast;
    });
    showCommandExecutionToast(t("writer.outlineAndPara.lineSpacingToast", { value: label || "1.0x" }));
    return true;
  }
  if (norm === "tightlinespacing") return applyLineHeightToSelection(pageEl, "1.15", "2px", undefined, "1.15x");
  if (norm === "looselinespacing") return applyLineHeightToSelection(pageEl, "1.5", undefined, "1", "1.5x");
  if (norm === "cleanlinespacing") return applyLineHeightToSelection(pageEl, "1", "0px", "0", "1.0x");
  if (norm === "changelinespacing") {
    const explicit = payloadValue?.trim() ?? "";
    if (/^\d+(?:\.\d+)?(pt|x)?$/i.test(explicit)) {
      const cleanVal = explicit.toLowerCase().endsWith("x") ? explicit.slice(0, -1) : explicit;
      return applyLineHeightToSelection(pageEl, cleanVal, undefined, undefined, explicit);
    }
    const sample = getActiveBlockElement(pageEl);
    const curLh = sample ? Number.parseFloat(sample.style.lineHeight || "1") || 1 : 1;
    const steps = [1, 1.15, 1.5, 2, 2.5];
    const next = steps[(steps.indexOf(curLh) + 1) % steps.length];
    return applyLineHeightToSelection(pageEl, String(next));
  }
  return false;
}

function handleOutlineAndTocPromoteDemote(pageEl: HTMLElement, norm: string, payloadValue?: string): boolean {
  if (norm === "rpromotetohighestlevelonoutlining" || norm === "promotetohighestlevelonparagraph") {
    return applyLevelChangeAndToast(pageEl, () => 1);
  }
  if (norm === "rpromoteonoutlining" || norm === "promoteonparagraph") {
    return applyLevelChangeAndToast(pageEl, (cur) => (cur === 0 ? 3 : Math.max(1, cur - 1)));
  }
  if (norm === "rdemoteonoutlining" || norm === "demoteonparagraph") {
    return applyLevelChangeAndToast(pageEl, (cur) => (cur === 0 ? 0 : cur >= 9 ? 0 : cur + 1));
  }
  if (norm === "rdemotetolowestlevelonoutlining" || norm === "demotetolowestlevelonparagraph") {
    return applyLevelChangeAndToast(pageEl, () => 0);
  }
  if (
    norm === "outlinelevelcomboonoutlining" ||
    norm === "us_outlinelevelcomboonoutlining" ||
    norm === "jp_outlinelevelcomboonoutlining" ||
    norm === "toclevelcbx"
  ) {
    const combined = `${norm} ${(payloadValue ?? "").toLowerCase()}`;
    const explicitMatch = combined.match(/toclevel([1-9])|^\s*toclevelcbx\s+([0-9])\s*$/);
    if (explicitMatch) {
      const lvl = Number.parseInt(explicitMatch[1] ?? explicitMatch[2], 10);
      return applyLevelChangeAndToast(pageEl, () => lvl);
    }
    if (combined.includes("toclevelbody") || combined.includes("tocnormal")) return applyLevelChangeAndToast(pageEl, () => 0);
    return applyLevelChangeAndToast(pageEl, (cur) => (cur >= 9 ? 0 : cur + 1));
  }
  return false;
}

function handleModeSwitchCmd(
  pageEl: HTMLElement,
  norm: string,
  setContextualTabs: (tabs: string[]) => void
): boolean {
  if (norm === "showhidetextoctopusinhometab") {
    const isOn = pageEl.classList.toggle("wo-para-layout-mode");
    setContextualTabs(isOn ? ["CT_Paragraph"] : []);
    showCommandExecutionToast(t(isOn ? "writer.outlineAndPara.paraLayoutEnteredToast" : "writer.outlineAndPara.paraLayoutExitedToast"));
    return true;
  }
  if (norm === "closeparalayout") {
    pageEl.classList.remove("wo-para-layout-mode");
    setContextualTabs([]);
    showCommandExecutionToast(t("writer.outlineAndPara.paraLayoutExitedToast"));
    return true;
  }
  if (norm === "outlineviewclose") {
    pageEl.classList.remove("wo-outline-mode");
    setContextualTabs([]);
    showCommandExecutionToast(t("writer.canvas.outlineExitedToast"));
    return true;
  }
  return false;
}

function handleFormattingMarksAndGridCmd(pageEl: HTMLElement, norm: string): boolean {
  if (norm === "showhideformattingmarksinhometab") {
    const isOn = pageEl.classList.toggle("wo-show-formatting-marks");
    showCommandExecutionToast(t(isOn ? "writer.outlineAndPara.formattingMarksOnToast" : "writer.outlineAndPara.formattingMarksOffToast"));
    return true;
  }
  if (norm === "showhidesmallplussignoptionsinhometab") {
    const isOn = pageEl.classList.toggle("wo-show-para-handles");
    showCommandExecutionToast(t(isOn ? "writer.outlineAndPara.paraHandleOnToast" : "writer.outlineAndPara.paraHandleOffToast"));
    return true;
  }
  if (norm === "gridlinesinparalayouttab") {
    toggleDrawingGridVisibility(pageEl);
    showCommandExecutionToast(t("writer.drawingAndExtras.gridAppliedToast"));
    return true;
  }
  if (norm === "snaptogridinparalayouttab") {
    let isSnap = true;
    mutateSelectedBlocksCss(pageEl, (blk) => {
      isSnap = blk.dataset.woSnapToGrid === "0";
      blk.dataset.woSnapToGrid = isSnap ? "1" : "0";
    });
    pageEl.dataset.woParaSnapGrid = isSnap ? "1" : "0";
    showCommandExecutionToast(t(isSnap ? "writer.outlineAndPara.snapToGridOnToast" : "writer.outlineAndPara.snapToGridOffToast"));
    return true;
  }
  return false;
}

/** 分发 CT_Outline 与 CT_Paragraph 全部命令。 */
export function applyOutlineAndParaLayoutCommand(
  pageEl: HTMLElement,
  norm: string,
  payloadValue: string | undefined,
  setContextualTabs: (tabs: string[]) => void
): boolean {
  if (handleModeSwitchCmd(pageEl, norm, setContextualTabs)) return true;
  if (handleFormattingMarksAndGridCmd(pageEl, norm)) return true;
  if (handleOutlineAndTocPromoteDemote(pageEl, norm, payloadValue)) return true;
  if (norm === "rrelocateuponoutlining") return relocateActiveBlock(pageEl, true);
  if (norm === "rrelocatedownonoutlining") return relocateActiveBlock(pageEl, false);
  if (norm === "rexpandonoutlining") return setSubordinateBlocksCollapsed(pageEl, false);
  if (norm === "rcollapseonoutlining") return setSubordinateBlocksCollapsed(pageEl, true);
  if (handleOutlineDisplayAndTocCmd(pageEl, norm, payloadValue)) return true;
  if (handleParagraphLineSpacingCmd(pageEl, norm, payloadValue)) return true;
  return false;
}
