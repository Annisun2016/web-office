/**
 * 视图显示比例对话框（DlgZoom）+ 自适应视口/多页网格比例纯函数计算器 + 全局缩放状态同步器。
 */

import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";

export const MIN_ZOOM_PERCENT = 10;
export const MAX_ZOOM_PERCENT = 500;
const VIEWPORT_PADDING_PX = 48;
const PORTRAIT_A4_MAX_WIDTH_PX = 820;
const PRESET_PERCENTS = [200, 150, 125, 100, 75] as const;
const GRID_PRESETS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [2, 2],
  [2, 3]
];

export type ZoomFitMode = "percent" | "pageWidth" | "textWidth" | "wholePage" | "manyPages";

export interface AdaptiveZoomInput {
  mode: ZoomFitMode;
  customPercent: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  pageWidthPx: number;
  pageHeightPx: number;
  contentWidthPx: number;
  gridCols: number;
  gapPx: number;
}

export interface AdaptiveZoomResult {
  percent: number;
  columns: number;
  mode: ZoomFitMode;
}

let activeZoomSnapshot: AdaptiveZoomResult = { percent: 100, columns: 1, mode: "percent" };
const zoomListeners = new Set<(snap: AdaptiveZoomResult) => void>();

export function clampZoomPercent(rawPercent: number): number {
  return Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(rawPercent)));
}

export function isValidZoomPercentInput(rawText: string): { isValid: boolean; percent: number } {
  const cleaned = rawText.replace(/%/g, "").trim();
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed < MIN_ZOOM_PERCENT || parsed > MAX_ZOOM_PERCENT) {
    return { isValid: false, percent: 100 };
  }
  return { isValid: true, percent: Math.round(parsed) };
}

/** 根据视口净宽高、当前纸张尺寸与目标模式计算精确百分比与纸张并排列数。 */
export function computeAdaptiveZoomPercent(input: AdaptiveZoomInput): AdaptiveZoomResult {
  const safeViewW = Math.max(240, input.viewportWidthPx - VIEWPORT_PADDING_PX);
  const safeViewH = Math.max(200, input.viewportHeightPx - VIEWPORT_PADDING_PX);
  const safePageW = Math.max(120, input.pageWidthPx);
  const safePageH = Math.max(120, input.pageHeightPx);
  if (input.mode === "pageWidth") {
    const rawRatio = safeViewW / safePageW;
    const cappedRatio = safePageW <= PORTRAIT_A4_MAX_WIDTH_PX ? Math.min(1.25, rawRatio) : rawRatio;
    return { percent: clampZoomPercent(cappedRatio * 100), columns: 1, mode: "pageWidth" };
  }
  if (input.mode === "textWidth") {
    const safeContentW = Math.max(100, input.contentWidthPx);
    return { percent: clampZoomPercent((safeViewW / safeContentW) * 100), columns: 1, mode: "textWidth" };
  }
  if (input.mode === "wholePage") {
    const fitRatio = Math.min(safeViewW / safePageW, safeViewH / safePageH);
    return { percent: clampZoomPercent(fitRatio * 100), columns: 1, mode: "wholePage" };
  }
  if (input.mode === "manyPages") {
    const cols = Math.max(2, input.gridCols);
    const rowWidth = cols * safePageW + (cols - 1) * Math.max(8, input.gapPx);
    const fitRatio = Math.min(safeViewW / rowWidth, safeViewH / safePageH, 1);
    return { percent: clampZoomPercent(fitRatio * 100), columns: cols, mode: "manyPages" };
  }
  return { percent: clampZoomPercent(input.customPercent), columns: 1, mode: "percent" };
}

export function getWriterZoomSnapshot(): AdaptiveZoomResult {
  return activeZoomSnapshot;
}

export function updateWriterZoomSnapshot(next: AdaptiveZoomResult): void {
  activeZoomSnapshot = next;
  zoomListeners.forEach((listener) => listener(next));
}

export function subscribeWriterZoomChange(listener: (snap: AdaptiveZoomResult) => void): () => void {
  zoomListeners.add(listener);
  return () => {
    zoomListeners.delete(listener);
  };
}

interface ZoomDialogDraft {
  mode: ZoomFitMode;
  percentText: string;
  gridRows: number;
  gridCols: number;
}

function renderZoomPreviewBox(host: HTMLElement, draft: ZoomDialogDraft): void {
  host.replaceChildren();
  const parsed = Number.parseFloat(draft.percentText) || 100;
  const cols = draft.mode === "manyPages" ? draft.gridCols : 1;
  const sheetRow = document.createElement("div");
  sheetRow.style.cssText = "display:flex;gap:6px;align-items:center;justify-content:center;min-height:68px;";
  for (let i = 0; i < cols; i += 1) {
    const miniSheet = document.createElement("div");
    const scaleFactor = Math.max(0.45, Math.min(1.35, parsed / 100));
    const widthPx = Math.round((cols > 1 ? 30 : 44) * scaleFactor);
    const heightPx = Math.round((cols > 1 ? 42 : 58) * scaleFactor);
    miniSheet.style.cssText = `width:${widthPx}px;height:${heightPx}px;background:#fff;border:1px solid #94a3b8;box-shadow:0 1px 3px rgba(0,0,0,0.1);`;
    sheetRow.appendChild(miniSheet);
  }
  const sampleText = document.createElement("div");
  const samplePt = Math.max(7, Math.min(18, (10.5 * parsed) / 100));
  sampleText.style.cssText = `font-size:${samplePt.toFixed(1)}pt;text-align:center;margin-top:6px;color:#1e293b;overflow:hidden;white-space:nowrap;`;
  sampleText.textContent = t("writer.zoomDlg.previewFontSample");
  host.append(sheetRow, sampleText);
}

function buildRadioItem(
  objectName: string,
  labelText: string,
  isChecked: boolean,
  onPick: () => void,
  onDoubleClickConfirm: () => void
): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  const radio = Object.assign(document.createElement("input"), {
    type: "radio",
    name: "woZoomModeRadio",
    checked: isChecked
  });
  radio.dataset.objectName = objectName;
  radio.addEventListener("change", () => {
    if (radio.checked) onPick();
  });
  row.addEventListener("dblclick", () => {
    radio.checked = true;
    onPick();
    onDoubleClickConfirm();
  });
  row.append(radio, document.createTextNode(labelText));
  return row;
}

function buildMultiPageGridPicker(
  draft: ZoomDialogDraft,
  onPickGrid: (rows: number, cols: number) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.dataset.objectName = "multiPagePicker";
  wrap.style.cssText = "display:flex;gap:6px;margin-left:18px;flex-wrap:wrap;";
  for (const [rows, cols] of GRID_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shell-action-pill";
    btn.dataset.gridSpec = `${rows}x${cols}`;
    btn.textContent = t("writer.zoomDlg.gridSpecLabel", { rows, cols });
    const isSelected = draft.mode === "manyPages" && draft.gridRows === rows && draft.gridCols === cols;
    btn.style.borderColor = isSelected ? "#2563eb" : "#cbd5e1";
    btn.addEventListener("click", () => onPickGrid(rows, cols));
    wrap.appendChild(btn);
  }
  return wrap;
}

function buildZoomFitRightColumn(
  draft: ZoomDialogDraft,
  computeFitPercent: (mode: ZoomFitMode, cols: number) => number,
  syncPercent: (pct: number, nextMode: ZoomFitMode) => void,
  onInstantConfirm: () => void
): HTMLElement {
  const rightCol = document.createElement("div");
  rightCol.style.cssText = "display:flex;flex-direction:column;gap:6px;flex:1.2;";
  const fitSpecs: ReadonlyArray<readonly [string, ZoomFitMode, string]> = [
    ["rbPageWidth", "pageWidth", t("writer.zoomDlg.pageWidth")],
    ["rbTextWidth", "textWidth", t("writer.zoomDlg.textWidth")],
    ["rbWholePage", "wholePage", t("writer.zoomDlg.wholePage")],
    ["rbManyPages", "manyPages", t("writer.zoomDlg.manyPages")]
  ];
  for (const [objName, mode, labelText] of fitSpecs) {
    rightCol.appendChild(
      buildRadioItem(objName, labelText, draft.mode === mode, () => syncPercent(computeFitPercent(mode, draft.gridCols), mode), onInstantConfirm)
    );
  }
  rightCol.appendChild(
    buildMultiPageGridPicker(draft, (rows, cols) => {
      draft.gridRows = rows;
      draft.gridCols = cols;
      syncPercent(computeFitPercent("manyPages", cols), "manyPages");
    })
  );
  return rightCol;
}

function buildZoomColumnsPanel(
  draft: ZoomDialogDraft,
  computeFitPercent: (mode: ZoomFitMode, cols: number) => number,
  onDraftChanged: () => void,
  onInstantConfirm: () => void
): { leftCol: HTMLElement; rightCol: HTMLElement; percentInput: HTMLInputElement } {
  const percentInput = Object.assign(document.createElement("input"), {
    type: "number", min: String(MIN_ZOOM_PERCENT), max: String(MAX_ZOOM_PERCENT), value: draft.percentText
  });
  percentInput.dataset.objectName = "spedPercent";
  percentInput.style.cssText = "width:76px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const syncPercent = (pct: number, nextMode: ZoomFitMode): void => {
    draft.mode = nextMode;
    draft.percentText = String(pct);
    percentInput.value = draft.percentText;
    onDraftChanged();
  };
  const leftCol = document.createElement("div");
  leftCol.style.cssText = "display:flex;flex-direction:column;gap:6px;flex:1;";
  for (const preset of PRESET_PERCENTS) {
    const isChecked = draft.mode === "percent" && Number(draft.percentText) === preset;
    leftCol.appendChild(buildRadioItem(`rb${preset}`, `${preset}%`, isChecked, () => syncPercent(preset, "percent"), onInstantConfirm));
  }
  const rightCol = buildZoomFitRightColumn(draft, computeFitPercent, syncPercent, onInstantConfirm);
  percentInput.addEventListener("input", () => {
    draft.mode = "percent";
    draft.percentText = percentInput.value;
    onDraftChanged();
  });
  return { leftCol, rightCol, percentInput };
}

function assembleZoomDialogBody(leftCol: HTMLElement, rightCol: HTMLElement, percentInput: HTMLInputElement, previewBox: HTMLElement): HTMLElement {
  const topRow = document.createElement("div");
  topRow.style.cssText = "display:flex;gap:14px;";
  topRow.append(leftCol, rightCol);
  const pctRow = document.createElement("div");
  pctRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding-top:6px;border-top:1px solid #e2e8f0;font-size:12px;";
  pctRow.append(Object.assign(document.createElement("span"), { textContent: t("writer.zoomDlg.percentLabel") }), percentInput);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgZoom";
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;";
  body.append(topRow, pctRow, previewBox);
  return body;
}

/** 打开原版规格「显示比例（DlgZoom）」模态对话框。 */
export function openWriterZoomDialog(
  initial: AdaptiveZoomResult,
  computeFitPercent: (mode: ZoomFitMode, cols: number) => number,
  onConfirmApply: (result: AdaptiveZoomResult) => void
): void {
  const draft: ZoomDialogDraft = {
    mode: initial.mode, percentText: String(initial.percent), gridRows: 1, gridCols: Math.max(2, initial.columns)
  };
  const previewBox = document.createElement("div");
  previewBox.dataset.objectName = "Preview";
  previewBox.style.cssText = "padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:4px;";
  const triggerInstantOk = (): void => {
    document.querySelector<HTMLButtonElement>('#wo-zoom-dialog [data-role="confirm"]')?.click();
  };
  const { leftCol, rightCol, percentInput } = buildZoomColumnsPanel(
    draft, computeFitPercent, () => renderZoomPreviewBox(previewBox, draft), triggerInstantOk
  );
  renderZoomPreviewBox(previewBox, draft);
  openWriterFormDialog({
    title: t("writer.zoomDlg.title"),
    dialogId: "wo-zoom-dialog",
    widthPx: 390,
    body: assembleZoomDialogBody(leftCol, rightCol, percentInput, previewBox),
    onConfirm: () => {
      const check = isValidZoomPercentInput(percentInput.value);
      if (!check.isValid) {
        showNativeDialogModal(t("writer.zoomDlg.title"), `<p>${t("writer.zoomDlg.rangeError")}</p>`);
        return false;
      }
      const cols = draft.mode === "manyPages" ? draft.gridCols : 1;
      onConfirmApply({ percent: check.percent, columns: cols, mode: draft.mode });
      return true;
    }
  });
}
