/**
 * 首字下沉对话框（DlgDropCap）与插入表格对话框（DlgInsertTable）（B2-R5）：
 * - DlgDropCap：无 / 下沉 / 悬挂三态、字体、行数 1~10、距正文距离，保留段内内联标签并支持还原
 * - DlgInsertTable：1~63 列、1~600 行边界校验、自动调整列宽三模式、记住尺寸与首格定焦
 */

import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { insertBlockHtmlAtActiveCaret, peekWriterRange, setSavedWriterRange } from "./WriterSelectionEngine";

export type DropCapMode = "none" | "dropped" | "margin";
export type TableAutoFitMode = "fixed" | "contents" | "window";

export interface DropCapSettings {
  mode: DropCapMode;
  fontFamily: string;
  linesToDrop: number;
  distancePt: number;
}

const DROP_CAP_FONTS = ["SimSun", "SimHei", "KaiTi", "FangSong", "Times New Roman", "Georgia"] as const;
let rememberedTableCols = 5;
let rememberedTableRows = 2;

function makeFieldRow(labelText: string, ctrlEl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrlEl);
  return row;
}

/** 校验插入表格的行列边界（列 1..63，行 1..600，纯函数）。 */
export function validateInsertTableDimensions(colsRaw: string, rowsRaw: string): { isValid: boolean; cols: number; rows: number } {
  const cols = Number.parseInt(colsRaw.trim(), 10);
  const rows = Number.parseInt(rowsRaw.trim(), 10);
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || cols > 63 || rows < 1 || rows > 600) {
    return { isValid: false, cols: 5, rows: 2 };
  }
  return { isValid: true, cols, rows };
}

/** 生成不带伪造示例文字的标准空白表格 HTML（纯函数）。 */
export function buildCleanBlankTableHtml(cols: number, rows: number, autoFit: TableAutoFitMode): string {
  const tableCss =
    autoFit === "contents"
      ? "width:auto;table-layout:auto;border-collapse:collapse;margin:10px 0;"
      : autoFit === "fixed"
        ? "width:100%;table-layout:fixed;border-collapse:collapse;margin:10px 0;"
        : "width:100%;table-layout:auto;border-collapse:collapse;margin:10px 0;";
  const colPct = (100 / Math.max(1, cols)).toFixed(2);
  const trList: string[] = [];
  for (let i = 0; i < rows; i += 1) {
    const tdList: string[] = [];
    for (let j = 0; j < cols; j += 1) {
      const widthRule = autoFit === "fixed" ? `width:${colPct}%;` : "";
      tdList.push(`<td style="${widthRule}border:1px solid #cbd5e1;padding:6px 8px;min-width:36px;"><br></td>`);
    }
    trList.push(`<tr>${tdList.join("")}</tr>`);
  }
  return `<table data-wo-autofit="${autoFit}" style="${tableCss}"><tbody>${trList.join("")}</tbody></table>`;
}

function findActiveParagraphForDropCap(pageEl: HTMLElement): HTMLElement | null {
  const range = peekWriterRange(pageEl);
  const startNode = range?.startContainer ?? null;
  const startEl = startNode instanceof Element ? startNode : startNode?.parentElement ?? null;
  const hitPara = startEl?.closest<HTMLElement>("p");
  if (hitPara && pageEl.contains(hitPara)) return hitPara;
  return pageEl.querySelector<HTMLElement>("p");
}

function unwrapExistingDropCapChar(paraEl: HTMLElement): void {
  const dropSpan = paraEl.querySelector<HTMLElement>("[data-wo-drop-char='1']");
  if (dropSpan) {
    dropSpan.replaceWith(document.createTextNode(dropSpan.textContent ?? ""));
    paraEl.normalize();
  }
  delete paraEl.dataset.woDropCap;
  delete paraEl.dataset.woDropLines;
  delete paraEl.dataset.woDropDistPt;
  delete paraEl.dataset.woDropFont;
}

/** 将首字下沉设置无损应用到目标段落（保留段落后续全部内联标签）。 */
export function applyDropCapToParagraph(paraEl: HTMLElement, settings: DropCapSettings): boolean {
  unwrapExistingDropCapChar(paraEl);
  if (settings.mode === "none") return true;
  const walker = document.createTreeWalker(paraEl, NodeFilter.SHOW_TEXT);
  let firstText: Text | null = null;
  for (let cur = walker.nextNode() as Text | null; cur; cur = walker.nextNode() as Text | null) {
    if ((cur.nodeValue ?? "").replace(/\s+/g, "").length > 0) {
      firstText = cur;
      break;
    }
  }
  if (!firstText) return false;
  const raw = firstText.nodeValue ?? "";
  const match = raw.match(/^\s*(.)/u);
  if (!match) return false;
  const leadLen = match[0].length - match[1].length;
  const firstChar = match[1];
  firstText.nodeValue = raw.slice(leadLen + firstChar.length);

  const lines = Math.max(1, Math.min(10, Math.round(settings.linesToDrop)));
  const distPt = Math.max(0, Math.min(30, settings.distancePt));
  const dropSpan = document.createElement("span");
  dropSpan.dataset.woDropChar = "1";
  const fontSizePt = Math.round(lines * 13.5);
  const floatCss = settings.mode === "margin"
    ? `float:left;margin-left:-${fontSizePt + distPt}pt;margin-right:${distPt}pt;`
    : `float:left;margin-right:${distPt}pt;`;
  dropSpan.style.cssText = `${floatCss}font-size:${fontSizePt}pt;line-height:0.86;font-family:'${settings.fontFamily}',serif;font-weight:700;`;
  dropSpan.textContent = firstChar;
  paraEl.insertBefore(dropSpan, paraEl.firstChild);
  paraEl.dataset.woDropCap = settings.mode;
  paraEl.dataset.woDropLines = String(lines);
  paraEl.dataset.woDropDistPt = String(distPt);
  paraEl.dataset.woDropFont = settings.fontFamily;
  return true;
}

function buildDropCapDialogControls(initial: DropCapSettings): {
  body: HTMLElement;
  readSettings: () => DropCapSettings;
} {
  let mode: DropCapMode = initial.mode;
  const fontSel = document.createElement("select");
  fontSel.dataset.objectName = "cbDropCapFont";
  fontSel.style.cssText = "width:160px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  for (const fontName of DROP_CAP_FONTS) {
    fontSel.appendChild(Object.assign(document.createElement("option"), { value: fontName, textContent: fontName, selected: fontName === initial.fontFamily }));
  }
  const linesSpin = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "10", value: String(initial.linesToDrop) });
  linesSpin.dataset.objectName = "spLinesToDrop";
  linesSpin.style.cssText = "width:80px;height:24px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  const distSpin = Object.assign(document.createElement("input"), { type: "number", min: "0", max: "30", step: "0.5", value: String(initial.distancePt) });
  distSpin.dataset.objectName = "spDistanceFromText";
  distSpin.style.cssText = linesSpin.style.cssText;

  const syncDisabled = (): void => {
    const isOff = mode === "none";
    fontSel.disabled = isOff;
    linesSpin.disabled = isOff;
    distSpin.disabled = isOff;
  };
  const posRow = buildDropCapModeRadios(mode, (picked) => { mode = picked; syncDisabled(); });
  syncDisabled();
  const body = document.createElement("div");
  body.dataset.objectName = "DlgDropCap";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(posRow, makeFieldRow(t("writer.insertDialogs.dropCapFontLabel"), fontSel), makeFieldRow(t("writer.insertDialogs.dropCapLinesLabel"), linesSpin), makeFieldRow(t("writer.insertDialogs.dropCapDistLabel"), distSpin));
  return {
    body,
    readSettings: () => ({
      mode,
      fontFamily: fontSel.value,
      linesToDrop: Math.max(1, Math.min(10, Number.parseInt(linesSpin.value, 10) || 3)),
      distancePt: Math.max(0, Math.min(30, Number.parseFloat(distSpin.value) || 0))
    })
  };
}

function buildDropCapModeRadios(initialMode: DropCapMode, onSelect: (picked: DropCapMode) => void): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:14px;font-size:12px;padding-bottom:4px;border-bottom:1px solid #e2e8f0;";
  const modes: ReadonlyArray<readonly [DropCapMode, string, string]> = [
    ["none", "rbDropNone", t("writer.insertDialogs.dropCapNone")],
    ["dropped", "rbDropDropped", t("writer.insertDialogs.dropCapDropped")],
    ["margin", "rbDropMargin", t("writer.insertDialogs.dropCapMargin")]
  ];
  for (const [val, objName, label] of modes) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:5px;cursor:pointer;";
    const rb = Object.assign(document.createElement("input"), { type: "radio", name: "woDropCapPos", checked: val === initialMode });
    rb.dataset.objectName = objName;
    rb.addEventListener("change", () => { if (rb.checked) onSelect(val); });
    lbl.append(rb, document.createTextNode(label));
    row.appendChild(lbl);
  }
  return row;
}

/** 打开原版规格「首字下沉（DlgDropCap）」对话框。 */
export function openWriterDropCapDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const paraEl = findActiveParagraphForDropCap(pageEl);
  if (!paraEl || !(paraEl.textContent ?? "").trim()) {
    showCommandExecutionToast(t("writer.insertDialogs.dropCapNoParaToast"));
    return;
  }
  const curMode = (paraEl.dataset.woDropCap as DropCapMode | undefined) ?? "none";
  const initial: DropCapSettings = {
    mode: curMode === "dropped" || curMode === "margin" ? curMode : "none",
    fontFamily: paraEl.dataset.woDropFont || "SimSun",
    linesToDrop: Number.parseInt(paraEl.dataset.woDropLines ?? "3", 10) || 3,
    distancePt: Number.parseFloat(paraEl.dataset.woDropDistPt ?? "3") || 3
  };
  const ctrls = buildDropCapDialogControls(initial);
  openWriterFormDialog({
    title: t("writer.insertDialogs.dropCapTitle"),
    dialogId: "wo-drop-cap-dialog",
    widthPx: 360,
    body: ctrls.body,
    onConfirm: () => {
      applyDropCapToParagraph(paraEl, ctrls.readSettings());
      onCommitted();
      showCommandExecutionToast(t("writer.insertDialogs.dropCapAppliedToast"));
      return true;
    }
  });
}

function buildAutoFitRadios(onPick: (picked: TableAutoFitMode) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;padding-top:4px;border-top:1px solid #e2e8f0;";
  wrap.appendChild(Object.assign(document.createElement("strong"), { textContent: t("writer.insertDialogs.tableAutoFitGroup") }));
  const items: ReadonlyArray<readonly [TableAutoFitMode, string, string]> = [
    ["fixed", "rbFixedWidth", t("writer.insertDialogs.tableFixedWidth")],
    ["contents", "rbAutoFitContents", t("writer.insertDialogs.tableAutoFitContents")],
    ["window", "rbAutoFitWindow", t("writer.insertDialogs.tableAutoFitWindow")]
  ];
  items.forEach(([mode, objName, label], idx) => {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
    const rb = Object.assign(document.createElement("input"), { type: "radio", name: "woTblAutoFit", checked: idx === 0 });
    rb.dataset.objectName = objName;
    rb.addEventListener("change", () => { if (rb.checked) onPick(mode); });
    lbl.append(rb, document.createTextNode(label));
    wrap.appendChild(lbl);
  });
  return wrap;
}

function commitInsertedBlankTable(
  pageEl: HTMLElement,
  cols: number,
  rows: number,
  autoFit: TableAutoFitMode,
  shouldRemember: boolean,
  onActivateTableTab: () => void,
  onCommitted: () => void
): void {
  if (shouldRemember) { rememberedTableCols = cols; rememberedTableRows = rows; }
  insertBlockHtmlAtActiveCaret(pageEl, buildCleanBlankTableHtml(cols, rows, autoFit));
  const insertedFirstCell = pageEl.querySelector<HTMLElement>("table:last-of-type td");
  if (insertedFirstCell) {
    const range = document.createRange();
    range.setStart(insertedFirstCell, 0);
    range.collapse(true);
    setSavedWriterRange(range);
  }
  onActivateTableTab();
  onCommitted();
  showCommandExecutionToast(t("writer.insertDialogs.tableInsertedToast", { rows, cols }));
}

/** 打开原版规格「插入表格（DlgInsertTable）」模态对话框。 */
export function openWriterInsertTableDialog(
  pageEl: HTMLElement,
  onActivateTableTab: () => void,
  onCommitted: () => void
): void {
  let autoFit: TableAutoFitMode = "fixed";
  const colInput = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "63", value: String(rememberedTableCols) });
  colInput.dataset.objectName = "spTableColumns";
  colInput.style.cssText = "width:84px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  const rowInput = Object.assign(document.createElement("input"), { type: "number", min: "1", max: "600", value: String(rememberedTableRows) });
  rowInput.dataset.objectName = "spTableRows";
  rowInput.style.cssText = colInput.style.cssText;
  const remChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: false });
  remChk.dataset.objectName = "chkRememberDimensions";
  const remLbl = document.createElement("label");
  remLbl.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  remLbl.append(remChk, document.createTextNode(t("writer.insertDialogs.tableRememberChk")));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInsertTable";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeFieldRow(t("writer.insertDialogs.tableColsLabel"), colInput), makeFieldRow(t("writer.insertDialogs.tableRowsLabel"), rowInput), buildAutoFitRadios((picked) => { autoFit = picked; }), remLbl);
  openWriterFormDialog({
    title: t("writer.insertDialogs.insertTableTitle"),
    dialogId: "wo-insert-table-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      const check = validateInsertTableDimensions(colInput.value, rowInput.value);
      if (!check.isValid) {
        showNativeDialogModal(t("writer.insertDialogs.insertTableTitle"), `<p>${t("writer.insertDialogs.tableRangeError")}</p>`);
        return false;
      }
      commitInsertedBlankTable(pageEl, check.cols, check.rows, autoFit, remChk.checked, onActivateTableTab, onCommitted);
      return true;
    }
  });
}
