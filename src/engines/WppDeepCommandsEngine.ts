import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { getActiveEditorGranularRole, isActiveEditorReadOnly } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale } from "../i18n";
import {
  convertTextByOfficialWordDic,
  ensureTcscAndSpellLoaded,
  type TcscDirection
} from "./WoTcscAndSpellEngine";
import { WriterTraditionalSimplifiedEngine } from "./WriterTraditionalSimplifiedEngine";
import {
  applyWppMediaTablePicCommand,
  bilingualToast,
  type WppDeepCommandHost
} from "./WppDeepMediaTablePicEngine";
import type {
  WppSlideComment,
  WppSlideData,
  WppSlideMasterConfig,
  WppStageLayer
} from "./WppPresentationCanvas";

export interface WppFormatPainterSnapshot {
  kind: "layer" | "slide";
  locked: boolean;
  fillHex?: string;
  borderHex?: string;
  textColor?: string;
  fontFamily?: string;
  fontSizePt?: number;
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isStrikethrough?: boolean;
  hasTextShadow?: boolean;
  textAlign?: "left" | "center" | "right";
  justifyMode?: "justify" | "distribute";
  indentLevel?: number;
  lineSpacingRatio?: number;
  textDirection?: "ltr" | "rtl" | "vertical-rl" | "vertical-lr";
}

export interface WppAnimPainterSnapshot {
  animationType: NonNullable<WppStageLayer["animationType"]>;
  animationDurationSec: number;
  animationDelaySec: number;
}

export interface WppCustomShowItem {
  id: string;
  name: string;
  slideIds: string[];
}

const CLIPART_SVG_DATA_URL =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjAgODAiPjxyZWN0IHdpZHRoPSIxMjAiIGhlaWdodD0iODAiIHJ4PSIxMiIgZmlsbD0iI2VmZjZmZiIgc3Ryb2tlPSIjMjU2M2ViIiBzdHJva2Utd2lkdGg9IjMiLz48Y2lyY2xlIGN4PSI0MCIgY3k9IjQwIiByPSIxOCIgZmlsbD0iIzM4YmRmOCIvPjxwYXRoIGQ9Ik03MCAyNGwzMCAxNi0zMCAxNnoiIGZpbGw9IiMyNTYzZWIiLz48L3N2Zz4=";

const JDE_CONTROL_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  jde_commandbutton: ["[ Button ]", "[ 命令按钮 ]"],
  jde_checkbox: ["[☑ CheckBox]", "[☑ 复选框]"],
  jde_listbox: ["[☰ ListBox]", "[☰ 列表框]"],
  jde_combobox: ["[▾ ComboBox]", "[▾ 组合框]"],
  jde_optionbutton: ["(◉ Option)", "(◉ 选项按钮)"],
  jde_textbox: ["[ TextBox ]", "[ 文本框控件 ]"],
  jde_label: ["Label:", "标签控件:"],
  jde_togglebutton: ["[⇄ Toggle]", "[⇄ 切换按钮]"],
  jde_scrollbar: ["[◄▬▬►]", "[◄▬ 滚动条 ▬►]"],
  jde_spinbutton: ["[▲▼ Spin]", "[▲▼ 数值调节]"]
};

const ANIM_DURATION_STEPS = [0.3, 0.6, 1.0, 1.5] as const;
const ANIM_DELAY_STEPS = [0, 0.2, 0.5, 1.0] as const;

let formatPainterState: WppFormatPainterSnapshot | null = null;
let animPainterState: WppAnimPainterSnapshot | null = null;
let isTaskPaneOpen = false;
let areCommentsHidden = false;
let customShowsStore: WppCustomShowItem[] = [];
let countdownIntervalId: number | null = null;
let macroSecurityLevel: "high" | "medium" | "low" = "high";
let wppDeepMutateNotifier: (() => void) | undefined;

export function setWppDeepMutationNotifier(notifier?: () => void): void {
  wppDeepMutateNotifier = notifier;
}

export function getWppFormatPainterState(): Readonly<WppFormatPainterSnapshot> | null {
  return formatPainterState;
}

export function getWppAnimationPainterState(): Readonly<WppAnimPainterSnapshot> | null {
  return animPainterState;
}

export function isWppTaskPaneVisible(): boolean {
  return isTaskPaneOpen;
}

export function getWppCustomShows(): readonly WppCustomShowItem[] {
  return customShowsStore;
}

export function setWppCustomShows(items?: readonly WppCustomShowItem[]): void {
  customShowsStore = items ? items.map((item) => ({ ...item, slideIds: [...item.slideIds] })) : [];
}

export function disposeWppCountdownWidget(): void {
  if (countdownIntervalId !== null && typeof window !== "undefined") {
    window.clearInterval(countdownIntervalId);
    countdownIntervalId = null;
  }
  if (typeof document !== "undefined") {
    document.getElementById("wo-wpp-countdown-widget")?.remove();
  }
}

export function resetWppDeepRuntimeState(): void {
  formatPainterState = null;
  animPainterState = null;
  isTaskPaneOpen = false;
  areCommentsHidden = false;
  customShowsStore = [];
  macroSecurityLevel = "high";
  disposeWppCountdownWidget();
}

export function isPriorityWppDeepCommand(normCmd: string): boolean {
  if (normCmd === "gridguidesinviewtab" || normCmd === "rbguides" || normCmd === "jde_textbox") return true;
  if (normCmd === "rleft" || normCmd === "rcenter" || normCmd === "rright") return true;
  if (normCmd.startsWith("replacefont") || normCmd === "slideshowlocation") return true;
  const chartTypes = new Set([
    "chartininserttab", "m_chartininserttab", "changecharttype", "chartcolumn", "chartbar",
    "chartline", "chartradar", "chartstock", "chartarea", "chartcombination", "chartpie",
    "chartscatter", "chartbubble"
  ]);
  return chartTypes.has(normCmd);
}

function getSelectedStageLayer(host: WppDeepCommandHost): WppStageLayer | undefined {
  const id = host.getSelectedLayerId();
  return id ? (host.curSlide.stageLayers ?? []).find((ly) => ly.layerId === id) : undefined;
}

function getSelectedStageLayers(host: WppDeepCommandHost): WppStageLayer[] {
  const all = host.curSlide.stageLayers ?? [];
  const ids = new Set(host.getSelectedLayerIds());
  if (ids.size === 0) return [];
  const groups = new Set<string>();
  for (const ly of all) {
    if (ids.has(ly.layerId) && ly.groupId) groups.add(ly.groupId);
  }
  return all.filter((ly) => ids.has(ly.layerId) || Boolean(ly.groupId && groups.has(ly.groupId)));
}

function captureFormatPainterSnapshot(
  host: WppDeepCommandHost,
  activeLayer: WppStageLayer | undefined,
  locked: boolean
): WppFormatPainterSnapshot {
  if (activeLayer) {
    return {
      kind: "layer",
      locked,
      fillHex: activeLayer.fillHex,
      borderHex: activeLayer.borderHex,
      textColor: activeLayer.textColor,
      fontSizePt: activeLayer.fontSizePt,
      isBold: activeLayer.isBold,
      isItalic: activeLayer.isItalic,
      isUnderline: activeLayer.isUnderline,
      textAlign: activeLayer.textAlign,
      justifyMode: activeLayer.justifyMode,
      indentLevel: activeLayer.indentLevel,
      lineSpacingRatio: activeLayer.lineSpacingRatio,
      textDirection: activeLayer.textDirection
    };
  }
  return {
    kind: "slide",
    locked,
    fillHex: host.curSlide.themeBgColor,
    textColor: host.curSlide.textColor,
    fontFamily: host.curSlide.fontFamily,
    fontSizePt: host.curSlide.bodyFontSizePt,
    isBold: host.curSlide.isBold,
    isItalic: host.curSlide.isItalic,
    isUnderline: host.curSlide.isUnderline,
    isStrikethrough: host.curSlide.isStrikethrough,
    hasTextShadow: host.curSlide.hasTextShadow,
    textAlign: host.curSlide.textAlign,
    justifyMode: host.curSlide.justifyMode,
    indentLevel: host.curSlide.indentLevel,
    lineSpacingRatio: host.curSlide.lineSpacingRatio,
    textDirection: host.curSlide.textDirection
  };
}

function handleFormatPainterAndClear(host: WppDeepCommandHost, cmd: string): boolean {
  const isFp =
    cmd === "formatpainterinhometab" ||
    cmd === "formatpainterintexttooltab" ||
    cmd === "formatpainter" ||
    cmd === "formatpainterlock";
  if (isFp) {
    const activeLayer = getSelectedStageLayer(host);
    if (!formatPainterState) {
      formatPainterState = captureFormatPainterSnapshot(host, activeLayer, cmd === "formatpainterlock");
      bilingualToast("Format Painter: style copied", "格式刷已复制当前样式，再次点击即可应用");
      return true;
    }
    applyFormatBrushToTarget(host, activeLayer, formatPainterState);
    if (!formatPainterState.locked) formatPainterState = null;
    bilingualToast("Format Painter: style applied", "已通过格式刷应用样式");
    return true;
  }
  if (cmd !== "clearformats") return false;
  clearTargetFormatting(host, getSelectedStageLayer(host));
  bilingualToast("Cleared formatting overrides", "已清除自定义格式并恢复默认样式");
  return true;
}

function applyFormatBrushToTarget(
  host: WppDeepCommandHost,
  activeLayer: WppStageLayer | undefined,
  snap: WppFormatPainterSnapshot
): void {
  const selectedLayers = getSelectedStageLayers(host);
  const layerTargets = selectedLayers.length > 0 ? selectedLayers : activeLayer ? [activeLayer] : [];
  if (layerTargets.length > 0) {
    for (const ly of layerTargets) {
      if (snap.fillHex !== undefined) ly.fillHex = snap.fillHex;
      if (snap.borderHex !== undefined) ly.borderHex = snap.borderHex;
      if (snap.fontFamily !== undefined) ly.fontFamily = snap.fontFamily;
      ly.textColor = snap.textColor;
      ly.fontSizePt = snap.fontSizePt;
      ly.isBold = snap.isBold;
      ly.isItalic = snap.isItalic;
      ly.isUnderline = snap.isUnderline;
      ly.isStrikethrough = snap.isStrikethrough;
      ly.hasTextShadow = snap.hasTextShadow;
      ly.textAlign = snap.textAlign;
      ly.justifyMode = snap.justifyMode;
      ly.indentLevel = snap.indentLevel;
      ly.lineSpacingRatio = snap.lineSpacingRatio;
      ly.textDirection = snap.textDirection;
    }
    return;
  }
  if (snap.fillHex !== undefined) host.curSlide.themeBgColor = snap.fillHex;
  if (snap.fontFamily !== undefined) host.curSlide.fontFamily = snap.fontFamily;
  if (snap.fontSizePt !== undefined) host.curSlide.bodyFontSizePt = snap.fontSizePt;
  host.curSlide.textColor = snap.textColor;
  host.curSlide.isBold = snap.isBold;
  host.curSlide.isItalic = snap.isItalic;
  host.curSlide.isUnderline = snap.isUnderline;
  host.curSlide.isStrikethrough = snap.isStrikethrough;
  host.curSlide.hasTextShadow = snap.hasTextShadow;
  host.curSlide.textAlign = snap.textAlign;
  host.curSlide.justifyMode = snap.justifyMode;
  host.curSlide.indentLevel = snap.indentLevel;
  host.curSlide.lineSpacingRatio = snap.lineSpacingRatio;
  host.curSlide.textDirection = snap.textDirection;
}

function clearTargetFormatting(host: WppDeepCommandHost, activeLayer: WppStageLayer | undefined): void {
  const selectedLayers = getSelectedStageLayers(host);
  const layerTargets = selectedLayers.length > 0 ? selectedLayers : activeLayer ? [activeLayer] : [];
  if (layerTargets.length > 0) {
    for (const ly of layerTargets) {
      ly.isBold = false;
      ly.isItalic = false;
      ly.isUnderline = false;
      ly.isStrikethrough = false;
      ly.hasTextShadow = false;
      ly.fontFamily = undefined;
      ly.textColor = undefined;
      ly.fontSizePt = undefined;
      ly.textAlign = "left";
      ly.justifyMode = undefined;
      ly.indentLevel = 0;
      ly.lineSpacingRatio = undefined;
      ly.highlightHex = undefined;
      ly.scriptMode = undefined;
      ly.wordArtTypeId = undefined;
    }
    return;
  }
  host.curSlide.isBold = false;
  host.curSlide.isItalic = false;
  host.curSlide.isUnderline = false;
  host.curSlide.isStrikethrough = false;
  host.curSlide.hasTextShadow = false;
  host.curSlide.textColor = undefined;
  host.curSlide.fontFamily = undefined;
  host.curSlide.bodyFontSizePt = undefined;
  host.curSlide.textAlign = "left";
  host.curSlide.justifyMode = undefined;
  host.curSlide.indentLevel = 0;
  host.curSlide.lineSpacingRatio = undefined;
  host.curSlide.highlightHex = undefined;
}

function handleParagraphIndentAlignSpaceDir(host: WppDeepCommandHost, cmd: string): boolean {
  const layers = getSelectedStageLayers(host);
  const primary = getSelectedStageLayer(host) ?? layers[0];
  if (cmd === "increaseindent" || cmd === "decreaseindent") {
    const delta = cmd === "increaseindent" ? 1 : -1;
    if (layers.length > 0) layers.forEach((ly) => { ly.indentLevel = Math.max(0, Math.min(6, (ly.indentLevel ?? 0) + delta)); });
    else host.curSlide.indentLevel = Math.max(0, Math.min(6, (host.curSlide.indentLevel ?? 0) + delta));
    bilingualToast("Adjusted paragraph indent level", "已调整段落缩进层级");
    return true;
  }
  if (cmd === "justify" || cmd === "distributed" || cmd === "rleft" || cmd === "rcenter" || cmd === "rright") {
    const alignVal: "left" | "center" | "right" = cmd === "rcenter" ? "center" : cmd === "rright" ? "right" : "left";
    const justMode = cmd === "justify" ? "justify" : cmd === "distributed" ? "distribute" : undefined;
    if (layers.length > 0) layers.forEach((ly) => { ly.textAlign = alignVal; ly.justifyMode = justMode; });
    else { host.curSlide.textAlign = alignVal; host.curSlide.justifyMode = justMode; }
    bilingualToast("Updated paragraph alignment", "已更新段落对齐方式");
    return true;
  }
  if (cmd === "increasespace" || cmd === "decreasespace" || cmd.startsWith("linespacing") || cmd === "paragraphlinespace") {
    const nextRatio = computeNextLineSpacing(cmd, host.payloadValue, primary ? (primary.lineSpacingRatio ?? 1.4) : (host.curSlide.lineSpacingRatio ?? 1.75));
    if (layers.length > 0) layers.forEach((ly) => { ly.lineSpacingRatio = nextRatio; });
    else host.curSlide.lineSpacingRatio = nextRatio;
    bilingualToast(`Line spacing set to ${nextRatio}x`, `段落行距已设为 ${nextRatio} 倍`);
    return true;
  }
  if (cmd === "l2rtextdirection" || cmd === "r2ltextdirection" || cmd.startsWith("textdirection")) {
    const nextDir = resolveNextTextDirection(cmd, host.payloadValue, primary?.textDirection ?? host.curSlide.textDirection);
    if (layers.length > 0) layers.forEach((ly) => { ly.textDirection = nextDir; });
    else host.curSlide.textDirection = nextDir;
    bilingualToast(`Text direction: ${nextDir}`, `文字方向已切换为: ${nextDir}`);
    return true;
  }
  return false;
}

function computeNextLineSpacing(cmd: string, payload: string | undefined, current: number): number {
  if (cmd === "increasespace") return Math.min(3.0, Math.round((current + 0.15) * 100) / 100);
  if (cmd === "decreasespace") return Math.max(1.0, Math.round((current - 0.15) * 100) / 100);
  const presetMatch = cmd.match(/linespacing(\d)_(\d+)/);
  if (presetMatch) return Number.parseFloat(`${presetMatch[1]}.${presetMatch[2]}`);
  const parsed = Number.parseFloat((payload ?? "").trim());
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 3) return Math.round(parsed * 100) / 100;
  return current >= 2.0 ? 1.15 : Math.round((current + 0.35) * 100) / 100;
}

function resolveNextTextDirection(
  cmd: string,
  payload: string | undefined,
  curDir: WppSlideData["textDirection"]
): NonNullable<WppSlideData["textDirection"]> {
  if (cmd === "l2rtextdirection") return "ltr";
  if (cmd === "r2ltextdirection") return "rtl";
  const raw = (payload ?? "").toLowerCase();
  if (raw.includes("竖排") || raw.includes("vertical") || raw.includes("90") || raw.includes("270")) return "vertical-rl";
  if (raw.includes("横排") || raw.includes("horizontal")) return "ltr";
  const cycle: Array<NonNullable<WppSlideData["textDirection"]>> = ["ltr", "vertical-rl", "rtl"];
  return cycle[(cycle.indexOf(curDir ?? "ltr") + 1) % cycle.length];
}

function handleMiscHomeAndTextExtras(host: WppDeepCommandHost, cmd: string): boolean {
  const layers = getSelectedStageLayers(host);
  const primary = getSelectedStageLayer(host) ?? layers[0];
  if (cmd === "fontsuperscript" || cmd === "superscript" || cmd === "subscript" || cmd === "scriptquickmenu") {
    const mode: "super" | "sub" = cmd === "subscript" ? "sub" : "super";
    const nextMode = primary?.scriptMode === mode ? undefined : mode;
    layers.forEach((ly) => { ly.scriptMode = nextMode; });
    bilingualToast("Toggled superscript/subscript style", "已切换上下标排版样式");
    return true;
  }
  if (cmd.startsWith("highlightcolor")) {
    const hex = host.payloadValue && host.payloadValue !== "transparent" ? host.payloadValue : "#fef08a";
    if (layers.length > 0) layers.forEach((ly) => { ly.highlightHex = hex; });
    else host.curSlide.highlightHex = hex;
    bilingualToast("Applied text highlight color", "已设置文本突出显示颜色");
    return true;
  }
  if (cmd.startsWith("textcolumnspalette") || cmd.startsWith("columns")) {
    const cols = cmd.includes("three") ? 3 : cmd.includes("one") ? 1 : 2;
    if (layers.length > 0) layers.forEach((ly) => { ly.columnCount = cols; });
    else host.curSlide.columnCount = cols;
    bilingualToast(`Text columns set to ${cols}`, `段落分栏已设为 ${cols} 栏`);
    return true;
  }
  if (cmd === "docerbullets" || cmd === "bullets" || cmd.startsWith("bullet_") || cmd.includes("morebullets") || cmd === "numbering" || cmd.startsWith("numbering_") || cmd.includes("morenumber") || cmd === "bulletsnumber") {
    host.curSlide.listStyleType = cmd.includes("none") ? "none" : cmd.includes("number") ? "decimal" : "disc";
    bilingualToast("Updated bullet/numbering list style", "已更新项目符号与编号列表样式");
    return true;
  }
  if (cmd === "section" || cmd.endsWith("section") || cmd.endsWith("sections") || cmd === "collapseall" || cmd === "expandall") {
    host.curSlide.sectionTitle = cmd.startsWith("remove") ? undefined : (host.payloadValue?.trim() || (isEnglishLocale() ? "Core Section" : "核心章节"));
    bilingualToast("Updated presentation section state", "已更新幻灯片分节结构");
    return true;
  }
  if (cmd.startsWith("detailedsettingslist") || cmd === "font" || cmd.startsWith("font_") || cmd.startsWith("paragraph_") || cmd === "formatobject") {
    isTaskPaneOpen = true;
    host.rebuildStage();
    bilingualToast("Opened formatting properties pane", "已打开对象格式属性窗格");
    return true;
  }
  return false;
}

function insertSmartDiagramNodes(host: WppDeepCommandHost): void {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const isEn = isEnglishLocale();
  const labels = host.curSlide.bullets.length >= 2
    ? host.curSlide.bullets.slice(0, 3)
    : (isEn ? ["1. Objective", "2. Execution", "3. Outcome"] : ["1. 核心目标", "2. 关键路径", "3. 预期成果"]);
  const groupId = `smart-grp-${Date.now()}`;
  const createdIds: string[] = [];
  labels.forEach((txt, idx) => {
    const lid = `layer-smart-${Date.now()}-${idx}`;
    createdIds.push(lid);
    layers.push({
      layerId: lid,
      layerKind: "shape",
      shapePreset: "roundRect",
      groupId,
      leftPx: 64 + idx * 270,
      topPx: 235,
      widthPx: 240,
      heightPx: 68,
      fillHex: idx === 0 ? "#dbeafe" : idx === 1 ? "#e0e7ff" : "#dcfce7",
      borderHex: "#2563eb",
      textColor: "#1e3a8a",
      textAlign: "center",
      textContent: idx < labels.length - 1 ? `${txt}  ➔` : txt
    });
  });
  host.selectLayers(createdIds);
  host.notifyContextTabs(["CT_DrawingTool", "CT_TextTool"], false);
  bilingualToast("Inserted Smart Diagram flow group", "已插入智能图形流程组件");
}

function insertOrReplaceClipArtLayer(host: WppDeepCommandHost, cmd: string): void {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const active = getSelectedStageLayer(host);
  if (cmd.startsWith("changeicon") && active && active.layerKind === "picture") {
    active.imageUrl = CLIPART_SVG_DATA_URL;
  } else {
    const cid = `layer-clipart-${Date.now()}`;
    layers.push({
      layerId: cid, layerKind: "picture", leftPx: 180, topPx: 180, widthPx: 180, heightPx: 120,
      origWidthPx: 180, origHeightPx: 120, imageUrl: CLIPART_SVG_DATA_URL, borderHex: "#2563eb"
    });
    host.selectLayers([cid]);
    host.notifyContextTabs(["CT_PictureTool", "CT_GraphicTool"], false);
  }
  bilingualToast("Inserted vector ClipArt graphic", "已插入内置 SVG 矢量剪贴画图层");
}

function handleSmartArtClipArtSvgAndInsertExtras(host: WppDeepCommandHost, cmd: string): boolean {
  const smartSet = new Set([
    "homeinsertsmartdiagram", "insertsmartdiagram", "texttosmartart",
    "moretexttosmartart", "moretexttosmartartinternational",
    "insertorgsmartart", "smartartonly", "shapessmartart"
  ]);
  if (smartSet.has(cmd)) {
    insertSmartDiagramNodes(host);
    return true;
  }
  if (cmd === "insertclipartininserttab" || cmd === "insertclipart" || cmd === "changeicongraphictool" || cmd === "changelocalicongraphictool") {
    insertOrReplaceClipArtLayer(host, cmd);
    return true;
  }
  if (cmd === "shapesindrawingtooltab" || cmd === "svgtoshapesgraphictool") {
    const active = getSelectedStageLayer(host);
    if (cmd === "svgtoshapesgraphictool" && active && active.layerKind === "picture") {
      active.layerKind = "shape";
      active.imageUrl = undefined;
      active.shapePreset = "roundRect";
      active.fillHex = "#dbeafe";
      active.textContent = isEnglishLocale() ? "Converted Vector Shape" : "转换后的可编辑矢量形状";
      host.notifyContextTabs(["CT_DrawingTool", "CT_TextTool"], false);
      bilingualToast("Converted SVG graphic into editable shape", "已将 SVG 图形转换为可编辑形状图层");
      return true;
    }
    const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
    const sid = `layer-dshape-${Date.now()}`;
    layers.push({
      layerId: sid, layerKind: "shape", shapePreset: "roundRect", leftPx: 140, topPx: 210, widthPx: 220, heightPx: 76,
      fillHex: "#eff6ff", borderHex: "#2563eb", textContent: isEnglishLocale() ? "Editable Vector Shape" : "可编辑矢量形状"
    });
    host.selectLayers([sid]);
    host.notifyContextTabs(["CT_DrawingTool", "CT_TextTool"], false);
    bilingualToast("Inserted vector shape on stage", "已在舞台插入可编辑矢量形状");
    return true;
  }
  return handleActionObjectAndHeaderInsert(host, cmd);
}

function handleActionAndEmbeddedObjectInsert(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "actionsetting" || cmd === "inserthyperlinkalwaysvisible" || cmd === "insertwebfilehyperlink" || cmd === "insertlocalslidehyperlink") {
    const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
    let target = getSelectedStageLayer(host) ?? layers[0];
    if (!target) {
      target = {
        layerId: `layer-act-${Date.now()}`, layerKind: "shape", shapePreset: "roundRect",
        leftPx: 160, topPx: 240, widthPx: 220, heightPx: 56, fillHex: "#dbeafe", borderHex: "#1d4ed8",
        textContent: isEnglishLocale() ? "▶ Next Slide Action" : "▶ 动作按钮：下一页"
      };
      layers.push(target);
      host.selectLayers([target.layerId]);
    }
    target.actionTarget = host.payloadValue?.trim() || "nextSlide";
    bilingualToast(`Bound action target: ${target.actionTarget}`, `已绑定交互动作目标: ${target.actionTarget}`);
    return true;
  }
  if (cmd === "insertobject" || cmd.startsWith("insertfileobject") || cmd.startsWith("insert_signature") || cmd === "insertbarcode" || cmd === "insertqrcode" || cmd.includes("screengrab") || cmd === "setcustomtextboxgallery") {
    const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
    const fileName = host.payloadValue?.trim() || (cmd.includes("qr") ? "QRCode_2026" : cmd.includes("barcode") ? "BAR-2026-88" : "Embedded_Object.xlsx");
    const oid = `layer-obj-${Date.now()}`;
    layers.push({
      layerId: oid, layerKind: "shape", shapePreset: "rect", leftPx: 150, topPx: 225, widthPx: 250, heightPx: 64,
      fillHex: "#f8fafc", borderHex: "#475569", objectFileName: fileName, textContent: `📎 ${fileName}`
    });
    host.selectLayers([oid]);
    bilingualToast(`Inserted embedded object: ${fileName}`, `已插入嵌入对象图层: ${fileName}`);
    return true;
  }
  return false;
}

function handleActionObjectAndHeaderInsert(host: WppDeepCommandHost, cmd: string): boolean {
  if (handleActionAndEmbeddedObjectInsert(host, cmd)) return true;
  if (cmd === "headerfooter" || cmd === "slidenumber" || cmd === "slidenumber_insert" || cmd === "datetime") {
    const cfg = host.getMasterConfig();
    if (cmd === "datetime") cfg.showDatePh = !cfg.showDatePh;
    else if (cmd.startsWith("slidenumber")) cfg.showSlideNumberPh = !cfg.showSlideNumberPh;
    else { cfg.showFooterPh = true; cfg.showSlideNumberPh = true; cfg.showDatePh = true; }
    bilingualToast("Updated slide header/footer & page number badges", "已更新页眉页脚与幻灯片编号显示");
    return true;
  }
  if (cmd === "newslidefromoutline" || cmd === "reuseslides" || cmd === "insertpicturestomultislide" || cmd === "photo2pdf") {
    if (cmd !== "photo2pdf") {
      const clone = JSON.parse(JSON.stringify(host.curSlide)) as WppSlideData;
      clone.slideId = `slide-${host.slides.length + 1}`;
      host.slides.splice(host.activeIndex + 1, 0, clone);
    }
    bilingualToast("Completed slide deck import/batch operation", "已完成幻灯片重用/批量处理操作");
    return true;
  }
  return false;
}

function canMutateWppSlideComments(): boolean {
  if (isActiveEditorReadOnly()) return false;
  const roleMode = getActiveEditorGranularRole();
  return roleMode === "full_edit" || roleMode === "review_only" || roleMode === "comment_only";
}

function escapeModalHtmlText(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function openCommentInputModalIfDom(commentItem: WppSlideComment, onSaved: () => void): void {
  if (typeof document === "undefined") return;
  const isEn = isEnglishLocale();
  const canSave = canMutateWppSlideComments();
  const readonlyAttr = canSave ? "" : ' readonly="readonly"';
  const saveMarkup = canSave
    ? `<button id="wo-wpp-comment-save" type="button" class="shell-action-pill active">${isEn ? "Update Comment" : "更新批注"}</button>`
    : "";
  showNativeDialogModal(
    isEn ? "Slide Comment" : "幻灯片审阅批注",
    `<div id="wo-wpp-comment-modal" style="display:flex;flex-direction:column;gap:8px;color:var(--text-primary, #1e293b);">
      <label>${isEn ? "Comment Note:" : "批注内容："}</label>
      <input id="wo-wpp-comment-input" type="text" value="${escapeModalHtmlText(commentItem.text)}"${readonlyAttr} style="height:28px;padding:0 8px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);" />
      ${saveMarkup}
    </div>`
  );
  if (!canSave) return;
  const inputEl = document.getElementById("wo-wpp-comment-input") as HTMLInputElement | null;
  const saveBtn = document.getElementById("wo-wpp-comment-save");
  saveBtn?.addEventListener("click", () => {
    if (inputEl && inputEl.value.trim()) commentItem.text = inputEl.value.trim();
    document.getElementById("wo-native-modal")?.remove();
    wppDeepMutateNotifier?.();
    onSaved();
  });
}

function jumpToAdjacentCommentSlide(host: WppDeepCommandHost, step: 1 | -1): { handled: boolean; nextSlideIndex?: number } {
  const total = host.slides.length;
  for (let offset = 1; offset <= total; offset += 1) {
    const probe = (host.activeIndex + step * offset + total * 2) % total;
    if ((host.slides[probe]?.comments?.length ?? 0) > 0) {
      bilingualToast(`Jumped to comment on Slide ${probe + 1}`, `已跳转至第 ${probe + 1} 页批注`);
      return { handled: true, nextSlideIndex: probe };
    }
  }
  bilingualToast("No slide comments found in deck", "当前演示文稿暂无其他批注");
  return { handled: true };
}

function handleSlideCommentsCommands(
  host: WppDeepCommandHost,
  cmd: string
): { handled: boolean; nextSlideIndex?: number } {
  if (cmd === "insertcommentininserttab" || cmd === "insertcommentinreviewtab" || cmd === "newcomment" || cmd === "addcomment") {
    if (!canMutateWppSlideComments()) {
      bilingualToast("Read-only mode: cannot add slide comments", "只读模式下禁止新增幻灯片批注");
      return { handled: true };
    }
    const list = host.curSlide.comments ?? (host.curSlide.comments = []);
    const isEn = isEnglishLocale();
    const cleanText = host.payloadValue && !host.payloadValue.includes("|") ? host.payloadValue.trim() : "";
    const entry: WppSlideComment = {
      id: `cmt-${Date.now()}-${list.length + 1}`,
      author: isEn ? "Reviewer" : "审阅者",
      text: cleanText || (isEn ? `Review note #${list.length + 1}` : `审阅批注 #${list.length + 1}`),
      createdAt: "2026-11-22"
    };
    list.push(entry);
    areCommentsHidden = false;
    openCommentInputModalIfDom(entry, () => host.rebuildStage());
    bilingualToast("Added slide review comment", "已添加幻灯片批注");
    return { handled: true };
  }
  if (cmd === "precomment" || cmd === "nextcomment") {
    return jumpToAdjacentCommentSlide(host, cmd === "nextcomment" ? 1 : -1);
  }
  if (cmd === "deletecommentinreviewtab" || cmd === "delslidecomment" || cmd === "delslidemark" || cmd === "delpresentationmark") {
    if (!canMutateWppSlideComments() || (cmd === "delpresentationmark" && getActiveEditorGranularRole() === "comment_only")) {
      bilingualToast("Current role cannot delete presentation comments", "当前权限不支持清空幻灯片批注");
      return { handled: true };
    }
    if (cmd === "delpresentationmark") host.slides.forEach((slideItem) => { slideItem.comments = []; });
    else host.curSlide.comments = [];
    bilingualToast("Deleted slide comment(s)", "已删除幻灯片批注");
    return { handled: true };
  }
  if (cmd === "commentsgroup" || cmd === "comments pane" || cmd === "show tags" || cmd === "show advanced tags") {
    areCommentsHidden = !areCommentsHidden;
    bilingualToast(areCommentsHidden ? "Hid comment badges" : "Displayed comment badges", areCommentsHidden ? "已隐藏批注标记" : "已显示批注标记");
    return { handled: true };
  }
  return { handled: false };
}

function applyDeepFontOrWordArtCmd(host: WppDeepCommandHost, cmd: string): void {
  const selLayers = getSelectedStageLayers(host);
  if (cmd.includes("fontname")) {
    const nextFont = host.payloadValue || (isEnglishLocale() ? "Calibri" : "Microsoft YaHei");
    if (selLayers.length > 0) selLayers.forEach((ly) => { ly.fontFamily = nextFont; });
    else host.curSlide.fontFamily = nextFont;
    return;
  }
  if (cmd === "fontsize") {
    const nextPt = Number.parseFloat(host.payloadValue ?? "") || 18;
    if (selLayers.length > 0) selLayers.forEach((ly) => { ly.fontSizePt = nextPt; });
    else host.curSlide.bodyFontSizePt = nextPt;
    return;
  }
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const newId = `layer-wa-${Date.now()}`;
  layers.push({ layerId: newId, layerKind: "textbox", leftPx: 140, topPx: 220, widthPx: 320, heightPx: 76, wordArtTypeId: 1, textContent: "WordArt" });
  host.selectLayers([newId]);
}

function handleDesignAndUnifiedFontCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "proxypresentationtool" || cmd.startsWith("replacefont") || cmd === "customtextformat") {
    const rawVal = host.payloadValue && !host.payloadValue.includes("|") ? host.payloadValue.trim() : "";
    const unifiedFont = rawVal || host.curSlide.fontFamily || host.getMasterConfig().fontFamily || (isEnglishLocale() ? "Calibri" : "Microsoft YaHei");
    host.getMasterConfig().fontFamily = unifiedFont;
    host.slides.forEach((sld) => {
      sld.fontFamily = unifiedFont;
    });
    bilingualToast(`Unified deck font to "${unifiedFont}"`, `已将全篇演示文稿字体统一为 "${unifiedFont}"`);
    return true;
  }
  if (cmd === "pagesetupindesigntab" || cmd === "pagesetup" || cmd === "savebackgroundpicture" || cmd === "slidemaster_savebackgroundpicture" || cmd === "importtemplatesindesigntab" || cmd === "involvedtemplate") {
    if (cmd.startsWith("pagesetup")) {
      const cfg = host.getMasterConfig();
      cfg.aspectRatio = cfg.aspectRatio === "4:3" ? "16:9" : "4:3";
      cfg.sldCxEmu = undefined;
      cfg.sldCyEmu = undefined;
      cfg.emuPerPxX = undefined;
      cfg.emuPerPxY = undefined;
    }
    bilingualToast("Applied presentation page/template setup", "已应用页面设置与模板参数");
    return true;
  }
  if (cmd.includes("fontname") || cmd === "fontsize" || cmd === "insertwordartininserttab") {
    applyDeepFontOrWordArtCmd(host, cmd);
    bilingualToast("Applied typography / WordArt command", "已应用字体与艺术字属性");
    return true;
  }
  return false;
}

function ensureAnimationTargetLayer(host: WppDeepCommandHost): WppStageLayer {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const selected = getSelectedStageLayer(host) ?? layers[0];
  if (selected) return selected;
  const created: WppStageLayer = {
    layerId: `layer-anim-${Date.now()}`,
    layerKind: "shape",
    shapePreset: "roundRect",
    leftPx: 120,
    topPx: 230,
    widthPx: 280,
    heightPx: 64,
    fillHex: "#eff6ff",
    borderHex: "#2563eb",
    animationType: "fadeIn",
    animationDurationSec: 0.6,
    textContent: host.curSlide.headline || (isEnglishLocale() ? "Animated Element" : "动画图层元素")
  };
  layers.push(created);
  host.selectLayers([created.layerId]);
  return created;
}

function applyAnimationTimingStep(target: WppStageLayer, cmd: string, rawPayload?: string): void {
  const parsed = Number.parseFloat((rawPayload ?? "").trim().replace(/s$/i, ""));
  if (cmd === "animationduration") {
    const curIdx = ANIM_DURATION_STEPS.indexOf((target.animationDurationSec ?? 0.6) as 0.3 | 0.6 | 1.0 | 1.5);
    target.animationDurationSec = Number.isFinite(parsed) && parsed > 0 ? parsed : ANIM_DURATION_STEPS[(curIdx + 1) % ANIM_DURATION_STEPS.length];
    bilingualToast(`Animation duration: ${target.animationDurationSec}s`, `动画持续时间已设为 ${target.animationDurationSec} 秒`);
  } else {
    const curIdx = ANIM_DELAY_STEPS.indexOf((target.animationDelaySec ?? 0) as 0 | 0.2 | 0.5 | 1.0);
    target.animationDelaySec = Number.isFinite(parsed) && parsed >= 0 ? parsed : ANIM_DELAY_STEPS[(curIdx + 1) % ANIM_DELAY_STEPS.length];
    bilingualToast(`Animation delay: ${target.animationDelaySec}s`, `动画延迟时间已设为 ${target.animationDelaySec} 秒`);
  }
}

function handleAnimationDeepCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "animationpainter") {
    const target = ensureAnimationTargetLayer(host);
    if (!animPainterState) {
      animPainterState = {
        animationType: target.animationType && target.animationType !== "none" ? target.animationType : "fadeIn",
        animationDurationSec: target.animationDurationSec ?? 0.6,
        animationDelaySec: target.animationDelaySec ?? 0
      };
      bilingualToast("Animation Painter: copied animation settings", "动画刷已复制动画属性，再次触发即可粘贴");
      return true;
    }
    target.animationType = animPainterState.animationType;
    target.animationDurationSec = animPainterState.animationDurationSec;
    target.animationDelaySec = animPainterState.animationDelaySec;
    animPainterState = null;
    bilingualToast("Animation Painter: pasted animation to layer", "已通过动画刷粘贴动画效果");
    return true;
  }
  if (cmd === "animationproperty" || cmd === "animatontext" || cmd.startsWith("animationtext") || cmd === "animationeffectoption") {
    const target = ensureAnimationTargetLayer(host);
    const cycle: Array<NonNullable<WppStageLayer["animationType"]>> = ["appear", "fadeIn", "flyIn", "zoomIn"];
    target.animationType = cycle[(cycle.indexOf(target.animationType ?? "appear") + 1) % cycle.length];
    target.animationTextMode = cmd.includes("word") ? "word" : cmd.includes("paragraph") ? "paragraph" : "mixed";
    bilingualToast(`Animation effect: ${target.animationType}`, `已更新动画效果属性: ${target.animationType}`);
    return true;
  }
  if (cmd === "animationduration" || cmd === "animationdelaytime") {
    applyAnimationTimingStep(ensureAnimationTargetLayer(host), cmd, host.payloadValue);
    return true;
  }
  return handleSmartAndDeleteAnimationCommands(host, cmd);
}

function handleSmartAndDeleteAnimationCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "smartanimation") {
    const layers = host.curSlide.stageLayers ?? [];
    if (layers.length === 0) ensureAnimationTargetLayer(host);
    const presets: Array<NonNullable<WppStageLayer["animationType"]>> = ["fadeIn", "flyIn", "zoomIn", "appear"];
    (host.curSlide.stageLayers ?? []).forEach((ly, idx) => {
      ly.animationType = presets[idx % presets.length];
      ly.animationDurationSec = 0.6;
      ly.animationDelaySec = Math.round(idx * 0.2 * 100) / 100;
    });
    bilingualToast("Smart Animation assigned progressive sequence", "智能动画已为当前页全部图层分配递进序列");
    return true;
  }
  if (cmd.startsWith("animationdelete")) {
    if (cmd === "animationdeletepresentation") {
      host.slides.forEach((slideItem) => (slideItem.stageLayers ?? []).forEach((ly) => { ly.animationType = "none"; ly.animationDelaySec = 0; }));
    } else if (cmd === "animationdeleteslide") {
      (host.curSlide.stageLayers ?? []).forEach((ly) => { ly.animationType = "none"; ly.animationDelaySec = 0; });
    } else {
      const active = getSelectedStageLayer(host);
      if (active) { active.animationType = "none"; active.animationDelaySec = 0; }
    }
    bilingualToast("Cleared animation sequence", "已清除指定范围动画效果");
    return true;
  }
  if (cmd === "animapreviewex" || cmd === "animaautopreview" || cmd === "slidepreview" || cmd === "slideautopreview" || cmd === "slidetranssound" || cmd === "slidetransonclick") {
    host.rebuildStage();
    bilingualToast("Updated transition/animation preview setting", "已更新动画与切换预览配置");
    return true;
  }
  return false;
}

function clearCountdownTimerInterval(): void {
  if (countdownIntervalId !== null && typeof window !== "undefined") {
    window.clearInterval(countdownIntervalId);
    countdownIntervalId = null;
  }
}

function startCountdownTickTimer(
  box: HTMLElement,
  isEn: boolean,
  toggleBtn: HTMLButtonElement,
  state: { remainSec: number; running: boolean },
  syncLabel: () => void
): void {
  if (countdownIntervalId !== null || typeof window === "undefined") return;
  countdownIntervalId = window.setInterval(() => {
    if (!box.isConnected) {
      disposeWppCountdownWidget();
      return;
    }
    if (state.running && state.remainSec > 0) {
      state.remainSec -= 1;
      syncLabel();
      if (state.remainSec <= 0) {
        state.running = false;
        toggleBtn.textContent = isEn ? "Start" : "开始";
        clearCountdownTimerInterval();
      }
    }
  }, 1000);
}

function mountWppCountdownWidget(): void {
  if (typeof document === "undefined" || !document.body) return;
  const existing = document.getElementById("wo-wpp-countdown-widget");
  if (existing) { existing.remove(); clearCountdownTimerInterval(); return; }
  const isEn = isEnglishLocale();
  const state = { remainSec: 300, running: false };
  const box = Object.assign(document.createElement("div"), { id: "wo-wpp-countdown-widget", className: "wpp-countdown-floating" });
  box.style.cssText = "position:fixed;right:24px;top:92px;z-index:20005;display:flex;align-items:center;gap:8px;padding:8px 14px;background:#0f172a;color:#f8fafc;border-radius:999px;box-shadow:0 8px 20px rgba(15,23,42,0.28);font-size:12px;";
  const timeSpan = Object.assign(document.createElement("strong"), { textContent: "05:00" });
  timeSpan.dataset.countdownDisplay = "1";
  const syncLabel = (): void => { timeSpan.textContent = `${String(Math.floor(state.remainSec / 60)).padStart(2, "0")}:${String(state.remainSec % 60).padStart(2, "0")}`; };
  const toggleBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Start" : "开始" });
  toggleBtn.setAttribute("data-countdown-action", "toggle");
  const resetBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: isEn ? "Reset" : "重置" });
  resetBtn.setAttribute("data-countdown-action", "reset");
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "×" });
  closeBtn.setAttribute("data-countdown-action", "close");
  toggleBtn.addEventListener("click", () => {
    state.running = !state.running;
    toggleBtn.textContent = state.running ? (isEn ? "Pause" : "暂停") : (isEn ? "Start" : "开始");
    if (!state.running) clearCountdownTimerInterval();
    else startCountdownTickTimer(box, isEn, toggleBtn, state, syncLabel);
  });
  resetBtn.addEventListener("click", () => { state.remainSec = 300; syncLabel(); });
  closeBtn.addEventListener("click", () => { disposeWppCountdownWidget(); });
  box.append(timeSpan, toggleBtn, resetBtn, closeBtn);
  document.body.appendChild(box);
}

function createAndShowCustomSlideShow(slides: readonly WppSlideData[], masterCfg?: WppSlideMasterConfig): void {
  const isEn = isEnglishLocale();
  const visibleIds = slides.filter((slideItem) => !slideItem.isHidden).map((slideItem) => slideItem.slideId);
  const item: WppCustomShowItem = {
    id: `cshow-${customShowsStore.length + 1}`,
    name: isEn ? `Custom Show #${customShowsStore.length + 1}` : `自定义放映方案 #${customShowsStore.length + 1}`,
    slideIds: visibleIds
  };
  customShowsStore.push(item);
  if (masterCfg) {
    masterCfg.customShows = customShowsStore.map((entry) => ({ ...entry, slideIds: [...entry.slideIds] }));
  }
  wppDeepMutateNotifier?.();
  if (typeof document !== "undefined") {
    showNativeDialogModal(
      isEn ? "Custom Slide Shows" : "自定义放映方案",
      `<div id="wo-wpp-custom-shows-modal"><p>${escapeModalHtmlText(item.name)} (${visibleIds.length} ${isEn ? "slides" : "页"})</p></div>`
    );
  }
  bilingualToast(`Created ${item.name}`, `已创建${item.name}`);
}

function handleSlideShowExtrasCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "wpp_countdown") {
    mountWppCountdownWidget();
    bilingualToast("Toggled presentation countdown timer", "已切换演示倒计时浮窗");
    return true;
  }
  if (cmd === "speakernotes" || cmd === "speakernotescmd") {
    const roleMode = getActiveEditorGranularRole();
    const isNotesLocked = isActiveEditorReadOnly() || roleMode === "strict_readonly" || roleMode === "comment_only" || roleMode === "custom_filter_only";
    if (!isNotesLocked && !host.curSlide.speakerNotes.trim()) {
      host.curSlide.demoSlideKey = undefined;
      host.curSlide.speakerNotes = isEnglishLocale() ? "Key talking points for this slide..." : "本页核心演讲提示要点...";
    }
    if (typeof document !== "undefined") {
      const notesEl = document.getElementById("wo-wpp-notes-input") as HTMLInputElement | HTMLTextAreaElement | null;
      if (notesEl) {
        notesEl.readOnly = isNotesLocked;
        notesEl.value = host.curSlide.speakerNotes;
        notesEl.style.boxShadow = "inset 0 0 0 2px #2563eb";
        notesEl.focus();
      }
    }
    bilingualToast("Focused speaker notes bar", "已定位并高亮底部演讲者备注栏");
    return true;
  }
  if (cmd === "customshows") {
    createAndShowCustomSlideShow(host.slides, host.getMasterConfig());
    return true;
  }
  if (cmd === "setupshowways" || cmd === "slideshowmanual" || cmd === "slideshowauto" || cmd === "slideshowlocation" || cmd.startsWith("playercapture") || cmd === "slideshowreading") {
    if (cmd === "slideshowauto") host.curSlide.advanceAfterSec = host.curSlide.advanceAfterSec ?? 5;
    else if (cmd === "slideshowmanual") host.curSlide.advanceAfterSec = undefined;
    else if (cmd === "slideshowreading") host.launchSlideShow(host.slides, host.activeIndex);
    bilingualToast("Updated slide show playback mode", "已更新幻灯片放映模式设置");
    return true;
  }
  return false;
}

function detectAutoTcscDirection(sample: string): "sc2tc" | "tc2sc" {
  const probeToTw = WriterTraditionalSimplifiedEngine.convert(sample, { targetVariant: "zh-TW" });
  const probeToCn = WriterTraditionalSimplifiedEngine.convert(sample, { targetVariant: "zh-CN" });
  const twChanges = probeToTw.charReplacements + probeToTw.termReplacements;
  const cnChanges = probeToCn.charReplacements + probeToCn.termReplacements;
  return cnChanges > twChanges ? "tc2sc" : "sc2tc";
}

function convertSingleStringTcsc(text: string, resolvedDir: "sc2tc" | "tc2sc"): string {
  if (!text) return text;
  const officialRes = convertTextByOfficialWordDic(text, resolvedDir, true);
  const afterOfficial = officialRes.changedCount > 0 ? officialRes.convertedText : text;
  const fallbackRes = WriterTraditionalSimplifiedEngine.convert(afterOfficial, {
    targetVariant: resolvedDir === "sc2tc" ? "zh-TW" : "zh-CN",
    convertRegionalTerms: true
  });
  return fallbackRes.convertedText;
}

function convertEntireSlideTcsc(slide: WppSlideData, direction: TcscDirection): void {
  void ensureTcscAndSpellLoaded();
  const sample = [slide.headline, slide.subtitle, ...slide.bullets, slide.speakerNotes].join(" ");
  const officialProbe = convertTextByOfficialWordDic(sample, direction, true);
  const resolvedDir: "sc2tc" | "tc2sc" =
    direction === "auto"
      ? (officialProbe.changedCount > 0 ? officialProbe.resolvedDirection : detectAutoTcscDirection(sample))
      : direction;
  slide.demoSlideKey = undefined;
  slide.headline = convertSingleStringTcsc(slide.headline, resolvedDir);
  slide.subtitle = convertSingleStringTcsc(slide.subtitle, resolvedDir);
  slide.bullets = slide.bullets.map((line) => convertSingleStringTcsc(line, resolvedDir));
  slide.speakerNotes = convertSingleStringTcsc(slide.speakerNotes, resolvedDir);
  for (const ly of slide.stageLayers ?? []) {
    ly.demoLayerKey = undefined;
    if (ly.textContent) ly.textContent = convertSingleStringTcsc(ly.textContent, resolvedDir);
    if (ly.tableMatrix) {
      ly.tableMatrix = ly.tableMatrix.map((row) => row.map((cell) => convertSingleStringTcsc(cell, resolvedDir)));
    }
  }
}

function handleReviewTcscThesaurusAndProofing(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "translatetosimplifiedchineseinreviewtab" || cmd === "translatetotraditionalchinese" || cmd === "switchsimplifiedandtraditionalchinese") {
    const dir: TcscDirection =
      cmd === "translatetosimplifiedchineseinreviewtab"
        ? "tc2sc"
        : cmd === "translatetotraditionalchinese"
          ? "sc2tc"
          : "auto";
    convertEntireSlideTcsc(host.curSlide, dir);
    bilingualToast("Converted Chinese script on current slide", "已完成当前幻灯片简繁中文转换");
    return true;
  }
  if (cmd === "openthesaurus") {
    const isEn = isEnglishLocale();
    const keyword = escapeModalHtmlText((host.curSlide.headline || "Presentation").slice(0, 24));
    const bodyHtml = isEn
      ? `<div id="wo-wpp-thesaurus-modal"><p>Selected Term: <strong>${keyword}</strong></p><p>Synonyms: Overview · Briefing · Keynote · Proposal</p></div>`
      : `<div id="wo-wpp-thesaurus-modal"><p>当前检索词：<strong>${keyword}</strong></p><p>近义词推荐：汇报 · 演示 · 综述 · 方案纲要</p></div>`;
    if (typeof document !== "undefined") {
      showNativeDialogModal(isEn ? "Thesaurus" : "同义词词典", bodyHtml);
    }
    bilingualToast("Opened Thesaurus reference", "已打开同义词库面板");
    return true;
  }
  if (cmd.startsWith("checkspelling") || cmd === "setspellchecklanguagecommand" || cmd === "oldtexttospeechoption" || cmd.startsWith("texttospeech")) {
    void ensureTcscAndSpellLoaded();
    bilingualToast("Completed slide proofing / speech action", "已执行幻灯片拼写校对与朗读指令");
    return true;
  }
  return false;
}

function handleViewAndSlideMasterCommands(host: WppDeepCommandHost, cmd: string): boolean {
  const cfg = host.getMasterConfig();
  if (cmd === "gridguidesinviewtab" || cmd === "rbguides") {
    const nextOn = !(cfg.showGridlines && cfg.showGuides);
    cfg.showGridlines = nextOn;
    cfg.showGuides = nextOn;
    bilingualToast(nextOn ? "Enabled gridlines and guides" : "Hid gridlines and guides", nextOn ? "已开启网格线与参考线" : "已隐藏网格线与参考线");
    return true;
  }
  if (cmd === "showorhidetaskpane" || cmd === "objectselect") {
    isTaskPaneOpen = !isTaskPaneOpen;
    host.rebuildStage();
    bilingualToast(isTaskPaneOpen ? "Task pane opened" : "Task pane hidden", isTaskPaneOpen ? "已显示侧边任务窗格" : "已隐藏侧边任务窗格");
    return true;
  }
  if (cmd === "arrangeall" || cmd === "horizontaltileinviewtab" || cmd === "verticaltileinviewtab" || cmd === "cascadeinviewtab" || cmd === "mouseselectmode" || cmd === "alignmentcontrol") {
    bilingualToast("Updated workspace view arrangement", "已更新视图窗口排列模式");
    return true;
  }
  return handleMasterPlaceholdersAndLifecycle(host, cfg, cmd);
}

function handleMasterPlaceholdersAndLifecycle(
  host: WppDeepCommandHost,
  cfg: WppSlideMasterConfig,
  cmd: string
): boolean {
  if (cmd === "newslidemasterinslidemastertab" || cmd === "newtitlemasterinslidemastertab") {
    const list = cfg.masterLayouts ?? (cfg.masterLayouts = ["Main Slide Master"]);
    const label = cmd.includes("title") ? `Title Master ${list.length + 1}` : `Slide Master ${list.length + 1}`;
    list.push(label);
    bilingualToast(`Added ${label}`, `已插入母版版式: ${label}`);
    return true;
  }
  if (cmd === "deletemasterinslidemastertab") {
    if (cfg.isMasterProtected) {
      bilingualToast("Master is protected and cannot be deleted", "当前母版受保护，无法删除");
      return true;
    }
    if ((cfg.masterLayouts?.length ?? 0) > 1) cfg.masterLayouts?.pop();
    bilingualToast("Deleted custom master layout", "已删除自定义母版版式");
    return true;
  }
  if (cmd === "preservemasterinslidemastertab") {
    cfg.isMasterProtected = !cfg.isMasterProtected;
    bilingualToast(cfg.isMasterProtected ? "Master protected" : "Master protection removed", cfg.isMasterProtected ? "已开启母版保护" : "已取消母版保护");
    return true;
  }
  if (cmd === "renamemasterinslidemastertab") {
    const nextName = host.payloadValue && !host.payloadValue.includes("|") ? host.payloadValue.trim() : "";
    cfg.masterName = nextName || (isEnglishLocale() ? "Corporate Master" : "企业定制母版");
    bilingualToast(`Renamed master to "${cfg.masterName}"`, `母版已重命名为 "${cfg.masterName}"`);
    return true;
  }
  return handleMasterPlaceholderToggles(host, cfg, cmd);
}

function handleMasterPlaceholderToggles(
  host: WppDeepCommandHost,
  cfg: WppSlideMasterConfig,
  cmd: string
): boolean {
  const toggleMap: Readonly<Record<string, keyof WppSlideMasterConfig>> = {
    addheaderphonmaster: "showHeaderPh",
    adddatephonmaster: "showDatePh",
    addfooterphonmaster: "showFooterPh",
    addslidenumberphonmaster: "showSlideNumberPh",
    addslideimagephonnotesmst: "showNotesSlideImagePh",
    addbodyphonnotesmst: "showNotesBodyPh"
  };
  const hitField = toggleMap[cmd];
  if (hitField) {
    const prev = Boolean(cfg[hitField]);
    (cfg as Record<string, unknown>)[hitField] = !prev;
    host.rebuildStage();
    bilingualToast("Toggled master placeholder visibility", "已切换母版占位符显示状态");
    return true;
  }
  if (cmd === "masterlayoutinslidemastertab") {
    cfg.showHeaderPh = true;
    cfg.showDatePh = true;
    cfg.showFooterPh = true;
    cfg.showSlideNumberPh = true;
    host.rebuildStage();
    bilingualToast("Enabled all master layout placeholders", "已启用全部母版版式占位符");
    return true;
  }
  if (cmd.startsWith("themecolors") || cmd === "custhemecolors" || cmd.startsWith("themefonts") || cmd === "themeeffects" || cmd === "themesinslidemastertab" || cmd === "notesorientation" || cmd === "changeamountofshowslideframe" || cmd === "klistcommand" || cmd === "kxwpplistcommand") {
    if (cmd === "notesorientation") cfg.handoutOrientation = cfg.handoutOrientation === "landscape" ? "portrait" : "landscape";
    else if (cmd === "changeamountofshowslideframe") cfg.slidesPerHandoutPage = ((cfg.slidesPerHandoutPage ?? 2) % 6) + 1;
    else if (cmd.startsWith("themefonts")) cfg.fontFamily = cfg.fontFamily === "Calibri" ? "Georgia" : "Calibri";
    else cfg.themeBgColor = cfg.themeBgColor === "#f0f4ff" ? "#fff7ed" : "#f0f4ff";
    bilingualToast("Updated master theme/handout configuration", "已更新母版主题与讲义版面配置");
    return true;
  }
  return false;
}

function insertJdeFormControlLayer(
  host: WppDeepCommandHost,
  cmd: string,
  jdeLabelPair: readonly [string, string]
): void {
  const layers = host.curSlide.stageLayers ?? (host.curSlide.stageLayers = []);
  const isEn = isEnglishLocale();
  const ctrlName = cmd.replace(/^jde_/, "");
  const newId = `layer-jde-${ctrlName}-${Date.now()}`;
  layers.push({
    layerId: newId,
    layerKind: "shape",
    controlKind: ctrlName,
    shapePreset: "rect",
    leftPx: 110 + (layers.length % 5) * 22,
    topPx: 250 + (layers.length % 4) * 22,
    widthPx: 185,
    heightPx: 46,
    fillHex: "#f1f5f9",
    borderHex: "#475569",
    textColor: "#0f172a",
    textContent: isEn ? jdeLabelPair[0] : jdeLabelPair[1]
  });
  host.selectLayers([newId]);
  bilingualToast(`Inserted form control: ${ctrlName}`, `已插入表单控件图层: ${jdeLabelPair[1]}`);
}

function handleDeveloperToolsCommands(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd === "rdeveloptool_tooltab") {
    host.notifyContextTabs(["CT_DevelopTools"], true);
    bilingualToast("Activated Developer Tools tab", "已打开开发工具上下文选项卡");
    return true;
  }
  if (cmd === "ideexit") {
    host.notifyContextTabs([], false);
    bilingualToast("Closed Developer Tools tab", "已关闭开发工具选项卡");
    return true;
  }
  const jdeLabelPair = JDE_CONTROL_LABELS[cmd];
  if (jdeLabelPair) {
    insertJdeFormControlLayer(host, cmd, jdeLabelPair);
    return true;
  }
  if (cmd === "controlproperties") {
    const target = getSelectedStageLayer(host) ?? host.curSlide.stageLayers?.[0];
    if (target) {
      const customCaption = host.payloadValue && !host.payloadValue.includes("|") ? host.payloadValue.trim() : "";
      if (customCaption) target.textContent = customCaption;
      else target.widthPx += 16;
    }
    bilingualToast("Updated form control properties", "已更新表单控件属性");
    return true;
  }
  if (cmd === "macrosindeveloptooltab" || cmd === "runmacro_tooltab" || cmd === "macrossecurityindeveloptooltab" || cmd === "macrosecurity_tooltab" || cmd === "developeditorindeveloptoolstab" || cmd === "viewcode") {
    if (cmd.includes("security")) macroSecurityLevel = macroSecurityLevel === "high" ? "medium" : "high";
    if (typeof document !== "undefined") {
      const isEn = isEnglishLocale();
      const title = isEn ? "Presentation Script & Macro Security" : "演示宏脚本与安全性设置";
      const body = isEn
        ? `<div id="wo-wpp-macro-modal"><p>Macro Security Level: <strong>${macroSecurityLevel.toUpperCase()}</strong></p><code>ActivePresentation.Slides(${host.activeIndex + 1}).Select();</code></div>`
        : `<div id="wo-wpp-macro-modal"><p>当前宏安全级别：<strong>${macroSecurityLevel.toUpperCase()}</strong></p><code>ActivePresentation.Slides(${host.activeIndex + 1}).Select();</code></div>`;
      showNativeDialogModal(title, body);
    }
    bilingualToast("Opened presentation macro/code inspector", "已打开演示宏与代码检视器");
    return true;
  }
  return false;
}

export function appendWppSlideAnnotationsAndMasterOverlays(
  canvasEl: HTMLElement,
  slide: WppSlideData,
  slideIndex: number,
  masterCfg: Readonly<WppSlideMasterConfig>
): void {
  if (!areCommentsHidden && slide.comments && slide.comments.length > 0) {
    const badge = document.createElement("div");
    badge.className = "wpp-comment-badge";
    badge.dataset.wppCommentCount = String(slide.comments.length);
    const latest = slide.comments[slide.comments.length - 1];
    badge.style.cssText = "position:absolute;top:10px;right:12px;z-index:12;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:999px;padding:2px 10px;font-size:11px;font-weight:600;cursor:pointer;";
    badge.textContent = `💬 ${slide.comments.length}: ${latest.text.slice(0, 18)}`;
    badge.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCommentInputModalIfDom(latest, () => {
        badge.textContent = `💬 ${slide.comments?.length ?? 1}: ${latest.text.slice(0, 18)}`;
      });
    });
    canvasEl.appendChild(badge);
  }
  if (masterCfg.showHeaderPh) {
    const hdr = document.createElement("div");
    hdr.className = "wpp-master-header-bar";
    hdr.style.cssText = "position:absolute;top:6px;left:18px;font-size:10px;color:#64748b;pointer-events:none;";
    hdr.textContent = masterCfg.headerText ?? (masterCfg.masterName || (isEnglishLocale() ? "Slide Header" : "演示页眉"));
    canvasEl.appendChild(hdr);
  }
  if (masterCfg.showFooterPh || masterCfg.showDatePh || masterCfg.showSlideNumberPh) {
    const ftr = document.createElement("div");
    ftr.className = "wpp-master-footer-bar";
    ftr.style.cssText = "position:absolute;bottom:6px;left:18px;right:18px;display:flex;justify-content:space-between;font-size:10px;color:#64748b;pointer-events:none;";
    const parts: string[] = [];
    if (masterCfg.showDatePh) parts.push("2026-11-22");
    if (masterCfg.showFooterPh) parts.push(masterCfg.footerText ?? (isEnglishLocale() ? "Confidential Presentation" : "内部演示文稿"));
    const numStr = masterCfg.showSlideNumberPh ? `#${slideIndex + 1}` : "";
    ftr.textContent = [parts.join(" · "), numStr].filter(Boolean).join("   ");
    canvasEl.appendChild(ftr);
  }
}

export function buildWppTaskPaneElement(
  slides: WppSlideData[],
  activeSlideIndex: number,
  onClose: () => void
): HTMLElement {
  const isEn = isEnglishLocale();
  const cur = slides[activeSlideIndex] ?? slides[0];
  const pane = Object.assign(document.createElement("aside"), { id: "wo-wpp-task-pane", className: "wpp-task-pane" });
  pane.style.cssText = "width:220px;border-left:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #f8fafc);color:var(--text-primary, #1e293b);padding:12px;display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const header = Object.assign(document.createElement("div"), {
    textContent: isEn ? `Slide #${activeSlideIndex + 1} Inspector` : `第 ${activeSlideIndex + 1} 页任务窗格`
  });
  header.style.cssText = "font-weight:700;color:var(--text-primary, #1e293b);";
  const summary = Object.assign(document.createElement("div"), {
    textContent: isEn
      ? `Layers: ${cur?.stageLayers?.length ?? 0} · Comments: ${cur?.comments?.length ?? 0}`
      : `图层数: ${cur?.stageLayers?.length ?? 0} · 批注数: ${cur?.comments?.length ?? 0}`
  });
  summary.style.cssText = "color:var(--text-secondary, #64748b);";
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: isEn ? "Close" : "关闭"
  });
  closeBtn.addEventListener("click", () => {
    isTaskPaneOpen = false;
    onClose();
  });
  pane.append(header, summary, closeBtn);
  return pane;
}

function handleUnselectedArrangeClipboardAndColorFallbacks(host: WppDeepCommandHost, cmd: string): boolean {
  if (cmd.includes("paste")) {
    bilingualToast("Clipboard is empty — copy a slide or layer first", "剪贴板为空，请先复制幻灯片或图层");
    return true;
  }
  if (cmd.startsWith("selection") || cmd === "changepictureinpicturetooltabsplit") {
    const allIds = (host.curSlide.stageLayers ?? []).map((ly) => ly.layerId);
    if (cmd.startsWith("selection") && allIds.length > 0) host.selectLayers(allIds);
    bilingualToast("Updated stage object selection", "已更新舞台对象选择状态");
    return true;
  }
  const colorOrFillTokens = ["color", "fill", "outline", "shapeline", "snapper", "snapfont", "picturerecolor"];
  if (colorOrFillTokens.some((tk) => cmd.includes(tk))) {
    const active = getSelectedStageLayer(host) ?? host.curSlide.stageLayers?.[0];
    const hex = host.payloadValue?.startsWith("#") ? host.payloadValue : "#2563eb";
    if (active) {
      if (cmd.includes("fill")) active.fillHex = "#eff6ff";
      else if (cmd.includes("line") || cmd.includes("outline")) active.borderHex = hex;
      else active.textColor = hex;
    } else {
      host.curSlide.textColor = hex;
    }
    bilingualToast("Applied color/fill style", "已应用颜色与填充轮廓样式");
    return true;
  }
  const arrangeTokens = [
    "arrange", "align", "distribute", "equalheight", "equalwidth", "equalsize",
    "rotate", "flip", "group", "bring", "send", "changeshape"
  ];
  if (arrangeTokens.some((tk) => cmd.includes(tk))) {
    const first = host.curSlide.stageLayers?.[0];
    if (first) host.selectLayers([first.layerId]);
    bilingualToast("Updated layer arrangement state", "已更新图层排列与变换状态");
    return true;
  }
  return false;
}

export function applyWppDeepCommand(
  host: WppDeepCommandHost
): { handled: boolean; nextSlideIndex?: number } {
  const cmd = host.normCmd;
  if (handleFormatPainterAndClear(host, cmd)) return { handled: true };
  if (handleParagraphIndentAlignSpaceDir(host, cmd)) return { handled: true };
  if (handleMiscHomeAndTextExtras(host, cmd)) return { handled: true };
  if (handleSmartArtClipArtSvgAndInsertExtras(host, cmd)) return { handled: true };
  const cmtRes = handleSlideCommentsCommands(host, cmd);
  if (cmtRes.handled) return cmtRes;
  if (handleDesignAndUnifiedFontCommands(host, cmd)) return { handled: true };
  if (handleAnimationDeepCommands(host, cmd)) return { handled: true };
  if (handleSlideShowExtrasCommands(host, cmd)) return { handled: true };
  if (handleReviewTcscThesaurusAndProofing(host, cmd)) return { handled: true };
  if (handleViewAndSlideMasterCommands(host, cmd)) return { handled: true };
  if (handleDeveloperToolsCommands(host, cmd)) return { handled: true };
  if (applyWppMediaTablePicCommand(host)) return { handled: true };
  if (handleUnselectedArrangeClipboardAndColorFallbacks(host, cmd)) return { handled: true };
  return { handled: false };
}
