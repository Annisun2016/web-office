import { isWriterStructureLockedByPolicy } from "../docspace/editorWatermarkAndGuards";
import { cssPxToTwips, twipsToCssPx } from "./typo/TypoUnits";

/**
 * 页面视图左侧垂直标尺：与当前激活物理纸张同步对齐，支持显示厘米刻度及上下页边距拖拽调整。
 */

const VERT_RULER_WIDTH_PX = 20;
const VERT_RULER_GAP_PX = 10;
const PX_PER_CM = 37.795;
const MIN_MARGIN_TW = 480;
const MAX_MARGIN_TW = 3300;
const VERT_GUIDE_CLASS = "wo-vert-ruler-guide";

export interface VerticalRulerGeometry {
  pageTopPx: number;
  pageHeightTw: number;
  marginTopTw: number;
  marginBottomTw: number;
  isHidden: boolean;
}

export interface WriterVerticalRulerHandle {
  readonly element: HTMLDivElement;
  update(geo: VerticalRulerGeometry): void;
}

function appendCentimeterTicks(rulerEl: HTMLElement, pageHeightPx: number, topMarginPx: number): void {
  const maxStep = Math.floor(pageHeightPx / PX_PER_CM);
  for (let cm = 1; cm <= maxStep; cm += 1) {
    const posY = Math.round(cm * PX_PER_CM);
    if (posY >= pageHeightPx - 6) break;
    const isEven = cm % 2 === 0;
    const tick = document.createElement("div");
    tick.style.cssText = `position:absolute;right:0;top:${posY}px;width:${isEven ? 7 : 4}px;border-top:1px solid var(--text-muted, #94a3b8);pointer-events:none;`;
    rulerEl.appendChild(tick);
    if (isEven) {
      const labelNum = Math.abs(Math.round((posY - topMarginPx) / PX_PER_CM));
      const lbl = document.createElement("span");
      lbl.textContent = String(labelNum);
      lbl.style.cssText = `position:absolute;left:2px;top:${posY - 5}px;font-size:9px;line-height:1;color:var(--text-secondary, #64748b);pointer-events:none;user-select:none;`;
      rulerEl.appendChild(lbl);
    }
  }
}

function bindMarginHandleDrag(
  gripEl: HTMLElement,
  rulerEl: HTMLElement,
  hostEl: HTMLElement,
  isTopHandle: boolean,
  getGeo: () => VerticalRulerGeometry,
  onCommit: (topTw: number, bottomTw: number) => void
): void {
  gripEl.addEventListener("mousedown", (downEv) => {
    if (isWriterStructureLockedByPolicy()) return;
    downEv.preventDefault();
    downEv.stopPropagation();
    const startGeo = getGeo();
    let pendingTw = isTopHandle ? startGeo.marginTopTw : startGeo.marginBottomTw;
    const guide = document.createElement("div");
    guide.className = VERT_GUIDE_CLASS;
    guide.style.cssText = `position:absolute;left:0;right:0;height:0;border-top:1px dashed #3662ec;z-index:40;pointer-events:none;`;
    hostEl.appendChild(guide);

    const onMove = (moveEv: MouseEvent): void => {
      const rect = rulerEl.getBoundingClientRect();
      const scale = rect.height > 0 ? twipsToCssPx(startGeo.pageHeightTw) / rect.height : 1;
      const relYPx = (moveEv.clientY - rect.top) * scale;
      const rawTw = isTopHandle ? cssPxToTwips(relYPx) : startGeo.pageHeightTw - cssPxToTwips(relYPx);
      pendingTw = Math.max(MIN_MARGIN_TW, Math.min(MAX_MARGIN_TW, Math.round(rawTw)));
      const lineY = isTopHandle
        ? startGeo.pageTopPx + twipsToCssPx(pendingTw)
        : startGeo.pageTopPx + twipsToCssPx(startGeo.pageHeightTw - pendingTw);
      guide.style.top = `${lineY}px`;
    };
    const onUp = (): void => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      guide.remove();
      onCommit(isTopHandle ? pendingTw : startGeo.marginTopTw, isTopHandle ? startGeo.marginBottomTw : pendingTw);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

export function createWriterVerticalRuler(
  hostEl: HTMLElement,
  onCommitMarginsTwips: (topTw: number, bottomTw: number) => void
): WriterVerticalRulerHandle {
  const rulerEl = document.createElement("div");
  rulerEl.id = "wo-writer-vert-ruler";
  rulerEl.className = "wo-typo-vert-ruler";
  let currentGeo: VerticalRulerGeometry = {
    pageTopPx: 0,
    pageHeightTw: 16838,
    marginTopTw: 1440,
    marginBottomTw: 1440,
    isHidden: false
  };

  const update = (geo: VerticalRulerGeometry): void => {
    currentGeo = geo;
    if (geo.isHidden) {
      rulerEl.style.display = "none";
      return;
    }
    const heightPx = twipsToCssPx(geo.pageHeightTw);
    const topMarPx = twipsToCssPx(geo.marginTopTw);
    const botMarPx = twipsToCssPx(geo.marginBottomTw);
    rulerEl.style.cssText = `position:absolute;left:${-(VERT_RULER_WIDTH_PX + VERT_RULER_GAP_PX)}px;top:${geo.pageTopPx}px;width:${VERT_RULER_WIDTH_PX}px;height:${heightPx}px;background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);color:var(--text-secondary, #64748b);border-radius:3px;box-sizing:border-box;overflow:hidden;z-index:15;user-select:none;`;
    rulerEl.innerHTML = "";
    const topBand = document.createElement("div");
    topBand.className = "wo-vert-ruler-band";
    topBand.style.cssText = `position:absolute;left:0;right:0;top:0;height:${topMarPx}px;background:var(--shell-bg, #e2e8f0);`;
    const botBand = document.createElement("div");
    botBand.className = "wo-vert-ruler-band";
    botBand.style.cssText = `position:absolute;left:0;right:0;bottom:0;height:${botMarPx}px;background:var(--shell-bg, #e2e8f0);`;
    const topGrip = document.createElement("div");
    topGrip.className = "wo-vert-ruler-grip is-top";
    topGrip.style.cssText = `position:absolute;left:0;right:0;top:${topMarPx - 3}px;height:6px;cursor:ns-resize;background:rgba(54,98,236,0.28);`;
    const botGrip = document.createElement("div");
    botGrip.className = "wo-vert-ruler-grip is-bottom";
    botGrip.style.cssText = `position:absolute;left:0;right:0;top:${heightPx - botMarPx - 3}px;height:6px;cursor:ns-resize;background:rgba(54,98,236,0.28);`;
    rulerEl.append(topBand, botBand, topGrip, botGrip);
    appendCentimeterTicks(rulerEl, heightPx, topMarPx);
    bindMarginHandleDrag(topGrip, rulerEl, hostEl, true, () => currentGeo, onCommitMarginsTwips);
    bindMarginHandleDrag(botGrip, rulerEl, hostEl, false, () => currentGeo, onCommitMarginsTwips);
  };

  return { element: rulerEl, update };
}
