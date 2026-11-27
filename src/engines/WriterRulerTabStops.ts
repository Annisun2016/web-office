import { isWriterStructureLockedByPolicy } from "../docspace/editorWatermarkAndGuards";
import { t } from "../i18n";
import type { TypoTabStop } from "./typo";
import { getActiveBlockWithoutFocusSteal } from "./WriterSelectionEngine";
import { openWriterTabsDialog } from "./WriterTabsDialog";

export type TabStopAlign = NonNullable<TypoTabStop["align"]>;

const TWIPS_PER_PIXEL_96DPI = 15;
const TWIPS_PER_CHAR = 210;
const DRAG_OFF_VERTICAL_THRESHOLD_PX = 24;
const TAB_CLICK_COLLISION_PX = 5;
const GUIDE_LINE_ID = "wo-horz-ruler-guideline";

const ALIGN_CYCLE_ORDER: readonly TabStopAlign[] = ["left", "center", "right", "decimal"];

let activeTabStopAlign: TabStopAlign = "left";

export function getRulerActiveTabStopAlign(): TabStopAlign {
  return activeTabStopAlign;
}

export function setRulerActiveTabStopAlign(align: TabStopAlign): void {
  activeTabStopAlign = align;
}

export function cycleRulerTabStopAlign(): TabStopAlign {
  const currentIndex = ALIGN_CYCLE_ORDER.indexOf(activeTabStopAlign);
  const nextIndex = (currentIndex + 1) % ALIGN_CYCLE_ORDER.length;
  activeTabStopAlign = ALIGN_CYCLE_ORDER[nextIndex] ?? "left";
  return activeTabStopAlign;
}

export function parseParagraphTabStops(blockEl: HTMLElement | null | undefined): TypoTabStop[] {
  if (!blockEl) return [];
  const rawData = blockEl.dataset.woTabStops;
  if (!rawData) return [];
  try {
    const parsed = JSON.parse(rawData) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is TypoTabStop => typeof item === "object" && item !== null && typeof (item as TypoTabStop).posTw === "number")
      .map((item) => ({
        posTw: Math.round(item.posTw),
        align: item.align ?? "left",
        leader: item.leader ?? "none"
      }))
      .sort((first, second) => first.posTw - second.posTw);
  } catch (parseError) {
    console.warn("解析段落制表位数据失败:", parseError);
    return [];
  }
}

export function serializeParagraphTabStops(stops: TypoTabStop[]): string {
  const sanitized = stops
    .slice()
    .sort((first, second) => first.posTw - second.posTw)
    .map((stop) => ({
      posTw: Math.round(stop.posTw),
      align: stop.align ?? "left",
      leader: stop.leader ?? "none"
    }));
  return JSON.stringify(sanitized);
}

export function saveTabStopsToParagraph(blockEl: HTMLElement, stops: TypoTabStop[]): void {
  if (stops.length === 0) {
    delete blockEl.dataset.woTabStops;
  } else {
    blockEl.dataset.woTabStops = serializeParagraphTabStops(stops);
  }
}

export function addTabStopToParagraph(blockEl: HTMLElement, newStop: TypoTabStop): TypoTabStop[] {
  const existingStops = parseParagraphTabStops(blockEl);
  const filtered = existingStops.filter((item) => Math.abs(item.posTw - newStop.posTw) > 20);
  filtered.push(newStop);
  filtered.sort((first, second) => first.posTw - second.posTw);
  saveTabStopsToParagraph(blockEl, filtered);
  return filtered;
}

export function removeTabStopFromParagraph(
  blockEl: HTMLElement,
  targetPosTw: number,
  toleranceTw: number = 40
): TypoTabStop[] {
  const existingStops = parseParagraphTabStops(blockEl);
  const filtered = existingStops.filter((item) => Math.abs(item.posTw - targetPosTw) > toleranceTw);
  saveTabStopsToParagraph(blockEl, filtered);
  return filtered;
}

export function updateTabStopInParagraph(
  blockEl: HTMLElement,
  oldPosTw: number,
  newPosTw: number
): TypoTabStop[] {
  const existingStops = parseParagraphTabStops(blockEl);
  const targetIndex = existingStops.findIndex((item) => Math.abs(item.posTw - oldPosTw) <= 40);
  if (targetIndex >= 0 && existingStops[targetIndex]) {
    existingStops[targetIndex].posTw = Math.round(newPosTw);
    existingStops.sort((first, second) => first.posTw - second.posTw);
    saveTabStopsToParagraph(blockEl, existingStops);
  }
  return existingStops;
}

function getAlignDisplayLabel(align: TabStopAlign): string {
  switch (align) {
    case "center":
      return t("writer.tabsDialog.alignCenter");
    case "right":
      return t("writer.tabsDialog.alignRight");
    case "decimal":
      return t("writer.tabsDialog.alignDecimal");
    default:
      return t("writer.tabsDialog.alignLeft");
  }
}

export function createRulerTabStopElement(stop: TypoTabStop, leftPx: number): HTMLElement {
  const markerEl = document.createElement("div");
  markerEl.className = `wo-ruler-tab-stop wo-tab-align-${stop.align ?? "left"}`;
  markerEl.dataset.posTw = String(stop.posTw);
  markerEl.dataset.align = stop.align ?? "left";
  markerEl.style.left = `${leftPx}px`;

  const charDistance = Number((stop.posTw / TWIPS_PER_CHAR).toFixed(1));
  const alignLabel = getAlignDisplayLabel(stop.align ?? "left");
  markerEl.title = t("writer.miscUi.rulerTabStopTip", { align: alignLabel, chars: charDistance, twips: stop.posTw });
  return markerEl;
}

function ensureRulerGuideLine(rulerEl: HTMLElement, initialLeftPx: number): HTMLElement {
  let guideLine = document.getElementById(GUIDE_LINE_ID);
  if (!guideLine) {
    guideLine = document.createElement("div");
    guideLine.id = GUIDE_LINE_ID;
    guideLine.className = "wo-ruler-guide-line";
    rulerEl.parentElement?.appendChild(guideLine);
  }
  guideLine.style.display = "block";
  guideLine.style.left = `${initialLeftPx}px`;
  return guideLine;
}

export function removeRulerGuideLine(): void {
  if (typeof document === "undefined") return;
  document.getElementById(GUIDE_LINE_ID)?.remove();
}

interface DragTabStopParams {
  markerEl: HTMLElement;
  rulerEl: HTMLElement;
  pageEl: HTMLElement;
  leftMarginPx: number;
  pageWidthPx: number;
  rightMarginPx: number;
  onApply: () => void;
}

function resolveTargetParagraphBlock(pageEl: HTMLElement): HTMLElement | null {
  const activeBlock = getActiveBlockWithoutFocusSteal(pageEl);
  if (activeBlock) return activeBlock;
  return (
    pageEl.querySelector<HTMLElement>(".wo-paragraph, p, [data-wo-paragraph]") ??
    (pageEl.firstElementChild as HTMLElement | null)
  );
}

function finishTabStopDragCommit(
  params: DragTabStopParams,
  initialPosTw: number,
  currentLeftPx: number,
  isDragOff: boolean
): void {
  const { markerEl, pageEl, leftMarginPx, onApply } = params;
  removeRulerGuideLine();
  markerEl.style.opacity = "1.0";
  const activeBlock = resolveTargetParagraphBlock(pageEl);
  if (!activeBlock) return;
  if (isDragOff) {
    removeTabStopFromParagraph(activeBlock, initialPosTw);
    markerEl.remove();
    onApply();
    return;
  }
  const newPosTw = Math.round((currentLeftPx - leftMarginPx) * TWIPS_PER_PIXEL_96DPI);
  updateTabStopInParagraph(activeBlock, initialPosTw, newPosTw);
  markerEl.dataset.posTw = String(newPosTw);
  onApply();
}

export function bindTabStopMarkerDrag(params: DragTabStopParams): void {
  const { markerEl, rulerEl, pageEl, leftMarginPx, pageWidthPx, rightMarginPx, onApply } = params;
  markerEl.addEventListener("mousedown", (downEvent: MouseEvent) => {
    if (isWriterStructureLockedByPolicy()) return;
    downEvent.stopPropagation();
    downEvent.preventDefault();
    const initialPosTw = Number.parseInt(markerEl.dataset.posTw ?? "0", 10);
    const minLeftPx = leftMarginPx;
    const maxLeftPx = pageWidthPx - rightMarginPx;
    let currentLeftPx = Number.parseFloat(markerEl.style.left) || minLeftPx;
    let isDragOff = false;
    const guideLine = ensureRulerGuideLine(rulerEl, currentLeftPx);

    const onMouseMove = (moveEvent: MouseEvent): void => {
      const curRect = rulerEl.getBoundingClientRect();
      const clientW = rulerEl.clientWidth || Number.parseFloat(rulerEl.style.width) || 1;
      const scaleX = curRect.width > 0 && clientW > 0 ? curRect.width / clientW : 1;
      currentLeftPx = Math.max(minLeftPx, Math.min(maxLeftPx, Math.round((moveEvent.clientX - curRect.left) / scaleX)));
      markerEl.style.left = `${currentLeftPx}px`;
      guideLine.style.left = `${currentLeftPx}px`;
      isDragOff = moveEvent.clientY - curRect.bottom > DRAG_OFF_VERTICAL_THRESHOLD_PX;
      markerEl.style.opacity = isDragOff ? "0.3" : "1.0";
      guideLine.style.display = isDragOff ? "none" : "block";
    };
    const onMouseUp = (): void => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (isWriterStructureLockedByPolicy()) {
        removeRulerGuideLine();
        markerEl.style.opacity = "1.0";
        return;
      }
      finishTabStopDragCommit(params, initialPosTw, currentLeftPx, isDragOff);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  });

  markerEl.addEventListener("dblclick", (dblEvent: MouseEvent) => {
    if (isWriterStructureLockedByPolicy()) return;
    dblEvent.stopPropagation();
    openWriterTabsDialog(pageEl, onApply);
  });
}

export function handleRulerClickAddTabStop(
  clickX: number,
  rulerEl: HTMLElement,
  pageEl: HTMLElement,
  leftMarginPx: number,
  pageWidthPx: number,
  rightMarginPx: number,
  onApply: () => void
): boolean {
  if (isWriterStructureLockedByPolicy()) return false;
  const minLeftPx = leftMarginPx;
  const maxLeftPx = pageWidthPx - rightMarginPx;
  if (clickX <= minLeftPx || clickX >= maxLeftPx) {
    return false;
  }

  const existingMarkers = rulerEl.querySelectorAll<HTMLElement>(".wo-ruler-tab-stop");
  for (const marker of Array.from(existingMarkers)) {
    const markerLeft = Number.parseFloat(marker.style.left);
    if (Math.abs(markerLeft - clickX) < TAB_CLICK_COLLISION_PX) {
      return false;
    }
  }

  const activeBlock = resolveTargetParagraphBlock(pageEl);
  if (!activeBlock) return false;

  const newPosTw = Math.round((clickX - leftMarginPx) * TWIPS_PER_PIXEL_96DPI);
  const newStop: TypoTabStop = {
    posTw: newPosTw,
    align: activeTabStopAlign,
    leader: "none"
  };

  addTabStopToParagraph(activeBlock, newStop);

  const markerEl = createRulerTabStopElement(newStop, clickX);
  rulerEl.appendChild(markerEl);
  bindTabStopMarkerDrag({
    markerEl,
    rulerEl,
    pageEl,
    leftMarginPx,
    pageWidthPx,
    rightMarginPx,
    onApply
  });

  onApply();
  return true;
}

export function syncRulerTabStopsDisplay(
  rulerEl: HTMLElement,
  pageEl: HTMLElement,
  leftMarginPx: number,
  pageWidthPx: number,
  rightMarginPx: number,
  onApply: () => void
): void {
  rulerEl.querySelectorAll(".wo-ruler-tab-stop").forEach((el) => el.remove());

  const activeBlock = resolveTargetParagraphBlock(pageEl);
  if (!activeBlock) return;

  const stops = parseParagraphTabStops(activeBlock);
  for (const stop of stops) {
    const markerLeftPx = Math.round(leftMarginPx + stop.posTw / TWIPS_PER_PIXEL_96DPI);
    if (markerLeftPx < leftMarginPx || markerLeftPx > pageWidthPx - rightMarginPx) {
      continue;
    }
    const markerEl = createRulerTabStopElement(stop, markerLeftPx);
    rulerEl.appendChild(markerEl);
    bindTabStopMarkerDrag({
      markerEl,
      rulerEl,
      pageEl,
      leftMarginPx,
      pageWidthPx,
      rightMarginPx,
      onApply
    });
  }
}
