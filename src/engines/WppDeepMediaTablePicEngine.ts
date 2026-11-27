import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { isEnglishLocale } from "../i18n";
import {
  getWppTabSessionEpoch,
  type WppSlideData,
  type WppSlideMasterConfig,
  type WppStageLayer
} from "./WppPresentationCanvas";
import {
  deleteWppTableColUnified,
  deleteWppTableRowUnified,
  insertWppTableColUnified,
  insertWppTableRowUnified,
  mergeWppTableCellsUnified,
  splitWppTableCellUnified
} from "./WppTableAndShapePresetsCodec";

export interface WppDeepCommandHost {
  slides: WppSlideData[];
  activeIndex: number;
  curSlide: WppSlideData;
  normCmd: string;
  rawCmdId: string;
  payloadValue?: string;
  labelText: string;
  getSelectedLayerId: () => string;
  getSelectedLayerIds: () => string[];
  selectLayers: (ids: readonly string[]) => void;
  getFocusedCell: () => { row: number; col: number };
  setFocusedCell: (row: number, col: number) => void;
  getMasterConfig: () => WppSlideMasterConfig;
  notifyContextTabs: (tabIds: string[], shouldRaise: boolean) => void;
  rebuildStage: () => void;
  launchSlideShow: (slides: WppSlideData[], startIdx: number) => void;
}

const TABLE_STYLE_PALETTES: ReadonlyArray<{ id: string; fill: string; border: string; text: string }> = [
  { id: "ocean-band", fill: "#eff6ff", border: "#2563eb", text: "#1e3a8a" },
  { id: "emerald-grid", fill: "#ecfdf5", border: "#059669", text: "#065f46" },
  { id: "amber-accent", fill: "#fffbeb", border: "#d97706", text: "#78350f" },
  { id: "slate-clean", fill: "#f8fafc", border: "#475569", text: "#0f172a" }
];

const CHART_SUBTYPE_BY_CMD: Readonly<Record<string, string>> = {
  chartcolumn: "column",
  chartbar: "bar",
  chartline: "line",
  chartradar: "radar",
  chartstock: "stock",
  chartarea: "area",
  chartcombination: "combo",
  chartpie: "pie",
  chartscatter: "scatter",
  chartbubble: "bubble"
};

export function bilingualToast(enMsg: string, zhMsg: string): void {
  showCommandExecutionToast(isEnglishLocale() ? enMsg : zhMsg);
}

function parsePositiveNumberPayload(rawPayload: string | undefined): number | null {
  if (!rawPayload) return null;
  const cleanPart = rawPayload.split("|")[0]?.trim() ?? "";
  const matched = cleanPart.match(/^(\d+(?:\.\d+)?)/);
  if (!matched) return null;
  const val = Number.parseFloat(matched[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function ensureTargetTableLayer(host: WppDeepCommandHost, createIfMissing: boolean): WppStageLayer | null {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const selId = host.getSelectedLayerId();
  const activeTbl = layers.find((ly) => ly.layerId === selId && ly.layerKind === "table");
  if (activeTbl) return activeTbl;
  const firstTbl = layers.find((ly) => ly.layerKind === "table");
  if (firstTbl) {
    host.selectLayers([firstTbl.layerId]);
    host.notifyContextTabs(["CT_TableTool", "CT_DesignTable"], false);
    return firstTbl;
  }
  if (!createIfMissing) return null;
  const isEn = isEnglishLocale();
  const matrix: string[][] = [
    [isEn ? "Col 1" : "列 1", isEn ? "Col 2" : "列 2", isEn ? "Col 3" : "列 3"],
    ["A1", "B1", "C1"],
    ["A2", "B2", "C2"]
  ];
  const created: WppStageLayer = {
    layerId: `layer-tbl-auto-${Date.now()}`,
    layerKind: "table",
    leftPx: 84,
    topPx: 220,
    widthPx: 330,
    heightPx: 108,
    tableMatrix: matrix,
    fillHex: "#ffffff",
    borderHex: "#cbd5e1"
  };
  layers.push(created);
  host.selectLayers([created.layerId]);
  host.notifyContextTabs(["CT_TableTool", "CT_DesignTable"], false);
  return created;
}

function handleTableRowColMutation(host: WppDeepCommandHost, cmd: string): boolean {
  const isInsertRowAbove = cmd === "insertrowsabove_alwaysvisible" || cmd === "insertrowaboveintabletooltab";
  const isInsertRowBelow = cmd === "insertrowsbelow_alwaysvisible" || cmd === "insertrowbelowintabletooltab";
  const isInsertColLeft = cmd === "insertcolumnsleft_alwaysvisible" || cmd === "insertcolumnleftintabletooltab";
  const isInsertColRight = cmd === "insertcolumnsright_alwaysvisible" || cmd === "insertcolumnrightintabletooltab";
  if (!isInsertRowAbove && !isInsertRowBelow && !isInsertColLeft && !isInsertColRight) return false;
  const tbl = ensureTargetTableLayer(host, true);
  if (!tbl) return false;
  const focus = host.getFocusedCell();
  if (isInsertRowAbove || isInsertRowBelow) {
    insertWppTableRowUnified(tbl, focus.row, isInsertRowAbove ? "above" : "below");
    bilingualToast("Inserted table row", "已插入表格行");
    return true;
  }
  const cols = Math.max(1, tbl.tableMatrix?.[0]?.length ?? 1);
  const hdr = isEnglishLocale() ? `Col ${cols + 1}` : `列 ${cols + 1}`;
  insertWppTableColUnified(tbl, focus.col, isInsertColLeft ? "left" : "right", hdr);
  bilingualToast("Inserted table column", "已插入表格列");
  return true;
}

function handleTableDeleteCommands(host: WppDeepCommandHost, cmd: string): boolean {
  const isDelTbl = cmd === "deletetableintabletooltab";
  const isDelRow = cmd.includes("deleterows") || cmd.startsWith("rbdeleterows") || cmd === "deletecellsintabletooltab";
  const isDelCol = cmd.includes("deletecolumns");
  const isDelMenu = cmd === "deletemenuintabletooltab";
  if (!isDelTbl && !isDelRow && !isDelCol && !isDelMenu) return false;
  const tbl = ensureTargetTableLayer(host, false);
  if (!tbl) {
    bilingualToast("No active slide table to delete", "当前幻灯片无待删除的表格元素");
    return true;
  }
  if (isDelTbl) {
    host.curSlide.stageLayers = (host.curSlide.stageLayers ?? []).filter((ly) => ly.layerId !== tbl.layerId);
    host.selectLayers([]);
    bilingualToast("Deleted table layer", "已删除舞台表格图层");
    return true;
  }
  const focus = host.getFocusedCell();
  if (isDelRow || isDelMenu) {
    deleteWppTableRowUnified(tbl, focus.row);
  } else if (isDelCol) {
    deleteWppTableColUnified(tbl, focus.col);
  }
  bilingualToast("Updated table rows/columns", "已更新表格行列结构");
  return true;
}

function handleTableMergeAndSplit(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd !== "mergecells" && cmd !== "splitcellsintabletooltab") return false;
  const tbl = ensureTargetTableLayer(host, true);
  if (!tbl) return false;
  const focus = host.getFocusedCell();
  if (cmd === "mergecells") {
    const explicitRange = host.payloadValue && !host.payloadValue.includes("|") ? host.payloadValue.trim() : undefined;
    mergeWppTableCellsUnified(tbl, focus.row, focus.col, explicitRange);
    bilingualToast("Merged adjacent table cells", "已合并相邻表格单元格");
    return true;
  }
  const cols = Math.max(1, tbl.tableMatrix?.[0]?.length ?? 1);
  const hdr = isEnglishLocale() ? `Split ${cols + 1}` : `拆分列 ${cols + 1}`;
  const splitMode = splitWppTableCellUnified(tbl, focus.row, focus.col, hdr);
  if (splitMode === "unmerged") {
    bilingualToast("Unmerged selected table cell", "已取消合并当前单元格并恢复网格");
  } else {
    bilingualToast("Split selected cell into two columns", "已将单元格拆分为两列");
  }
  return true;
}

function handleTableDistributionAndSizing(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd !== "distrowsevenly" && cmd !== "distcolumnsevenly" && cmd !== "cellheight" && cmd !== "cellwidth") {
    return false;
  }
  const tbl = ensureTargetTableLayer(host, true);
  if (!tbl) return false;
  const mat = tbl.tableMatrix ?? [["A1", "B1"], ["A2", "B2"]];
  const rowCount = Math.max(1, mat.length);
  const colCount = Math.max(1, mat[0]?.length ?? 1);
  const explicitVal = parsePositiveNumberPayload(host.payloadValue);
  if (cmd === "distrowsevenly") {
    const evenH = Math.max(28, Math.round(tbl.heightPx / rowCount));
    tbl.rowHeightsPx = Array.from({ length: rowCount }, () => evenH);
    tbl.heightPx = evenH * rowCount;
    bilingualToast(`Distributed ${rowCount} rows evenly (${evenH}px each)`, `已均分 ${rowCount} 行高度（每行 ${evenH}px）`);
    return true;
  }
  if (cmd === "distcolumnsevenly") {
    const evenW = Math.max(76, Math.round(tbl.widthPx / colCount));
    tbl.colWidthsPx = Array.from({ length: colCount }, () => evenW);
    tbl.widthPx = evenW * colCount;
    bilingualToast(`Distributed ${colCount} columns evenly (${evenW}px each)`, `已均分 ${colCount} 列宽度（每列 ${evenW}px）`);
    return true;
  }
  if (cmd === "cellheight") {
    const nextRowH = explicitVal ? Math.round(explicitVal) : Math.round(tbl.heightPx / rowCount) + 10;
    tbl.rowHeightsPx = Array.from({ length: rowCount }, () => nextRowH);
    tbl.heightPx = Math.max(48, nextRowH * rowCount);
    bilingualToast(`Cell row height set to ${nextRowH}px`, `单元格行高已设为 ${nextRowH}px`);
    return true;
  }
  const nextColW = explicitVal ? Math.round(explicitVal) : Math.round(tbl.widthPx / colCount) + 18;
  tbl.colWidthsPx = Array.from({ length: colCount }, () => nextColW);
  tbl.widthPx = Math.max(96, nextColW * colCount);
  bilingualToast(`Cell column width set to ${nextColW}px`, `单元格列宽已设为 ${nextColW}px`);
  return true;
}

function handleTableVerticalAlignAndMargins(host: WppDeepCommandHost, cmd: string): boolean {
  const isMultiLayerAlign = host.getSelectedLayerIds().length >= 2 && (cmd === "aligntop" || cmd === "alignbottom");
  if (isMultiLayerAlign) return false;
  const vMap: Readonly<Record<string, "top" | "middle" | "bottom">> = {
    aligntop: "top",
    rbaligntop: "top",
    hanging: "top",
    rbaligncenter: "middle",
    centered: "middle",
    roman: "middle",
    alignbottom: "bottom",
    rbalignbottom: "bottom",
    upholdingfixed: "bottom"
  };
  const targetV = vMap[cmd];
  if (targetV) {
    const selId = host.getSelectedLayerId();
    const selLayer = (host.curSlide.stageLayers ?? []).find((ly) => ly.layerId === selId);
    const fallbackTbl = selLayer ?? ensureTargetTableLayer(host, false);
    if (fallbackTbl) fallbackTbl.verticalAlign = targetV;
    else host.curSlide.verticalAlign = targetV;
    bilingualToast(`Vertical alignment: ${targetV}`, `垂直对齐已设为: ${targetV}`);
    return true;
  }
  if (cmd.startsWith("cellmargins") || cmd.startsWith("textmargin")) {
    const tbl = ensureTargetTableLayer(host, true);
    if (tbl) {
      tbl.cellPaddingPx = cmd.includes("none") ? 0 : cmd.includes("narrow") ? 2 : cmd.includes("wide") ? 10 : 5;
    }
    bilingualToast("Updated table cell margins", "已更新表格单元格边距");
    return true;
  }
  return false;
}

function isTableStyleOrSelectCommand(cmd: string): boolean {
  const styleSet = new Set([
    "rb_cleartablestyle", "tableeraser", "rb_tablestyleoption", "tablestylegallery",
    "klabelcommand", "tableeffects", "tablefontstyles", "tablefonteffects", "tableselectmenu"
  ]);
  if (styleSet.has(cmd)) return true;
  if (cmd.startsWith("tableborder") || cmd.startsWith("selecttable") || cmd.startsWith("selectcolumn") || cmd.startsWith("selectrow")) {
    return true;
  }
  return cmd.endsWith("border") || cmd.endsWith("borders");
}

function handleTableStyleAndDesignCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "drawtableintoolbar") {
    const existed = ensureTargetTableLayer(host, false);
    const tbl = existed ?? ensureTargetTableLayer(host, true);
    if (existed && tbl?.tableMatrix) {
      tbl.tableMatrix.push(Array.from({ length: Math.max(1, tbl.tableMatrix[0]?.length ?? 2) }, () => ""));
      tbl.heightPx += 32;
    }
    bilingualToast("Draw Table active on slide stage", "舞台手绘表格已就绪");
    return true;
  }
  if (!isTableStyleOrSelectCommand(cmd)) return false;
  const isClear = cmd === "rb_cleartablestyle" || cmd === "tableeraser";
  const tbl = ensureTargetTableLayer(host, false);
  if (!tbl) {
    host.getMasterConfig().defaultTableStyleId = isClear ? "plain" : "ocean-band";
    bilingualToast("Updated presentation table style preset", "已更新演示文稿默认表格样式预设");
    return true;
  }
  if (isClear || cmd === "noborder") {
    tbl.fillHex = "#ffffff";
    tbl.borderHex = cmd === "noborder" ? "transparent" : "#cbd5e1";
    tbl.textColor = "#0f172a";
    tbl.tableStyleId = "plain";
    tbl.isBold = false;
    bilingualToast("Cleared table style formatting", "已清除表格样式格式");
    return true;
  }
  const curIdx = TABLE_STYLE_PALETTES.findIndex((palItem) => palItem.id === tbl.tableStyleId);
  const nextStyle = TABLE_STYLE_PALETTES[(curIdx + 1) % TABLE_STYLE_PALETTES.length];
  tbl.tableStyleId = nextStyle.id;
  tbl.fillHex = nextStyle.fill;
  tbl.borderHex = host.payloadValue?.startsWith("#") ? host.payloadValue : nextStyle.border;
  tbl.textColor = nextStyle.text;
  tbl.tableHeaderBand = true;
  tbl.tableApplyScope = cmd === "klabelcommand" ? (host.payloadValue ?? "wholeTable") : tbl.tableApplyScope;
  bilingualToast(`Applied table style: ${nextStyle.id}`, `已应用表格样式: ${nextStyle.id}`);
  return true;
}

function resolveActiveVisualLayer(host: WppDeepCommandHost, createFallback: boolean): WppStageLayer | null {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const selId = host.getSelectedLayerId();
  const hit = layers.find((ly) => ly.layerId === selId) ?? layers.find((ly) => ly.layerKind === "picture") ?? layers[0];
  if (hit) return hit;
  if (!createFallback) return null;
  const created: WppStageLayer = {
    layerId: `layer-vis-${Date.now()}`,
    layerKind: "shape",
    leftPx: 120,
    topPx: 200,
    widthPx: 240,
    heightPx: 150,
    origWidthPx: 240,
    origHeightPx: 150,
    fillHex: "#eff6ff",
    borderHex: "#2563eb",
    textContent: isEnglishLocale() ? "Graphic Element" : "图形对象"
  };
  layers.push(created);
  host.selectLayers([created.layerId]);
  return created;
}

function openWppImagePreviewModal(layer: WppStageLayer): void {
  if (typeof document === "undefined") return;
  const isEn = isEnglishLocale();
  const title = isEn ? "Image Preview & Filter Inspector" : "图片预览与滤镜参数检视";
  const bPct = layer.brightnessPct ?? 100;
  const cPct = layer.contrastPct ?? 100;
  const oPct = layer.opacityPct ?? 100;
  const infoHtml = isEn
    ? `<div id="wo-wpp-image-preview-modal"><p>Size: <strong>${layer.widthPx} × ${layer.heightPx} px</strong></p><p>Brightness: <strong>${bPct}%</strong> · Contrast: <strong>${cPct}%</strong> · Opacity: <strong>${oPct}%</strong></p></div>`
    : `<div id="wo-wpp-image-preview-modal"><p>尺寸：<strong>${layer.widthPx} × ${layer.heightPx} px</strong></p><p>亮度：<strong>${bPct}%</strong> · 对比度：<strong>${cPct}%</strong> · 不透明度：<strong>${oPct}%</strong></p></div>`;
  showNativeDialogModal(title, infoHtml);
}

function handlePictureSizeAndLockCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd !== "shapeheight" && cmd !== "shapewidth" && cmd !== "picturelockrate" && cmd !== "pictureresetsize") {
    return false;
  }
  const layer = resolveActiveVisualLayer(host, true);
  if (!layer) return false;
  layer.origWidthPx = layer.origWidthPx ?? layer.widthPx;
  layer.origHeightPx = layer.origHeightPx ?? layer.heightPx;
  if (cmd === "picturelockrate") {
    layer.lockAspectRatio = !layer.lockAspectRatio;
    bilingualToast(
      layer.lockAspectRatio ? "Aspect ratio locked" : "Aspect ratio unlocked",
      layer.lockAspectRatio ? "已锁定纵横比" : "已取消锁定纵横比"
    );
    return true;
  }
  if (cmd === "pictureresetsize") {
    layer.widthPx = layer.origWidthPx;
    layer.heightPx = layer.origHeightPx;
    layer.rotationDeg = 0;
    bilingualToast("Reset object to original dimensions", "已重设为初始尺寸");
    return true;
  }
  const ratio = layer.widthPx / Math.max(1, layer.heightPx);
  const parsed = parsePositiveNumberPayload(host.payloadValue);
  if (cmd === "shapeheight") {
    layer.heightPx = Math.max(48, Math.round(parsed ?? layer.heightPx + 20));
    if (layer.lockAspectRatio) layer.widthPx = Math.max(48, Math.round(layer.heightPx * ratio));
  } else {
    layer.widthPx = Math.max(48, Math.round(parsed ?? layer.widthPx + 24));
    if (layer.lockAspectRatio) layer.heightPx = Math.max(48, Math.round(layer.widthPx / Math.max(0.2, ratio)));
  }
  bilingualToast(`Updated size: ${layer.widthPx}×${layer.heightPx}px`, `尺寸已更新: ${layer.widthPx}×${layer.heightPx}px`);
  return true;
}

function applyOpticalMutationToLayer(layer: WppStageLayer, cmd: string, payloadValue?: string): void {
  layer.origWidthPx = layer.origWidthPx ?? layer.widthPx;
  layer.origHeightPx = layer.origHeightPx ?? layer.heightPx;
  if (cmd === "picturemorecontrast" || cmd === "picturelesscontrast") {
    const step = cmd === "picturemorecontrast" ? 15 : -15;
    layer.contrastPct = Math.max(25, Math.min(200, (layer.contrastPct ?? 100) + step));
    return;
  }
  if (cmd === "picturemorebrightness" || cmd === "picturelessbrightness") {
    const step = cmd === "picturemorebrightness" ? 15 : -15;
    layer.brightnessPct = Math.max(25, Math.min(200, (layer.brightnessPct ?? 100) + step));
    return;
  }
  if (cmd === "picturesettransparency") {
    const parsed = parsePositiveNumberPayload(payloadValue);
    const steps = [100, 80, 60, 40];
    layer.opacityPct = parsed !== null ? Math.max(10, Math.min(100, Math.round(100 - parsed))) : steps[(steps.indexOf(layer.opacityPct ?? 100) + 1) % steps.length];
    return;
  }
  layer.brightnessPct = 100;
  layer.contrastPct = 100;
  layer.opacityPct = 100;
  layer.recolorHex = undefined;
  layer.rotationDeg = 0;
  layer.flipX = false;
  layer.flipY = false;
  layer.cropPreset = undefined;
  layer.cropInsetsPct = undefined;
  layer.widthPx = layer.origWidthPx;
  layer.heightPx = layer.origHeightPx;
}

function handlePictureFilterAndPreviewCommands(host: WppDeepCommandHost, cmd: string): boolean {
  const previewSet = new Set(["imagepreview", "photoeditlite_pictool", "imagedbclicksettingmenu", "imagedbclickpreview", "imagedbclicksetpropery"]);
  if (previewSet.has(cmd)) {
    const layer = resolveActiveVisualLayer(host, false);
    if (layer) openWppImagePreviewModal(layer);
    bilingualToast("Opened image inspector", "已打开图片检视面板");
    return true;
  }
  const filterCmds = new Set([
    "picturemorecontrast", "picturelesscontrast", "picturemorebrightness",
    "picturelessbrightness", "picturesettransparency", "resetpictureinpicturetooltab"
  ]);
  if (!filterCmds.has(cmd)) return false;
  const layer = resolveActiveVisualLayer(host, true);
  if (!layer) return false;
  applyOpticalMutationToLayer(layer, cmd, host.payloadValue);
  bilingualToast("Updated picture filter & optical style", "已更新图片滤镜与光学属性");
  return true;
}

function applyBooleanShapeGeometry(host: WppDeepCommandHost, cmd: string): void {
  const layers = host.curSlide.stageLayers ?? [];
  const selIds = host.getSelectedLayerIds();
  if (selIds.length >= 2 && cmd !== "editpoints") {
    const [primary, ...others] = layers.filter((ly) => selIds.includes(ly.layerId));
    if (primary) {
      const rightMost = Math.max(
        primary.leftPx + primary.widthPx,
        ...others.map((otherLayer) => otherLayer.leftPx + otherLayer.widthPx)
      );
      primary.widthPx = Math.max(64, rightMost - primary.leftPx);
      const dropSet = new Set(others.map((otherLayer) => otherLayer.layerId));
      host.curSlide.stageLayers = layers.filter((ly) => !dropSet.has(ly.layerId));
      host.selectLayers([primary.layerId]);
    }
  } else if (layers[0]) {
    layers[0].shapePreset = layers[0].shapePreset === "roundRect" ? "oval" : "roundRect";
  }
  bilingualToast("Applied vector shape geometry operation", "已执行矢量形状几何编辑");
}

function handleCropBooleanAndShapeStyleCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd.includes("crop") || cmd.includes("compresspictures") || cmd === "pictures_compress_tool" || cmd === "picture_batch_tool" || cmd === "picture_ocr_tool" || cmd === "kocrtoolmenu") {
    const layer = resolveActiveVisualLayer(host, false);
    if (layer) {
      if (cmd.includes("crop")) {
        layer.cropPreset = cmd.includes("oval") || cmd.includes("shape") ? "roundRect" : "fit";
        if (layer.cropPreset === "roundRect") layer.shapePreset = "roundRect";
      }
      if (cmd === "kocrtoolmenu" || cmd === "picture_ocr_tool") {
        host.curSlide.demoSlideKey = undefined;
        host.curSlide.speakerNotes = `${host.curSlide.speakerNotes} [OCR: ${layer.textContent ?? "Slide Graphic"}]`.trim();
      }
    }
    bilingualToast("Applied picture crop / processing tool", "已应用图片裁剪与图像工具设置");
    return true;
  }
  const boolSet = new Set(["mergeshapes", "uniteshapes", "hollowshapes", "fragmentshapes", "intersectshapes", "subtractshapes", "editpoints", "editshapesindrawingtooltab"]);
  if (boolSet.has(cmd)) {
    applyBooleanShapeGeometry(host, cmd);
    return true;
  }
  const styleTokens = ["shapestyles", "graphicstyles", "shapeeffects", "graphiceffects", "moreeffects", "fontstyles", "fonteffects", "morefonteffects", "fontoutline", "fontlinestyle", "fontdashstyle", "shapelinestyle", "shapedashstyle", "linestyle", "dashstyle", "arrowstyle", "gradiantfill", "texturefill", "patternfill", "filleffects", "clearwordart"];
  if (styleTokens.some((tk) => cmd.includes(tk))) {
    const layer = resolveActiveVisualLayer(host, false);
    if (layer) {
      if (cmd.includes("clearwordart")) layer.wordArtTypeId = undefined;
      else layer.borderHex = layer.borderHex === "#1d4ed8" ? "#7c3aed" : "#1d4ed8";
    }
    bilingualToast("Updated shape/text visual effect", "已更新图形与文本视觉样式");
    return true;
  }
  return false;
}

const FALLBACK_MP4_DATA_URL = "data:video/mp4;base64,AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQ==";
const FALLBACK_WAV_DATA_URL = "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQIAAAAAAA==";

function ensureMediaLayer(host: WppDeepCommandHost, kind: "video" | "audio", forceNew = false): WppStageLayer {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  if (!forceNew) {
    const selId = host.getSelectedLayerId();
    const existing =
      layers.find((ly) => ly.layerId === selId && ly.mediaKind === kind) ??
      layers.find((ly) => ly.mediaKind === kind);
    if (existing) {
      host.selectLayers([existing.layerId]);
      return existing;
    }
  }
  const isVideo = kind === "video";
  const created: WppStageLayer = {
    layerId: `layer-${kind}-${Date.now()}`,
    layerKind: "shape",
    mediaKind: kind,
    leftPx: isVideo ? 180 : 120,
    topPx: isVideo ? 150 : 320,
    widthPx: isVideo ? 320 : 240,
    heightPx: isVideo ? 180 : 54,
    fillHex: isVideo ? "#0f172a" : "#eff6ff",
    borderHex: isVideo ? "#38bdf8" : "#2563eb",
    textColor: isVideo ? "#f8fafc" : "#1e3a8a",
    mediaStartMode: "click",
    mediaVolume: "high",
    mediaDataUrl: isVideo ? FALLBACK_MP4_DATA_URL : FALLBACK_WAV_DATA_URL,
    mediaMimeType: isVideo ? "video/mp4" : "audio/wav",
    mediaFileName: isVideo ? "video.mp4" : "audio.wav",
    textContent: isVideo
      ? (isEnglishLocale() ? "🎬 Video [Click · Vol:high]" : "🎬 视频图层 [单击播放 · 音量:高]")
      : (isEnglishLocale() ? "🔊 Audio [Click · Vol:high]" : "🔊 音频图层 [单击播放 · 音量:高]")
  };
  layers.push(created);
  host.selectLayers([created.layerId]);
  host.notifyContextTabs([isVideo ? "CT_VideoTool" : "CT_AudioTool"], false);
  return created;
}

function refreshMediaLayerCaption(layer: WppStageLayer): void {
  const isEn = isEnglishLocale();
  const stateTag = layer.mediaPlaying ? (isEn ? "Playing" : "播放中") : (isEn ? "Ready" : "就绪");
  const modeTag = layer.mediaStartMode === "auto" ? (isEn ? "Auto" : "自动") : (isEn ? "OnClick" : "单击");
  const loopTag = layer.mediaLoop ? (isEn ? " · Loop" : " · 循环") : "";
  const nameTag = layer.mediaFileName ? ` (${layer.mediaFileName})` : "";
  if (layer.mediaKind === "video") {
    layer.textContent = `🎬 ${isEn ? "Video" : "视频"}${nameTag} [${stateTag} · ${modeTag}${loopTag}]`;
  } else if (layer.mediaKind === "audio") {
    const bgmTag = layer.isBackgroundMusic ? (isEn ? " · BGM" : " · 背景音乐") : "";
    layer.textContent = `🔊 ${isEn ? "Audio" : "音频"}${nameTag} [${stateTag} · ${modeTag}${loopTag}${bgmTag}]`;
  }
}

function applyDirectMediaPayloadToLayer(layer: WppStageLayer, rawPayload: string | undefined, kind: "video" | "audio"): boolean {
  if (!rawPayload) return false;
  const trimmed = rawPayload.trim();
  const pipeIdx = trimmed.indexOf("|data:");
  const explicitName = pipeIdx > 0 ? trimmed.slice(0, pipeIdx).trim() : "";
  const candidateUrl = pipeIdx > 0 ? trimmed.slice(pipeIdx + 1).trim() : trimmed;
  const dataMatch = candidateUrl.match(/^data:((?:video|audio)\/[a-zA-Z0-9+.-]+);base64,/i);
  if (!dataMatch) return false;
  const mimeType = dataMatch[1].toLowerCase();
  const extRaw = mimeType.split("/")[1]?.replace(/^mpeg$/, "mp3").replace(/[^a-z0-9]/gi, "") || (kind === "video" ? "mp4" : "mp3");
  layer.mediaDataUrl = candidateUrl;
  layer.mediaMimeType = mimeType;
  layer.mediaFileName = explicitName || `${kind}.${extRaw}`;
  return true;
}

async function readMediaBlobAsDataUrlCompat(fileBlob: Blob & { name?: string; type?: string }, fallbackMime: string): Promise<string> {
  const mime = fileBlob.type && /^(?:video|audio)\//i.test(fileBlob.type) ? fileBlob.type : fallbackMime;
  if (typeof fileBlob.arrayBuffer === "function") {
    const rawBuf = await fileBlob.arrayBuffer();
    const bytes = new Uint8Array(rawBuf);
    const chunks: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += 4096) {
      const slice = bytes.subarray(i, Math.min(i + 4096, bytes.byteLength));
      let bin = "";
      for (let j = 0; j < slice.byteLength; j += 1) bin += String.fromCharCode(slice[j]);
      chunks.push(bin);
    }
    return `data:${mime};base64,${btoa(chunks.join(""))}`;
  }
  return new Promise<string>((resolve) => {
    if (typeof FileReader === "undefined") {
      resolve("");
      return;
    }
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(typeof reader.result === "string" ? reader.result : ""));
    reader.addEventListener("error", () => resolve(""));
    reader.readAsDataURL(fileBlob);
  });
}

function promptLocalMediaFileSelection(host: WppDeepCommandHost, targetLayer: WppStageLayer, kind: "video" | "audio"): void {
  if (typeof document === "undefined" || !document.body) return;
  document.querySelectorAll('[data-wpp-media-picker="1"]').forEach((node) => node.remove());
  const fileInput = document.createElement("input");
  fileInput.setAttribute("type", "file");
  fileInput.type = "file";
  fileInput.setAttribute("accept", "video/*,audio/*");
  fileInput.dataset.wppMediaPicker = "1";
  fileInput.dataset.wppMediaKind = kind;
  fileInput.style.display = "none";
  const originEpoch = getWppTabSessionEpoch();
  fileInput.addEventListener("change", () => {
    const rawFiles = (fileInput as unknown as { files?: ArrayLike<Blob & { name?: string; type?: string }> }).files;
    const picked = rawFiles && rawFiles.length > 0 ? rawFiles[0] : undefined;
    fileInput.remove();
    if (!picked) return;
    const fallbackMime = kind === "video" ? "video/mp4" : "audio/mpeg";
    void (async () => {
      const dataUrl = await readMediaBlobAsDataUrlCompat(picked, fallbackMime);
      if (!dataUrl || originEpoch !== getWppTabSessionEpoch()) return;
      targetLayer.mediaDataUrl = dataUrl;
      targetLayer.mediaMimeType = picked.type || fallbackMime;
      targetLayer.mediaFileName = picked.name || (kind === "video" ? "local-video.mp4" : "local-audio.mp3");
      refreshMediaLayerCaption(targetLayer);
      host.rebuildStage();
      bilingualToast(`Embedded media: ${targetLayer.mediaFileName}`, `已嵌入本地媒体: ${targetLayer.mediaFileName}`);
    })();
  });
  document.body.appendChild(fileInput);
  fileInput.click();
}

function handleVideoToolCommands(host: WppDeepCommandHost, cmd: string): boolean {
  const insertVideoCmds = new Set(["insertmovie", "insertvideo", "insertlocalvideo", "linktolocalvideo"]);
  if (insertVideoCmds.has(cmd)) {
    const vid = ensureMediaLayer(host, "video", Boolean(host.payloadValue));
    const hasDirectData = applyDirectMediaPayloadToLayer(vid, host.payloadValue, "video");
    refreshMediaLayerCaption(vid);
    if (!hasDirectData) promptLocalMediaFileSelection(host, vid, "video");
    bilingualToast("Inserted slide video player layer", "已插入幻灯片视频图层");
    return true;
  }
  const isVideoCmd =
    cmd.startsWith("videotool_") ||
    cmd === "videoplay" ||
    cmd === "media_vol" ||
    cmd.startsWith("videohightvol") ||
    cmd.startsWith("videomidvol") ||
    cmd.startsWith("videolowvol") ||
    cmd.startsWith("videomutevol");
  if (!isVideoCmd) return false;
  const vid = ensureMediaLayer(host, "video");
  if (cmd === "videoplay" || cmd === "videotool_fullscreenplay") vid.mediaPlaying = !vid.mediaPlaying;
  else if (cmd === "videotool_mediatrim") vid.mediaTrimRange = host.payloadValue?.trim() || "00:02-00:45";
  else if (cmd === "videotool_mediabegin" || cmd === "videotool_mediastartmode") {
    vid.mediaStartMode = vid.mediaStartMode === "auto" ? "click" : "auto";
  } else if (cmd === "videotool_hidemedia") vid.mediaHideWhenStopped = !vid.mediaHideWhenStopped;
  else if (cmd === "videotool_loopmedia") vid.mediaLoop = !vid.mediaLoop;
  else if (cmd === "videotool_rewindmedia") vid.mediaRewind = !vid.mediaRewind;
  else if (cmd.includes("mute")) vid.mediaVolume = "mute";
  else if (cmd.includes("low")) vid.mediaVolume = "low";
  else if (cmd.includes("mid")) vid.mediaVolume = "mid";
  else vid.mediaVolume = "high";
  refreshMediaLayerCaption(vid);
  bilingualToast("Updated video playback settings", "已更新视频播放设置");
  return true;
}

function mutateAudioLayerState(aud: WppStageLayer, host: WppDeepCommandHost, cmd: string): void {
  if (cmd === "audioplay") aud.mediaPlaying = !aud.mediaPlaying;
  else if (cmd === "audiotrim") aud.mediaTrimRange = host.payloadValue?.trim() || "00:00-01:15";
  else if (cmd === "audiofadein") aud.audioFadeInSec = Math.round(((aud.audioFadeInSec ?? 0) + 0.5) * 10) / 10;
  else if (cmd === "audiofadeout") aud.audioFadeOutSec = Math.round(((aud.audioFadeOutSec ?? 0) + 0.5) * 10) / 10;
  else if (cmd === "audiobeginlabel" || cmd === "audiobegin") aud.mediaStartMode = aud.mediaStartMode === "auto" ? "click" : "auto";
  else if (cmd === "playaudiocurpage") aud.audioPlayAcrossPages = false;
  else if (cmd === "playaudioacrosspage") aud.audioPlayAcrossPages = true;
  else if (cmd === "playaudioacrosspagelineedit") {
    aud.audioPlayAcrossPages = true;
    aud.audioStopAfterSlide = Math.max(1, Math.round(parsePositiveNumberPayload(host.payloadValue) ?? host.slides.length));
  } else if (cmd === "loopaudio") aud.mediaLoop = !aud.mediaLoop;
  else if (cmd === "hideaudio") aud.mediaHideWhenStopped = !aud.mediaHideWhenStopped;
  else if (cmd === "rewindaudio") aud.mediaRewind = !aud.mediaRewind;
  else if (cmd === "backgroundmusic") {
    aud.isBackgroundMusic = !aud.isBackgroundMusic;
    aud.audioPlayAcrossPages = aud.isBackgroundMusic;
    aud.mediaLoop = aud.isBackgroundMusic;
  } else if (cmd.includes("mute")) aud.mediaVolume = "mute";
  else if (cmd.includes("low")) aud.mediaVolume = "low";
  else if (cmd.includes("mid")) aud.mediaVolume = "mid";
  else aud.mediaVolume = "high";
}

function handleAudioToolCommands(host: WppDeepCommandHost, cmd: string): boolean {
  const insertAudioCmds = new Set(["insertsound", "linksound", "insertbackgroundsound", "linkbackgroundsound"]);
  if (insertAudioCmds.has(cmd)) {
    const aud = ensureMediaLayer(host, "audio", Boolean(host.payloadValue));
    if (cmd.includes("background")) {
      aud.isBackgroundMusic = true;
      aud.audioPlayAcrossPages = true;
      aud.mediaLoop = true;
    }
    const hasDirectData = applyDirectMediaPayloadToLayer(aud, host.payloadValue, "audio");
    refreshMediaLayerCaption(aud);
    if (!hasDirectData) promptLocalMediaFileSelection(host, aud, "audio");
    bilingualToast("Inserted slide audio track layer", "已插入幻灯片音频图层");
    return true;
  }
  const audioCmdSet = new Set([
    "audioplay", "audiotrim", "audiofadein", "audiofadeout", "audiovol",
    "audiohightvol", "audiomidvol", "audiolowvol", "audiomutevol",
    "audiobeginlabel", "audiobegin", "playaudiocurpage", "playaudioacrosspage",
    "loopaudio", "playaudioacrosspagelineedit", "hideaudio", "rewindaudio",
    "backgroundmusic", "selectaudio"
  ]);
  if (!audioCmdSet.has(cmd)) return false;
  const aud = ensureMediaLayer(host, "audio");
  mutateAudioLayerState(aud, host, cmd);
  refreshMediaLayerCaption(aud);
  bilingualToast("Updated audio playback configuration", "已更新音频播放配置");
  return true;
}

function ensureChartLayer(host: WppDeepCommandHost): WppStageLayer {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const selId = host.getSelectedLayerId();
  const existing =
    layers.find((ly) => ly.layerId === selId && ly.mediaKind === "chart") ??
    layers.find((ly) => ly.mediaKind === "chart");
  if (existing) {
    host.selectLayers([existing.layerId]);
    return existing;
  }
  const created: WppStageLayer = {
    layerId: `layer-chart-${Date.now()}`,
    layerKind: "shape",
    mediaKind: "chart",
    chartType: "column",
    chartStyleIndex: 1,
    chartElements: ["title", "legend", "axis"],
    chartDataSeries: [45, 72, 60, 88],
    leftPx: 140,
    topPx: 190,
    widthPx: 340,
    heightPx: 185,
    fillHex: "#f8fafc",
    borderHex: "#2563eb",
    textColor: "#1e3a8a",
    textContent: isEnglishLocale() ? "📊 Chart [column] 45, 72, 60, 88" : "📊 图表 [column] 45, 72, 60, 88"
  };
  layers.push(created);
  host.selectLayers([created.layerId]);
  host.notifyContextTabs(["CT_ChartTools"], false);
  return created;
}

function mutateChartLayerState(chart: WppStageLayer, cmd: string, chartTypeHit?: string, payloadValue?: string): void {
  if (chartTypeHit) {
    chart.chartType = chartTypeHit;
    chart.rawChartXml = undefined;
  } else if (cmd === "changecharttype") {
    const order = ["column", "bar", "line", "pie", "area", "radar"];
    chart.chartType = order[(order.indexOf(chart.chartType ?? "column") + 1) % order.length];
    chart.rawChartXml = undefined;
  } else if (cmd === "changechartstyles" || cmd === "speedlayout") {
    const styles = ["#f8fafc", "#eff6ff", "#ecfdf5", "#fff7ed"];
    chart.chartStyleIndex = ((chart.chartStyleIndex ?? 0) + 1) % styles.length;
    chart.fillHex = styles[chart.chartStyleIndex];
  } else if (cmd === "choosedatasource" || cmd === "editdatasource") {
    const nums = (payloadValue ?? "")
      .split(",")
      .map((segStr) => Number.parseFloat(segStr.trim()))
      .filter((numVal) => Number.isFinite(numVal));
    chart.chartDataSeries =
      nums.length > 0 ? nums : (chart.chartDataSeries ?? [45, 72, 60, 88]).map((valItem) => valItem + 5);
    if (chart.chartSeriesList && chart.chartSeriesList.length > 0) {
      chart.chartSeriesList[0] = { ...chart.chartSeriesList[0], values: [...chart.chartDataSeries] };
    }
    chart.rawChartXml = undefined;
  } else if (cmd === "resettofitstyle") {
    chart.chartStyleIndex = 0;
    chart.fillHex = "#f8fafc";
    chart.borderHex = "#2563eb";
  } else if (cmd.startsWith("add") || cmd === "chartelements") {
    const elemKey = cmd.replace(/^add/, "") || "datalabels";
    const curSet = new Set(chart.chartElements ?? ["title", "legend"]);
    if (curSet.has(elemKey)) curSet.delete(elemKey);
    else curSet.add(elemKey);
    chart.chartElements = Array.from(curSet);
  }
}

function handleChartAndEquationToolCommands(host: WppDeepCommandHost, cmd: string): boolean {
  const chartTypeHit = CHART_SUBTYPE_BY_CMD[cmd];
  const chartToolSet = new Set([
    "chartininserttab", "m_chartininserttab", "addchartelements", "speedlayout",
    "changechartstyles", "changecharttype", "choosedatasource", "editdatasource",
    "chartelements", "formatchartelement", "resettofitstyle",
    "addaxis", "addaxistitle", "addcharttitle", "adddatalabels", "adddatatable",
    "adderrorbar", "addgridline", "addlegend", "addchartlines", "addtrendline", "addupdownbar"
  ]);
  if (chartTypeHit || chartToolSet.has(cmd)) {
    const chart = ensureChartLayer(host);
    mutateChartLayerState(chart, cmd, chartTypeHit, host.payloadValue);
    const seriesStr = (chart.chartDataSeries ?? [45, 72, 60, 88]).join(", ");
    const kindLbl = chart.chartType ?? "column";
    chart.textContent = isEnglishLocale() ? `📊 Chart [${kindLbl}] (${seriesStr})` : `📊 图表 [${kindLbl}] (${seriesStr})`;
    bilingualToast(`Updated slide chart (${kindLbl})`, `已更新幻灯片图表 (${kindLbl})`);
    return true;
  }
  if (cmd === "equationprofessional" || cmd === "equationnormaltext" || cmd === "equationtools" || cmd === "insertlatex" || cmd === "equationinsertnew") {
    const layer = resolveActiveVisualLayer(host, true);
    if (layer) {
      const expr = host.payloadValue?.trim() || "E = mc² + ∑(xᵢ)";
      layer.textContent = cmd === "equationnormaltext" ? expr.replace(/²/g, "^2") : `∑ ${expr}`;
      layer.isItalic = cmd !== "equationnormaltext";
    }
    bilingualToast("Updated mathematical equation layer", "已更新数学公式图层样式");
    return true;
  }
  return false;
}

export function applyWppMediaTablePicCommand(host: WppDeepCommandHost): boolean {
  const cmd = host.normCmd;
  if (handleTableRowColMutation(host, cmd)) return true;
  if (handleTableDeleteCommands(host, cmd)) return true;
  if (handleTableMergeAndSplit(host, cmd)) return true;
  if (handleTableDistributionAndSizing(host, cmd)) return true;
  if (handleTableVerticalAlignAndMargins(host, cmd)) return true;
  if (handleTableStyleAndDesignCommands(host, cmd)) return true;
  if (handlePictureSizeAndLockCommands(host, cmd)) return true;
  if (handlePictureFilterAndPreviewCommands(host, cmd)) return true;
  if (handleCropBooleanAndShapeStyleCommands(host, cmd)) return true;
  if (handleVideoToolCommands(host, cmd)) return true;
  if (handleAudioToolCommands(host, cmd)) return true;
  if (handleChartAndEquationToolCommands(host, cmd)) return true;
  return false;
}
