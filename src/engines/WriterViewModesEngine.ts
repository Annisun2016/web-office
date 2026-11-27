/**
 * 视图模式与辅助交互引擎：
 * - 全屏阅读模式（隐藏顶栏/功能区/状态栏 + 右上角退出悬浮钮 + Esc 退出）
 * - 沉浸写作模式（4 套护眼/羊皮纸/夜间主题条 + 实时正文字数，不改写源测量 maxWidth）
 * - 无边框表格虚框（仅对无边框单元格显示非打印虚框，不污染源 DOM、不覆盖实线边框）
 * - 审阅四态显示模式（final_markup / final / original_markup / original）
 * - 页面视图文本框/形状/艺术字双击内联文字编辑弹窗
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";

export type DisplayForReviewMode = "final_markup" | "final" | "original_markup" | "original";
export type ComposeThemeId = "day" | "sepia" | "green" | "night";

const FULLSCREEN_EXIT_BTN_ID = "wo-fullscreen-exit-btn";
const COMPOSE_BAR_ID = "wo-compose-assist-bar";
const COMPOSE_THEME_COLORS: Readonly<Record<ComposeThemeId, { viewportBg: string; paperBg: string; textHex: string }>> = {
  day: { viewportBg: "#f1f5f9", paperBg: "#ffffff", textHex: "#0f172a" },
  sepia: { viewportBg: "#f4ecd8", paperBg: "#fdf6e3", textHex: "#3b2f2f" },
  green: { viewportBg: "#dcefe0", paperBg: "#cce8cf", textHex: "#14301d" },
  night: { viewportBg: "#0f172a", paperBg: "#1e293b", textHex: "#e2e8f0" }
};

let isBorderlessGridShown = false;
let activeReviewDisplayMode: DisplayForReviewMode = "final_markup";
let activeComposeTheme: ComposeThemeId = "sepia";
let hasEscListenerBound = false;

function ensureFullScreenEscListener(): void {
  if (hasEscListenerBound || typeof window === "undefined") return;
  hasEscListenerBound = true;
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.body.classList.contains("wo-writer-fullscreen-reading")) {
      exitWriterFullScreenMode();
    }
  });
}

/** 退出应用内全屏阅读模式并移除悬浮退出按钮。 */
export function exitWriterFullScreenMode(): void {
  document.body.classList.remove("wo-writer-fullscreen-reading");
  document.getElementById(FULLSCREEN_EXIT_BTN_ID)?.remove();
  if (typeof document !== "undefined" && document.fullscreenElement && document.exitFullscreen) {
    void document.exitFullscreen().catch((err: unknown) => {
      showCommandExecutionToast(String(err));
    });
  }
}

/** 切换全屏显示模式：收起顶部壳层、功能区与状态栏，挂载右上角退出按钮。 */
export function toggleWriterFullScreenMode(): boolean {
  ensureFullScreenEscListener();
  const isNowFull = !document.body.classList.contains("wo-writer-fullscreen-reading");
  if (!isNowFull) {
    exitWriterFullScreenMode();
    return false;
  }
  document.body.classList.add("wo-writer-fullscreen-reading");
  document.getElementById(FULLSCREEN_EXIT_BTN_ID)?.remove();
  const exitBtn = document.createElement("button");
  exitBtn.id = FULLSCREEN_EXIT_BTN_ID;
  exitBtn.type = "button";
  exitBtn.className = "wo-fullscreen-exit-pill";
  exitBtn.textContent = t("writer.viewModes.exitFullScreen");
  exitBtn.addEventListener("click", () => exitWriterFullScreenMode());
  document.body.appendChild(exitBtn);
  return true;
}

export function isWriterFullScreenActive(): boolean {
  return typeof document !== "undefined" && document.body.classList.contains("wo-writer-fullscreen-reading");
}

function applyComposeThemeVisuals(viewportEl: HTMLElement, themeId: ComposeThemeId, onRefreshDecorations: () => void): void {
  activeComposeTheme = themeId;
  const spec = COMPOSE_THEME_COLORS[themeId];
  viewportEl.dataset.composeTheme = themeId;
  viewportEl.style.backgroundColor = spec.viewportBg;
  viewportEl.style.setProperty("--wo-compose-paper-bg", spec.paperBg);
  viewportEl.style.setProperty("--wo-compose-paper-fg", spec.textHex);
  onRefreshDecorations();
}

export function getActiveComposePaperBackground(pageEl: HTMLElement): string | undefined {
  const viewportEl = pageEl.parentElement;
  if (!viewportEl || !viewportEl.classList.contains("wo-compose-active")) return undefined;
  return COMPOSE_THEME_COLORS[activeComposeTheme].paperBg;
}

export function exitWriterComposeMode(pageEl: HTMLElement, onRefreshDecorations: () => void): void {
  const viewportEl = pageEl.parentElement;
  pageEl.classList.remove("wo-focus-compose-mode");
  if (viewportEl) {
    viewportEl.classList.remove("wo-compose-active");
    delete viewportEl.dataset.composeTheme;
    viewportEl.style.removeProperty("background-color");
    viewportEl.style.removeProperty("--wo-compose-paper-bg");
    viewportEl.style.removeProperty("--wo-compose-paper-fg");
  }
  document.getElementById(COMPOSE_BAR_ID)?.remove();
  onRefreshDecorations();
}

export function refreshComposeBarWordCount(pageEl: HTMLElement): void {
  const badge = document.querySelector<HTMLElement>(`#${COMPOSE_BAR_ID} [data-compose-word-count="1"]`);
  if (!badge) return;
  const count = (pageEl.innerText || "").replace(/\s+/g, "").length;
  badge.textContent = t("writer.viewModes.liveWordCount", { count });
}

function buildComposeTopBar(pageEl: HTMLElement, viewportEl: HTMLElement, onRefreshDecorations: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.id = COMPOSE_BAR_ID;
  bar.dataset.woUiChrome = "1";
  bar.className = "wo-compose-top-bar";
  const titleEl = Object.assign(document.createElement("strong"), { textContent: t("writer.viewModes.composeTitle") });
  const countEl = document.createElement("div");
  countEl.dataset.composeWordCount = "1";
  const themeGroup = document.createElement("div");
  themeGroup.style.cssText = "display:flex;gap:6px;align-items:center;";
  const themes: ReadonlyArray<readonly [ComposeThemeId, string]> = [
    ["day", t("writer.viewModes.themeDay")],
    ["sepia", t("writer.viewModes.themeSepia")],
    ["green", t("writer.viewModes.themeGreen")],
    ["night", t("writer.viewModes.themeNight")]
  ];
  for (const [themeId, labelText] of themes) {
    const btn = Object.assign(document.createElement("button"), {
      type: "button",
      className: "shell-action-pill",
      textContent: labelText
    });
    btn.dataset.composeThemeBtn = themeId;
    btn.addEventListener("click", () => applyComposeThemeVisuals(viewportEl, themeId, onRefreshDecorations));
    themeGroup.appendChild(btn);
  }
  const exitBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.viewModes.exitCompose")
  });
  exitBtn.addEventListener("click", () => {
    exitWriterComposeMode(pageEl, onRefreshDecorations);
    showCommandExecutionToast(t("writer.photoTools.composeModeOffToast"));
  });
  bar.append(titleEl, themeGroup, countEl, exitBtn);
  return bar;
}

/** 切换沉浸写作模式（不篡改源 #wo-writer-active-page 几何宽度，保障克隆测量准确）。 */
export function toggleWriterComposeMode(pageEl: HTMLElement, onRefreshDecorations: () => void): boolean {
  const viewportEl = pageEl.parentElement;
  if (!viewportEl) return false;
  if (viewportEl.classList.contains("wo-compose-active")) {
    exitWriterComposeMode(pageEl, onRefreshDecorations);
    showCommandExecutionToast(t("writer.photoTools.composeModeOffToast"));
    return false;
  }
  pageEl.classList.add("wo-focus-compose-mode");
  viewportEl.classList.add("wo-compose-active");
  document.getElementById(COMPOSE_BAR_ID)?.remove();
  viewportEl.insertBefore(buildComposeTopBar(pageEl, viewportEl, onRefreshDecorations), viewportEl.firstChild);
  applyComposeThemeVisuals(viewportEl, activeComposeTheme, onRefreshDecorations);
  refreshComposeBarWordCount(pageEl);
  showCommandExecutionToast(t("writer.photoTools.composeModeOnToast"));
  return true;
}

export function isBorderlessTableGridlinesEnabled(): boolean {
  return isBorderlessGridShown;
}

/** 切换无边框表格辅助虚框显示（仅挂载外层状态类，不修改源 table DOM）。 */
export function toggleBorderlessTableGridlines(pageEl: HTMLElement): boolean {
  isBorderlessGridShown = !isBorderlessGridShown;
  pageEl.classList.toggle("wo-show-table-gridlines", isBorderlessGridShown);
  showCommandExecutionToast(
    t(isBorderlessGridShown ? "writer.viewModes.tableGridlinesOnToast" : "writer.viewModes.tableGridlinesOffToast")
  );
  return isBorderlessGridShown;
}

export function getDisplayForReviewMode(): DisplayForReviewMode {
  return activeReviewDisplayMode;
}

export function setDisplayForReviewMode(pageEl: HTMLElement, mode: DisplayForReviewMode): void {
  activeReviewDisplayMode = mode;
  pageEl.dataset.woReviewDisplayMode = mode;
  const shouldHideMarkup = mode === "final" || mode === "original";
  pageEl.classList.toggle("wo-hide-review-markup", shouldHideMarkup);
}

/** 双击页面视图内的形状/文本框/艺术字时，打开内嵌文字编辑框并写回源节点。 */
export function openInlineShapeTextEditor(
  targetShapeEl: HTMLElement,
  onMutated: () => void
): void {
  const svgTextNode = targetShapeEl.querySelector("svg text");
  const currentText = (svgTextNode ? svgTextNode.textContent : targetShapeEl.textContent) ?? "";
  const textarea = document.createElement("textarea");
  textarea.dataset.objectName = "shapeInlineTextInput";
  textarea.value = currentText.trim();
  textarea.rows = 4;
  textarea.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:8px;font-size:13px;box-sizing:border-box;resize:vertical;";
  const body = document.createElement("div");
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.appendChild(textarea);

  openWriterFormDialog({
    title: t("writer.viewModes.editShapeTextTitle"),
    dialogId: "wo-shape-text-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      const nextVal = textarea.value;
      if (svgTextNode) {
        svgTextNode.textContent = nextVal;
      } else if (targetShapeEl.querySelector("svg")) {
        let overlaySpan = targetShapeEl.querySelector<HTMLElement>("[data-wo-shape-caption='1']");
        if (!overlaySpan) {
          overlaySpan = document.createElement("div");
          overlaySpan.dataset.woShapeCaption = "1";
          overlaySpan.style.cssText = "font-size:10.5pt;color:#1e293b;margin-top:4px;text-align:center;";
          targetShapeEl.appendChild(overlaySpan);
        }
        overlaySpan.textContent = nextVal;
      } else {
        targetShapeEl.textContent = nextVal;
      }
      onMutated();
      return true;
    }
  });
}
