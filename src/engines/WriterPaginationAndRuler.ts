import { isWriterStructureLockedByPolicy } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";
import { getActiveBlockWithoutFocusSteal } from "./WriterSelectionEngine";
import { openWriterTabsDialog } from "./WriterTabsDialog";
import {
  cycleRulerTabStopAlign,
  getRulerActiveTabStopAlign,
  handleRulerClickAddTabStop,
  syncRulerTabStopsDisplay
} from "./WriterRulerTabStops";
export {
  handleRulerClickAddTabStop,
  syncRulerTabStopsDisplay
} from "./WriterRulerTabStops";
import {
  DEFAULT_PAGE_NUMBERING,
  resolveAlignForPage,
  resolveFrameTextForPage,
  resolveZoneTemplateForPage,
  templateHasPageField,
  type PageNumberFrame,
  type PageNumberPosition,
  type PageNumberingState
} from "./PageNumberFormat";

export interface WoPageMarginTwips {
  topTwips: number;
  bottomTwips: number;
  leftTwips: number;
  rightTwips: number;
}

const TWIPS_PER_PIXEL_96DPI = 15;
const TWIPS_PER_CM = 1440 / 2.54;
const MAX_DIALOG_MARGIN_TW = 31680;
const CROP_MARK_SIZE_PX = 16;
const MIN_MARGIN_PX = 32;
const MAX_MARGIN_PX = 220;
const MAX_INDENT_PX = 160;
const CHAR_RULER_STEP = 4;
const CHAR_WIDTH_PX = 14;
const GUIDE_LINE_ID = "wo-horz-ruler-guideline";
const PAGE_GAP_LAYER_CLASS = "wo-multi-page-gap-layer";

export const WO_MARGIN_PRESET_TWIPS: Record<string, WoPageMarginTwips> = {
  normal: { topTwips: 1440, bottomTwips: 1440, leftTwips: 1800, rightTwips: 1800 },
  narrow: { topTwips: 720, bottomTwips: 720, leftTwips: 720, rightTwips: 720 },
  moderate: { topTwips: 1440, bottomTwips: 1440, leftTwips: 1080, rightTwips: 1080 },
  wide: { topTwips: 1440, bottomTwips: 1440, leftTwips: 2880, rightTwips: 2880 },
  official: { topTwips: 2098, bottomTwips: 1985, leftTwips: 1588, rightTwips: 1474 }
};

let topMarginTwips = WO_MARGIN_PRESET_TWIPS.normal.topTwips;
let bottomMarginTwips = WO_MARGIN_PRESET_TWIPS.normal.bottomTwips;
let leftMarginTwips = WO_MARGIN_PRESET_TWIPS.normal.leftTwips;
let rightMarginTwips = WO_MARGIN_PRESET_TWIPS.normal.rightTwips;
let lastCustomMarginsTwips: WoPageMarginTwips | null = null;
let leftMarginPx = Math.round(leftMarginTwips / TWIPS_PER_PIXEL_96DPI);
let rightMarginPx = Math.round(rightMarginTwips / TWIPS_PER_PIXEL_96DPI);
let topMarginPx = Math.round(topMarginTwips / TWIPS_PER_PIXEL_96DPI);
let bottomMarginPx = Math.round(bottomMarginTwips / TWIPS_PER_PIXEL_96DPI);
let firstLineIndentPx = 28;
let leftIndentPx = 0;
let rightIndentPx = 0;
let isHeaderFooterSeekActive = false;
let hasHeaderBottomRule = false;
let hasCustomHeaderText = false;
let hasCustomFooterTemplate = false;
let headerTextContent = "";
let footerTemplateText = "";
let firstHeaderText = "";
let firstFooterTemplate = "";
let evenHeaderText: string | undefined;
let evenFooterTemplate: string | undefined;
const sectionHeaderByIdx: Record<number, string> = {};
const sectionFooterByIdx: Record<number, string> = {};
const unlinkedHeaderSections = new Set<number>();
const unlinkedFooterSections = new Set<number>();
let isFirstPageDifferent = false;
let isOddEvenDifferent = false;
let headerDistanceTw = 851;
let footerDistanceTw = 992;
let pageNumbering: PageNumberingState = { ...DEFAULT_PAGE_NUMBERING };
let pageNumberFrame: PageNumberFrame | null = null;
let headerFooterBandMutateListener: (() => void) | null = null;
const PAGE_NUMBER_FRAME_CLASS = "wo-hf-page-number";
const HEADER_FRAME_TOP_OFFSET_PX = 2;
const FOOTER_FRAME_BOTTOM_OFFSET_PX = 24;

export function registerHeaderFooterBandMutateListener(listener: (() => void) | null): void {
  headerFooterBandMutateListener = listener;
}

function getEffectiveHeaderText(): string {
  return hasCustomHeaderText ? headerTextContent : "";
}

function getEffectiveFooterTemplate(): string {
  return hasCustomFooterTemplate ? footerTemplateText : "";
}

function syncMarginPxFromTwips(): void {
  topMarginPx = Math.round(topMarginTwips / TWIPS_PER_PIXEL_96DPI);
  bottomMarginPx = Math.round(bottomMarginTwips / TWIPS_PER_PIXEL_96DPI);
  leftMarginPx = Math.round(leftMarginTwips / TWIPS_PER_PIXEL_96DPI);
  rightMarginPx = Math.round(rightMarginTwips / TWIPS_PER_PIXEL_96DPI);
}

export function applyMarginPresetByKey(presetKey: string): void {
  const spec =
    presetKey === "lastCustom" && lastCustomMarginsTwips
      ? lastCustomMarginsTwips
      : (WO_MARGIN_PRESET_TWIPS[presetKey] ?? WO_MARGIN_PRESET_TWIPS.normal);
  topMarginTwips = spec.topTwips;
  bottomMarginTwips = spec.bottomTwips;
  leftMarginTwips = spec.leftTwips;
  rightMarginTwips = spec.rightTwips;
  syncMarginPxFromTwips();
}

export function getLastCustomMarginsTwips(): WoPageMarginTwips | null {
  return lastCustomMarginsTwips ? { ...lastCustomMarginsTwips } : null;
}

export function saveCustomMarginsTwips(margins: WoPageMarginTwips): void {
  lastCustomMarginsTwips = { ...margins };
}

export function getCurrentPagePaddingCss(): string {
  return `${topMarginPx}px ${rightMarginPx}px ${bottomMarginPx}px ${leftMarginPx}px`;
}

/** 当前页边距 (twips)，供 排版引擎 分页与打印预览使用。 */
export function getPageMarginsTwips(): WoPageMarginTwips {
  return {
    topTwips: topMarginTwips,
    bottomTwips: bottomMarginTwips,
    leftTwips: leftMarginTwips,
    rightTwips: rightMarginTwips
  };
}

export function setPageMarginsTwips(margins: WoPageMarginTwips): void {
  const clampTw = (twips: number): number =>
    Math.min(MAX_DIALOG_MARGIN_TW, Math.max(0, Math.round(twips)));
  topMarginTwips = clampTw(margins.topTwips);
  bottomMarginTwips = clampTw(margins.bottomTwips);
  leftMarginTwips = clampTw(margins.leftTwips);
  rightMarginTwips = clampTw(margins.rightTwips);
  syncMarginPxFromTwips();
}

export interface HeaderFooterSnapshot {
  headerText: string;
  footerTemplate: string;
  firstHeaderText: string;
  firstFooterTemplate: string;
  evenHeaderText?: string;
  evenFooterTemplate?: string;
  sectionHeaderByIdx: Record<number, string>;
  sectionFooterByIdx: Record<number, string>;
  hasHeaderBottomRule: boolean;
  isFirstPageDifferent: boolean;
  isOddEvenDifferent: boolean;
  headerDistanceTw: number;
  footerDistanceTw: number;
  pageNumbering: PageNumberingState;
  pageNumberFrame: PageNumberFrame | null;
}

export interface HeaderFooterOptionsPatch {
  hasHeaderBottomRule?: boolean;
  isFirstPageDifferent?: boolean;
  isOddEvenDifferent?: boolean;
  headerDistanceTw?: number;
  footerDistanceTw?: number;
}

export function updateHeaderFooterOptions(patch: HeaderFooterOptionsPatch): void {
  if (patch.hasHeaderBottomRule !== undefined) hasHeaderBottomRule = patch.hasHeaderBottomRule;
  if (patch.isFirstPageDifferent !== undefined) {
    isFirstPageDifferent = patch.isFirstPageDifferent;
    pageNumbering = { ...pageNumbering, isFirstPageShown: !patch.isFirstPageDifferent };
  }
  if (patch.isOddEvenDifferent !== undefined) isOddEvenDifferent = patch.isOddEvenDifferent;
  if (patch.headerDistanceTw !== undefined) headerDistanceTw = Math.max(140, Math.min(2800, Math.round(patch.headerDistanceTw)));
  if (patch.footerDistanceTw !== undefined) footerDistanceTw = Math.max(140, Math.min(2800, Math.round(patch.footerDistanceTw)));
}

export function deleteHeaderOrFooterZone(zone: "header" | "footer"): void {
  if (zone === "header") {
    hasCustomHeaderText = true;
    headerTextContent = "";
    hasHeaderBottomRule = false;
  } else {
    hasCustomFooterTemplate = true;
    footerTemplateText = "";
  }
  if (pageNumberFrame?.zone === zone) {
    pageNumberFrame = null;
  }
}

export interface PageNumberInsertRequest {
  position: PageNumberPosition;
  numbering: PageNumberingState;
}

/** 插入页码：设置页码样式与编号，并在所选位置放置页码；目标区域原有的含页码模板由新页码取代。 */
export function applyPageNumberInsertRequest(request: PageNumberInsertRequest): void {
  pageNumbering = { ...request.numbering };
  pageNumberFrame = { zone: request.position.zone, align: request.position.align };
  const curHeader = getEffectiveHeaderText();
  const curFooter = getEffectiveFooterTemplate();
  if (request.position.zone === "header" && templateHasPageField(curHeader)) {
    hasCustomHeaderText = true;
    headerTextContent = "";
  }
  if (request.position.zone === "footer" && templateHasPageField(curFooter)) {
    hasCustomFooterTemplate = true;
    footerTemplateText = "";
  }
}

/** 删除页码：去掉页码行以及页眉页脚中含页码的模板；返回是否删除了内容。 */
export function removeAllPageNumbers(): boolean {
  const curHeader = getEffectiveHeaderText();
  const curFooter = getEffectiveFooterTemplate();
  const hasHadPageNumber =
    pageNumberFrame !== null || templateHasPageField(curHeader) || templateHasPageField(curFooter);
  pageNumberFrame = null;
  if (templateHasPageField(curHeader)) {
    hasCustomHeaderText = true;
    headerTextContent = "";
  }
  if (templateHasPageField(curFooter)) {
    hasCustomFooterTemplate = true;
    footerTemplateText = "";
  }
  return hasHadPageNumber;
}

export type HeaderFooterVariant = "default" | "first" | "even";

export function resolveEffectiveSectionOwner(sectionIdx: number, isHeaderZone: boolean): number {
  const unlinkedSet = isHeaderZone ? unlinkedHeaderSections : unlinkedFooterSections;
  for (let secCursor = sectionIdx; secCursor >= 1; secCursor -= 1) {
    if (unlinkedSet.has(secCursor)) return secCursor;
  }
  return 0;
}

export function resolvePageHeaderFooterVariant(
  pageNumber: number,
  isSectionFirst: boolean
): HeaderFooterVariant {
  if (isFirstPageDifferent && isSectionFirst) return "first";
  if (isOddEvenDifferent && pageNumber % 2 === 0) return "even";
  return "default";
}

/** 页面视图与多页覆盖层编辑页眉页脚时写回 (支持首页、偶数页及独立取消同前节的第 N 节存储)。 */
export function setHeaderFooterText(
  zone: "header" | "footer",
  text: string,
  variant: HeaderFooterVariant = "default",
  sectionIdx = 0
): void {
  const ownerSec = resolveEffectiveSectionOwner(sectionIdx, zone === "header");
  if (ownerSec > 0) {
    const targetMap = (zone === "header" ? sectionHeaderByIdx : sectionFooterByIdx) as Record<string, string>;
    if (variant === "default") targetMap[String(ownerSec)] = text;
    else targetMap[`${ownerSec}:${variant}`] = text;
    return;
  }
  if (variant === "first") {
    if (zone === "header") firstHeaderText = text;
    else firstFooterTemplate = text;
    return;
  }
  if (variant === "even") {
    if (zone === "header") evenHeaderText = text;
    else evenFooterTemplate = text;
    return;
  }
  if (zone === "header") {
    hasCustomHeaderText = true;
    headerTextContent = text;
  } else {
    hasCustomFooterTemplate = true;
    footerTemplateText = text;
  }
}

export function resetHeaderFooterVariants(): void {
  hasHeaderBottomRule = false;
  hasCustomHeaderText = false;
  hasCustomFooterTemplate = false;
  headerTextContent = "";
  footerTemplateText = "";
  firstHeaderText = "";
  firstFooterTemplate = "";
  evenHeaderText = undefined;
  evenFooterTemplate = undefined;
  for (const keyName of Object.keys(sectionHeaderByIdx)) delete (sectionHeaderByIdx as Record<string, string>)[keyName];
  for (const keyName of Object.keys(sectionFooterByIdx)) delete (sectionFooterByIdx as Record<string, string>)[keyName];
  unlinkedHeaderSections.clear();
  unlinkedFooterSections.clear();
}

export function restoreSectionHeaderFooterMaps(
  headers?: Record<number | string, string>,
  footers?: Record<number | string, string>
): void {
  for (const keyName of Object.keys(sectionHeaderByIdx)) delete (sectionHeaderByIdx as Record<string, string>)[keyName];
  for (const keyName of Object.keys(sectionFooterByIdx)) delete (sectionFooterByIdx as Record<string, string>)[keyName];
  unlinkedHeaderSections.clear();
  unlinkedFooterSections.clear();
  for (const [kStr, val] of Object.entries(headers ?? {})) {
    const secIdx = Number.parseInt(kStr.split(":")[0], 10);
    if (secIdx > 0) {
      (sectionHeaderByIdx as Record<string, string>)[kStr] = val;
      unlinkedHeaderSections.add(secIdx);
    }
  }
  for (const [kStr, val] of Object.entries(footers ?? {})) {
    const secIdx = Number.parseInt(kStr.split(":")[0], 10);
    if (secIdx > 0) {
      (sectionFooterByIdx as Record<string, string>)[kStr] = val;
      unlinkedFooterSections.add(secIdx);
    }
  }
}

export function toggleSectionLinkToPrevious(zone: "header" | "footer", sectionIdx: number): boolean {
  const safeSec = Math.max(1, sectionIdx);
  const isHeader = zone === "header";
  const unlinkedSet = isHeader ? unlinkedHeaderSections : unlinkedFooterSections;
  const targetMap = (isHeader ? sectionHeaderByIdx : sectionFooterByIdx) as Record<string, string>;
  if (unlinkedSet.has(safeSec)) {
    unlinkedSet.delete(safeSec);
    delete targetMap[String(safeSec)];
    delete targetMap[`${safeSec}:first`];
    delete targetMap[`${safeSec}:even`];
    return true;
  }
  const prevSec = safeSec - 1;
  const inheritedDefault = resolveSectionHeaderFooterText(zone, prevSec, "default");
  const inheritedFirst = resolveSectionHeaderFooterText(zone, prevSec, "first");
  const prevOwner = resolveEffectiveSectionOwner(prevSec, isHeader);
  const inheritedEven = prevOwner > 0 ? targetMap[`${prevOwner}:even`] : (isHeader ? evenHeaderText : evenFooterTemplate);
  unlinkedSet.add(safeSec);
  if (targetMap[String(safeSec)] === undefined) targetMap[String(safeSec)] = inheritedDefault;
  if (inheritedFirst && targetMap[`${safeSec}:first`] === undefined) targetMap[`${safeSec}:first`] = inheritedFirst;
  if (inheritedEven !== undefined && targetMap[`${safeSec}:even`] === undefined) targetMap[`${safeSec}:even`] = inheritedEven;
  return false;
}

export function resolveSectionHeaderFooterText(
  zone: "header" | "footer",
  sectionIdx: number,
  variant: HeaderFooterVariant = "default"
): string {
  const isHeader = zone === "header";
  const unlinkedSet = isHeader ? unlinkedHeaderSections : unlinkedFooterSections;
  const targetMap = (isHeader ? sectionHeaderByIdx : sectionFooterByIdx) as Record<string, string>;
  for (let secCursor = sectionIdx; secCursor >= 1; secCursor -= 1) {
    if (variant !== "default" && targetMap[`${secCursor}:${variant}`] !== undefined) {
      return targetMap[`${secCursor}:${variant}`];
    }
    if (unlinkedSet.has(secCursor) || targetMap[String(secCursor)] !== undefined) {
      if (variant === "first") return targetMap[`${secCursor}:first`] ?? "";
      if (variant === "even") return targetMap[`${secCursor}:even`] ?? targetMap[String(secCursor)] ?? "";
      return targetMap[String(secCursor)] ?? "";
    }
  }
  if (variant === "first") {
    return isHeader ? firstHeaderText : firstFooterTemplate;
  }
  if (variant === "even") {
    const evenRoot = isHeader ? evenHeaderText : evenFooterTemplate;
    if (evenRoot !== undefined) return evenRoot;
  }
  return isHeader ? getEffectiveHeaderText() : getEffectiveFooterTemplate();
}

export function isHeaderFooterSeekModeActive(): boolean {
  return isHeaderFooterSeekActive;
}

export function getHeaderFooterSnapshot(): HeaderFooterSnapshot {
  return {
    headerText: getEffectiveHeaderText(),
    footerTemplate: getEffectiveFooterTemplate(),
    firstHeaderText,
    firstFooterTemplate,
    evenHeaderText,
    evenFooterTemplate,
    sectionHeaderByIdx: { ...sectionHeaderByIdx },
    sectionFooterByIdx: { ...sectionFooterByIdx },
    hasHeaderBottomRule: hasHeaderBottomRule,
    isFirstPageDifferent,
    isOddEvenDifferent,
    headerDistanceTw,
    footerDistanceTw,
    pageNumbering: { ...pageNumbering },
    pageNumberFrame: pageNumberFrame ? { ...pageNumberFrame } : null
  };
}

export interface PageMarginsCmSnapshot {
  topCm: number;
  bottomCm: number;
  leftCm: number;
  rightCm: number;
}

export function getPageMarginsCmSnapshot(): PageMarginsCmSnapshot {
  return {
    topCm: Number((topMarginTwips / TWIPS_PER_CM).toFixed(2)),
    bottomCm: Number((bottomMarginTwips / TWIPS_PER_CM).toFixed(2)),
    leftCm: Number((leftMarginTwips / TWIPS_PER_CM).toFixed(2)),
    rightCm: Number((rightMarginTwips / TWIPS_PER_CM).toFixed(2))
  };
}

export function applyCustomPageMarginsCm(
  topCm: number,
  bottomCm: number,
  leftCm: number,
  rightCm: number
): void {
  const toTwips = (cmVal: number): number =>
    Math.min(MAX_DIALOG_MARGIN_TW, Math.max(0, Math.round(cmVal * TWIPS_PER_CM)));
  topMarginTwips = toTwips(topCm);
  bottomMarginTwips = toTwips(bottomCm);
  leftMarginTwips = toTwips(leftCm);
  rightMarginTwips = toTwips(rightCm);
  saveCustomMarginsTwips(getPageMarginsTwips());
  syncMarginPxFromTwips();
}

function showVerticalRulerGuide(hostEl: HTMLElement | null, offsetLeftPx: number): void {
  document.getElementById(GUIDE_LINE_ID)?.remove();
  if (!hostEl) return;
  const line = document.createElement("div");
  line.id = GUIDE_LINE_ID;
  line.className = "wo-ruler-guide-line";
  line.style.left = `${offsetLeftPx}px`;
  hostEl.appendChild(line);
}

export function clearVerticalRulerGuide(): void {
  if (typeof document === "undefined") return;
  document.getElementById(GUIDE_LINE_ID)?.remove();
}

function getRulerEffectiveScaleX(rulerEl: HTMLElement): number {
  const rectW = rulerEl.getBoundingClientRect().width;
  const clientW = rulerEl.clientWidth || Number.parseFloat(rulerEl.style.width) || 1;
  return rectW > 0 && clientW > 0 ? rectW / clientW : 1;
}

function bindSliderHorizontalDrag(
  gripEl: HTMLElement,
  rulerEl: HTMLElement,
  onDeltaX: (mouseRelX: number) => void,
  onCommit: () => void
): void {
  gripEl.addEventListener("mousedown", (downEv) => {
    if (isWriterStructureLockedByPolicy()) return;
    downEv.preventDefault();
    downEv.stopPropagation();
    const pageEl = document.getElementById("wo-writer-active-page");

    const onMove = (moveEv: MouseEvent): void => {
      if (isWriterStructureLockedByPolicy()) return;
      const rulerRect = rulerEl.getBoundingClientRect();
      const scaleX = getRulerEffectiveScaleX(rulerEl);
      const relX = (moveEv.clientX - rulerRect.left) / scaleX;
      onDeltaX(relX);
      if (pageEl?.parentElement) {
        const hostRect = pageEl.parentElement.getBoundingClientRect();
        const originLeft = pageEl.classList.contains("wo-typo-source")
          ? rulerRect.left
          : pageEl.getBoundingClientRect().left;
        showVerticalRulerGuide(pageEl.parentElement, originLeft - hostRect.left + relX * scaleX);
      }
    };
    const onUp = (): void => {
      clearVerticalRulerGuide();
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (!isWriterStructureLockedByPolicy()) onCommit();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

function applyFirstLineIndentToActiveParagraph(pageEl: HTMLElement, indentPx: number): void {
  const activeBlock = getActiveBlockWithoutFocusSteal(pageEl);
  if (activeBlock && pageEl.contains(activeBlock)) {
    activeBlock.style.textIndent = `${indentPx}px`;
  }
}

function applyLeftIndentToActiveParagraph(pageEl: HTMLElement, indentPx: number): void {
  const activeBlock = getActiveBlockWithoutFocusSteal(pageEl);
  if (activeBlock && pageEl.contains(activeBlock)) {
    activeBlock.style.marginLeft = `${indentPx}px`;
  }
}

function applyRightIndentToActiveParagraph(pageEl: HTMLElement, indentPx: number): void {
  const activeBlock = getActiveBlockWithoutFocusSteal(pageEl);
  if (activeBlock && pageEl.contains(activeBlock)) {
    activeBlock.style.marginRight = `${indentPx}px`;
  }
}

function createRulerTicksTrack(pageWidthPx: number): HTMLElement {
  const ticksWrap = document.createElement("div");
  ticksWrap.className = "wo-ruler-ticks-track";
  const maxChars = Math.floor((pageWidthPx - leftMarginPx - rightMarginPx) / CHAR_WIDTH_PX);
  for (let indexStep = CHAR_RULER_STEP; indexStep <= maxChars; indexStep += CHAR_RULER_STEP) {
    const tick = document.createElement("span");
    tick.className = "wo-ruler-tick-num";
    tick.style.left = `${leftMarginPx + indexStep * CHAR_WIDTH_PX}px`;
    tick.textContent = String(indexStep);
    ticksWrap.appendChild(tick);
  }
  return ticksWrap;
}

function createRulerGripBtn(extraClass: string, tooltipText: string): HTMLElement {
  const grip = document.createElement("div");
  grip.className = `wo-ruler-btn ${extraClass}`;
  grip.title = tooltipText;
  return grip;
}

export interface RulerGripsBundle {
  leftMarginGrip: HTMLElement;
  rightMarginGrip: HTMLElement;
  firstIndentGrip: HTMLElement;
  leftIndentGrip: HTMLElement;
  rightIndentGrip: HTMLElement;
}

export interface RulerSliderCoordinates {
  leftMarginX: number;
  rightMarginX: number;
  firstIndentX: number;
  leftIndentX: number;
  rightIndentX: number;
}

export function computeRulerSliderCoordinates(
  pageWidthPx: number,
  leftMarginPx: number,
  rightMarginPx: number,
  firstLineIndentPx: number,
  leftIndentPx: number,
  rightIndentPx: number
): RulerSliderCoordinates {
  return {
    leftMarginX: leftMarginPx - 5,
    rightMarginX: pageWidthPx - rightMarginPx - 5,
    firstIndentX: leftMarginPx + leftIndentPx + firstLineIndentPx - 5,
    leftIndentX: leftMarginPx + leftIndentPx - 5,
    rightIndentX: pageWidthPx - rightMarginPx - rightIndentPx - 5
  };
}

export function isValidRulerTabStopClick(
  clickX: number,
  leftMarginPx: number,
  rightMarginPx: number,
  pageWidthPx: number
): boolean {
  return clickX > leftMarginPx && clickX < pageWidthPx - rightMarginPx;
}

function bindRulerMarginSliders(
  rulerEl: HTMLElement,
  pageWidthPx: number,
  grips: RulerGripsBundle,
  syncRulerPositions: () => void,
  onApplyMarginsToPage: () => void
): void {
  bindSliderHorizontalDrag(grips.leftMarginGrip, rulerEl, (relX) => {
    leftMarginPx = Math.min(MAX_MARGIN_PX, Math.max(MIN_MARGIN_PX, Math.round(relX)));
    leftMarginTwips = leftMarginPx * TWIPS_PER_PIXEL_96DPI;
    syncRulerPositions();
    onApplyMarginsToPage();
  }, () => {
    saveCustomMarginsTwips(getPageMarginsTwips());
    onApplyMarginsToPage();
  });
  bindSliderHorizontalDrag(grips.rightMarginGrip, rulerEl, (relX) => {
    rightMarginPx = Math.min(MAX_MARGIN_PX, Math.max(MIN_MARGIN_PX, Math.round(pageWidthPx - relX)));
    rightMarginTwips = rightMarginPx * TWIPS_PER_PIXEL_96DPI;
    syncRulerPositions();
    onApplyMarginsToPage();
  }, () => {
    saveCustomMarginsTwips(getPageMarginsTwips());
    onApplyMarginsToPage();
  });
}

function bindRulerParagraphIndentSliders(
  rulerEl: HTMLElement,
  grips: RulerGripsBundle,
  syncRulerPositions: () => void,
  onApplyMarginsToPage: () => void
): void {
  bindSliderHorizontalDrag(grips.firstIndentGrip, rulerEl, (relX) => {
    firstLineIndentPx = Math.min(MAX_INDENT_PX, Math.max(-leftIndentPx, Math.round(relX - leftMarginPx - leftIndentPx)));
    syncRulerPositions();
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) applyFirstLineIndentToActiveParagraph(pageEl, firstLineIndentPx);
  }, onApplyMarginsToPage);
  bindSliderHorizontalDrag(grips.leftIndentGrip, rulerEl, (relX) => {
    leftIndentPx = Math.min(MAX_INDENT_PX, Math.max(0, Math.round(relX - leftMarginPx)));
    syncRulerPositions();
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) applyLeftIndentToActiveParagraph(pageEl, leftIndentPx);
  }, onApplyMarginsToPage);
  bindSliderHorizontalDrag(grips.rightIndentGrip, rulerEl, (relX) => {
    const activeRightLimit = (rulerEl.clientWidth || Number.parseFloat(rulerEl.style.width) || 794) - rightMarginPx;
    rightIndentPx = Math.min(MAX_INDENT_PX, Math.max(0, Math.round(activeRightLimit - relX)));
    syncRulerPositions();
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) applyRightIndentToActiveParagraph(pageEl, rightIndentPx);
  }, onApplyMarginsToPage);
}

function setupRulerTabsClickAndDblClick(
  rulerEl: HTMLElement,
  pageWidthPx: number,
  onApplyMarginsToPage: () => void
): void {
  rulerEl.addEventListener("dblclick", (dblEv: MouseEvent) => {
    if (isWriterStructureLockedByPolicy()) return;
    const targetElement = dblEv.target as HTMLElement;
    if (targetElement.closest(".wo-ruler-btn") || targetElement.closest(".wo-ruler-tab-stop") || targetElement.closest(".wo-ruler-tab-align-box")) return;
    const pageEl = document.getElementById("wo-writer-active-page");
    if (pageEl) openWriterTabsDialog(pageEl, onApplyMarginsToPage);
  });
  rulerEl.addEventListener("click", (clickEv) => {
    if (isWriterStructureLockedByPolicy()) return;
    const targetElement = clickEv.target as HTMLElement;
    if (targetElement.closest(".wo-ruler-btn") || targetElement.closest(".wo-ruler-tab-stop") || targetElement.closest(".wo-ruler-tab-align-box")) return;
    const pageEl = document.getElementById("wo-writer-active-page");
    if (!pageEl) return;
    const rulerRect = rulerEl.getBoundingClientRect();
    const clickX = (clickEv.clientX - rulerRect.left) / getRulerEffectiveScaleX(rulerEl);
    handleRulerClickAddTabStop(clickX, rulerEl, pageEl, leftMarginPx, pageWidthPx, rightMarginPx, onApplyMarginsToPage);
  });
}

function createTabStopAlignSelectorBox(): HTMLElement {
  const glyphByAlign: Record<string, string> = { left: "┗", center: "┻", right: "┛", decimal: "┺" };
  const box = Object.assign(document.createElement("button"), {
    type: "button",
    className: "wo-ruler-tab-align-box",
    textContent: glyphByAlign[getRulerActiveTabStopAlign()] ?? "┗",
    title: t("writer.ruler.tabStopSelectorTip")
  });
  box.style.cssText =
    "position:absolute;left:4px;top:2px;width:18px;height:18px;padding:0;font-size:11px;line-height:16px;border:1px solid #cbd5e1;border-radius:3px;background:#ffffff;color:#334155;cursor:pointer;z-index:10;";
  box.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (isWriterStructureLockedByPolicy()) return;
    const nextAlign = cycleRulerTabStopAlign();
    box.textContent = glyphByAlign[nextAlign] ?? "┗";
  });
  return box;
}

export function syncRulerSlidersFromActiveParagraph(pageEl: HTMLElement): void {
  const rulerEl = document.getElementById("wo-writer-ruler");
  if (!rulerEl) return;
  const activeBlock = getActiveBlockWithoutFocusSteal(pageEl);
  if (!activeBlock || !pageEl.contains(activeBlock)) return;
  const computedFontPx = Number.parseFloat(window.getComputedStyle(activeBlock).fontSize) || 14;
  const parseCssPx = (val: string): number => {
    if (!val) return 0;
    const num = Number.parseFloat(val);
    if (!Number.isFinite(num)) return 0;
    if (val.endsWith("pt")) return Math.round((num * 4) / 3);
    if (val.endsWith("em") || val.endsWith("rem")) return Math.round(num * computedFontPx);
    if (val.endsWith("cm")) return Math.round((num * 96) / 2.54);
    return Math.round(num);
  };
  firstLineIndentPx = parseCssPx(activeBlock.style.textIndent);
  leftIndentPx = parseCssPx(activeBlock.style.marginLeft);
  rightIndentPx = parseCssPx(activeBlock.style.marginRight);
  const pageWidthPx = rulerEl.clientWidth || Number.parseFloat(rulerEl.style.width) || 794;
  const firstGrip = rulerEl.querySelector<HTMLElement>(".grip-first-indent");
  const leftGrip = rulerEl.querySelector<HTMLElement>(".grip-left-indent");
  const rightGrip = rulerEl.querySelector<HTMLElement>(".grip-right-indent");
  if (firstGrip) firstGrip.style.left = `${leftMarginPx + leftIndentPx + firstLineIndentPx - 5}px`;
  if (leftGrip) leftGrip.style.left = `${leftMarginPx + leftIndentPx - 5}px`;
  if (rightGrip) rightGrip.style.left = `${pageWidthPx - rightMarginPx - rightIndentPx - 5}px`;
  syncRulerTabStopsDisplay(rulerEl, pageEl, leftMarginPx, pageWidthPx, rightMarginPx, () => {});
}

function createRulerGripsBundle(): RulerGripsBundle {
  return {
    leftMarginGrip: createRulerGripBtn("grip-left-margin", t("writer.ruler.leftMarginTip")),
    rightMarginGrip: createRulerGripBtn("grip-right-margin", t("writer.ruler.rightMarginTip")),
    firstIndentGrip: createRulerGripBtn("grip-first-indent", t("writer.ruler.firstIndentTip")),
    leftIndentGrip: createRulerGripBtn("grip-left-indent", t("writer.ruler.leftIndentTip")),
    rightIndentGrip: createRulerGripBtn("grip-right-indent", t("writer.ruler.rightIndentTip"))
  };
}

export function buildHorzRulerView(
  pageWidthPx: number,
  onApplyMarginsToPage: () => void
): HTMLElement {
  const rulerEl = Object.assign(document.createElement("div"), {
    className: "writer-ruler wo-horz-ruler",
    id: "wo-writer-ruler"
  });
  rulerEl.style.width = `${pageWidthPx}px`;
  const leftGray = Object.assign(document.createElement("div"), { className: "wo-ruler-margin-shade left" });
  const rightGray = Object.assign(document.createElement("div"), { className: "wo-ruler-margin-shade right" });
  const grips = createRulerGripsBundle();
  const syncRulerPositions = (): void => {
    leftGray.style.width = `${leftMarginPx}px`;
    rightGray.style.width = `${rightMarginPx}px`;
    grips.leftMarginGrip.style.left = `${leftMarginPx - 5}px`;
    grips.rightMarginGrip.style.left = `${pageWidthPx - rightMarginPx - 5}px`;
    grips.firstIndentGrip.style.left = `${leftMarginPx + leftIndentPx + firstLineIndentPx - 5}px`;
    grips.leftIndentGrip.style.left = `${leftMarginPx + leftIndentPx - 5}px`;
    grips.rightIndentGrip.style.left = `${pageWidthPx - rightMarginPx - rightIndentPx - 5}px`;
  };
  syncRulerPositions();
  bindRulerMarginSliders(rulerEl, pageWidthPx, grips, syncRulerPositions, onApplyMarginsToPage);
  bindRulerParagraphIndentSliders(rulerEl, grips, syncRulerPositions, onApplyMarginsToPage);
  setupRulerTabsClickAndDblClick(rulerEl, pageWidthPx, onApplyMarginsToPage);
  rulerEl.append(
    createTabStopAlignSelectorBox(), leftGray, rightGray, createRulerTicksTrack(pageWidthPx),
    grips.leftMarginGrip, grips.rightMarginGrip, grips.firstIndentGrip, grips.leftIndentGrip, grips.rightIndentGrip
  );
  const activePageEl = document.getElementById("wo-writer-active-page");
  if (activePageEl) syncRulerTabStopsDisplay(rulerEl, activePageEl, leftMarginPx, pageWidthPx, rightMarginPx, onApplyMarginsToPage);
  return rulerEl;
}

interface OverlayPageSectionMeta {
  sectionIdx: number;
  isSectionFirst: boolean;
  variant: HeaderFooterVariant;
}

function computeOverlayPagesSectionMeta(
  pageEl: HTMLElement,
  singlePageHeightPx: number,
  totalPages: number
): OverlayPageSectionMeta[] {
  const breakEls = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-page-break], [data-wo-section-break]"));
  const hasRealOffsets = breakEls.some((el) => el.offsetTop > 0);
  const secStartByPage = new Map<number, number>([[0, 0]]);
  let curPage = 0;
  let curSec = 0;
  for (const brkEl of breakEls) {
    const isSec = brkEl.hasAttribute("data-wo-section-break");
    const isCont = isSec && brkEl.getAttribute("data-wo-section-break") === "continuous";
    if (hasRealOffsets && singlePageHeightPx > 0) {
      const hostPage = Math.min(totalPages - 1, Math.max(0, Math.floor(brkEl.offsetTop / singlePageHeightPx)));
      curPage = isCont ? hostPage : Math.min(totalPages - 1, hostPage + 1);
    } else if (!isCont) {
      curPage += 1;
    }
    if (isSec) {
      curSec += 1;
      secStartByPage.set(Math.min(Math.max(curPage, 0), Math.max(totalPages - 1, curPage)), curSec);
    }
  }
  let activeSec = 0;
  return Array.from({ length: totalPages }, (_unused, pageIdx) => {
    const startedSec = secStartByPage.get(pageIdx);
    const isSectionFirst = startedSec !== undefined;
    if (startedSec !== undefined) activeSec = startedSec;
    return {
      sectionIdx: activeSec,
      isSectionFirst,
      variant: resolvePageHeaderFooterVariant(pageIdx + 1, isSectionFirst)
    };
  });
}

function formatZoneResolvedText(
  zoneKind: "header" | "footer",
  totalPages: number,
  pageNum: number,
  sectionIdx = 0,
  variant: HeaderFooterVariant = "default"
): string {
  const template = resolveSectionHeaderFooterText(zoneKind, sectionIdx, variant);
  const effectiveNumbering = variant === "first" ? { ...pageNumbering, isFirstPageShown: true } : pageNumbering;
  return resolveZoneTemplateForPage(template, pageNum - 1, totalPages, effectiveNumbering);
}

function buildPageNumberFrameEl(leftPx: number, pageTopPx: number, pageHeightPx: number, widthPx: number, pageNumber: number): HTMLElement | null {
  if (!pageNumberFrame) return null;
  const text = resolveFrameTextForPage(pageNumber - 1, pageNumbering);
  if (!text) return null;
  const frameEl = document.createElement("div");
  frameEl.className = PAGE_NUMBER_FRAME_CLASS;
  frameEl.dataset.woHfZone = pageNumberFrame.zone;
  frameEl.textContent = text;
  const topPx = pageNumberFrame.zone === "header" ? pageTopPx + HEADER_FRAME_TOP_OFFSET_PX : pageTopPx + pageHeightPx - FOOTER_FRAME_BOTTOM_OFFSET_PX;
  frameEl.style.cssText = `position:absolute;left:${leftPx + leftMarginPx}px;top:${topPx}px;width:${Math.max(160, widthPx - leftMarginPx - rightMarginPx)}px;text-align:${resolveAlignForPage(pageNumberFrame.align, pageNumber)};font-size:9pt;pointer-events:none;`;
  return frameEl;
}

function appendSinglePageCropMarks(
  layerEl: HTMLElement,
  pageLeftPx: number,
  pageTopPx: number,
  pageWidthPx: number,
  pageHeightPx: number
): void {
  const specs: Array<{ cls: string; leftVal: number; topVal: number }> = [
    { cls: "crop-tl", leftVal: pageLeftPx + leftMarginPx - CROP_MARK_SIZE_PX, topVal: pageTopPx + topMarginPx - CROP_MARK_SIZE_PX },
    { cls: "crop-tr", leftVal: pageLeftPx + pageWidthPx - rightMarginPx, topVal: pageTopPx + topMarginPx - CROP_MARK_SIZE_PX },
    { cls: "crop-bl", leftVal: pageLeftPx + leftMarginPx - CROP_MARK_SIZE_PX, topVal: pageTopPx + pageHeightPx - bottomMarginPx },
    { cls: "crop-br", leftVal: pageLeftPx + pageWidthPx - rightMarginPx, topVal: pageTopPx + pageHeightPx - bottomMarginPx }
  ];
  for (const itemSpec of specs) {
    const markEl = document.createElement("div");
    markEl.className = `wo-crop-mark ${itemSpec.cls}`;
    markEl.style.left = `${itemSpec.leftVal}px`;
    markEl.style.top = `${itemSpec.topVal}px`;
    layerEl.appendChild(markEl);
  }
}

export function renderMultiPageGapAndHeaderFooterOverlay(
  pageEl: HTMLElement,
  singlePageHeightPx: number,
  onEnterOrExitHeaderFooter: (isEntering: boolean) => void
): void {
  const hostEl = pageEl.parentElement;
  if (!hostEl) return;
  hostEl.querySelectorAll(`.${PAGE_GAP_LAYER_CLASS}`).forEach((el) => el.remove());

  const breakPageEstimate = 1 + pageEl.querySelectorAll("[data-wo-page-break], [data-wo-section-break]:not([data-wo-section-break='continuous'])").length;
  const heightPages = singlePageHeightPx > 0 ? Math.ceil((pageEl.scrollHeight - 4) / singlePageHeightPx) : 1;
  const totalPages = Math.max(1, heightPages, breakPageEstimate);
  const pageMetas = computeOverlayPagesSectionMeta(pageEl, singlePageHeightPx, totalPages);
  const layer = document.createElement("div");
  layer.className = PAGE_GAP_LAYER_CLASS;
  layer.dataset.woFindIgnore = "1";
  const pageLeftOffset = pageEl.offsetLeft;
  const pageWidthPx = pageEl.offsetWidth;

  for (let i = 0; i < totalPages; i += 1) {
    const curPageTop = pageEl.offsetTop + i * singlePageHeightPx;
    const meta = pageMetas[i] ?? { sectionIdx: 0, isSectionFirst: i === 0, variant: "default" as const };
    appendSinglePageCropMarks(layer, pageLeftOffset, curPageTop, pageWidthPx, singlePageHeightPx);
    const headerBand = buildHeaderOrFooterBand("header", pageLeftOffset, curPageTop + 18, pageWidthPx, totalPages, i + 1, meta, onEnterOrExitHeaderFooter);
    const footerBand = buildHeaderOrFooterBand("footer", pageLeftOffset, curPageTop + singlePageHeightPx - 44, pageWidthPx, totalPages, i + 1, meta, onEnterOrExitHeaderFooter);
    layer.append(headerBand, footerBand);
    const frameEl = buildPageNumberFrameEl(pageLeftOffset, curPageTop, singlePageHeightPx, pageWidthPx, i + 1);
    if (frameEl) layer.appendChild(frameEl);
    if (i > 0) {
      const gapStrip = Object.assign(document.createElement("div"), { className: "wo-physical-page-gap" });
      gapStrip.style.cssText = `top:${curPageTop - 10}px;left:${pageLeftOffset}px;width:${pageWidthPx}px;`;
      const gapBadge = Object.assign(document.createElement("span"), { className: "wo-page-gap-badge", textContent: t("writer.headerFooter.pageGapBadge", { prev: i, next: i + 1, total: totalPages }) });
      gapStrip.appendChild(gapBadge);
      layer.appendChild(gapStrip);
    }
  }
  hostEl.appendChild(layer);
}

function bindOverlayBandEvents(
  band: HTMLElement,
  zoneKind: "header" | "footer",
  totalPages: number,
  meta: OverlayPageSectionMeta,
  onToggleSeek: (isEntering: boolean) => void
): void {
  band.addEventListener("dblclick", (ev) => {
    ev.stopPropagation();
    if (isWriterStructureLockedByPolicy()) return;
    isHeaderFooterSeekActive = true;
    onToggleSeek(true);
  });
  band.addEventListener("input", () => {
    if (isWriterStructureLockedByPolicy()) return;
    setHeaderFooterText(zoneKind, band.textContent ?? "", meta.variant, meta.sectionIdx);
    const siblingBands = band.parentElement?.querySelectorAll<HTMLElement>(`.wo-hf-band[data-wo-hf-zone="${zoneKind}"]`) ?? [];
    siblingBands.forEach((otherBand, pageIdx) => {
      if (otherBand === band) return;
      const otherSec = Number.parseInt(otherBand.dataset.sectionIndex ?? "0", 10) || 0;
      const rawVar = otherBand.dataset.hfVariant;
      const otherVar: HeaderFooterVariant = rawVar === "first" || rawVar === "even" ? rawVar : "default";
      const otherPage = Number.parseInt(otherBand.dataset.pageNumber ?? String(pageIdx + 1), 10) || (pageIdx + 1);
      otherBand.textContent = formatZoneResolvedText(zoneKind, totalPages, otherPage, otherSec, otherVar);
    });
    headerFooterBandMutateListener?.();
  });
}

function buildHeaderOrFooterBand(
  zoneKind: "header" | "footer",
  leftPx: number,
  topPx: number,
  widthPx: number,
  totalPages: number,
  pageNumber: number,
  meta: OverlayPageSectionMeta,
  onToggleSeek: (isEntering: boolean) => void
): HTMLElement {
  const isHeader = zoneKind === "header";
  const band = document.createElement("div");
  if (pageNumber === 1) {
    band.id = isHeader ? "wo-seek-header-band" : "wo-seek-footer-band";
  }
  Object.assign(band.dataset, {
    woHfZone: zoneKind,
    sectionIndex: String(meta.sectionIdx),
    hfVariant: meta.variant,
    pageNumber: String(pageNumber)
  });
  band.className = isHeaderFooterSeekActive ? "wo-hf-band seek-active" : "wo-hf-band";
  band.style.left = `${leftPx + leftMarginPx}px`;
  band.style.top = `${topPx}px`;
  band.style.width = `${Math.max(160, widthPx - leftMarginPx - rightMarginPx)}px`;
  const resolvedText = formatZoneResolvedText(zoneKind, totalPages, pageNumber, meta.sectionIdx, meta.variant);
  if (isHeader && hasHeaderBottomRule && (Boolean(resolvedText) || isHeaderFooterSeekActive)) {
    band.style.borderBottom = "1px solid #cbd5e1";
  }
  band.contentEditable = isHeaderFooterSeekActive ? "true" : "false";
  band.textContent = resolvedText;
  bindOverlayBandEvents(band, zoneKind, totalPages, meta, onToggleSeek);
  return band;
}

export function setHeaderFooterSeekMode(
  pageEl: HTMLElement,
  shouldActivate: boolean,
  singlePageHeightPx: number,
  onContextSwitch: (isActive: boolean) => void
): void {
  isHeaderFooterSeekActive = shouldActivate;
  pageEl.style.opacity = shouldActivate ? "0.52" : "1";
  renderMultiPageGapAndHeaderFooterOverlay(pageEl, singlePageHeightPx, (enter) =>
    setHeaderFooterSeekMode(pageEl, enter, singlePageHeightPx, onContextSwitch)
  );
  onContextSwitch(shouldActivate);
  if (shouldActivate) {
    document.getElementById("wo-seek-header-band")?.focus();
  }
}

function readFocusedOverlayHfTarget(): { zone: "header" | "footer"; sectionIdx: number; variant: HeaderFooterVariant } {
  const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  const bandEl = activeEl?.closest?.(".wo-hf-band") as HTMLElement | null;
  if (!bandEl) return { zone: "header", sectionIdx: 0, variant: "default" };
  const zone = bandEl.dataset.woHfZone === "footer" ? "footer" : "header";
  const sectionIdx = Number.parseInt(bandEl.dataset.sectionIndex ?? "0", 10) || 0;
  const rawVar = bandEl.dataset.hfVariant;
  const variant: HeaderFooterVariant = rawVar === "first" || rawVar === "even" ? rawVar : "default";
  return { zone, sectionIdx, variant };
}

export function applyUiHeaderFooterCommand(
  pageEl: HTMLElement,
  normCmd: string,
  singlePageHeightPx: number,
  onContextSwitch: (isActive: boolean) => void
): boolean {
  if (normCmd === "closeheaderandfooter") {
    setHeaderFooterSeekMode(pageEl, false, singlePageHeightPx, onContextSwitch);
    return true;
  }
  if (normCmd === "insertheader" || normCmd === "insertfooter") {
    setHeaderFooterSeekMode(pageEl, true, singlePageHeightPx, onContextSwitch);
    document.getElementById(normCmd === "insertfooter" ? "wo-seek-footer-band" : "wo-seek-header-band")?.focus();
    return true;
  }
  if (normCmd === "switchbetweenheaderandfooter") {
    const nextId = document.activeElement?.id === "wo-seek-header-band" ? "wo-seek-footer-band" : "wo-seek-header-band";
    document.getElementById(nextId)?.focus();
    return true;
  }
  if (normCmd.includes("insertpagenumbers") || normCmd === "pagenumber") {
    const target = readFocusedOverlayHfTarget();
    setHeaderFooterText("footer", t("writer.headerFooter.defaultFooterTemplate"), target.variant, target.sectionIdx);
    setHeaderFooterSeekMode(pageEl, true, singlePageHeightPx, onContextSwitch);
    document.getElementById("wo-seek-footer-band")?.focus();
    return true;
  }
  if (normCmd === "headerline") {
    hasHeaderBottomRule = !hasHeaderBottomRule;
    setHeaderFooterSeekMode(pageEl, isHeaderFooterSeekActive, singlePageHeightPx, onContextSwitch);
    return true;
  }
  if (normCmd === "insertdatetime" && isHeaderFooterSeekActive) {
    const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
    const target = readFocusedOverlayHfTarget();
    const curText = resolveSectionHeaderFooterText(target.zone, target.sectionIdx, target.variant);
    const dateStr = new Date().toLocaleDateString(localeTag);
    setHeaderFooterText(target.zone, curText.trim() ? `${curText.trim()} · ${dateStr}` : dateStr, target.variant, target.sectionIdx);
    setHeaderFooterSeekMode(pageEl, true, singlePageHeightPx, onContextSwitch);
    return true;
  }
  return false;
}
