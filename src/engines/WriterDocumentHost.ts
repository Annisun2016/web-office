/**
 * 文字组件多文档宿主桥接与比较源文档视图状态。
 * 供「比较」（新文档 / 原文档 / 修订后文档）读取工作区已打开文档、创建比较结果标签页，
 * 以及供「显示源文档」（隐藏源文档 / 显示原始文档 / 显示修订的文档 / 显示原始及修订的文档）渲染对照窗格。
 */

import { escapeHtmlText } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { sanitizeImportedHtml } from "./HtmlSanitizer";

export interface OpenWriterDocSnapshot {
  tabId: string;
  title: string;
  html: string;
}

export interface WriterDocumentHostBridge {
  listOpenWriterDocs: () => OpenWriterDocSnapshot[];
  openNewWriterTab: (title: string, html: string) => void;
  writeExistingWriterTab: (tabId: string, html: string) => boolean;
}

export type SourceDocDisplayMode = "none" | "original" | "revised" | "both";

export interface ComparedSourcePair {
  originalTitle: string;
  originalHtml: string;
  revisedTitle: string;
  revisedHtml: string;
}

const SOURCE_DOCS_PANE_ID = "wo-writer-source-docs-pane";

let hostBridge: WriterDocumentHostBridge | null = null;
let lastComparedPair: ComparedSourcePair | null = null;
let currentSourceDisplayMode: SourceDocDisplayMode = "none";

export function registerWriterDocumentHostBridge(bridge: WriterDocumentHostBridge): void {
  hostBridge = bridge;
}

export function listAvailableWriterDocs(fallbackPageEl: HTMLElement): OpenWriterDocSnapshot[] {
  if (hostBridge) return hostBridge.listOpenWriterDocs();
  return [{ tabId: "active-dom", title: t("writer.sourceDocs.currentDocFile"), html: fallbackPageEl.innerHTML }];
}

export function deliverComparedDocument(
  location: "new" | "original" | "revised",
  targetTabId: string | null,
  resultTitle: string,
  resultHtml: string,
  fallbackPageEl: HTMLElement
): void {
  if (location !== "new" && targetTabId && hostBridge?.writeExistingWriterTab(targetTabId, resultHtml)) {
    return;
  }
  if (location === "new" && hostBridge) {
    hostBridge.openNewWriterTab(resultTitle, resultHtml);
    return;
  }
  fallbackPageEl.innerHTML = resultHtml;
  fallbackPageEl.dispatchEvent(new Event("input", { bubbles: true }));
}

export function recordComparedSourcePair(pair: ComparedSourcePair): void {
  lastComparedPair = pair;
}

export function getComparedSourcePair(): ComparedSourcePair | null {
  return lastComparedPair;
}

export function getSourceDocDisplayMode(): SourceDocDisplayMode {
  return currentSourceDisplayMode;
}

export function setSourceDocDisplayMode(mode: SourceDocDisplayMode): void {
  currentSourceDisplayMode = mode;
}

function createSourceDocCard(headingText: string, htmlContent: string): HTMLElement {
  const section = document.createElement("section");
  section.style.cssText =
    "flex:1;min-height:140px;display:flex;flex-direction:column;border-bottom:1px solid var(--border-color, #cbd5e1);overflow:hidden;";
  const header = document.createElement("div");
  header.style.cssText =
    "padding:6px 10px;background:var(--shell-bg, #f8fafc);border-bottom:1px solid var(--border-color, #cbd5e1);font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);";
  header.textContent = headingText;
  const body = document.createElement("div");
  body.style.cssText = "flex:1;padding:10px 12px;overflow:auto;font-size:12px;line-height:1.6;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);";
  body.innerHTML = htmlContent
    ? sanitizeImportedHtml(htmlContent)
    : `<p style='color:var(--text-secondary, #64748b);'>${escapeHtmlText(t("writer.sourceDocs.emptyDoc"))}</p>`;
  section.append(header, body);
  return section;
}

function buildSourcePaneHeader(onClose: () => void): HTMLElement {
  const topBar = document.createElement("div");
  topBar.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:var(--shell-bg, #f8fafc);border-bottom:1px solid var(--border-color, #cbd5e1);";
  const titleEl = document.createElement("strong");
  titleEl.style.cssText = "font-size:12px;color:var(--text-primary, #1e293b);";
  titleEl.textContent = t("writer.sourceDocs.paneTitle");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "shell-action-pill";
  closeBtn.textContent = t("writer.common.hide");
  closeBtn.addEventListener("click", onClose);
  topBar.append(titleEl, closeBtn);
  return topBar;
}

/** 根据当前源文档显示模式在画布外层同步右侧源文档窗格。 */
export function syncWriterSourceDocumentsPane(pageEl: HTMLElement): void {
  document.getElementById(SOURCE_DOCS_PANE_ID)?.remove();
  if (currentSourceDisplayMode === "none") return;
  const outerHost = pageEl.parentElement?.parentElement;
  if (!outerHost) return;
  const pair: ComparedSourcePair = lastComparedPair ?? {
    originalTitle: t("writer.sourceDocs.originalSnapshot"),
    originalHtml: pageEl.innerHTML,
    revisedTitle: t("writer.sourceDocs.revisedSnapshot"),
    revisedHtml: pageEl.innerHTML
  };
  const pane = document.createElement("aside");
  pane.id = SOURCE_DOCS_PANE_ID;
  pane.dataset.woFindIgnore = "1";
  pane.dataset.sourceMode = currentSourceDisplayMode;
  pane.style.cssText =
    "width:320px;min-width:280px;border-left:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;overflow:hidden;";
  pane.appendChild(
    buildSourcePaneHeader(() => {
      currentSourceDisplayMode = "none";
      pane.remove();
    })
  );
  if (currentSourceDisplayMode === "original" || currentSourceDisplayMode === "both") {
    pane.appendChild(
      createSourceDocCard(t("writer.sourceDocs.originalCardHeading", { title: pair.originalTitle }), pair.originalHtml)
    );
  }
  if (currentSourceDisplayMode === "revised" || currentSourceDisplayMode === "both") {
    pane.appendChild(
      createSourceDocCard(t("writer.sourceDocs.revisedCardHeading", { title: pair.revisedTitle }), pair.revisedHtml)
    );
  }
  outerHost.appendChild(pane);
}
