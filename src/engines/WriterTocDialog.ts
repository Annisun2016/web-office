/**
 * 「目录」对话框（DlgContents）与「目录选项」二级对话框（DlgContentsOptions）：
 * 根据文档真实标题结构与排版后所在页码生成结构化目录块，页面布局入口支持前置分隔分页。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { resolveAnyElementPageNumber } from "./WriterAutoCorrectAndFields";

export interface TocGenerationOptions {
  presetId: "classic" | "modern" | "simple";
  showPageNumbers: boolean;
  rightAlignPageNumbers: boolean;
  tabLeader: "." | "-" | "_" | "";
  maxLevel: number;
  shouldPageBreakAfter: boolean;
  /** 样式映射表（如 "h1": 1, "h2": 2），由「目录选项」写入。 */
  tagLevelOverrides: Record<string, number>;
}

const DEFAULT_TOC_OPTIONS: TocGenerationOptions = {
  presetId: "classic",
  showPageNumbers: true,
  rightAlignPageNumbers: true,
  tabLeader: ".",
  maxLevel: 3,
  shouldPageBreakAfter: false,
  tagLevelOverrides: { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 }
};

function escapeTocHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

let externalPageNumberResolver: ((node: Element) => number | null) | null = null;
let externalSyncRelayoutTrigger: (() => void) | null = null;

/** 注册排版引擎物理页码反查钩子（返回 1-based 页码），优先于静态分页符估算。 */
export function registerTocRealPageNumberResolver(resolver: ((node: Element) => number | null) | null): void {
  externalPageNumberResolver = resolver;
}

/** 注册排版引擎同步立即重排钩子，供首次插入目录挂载后立即排版再二次回填真实页码。 */
export function registerTocSyncRelayoutTrigger(trigger: (() => void) | null): void {
  externalSyncRelayoutTrigger = trigger;
}

export function triggerRegisteredTocSyncRelayout(): void {
  externalSyncRelayoutTrigger?.();
}

export function resolveElementPageNumber(pageEl: HTMLElement, targetEl: Element, fallbackMap?: WeakMap<Element, number>): number {
  const realPage = externalPageNumberResolver?.(targetEl);
  if (typeof realPage === "number" && realPage >= 1) return realPage;
  const anyPage = resolveAnyElementPageNumber(pageEl, targetEl);
  if (typeof anyPage === "number" && anyPage >= 1) return anyPage;
  const map = fallbackMap ?? estimateHeadingPageMap(pageEl);
  return map.get(targetEl) ?? 1;
}

function estimateHeadingPageMap(pageEl: HTMLElement): WeakMap<Element, number> {
  const result = new WeakMap<Element, number>();
  const children = Array.from(pageEl.children);
  let pageNumber = 1;
  for (const child of children) {
    if (child.hasAttribute("data-wo-page-break")) {
      pageNumber += 1;
    }
    const selector = "h1, h2, h3, h4, h5, h6, [data-wo-outline-level]";
    const headings = child.matches(selector) ? [child] : Array.from(child.querySelectorAll(selector));
    for (const heading of headings) {
      result.set(heading, pageNumber);
    }
  }
  return result;
}

function readHeadingTocLevel(headingEl: HTMLElement, overrides: Record<string, number>): number {
  const rawOutline = Number.parseInt(headingEl.dataset.woOutlineLevel ?? "", 10);
  if (Number.isFinite(rawOutline) && rawOutline >= 1 && rawOutline <= 9) return rawOutline;
  const tag = headingEl.tagName.toLowerCase();
  const fallbackLevel = Number.parseInt(tag.slice(1), 10) || 1;
  return overrides[tag] ?? fallbackLevel;
}

function serializeTocDataAttrs(opts: TocGenerationOptions): string {
  const overridesJson = escapeTocHtml(JSON.stringify(opts.tagLevelOverrides));
  return [
    `data-wo-toc="1"`,
    `data-toc-preset="${escapeTocHtml(opts.presetId)}"`,
    `data-toc-tab-leader="${escapeTocHtml(opts.tabLeader)}"`,
    `data-toc-show-page-numbers="${opts.showPageNumbers ? "1" : "0"}"`,
    `data-toc-right-align="${opts.rightAlignPageNumbers ? "1" : "0"}"`,
    `data-toc-max-level="${opts.maxLevel}"`,
    `data-toc-tag-overrides="${overridesJson}"`
  ].join(" ");
}

function parseSavedTagLevelOverrides(rawJson: string | undefined): Record<string, number> {
  const defaults = { ...DEFAULT_TOC_OPTIONS.tagLevelOverrides };
  if (!rawJson) return defaults;
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== "object") return defaults;
    const out: Record<string, number> = { ...defaults };
    for (const [tagKey, levelVal] of Object.entries(parsed as Record<string, unknown>)) {
      const numericVal = typeof levelVal === "number" ? levelVal : Number.parseInt(String(levelVal), 10);
      if (Number.isFinite(numericVal) && numericVal >= 0 && numericVal <= 9) {
        out[tagKey.toLowerCase()] = numericVal;
      }
    }
    return out;
  } catch (parseErr: unknown) {
    return parseErr instanceof Error ? defaults : defaults;
  }
}

export function readTocOptionsFromElement(tocEl: HTMLElement): TocGenerationOptions {
  const rawPreset = tocEl.dataset.tocPreset;
  const presetId: TocGenerationOptions["presetId"] =
    rawPreset === "modern" || rawPreset === "simple" ? rawPreset : "classic";
  const rawLeaderAttr = tocEl.getAttribute("data-toc-tab-leader");
  const tabLeader: TocGenerationOptions["tabLeader"] =
    rawLeaderAttr === "." || rawLeaderAttr === "-" || rawLeaderAttr === "_" || rawLeaderAttr === ""
      ? rawLeaderAttr
      : ".";
  const rawShowAttr = tocEl.dataset.tocShowPageNumbers;
  const showPageNumbers =
    rawShowAttr !== undefined
      ? rawShowAttr === "1" || rawShowAttr === "true"
      : tocEl.querySelector("[data-toc-page='1']") !== null || tocEl.children.length <= 1;
  const rawRightAttr = tocEl.dataset.tocRightAlign;
  const rightAlignPageNumbers = rawRightAttr !== undefined ? rawRightAttr === "1" || rawRightAttr === "true" : true;
  const maxLevel = Math.max(1, Math.min(9, Number.parseInt(tocEl.dataset.tocMaxLevel ?? "3", 10) || 3));
  return {
    presetId,
    tabLeader,
    showPageNumbers,
    rightAlignPageNumbers,
    maxLevel,
    shouldPageBreakAfter: false,
    tagLevelOverrides: parseSavedTagLevelOverrides(tocEl.dataset.tocTagOverrides)
  };
}

/** 扫描编辑器文档中的标题与 1~9 级目录段落，计算真实页码，生成结构化目录 HTML 块。 */
export function buildFormattedTocBlockHtml(pageEl: HTMLElement, opts: TocGenerationOptions): { html: string; count: number } {
  const pageMap = estimateHeadingPageMap(pageEl);
  const allHeadings = Array.from(pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6, [data-wo-outline-level]"));
  const rows: string[] = [];
  allHeadings.forEach((headingEl, idx) => {
    const mappedLevel = readHeadingTocLevel(headingEl, opts.tagLevelOverrides);
    if (mappedLevel <= 0 || mappedLevel > opts.maxLevel) return;
    if (!headingEl.id) headingEl.id = `wo-toc-anchor-${idx + 1}`;
    const rawHeadingText = (headingEl.textContent ?? "").trim() || `Section ${idx + 1}`;
    const outlineMarker = (headingEl.dataset.woHeadingMarker ?? "").trim();
    const displayHeading = outlineMarker && !rawHeadingText.startsWith(outlineMarker)
      ? `${outlineMarker} ${rawHeadingText}`
      : rawHeadingText;
    const titleText = escapeTocHtml(displayHeading);
    const pageNum = resolveElementPageNumber(pageEl, headingEl, pageMap);
    const indentPx = (mappedLevel - 1) * 18;
    const linkHtml = `<a href="#${escapeTocHtml(headingEl.id)}" style="color:inherit;text-decoration:none;">${titleText}</a>`;
    if (!opts.showPageNumbers) {
      rows.push(`<div data-toc-target="${escapeTocHtml(headingEl.id)}" data-toc-level="${mappedLevel}" style="padding-left:${indentPx}px;line-height:1.75;font-size:12px;">${linkHtml}</div>`);
      return;
    }
    const leaderText = opts.tabLeader ? opts.tabLeader.repeat(48) : "";
    const leaderSpan = opts.rightAlignPageNumbers && leaderText
      ? `<span style="flex:1;overflow:hidden;white-space:nowrap;color:#94a3b8;margin:0 8px;">${leaderText}</span>`
      : `<span style="flex:1;"></span>`;
    rows.push(
      `<div data-toc-target="${escapeTocHtml(headingEl.id)}" data-toc-level="${mappedLevel}" style="display:flex;align-items:baseline;padding-left:${indentPx}px;line-height:1.75;font-size:12px;"><span>${linkHtml}</span>${leaderSpan}<span data-toc-page="1">${pageNum}</span></div>`
    );
  });
  const bodyRows = rows.length > 0 ? rows.join("") : `<div style="color:#64748b;font-size:12px;">${t("writer.tocDlg.emptyHeadingsPlaceholder")}</div>`;
  const tocBorder =
    opts.presetId === "modern"
      ? "border-left:3px solid #3662ec;background:#f8fafc;"
      : opts.presetId === "simple"
        ? "border-bottom:1px solid #cbd5e1;background:transparent;"
        : "border:1px solid #cbd5e1;background:#f8fafc;";
  const breakTag = opts.shouldPageBreakAfter ? `<div data-wo-page-break="page" data-wo-break="pageBreak" contenteditable="false" class="wo-page-break"></div>` : "";
  const blockHtml = `<div ${serializeTocDataAttrs(opts)} contenteditable="false" style="margin:12px 0;padding:12px 16px;${tocBorder}border-radius:4px;"><div style="font-size:15px;font-weight:700;margin-bottom:8px;">${t("writer.tocDlg.headingTitle")}</div>${bodyRows}</div>${breakTag}`;
  return { html: blockHtml, count: rows.length };
}

function openTocOptionsDialog(opts: TocGenerationOptions, onUpdated: () => void): void {
  const inputs: Array<{ tag: string; input: HTMLInputElement }> = [];
  const body = document.createElement("div");
  body.dataset.objectName = "DlgContentsOptions";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  for (let level = 1; level <= 6; level += 1) {
    const tag = `h${level}`;
    const inp = Object.assign(document.createElement("input"), {
      type: "number",
      min: "0",
      max: "9",
      value: String(opts.tagLevelOverrides[tag] ?? (level <= opts.maxLevel ? level : 0))
    });
    inp.dataset.objectName = `tocMap_${tag}`;
    inp.style.cssText = "width:64px;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;";
    inputs.push({ tag, input: inp });
    const row = document.createElement("div");
    row.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
    row.append(document.createTextNode(t("writer.tocDlg.headingLevelItem", { level })), inp);
    body.appendChild(row);
  }
  openWriterFormDialog({
    title: t("writer.tocDlg.optionsTitle"),
    dialogId: "wo-toc-options-dialog",
    body,
    widthPx: 300,
    onConfirm: () => {
      for (const item of inputs) {
        opts.tagLevelOverrides[item.tag] = Math.max(0, Math.min(9, Number.parseInt(item.input.value, 10) || 0));
      }
      onUpdated();
      return true;
    }
  });
}

function makeLabeledField(labelText: string, ctrl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrl);
  return row;
}

function buildTocDialogBody(opts: TocGenerationOptions): { body: HTMLElement; syncState: () => void } {
  const showChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: opts.showPageNumbers });
  const rightChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: opts.rightAlignPageNumbers });
  const leaderSel = document.createElement("select");
  leaderSel.dataset.objectName = "cmbTocLeader";
  for (const [val, txt] of [[".", "........"], ["-", "--------"], ["_", "________"], ["", t("writer.tocDlg.leaderNone")]] as const) {
    leaderSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: txt, selected: val === opts.tabLeader }));
  }
  const levelInput = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "9", value: String(opts.maxLevel) });
  levelInput.dataset.objectName = "spinShowLevel";
  levelInput.style.cssText = "width:64px;height:24px;border:1px solid #cbd5e1;border-radius:3px;";
  const optionsBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.tocDlg.optionsBtn") });
  optionsBtn.dataset.objectName = "btnTocOptions";
  optionsBtn.addEventListener("click", () => openTocOptionsDialog(opts, () => undefined));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgContents";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const showLbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;" });
  showLbl.append(showChk, document.createTextNode(t("writer.tocDlg.showPageNumbers")));
  const rightLbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;" });
  rightLbl.append(rightChk, document.createTextNode(t("writer.tocDlg.rightAlign")));
  body.append(showLbl, rightLbl, makeLabeledField(t("writer.tocDlg.tabLeaderLabel"), leaderSel), makeLabeledField(t("writer.tocDlg.showLevelsLabel"), levelInput), optionsBtn);
  const syncState = (): void => {
    opts.showPageNumbers = showChk.checked;
    opts.rightAlignPageNumbers = rightChk.checked;
    opts.tabLeader = leaderSel.value as TocGenerationOptions["tabLeader"];
    opts.maxLevel = Math.max(1, Math.min(9, Number.parseInt(levelInput.value, 10) || 3));
  };
  return { body, syncState };
}

export function insertOrReplaceTocWithRealLayout(
  pageEl: HTMLElement,
  opts: TocGenerationOptions,
  onInsertTocHtml: (html: string) => void
): number {
  const existingBefore = pageEl.querySelector<HTMLElement>("[data-wo-toc='1']");
  const hasAdjacentBreak = Boolean(existingBefore?.nextElementSibling?.hasAttribute("data-wo-page-break"));
  const firstPassOpts: TocGenerationOptions = {
    ...opts,
    shouldPageBreakAfter: opts.shouldPageBreakAfter && !hasAdjacentBreak
  };
  const firstBuilt = buildFormattedTocBlockHtml(pageEl, firstPassOpts);
  if (existingBefore) existingBefore.outerHTML = firstBuilt.html;
  else onInsertTocHtml(firstBuilt.html);
  externalSyncRelayoutTrigger?.();
  const mountedToc = pageEl.querySelector<HTMLElement>("[data-wo-toc='1']");
  if (!mountedToc) return firstBuilt.count;
  const secondBuilt = buildFormattedTocBlockHtml(pageEl, { ...opts, shouldPageBreakAfter: false });
  mountedToc.outerHTML = secondBuilt.html;
  externalSyncRelayoutTrigger?.();
  return secondBuilt.count;
}

/** 打开对照原版的「目录」设置对话框，并生成插入或替换当前目录区块。 */
export function openWriterTocDialog(
  pageEl: HTMLElement,
  shouldPageBreakAfter: boolean,
  onInsertTocHtml: (html: string) => void
): void {
  const existingToc = pageEl.querySelector<HTMLElement>("[data-wo-toc='1']");
  const baseOpts = existingToc ? readTocOptionsFromElement(existingToc) : DEFAULT_TOC_OPTIONS;
  const opts: TocGenerationOptions = {
    ...baseOpts,
    shouldPageBreakAfter,
    tagLevelOverrides: { ...baseOpts.tagLevelOverrides }
  };
  const { body, syncState } = buildTocDialogBody(opts);
  openWriterFormDialog({
    title: t("writer.tocDlg.title"),
    dialogId: "wo-toc-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      syncState();
      const insertedCount = insertOrReplaceTocWithRealLayout(pageEl, opts, onInsertTocHtml);
      showCommandExecutionToast(t("writer.tocDlg.insertedToast", { count: insertedCount }));
      return true;
    }
  });
}
