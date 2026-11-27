/**
 * 视图 → 拆分窗口（水平拆分 / 纵向分割 / 取消拆分）。
 * 依据见 docs/writer-provenance.json 的 Split Window 条目。
 */

import { t } from "../i18n";
import { sanitizeImportedHtml } from "./HtmlSanitizer";

export type SplitWindowMode = "none" | "horizontal" | "vertical";

const SPLIT_PANE_ID = "wo-writer-split-pane";
const HEADER_CSS =
  "display:flex;align-items:center;justify-content:space-between;padding:6px 12px;background:var(--shell-bg, #f8fafc);border-bottom:1px solid var(--border-color, #cbd5e1);font-size:12px;color:var(--text-primary, #1e293b);";
const BODY_CSS = "flex:1;overflow:auto;padding:16px 24px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);line-height:1.6;";
const HORZ_PANE_CSS =
  "position:sticky;bottom:0;margin-top:auto;align-self:stretch;flex-shrink:0;width:100%;height:240px;border-top:3px solid var(--border-color, #cbd5e1);background:var(--shell-bg, #f8fafc);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;z-index:11;";
const VERT_PANE_CSS =
  "width:42%;min-width:280px;flex-shrink:0;border-left:3px solid var(--border-color, #cbd5e1);background:var(--shell-bg, #f8fafc);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;overflow:hidden;";

let activeSplitMode: SplitWindowMode = "none";

export function getWriterSplitWindowMode(): SplitWindowMode {
  return activeSplitMode;
}

function getSplitTitleKey(mode: Exclude<SplitWindowMode, "none">): string {
  return mode === "horizontal" ? "writer.splitWindow.horizontalTitle" : "writer.splitWindow.verticalTitle";
}

function updateSplitPaneInPlace(pane: HTMLElement, mode: Exclude<SplitWindowMode, "none">, pageEl: HTMLElement): void {
  const titleEl = pane.querySelector<HTMLElement>('[data-role="split-title"]');
  const cancelBtn = pane.querySelector<HTMLElement>('[data-action="cancel-split"]');
  const bodyEl = pane.querySelector<HTMLElement>(".wo-split-mirror-body");
  if (titleEl) titleEl.textContent = t(getSplitTitleKey(mode));
  if (cancelBtn) cancelBtn.textContent = t("writer.splitWindow.cancelSplitting");
  if (!bodyEl) return;
  const savedTop = bodyEl.scrollTop;
  const savedLeft = bodyEl.scrollLeft;
  bodyEl.innerHTML = sanitizeImportedHtml(pageEl.innerHTML);
  bodyEl.scrollTop = savedTop;
  bodyEl.scrollLeft = savedLeft;
}

function createSplitPaneElement(mode: Exclude<SplitWindowMode, "none">, pageEl: HTMLElement): HTMLElement {
  const pane = document.createElement("aside");
  pane.id = SPLIT_PANE_ID;
  pane.dataset.woFindIgnore = "1";
  pane.dataset.splitDir = mode;
  pane.style.cssText = mode === "horizontal" ? HORZ_PANE_CSS : VERT_PANE_CSS;

  const header = document.createElement("div");
  header.style.cssText = HEADER_CSS;
  const titleEl = document.createElement("strong");
  titleEl.dataset.role = "split-title";
  titleEl.textContent = t(getSplitTitleKey(mode));

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "shell-action-pill";
  cancelBtn.dataset.action = "cancel-split";
  cancelBtn.textContent = t("writer.splitWindow.cancelSplitting");
  cancelBtn.addEventListener("click", () => {
    activeSplitMode = "none";
    pane.remove();
  });
  header.append(titleEl, cancelBtn);

  const mirrorBody = document.createElement("div");
  mirrorBody.className = "wo-split-mirror-body";
  mirrorBody.style.cssText = BODY_CSS;
  mirrorBody.innerHTML = sanitizeImportedHtml(pageEl.innerHTML);
  pane.append(header, mirrorBody);
  return pane;
}

export function syncWriterSplitWindowPane(pageEl: HTMLElement): void {
  const existing = document.getElementById(SPLIT_PANE_ID);
  if (activeSplitMode === "none") {
    existing?.remove();
    return;
  }
  if (existing && existing.dataset.splitDir === activeSplitMode) {
    updateSplitPaneInPlace(existing, activeSplitMode, pageEl);
    return;
  }
  existing?.remove();
  const viewportEl = pageEl.parentElement;
  const outerHost = viewportEl?.parentElement;
  if (!viewportEl || !outerHost) return;

  const pane = createSplitPaneElement(activeSplitMode, pageEl);
  if (activeSplitMode === "horizontal") viewportEl.appendChild(pane);
  else outerHost.insertBefore(pane, viewportEl.nextSibling);
}

export function applyWriterSplitWindowCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "horzsplitwindow" || normCmd === "windowmenuhorzsplitwindow") {
    activeSplitMode = activeSplitMode === "horizontal" ? "none" : "horizontal";
    syncWriterSplitWindowPane(pageEl);
    return true;
  }
  if (normCmd === "vertsplitwindow" || normCmd === "windowmenuvertsplitwindow") {
    activeSplitMode = activeSplitMode === "vertical" ? "none" : "vertical";
    syncWriterSplitWindowPane(pageEl);
    return true;
  }
  if (normCmd === "split window" || normCmd === "splitwindow") {
    activeSplitMode = activeSplitMode === "none" ? "horizontal" : "none";
    syncWriterSplitWindowPane(pageEl);
    return true;
  }
  return false;
}
