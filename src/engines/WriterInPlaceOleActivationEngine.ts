import { isEnglishLocale } from "../i18n";
import { evaluateFormulaCellWithAst, parseCellCoordString } from "./EtFormulaEvaluator";
import type { EtWorksheetData } from "./EtSpreadsheetCanvas";
import {
  exportEtSheetsToXlsxBytes,
  importXlsxBytesToEtSheets,
  importXlsxDefinedNamesFromBytes
} from "./XlsxCodec";

export interface InPlaceOleSession {
  oleElement: HTMLElement;
  fileName: string;
  progId: string;
  embedTarget: string;
  sheets: EtWorksheetData[];
  activeSheetIndex: number;
  definedNames?: Record<string, string>;
}

export interface InPlaceOleCommitResult {
  success: boolean;
  newByteLength: number;
  newDataUrl: string;
  sheetsCount: number;
}

const INPLACE_MODAL_ID = "wo-inplace-ole-editor-modal";
const MIN_INPLACE_GRID_ROWS = 6;
const MIN_INPLACE_GRID_COLS = 4;
const ASCII_LETTER_A = 65;

export function isExcelOleObject(el: HTMLElement): boolean {
  if (el.getAttribute("data-wo-ole-object") !== "1") return false;
  const fileName = (el.getAttribute("data-file-name") || "").toLowerCase();
  const progId = (el.getAttribute("data-wo-prog-id") || "").toLowerCase();
  return (
    fileName.endsWith(".xlsx") ||
    fileName.endsWith(".xls") ||
    progId.includes("excel") ||
    progId.includes("sheet")
  );
}

export function convertBase64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(",") ? base64.split(",")[1] : base64;
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function convertUint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function extractXlsxBytesFromOleElement(el: HTMLElement): Uint8Array | null {
  const directData = el.getAttribute("data-wo-embed-data");
  if (directData) return convertBase64ToUint8Array(directData);
  const downloadLink = el.querySelector<HTMLAnchorElement>("a[href]");
  const href = downloadLink?.getAttribute("href") || "";
  if (href.startsWith("data:")) return convertBase64ToUint8Array(href);
  return null;
}

export function createFallbackWorksheetData(title = "Sheet1"): EtWorksheetData {
  const cells: Record<string, string> = isEnglishLocale()
    ? { A1: "Item", B1: "Amount", A2: "Revenue", B2: "1200", A3: "Operating Cost", B3: "800", A4: "Net Profit", B4: "=B2-B3" }
    : { A1: "项目", B1: "金额", A2: "营业收入", B2: "1200", A3: "运营成本", B3: "800", A4: "净利润", B4: "=B2-B3" };
  return {
    sheetName: title,
    cells,
    styles: {},
    colWidths: { 0: 100, 1: 100 },
    rowHeights: { 0: 28, 1: 24, 2: 24, 3: 24 }
  };
}

export function evaluateSheetCellDisplay(
  coord: string,
  sheet: EtWorksheetData,
  allSheets?: readonly EtWorksheetData[],
  definedNames?: Readonly<Record<string, string>>
): string {
  const raw = sheet.cells[coord] || "";
  if (raw.startsWith("=")) {
    try {
      const allMap: Record<string, Record<string, string>> | undefined = allSheets
        ? Object.fromEntries(allSheets.map((sh) => [sh.sheetName, sh.cells]))
        : undefined;
      return String(evaluateFormulaCellWithAst(coord, sheet.cells, false, 0, allMap, definedNames, { currentSheetName: sheet.sheetName }));
    } catch (evalErr: unknown) {
      return evalErr instanceof Error && evalErr.message.startsWith("#") ? evalErr.message : "#VALUE!";
    }
  }
  return raw.startsWith("'") ? raw.slice(1) : raw;
}

function colIndexToLetters(colIdx: number): string {
  let num = colIdx + 1;
  let letters = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(ASCII_LETTER_A + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

function computeSheetGridDimensions(sheet: EtWorksheetData): { rows: number[]; cols: string[] } {
  let maxRow = MIN_INPLACE_GRID_ROWS;
  let maxColIdx = MIN_INPLACE_GRID_COLS - 1;
  for (const coord of Object.keys(sheet.cells)) {
    const pos = parseCellCoordString(coord);
    if (!pos) continue;
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col > maxColIdx) maxColIdx = pos.col;
  }
  const rows = Array.from({ length: maxRow }, (_, idx) => idx + 1);
  const cols = Array.from({ length: maxColIdx + 1 }, (_, idx) => colIndexToLetters(idx));
  return { rows, cols };
}

function resolveInPlaceUiLabels(fileName: string): {
  headerTitle: string;
  fxLabel: string;
  cancelLabel: string;
  commitLabel: string;
} {
  if (isEnglishLocale()) {
    return {
      headerTitle: `📊 In-Place Embedded Spreadsheet (ET Live Editor) - ${escapeXml(fileName)}`,
      fxLabel: "Formula fx:",
      cancelLabel: "Cancel",
      commitLabel: "Save & Update Embed"
    };
  }
  return {
    headerTitle: `📊 原位嵌入式电子表格（Et 在线就地编辑）- ${escapeXml(fileName)}`,
    fxLabel: "公式栏 fx:",
    cancelLabel: "取消",
    commitLabel: "保存并回写嵌入包"
  };
}

function buildSheetTabsBarHtml(session: InPlaceOleSession): string {
  if (session.sheets.length <= 1) return "";
  const buttonsHtml = session.sheets.map((sh, idx) => {
    const isActive = idx === session.activeSheetIndex;
    const bg = isActive ? "#2563eb" : "#e2e8f0";
    const fg = isActive ? "#fff" : "#334155";
    const weight = isActive ? "600" : "400";
    return (
      `<button type="button" class="wo-inplace-sheet-tab" data-sheet-index="${idx}" ` +
      `style="padding:3px 10px;border:none;border-radius:4px;background:${bg};color:${fg};cursor:pointer;font-size:11px;font-weight:${weight};">` +
      `${escapeXml(sh.sheetName)}</button>`
    );
  }).join("");
  return `<div class="wo-inplace-sheet-tabs" style="padding:6px 10px;background:#f1f5f9;border-top:1px solid #e2e8f0;display:flex;gap:6px;overflow-x:auto;">${buttonsHtml}</div>`;
}

function buildInPlaceTableBodyHtml(
  session: InPlaceOleSession,
  activeSheet: EtWorksheetData,
  rows: number[],
  cols: string[]
): string {
  return rows.map((rowNum) => {
    const tds = cols.map((colLetter) => {
      const coord = `${colLetter}${rowNum}`;
      const rawVal = activeSheet.cells[coord] || "";
      const displayVal = evaluateSheetCellDisplay(coord, activeSheet, session.sheets, session.definedNames);
      return (
        `<td class="wo-inplace-cell" data-coord="${coord}" data-raw="${escapeXml(rawVal)}" ` +
        `style="border:1px solid #e2e8f0;padding:4px 6px;min-width:80px;height:24px;font-size:12px;cursor:cell;background:#fff;" contenteditable="true">` +
        escapeXml(displayVal) +
        `</td>`
      );
    }).join("");
    return `<tr><td style="background:#f1f5f9;border:1px solid #cbd5e1;text-align:center;font-size:11px;font-weight:600;">${rowNum}</td>${tds}</tr>`;
  }).join("");
}

export function buildInPlaceSpreadsheetEditorHtml(session: InPlaceOleSession): string {
  const activeSheet = session.sheets[session.activeSheetIndex] || session.sheets[0];
  const { rows, cols } = computeSheetGridDimensions(activeSheet);
  const labels = resolveInPlaceUiLabels(session.fileName);
  const thCols = cols.map((colLetter) => `<th style="width:90px;background:#f1f5f9;border:1px solid #cbd5e1;font-size:11px;padding:4px;">${colLetter}</th>`).join("");
  const tableRows = buildInPlaceTableBodyHtml(session, activeSheet, rows, cols);
  const tabsBarHtml = buildSheetTabsBarHtml(session);

  return (
    `<div class="wo-inplace-ole-box" style="width:580px;max-width:92vw;background:#fff;border-radius:8px;box-shadow:0 12px 36px rgba(0,0,0,0.22);border:1px solid #3b82f6;overflow:hidden;display:flex;flex-direction:column;">` +
    `  <div style="background:#2563eb;color:#fff;padding:8px 14px;display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:600;">` +
    `    <span>${labels.headerTitle}</span>` +
    `    <button type="button" class="wo-inplace-close" style="background:none;border:none;color:#fff;cursor:pointer;font-size:14px;">✕</button>` +
    `  </div>` +
    `  <div style="padding:8px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;font-size:12px;">` +
    `    <span style="font-weight:600;color:#64748b;">${labels.fxLabel}</span>` +
    `    <input type="text" class="wo-inplace-fx-input" style="flex:1;height:24px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;font-family:monospace;font-size:12px;" />` +
    `  </div>` +
    `  <div style="max-height:280px;overflow:auto;padding:8px;">` +
    `    <table style="border-collapse:collapse;width:100%;font-family:sans-serif;"><thead><tr><th style="width:36px;background:#f1f5f9;border:1px solid #cbd5e1;"></th>${thCols}</tr></thead><tbody>${tableRows}</tbody></table>` +
    `  </div>` +
    tabsBarHtml +
    `  <div style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:8px 14px;display:flex;justify-content:flex-end;gap:10px;">` +
    `    <button type="button" class="wo-inplace-cancel" style="padding:4px 12px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:12px;">${labels.cancelLabel}</button>` +
    `    <button type="button" class="wo-inplace-commit" style="padding:4px 14px;border:none;border-radius:4px;background:#2563eb;color:#fff;cursor:pointer;font-size:12px;font-weight:600;">${labels.commitLabel}</button>` +
    `  </div>` +
    `</div>`
  );
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function refreshInPlaceGridCells(
  rootEl: HTMLElement,
  session: InPlaceOleSession,
  skipTd?: HTMLElement | null
): void {
  const activeSheet = session.sheets[session.activeSheetIndex] || session.sheets[0];
  rootEl.querySelectorAll<HTMLElement>(".wo-inplace-cell").forEach((cellEl) => {
    const coord = cellEl.getAttribute("data-coord") || "";
    const rawVal = activeSheet.cells[coord] || "";
    cellEl.setAttribute("data-raw", rawVal);
    if (cellEl === skipTd) return;
    cellEl.textContent = evaluateSheetCellDisplay(coord, activeSheet, session.sheets, session.definedNames);
  });
}

export async function openInPlaceOleSpreadsheetEditor(
  oleEl: HTMLElement,
  onCommit?: (res: InPlaceOleCommitResult) => void
): Promise<HTMLElement> {
  if (typeof document === "undefined") {
    throw new Error("openInPlaceOleSpreadsheetEditor requires DOM document");
  }
  document.getElementById(INPLACE_MODAL_ID)?.remove();

  const bytes = extractXlsxBytesFromOleElement(oleEl);
  let sheets: EtWorksheetData[] = [];
  let definedNames: Record<string, string> | undefined;
  if (bytes) {
    try {
      sheets = await importXlsxBytesToEtSheets(bytes);
      definedNames = await importXlsxDefinedNamesFromBytes(bytes);
    } catch (oleImpErr: unknown) {
      if (oleImpErr instanceof Error && oleImpErr.message.length === 0) definedNames = undefined;
      sheets = [createFallbackWorksheetData()];
    }
  } else {
    sheets = [createFallbackWorksheetData()];
  }

  const session: InPlaceOleSession = {
    oleElement: oleEl,
    fileName: oleEl.getAttribute("data-file-name") || "Worksheet.xlsx",
    progId: oleEl.getAttribute("data-wo-prog-id") || "Excel.Sheet.12",
    embedTarget: oleEl.getAttribute("data-wo-embed-target") || "embeddings/sheet1.xlsx",
    sheets,
    activeSheetIndex: 0,
    definedNames
  };

  const modal = document.createElement("div");
  modal.id = INPLACE_MODAL_ID;
  modal.style.cssText = "position:fixed;left:0;top:0;right:0;bottom:0;z-index:10050;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.35);backdrop-filter:blur(2px);";
  modal.innerHTML = buildInPlaceSpreadsheetEditorHtml(session);
  document.body.appendChild(modal);

  bindInPlaceEditorEvents(modal, session, onCommit);
  return modal;
}

function bindCellAndFormulaInputs(modal: HTMLElement, session: InPlaceOleSession): void {
  const fxInput = modal.querySelector<HTMLInputElement>(".wo-inplace-fx-input");
  let activeTd: HTMLElement | null = null;
  const activeSheet = session.sheets[session.activeSheetIndex] || session.sheets[0];

  modal.querySelectorAll<HTMLElement>(".wo-inplace-cell").forEach((td) => {
    td.addEventListener("focus", () => {
      activeTd = td;
      const coord = td.getAttribute("data-coord") || "";
      if (fxInput) fxInput.value = activeSheet.cells[coord] || "";
    });
    td.addEventListener("input", () => {
      const coord = td.getAttribute("data-coord") || "";
      const text = td.textContent || "";
      activeSheet.cells[coord] = text;
      if (fxInput) fxInput.value = text;
      refreshInPlaceGridCells(modal, session, td);
    });
    td.addEventListener("blur", () => {
      refreshInPlaceGridCells(modal, session, null);
    });
  });

  if (fxInput) {
    fxInput.addEventListener("input", () => {
      if (!activeTd) return;
      const coord = activeTd.getAttribute("data-coord") || "";
      activeSheet.cells[coord] = fxInput.value;
      refreshInPlaceGridCells(modal, session, null);
    });
  }
}

export function bindInPlaceEditorEvents(
  modal: HTMLElement,
  session: InPlaceOleSession,
  onCommit?: (res: InPlaceOleCommitResult) => void
): void {
  bindCellAndFormulaInputs(modal, session);

  modal.querySelectorAll<HTMLElement>(".wo-inplace-sheet-tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      const nextIdx = Number.parseInt(tabBtn.getAttribute("data-sheet-index") || "0", 10);
      if (!Number.isNaN(nextIdx) && nextIdx >= 0 && nextIdx < session.sheets.length && nextIdx !== session.activeSheetIndex) {
        session.activeSheetIndex = nextIdx;
        modal.innerHTML = buildInPlaceSpreadsheetEditorHtml(session);
        bindInPlaceEditorEvents(modal, session, onCommit);
      }
    });
  });

  modal.querySelector(".wo-inplace-close")?.addEventListener("click", () => modal.remove());
  modal.querySelector(".wo-inplace-cancel")?.addEventListener("click", () => modal.remove());
  modal.querySelector(".wo-inplace-commit")?.addEventListener("click", () => {
    commitInPlaceOleSpreadsheet(session, onCommit);
    modal.remove();
  });
}

export function commitInPlaceOleSpreadsheet(
  session: InPlaceOleSession,
  onCommit?: (res: InPlaceOleCommitResult) => void
): InPlaceOleCommitResult {
  const newBytes = exportEtSheetsToXlsxBytes(session.sheets, session.definedNames);
  const newBase64 = convertUint8ArrayToBase64(newBytes);
  const dataUrl = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${newBase64}`;

  const el = session.oleElement;
  el.setAttribute("data-wo-byte-length", String(newBytes.byteLength));
  el.setAttribute("data-wo-embed-data", newBase64);

  const downloadLink = el.querySelector<HTMLAnchorElement>("a[href]");
  if (downloadLink) {
    downloadLink.setAttribute("href", dataUrl);
  }

  const result: InPlaceOleCommitResult = {
    success: true,
    newByteLength: newBytes.byteLength,
    newDataUrl: dataUrl,
    sheetsCount: session.sheets.length
  };
  onCommit?.(result);
  return result;
}

export function attachInPlaceOleListeners(
  container: HTMLElement,
  onMutated?: () => void
): void {
  container.addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    const oleEl = target.closest<HTMLElement>("[data-wo-ole-object='1']");
    if (oleEl && isExcelOleObject(oleEl)) {
      e.preventDefault();
      void openInPlaceOleSpreadsheetEditor(oleEl, () => {
        onMutated?.();
      });
    }
  });
}
