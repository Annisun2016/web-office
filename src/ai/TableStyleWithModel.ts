/**
 * AI 美化表格 (B 类功能，表格工具 / 表格样式选项卡)：
 * 将当前选中表格的样本发给用户配置的模型，生成与内容场景匹配的配色和对齐方案，
 * 在预览面板展示美化效果，用户确认后写回文档并保留撤销栈。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
import { getActiveTableElement } from "../engines/WriterObjectAndTableEngine";
import { t } from "../i18n";
import {
  canMutateDocumentWithEmbeddedAi,
  guardAndPrepareAiDomWrite,
  isEmbeddedAiAllowedInCurrentSession
} from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";

const PANEL_ID = "wo-ai-proofread-panel";
const MAX_SAMPLE_ROWS = 6;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export interface TableStyleSpec {
  themeName: string;
  headerBg: string;
  headerColor: string;
  stripeBg: string;
  borderColor: string;
  isThreeLine: boolean;
  numericCols: number[];
}

/** 解析并严格校验模型返回的表格样式 JSON（只允许合法十六进制颜色，杜绝 CSS 注入）。 */
export function parseTableStyleSpec(rawText: string, colCount: number): TableStyleSpec {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.table.style.errNotJson"));
  }
  if (!parsedData || typeof parsedData !== "object") {
    throw new ModelGatewayError("format", t("ai.table.style.errInvalidStructure"));
  }
  const rec = parsedData as Record<string, unknown>;
  const themeName =
    typeof rec.themeName === "string" && rec.themeName.trim()
      ? rec.themeName.trim()
      : t("ai.table.style.defaultThemeName");
  const headerBg = typeof rec.headerBg === "string" ? rec.headerBg.trim() : "";
  const headerColor = typeof rec.headerColor === "string" ? rec.headerColor.trim() : "";
  const stripeBg = typeof rec.stripeBg === "string" ? rec.stripeBg.trim() : "";
  const borderColor = typeof rec.borderColor === "string" ? rec.borderColor.trim() : "";
  if (
    !HEX_COLOR_REGEX.test(headerBg) ||
    !HEX_COLOR_REGEX.test(headerColor) ||
    !HEX_COLOR_REGEX.test(stripeBg) ||
    !HEX_COLOR_REGEX.test(borderColor)
  ) {
    throw new ModelGatewayError("format", t("ai.table.style.errInvalidColor"));
  }
  const isThreeLine = Boolean(rec.threeLine);
  const rawCols = Array.isArray(rec.numericCols) ? rec.numericCols : [];
  const numericCols = rawCols.filter(
    (colIdx): colIdx is number =>
      typeof colIdx === "number" && Number.isInteger(colIdx) && colIdx >= 0 && colIdx < colCount
  );
  return { themeName, headerBg, headerColor, stripeBg, borderColor, isThreeLine, numericCols };
}

function applyCellBorderStyle(
  cellEl: HTMLTableCellElement,
  spec: TableStyleSpec,
  isHeaderRow: boolean,
  isLastRow: boolean
): void {
  if (!spec.isThreeLine) {
    cellEl.style.border = `1px solid ${spec.borderColor}`;
    return;
  }
  cellEl.style.borderLeft = "none";
  cellEl.style.borderRight = "none";
  cellEl.style.borderTop = isHeaderRow ? `2px solid ${spec.borderColor}` : "none";
  cellEl.style.borderBottom = isHeaderRow
    ? `1px solid ${spec.borderColor}`
    : isLastRow
      ? `2px solid ${spec.borderColor}`
      : "1px solid #eef2f6";
}

/** 将样式方案应用到给定的表格元素上。 */
export function applyStyleSpecToTable(tableEl: HTMLTableElement, spec: TableStyleSpec): void {
  tableEl.style.borderCollapse = "collapse";
  tableEl.style.width = tableEl.style.width || "100%";
  const numericSet = new Set(spec.numericCols);
  const rowList = Array.from(tableEl.rows);
  rowList.forEach((rowEl, rowIdx) => {
    const isHeaderRow = rowIdx === 0;
    const isLastRow = rowIdx === rowList.length - 1;
    const rowBg = isHeaderRow ? spec.headerBg : rowIdx % 2 === 0 ? spec.stripeBg : "#ffffff";
    Array.from(rowEl.cells).forEach((cellEl, colIdx) => {
      cellEl.style.padding = "6px 10px";
      cellEl.style.backgroundColor = rowBg;
      cellEl.style.color = isHeaderRow ? spec.headerColor : "#1f2329";
      cellEl.style.fontWeight = isHeaderRow ? "600" : "400";
      cellEl.style.textAlign = numericSet.has(colIdx) && !isHeaderRow ? "right" : "left";
      applyCellBorderStyle(cellEl, spec, isHeaderRow, isLastRow);
    });
  });
}

function extractTableSampleText(tableEl: HTMLTableElement): { sampleText: string; colCount: number } {
  const sampleRows = Array.from(tableEl.rows).slice(0, MAX_SAMPLE_ROWS);
  let colCount = 0;
  const lines = sampleRows.map((rowEl, i) => {
    const cells = Array.from(rowEl.cells).map((cellEl) => (cellEl.textContent ?? "").trim());
    if (cells.length > colCount) colCount = cells.length;
    return t("ai.table.style.sampleRowLine", { index: i + 1, cells: cells.join(" | ") });
  });
  return { sampleText: lines.join("\n"), colCount: Math.max(1, colCount) };
}

function describeStyleError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function commitStyledTable(
  article: HTMLElement,
  sourceTable: HTMLTableElement,
  styledClone: HTMLTableElement,
  themeName: string,
  onApplied: () => void
): void {
  if (!article.contains(sourceTable)) {
    showCommandExecutionToast(t("ai.table.style.tableMissingToast"));
    return;
  }
  if (!guardAndPrepareAiDomWrite()) return;
  article.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNode(sourceTable);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const isReplaced = document.execCommand("insertHTML", false, styledClone.outerHTML);
  if (!isReplaced) {
    sourceTable.replaceWith(styledClone.cloneNode(true));
  }
  onApplied();
  showCommandExecutionToast(t("ai.table.style.appliedToast", { themeName }));
}

function createStylePreviewShell(titleText: string): HTMLElement {
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:440px;max-height:72vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";
  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleSpan = Object.assign(document.createElement("span"), { textContent: titleText });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.common.close") });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleSpan, closeBtn);
  panel.appendChild(headerBar);
  return panel;
}

function showTableStylePreviewPanel(
  article: HTMLElement,
  sourceTable: HTMLTableElement,
  spec: TableStyleSpec,
  onApplied: () => void
): void {
  const panel = createStylePreviewShell(t("ai.table.style.previewTitle", { themeName: spec.themeName }));
  const styledClone = sourceTable.cloneNode(true) as HTMLTableElement;
  applyStyleSpecToTable(styledClone, spec);
  const previewWrap = document.createElement("div");
  previewWrap.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;overflow-x:auto;font-size:12px;";
  previewWrap.appendChild(styledClone);

  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end;gap:8px;";
  const applyBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.table.style.applyBtn") });
  applyBtn.addEventListener("click", () => {
    commitStyledTable(article, sourceTable, styledClone, spec.themeName, onApplied);
    panel.remove();
  });
  footerBar.appendChild(applyBtn);
  panel.append(previewWrap, footerBar);
  document.body.appendChild(panel);
}

async function confirmTableStyleSubmission(sampleRowCount: number): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.table.style.failedToast", { error: describeStyleError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.table.style.confirmSend", {
      rows: sampleRowCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.table.style.cancelledToast"));
    return false;
  }
  return true;
}

/** 入口：检查选中表格与模型配置、请求样式方案并打开预览面板。 */
export async function runAiTableStyle(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const activeTable = getActiveTableElement(article);
  if (!activeTable) {
    showCommandExecutionToast(t("ai.table.style.selectTableFirstToast"));
    return;
  }
  const sampleRowCount = Math.min(activeTable.rows.length, MAX_SAMPLE_ROWS);
  if (!(await confirmTableStyleSubmission(sampleRowCount))) return;
  const { sampleText, colCount } = extractTableSampleText(activeTable);
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.table.style.systemPrompt") },
    { role: "user", content: sampleText }
  ];
  showCommandExecutionToast(t("ai.table.style.generatingToast"));
  let spec: TableStyleSpec;
  try {
    spec = parseTableStyleSpec(await chatCompletion(messages), colCount);
  } catch (err) {
    showCommandExecutionToast(t("ai.table.style.failedToast", { error: describeStyleError(err) }));
    return;
  }
  showTableStylePreviewPanel(article, activeTable, spec, onApplied);
}
