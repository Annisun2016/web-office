/**
 * AI 文本转成表格 (B 类功能，docs/08 第 8.4 节)：
 * 将选中文本（无选区时为全文段落）交由用户配置的模型解析为二维表格结构，
 * 在预览面板中展示表格，用户确认后插入文档并保留浏览器撤销栈。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
import { insertHtmlAtActiveCaret } from "../engines/WriterSelectionEngine";
import { t } from "../i18n";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";
import { guardAndPrepareAiDomWrite, isEmbeddedAiAllowedInCurrentSession, canMutateDocumentWithEmbeddedAi } from "./ModelBackedControls";
import { targetParagraphs } from "./ProofreadWithModel";

const MAX_SOURCE_CHARS = 12_000;
const PANEL_ID = "wo-ai-proofread-panel";

export interface ParsedModelTable {
  headers: string[];
  rows: string[][];
}

function escapeHtmlCell(rawCell: string): string {
  return rawCell
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeStringRow(candidate: unknown): string[] | null {
  if (!Array.isArray(candidate)) {
    return null;
  }
  return candidate.map((cellVal) => {
    if (cellVal === null || cellVal === undefined) return "";
    if (typeof cellVal === "string" || typeof cellVal === "number" || typeof cellVal === "boolean") {
      return String(cellVal).trim();
    }
    return JSON.stringify(cellVal);
  });
}

function padParsedTable(headerCells: string[], normalizedRows: string[][], colCount: number): ParsedModelTable {
  const finalHeaders = Array.from(
    { length: colCount },
    (_, i) => headerCells[i] ?? t("ai.table.convert.defaultColumnHeader", { index: i + 1 })
  );
  const paddedRows = normalizedRows.map((rowCells) =>
    Array.from({ length: colCount }, (_, i) => rowCells[i] ?? "")
  );
  return { headers: finalHeaders, rows: paddedRows };
}

/** 解析并严格校验模型返回的表格 JSON，统一列宽。 */
export function parseModelTableJson(rawText: string): ParsedModelTable {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.table.convert.errNotJson"));
  }
  if (!parsedJson || typeof parsedJson !== "object") {
    throw new ModelGatewayError("format", t("ai.table.convert.errInvalidStructure"));
  }
  const record = parsedJson as { headers?: unknown; rows?: unknown };
  const headerCells = normalizeStringRow(record.headers ?? []);
  if (!headerCells || !Array.isArray(record.rows) || record.rows.length === 0) {
    throw new ModelGatewayError("format", t("ai.table.convert.errEmptyRows"));
  }
  const normalizedRows: string[][] = [];
  let colCount = headerCells.length;
  for (const rawRow of record.rows) {
    const rowCells = normalizeStringRow(rawRow);
    if (!rowCells) {
      throw new ModelGatewayError("format", t("ai.table.convert.errInvalidRowFormat"));
    }
    if (rowCells.length > colCount) colCount = rowCells.length;
    normalizedRows.push(rowCells);
  }
  if (colCount === 0) {
    throw new ModelGatewayError("format", t("ai.table.convert.errZeroColumns"));
  }
  return padParsedTable(headerCells, normalizedRows, colCount);
}

/** 将结构化表格数据渲染为编辑器标准表格 HTML。 */
export function buildModelTableHtml(tableData: ParsedModelTable): string {
  const headCellsHtml = tableData.headers
    .map(
      (headText) =>
        `<td style="border:1px solid #94a3b8;padding:6px 8px;background:#f2f4f8;font-weight:600;">${escapeHtmlCell(headText)}</td>`
    )
    .join("");
  const bodyRowsHtml = tableData.rows
    .map((rowCells) => {
      const cellsHtml = rowCells
        .map((cellText) => `<td style="border:1px solid #94a3b8;padding:6px 8px;">${escapeHtmlCell(cellText)}</td>`)
        .join("");
      return `<tr>${cellsHtml}</tr>`;
    })
    .join("");
  return `<table style="width:100%;border-collapse:collapse;margin:12px 0;"><tr>${headCellsHtml}</tr>${bodyRowsHtml}</table><p><br/></p>`;
}

function describeConvertError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function captureSourceTextAndRange(article: HTMLElement): { sourceText: string; savedRange: Range | null } {
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0 && article.contains(selection.anchorNode)) {
    const selectedText = selection.toString().trim();
    if (selectedText.length > 0) {
      return { sourceText: selectedText, savedRange: selection.getRangeAt(0).cloneRange() };
    }
  }
  const paragraphs = targetParagraphs(article);
  const joinedText = paragraphs.map((paraEl) => (paraEl.textContent ?? "").trim()).join("\n");
  const lastPara = paragraphs[paragraphs.length - 1] ?? null;
  let endRange: Range | null = null;
  if (lastPara) {
    endRange = document.createRange();
    endRange.setStartAfter(lastPara);
    endRange.collapse(true);
  }
  return { sourceText: joinedText, savedRange: endRange };
}

function commitTableIntoArticle(
  article: HTMLElement,
  tableData: ParsedModelTable,
  savedRange: Range | null,
  onApplied: () => void
): void {
  if (!guardAndPrepareAiDomWrite()) return;
  const tableHtml = buildModelTableHtml(tableData);
  article.focus({ preventScroll: true });
  if (savedRange && article.contains(savedRange.commonAncestorContainer)) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(savedRange);
  }
  const beforeHtml = article.innerHTML;
  const isInsertedByExec = document.execCommand("insertHTML", false, tableHtml);
  if (!isInsertedByExec && article.innerHTML === beforeHtml) {
    insertHtmlAtActiveCaret(article, tableHtml);
  }
  onApplied();
  showCommandExecutionToast(
    t("ai.table.convert.insertedToast", { rows: tableData.rows.length + 1, cols: tableData.headers.length })
  );
}

function createTablePreviewShell(titleText: string): HTMLElement {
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

function showTablePreviewPanel(
  article: HTMLElement,
  tableData: ParsedModelTable,
  savedRange: Range | null,
  onApplied: () => void
): void {
  const panel = createTablePreviewShell(
    t("ai.table.convert.previewTitle", { rows: tableData.rows.length, cols: tableData.headers.length })
  );
  const previewBox = document.createElement("div");
  previewBox.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;overflow-x:auto;font-size:12px;";
  previewBox.innerHTML = buildModelTableHtml(tableData);

  const footerBar = document.createElement("div");
  footerBar.style.cssText = "margin-top:8px;display:flex;justify-content:flex-end;gap:8px;";
  const insertBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t("ai.table.convert.insertBtn") });
  insertBtn.addEventListener("click", () => {
    commitTableIntoArticle(article, tableData, savedRange, onApplied);
    panel.remove();
  });
  footerBar.appendChild(insertBtn);
  panel.append(previewBox, footerBar);
  document.body.appendChild(panel);
}

async function confirmConvertSubmission(charCount: number): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.table.convert.failedToast", { error: describeConvertError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.table.convert.confirmSend", {
      length: charCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.table.convert.cancelledToast"));
    return false;
  }
  return true;
}

/** 入口：检查配置、确认发送、请求模型解析表格、展示预览面板。 */
export async function runAiConvertToTable(article: HTMLElement, onApplied: () => void = () => {}): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession() || !canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const { sourceText, savedRange } = captureSourceTextAndRange(article);
  if (sourceText.length === 0) {
    showCommandExecutionToast(t("ai.table.convert.noTextToast"));
    return;
  }
  if (sourceText.length > MAX_SOURCE_CHARS) {
    showCommandExecutionToast(t("ai.table.convert.tooLongToast", { max: MAX_SOURCE_CHARS }));
    return;
  }
  if (!(await confirmConvertSubmission(sourceText.length))) return;
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.table.convert.systemPrompt") },
    { role: "user", content: sourceText }
  ];
  showCommandExecutionToast(t("ai.table.convert.convertingToast"));
  let tableData: ParsedModelTable;
  try {
    tableData = parseModelTableJson(await chatCompletion(messages));
  } catch (err) {
    showCommandExecutionToast(t("ai.table.convert.failedToast", { error: describeConvertError(err) }));
    return;
  }
  showTablePreviewPanel(article, tableData, savedRange, onApplied);
}
