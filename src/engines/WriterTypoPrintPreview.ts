import { getActiveEditorWatermarkText } from "../docspace/editorWatermarkAndGuards";
import { t } from "../i18n";
import {
  CanvasTypoMeasurer,
  NORMAL_DOTM_SETTINGS,
  DEFAULT_KINSOKU,
  buildTypoSectionFromPageSetup,
  ensureTypoFontsLoaded,
  exportTypoPagesToVectorPdfBytes,
  extractTypoFlowFromPage,
  getBodyHeightTw,
  getBodyWidthTw,
  isVerticalSectionDirection,
  computeTypoLineNumbers,
  paginateTypoFlow,
  readWatermarkText,
  renderTypoPage,
  resolveCssFontFamily,
  type TypoFlowBlock,
  type TypoLayoutEnvironment,
  type TypoPage,
  type TypoPageDecorations,
  type TypoPageSetupInput,
  type TypoTextMeasurer
} from "./typo";

/**
 * 文字「打印预览」(快速访问工具栏 Print，Ctrl+Alt+P)：由 排版引擎 排版并物理分页的只读纸张视图。
 * 预览内容与打印输出一致：打印时仅输出预览纸张，@page 尺寸取当前纸张、边距 0。
 */

export interface WriterTypoPreviewInput {
  pageSetup: TypoPageSetupInput;
  decorations: Omit<TypoPageDecorations, "watermarkText" | "showCropMarks">;
}

export interface WriterTypoPreviewResult {
  pageCount: number;
  pages: TypoPage[];
  fontReport: { loaded: string[]; failed: string[] };
}

const OVERLAY_ID = "wo-typo-print-preview";
const PRINT_STYLE_ID = "wo-typo-print-page-style";
const ZOOM_OPTIONS = [50, 75, 100, 125, 150];
const DEFAULT_ZOOM_PERCENT = 100;
const MM_PER_TWIP = 25.4 / 1440;

export function collectFlowFontFamilies(blocks: TypoFlowBlock[]): string[] {
  const names = new Set<string>(["SimSun", "Calibri", "Carlito"]);
  const addChain = (logical: string, isEastAsian: boolean): void => {
    resolveCssFontFamily(logical, isEastAsian).split(",").forEach((nodeItem) => names.add(nodeItem.trim().replace(/^"|"$/g, "")));
  };
  for (const block of blocks) {
    if (block.kind !== "paragraph") continue;
    for (const run of block.paragraph.runs) {
      addChain(run.props.eastAsiaFont, true);
      addChain(run.props.asciiFont, false);
    }
  }
  return Array.from(names);
}

export function createWriterTypoEnvironment(pageSetup: TypoPageSetupInput, measurer: TypoTextMeasurer = new CanvasTypoMeasurer()): TypoLayoutEnvironment {
  const section = buildTypoSectionFromPageSetup(pageSetup);
  const baseSpanTw = isVerticalSectionDirection(section.writingDirection)
    ? getBodyHeightTw(section)
    : getBodyWidthTw(section);
  const tabTw = pageSetup.defaultTabStopTw && pageSetup.defaultTabStopTw > 0
    ? pageSetup.defaultTabStopTw
    : NORMAL_DOTM_SETTINGS.defaultTabStopTw;
  return {
    section,
    settings: { ...NORMAL_DOTM_SETTINGS, defaultTabStopTw: tabTw },
    kinsokuRules: DEFAULT_KINSOKU,
    measurer,
    columnWidthTw: pageSetup.columns?.widthsTw[0] ?? baseSpanTw,
    columns: pageSetup.columns
  };
}

function resolveEffectiveWriterWatermark(pageEl: HTMLElement): string {
  const docWatermark = readWatermarkText(pageEl).trim();
  const activeVdrWatermark = getActiveEditorWatermarkText().trim();
  if (!activeVdrWatermark) return docWatermark;
  if (!docWatermark || docWatermark === activeVdrWatermark) return activeVdrWatermark;
  return `${docWatermark} · ${activeVdrWatermark}`;
}

export async function exportWriterPageToVectorPdfBytes(
  pageEl: HTMLElement,
  input: WriterTypoPreviewInput
): Promise<Uint8Array> {
  const blocks = extractTypoFlowFromPage(pageEl);
  await ensureTypoFontsLoaded(collectFlowFontFamilies(blocks));
  const env = createWriterTypoEnvironment(input.pageSetup);
  const pages = paginateTypoFlow(blocks, env);
  const deco: TypoPageDecorations = {
    ...input.decorations,
    watermarkText: resolveEffectiveWriterWatermark(pageEl),
    showCropMarks: false
  };
  return exportTypoPagesToVectorPdfBytes(pages, env, deco);
}

function installPrintPageStyle(env: TypoLayoutEnvironment): void {
  document.getElementById(PRINT_STYLE_ID)?.remove();
  const style = document.createElement("style");
  style.id = PRINT_STYLE_ID;
  const wMm = (env.section.pageWidthTw * MM_PER_TWIP).toFixed(2);
  const hMm = (env.section.pageHeightTw * MM_PER_TWIP).toFixed(2);
  style.textContent = `@page { size: ${wMm}mm ${hMm}mm; margin: 0; }`;
  document.head.appendChild(style);
}

export function closeWriterTypoPrintPreview(): void {
  document.getElementById(OVERLAY_ID)?.remove();
  document.getElementById(PRINT_STYLE_ID)?.remove();
  document.body.classList.remove("wo-typo-preview-open");
}

function buildZoomSelect(pagesHost: HTMLElement): HTMLSelectElement {
  const select = document.createElement("select");
  select.className = "wo-typo-preview-zoom";
  select.title = t("writer.printPreview.zoomTip");
  for (const pct of ZOOM_OPTIONS) {
    select.appendChild(Object.assign(document.createElement("option"), { value: String(pct), textContent: `${pct}%`, selected: pct === DEFAULT_ZOOM_PERCENT }));
  }
  select.addEventListener("change", () => {
    pagesHost.style.zoom = String(Number(select.value) / 100);
  });
  return select;
}

function buildToolbar(pagesHost: HTMLElement, statusEl: HTMLElement): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "wo-typo-preview-toolbar";
  const title = Object.assign(document.createElement("strong"), { textContent: t("writer.printPreview.title") });
  const printBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "ribbon-file-menu-btn",
    textContent: t("writer.printPreview.printDirectly")
  });
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.common.closeWithEsc")
  });
  printBtn.addEventListener("click", () => window.print());
  closeBtn.addEventListener("click", closeWriterTypoPrintPreview);
  bar.append(title, statusEl, buildZoomSelect(pagesHost), printBtn, closeBtn);
  return bar;
}

function buildOverlayShell(): { overlay: HTMLElement; pagesHost: HTMLElement; statusEl: HTMLElement } {
  closeWriterTypoPrintPreview();
  const overlay = document.createElement("div");
  overlay.id = OVERLAY_ID;
  overlay.tabIndex = -1;
  const pagesHost = document.createElement("div");
  pagesHost.className = "wo-typo-preview-pages";
  const statusEl = Object.assign(document.createElement("span"), {
    className: "wo-typo-preview-status",
    textContent: t("writer.printPreview.loadingStatus")
  });
  overlay.append(buildToolbar(pagesHost, statusEl), pagesHost);
  overlay.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeWriterTypoPrintPreview();
  });
  document.body.appendChild(overlay);
  document.body.classList.add("wo-typo-preview-open");
  overlay.focus();
  return { overlay, pagesHost, statusEl };
}

function describeStatus(pageCount: number, failedFonts: string[]): string {
  const fontNote =
    failedFonts.length > 0
      ? t("writer.printPreview.fontFallbackNote", { count: failedFonts.length })
      : "";
  return t("writer.printPreview.readyStatus", { pages: pageCount, fontNote });
}

/** 打开打印预览；返回分页结果 (便于状态栏与自动化校验读取页数)。 */
export async function openWriterTypoPrintPreview(editorPageEl: HTMLElement, input: WriterTypoPreviewInput): Promise<WriterTypoPreviewResult> {
  const shell = buildOverlayShell();
  const blocks = extractTypoFlowFromPage(editorPageEl);
  const fontReport = await ensureTypoFontsLoaded(collectFlowFontFamilies(blocks));
  const env = createWriterTypoEnvironment(input.pageSetup);
  const pages = paginateTypoFlow(blocks, env);
  const decorations: TypoPageDecorations = {
    ...input.decorations,
    watermarkText: resolveEffectiveWriterWatermark(editorPageEl),
    showCropMarks: false
  };
  const lineNumbers = computeTypoLineNumbers(pages, decorations.lineNumbering);
  pages.forEach((page, pageIdx) => shell.pagesHost.appendChild(renderTypoPage(page, pages.length, env, decorations, lineNumbers?.[pageIdx] ?? null)));
  installPrintPageStyle(env);
  shell.statusEl.textContent = describeStatus(pages.length, fontReport.failed);
  shell.overlay.dataset.pageCount = String(pages.length);
  return { pageCount: pages.length, pages, fontReport };
}
