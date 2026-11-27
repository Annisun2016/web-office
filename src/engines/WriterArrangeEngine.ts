/**
 * 「排列」功能组引擎：文字环绕（7 种）、对齐与分布（8 种）、旋转与翻转、组合/取消组合、叠放次序。
 * 同时覆盖 CT_Home（Home_Arrange）与绘图工具、图片工具、图形工具中的同源排列命令。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { getActiveDrawingElement, selectWriterDrawingObject } from "./WriterObjectAndTableEngine";
import {
  adjustObjectStackingOrder,
  applySelectMenuCommand,
  isManagedObjectHidden,
  listPageManagedObjects,
  syncWriterSelectionPane
} from "./WriterSelectionPane";
import { toggleEditWrapPointsOverlay } from "./WriterWrapPolygonEngine";

export type WrapMode = "inLine" | "square" | "tight" | "behind" | "inFront" | "topBottom" | "through";

export type AlignMode = "left" | "center" | "right" | "top" | "middle" | "bottom" | "distributeHorz" | "distributeVert";

export interface WrapCssSpec {
  display: string;
  float: string;
  position: string;
  zIndex: string;
  margin: string;
  opacity: string;
}

const WRAP_SPECS: Readonly<Record<WrapMode, WrapCssSpec>> = {
  inLine: { display: "inline-block", float: "none", position: "relative", zIndex: "1", margin: "4px", opacity: "1" },
  square: { display: "inline-block", float: "left", position: "relative", zIndex: "2", margin: "4px 14px 8px 0", opacity: "1" },
  tight: { display: "inline-block", float: "left", position: "relative", zIndex: "2", margin: "2px 8px 4px 0", opacity: "1" },
  behind: { display: "inline-block", float: "left", position: "relative", zIndex: "0", margin: "4px 10px 4px 0", opacity: "0.88" },
  inFront: { display: "inline-block", float: "left", position: "relative", zIndex: "20", margin: "4px 10px 4px 0", opacity: "1" },
  topBottom: { display: "block", float: "none", position: "relative", zIndex: "2", margin: "12px auto", opacity: "1" },
  through: { display: "inline-block", float: "right", position: "relative", zIndex: "2", margin: "2px 0 4px 10px", opacity: "1" }
};

const WRAP_LABEL_KEYS: Readonly<Record<WrapMode, string>> = {
  inLine: "writer.selectionAndArrange.wrapInLine",
  square: "writer.selectionAndArrange.wrapSquare",
  tight: "writer.selectionAndArrange.wrapTight",
  behind: "writer.selectionAndArrange.wrapBehind",
  inFront: "writer.selectionAndArrange.wrapInFront",
  topBottom: "writer.selectionAndArrange.wrapTopBottom",
  through: "writer.selectionAndArrange.wrapThrough"
};

const ALIGN_LABEL_KEYS: Readonly<Record<AlignMode, string>> = {
  left: "writer.selectionAndArrange.alignLeft",
  center: "writer.selectionAndArrange.alignCenter",
  right: "writer.selectionAndArrange.alignRight",
  top: "writer.selectionAndArrange.alignTop",
  middle: "writer.selectionAndArrange.alignMiddle",
  bottom: "writer.selectionAndArrange.alignBottom",
  distributeHorz: "writer.selectionAndArrange.distributeHorz",
  distributeVert: "writer.selectionAndArrange.distributeVert"
};

/** 纯函数：返回指定文字环绕模式的样式表。 */
export function resolveWrapCssSpec(mode: WrapMode): WrapCssSpec {
  return WRAP_SPECS[mode];
}

/** 纯函数：根据当前旋转角度与水平/垂直翻转状态生成 CSS transform 字符串。 */
export function buildTransformCss(deg: number, isFlipX: boolean, isFlipY: boolean): string {
  const normDeg = ((Math.round(deg) % 360) + 360) % 360;
  const parts: string[] = [];
  if (normDeg !== 0) parts.push(`rotate(${normDeg}deg)`);
  if (isFlipX) parts.push("scaleX(-1)");
  if (isFlipY) parts.push("scaleY(-1)");
  return parts.join(" ");
}

export function applyWrapModeToElement(targetEl: HTMLElement, mode: WrapMode): void {
  const spec = resolveWrapCssSpec(mode);
  targetEl.dataset.woWrapMode = mode;
  targetEl.style.display = spec.display;
  targetEl.style.float = spec.float;
  targetEl.style.position = spec.position;
  targetEl.style.zIndex = spec.zIndex;
  targetEl.style.margin = spec.margin;
  targetEl.style.opacity = spec.opacity;
}

export function applyAlignModeToElement(targetEl: HTMLElement, mode: AlignMode): void {
  const pageRoot = targetEl.closest<HTMLElement>("#wo-writer-active-page");
  const alignRef = pageRoot?.dataset.woAlignRef === "page" ? "page" : "margin";
  targetEl.dataset.woAlignMode = mode;
  targetEl.dataset.woAlignRef = alignRef;
  const sideOffset = alignRef === "page" ? "-24px" : "0";
  if (mode === "left") {
    targetEl.style.float = "none";
    targetEl.style.display = "block";
    targetEl.style.marginLeft = sideOffset;
    targetEl.style.marginRight = "auto";
  } else if (mode === "center" || mode === "distributeHorz") {
    targetEl.style.float = "none";
    targetEl.style.display = "block";
    targetEl.style.marginLeft = "auto";
    targetEl.style.marginRight = "auto";
  } else if (mode === "right") {
    targetEl.style.float = "none";
    targetEl.style.display = "block";
    targetEl.style.marginLeft = "auto";
    targetEl.style.marginRight = sideOffset;
  } else if (mode === "top") {
    targetEl.style.marginTop = alignRef === "page" ? "0px" : "8px";
  } else if (mode === "middle" || mode === "distributeVert") {
    targetEl.style.marginTop = "24px";
    targetEl.style.marginBottom = "24px";
  } else if (mode === "bottom") {
    targetEl.style.marginTop = "48px";
    targetEl.style.marginBottom = "0px";
  }
}

export interface TransformState {
  deg: number;
  isFlipX: boolean;
  isFlipY: boolean;
}

/** 纯函数：计算执行旋转或翻转动作后的新角度与镜像状态。 */
export function computeNextTransformState(
  prev: TransformState,
  action: "right90" | "left90" | "flipX" | "flipY" | "setAngle",
  angleDeg = 0
): TransformState {
  let { deg, isFlipX, isFlipY } = prev;
  if (action === "right90") deg = (deg + 90) % 360;
  else if (action === "left90") deg = (deg + 270) % 360;
  else if (action === "flipX") isFlipX = !isFlipX;
  else if (action === "flipY") isFlipY = !isFlipY;
  else deg = ((Math.round(angleDeg) % 360) + 360) % 360;
  return { deg, isFlipX, isFlipY };
}

export function mutateElementTransform(
  targetEl: HTMLElement,
  action: "right90" | "left90" | "flipX" | "flipY" | "setAngle",
  angleDeg = 0
): void {
  const prev: TransformState = {
    deg: Number.parseInt(targetEl.dataset.woDeg ?? "0", 10) || 0,
    isFlipX: targetEl.dataset.woFlipX === "1",
    isFlipY: targetEl.dataset.woFlipY === "1"
  };
  const next = computeNextTransformState(prev, action, angleDeg);
  targetEl.dataset.woDeg = String(next.deg);
  targetEl.dataset.woFlipX = next.isFlipX ? "1" : "0";
  targetEl.dataset.woFlipY = next.isFlipY ? "1" : "0";
  targetEl.style.transform = buildTransformCss(next.deg, next.isFlipX, next.isFlipY);
}

/** 将页面中 >=2 个可组合对象包裹进组合容器，优先取框选的多选对象。 */
export function groupPageObjects(pageEl: HTMLElement): HTMLElement | null {
  const candidates = listPageManagedObjects(pageEl).filter(
    (el) => !isManagedObjectHidden(el) && !el.hasAttribute("data-wo-chart") && !el.hasAttribute("data-wo-smartart")
  );
  if (candidates.length < 2) return null;
  const multiSelected = candidates.filter((el) => el.dataset.woMultiSelected === "1");
  const targets = multiSelected.length >= 2 ? multiSelected : candidates.slice(0, 2);
  const groupBox = document.createElement("div");
  groupBox.className = "wo-object-group";
  groupBox.dataset.woGroup = "1";
  groupBox.dataset.woShape = "1";
  groupBox.style.cssText = "display:inline-flex;align-items:center;gap:8px;padding:6px;border:1px dashed #64748b;border-radius:4px;margin:4px;";
  targets[0].before(groupBox);
  targets.forEach((el) => {
    delete el.dataset.woMultiSelected;
    groupBox.appendChild(el);
  });
  return groupBox;
}

/** 拆解指定的组合容器（或页面中的第一个组合容器），还原内部子对象。 */
export function ungroupPageObject(pageEl: HTMLElement, preferred?: HTMLElement | null): boolean {
  const groupEl =
    (preferred?.hasAttribute("data-wo-group") ? preferred : preferred?.closest<HTMLElement>("[data-wo-group]")) ??
    pageEl.querySelector<HTMLElement>("[data-wo-group]");
  if (!groupEl || !pageEl.contains(groupEl)) return false;
  while (groupEl.firstChild) {
    groupEl.before(groupEl.firstChild);
  }
  groupEl.remove();
  return true;
}

function buildRadioOptionList<T extends string>(
  groupName: string,
  options: ReadonlyArray<readonly [T, string]>,
  initial: T,
  onPick: (val: T) => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;";
  for (const [val, labelKey] of options) {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid #e2e8f0;border-radius:4px;cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: groupName, value: val, checked: val === initial });
    radio.addEventListener("change", () => { if (radio.checked) onPick(val); });
    lbl.append(radio, document.createTextNode(t(labelKey)));
    wrap.appendChild(lbl);
  }
  return wrap;
}

function openWrapChoiceDialog(pageEl: HTMLElement): void {
  const target = getActiveDrawingElement(pageEl);
  let chosen: WrapMode = (target?.dataset.woWrapMode as WrapMode | undefined) ?? "square";
  const modes: ReadonlyArray<readonly [WrapMode, string]> = [
    ["inLine", WRAP_LABEL_KEYS.inLine],
    ["square", WRAP_LABEL_KEYS.square],
    ["tight", WRAP_LABEL_KEYS.tight],
    ["behind", WRAP_LABEL_KEYS.behind],
    ["inFront", WRAP_LABEL_KEYS.inFront],
    ["topBottom", WRAP_LABEL_KEYS.topBottom],
    ["through", WRAP_LABEL_KEYS.through]
  ];
  const body = buildRadioOptionList("woWrapMode", modes, chosen, (val) => { chosen = val; });
  openWriterFormDialog({
    title: t("writer.selectionAndArrange.wrapDialogTitle"),
    dialogId: "wo-arrange-wrap-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      const obj = getActiveDrawingElement(pageEl);
      if (!obj) {
        showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast"));
        return true;
      }
      applyWrapModeToElement(obj, chosen);
      showCommandExecutionToast(t("writer.selectionAndArrange.wrapAppliedToast", { mode: t(WRAP_LABEL_KEYS[chosen]) }));
      return true;
    }
  });
}

function openAlignChoiceDialog(pageEl: HTMLElement): void {
  const target = getActiveDrawingElement(pageEl);
  let chosen: AlignMode = (target?.dataset.woAlignMode as AlignMode | undefined) ?? "center";
  const modes: ReadonlyArray<readonly [AlignMode, string]> = [
    ["left", ALIGN_LABEL_KEYS.left],
    ["center", ALIGN_LABEL_KEYS.center],
    ["right", ALIGN_LABEL_KEYS.right],
    ["top", ALIGN_LABEL_KEYS.top],
    ["middle", ALIGN_LABEL_KEYS.middle],
    ["bottom", ALIGN_LABEL_KEYS.bottom],
    ["distributeHorz", ALIGN_LABEL_KEYS.distributeHorz],
    ["distributeVert", ALIGN_LABEL_KEYS.distributeVert]
  ];
  const body = buildRadioOptionList("woAlignMode", modes, chosen, (val) => { chosen = val; });
  openWriterFormDialog({
    title: t("writer.selectionAndArrange.alignDialogTitle"),
    dialogId: "wo-arrange-align-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      const obj = getActiveDrawingElement(pageEl);
      if (!obj) {
        showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast"));
        return true;
      }
      applyAlignModeToElement(obj, chosen);
      showCommandExecutionToast(t("writer.selectionAndArrange.alignAppliedToast", { mode: t(ALIGN_LABEL_KEYS[chosen]) }));
      return true;
    }
  });
}

type RotateChoice = "right90" | "left90" | "flipV" | "flipH" | "angle";

function openRotateChoiceDialog(pageEl: HTMLElement): void {
  const target = getActiveDrawingElement(pageEl);
  let chosen: RotateChoice = "right90";
  let angleVal = Number.parseInt(target?.dataset.woDeg ?? "0", 10) || 0;
  const options: ReadonlyArray<readonly [RotateChoice, string]> = [
    ["right90", "writer.selectionAndArrange.rotateRight90"],
    ["left90", "writer.selectionAndArrange.rotateLeft90"],
    ["flipV", "writer.selectionAndArrange.flipVertical"],
    ["flipH", "writer.selectionAndArrange.flipHorizontal"],
    ["angle", "writer.selectionAndArrange.freeRotateAngle"]
  ];
  const listEl = buildRadioOptionList("woRotateMode", options, chosen, (val) => { chosen = val; });
  const angleInput = Object.assign(document.createElement("input"), { type: "number", name: "rotateAngleDeg", value: String(angleVal), step: "15" });
  angleInput.style.cssText = "width:90px;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 4px;";
  angleInput.addEventListener("input", () => { angleVal = Number(angleInput.value) || 0; chosen = "angle"; });
  const angleRow = document.createElement("label");
  angleRow.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;margin-top:8px;";
  angleRow.append(document.createTextNode(t("writer.selectionAndArrange.freeRotateAngle")), angleInput);
  const body = document.createElement("div");
  body.append(listEl, angleRow);
  openWriterFormDialog({
    title: t("writer.selectionAndArrange.rotateDialogTitle"),
    dialogId: "wo-arrange-rotate-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      const obj = getActiveDrawingElement(pageEl);
      if (!obj) { showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast")); return true; }
      if (chosen === "right90") mutateElementTransform(obj, "right90");
      else if (chosen === "left90") mutateElementTransform(obj, "left90");
      else if (chosen === "flipH") mutateElementTransform(obj, "flipX");
      else if (chosen === "flipV") mutateElementTransform(obj, "flipY");
      else mutateElementTransform(obj, "setAngle", angleVal);
      showCommandExecutionToast(t("writer.selectionAndArrange.rotateAppliedToast"));
      return true;
    }
  });
}

const DIRECT_WRAP_BY_CMD: Readonly<Record<string, WrapMode>> = {
  wrappinginlinewithtext: "inLine",
  textwrappinginlinewithtextpopup: "inLine",
  wrappingsquare: "square",
  textwrappingsquarepopup: "square",
  wrappingtight: "tight",
  wrappingbehindtext: "behind",
  wrappinginfrontoftext: "inFront",
  wrappingtopandbottom: "topBottom",
  textwrappingtopandbottompopup: "topBottom",
  wrappingthrough: "through"
};

const DIRECT_ALIGN_BY_CMD: Readonly<Record<string, AlignMode>> = {
  drawalignleft: "left",
  drawalign_left: "left",
  drawaligncenter: "center",
  drawalign_center: "center",
  drawalignright: "right",
  drawalign_right: "right",
  drawaligntop: "top",
  drawalign_top: "top",
  drawalignmiddle: "middle",
  drawalign_middle: "middle",
  drawalignbottom: "bottom",
  drawalign_bottom: "bottom",
  distributehorizontally: "distributeHorz",
  aligndistributehori: "distributeHorz",
  distributevertically: "distributeVert",
  aligndistributevert: "distributeVert"
};

function handleEqualSizeAndRefCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "alignmentcontrol") {
    const nextRef = pageEl.dataset.woAlignRef === "page" ? "margin" : "page";
    pageEl.dataset.woAlignRef = nextRef;
    showCommandExecutionToast(t(nextRef === "page" ? "writer.selectionAndArrange.alignRefPageToast" : "writer.selectionAndArrange.alignRefMarginToast"));
    return true;
  }
  const isEqW = normCmd === "equalwidth" || normCmd === "rbequalsize";
  const isEqH = normCmd === "equalheight" || normCmd === "rbequalsize";
  if (!isEqW && !isEqH) return false;
  const objects = listPageManagedObjects(pageEl).filter((el) => !isManagedObjectHidden(el));
  const active = getActiveDrawingElement(pageEl);
  if (!active) {
    showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast"));
    return true;
  }
  const rect = active.getBoundingClientRect();
  const targets = objects.length >= 2 ? objects : [active];
  targets.forEach((el) => {
    if (isEqW && rect.width > 0) el.style.width = `${Math.round(rect.width)}px`;
    if (isEqH && rect.height > 0) el.style.height = `${Math.round(rect.height)}px`;
    el.dataset.woEqualSized = normCmd;
  });
  return true;
}

function handleStackingOrderCommand(pageEl: HTMLElement, normCmd: string): boolean {
  const isBringFwd =
    normCmd === "home_bringforward" || normCmd === "rbbringforwardintoolbar" ||
    normCmd === "draw_sp_bringforward" || normCmd === "pic_sp_bringforward" ||
    normCmd === "drawing_sp_bringforward" || normCmd === "picture_sp_bringforward" ||
    normCmd.startsWith("shapebringforward");
  const isBringTop = normCmd === "rbbringtofrontintoolbar" || normCmd === "bringtofront";
  const isBringFrontText = normCmd === "rbbringinfrontoftext" || normCmd === "bringinfrontoftext";
  const isSendBwd =
    normCmd === "home_sendbackward" || normCmd === "rbsendbackwardintoolbar" ||
    normCmd === "draw_sp_sendbackward" || normCmd === "pic_sp_sendbackward" ||
    normCmd === "drawing_sp_sendbackward" || normCmd === "picture_sp_sendbackward" ||
    normCmd.startsWith("shapesendbackward");
  const isSendBottom = normCmd === "rbsendtobackintoolbar" || normCmd === "sendtoback";
  const isSendBehindText = normCmd === "rbsendbehindtext" || normCmd === "sendbehindtext";
  if (!isBringFwd && !isBringTop && !isBringFrontText && !isSendBwd && !isSendBottom && !isSendBehindText) return false;
  const target = getActiveDrawingElement(pageEl);
  if (!target) {
    showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast"));
    return true;
  }
  if (isBringFrontText) applyWrapModeToElement(target, "inFront");
  else if (isSendBehindText) applyWrapModeToElement(target, "behind");
  else if (isBringTop) adjustObjectStackingOrder(pageEl, target, 10);
  else if (isSendBottom) adjustObjectStackingOrder(pageEl, target, -10);
  else adjustObjectStackingOrder(pageEl, target, isBringFwd ? 1 : -1);
  syncWriterSelectionPane(pageEl);
  const labelKey = isBringFwd ? "bringForward" : isBringTop ? "bringToFront" : isBringFrontText ? "bringInFrontOfText" : isSendBwd ? "sendBackward" : isSendBottom ? "sendToBack" : "sendBehindText";
  showCommandExecutionToast(t("writer.selectionAndArrange.zOrderChangedToast", { action: t(`writer.selectionAndArrange.${labelKey}`) }));
  return true;
}

function handleGroupUngroupCommand(pageEl: HTMLElement, normCmd: string): boolean {
  const isGroup =
    normCmd === "home_group" || normCmd === "rbgroup" || normCmd === "rbgroupintoolbar" ||
    normCmd === "groupinpicturetool" || normCmd === "group";
  const isUngroup =
    normCmd === "home_ungroup" || normCmd === "rbungroup" || normCmd === "rbungroupintoolbar" ||
    normCmd === "ungroup";
  if (!isGroup && !isUngroup) return false;
  if (isGroup) {
    const grouped = groupPageObjects(pageEl);
    if (!grouped) {
      showCommandExecutionToast(t("writer.selectionAndArrange.needTwoObjectsToGroup"));
      return true;
    }
    selectWriterDrawingObject(pageEl, grouped);
    syncWriterSelectionPane(pageEl);
    showCommandExecutionToast(t("writer.selectionAndArrange.groupedToast", { count: grouped.children.length }));
    return true;
  }
  const active = getActiveDrawingElement(pageEl);
  if (!ungroupPageObject(pageEl, active)) {
    showCommandExecutionToast(t("writer.selectionAndArrange.notGroupedToast"));
    return true;
  }
  syncWriterSelectionPane(pageEl);
  showCommandExecutionToast(t("writer.selectionAndArrange.ungroupedToast"));
  return true;
}

/** 统一分发「选择」菜单与「排列」功能组命令。 */
export function applyArrangeOrSelectCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (applySelectMenuCommand(pageEl, normCmd)) return true;
  if (normCmd === "home_wrapping") { openWrapChoiceDialog(pageEl); return true; }
  if (normCmd === "home_align" || normCmd === "m_align" || normCmd === "aligninpicturetool") { openAlignChoiceDialog(pageEl); return true; }
  if (normCmd === "home_rotate" || normCmd === "freerotate") { openRotateChoiceDialog(pageEl); return true; }
  if (normCmd === "rotateright" || normCmd === "rotateleft" || normCmd === "fliphorizontal" || normCmd === "flipvertical") {
    if (!getActiveDrawingElement(pageEl)) {
      showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast"));
      return true;
    }
    return false;
  }
  if (normCmd === "editwrappoints" || normCmd === "edit_wrap_points" || normCmd === "wrap_editpoints") {
    const obj = getActiveDrawingElement(pageEl);
    if (!obj) { showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast")); return true; }
    toggleEditWrapPointsOverlay(pageEl, obj);
    return true;
  }
  const directWrap = DIRECT_WRAP_BY_CMD[normCmd];
  if (directWrap) {
    const obj = getActiveDrawingElement(pageEl);
    if (!obj) { showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast")); return true; }
    applyWrapModeToElement(obj, directWrap);
    showCommandExecutionToast(t("writer.selectionAndArrange.wrapAppliedToast", { mode: t(WRAP_LABEL_KEYS[directWrap]) }));
    return true;
  }
  const directAlign = DIRECT_ALIGN_BY_CMD[normCmd];
  if (directAlign) {
    const obj = getActiveDrawingElement(pageEl);
    if (!obj) { showCommandExecutionToast(t("writer.selectionAndArrange.noObjectToast")); return true; }
    applyAlignModeToElement(obj, directAlign);
    showCommandExecutionToast(t("writer.selectionAndArrange.alignAppliedToast", { mode: t(ALIGN_LABEL_KEYS[directAlign]) }));
    return true;
  }
  if (handleEqualSizeAndRefCommand(pageEl, normCmd)) return true;
  if (handleGroupUngroupCommand(pageEl, normCmd)) return true;
  return handleStackingOrderCommand(pageEl, normCmd);
}
