/**
 * 绘图工具、文本工具、图片工具、插入对象与语音朗读扩展对话框及命令处理：
 * - FormatObject / FormatObjectSize_DrawingTools（设置对象格式：颜色与线条 / 大小）
 * - DlgDrawingGrid（RbGrid / RbGuides 绘图网格）
 * - JP_EditPoints（形状编辑顶点）
 * - 形状与艺术字文本三维旋转、倒影、转换、渐变、轮廓粗细与虚线、文本框垂直对齐与字号
 * - RbInsertObjectToolBar（插入对象）、photoeditlite_pictool（图片编辑）、Photo2Pdf（图片转 PDF）
 * - TextToSpeechToolBar / TextToVoice / TextToSpeechOutput（朗读控制条与文档转音频）
 */

import { openColorDialog } from "../components/ColorDialog";
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  applyPictureBrightnessAndContrast,
  applyPictureCropModes,
  applyPictureQuickStyle,
  applyPictureSizeAndRatio,
  applyPictureTransform,
  applyShapeStylesAndPresets,
  applyShapeVisualEffects,
  applyTextBoxLayoutDirection,
  applyTextBoxLinkingSystem,
  openImagePreviewModal,
  triggerReplacePicture
} from "./WriterDrawingAndPhotoExtras";
import { buildAspectPreservingMultiImagePdfBytes, type PdfImageSlice } from "./WriterSmartChartBarcodeEnvelopeDialogs";
import type { TypoDrawingGridConfig } from "./typo";

const TTS_BAR_ID = "wo-writer-tts-toolbar";
const DEFAULT_GRID_SPACING_PX = 24;

interface DrawingGridState {
  isSnapToGrid: boolean;
  isSnapToObjects: boolean;
  horiSpacingPx: number;
  vertSpacingPx: number;
  shouldUseMargins: boolean;
  isGridVisible: boolean;
}

const gridState: DrawingGridState = {
  isSnapToGrid: true,
  isSnapToObjects: false,
  horiSpacingPx: DEFAULT_GRID_SPACING_PX,
  vertSpacingPx: DEFAULT_GRID_SPACING_PX,
  shouldUseMargins: true,
  isGridVisible: false
};

function makeFieldRow(labelText: string, control: HTMLElement): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
  row.append(document.createTextNode(labelText), control);
  return row;
}

function makeCheckRow(labelText: string, name: string, isChecked: boolean): { row: HTMLLabelElement; input: HTMLInputElement } {
  const input = Object.assign(document.createElement("input"), { type: "checkbox", name, checked: isChecked });
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
  row.append(input, document.createTextNode(labelText));
  return { row, input };
}

function buildColorsAndLinesPanel(targetEl: HTMLElement): {
  panel: HTMLElement;
  readValues: () => { fillHex: string; lineHex: string; lineWidth: number; dashStyle: string };
} {
  const fillInput = Object.assign(document.createElement("input"), { type: "color", name: "objFillColor", value: targetEl.dataset.woFillHex ?? "#dbeafe" });
  const lineInput = Object.assign(document.createElement("input"), { type: "color", name: "objLineColor", value: targetEl.dataset.woLineHex ?? "#334155" });
  const widthInput = Object.assign(document.createElement("input"), {
    type: "number",
    name: "objLineWidth",
    min: "0",
    max: "20",
    step: "0.5",
    value: targetEl.dataset.woLineWidth ?? "1"
  });
  widthInput.style.cssText = "width:80px;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;";
  const dashSelect = document.createElement("select");
  dashSelect.name = "objDashStyle";
  dashSelect.style.cssText = "width:100px;height:24px;border:1px solid #cbd5e1;border-radius:3px;";
  for (const [val, key] of [["solid", "dashSolid"], ["dashed", "dashDashed"], ["dotted", "dashDotted"]] as const) {
    dashSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: t(`writer.drawingAndExtras.${key}`) }));
  }
  const panel = document.createElement("div");
  panel.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  panel.append(
    makeFieldRow(t("writer.drawingAndExtras.fillColorLabel"), fillInput),
    makeFieldRow(t("writer.drawingAndExtras.lineColorLabel"), lineInput),
    makeFieldRow(t("writer.drawingAndExtras.lineWidthLabel"), widthInput),
    makeFieldRow(t("writer.drawingAndExtras.dashStyleLabel"), dashSelect)
  );
  return {
    panel,
    readValues: () => ({
      fillHex: fillInput.value,
      lineHex: lineInput.value,
      lineWidth: Math.max(0, Number.parseFloat(widthInput.value) || 1),
      dashStyle: dashSelect.value
    })
  };
}

function buildSizeAndRotatePanel(targetEl: HTMLElement): {
  panel: HTMLElement;
  readValues: () => { widthPx: number; heightPx: number; deg: number; isLocked: boolean };
} {
  const rect = targetEl.getBoundingClientRect();
  const initWidth = Math.max(24, Math.round(rect.width || 160));
  const initHeight = Math.max(24, Math.round(rect.height || 80));
  const ratio = initWidth / initHeight;
  const hInput = Object.assign(document.createElement("input"), { type: "number", name: "objHeightPx", min: "16", max: "1600", value: String(initHeight) });
  const wInput = Object.assign(document.createElement("input"), { type: "number", name: "objWidthPx", min: "16", max: "1600", value: String(initWidth) });
  const rotInput = Object.assign(document.createElement("input"), { type: "number", name: "objRotateDeg", min: "-360", max: "360", value: targetEl.dataset.woDeg ?? "0" });
  for (const inp of [hInput, wInput, rotInput]) {
    inp.style.cssText = "width:90px;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;";
  }
  const lockRow = makeCheckRow(t("writer.drawingAndExtras.lockAspectLabel"), "lockAspectChk", true);
  wInput.addEventListener("input", () => {
    if (lockRow.input.checked) hInput.value = String(Math.max(16, Math.round((Number.parseFloat(wInput.value) || initWidth) / ratio)));
  });
  const panel = document.createElement("div");
  panel.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  panel.append(
    makeFieldRow(t("writer.drawingAndExtras.heightLabel"), hInput),
    makeFieldRow(t("writer.drawingAndExtras.widthLabel"), wInput),
    makeFieldRow(t("writer.drawingAndExtras.rotationLabel"), rotInput),
    lockRow.row
  );
  return {
    panel,
    readValues: () => ({
      widthPx: Math.max(16, Number.parseFloat(wInput.value) || initWidth),
      heightPx: Math.max(16, Number.parseFloat(hInput.value) || initHeight),
      deg: Number.parseFloat(rotInput.value) || 0,
      isLocked: lockRow.input.checked
    })
  };
}

function applyFormatObjectChanges(
  targetEl: HTMLElement,
  colVals: { fillHex: string; lineHex: string; lineWidth: number; dashStyle: string },
  szVals: { widthPx: number; heightPx: number; deg: number }
): void {
  targetEl.dataset.woFillHex = colVals.fillHex;
  targetEl.dataset.woLineHex = colVals.lineHex;
  targetEl.dataset.woLineWidth = String(colVals.lineWidth);
  targetEl.dataset.woDeg = String(szVals.deg);
  if (targetEl.tagName.toLowerCase() !== "img") targetEl.style.backgroundColor = colVals.fillHex;
  targetEl.style.border = `${colVals.lineWidth}px ${colVals.dashStyle} ${colVals.lineHex}`;
  targetEl.style.width = `${szVals.widthPx}px`;
  targetEl.style.height = `${szVals.heightPx}px`;
  targetEl.style.transform = szVals.deg ? `rotate(${szVals.deg}deg)` : "";
}

/** 打开「设置对象格式 / 大小」双页签对话框。 */
export function openFormatObjectDialog(
  targetEl: HTMLElement,
  initialTab: "colors" | "size",
  onCommitted: () => void
): void {
  const colorsSection = buildColorsAndLinesPanel(targetEl);
  const sizeSection = buildSizeAndRotatePanel(targetEl);
  const tabStrip = document.createElement("div");
  tabStrip.style.cssText = "display:flex;gap:6px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:8px;";
  const btnColors = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.tabColorsAndLines") });
  const btnSize = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.tabSize") });
  const switchTab = (tab: "colors" | "size"): void => {
    colorsSection.panel.style.display = tab === "colors" ? "flex" : "none";
    sizeSection.panel.style.display = tab === "size" ? "flex" : "none";
    btnColors.style.fontWeight = tab === "colors" ? "700" : "400";
    btnSize.style.fontWeight = tab === "size" ? "700" : "400";
  };
  btnColors.addEventListener("click", () => switchTab("colors"));
  btnSize.addEventListener("click", () => switchTab("size"));
  switchTab(initialTab);
  tabStrip.append(btnColors, btnSize);
  const body = document.createElement("div");
  body.dataset.objectName = "FormatObjectDlg";
  body.style.cssText = "font-size:12px;";
  body.append(tabStrip, colorsSection.panel, sizeSection.panel);
  openWriterFormDialog({
    title: t("writer.drawingAndExtras.formatObjectTitle"),
    dialogId: "wo-format-object-dialog",
    body,
    widthPx: 370,
    onConfirm: () => {
      applyFormatObjectChanges(targetEl, colorsSection.readValues(), sizeSection.readValues());
      onCommitted();
      showCommandExecutionToast(t("writer.drawingAndExtras.formatAppliedToast"));
      return true;
    }
  });
}

function applyGridBackgroundToPage(pageEl: HTMLElement): void {
  if (!gridState.isGridVisible) {
    delete pageEl.dataset.woDrawingGrid;
    pageEl.style.backgroundImage = "";
    pageEl.style.backgroundSize = "";
    return;
  }
  const hx = Math.max(8, gridState.horiSpacingPx);
  const vy = Math.max(8, gridState.vertSpacingPx);
  pageEl.dataset.woDrawingGrid = "1";
  pageEl.style.backgroundImage = "linear-gradient(to right, rgba(148,163,184,0.28) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.28) 1px, transparent 1px)";
  pageEl.style.backgroundSize = `${hx}px ${vy}px`;
}

export function getDrawingGridConfig(): TypoDrawingGridConfig {
  return {
    visible: gridState.isGridVisible,
    spacingXPt: Math.max(6, Math.round(gridState.horiSpacingPx * 0.75)),
    spacingYPt: Math.max(6, Math.round(gridState.vertSpacingPx * 0.75))
  };
}

export function toggleDrawingGridVisibility(pageEl: HTMLElement): boolean {
  gridState.isGridVisible = !gridState.isGridVisible;
  applyGridBackgroundToPage(pageEl);
  return gridState.isGridVisible;
}

/** 对照原版 DlgDrawingGrid 打开「绘图网格」对话框。 */
export function openDrawingGridDialog(pageEl: HTMLElement): void {
  const snapGrid = makeCheckRow(t("writer.drawingAndExtras.snapToGridLabel"), "snapTogridCheckBox", gridState.isSnapToGrid);
  const snapObj = makeCheckRow(t("writer.drawingAndExtras.snapToObjectsLabel"), "snapTosnapCheckBox", gridState.isSnapToObjects);
  const useMargins = makeCheckRow(t("writer.drawingAndExtras.useMarginsLabel"), "useMarginsCheckBox", gridState.shouldUseMargins);
  const showGrid = makeCheckRow(t("writer.drawingAndExtras.displayGridlinesLabel"), "displayGridLinescheckBox", gridState.isGridVisible);
  const hInput = Object.assign(document.createElement("input"), { type: "number", name: "gridHoriSpacingUnitctrl", min: "8", max: "120", value: String(gridState.horiSpacingPx) });
  const vInput = Object.assign(document.createElement("input"), { type: "number", name: "gridVertSpacingUnitctrl", min: "8", max: "120", value: String(gridState.vertSpacingPx) });
  hInput.style.cssText = "width:80px;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;";
  vInput.style.cssText = hInput.style.cssText;
  const body = document.createElement("div");
  body.dataset.objectName = "DlgDrawingGrid";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  body.append(
    snapGrid.row,
    snapObj.row,
    makeFieldRow(t("writer.drawingAndExtras.horiSpacingLabel"), hInput),
    makeFieldRow(t("writer.drawingAndExtras.vertSpacingLabel"), vInput),
    useMargins.row,
    showGrid.row
  );
  openWriterFormDialog({
    title: t("writer.drawingAndExtras.gridDialogTitle"),
    dialogId: "wo-drawing-grid-dialog",
    body,
    widthPx: 350,
    onConfirm: () => {
      gridState.isSnapToGrid = snapGrid.input.checked;
      gridState.isSnapToObjects = snapObj.input.checked;
      gridState.horiSpacingPx = Math.max(8, Number.parseInt(hInput.value, 10) || DEFAULT_GRID_SPACING_PX);
      gridState.vertSpacingPx = Math.max(8, Number.parseInt(vInput.value, 10) || DEFAULT_GRID_SPACING_PX);
      gridState.shouldUseMargins = useMargins.input.checked;
      gridState.isGridVisible = showGrid.input.checked;
      applyGridBackgroundToPage(pageEl);
      showCommandExecutionToast(t("writer.drawingAndExtras.gridAppliedToast"));
      return true;
    }
  });
}

function bindVertexHandleDrag(dot: HTMLElement, shapeEl: HTMLElement, vertices: Array<[number, number]>, idx: number): void {
  dot.addEventListener("pointerdown", (downEv) => {
    downEv.stopPropagation();
    downEv.preventDefault();
    dot.setPointerCapture(downEv.pointerId);
    const onMove = (moveEv: PointerEvent): void => {
      const rect = shapeEl.getBoundingClientRect();
      const pctX = Math.max(0, Math.min(100, ((moveEv.clientX - rect.left) / Math.max(1, rect.width)) * 100));
      const pctY = Math.max(0, Math.min(100, ((moveEv.clientY - rect.top) / Math.max(1, rect.height)) * 100));
      vertices[idx] = [Math.round(pctX), Math.round(pctY)];
      dot.style.left = `calc(${vertices[idx][0]}% - 4px)`;
      dot.style.top = `calc(${vertices[idx][1]}% - 4px)`;
      shapeEl.style.clipPath = `polygon(${vertices.map(([vx, vy]) => `${vx}% ${vy}%`).join(", ")})`;
    };
    const onUp = (): void => {
      dot.removeEventListener("pointermove", onMove);
      dot.removeEventListener("pointerup", onUp);
    };
    dot.addEventListener("pointermove", onMove);
    dot.addEventListener("pointerup", onUp);
  });
}

/** 切换形状「编辑顶点」模式（JP_EditPoints）。 */
export function toggleShapeEditPoints(shapeEl: HTMLElement): void {
  const existing = shapeEl.querySelector("[data-wo-edit-points-layer]");
  if (existing) {
    existing.remove();
    delete shapeEl.dataset.woEditPoints;
    showCommandExecutionToast(t("writer.drawingAndExtras.editPointsOffToast"));
    return;
  }
  shapeEl.dataset.woEditPoints = "1";
  if (getComputedStyle(shapeEl).position === "static") shapeEl.style.position = "relative";
  const layer = document.createElement("div");
  layer.dataset.woEditPointsLayer = "1";
  layer.contentEditable = "false";
  layer.style.cssText = "position:absolute;inset:0;pointer-events:none;border:1px dashed #dc2626;";
  const vertices: Array<[number, number]> = [[0, 0], [100, 0], [100, 100], [0, 100]];
  vertices.forEach(([vx, vy], idx) => {
    const dot = document.createElement("span");
    dot.style.cssText = `position:absolute;width:8px;height:8px;background:#dc2626;border:1px solid #fff;left:calc(${vx}% - 4px);top:calc(${vy}% - 4px);cursor:crosshair;pointer-events:auto;`;
    bindVertexHandleDrag(dot, shapeEl, vertices, idx);
    layer.appendChild(dot);
  });
  shapeEl.appendChild(layer);
  showCommandExecutionToast(t("writer.drawingAndExtras.editPointsOnToast"));
}

function applyShapeBoxEffects(targetEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "shadowindrawingtooltab") {
    targetEl.style.boxShadow = targetEl.style.boxShadow ? "" : "0 8px 18px rgba(15,23,42,0.28)";
    return true;
  }
  if (normCmd === "reflectionindrawingtooltab") {
    const hasReflect = targetEl.dataset.woReflect === "1";
    targetEl.dataset.woReflect = hasReflect ? "0" : "1";
    targetEl.style.setProperty("-webkit-box-reflect", hasReflect ? "none" : "below 2px linear-gradient(transparent, rgba(0,0,0,0.25))");
    return true;
  }
  if (normCmd === "glowindrawingtooltab") {
    targetEl.style.boxShadow = targetEl.style.boxShadow.includes("37, 99, 235") ? "" : "0 0 14px 4px rgba(37, 99, 235, 0.55)";
    return true;
  }
  if (normCmd === "softedgesindrawingtooltab") {
    targetEl.style.filter = targetEl.style.filter.includes("blur") ? "" : "blur(0.8px)";
    return true;
  }
  if (normCmd === "3drotationindrawingtooltab") {
    const is3d = targetEl.dataset.wo3d === "1";
    targetEl.dataset.wo3d = is3d ? "0" : "1";
    targetEl.style.transform = is3d ? "" : "perspective(360px) rotateY(16deg) rotateX(6deg)";
    return true;
  }
  return false;
}

function applyTextBoxLayoutAndStroke(targetEl: HTMLElement, normCmd: string, payloadValue?: string): boolean {
  if (normCmd === "texttool_rbaligntop" || normCmd === "texttool_rbaligncenter" || normCmd === "texttool_rbalignbottom") {
    targetEl.style.display = "flex";
    targetEl.style.flexDirection = "column";
    targetEl.style.justifyContent = normCmd.endsWith("top") ? "flex-start" : normCmd.endsWith("bottom") ? "flex-end" : "center";
    return true;
  }
  if (normCmd === "texttool_fontsize") {
    targetEl.style.fontSize = `${Number.parseFloat(payloadValue ?? "16") || 16}pt`;
    return true;
  }
  if (normCmd === "fontoutlinestyle") {
    const nextW = targetEl.dataset.woStrokeW === "1.5px" ? "0.6px" : "1.5px";
    targetEl.dataset.woStrokeW = nextW;
    targetEl.style.setProperty("-webkit-text-stroke-width", nextW);
    return true;
  }
  if (normCmd === "fontoutlinedashstyle") {
    const isDashed = targetEl.dataset.woFontDash === "dashed";
    targetEl.dataset.woFontDash = isDashed ? "solid" : "dashed";
    targetEl.style.textDecoration = isDashed ? "none" : "underline dashed";
    return true;
  }
  return false;
}

function applyShapeInlineResetOrMark(targetEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "strikethought" || normCmd === "strikethrough") {
    const isLineThrough = targetEl.style.textDecoration.includes("line-through");
    targetEl.style.textDecoration = isLineThrough ? "none" : "line-through";
    return true;
  }
  if (normCmd === "emphasismark") {
    const hasEmph = targetEl.dataset.woEmphasisMark === "1";
    targetEl.dataset.woEmphasisMark = hasEmph ? "0" : "1";
    targetEl.style.textEmphasis = hasEmph ? "none" : "filled dot";
    return true;
  }
  if (normCmd === "clearformatsrainbow") {
    targetEl.style.fontWeight = "";
    targetEl.style.fontStyle = "";
    targetEl.style.textDecoration = "";
    targetEl.style.textShadow = "";
    targetEl.style.letterSpacing = "";
    targetEl.style.backgroundImage = "";
    targetEl.style.color = "";
    delete targetEl.dataset.woEmphasisMark;
    return true;
  }
  return false;
}

function applyTextArtEffectsOnShape(targetEl: HTMLElement, normCmd: string, payloadValue?: string): boolean {
  if (applyTextBoxLayoutAndStroke(targetEl, normCmd, payloadValue)) return true;
  if (applyShapeInlineResetOrMark(targetEl, normCmd)) return true;
  if (normCmd === "morefontgradiantfill") {
    targetEl.dataset.woGradText = targetEl.dataset.woGradText === "1" ? "0" : "1";
    targetEl.style.backgroundImage = "linear-gradient(90deg, #2563eb, #9333ea)";
    targetEl.style.setProperty("-webkit-background-clip", "text");
    targetEl.style.color = "transparent";
    return true;
  }
  if (normCmd === "fontreflectioneffects") {
    targetEl.style.textShadow = targetEl.style.textShadow ? "" : "0 12px 3px rgba(100,116,139,0.45)";
    return true;
  }
  if (normCmd === "fontthreedrotationeffects") {
    targetEl.style.transform = targetEl.style.transform.includes("perspective") ? "" : "perspective(280px) rotateY(-18deg)";
    return true;
  }
  if (normCmd === "fonttransformeffects") {
    targetEl.style.letterSpacing = targetEl.style.letterSpacing === "3px" ? "0px" : "3px";
    targetEl.style.transform = targetEl.style.transform.includes("skewX") ? "" : "skewX(-8deg)";
    return true;
  }
  return false;
}

function applyDrawingSettingsDialogCommand(targetEl: HTMLElement, normCmd: string, onMutated: () => void): boolean {
  if (
    normCmd === "formatobject" ||
    normCmd === "moreeffects" ||
    normCmd === "detailedsettingslist_drawingtools" ||
    normCmd === "detailedsettingslist_picturetools" ||
    normCmd === "detailedsettingslist_texttools" ||
    normCmd === "morefonteffects_texttools" ||
    normCmd === "imagedbclicksetpropery" ||
    normCmd === "imagedbclicksettingmenunew"
  ) {
    openFormatObjectDialog(targetEl, "colors", onMutated);
    return true;
  }
  if (normCmd === "formatobjectsize_drawingtools" || normCmd === "formatobjectsize_picturetools") {
    openFormatObjectDialog(targetEl, "size", onMutated);
    return true;
  }
  return false;
}

function applyDrawingImageToolsCommand(targetEl: HTMLElement, normCmd: string, onMutated: () => void): boolean {
  if (applyPictureBrightnessAndContrast(targetEl, normCmd)) {
    onMutated();
    return true;
  }
  if (applyPictureSizeAndRatio(targetEl, normCmd) || applyPictureCropModes(targetEl, normCmd)) {
    onMutated();
    return true;
  }
  if (applyPictureTransform(targetEl, normCmd)) {
    onMutated();
    return true;
  }
  if (normCmd === "picturestyles" || normCmd === "picturequickstyles") {
    applyPictureQuickStyle(targetEl, -1);
    onMutated();
    return true;
  }
  if (normCmd === "imagepreview" || normCmd === "imagedbclickpreview") {
    if (targetEl instanceof HTMLImageElement) openImagePreviewModal(targetEl);
    return true;
  }
  if (normCmd === "changepictureinpicturetool" && targetEl instanceof HTMLImageElement) {
    triggerReplacePicture(targetEl, onMutated);
    return true;
  }
  if (normCmd === "photoeditlite_pictool" && targetEl instanceof HTMLImageElement) {
    openPhotoEditLiteDialog(targetEl, onMutated);
    return true;
  }
  return false;
}

function applyDrawingVectorAndTextCommand(
  pageEl: HTMLElement,
  targetEl: HTMLElement,
  normCmd: string,
  payloadValue: string | undefined,
  onMutated: () => void
): boolean {
  if (applyShapeStylesAndPresets(targetEl, normCmd) || applyShapeVisualEffects(targetEl, normCmd)) {
    onMutated();
    return true;
  }
  if (applyTextBoxLinkingSystem(pageEl, targetEl, normCmd)) return true;
  if (applyTextBoxLayoutDirection(targetEl, normCmd, payloadValue)) {
    onMutated();
    return true;
  }
  if (normCmd === "m_rotate") {
    const cur = Number.parseInt(targetEl.dataset.woDeg ?? "0", 10) || 0;
    const next = (cur + 90) % 360;
    targetEl.dataset.woDeg = String(next);
    targetEl.style.transform = `rotate(${next}deg)`;
    onMutated();
    return true;
  }
  return false;
}

function applyShapeFillAndLineGalleryCmd(targetEl: HTMLElement, normCmd: string, onMutated: () => void): boolean {
  if (normCmd === "jp_editpoints" || normCmd === "editpoints") {
    toggleShapeEditPoints(targetEl);
    return true;
  }
  if (normCmd.includes("gradiantfill") || normCmd.includes("gradientfill")) {
    targetEl.style.background = "linear-gradient(135deg, #dbeafe 0%, #3b82f6 100%)";
    onMutated();
    return true;
  }
  if (normCmd.includes("texturefill") || normCmd.includes("patternfill")) {
    targetEl.style.backgroundImage = "repeating-linear-gradient(45deg, rgba(37,99,235,0.12) 0 6px, transparent 6px 12px)";
    onMutated();
    return true;
  }
  if (normCmd.includes("linestyle") || normCmd.includes("dashstyle") || normCmd.includes("arrowstyle")) {
    targetEl.style.borderStyle = normCmd.includes("dash") ? "dashed" : "solid";
    targetEl.style.borderWidth = "2px";
    onMutated();
    return true;
  }
  return false;
}

/** 处理绘图工具、文本工具与图片工具的扩展命令。 */
export function applyExtendedDrawingAndTextToolCommand(
  pageEl: HTMLElement,
  targetEl: HTMLElement | null,
  normCmd: string,
  payloadValue: string | undefined,
  onMutated: () => void
): boolean {
  if (normCmd === "rbgrid" || normCmd === "rbguides" || normCmd === "rbshowhidegrid") {
    openDrawingGridDialog(pageEl);
    return true;
  }
  if (!targetEl) return false;
  if (applyDrawingSettingsDialogCommand(targetEl, normCmd, onMutated)) return true;
  if (applyDrawingImageToolsCommand(targetEl, normCmd, onMutated)) return true;
  if (applyDrawingVectorAndTextCommand(pageEl, targetEl, normCmd, payloadValue, onMutated)) return true;
  if (applyShapeFillAndLineGalleryCmd(targetEl, normCmd, onMutated)) return true;
  if (normCmd === "morefontfill" || normCmd === "morefontoutline") {
    openColorDialog({
      initialColor: "#2563eb",
      onApply: (hex) => {
        if (normCmd === "morefontfill") targetEl.style.color = hex;
        else targetEl.style.setProperty("-webkit-text-stroke", `1px ${hex}`);
        onMutated();
      }
    });
    return true;
  }
  if (applyShapeBoxEffects(targetEl, normCmd) || applyTextArtEffectsOnShape(targetEl, normCmd, payloadValue)) {
    onMutated();
    showCommandExecutionToast(t("writer.drawingAndExtras.shapeEffectAppliedToast"));
    return true;
  }
  return false;
}

function buildEmbeddedObjectHtml(objKind: string, isIconMode: boolean, fileName: string): string {
  if (isIconMode || fileName) {
    const label = fileName || objKind;
    return `<div contenteditable="false" data-wo-embedded-obj="${objKind}" style="display:inline-flex;align-items:center;gap:8px;margin:8px 4px;padding:8px 12px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;font-size:12px;"><span>📎</span><strong>${label}</strong></div>`;
  }
  if (objKind === "sheet") {
    return `<div contenteditable="false" data-wo-embedded-obj="sheet" style="margin:10px 0;padding:8px;border:1px solid #94a3b8;background:#fff;"><table style="width:100%;border-collapse:collapse;font-size:12px;"><tr><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:4px;">A</th><th style="border:1px solid #cbd5e1;background:#f1f5f9;padding:4px;">B</th></tr><tr><td style="border:1px solid #cbd5e1;padding:4px;">100</td><td style="border:1px solid #cbd5e1;padding:4px;">200</td></tr></table></div>`;
  }
  if (objKind === "formula") {
    return `<p><span data-wo-equation="1" data-wo-latex="a^2 + b^2 = c^2" contenteditable="false">a² + b² = c²</span></p>`;
  }
  return `<div data-wo-shape="1" data-wo-embedded-obj="drawing" style="width:220px;height:90px;margin:10px 0;border:1.5px solid #2563eb;border-radius:6px;background:#eff6ff;display:flex;align-items:center;justify-content:center;font-size:12px;color:#1e40af;">Drawing Canvas</div>`;
}

/** 对照原版 Insert Object 打开「插入对象」对话框（RbInsertObjectToolBar）。 */
export function openInsertEmbeddedObjectDialog(onInsertHtml: (html: string) => void): void {
  let pickedFileName = "";
  const typeSelect = document.createElement("select");
  typeSelect.name = "embedObjectType";
  typeSelect.style.cssText = "flex:1;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  for (const [val, key] of [["sheet", "objTypeSheet"], ["drawing", "objTypeDrawing"], ["formula", "objTypeFormula"]] as const) {
    typeSelect.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: t(`writer.drawingAndExtras.${key}`) }));
  }
  const iconChk = makeCheckRow(t("writer.drawingAndExtras.displayAsIconLabel"), "displayAsIconChk", false);
  const fileBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.chooseFileBtn") });
  const fileSpan = Object.assign(document.createElement("span"), { style: "font-size:11px;color:#64748b;" });
  fileBtn.addEventListener("click", () => {
    const fileInput = Object.assign(document.createElement("input"), { type: "file" });
    fileInput.addEventListener("change", () => {
      pickedFileName = fileInput.files?.[0]?.name ?? "";
      fileSpan.textContent = pickedFileName;
    });
    fileInput.click();
  });
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInsertObject";
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;font-size:12px;";
  const fileRow = Object.assign(document.createElement("div"), { style: "display:flex;align-items:center;gap:8px;" });
  fileRow.append(fileBtn, fileSpan);
  body.append(makeFieldRow(t("writer.drawingAndExtras.objectTypeLabel"), typeSelect), fileRow, iconChk.row);
  openWriterFormDialog({
    title: t("writer.drawingAndExtras.insertObjectTitle"),
    dialogId: "wo-insert-object-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      onInsertHtml(buildEmbeddedObjectHtml(typeSelect.value, iconChk.input.checked, pickedFileName));
      showCommandExecutionToast(t("writer.drawingAndExtras.objectInsertedToast"));
      return true;
    }
  });
}

/** 打开轻量「图片编辑」滤镜调节对话框（photoeditlite_pictool）。 */
export function openPhotoEditLiteDialog(imgEl: HTMLImageElement, onCommitted: () => void): void {
  const bInput = Object.assign(document.createElement("input"), { type: "number", name: "picBrightness", min: "20", max: "200", value: imgEl.dataset.woBright ?? "100" });
  const cInput = Object.assign(document.createElement("input"), { type: "number", name: "picContrast", min: "20", max: "200", value: imgEl.dataset.woContrast ?? "100" });
  const sInput = Object.assign(document.createElement("input"), { type: "number", name: "picSaturate", min: "0", max: "250", value: imgEl.dataset.woSat ?? "100" });
  for (const inp of [bInput, cInput, sInput]) {
    inp.style.cssText = "width:80px;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;";
  }
  const grayChk = makeCheckRow(t("writer.drawingAndExtras.grayscaleLabel"), "picGrayChk", imgEl.dataset.woGray === "1");
  const body = document.createElement("div");
  body.dataset.objectName = "PhotoEditLiteDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  body.append(
    makeFieldRow(t("writer.drawingAndExtras.brightnessLabel"), bInput),
    makeFieldRow(t("writer.drawingAndExtras.contrastLabel"), cInput),
    makeFieldRow(t("writer.drawingAndExtras.saturateLabel"), sInput),
    grayChk.row
  );
  openWriterFormDialog({
    title: t("writer.drawingAndExtras.photoEditTitle"),
    dialogId: "wo-photo-edit-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      imgEl.dataset.woBright = bInput.value;
      imgEl.dataset.woContrast = cInput.value;
      imgEl.dataset.woSat = sInput.value;
      imgEl.dataset.woGray = grayChk.input.checked ? "1" : "0";
      imgEl.style.filter = `brightness(${bInput.value}%) contrast(${cInput.value}%) saturate(${sInput.value}%) grayscale(${grayChk.input.checked ? 100 : 0}%)`;
      onCommitted();
      showCommandExecutionToast(t("writer.drawingAndExtras.photoEditAppliedToast"));
      return true;
    }
  });
}

/** 由 JPEG 二进制与宽高构造合法的单页 PDF 1.4 字节数组（纯函数，供测试与下载复用）。 */
export function buildSingleImagePdfBytes(jpegBytes: Uint8Array, widthPx: number, heightPx: number): Uint8Array {
  const wPt = Math.max(72, Math.min(540, Math.round(widthPx * 0.75)));
  const hPt = Math.max(72, Math.min(760, Math.round(heightPx * 0.75)));
  const enc = new TextEncoder();
  const obj1 = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  const obj2 = "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n";
  const obj3 = `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`;
  const obj4Head = `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${Math.max(1, widthPx)} /Height ${Math.max(1, heightPx)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`;
  const obj4Tail = "\nendstream\nendobj\n";
  const stream5 = `q ${wPt} 0 0 ${hPt} 0 0 cm /Im0 Do Q`;
  const obj5 = `5 0 obj\n<< /Length ${stream5.length} >>\nstream\n${stream5}\nendstream\nendobj\n`;
  const pHead = enc.encode(`%PDF-1.4\n${obj1}${obj2}${obj3}${obj4Head}`);
  const pTail = enc.encode(`${obj4Tail}${obj5}trailer\n<< /Root 1 0 R /Size 6 >>\n%%EOF\n`);
  const merged = new Uint8Array(pHead.length + jpegBytes.length + pTail.length);
  merged.set(pHead, 0);
  merged.set(jpegBytes, pHead.length);
  merged.set(pTail, pHead.length + jpegBytes.length);
  return merged;
}

function rasterizeImageToSlice(imgEl: HTMLImageElement): PdfImageSlice {
  const wPx = Math.max(1, imgEl.naturalWidth || imgEl.width || 240);
  const hPx = Math.max(1, imgEl.naturalHeight || imgEl.height || 160);
  const canvas = Object.assign(document.createElement("canvas"), { width: wPx, height: hPx });
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, wPx, hPx);
    try { ctx.drawImage(imgEl, 0, 0, wPx, hPx); } catch { ctx.fillRect(0, 0, wPx, hPx); }
  }
  const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
  const binStr = atob(dataUrl.split(",")[1] ?? "");
  const jpegBytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) jpegBytes[i] = binStr.charCodeAt(i);
  return { jpegBytes, widthPx: wPx, heightPx: hPx };
}

function triggerPdfSliceDownload(slices: readonly PdfImageSlice[]): void {
  const pdfBytes = buildAspectPreservingMultiImagePdfBytes(slices);
  const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" }));
  const link = Object.assign(document.createElement("a"), { href: blobUrl, download: "image-export.pdf" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  showCommandExecutionToast(t("writer.drawingAndExtras.photo2PdfExportedToast"));
}

/** 图片转 PDF（Photo2Pdf）：支持单图或多图等比缩放合并生成多页 A4 PDF。 */
export function exportActiveOrPickedPhotoToPdf(activeImg: HTMLImageElement | null): void {
  if (activeImg) {
    triggerPdfSliceDownload([rasterizeImageToSlice(activeImg)]);
    return;
  }
  const fileInput = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", multiple: true });
  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files ?? []);
    if (files.length === 0) return;
    Promise.all(
      files.map(
        (file) =>
          new Promise<PdfImageSlice>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              const img = new Image();
              img.onload = () => resolve(rasterizeImageToSlice(img));
              img.onerror = () => resolve({ jpegBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), widthPx: 100, heightPx: 100 });
              img.src = String(reader.result ?? "");
            };
            reader.readAsDataURL(file);
          })
      )
    ).then((slices) => triggerPdfSliceDownload(slices));
  });
  fileInput.click();
}

function speakPageText(pageEl: HTMLElement, rate: number): void {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const text = (pageEl.innerText || "").trim().slice(0, 500);
  if (!text) return;
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = rate;
  window.speechSynthesis.speak(utter);
}

/** 切换右上角非挤压悬浮朗读控制栏（TextToSpeechToolBar）。 */
export function toggleTextToSpeechToolbar(pageEl: HTMLElement): void {
  const existing = document.getElementById(TTS_BAR_ID);
  if (existing) {
    existing.remove();
    showCommandExecutionToast(t("writer.canvas.speechStoppedToast"));
    return;
  }
  const bar = document.createElement("div");
  bar.id = TTS_BAR_ID;
  bar.dataset.woFindIgnore = "1";
  bar.style.cssText =
    "position:fixed;top:118px;right:28px;z-index:9500;display:flex;align-items:center;gap:8px;padding:6px 12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:18px;box-shadow:0 6px 18px rgba(15,23,42,0.14);font-size:12px;";
  const rateSelect = document.createElement("select");
  for (const rateStr of ["0.75", "1", "1.25", "1.5"]) {
    rateSelect.appendChild(Object.assign(document.createElement("option"), { value: rateStr, textContent: `${rateStr}x`, selected: rateStr === "1" }));
  }
  const playBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.ttsPlayBtn") });
  const stopBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.ttsStopBtn") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.ttsCloseBtn") });
  playBtn.addEventListener("click", () => speakPageText(pageEl, Number.parseFloat(rateSelect.value) || 1));
  stopBtn.addEventListener("click", () => { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); });
  closeBtn.addEventListener("click", () => bar.remove());
  bar.append(document.createTextNode(t("writer.drawingAndExtras.ttsBarTitle")), playBtn, stopBtn, document.createTextNode(t("writer.drawingAndExtras.ttsRateLabel")), rateSelect, closeBtn);
  document.body.appendChild(bar);
  showCommandExecutionToast(t("writer.drawingAndExtras.ttsBarTitle"));
}

/** 按标准 RIFF WAVE (8kHz 16-bit PCM Mono) 合成文本节律音频字节流（纯函数，供测试与导出下载复用）。 */
export function synthesizeTextToWavBytes(rawText: string, rate = 1): Uint8Array {
  const sampleRate = 8000;
  const safeRate = Math.max(0.5, Math.min(2, rate));
  const chars = Array.from(rawText.trim() || "Web Office").slice(0, 120);
  const samplesPerChar = Math.max(240, Math.round((sampleRate * 0.09) / safeRate));
  const totalSamples = Math.max(800, chars.length * samplesPerChar);
  const dataBytes = totalSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeAscii = (offset: number, str: string): void => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  fillPcmSpeechEnvelope(view, chars, samplesPerChar, sampleRate);
  return new Uint8Array(buf);
}

function fillPcmSpeechEnvelope(view: DataView, chars: readonly string[], samplesPerChar: number, sampleRate: number): void {
  let sampleIdx = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const code = chars[i].codePointAt(0) ?? 65;
    const isPause = /[\s,.;:!?，。；：！？]/.test(chars[i]);
    const freqHz = 170 + (code % 19) * 14;
    for (let j = 0; j < samplesPerChar; j += 1) {
      let pcm = 0;
      if (!isPause) {
        const env = Math.sin((Math.PI * j) / samplesPerChar);
        pcm = Math.round(Math.sin((2 * Math.PI * freqHz * j) / sampleRate) * 7200 * env);
      }
      view.setInt16(44 + sampleIdx * 2, pcm, true);
      sampleIdx += 1;
    }
  }
}

function triggerWavBytesDownload(wavBytes: Uint8Array): void {
  const blobUrl = URL.createObjectURL(new Blob([new Uint8Array(wavBytes)], { type: "audio/wav" }));
  const link = Object.assign(document.createElement("a"), { href: blobUrl, download: "document-speech.wav" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

/** 打开「文档转音频 / 导出语音」对话框（TextToVoice / TextToSpeechOutput），生成真实 .wav 下载。 */
export function openTextToVoiceExportDialog(pageEl: HTMLElement): void {
  const plainText = (pageEl.innerText || "").trim();
  const rateSelect = document.createElement("select");
  rateSelect.name = "ttsExportRate";
  rateSelect.style.cssText = "width:90px;height:24px;border:1px solid #cbd5e1;border-radius:3px;";
  for (const rateVal of ["0.8", "1", "1.25", "1.5"]) {
    rateSelect.appendChild(Object.assign(document.createElement("option"), { value: rateVal, textContent: `${rateVal}x`, selected: rateVal === "1" }));
  }
  const previewBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.drawingAndExtras.ttsPreviewBtn") });
  previewBtn.addEventListener("click", () => speakPageText(pageEl, Number.parseFloat(rateSelect.value) || 1));
  const body = document.createElement("div");
  body.dataset.objectName = "TextToVoiceDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;font-size:12px;";
  const info = Object.assign(document.createElement("div"), { textContent: t("writer.drawingAndExtras.ttsCharCount", { count: plainText.length }) });
  body.append(info, makeFieldRow(t("writer.drawingAndExtras.ttsRateLabel"), rateSelect), previewBtn);
  openWriterFormDialog({
    title: t("writer.drawingAndExtras.ttsExportTitle"),
    dialogId: "wo-tts-export-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const rateNum = Number.parseFloat(rateSelect.value) || 1;
      const wavBytes = synthesizeTextToWavBytes(plainText, rateNum);
      triggerWavBytesDownload(wavBytes);
      showCommandExecutionToast(t("writer.drawingAndExtras.ttsExportWavToast"));
      return true;
    }
  });
}
