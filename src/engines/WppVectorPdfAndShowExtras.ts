import { isEnglishLocale } from "../i18n";
import {
  assembleBinaryPdf14Document,
  encodeImageDataUrlToPdfXObject,
  type BinaryPdfObjectSpec
} from "./PdfAcroFormAndImageXObjectCodec";
import type { WppSlideData, WppStageLayer } from "./WppPresentationCanvas";
import {
  buildWppShapeVectorPdfOps,
  formatRichParagraphBulletPrefix,
  parseWppTableMergeRange,
  resolveEffectiveRichParagraphsForText,
  type WppRichParagraph
} from "./WppTableAndShapePresetsCodec";

export type WppTransitionType = "none" | "fade" | "push" | "wipe" | "split" | "zoom" | "cube" | "morph";
export type WppPresenterPointerMode = "arrow" | "laser" | "highlighter";

export const WPP_TRANSITION_STYLE_ID = "wo-wpp-transition-keyframes";
export const DEFAULT_WPP_TRANSITION_SEC = 0.6;
export const WPP_SIX_TRANSITIONS: readonly Exclude<WppTransitionType, "none" | "morph">[] = [
  "fade",
  "push",
  "wipe",
  "split",
  "zoom",
  "cube"
];

const FALLBACK_INK_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const TRANSITION_KEYFRAME_MAP: Readonly<Record<Exclude<WppTransitionType, "none">, string>> = {
  fade: "woWppKfFade",
  push: "woWppKfPush",
  wipe: "woWppKfWipe",
  split: "woWppKfSplit",
  zoom: "woWppKfZoom",
  cube: "woWppKfCube",
  morph: "woWppKfMorph"
};

interface PdfSlideDims {
  pageW: number;
  pageH: number;
  scaleX: number;
  scaleY: number;
}

export function clampWppTransitionDurationSec(rawSec?: number): number {
  if (rawSec === undefined || !Number.isFinite(rawSec) || rawSec <= 0) {
    return DEFAULT_WPP_TRANSITION_SEC;
  }
  return Math.max(0.15, Math.min(10, Math.round(rawSec * 100) / 100));
}

export function buildWppTransitionKeyframesCss(): string {
  return [
    "@keyframes woWppKfFade{0%{opacity:0;}100%{opacity:1;}}",
    "@keyframes woWppKfPush{0%{opacity:0.45;transform:translate3d(100%,0,0);}100%{opacity:1;transform:translate3d(0,0,0);}}",
    "@keyframes woWppKfWipe{0%{clip-path:inset(0 100% 0 0);}100%{clip-path:inset(0 0 0 0);}}",
    "@keyframes woWppKfSplit{0%{clip-path:inset(0 50% 0 50%);opacity:0.55;}100%{clip-path:inset(0 0 0 0);opacity:1;}}",
    "@keyframes woWppKfZoom{0%{opacity:0;transform:scale3d(0.72,0.72,1);}100%{opacity:1;transform:scale3d(1,1,1);}}",
    "@keyframes woWppKfCube{0%{opacity:0.35;transform:perspective(1200px) rotateY(-75deg) translateZ(72px);transform-origin:right center;}100%{opacity:1;transform:perspective(1200px) rotateY(0deg) translateZ(0);transform-origin:right center;}}",
    "@keyframes woWppKfMorph{0%{opacity:0.2;transform:scale3d(0.96,0.96,1) translate3d(0,8px,0);filter:blur(1.5px);}100%{opacity:1;transform:scale3d(1,1,1) translate3d(0,0,0);filter:blur(0);}}",
    ".wpp-slide-canvas.wpp-trans-fade{animation:woWppKfFade 0.6s cubic-bezier(0.22,1,0.36,1) both;will-change:opacity;}",
    ".wpp-slide-canvas.wpp-trans-push{animation:woWppKfPush 0.6s cubic-bezier(0.16,1,0.3,1) both;will-change:transform,opacity;}",
    ".wpp-slide-canvas.wpp-trans-wipe{animation:woWppKfWipe 0.6s cubic-bezier(0.22,1,0.36,1) both;will-change:clip-path;}",
    ".wpp-slide-canvas.wpp-trans-split{animation:woWppKfSplit 0.6s cubic-bezier(0.22,1,0.36,1) both;will-change:clip-path,opacity;}",
    ".wpp-slide-canvas.wpp-trans-zoom{animation:woWppKfZoom 0.6s cubic-bezier(0.16,1,0.3,1) both;will-change:transform,opacity;}",
    ".wpp-slide-canvas.wpp-trans-cube{animation:woWppKfCube 0.6s cubic-bezier(0.16,1,0.3,1) both;will-change:transform,opacity;backface-visibility:hidden;}",
    ".wpp-slide-canvas.wpp-trans-morph{animation:woWppKfMorph 0.7s cubic-bezier(0.22,1,0.36,1) both;will-change:transform,opacity,filter;}",
    ".wpp-presenter-laser-dot{position:absolute;width:14px;height:14px;border-radius:50%;background:radial-gradient(circle,#ffffff 18%,#ff1f1f 58%,rgba(255,31,31,0) 100%);box-shadow:0 0 14px 5px rgba(255,31,31,0.9);pointer-events:none;z-index:22;}",
    ".wpp-rehearse-hud{position:fixed;top:18px;display:flex;align-items:center;gap:8px;padding:8px 16px;background:rgba(15,23,42,0.9);color:#f8fafc;border:1px solid rgba(148,163,184,0.35);border-radius:999px;z-index:20006;font-size:12px;}"
  ].join("\n");
}

export function ensureWppTransitionKeyframesStyle(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(WPP_TRANSITION_STYLE_ID)) return;
  const styleEl = document.createElement("style");
  styleEl.id = WPP_TRANSITION_STYLE_ID;
  styleEl.textContent = buildWppTransitionKeyframesCss();
  const docWithHead = document as Document & { head?: HTMLElement | null };
  const host = docWithHead.head ?? document.body ?? document.documentElement;
  host?.appendChild(styleEl);
}

export function applyWppSlideTransitionAnimation(
  stageEl: HTMLElement,
  transitionType?: WppTransitionType,
  durationSec?: number,
  isTriggered = true
): void {
  ensureWppTransitionKeyframesStyle();
  if (!isTriggered || !transitionType || transitionType === "none") return;
  const durSec = clampWppTransitionDurationSec(durationSec);
  const keyframeName = TRANSITION_KEYFRAME_MAP[transitionType];
  stageEl.dataset.wppTransType = transitionType;
  stageEl.dataset.wppTransDur = String(durSec);
  const animExpr = `${keyframeName} ${durSec}s cubic-bezier(0.22, 1, 0.36, 1) both`;
  stageEl.style.animation = animExpr;
  stageEl.style.animationDuration = `${durSec}s`;
  if (transitionType === "cube") {
    stageEl.style.backfaceVisibility = "hidden";
  }
}

function parseDurationSecFromPayload(payloadValue: string | undefined, currentSec?: number): number {
  const trimmed = (payloadValue ?? "").trim().toLowerCase();
  if (!trimmed) {
    const base = currentSec ?? DEFAULT_WPP_TRANSITION_SEC;
    if (base < 0.45) return 0.6;
    if (base < 0.95) return 1.2;
    return 0.3;
  }
  if (trimmed === "fast") return 0.3;
  if (trimmed === "med" || trimmed === "medium" || trimmed === "normal") return 0.6;
  if (trimmed === "slow") return 1.2;
  const msMatch = trimmed.match(/^([\d.]+)\s*ms$/);
  if (msMatch) return clampWppTransitionDurationSec(Number.parseFloat(msMatch[1]) / 1000);
  const numVal = Number.parseFloat(trimmed.replace(/s$/, ""));
  if (!Number.isFinite(numVal) || numVal <= 0) return clampWppTransitionDurationSec(currentSec);
  return clampWppTransitionDurationSec(numVal > 20 ? numVal / 1000 : numVal);
}

function pickExplicitTransitionFromCommand(combined: string, normCmd: string, payloadLow: string): WppTransitionType | null {
  if (normCmd === "transitionnone" || normCmd === "none" || payloadLow === "none") return "none";
  if (combined.includes("cube") || combined.includes("prism") || combined.includes("3d")) return "cube";
  if (combined.includes("split")) return "split";
  if (combined.includes("wipe")) return "wipe";
  if (combined.includes("push")) return "push";
  if (combined.includes("zoom")) return "zoom";
  if (combined.includes("fade")) return "fade";
  return null;
}

function isTransitionSpeedCommand(normCmd: string): boolean {
  return (
    normCmd.includes("transitionspeed") ||
    normCmd.includes("transitionduration") ||
    normCmd === "slidetransspeed" ||
    normCmd === "transduration"
  );
}

function isTransitionPreviewCommand(normCmd: string): boolean {
  return (
    normCmd === "previewtransition" ||
    normCmd === "transitionpreview" ||
    normCmd === "slidetranspreview" ||
    normCmd === "playtransition"
  );
}

export function resolveWppTransitionCommand(
  curType: WppTransitionType | undefined,
  curDurSec: number | undefined,
  normCmd: string,
  payloadValue?: string
): { handled: boolean; nextType?: WppTransitionType; nextDurSec?: number; previewOnly?: boolean } {
  if (normCmd === "slidetransapplytoall") return { handled: false };
  if (isTransitionSpeedCommand(normCmd)) {
    return { handled: true, nextType: curType ?? "fade", nextDurSec: parseDurationSecFromPayload(payloadValue, curDurSec) };
  }
  if (isTransitionPreviewCommand(normCmd)) {
    return { handled: true, nextType: curType && curType !== "none" ? curType : "fade", nextDurSec: clampWppTransitionDurationSec(curDurSec), previewOnly: true };
  }
  const directTokens = new Set(["fade", "push", "wipe", "split", "zoom", "cube", "prism", "3d", "transitionnone"]);
  if (!normCmd.includes("transition") && !normCmd.includes("slidetrans") && !normCmd.includes("transformgallery") && !directTokens.has(normCmd)) {
    return { handled: false };
  }
  const payloadLow = (payloadValue ?? "").trim().toLowerCase();
  const explicit = pickExplicitTransitionFromCommand(`${normCmd} ${payloadLow}`, normCmd, payloadLow);
  const curIdx = curType && curType !== "none" && curType !== "morph" ? WPP_SIX_TRANSITIONS.indexOf(curType) : -1;
  const cycled = WPP_SIX_TRANSITIONS[(curIdx + 1) % WPP_SIX_TRANSITIONS.length];
  return { handled: true, nextType: explicit ?? cycled, nextDurSec: curDurSec ?? DEFAULT_WPP_TRANSITION_SEC };
}

export function recordRehearsedSlideTimings(slides: WppSlideData[], timingsSec: readonly number[]): number {
  let totalSec = 0;
  const limit = Math.min(slides.length, timingsSec.length);
  for (let i = 0; i < limit; i += 1) {
    const raw = timingsSec[i];
    if (Number.isFinite(raw) && raw > 0) {
      const rounded = Math.max(0.1, Math.round(raw * 100) / 100);
      slides[i].advanceAfterSec = rounded;
      totalSec += rounded;
    }
  }
  return Math.round(totalSec * 100) / 100;
}

export function formatWppMmSs(totalSeconds: number): string {
  const safeSec = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(safeSec / 60)).padStart(2, "0");
  const secs = String(safeSec % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

function makeHudButton(label: string, attrName: string, attrVal: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "shell-action-pill";
  btn.textContent = label;
  btn.setAttribute(attrName, attrVal);
  btn.addEventListener("click", onClick);
  return btn;
}

export interface WppRehearseMountOptions {
  slides: WppSlideData[];
  getCurrentIdx: () => number;
  onAdvanceSlide: () => boolean;
  onSaveAndClose: () => void;
}

function buildRehearseHudElements(
  onNext: () => void,
  onTogglePause: (btn: HTMLButtonElement) => void,
  onRepeat: () => void,
  onSaveExit: () => void
): { bar: HTMLDivElement; readout: HTMLSpanElement; pauseBtn: HTMLButtonElement } {
  const isEn = isEnglishLocale();
  const bar = document.createElement("div");
  bar.className = "wpp-rehearse-hud";
  bar.dataset.wppRehearseHud = "1";
  const readout = document.createElement("span");
  readout.className = "wpp-rehearse-readout";
  readout.dataset.rehearseReadout = "1";
  const nextBtn = makeHudButton(isEn ? "Next" : "下一页", "data-rehearse-action", "next", onNext);
  const pauseBtn = makeHudButton(isEn ? "Pause" : "暂停", "data-rehearse-action", "pause", () => onTogglePause(pauseBtn));
  const repeatBtn = makeHudButton(isEn ? "Repeat Slide" : "重计本页", "data-rehearse-action", "repeat", onRepeat);
  const saveBtn = makeHudButton(isEn ? "Save & Exit" : "保存并退出", "data-rehearse-action", "save-exit", onSaveExit);
  bar.append(readout, nextBtn, pauseBtn, repeatBtn, saveBtn);
  return { bar, readout, pauseBtn };
}

function createRehearseClockTracker(slideCount: number, getCurrentIdx: () => number): {
  recorded: number[];
  isPaused: () => boolean;
  togglePause: () => boolean;
  commitCurrent: () => void;
  resetCurrent: (clearSaved: boolean) => void;
  formatReadout: () => string;
} {
  const recorded = new Array<number>(slideCount).fill(0);
  let slideAccumMs = 0;
  let lastResumeMs = Date.now();
  let paused = false;
  const liveMs = (): number => (paused ? slideAccumMs : slideAccumMs + Math.max(0, Date.now() - lastResumeMs));
  return {
    recorded,
    isPaused: () => paused,
    togglePause: () => {
      if (!paused) { slideAccumMs += Math.max(0, Date.now() - lastResumeMs); paused = true; }
      else { lastResumeMs = Date.now(); paused = false; }
      return paused;
    },
    commitCurrent: () => {
      const ms = liveMs();
      recorded[getCurrentIdx()] = ms > 0 ? Math.max(0.1, Math.round(ms / 100) / 10) : 1;
    },
    resetCurrent: (clearSaved) => {
      if (clearSaved) recorded[getCurrentIdx()] = 0;
      slideAccumMs = 0;
      lastResumeMs = Date.now();
    },
    formatReadout: () => {
      const curSec = liveMs() / 1000;
      const totSec = recorded.reduce((acc, secVal, idx) => (idx === getCurrentIdx() ? acc : acc + secVal), 0) + curSec;
      return isEnglishLocale()
        ? `Rehearsal · Slide ${formatWppMmSs(curSec)} · Total ${formatWppMmSs(totSec)}`
        : `排练计时 · 本页 ${formatWppMmSs(curSec)} · 总计 ${formatWppMmSs(totSec)}`;
    }
  };
}

function startConnectedIntervalTimer(targetNode: HTMLElement, intervalMs: number, onTick: () => void): () => void {
  const winTimer = typeof window !== "undefined" ? (window as Window & { setInterval?: typeof setInterval; clearInterval?: typeof clearInterval }) : undefined;
  let timerId: ReturnType<typeof setInterval> | null = null;
  const dispose = (): void => {
    if (timerId !== null && typeof winTimer?.clearInterval === "function") {
      winTimer.clearInterval(timerId);
      timerId = null;
    }
  };
  if (typeof winTimer?.setInterval === "function") {
    timerId = winTimer.setInterval(() => {
      if (targetNode.isConnected === false) { dispose(); return; }
      onTick();
    }, intervalMs);
  }
  return dispose;
}

export function mountWppRehearseHudBar(opts: WppRehearseMountOptions): { bar: HTMLElement; dispose: () => void; notifySlideChanged: () => void } {
  const clock = createRehearseClockTracker(opts.slides.length, opts.getCurrentIdx);
  let readoutEl: HTMLSpanElement | null = null;
  const refreshReadout = (): void => { if (readoutEl) readoutEl.textContent = clock.formatReadout(); };
  const finishAndSave = (): void => {
    clock.commitCurrent();
    recordRehearsedSlideTimings(opts.slides, clock.recorded);
    opts.onSaveAndClose();
  };
  const { bar, readout } = buildRehearseHudElements(
    () => { clock.commitCurrent(); if (!opts.onAdvanceSlide()) finishAndSave(); else { clock.resetCurrent(false); refreshReadout(); } },
    (btn) => {
      const paused = clock.togglePause();
      btn.textContent = isEnglishLocale() ? (paused ? "Resume" : "Pause") : (paused ? "继续" : "暂停");
      refreshReadout();
    },
    () => { clock.resetCurrent(true); refreshReadout(); },
    finishAndSave
  );
  readoutEl = readout;
  refreshReadout();
  return {
    bar,
    notifySlideChanged: () => { clock.resetCurrent(false); refreshReadout(); },
    dispose: startConnectedIntervalTimer(bar, 250, refreshReadout)
  };
}

export function formatPresenterSlideIndicator(currentZeroBased: number, totalSlides: number): string {
  return isEnglishLocale()
    ? `Slide ${currentZeroBased + 1} / ${totalSlides}`
    : `第 ${currentZeroBased + 1} / ${totalSlides} 页`;
}

export function buildWppPresenterBottomHud(
  pageLabel: HTMLElement,
  initialMode: WppPresenterPointerMode,
  actions: {
    onPrev: () => void;
    onNext: () => void;
    onSelectPointerMode: (mode: WppPresenterPointerMode) => void;
    onClearInk: () => void;
    onExit: () => void;
  }
): HTMLElement {
  const isEn = isEnglishLocale();
  const hud = document.createElement("div");
  hud.className = "wpp-presenter-hud";
  const modeBtns: Record<WppPresenterPointerMode, HTMLButtonElement> = {
    arrow: makeHudButton(isEn ? "Arrow" : "普通指针", "data-pointer-mode", "arrow", () => switchMode("arrow")),
    laser: makeHudButton(isEn ? "Laser Pen" : "激光笔", "data-pointer-mode", "laser", () => switchMode("laser")),
    highlighter: makeHudButton(isEn ? "Highlighter" : "荧光笔", "data-pointer-mode", "highlighter", () => switchMode("highlighter"))
  };
  const switchMode = (nextMode: WppPresenterPointerMode): void => {
    (Object.keys(modeBtns) as WppPresenterPointerMode[]).forEach((mKey) => {
      modeBtns[mKey].classList.toggle("active", mKey === nextMode);
    });
    actions.onSelectPointerMode(nextMode);
  };
  modeBtns[initialMode].classList.add("active");
  hud.append(
    makeHudButton(isEn ? "Prev" : "上一页", "data-presenter-action", "prev", actions.onPrev),
    pageLabel,
    makeHudButton(isEn ? "Next" : "下一页", "data-presenter-action", "next", actions.onNext),
    modeBtns.arrow,
    modeBtns.laser,
    modeBtns.highlighter,
    makeHudButton(isEn ? "Clear Ink" : "清除墨迹", "data-presenter-action", "clear-ink", actions.onClearInk),
    makeHudButton(isEn ? "Exit (Esc)" : "退出放映 (Esc)", "data-presenter-action", "exit", actions.onExit)
  );
  return hud;
}

export function restoreSlideInkOntoPresenterCanvas(canvasEl: HTMLCanvasElement, slide?: WppSlideData): void {
  const ctx = canvasEl.getContext("2d");
  ctx?.clearRect(0, 0, canvasEl.width, canvasEl.height);
  if (!slide?.inkDataUrl || !ctx || typeof Image === "undefined") return;
  const img = new Image();
  img.addEventListener("load", () => ctx.drawImage(img, 0, 0, canvasEl.width, canvasEl.height));
  img.src = slide.inkDataUrl;
}

function persistCanvasInkToSlide(canvasEl: HTMLCanvasElement, slide: WppSlideData | undefined, onMutated?: () => void): void {
  if (!slide) return;
  let exportedUrl = "";
  const maybeCanvas = canvasEl as HTMLCanvasElement & { toDataURL?: (mime?: string) => string };
  if (typeof maybeCanvas.toDataURL === "function") {
    try {
      exportedUrl = maybeCanvas.toDataURL("image/png");
    } catch (inkErr: unknown) {
      if (inkErr instanceof Error && inkErr.message.length >= 0) exportedUrl = "";
    }
  }
  slide.inkDataUrl = exportedUrl.startsWith("data:image/") ? exportedUrl : FALLBACK_INK_PNG_DATA_URL;
  onMutated?.();
}

function drawHighlighterSegmentOnCtx(ctx: CanvasRenderingContext2D | null, cx: number, cy: number): void {
  if (!ctx) return;
  ctx.strokeStyle = "rgba(250, 204, 21, 0.72)";
  ctx.lineWidth = 9;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineTo(cx, cy);
  ctx.stroke();
}

function updatePresenterLaserDotPosition(laserEl: HTMLElement, relX: number, relY: number): void {
  laserEl.style.display = "block";
  laserEl.style.left = `${relX - 7}px`;
  laserEl.style.top = `${relY - 7}px`;
  laserEl.dataset.laserX = String(Math.round(relX));
  laserEl.dataset.laserY = String(Math.round(relY));
}

export function bindWppPresenterPointerAndInkEvents(
  wrapEl: HTMLElement,
  canvasEl: HTMLCanvasElement,
  laserEl: HTMLElement,
  getMode: () => WppPresenterPointerMode,
  getCurrentSlide: () => WppSlideData | undefined,
  onMutated?: () => void
): () => void {
  let isDrawing = false;
  let strokePts = 0;
  const toCoords = (ev: MouseEvent): [number, number, number, number] => {
    const stageEl = wrapEl.querySelector<HTMLElement>(".wpp-slide-canvas") ?? canvasEl;
    const rawRect = stageEl.getBoundingClientRect();
    const rect = rawRect.width > 0 && rawRect.height > 0 ? rawRect : wrapEl.getBoundingClientRect();
    const relX = ev.clientX - rect.left;
    const relY = ev.clientY - rect.top;
    return [relX, relY, relX * (canvasEl.width / Math.max(1, rect.width)), relY * (canvasEl.height / Math.max(1, rect.height))];
  };
  wrapEl.addEventListener("mousedown", (ev) => {
    if (getMode() !== "highlighter") return;
    isDrawing = true; strokePts = 1;
    const [, , cx, cy] = toCoords(ev);
    const ctx = canvasEl.getContext("2d");
    ctx?.beginPath(); ctx?.moveTo(cx, cy);
  });
  wrapEl.addEventListener("mousemove", (ev) => {
    const [relX, relY, cx, cy] = toCoords(ev);
    if (getMode() === "laser") updatePresenterLaserDotPosition(laserEl, relX, relY);
    else if (isDrawing && getMode() === "highlighter") {
      strokePts += 1;
      drawHighlighterSegmentOnCtx(canvasEl.getContext("2d"), cx, cy);
    }
  });
  wrapEl.addEventListener("mouseleave", () => { if (getMode() === "laser") laserEl.style.display = "none"; });
  const finishStroke = (): void => {
    if (!isDrawing) return;
    isDrawing = false;
    if (strokePts >= 2) persistCanvasInkToSlide(canvasEl, getCurrentSlide(), onMutated);
    strokePts = 0;
  };
  wrapEl.addEventListener("mouseup", finishStroke);
  if (typeof window !== "undefined") window.addEventListener("mouseup", finishStroke);
  return () => { if (typeof window !== "undefined") window.removeEventListener("mouseup", finishStroke); };
}

export interface WppPresenterConsoleOptions {
  overlay: HTMLElement;
  slides: WppSlideData[];
  getCurIdx: () => number;
  findNextVisibleIdx: (fromIdx: number) => number;
  onOrphanedOverlay: () => void;
}

function createPresenterNextSlideLayersMiniMap(nextSlide: WppSlideData): HTMLElement | null {
  const layers = nextSlide.stageLayers;
  if (!layers || layers.length === 0) return null;
  const miniMap = document.createElement("div");
  miniMap.className = "wpp-presenter-next-minimap";
  miniMap.style.cssText =
    "position:relative;width:100%;height:56px;margin-top:6px;border-radius:4px;overflow:hidden;border:1px solid rgba(148,163,184,0.3);background:rgba(148,163,184,0.08);";
  for (const ly of layers.slice(0, 12)) {
    const block = document.createElement("div");
    const leftPct = Math.max(0, Math.min(96, (ly.leftPx / 960) * 100));
    const topPct = Math.max(0, Math.min(92, (ly.topPx / 540) * 100));
    const widthPct = Math.max(6, Math.min(100 - leftPct, (ly.widthPx / 960) * 100));
    const heightPct = Math.max(10, Math.min(100 - topPct, (ly.heightPx / 540) * 100));
    const bgHex = ly.fillHex || (ly.layerKind === "picture" ? "rgba(59,130,246,0.28)" : "rgba(100,116,139,0.25)");
    block.style.cssText = `position:absolute;left:${leftPct.toFixed(1)}%;top:${topPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%;height:${heightPct.toFixed(1)}%;background:${bgHex};border:1px solid rgba(100,116,139,0.35);border-radius:2px;font-size:7px;line-height:1.1;overflow:hidden;`;
    if (ly.textContent) block.textContent = ly.textContent.slice(0, 18);
    miniMap.appendChild(block);
  }
  return miniMap;
}

function renderNextSlidePreviewContent(
  previewBody: HTMLElement,
  slides: readonly WppSlideData[],
  curIdx: number,
  nextIdx: number
): void {
  const isEn = isEnglishLocale();
  previewBody.innerHTML = "";
  if (nextIdx === curIdx || !slides[nextIdx]) {
    const endBadge = document.createElement("div");
    endBadge.className = "wpp-presenter-next-empty";
    endBadge.textContent = isEn ? "End of Slide Show" : "已是最后一张幻灯片";
    previewBody.appendChild(endBadge);
    return;
  }
  const nextSlide = slides[nextIdx];
  const card = document.createElement("div");
  card.className = "wpp-presenter-next-card";
  card.dataset.nextSlideIndex = String(nextIdx);
  if (nextSlide.themeBgColor) card.style.background = nextSlide.themeBgColor;
  if (nextSlide.textColor) card.style.color = nextSlide.textColor;
  const titleEl = document.createElement("div");
  titleEl.className = "wpp-presenter-next-headline";
  const fallbackTitle = isEn ? `Slide ${nextIdx + 1}` : `第 ${nextIdx + 1} 张幻灯片`;
  titleEl.textContent = `${nextIdx + 1}. ${nextSlide.headline.trim() || fallbackTitle}`;
  const subEl = document.createElement("div");
  subEl.className = "wpp-presenter-next-sub";
  const summaryParts = [nextSlide.subtitle.trim(), ...nextSlide.bullets.map((item) => item.trim())].filter(Boolean);
  subEl.textContent = summaryParts.slice(0, 2).join(" · ") || (isEn ? "(Blank / Graphic Slide)" : "（无副标题文本）");
  card.append(titleEl, subEl);
  const miniMap = createPresenterNextSlideLayersMiniMap(nextSlide);
  if (miniMap) card.appendChild(miniMap);
  previewBody.appendChild(card);
}

function createPresenterConsoleDomElements(isEn: boolean): {
  pane: HTMLElement;
  timerBox: HTMLDivElement;
  nextBody: HTMLDivElement;
  notesBody: HTMLDivElement;
} {
  const pane = document.createElement("aside");
  pane.className = "wpp-presenter-console-aside";
  pane.dataset.wppPresenterConsole = "1";
  const timerBox = Object.assign(document.createElement("div"), { className: "wpp-presenter-timer-box" });
  timerBox.dataset.presenterTimer = "1";
  const nextBox = Object.assign(document.createElement("div"), { className: "wpp-presenter-next-preview" });
  nextBox.dataset.presenterNextPreview = "1";
  const nextHdr = Object.assign(document.createElement("div"), {
    className: "wpp-presenter-section-label",
    textContent: isEn ? "Next Slide" : "下一张预览"
  });
  const nextBody = document.createElement("div");
  nextBox.append(nextHdr, nextBody);
  const notesBox = Object.assign(document.createElement("div"), { className: "wpp-presenter-speaker-notes" });
  notesBox.dataset.presenterSpeakerNotes = "1";
  const notesHdr = Object.assign(document.createElement("div"), {
    className: "wpp-presenter-section-label",
    textContent: isEn ? "Speaker Notes" : "演讲者备注"
  });
  const notesBody = Object.assign(document.createElement("div"), { className: "wpp-presenter-notes-body" });
  notesBody.dataset.speakerNotesText = "1";
  notesBox.append(notesHdr, notesBody);
  pane.append(timerBox, nextBox, notesBox);
  return { pane, timerBox, nextBody, notesBody };
}

export function mountWppPresenterConsolePane(opts: WppPresenterConsoleOptions): {
  pane: HTMLElement;
  syncConsoleSlide: () => void;
  dispose: () => void;
} {
  const isEn = isEnglishLocale();
  const { pane, timerBox, nextBody, notesBody } = createPresenterConsoleDomElements(isEn);
  const startedAtMs = Date.now();
  const updateTimerText = (): void => {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
    timerBox.textContent = isEn ? `Elapsed ${formatWppMmSs(elapsedSec)}` : `放映计时 ${formatWppMmSs(elapsedSec)}`;
  };
  const syncConsoleSlide = (): void => {
    const curIdx = opts.getCurIdx();
    const nextIdx = opts.findNextVisibleIdx(curIdx);
    renderNextSlidePreviewContent(nextBody, opts.slides, curIdx, nextIdx);
    const rawNotes = opts.slides[curIdx]?.speakerNotes?.trim() ?? "";
    notesBody.textContent = rawNotes || (isEn ? "No speaker notes" : "暂无演讲者备注");
  };
  updateTimerText();
  syncConsoleSlide();
  const winRef = typeof window !== "undefined" ? (window as Window & { setInterval?: typeof setInterval; clearInterval?: typeof clearInterval }) : undefined;
  let timerId: ReturnType<typeof setInterval> | null = null;
  const dispose = (): void => {
    if (timerId !== null && typeof winRef?.clearInterval === "function") {
      winRef.clearInterval(timerId);
      timerId = null;
    }
  };
  if (typeof winRef?.setInterval === "function") {
    timerId = winRef.setInterval(() => {
      if (opts.overlay.isConnected === false) { dispose(); opts.onOrphanedOverlay(); return; }
      updateTimerText();
    }, 1000);
  }
  return { pane, syncConsoleSlide, dispose };
}

function parseHexColorToPdfRgb(rawHex: string | undefined, fallback: [number, number, number]): string {
  const clean = (rawHex ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6,8}$/.test(clean)) {
    const redPart = (Number.parseInt(clean.slice(0, 2), 16) / 255).toFixed(3);
    const greenPart = (Number.parseInt(clean.slice(2, 4), 16) / 255).toFixed(3);
    const bluePart = (Number.parseInt(clean.slice(4, 6), 16) / 255).toFixed(3);
    return `${redPart} ${greenPart} ${bluePart}`;
  }
  return `${fallback[0].toFixed(3)} ${fallback[1].toFixed(3)} ${fallback[2].toFixed(3)}`;
}

function encodeTextToUtf16HexAndCollect(rawText: string, usedGlyphHex: Set<string>): string {
  const parts: string[] = [];
  for (let i = 0; i < rawText.length; i += 1) {
    const hi = rawText.charCodeAt(i);
    if (hi >= 0xd800 && hi <= 0xdbff) {
      const lo = i + 1 < rawText.length ? rawText.charCodeAt(i + 1) : 0;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        const pairHex = `${hi.toString(16).toUpperCase().padStart(4, "0")}${lo.toString(16).toUpperCase().padStart(4, "0")}`;
        usedGlyphHex.add(pairHex);
        parts.push(pairHex);
        i += 1;
      }
      continue;
    }
    if (hi >= 0xdc00 && hi <= 0xdfff) continue;
    if (hi < 0x20 || hi === 0x7f || hi === 0xfeff || hi === 0xfffe || hi === 0xffff) continue;
    const bmpHex = hi.toString(16).toUpperCase().padStart(4, "0");
    usedGlyphHex.add(bmpHex);
    parts.push(bmpHex);
  }
  return `<${parts.join("") || "0020"}>`;
}

function estimateWppPdfGlyphWidthPt(symbol: string, fontSizePt: number): number {
  const cp = symbol.codePointAt(0) ?? 0x20;
  if (cp > 0x7f) return fontSizePt;
  if (cp === 0x20 || cp === 0x3a || cp === 0x2f || cp === 0x2e || cp === 0x2d || cp === 0x7c) {
    return fontSizePt * 0.36;
  }
  if (cp >= 0x41 && cp <= 0x5a) return fontSizePt * 0.62;
  return fontSizePt * 0.54;
}

function wrapSingleParagraphToPdfWidth(paraText: string, fontSizePt: number, maxWidthPt: number): string[] {
  const trimmedLimit = Math.max(fontSizePt, maxWidthPt);
  const symbols = Array.from(paraText);
  if (symbols.length === 0) return [];
  const wrapped: string[] = [];
  let lineBuf = "";
  let lineWidth = 0;
  let lastSoftBreakLen = -1;
  for (let i = 0; i < symbols.length; i += 1) {
    const sym = symbols[i];
    const symW = estimateWppPdfGlyphWidthPt(sym, fontSizePt);
    if (lineBuf.length > 0 && lineWidth + symW > trimmedLimit) {
      if (lastSoftBreakLen > 0 && lastSoftBreakLen < lineBuf.length) {
        wrapped.push(lineBuf.slice(0, lastSoftBreakLen).trimEnd());
        const carry = lineBuf.slice(lastSoftBreakLen).trimStart();
        lineBuf = carry + sym;
        lineWidth = Array.from(lineBuf).reduce((acc, ch) => acc + estimateWppPdfGlyphWidthPt(ch, fontSizePt), 0);
      } else {
        wrapped.push(lineBuf);
        lineBuf = sym === " " ? "" : sym;
        lineWidth = sym === " " ? 0 : symW;
      }
      lastSoftBreakLen = -1;
      continue;
    }
    lineBuf += sym;
    lineWidth += symW;
    if (sym === " " || sym === "-") lastSoftBreakLen = lineBuf.length;
  }
  if (lineBuf.trim().length > 0) wrapped.push(lineBuf);
  return wrapped;
}

function wrapWppTextLinesToWidth(rawText: string, fontSizePt: number, maxWidthPt: number): string[] {
  const out: string[] = [];
  for (const rawPara of rawText.split(/\r?\n/)) {
    if (!rawPara.trim()) continue;
    out.push(...wrapSingleParagraphToPdfWidth(rawPara, fontSizePt, maxWidthPt));
  }
  return out;
}

function buildToUnicodeCMapStream(usedGlyphHex: ReadonlySet<string>): string {
  const sortedCodes = Array.from(usedGlyphHex).sort((leftHex, rightHex) =>
    leftHex.length !== rightHex.length ? leftHex.length - rightHex.length : leftHex.localeCompare(rightHex)
  );
  if (sortedCodes.length === 0) sortedCodes.push("0020");
  const bfBlocks: string[] = [];
  for (let offset = 0; offset < sortedCodes.length; offset += 100) {
    const chunk = sortedCodes.slice(offset, offset + 100);
    const entries = chunk.map((hexToken) => `<${hexToken}> <${hexToken}>`);
    bfBlocks.push(`${chunk.length} beginbfchar\n${entries.join("\n")}\nendbfchar`);
  }
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "3 begincodespacerange",
    "<0000> <D7FF>",
    "<D800DC00> <DBFFDFFF>",
    "<E000> <FFFF>",
    "endcodespacerange",
    ...bfBlocks,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end"
  ].join("\n");
}

const PT_TO_STAGE_PX = 4 / 3;

function calibrateSlideFontPt(rawPt: number, dims: PdfSlideDims): number {
  return Math.max(8, Math.round(rawPt * PT_TO_STAGE_PX * dims.scaleY));
}

function estimatePdfLineWidthPt(text: string, fontSizePt: number): number {
  return Array.from(text).reduce((acc, sym) => acc + estimateWppPdfGlyphWidthPt(sym, fontSizePt), 0);
}

function computeAlignedPdfTextX(
  lineText: string,
  fontSizePt: number,
  boxLeft: number,
  boxWidth: number,
  align?: "left" | "center" | "right"
): string {
  if (!align || align === "left") return boxLeft.toFixed(2);
  const estW = estimatePdfLineWidthPt(lineText, fontSizePt);
  if (align === "center") return Math.max(boxLeft, boxLeft + (boxWidth - estW) / 2).toFixed(2);
  return Math.max(boxLeft, boxLeft + boxWidth - estW).toFixed(2);
}

function renderSlideBulletsIntoColumnsPdfOps(
  ops: string[],
  bullets: readonly string[],
  startY: number,
  marginX: number,
  availWidth: number,
  bodyPt: number,
  fgRgb: string,
  colCount: number,
  textAlign: "left" | "center" | "right" | undefined,
  usedGlyphHex: Set<string>
): void {
  const nonEmpty = bullets.filter((item) => item.trim().length > 0);
  if (nonEmpty.length === 0) return;
  const effectiveCols = colCount >= 2 ? 2 : 1;
  const colGap = 24;
  const colWidth = effectiveCols === 2 ? Math.max(48, (availWidth - colGap) / 2) : Math.max(48, availWidth - 12);
  const splitIdx = effectiveCols === 2 ? Math.ceil(nonEmpty.length / 2) : nonEmpty.length;
  const groups = effectiveCols === 2 ? [nonEmpty.slice(0, splitIdx), nonEmpty.slice(splitIdx)] : [nonEmpty];
  groups.forEach((colItems, colIdx) => {
    const colLeft = effectiveCols === 2 ? marginX + colIdx * (colWidth + colGap) : marginX + 12;
    let cursorY = startY;
    for (const bulletItem of colItems) {
      for (const bLine of wrapWppTextLinesToWidth(`• ${bulletItem}`, bodyPt, colWidth)) {
        if (cursorY < 24) break;
        const tx = computeAlignedPdfTextX(bLine, bodyPt, colLeft, colWidth, textAlign);
        ops.push(`BT ${fgRgb} rg /F1 ${bodyPt} Tf ${tx} ${cursorY.toFixed(2)} Td ${encodeTextToUtf16HexAndCollect(bLine, usedGlyphHex)} Tj ET`);
        cursorY -= bodyPt * 1.45;
      }
    }
  });
}

function renderSlideMainBodyPdfOps(slide: WppSlideData, dims: PdfSlideDims, usedGlyphHex: Set<string>): string[] {
  const ops: string[] = [];
  const bgRgb = parseHexColorToPdfRgb(slide.themeBgColor, [1, 1, 1]);
  ops.push(`q ${bgRgb} rg 0 0 ${dims.pageW} ${dims.pageH} re f Q`);
  const layout = slide.layoutType ?? "titleAndContent";
  if (layout === "blank") return ops;
  const isDarkBg = (slide.themeBgColor ?? "").toLowerCase() === "#1e293b";
  const fgRgb = parseHexColorToPdfRgb(slide.textColor, isDarkBg ? [0.973, 0.98, 0.988] : [0.122, 0.137, 0.161]);
  const titleRgb = slide.titleTextColor ? parseHexColorToPdfRgb(slide.titleTextColor, [0.122, 0.137, 0.161]) : fgRgb;
  const bodyPt = calibrateSlideFontPt(slide.bodyFontSizePt ?? 16, dims);
  const titlePt = slide.titleFontSizePt ? calibrateSlideFontPt(slide.titleFontSizePt, dims) : Math.round(bodyPt * 1.6);
  const marginX = Number((48 * dims.scaleX).toFixed(2));
  const availWidth = Math.max(60, dims.pageW - marginX * 2);
  const titleAlign = layout === "title" ? "center" : (slide.titleTextAlign ?? slide.textAlign);
  let cursorY = dims.pageH - (layout === "title" ? 175 : 72) * dims.scaleY;
  for (const titleLn of wrapWppTextLinesToWidth(slide.headline, titlePt, availWidth)) {
    const tx = computeAlignedPdfTextX(titleLn, titlePt, marginX, availWidth, titleAlign);
    ops.push(`BT ${titleRgb} rg /F1 ${titlePt} Tf ${tx} ${cursorY.toFixed(2)} Td ${encodeTextToUtf16HexAndCollect(titleLn, usedGlyphHex)} Tj ET`);
    cursorY -= titlePt * 1.3;
  }
  if (layout === "titleOnly") return ops;
  cursorY -= 6;
  const subAlign = layout === "title" ? "center" : slide.textAlign;
  for (const subLn of wrapWppTextLinesToWidth(slide.subtitle, bodyPt, availWidth)) {
    const tx = computeAlignedPdfTextX(subLn, bodyPt, marginX, availWidth, subAlign);
    ops.push(`BT 0.925 0.357 0.169 rg /F1 ${bodyPt} Tf ${tx} ${cursorY.toFixed(2)} Td ${encodeTextToUtf16HexAndCollect(subLn, usedGlyphHex)} Tj ET`);
    cursorY -= bodyPt * 1.4;
  }
  if (layout === "title") return ops;
  const colCnt = slide.columnCount ?? (layout === "twoColumn" ? 2 : 1);
  renderSlideBulletsIntoColumnsPdfOps(ops, slide.bullets, cursorY - 10, marginX, availWidth, bodyPt, fgRgb, colCnt, slide.textAlign, usedGlyphHex);
  return ops;
}

function buildCenterRotationPdfMatrixOp(boxX: number, boxY: number, boxW: number, boxH: number, rotationDeg?: number): string | null {
  const normDeg = rotationDeg ? ((rotationDeg % 360) + 360) % 360 : 0;
  if (normDeg === 0) return null;
  const centerX = boxX + boxW / 2;
  const centerY = boxY + boxH / 2;
  const rad = (-normDeg * Math.PI) / 180;
  const cosVal = Math.cos(rad);
  const sinVal = Math.sin(rad);
  const tx = centerX - centerX * cosVal + centerY * sinVal;
  const ty = centerY - centerX * sinVal - centerY * cosVal;
  return `${cosVal.toFixed(4)} ${sinVal.toFixed(4)} ${(-sinVal).toFixed(4)} ${cosVal.toFixed(4)} ${tx.toFixed(2)} ${ty.toFixed(2)} cm`;
}

export interface WppResolvedTableMergeCell {
  rowSpan: number;
  colSpan: number;
  isAnchor: boolean;
  hMerge: boolean;
  vMerge: boolean;
}

export function resolveWppTableMergeGrid(
  rows: number,
  cols: number,
  mergedCells?: readonly string[]
): WppResolvedTableMergeCell[][] {
  const safeRows = Math.max(1, rows);
  const safeCols = Math.max(1, cols);
  const grid: WppResolvedTableMergeCell[][] = Array.from({ length: safeRows }, () =>
    Array.from({ length: safeCols }, () => ({ rowSpan: 1, colSpan: 1, isAnchor: true, hMerge: false, vMerge: false }))
  );
  for (const rawItem of mergedCells ?? []) {
    const spec = parseWppTableMergeRange(rawItem, safeCols);
    if (!spec) continue;
    const minR = Math.max(0, Math.min(safeRows - 1, spec.minR));
    const maxR = Math.max(minR, Math.min(safeRows - 1, spec.maxR));
    const minC = Math.max(0, Math.min(safeCols - 1, spec.minC));
    const maxC = Math.max(minC, Math.min(safeCols - 1, spec.maxC));
    const rSpan = maxR - minR + 1;
    const cSpan = maxC - minC + 1;
    if (rSpan <= 1 && cSpan <= 1) continue;
    for (let i = minR; i <= maxR; i += 1) {
      for (let j = minC; j <= maxC; j += 1) {
        const isTopLeft = i === minR && j === minC;
        grid[i][j] = {
          rowSpan: j === minC || i === minR ? rSpan : 1,
          colSpan: i === minR || j === minC ? cSpan : 1,
          isAnchor: isTopLeft,
          hMerge: j > minC,
          vMerge: i > minR
        };
      }
    }
  }
  return grid;
}

export function resolveWppTableAxisSizes(
  totalSize: number,
  count: number,
  customPx: readonly number[] | undefined,
  scaleFactor = 1
): number[] {
  const safeCount = Math.max(1, count);
  const fallbackEach = totalSize / safeCount;
  return Array.from({ length: safeCount }, (_unused, idx) => {
    const rawVal = customPx?.[idx];
    return rawVal !== undefined && Number.isFinite(rawVal) && rawVal > 0 ? rawVal * scaleFactor : fallbackEach;
  });
}

function buildCumulativeOffsets(sizes: readonly number[], startOrigin: number, direction: 1 | -1): number[] {
  const offsets: number[] = [];
  let cursor = startOrigin;
  for (let i = 0; i < sizes.length; i += 1) {
    offsets.push(cursor);
    cursor += direction * sizes[i];
  }
  return offsets;
}

function appendTableAnchorCellPdfOps(
  ops: string[],
  cellVal: string,
  rect: { cx: number; bottomY: number; spanW: number; spanH: number },
  style: { fillHex: string; bdrRgb: string; txtRgb: string; fSize: number },
  usedGlyphHex: Set<string>
): void {
  if (style.fillHex) {
    ops.push(`q ${parseHexColorToPdfRgb(style.fillHex, [0.89, 0.91, 0.94])} rg ${rect.cx.toFixed(2)} ${rect.bottomY.toFixed(2)} ${rect.spanW.toFixed(2)} ${rect.spanH.toFixed(2)} re f Q`);
  }
  ops.push(`q ${style.bdrRgb} RG 0.8 w ${rect.cx.toFixed(2)} ${rect.bottomY.toFixed(2)} ${rect.spanW.toFixed(2)} ${rect.spanH.toFixed(2)} re S Q`);
  const cellLines = wrapWppTextLinesToWidth(cellVal, style.fSize, Math.max(10, rect.spanW - 8));
  cellLines.forEach((lnText, lnIdx) => {
    const ty = rect.bottomY + rect.spanH - (lnIdx + 1) * (style.fSize * 1.2) - 2;
    if (ty >= rect.bottomY + 2) {
      ops.push(`BT ${style.txtRgb} rg /F1 ${style.fSize} Tf ${(rect.cx + 4).toFixed(2)} ${ty.toFixed(2)} Td ${encodeTextToUtf16HexAndCollect(lnText, usedGlyphHex)} Tj ET`);
    }
  });
}

function renderSingleTableLayerPdfOps(layer: WppStageLayer, dims: PdfSlideDims, usedGlyphHex: Set<string>): string[] {
  const matrix = layer.tableMatrix ?? [];
  if (matrix.length === 0) return [];
  const ops: string[] = [];
  const rows = matrix.length;
  const cols = Math.max(1, matrix[0]?.length ?? 1);
  const x0 = layer.leftPx * dims.scaleX;
  const topPdfY = dims.pageH - layer.topPx * dims.scaleY;
  const colWidths = resolveWppTableAxisSizes(Math.max(36, layer.widthPx * dims.scaleX), cols, layer.colWidthsPx, dims.scaleX);
  const rowHeights = resolveWppTableAxisSizes(Math.max(24, layer.heightPx * dims.scaleY), rows, layer.rowHeightsPx, dims.scaleY);
  const totalW = colWidths.reduce((acc, val) => acc + val, 0);
  const totalH = rowHeights.reduce((acc, val) => acc + val, 0);
  const colOffsets = buildCumulativeOffsets(colWidths, x0, 1);
  const rowTops = buildCumulativeOffsets(rowHeights, topPdfY, -1);
  const mergeGrid = resolveWppTableMergeGrid(rows, cols, layer.mergedCells);
  const rotMatrix = buildCenterRotationPdfMatrixOp(x0, topPdfY - totalH, totalW, totalH, layer.rotationDeg);
  if (rotMatrix) ops.push(`q ${rotMatrix}`);
  const bdrRgb = parseHexColorToPdfRgb(layer.borderHex, [0.58, 0.64, 0.72]);
  const txtRgb = parseHexColorToPdfRgb(layer.textColor, [0.06, 0.09, 0.16]);
  const fSize = Math.max(8, Math.round((layer.fontSizePt ?? 11) * dims.scaleY));
  matrix.forEach((rowCells, rIdx) => {
    rowCells.forEach((cellVal, cIdx) => {
      const meta = mergeGrid[rIdx]?.[cIdx];
      if (meta && !meta.isAnchor) return;
      const spanW = colWidths.slice(cIdx, cIdx + (meta?.colSpan ?? 1)).reduce((acc, val) => acc + val, 0);
      const spanH = rowHeights.slice(rIdx, rIdx + (meta?.rowSpan ?? 1)).reduce((acc, val) => acc + val, 0);
      const fillHex = layer.fillHex && layer.fillHex !== "transparent" ? layer.fillHex : rIdx === 0 ? "#e2e8f0" : "";
      appendTableAnchorCellPdfOps(ops, cellVal, { cx: colOffsets[cIdx], bottomY: rowTops[rIdx] - spanH, spanW, spanH }, { fillHex, bdrRgb, txtRgb, fSize }, usedGlyphHex);
    });
  });
  if (rotMatrix) ops.push("Q");
  return ops;
}

interface PageImageRegistry {
  registerImageUrl: (dataUrl: string) => string | null;
  xobjectRefs: string[];
}

function renderPictureLayerPdfOps(
  layer: WppStageLayer,
  dims: PdfSlideDims,
  imgRegistry: PageImageRegistry
): string[] {
  if (!layer.imageUrl) return [];
  const resName = imgRegistry.registerImageUrl(layer.imageUrl);
  if (!resName) return [];
  const ops: string[] = [];
  const boxX = Number((layer.leftPx * dims.scaleX).toFixed(2));
  const boxW = Number(Math.max(12, layer.widthPx * dims.scaleX).toFixed(2));
  const boxH = Number(Math.max(12, layer.heightPx * dims.scaleY).toFixed(2));
  const boxY = Number((dims.pageH - layer.topPx * dims.scaleY - boxH).toFixed(2));
  const rotMatrix = buildCenterRotationPdfMatrixOp(boxX, boxY, boxW, boxH, layer.rotationDeg);
  if (rotMatrix) ops.push(`q ${rotMatrix}`);
  ops.push(`q ${boxX} ${boxY} ${boxW} ${boxH} re W n`);
  const crop = layer.cropInsetsPct;
  if (crop && (crop.left !== 0 || crop.right !== 0 || crop.top !== 0 || crop.bottom !== 0)) {
    const visW = Math.max(0.05, 1 - (crop.left + crop.right) / 100);
    const visH = Math.max(0.05, 1 - (crop.top + crop.bottom) / 100);
    const drawW = boxW / visW;
    const drawH = boxH / visH;
    const drawX = boxX - (crop.left / 100) * drawW;
    const drawY = boxY - (crop.bottom / 100) * drawH;
    ops.push(`${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${drawX.toFixed(2)} ${drawY.toFixed(2)} cm ${resName} Do Q`);
  } else {
    ops.push(`${boxW} 0 0 ${boxH} ${boxX} ${boxY} cm ${resName} Do Q`);
  }
  if (layer.borderHex && layer.borderHex !== "transparent") {
    ops.push(`q ${parseHexColorToPdfRgb(layer.borderHex, [0.21, 0.38, 0.93])} RG 1.2 w ${boxX} ${boxY} ${boxW} ${boxH} re S Q`);
  }
  if (rotMatrix) ops.push("Q");
  return ops;
}

function renderRichLayerParagraphsPdfOps(
  ops: string[],
  paras: readonly WppRichParagraph[],
  layer: WppStageLayer,
  dims: PdfSlideDims,
  rect: { boxX: number; boxY: number; boxW: number; boxH: number },
  usedGlyphHex: Set<string>
): void {
  const defaultPt = calibrateSlideFontPt(layer.fontSizePt ?? 12, dims);
  const defaultRgb = parseHexColorToPdfRgb(layer.textColor, [0.12, 0.23, 0.54]);
  let cursorY = rect.boxY + rect.boxH - defaultPt * 1.15 - 2;
  paras.forEach((para, paraIdx) => {
    const prefix = formatRichParagraphBulletPrefix(para, paraIdx);
    const fullParaText = `${prefix}${para.runs.map((runItem) => runItem.text).join("")}`;
    if (!fullParaText.trim()) { cursorY -= defaultPt * 0.8; return; }
    const leadRun = para.runs[0];
    const paraPt = leadRun?.fontSizePt ? calibrateSlideFontPt(leadRun.fontSizePt, dims) : defaultPt;
    const paraRgb = leadRun?.textColor ? parseHexColorToPdfRgb(leadRun.textColor, [0.12, 0.23, 0.54]) : defaultRgb;
    const indentPx = ((para.indentLevel ?? layer.indentLevel ?? 0) * 14) * dims.scaleX;
    const innerLeft = rect.boxX + 8 + indentPx;
    const innerWidth = Math.max(12, rect.boxW - 16 - indentPx);
    const align = para.textAlign ?? layer.textAlign;
    for (const ln of wrapWppTextLinesToWidth(fullParaText, paraPt, innerWidth)) {
      if (cursorY < rect.boxY + 2) break;
      const tx = computeAlignedPdfTextX(ln, paraPt, innerLeft, innerWidth, align);
      ops.push(`BT ${paraRgb} rg /F1 ${paraPt} Tf ${tx} ${cursorY.toFixed(2)} Td ${encodeTextToUtf16HexAndCollect(ln, usedGlyphHex)} Tj ET`);
      cursorY -= paraPt * (para.lineSpacingRatio ?? layer.lineSpacingRatio ?? 1.35);
    }
  });
}

function renderSingleShapeOrBoxLayerPdfOps(
  layer: WppStageLayer,
  dims: PdfSlideDims,
  usedGlyphHex: Set<string>,
  imgRegistry: PageImageRegistry
): string[] {
  if (layer.layerKind === "picture") {
    return renderPictureLayerPdfOps(layer, dims, imgRegistry);
  }
  const ops: string[] = [];
  const boxX = Number((layer.leftPx * dims.scaleX).toFixed(2));
  const boxW = Number(Math.max(8, layer.widthPx * dims.scaleX).toFixed(2));
  const boxH = Number(Math.max(4, layer.heightPx * dims.scaleY).toFixed(2));
  const boxY = Number((dims.pageH - layer.topPx * dims.scaleY - boxH).toFixed(2));
  const rotMatrix = buildCenterRotationPdfMatrixOp(boxX, boxY, boxW, boxH, layer.rotationDeg);
  if (rotMatrix) ops.push(`q ${rotMatrix}`);
  const fillRgb = layer.fillHex && layer.fillHex !== "transparent" ? parseHexColorToPdfRgb(layer.fillHex, [0.94, 0.96, 1]) : null;
  const strokeRgb = layer.borderHex && layer.borderHex !== "transparent" ? parseHexColorToPdfRgb(layer.borderHex, [0.21, 0.38, 0.93]) : null;
  ops.push(...buildWppShapeVectorPdfOps(layer, { boxX, boxY, boxW, boxH }, fillRgb, strokeRgb));
  const effRich = resolveEffectiveRichParagraphsForText(layer.richParagraphs, layer.textContent);
  if (effRich && effRich.length > 0) {
    renderRichLayerParagraphsPdfOps(ops, effRich, layer, dims, { boxX, boxY, boxW, boxH }, usedGlyphHex);
  } else if ((layer.textContent ?? "").trim()) {
    const fSize = calibrateSlideFontPt(layer.fontSizePt ?? 12, dims);
    const txtRgb = parseHexColorToPdfRgb(layer.textColor, [0.12, 0.23, 0.54]);
    const innerW = Math.max(12, boxW - 16);
    const wrappedLines = wrapWppTextLinesToWidth(layer.textContent ?? "", fSize, innerW);
    wrappedLines.forEach((ln, lIdx) => {
      const ty = Number((boxY + boxH - (lIdx + 1) * (fSize * 1.35) - 2).toFixed(2));
      const tx = computeAlignedPdfTextX(ln, fSize, boxX + 8, innerW, layer.textAlign);
      ops.push(`BT ${txtRgb} rg /F1 ${fSize} Tf ${tx} ${ty} Td ${encodeTextToUtf16HexAndCollect(ln, usedGlyphHex)} Tj ET`);
    });
  }
  if (rotMatrix) ops.push("Q");
  return ops;
}

function renderSlidePageContentStream(
  slide: WppSlideData,
  pageNo: number,
  totalPages: number,
  dims: PdfSlideDims,
  usedGlyphHex: Set<string>,
  imgRegistry: PageImageRegistry
): string {
  const ops = renderSlideMainBodyPdfOps(slide, dims, usedGlyphHex);
  for (const layer of slide.stageLayers ?? []) {
    if (layer.layerKind === "table") {
      ops.push(...renderSingleTableLayerPdfOps(layer, dims, usedGlyphHex));
    } else {
      ops.push(...renderSingleShapeOrBoxLayerPdfOps(layer, dims, usedGlyphHex, imgRegistry));
    }
  }
  if (slide.inkDataUrl) {
    const inkResName = imgRegistry.registerImageUrl(slide.inkDataUrl);
    if (inkResName) {
      ops.push(`q ${dims.pageW} 0 0 ${dims.pageH} 0 0 cm ${inkResName} Do Q`);
    }
  }
  const pageFooterHex = encodeTextToUtf16HexAndCollect(`${pageNo} / ${totalPages}`, usedGlyphHex);
  ops.push(`BT 0.392 0.455 0.545 rg /F1 9 Tf ${(dims.pageW - 58).toFixed(2)} 16 Td ${pageFooterHex} Tj ET`);
  return ops.join("\n");
}

function createDeckPdfImageAllocator(getNextObjId: () => number): {
  extraSpecs: BinaryPdfObjectSpec[];
  createPageRegistry: () => PageImageRegistry;
} {
  const extraSpecs: BinaryPdfObjectSpec[] = [];
  const encodedByUrl = new Map<string, number>();
  let localImCounter = 0;
  const resolveOrEncodeObjId = (dataUrl: string): number | null => {
    const cached = encodedByUrl.get(dataUrl);
    if (cached !== undefined) return cached;
    const encoded = encodeImageDataUrlToPdfXObject(dataUrl);
    if (!encoded) return null;
    let smaskClause = "";
    if (encoded.smaskDictInnerWithoutLength && encoded.smaskStreamBytes) {
      const smaskId = getNextObjId();
      extraSpecs.push({ objId: smaskId, dictInnerText: encoded.smaskDictInnerWithoutLength, streamBytes: encoded.smaskStreamBytes });
      smaskClause = ` /SMask ${smaskId} 0 R`;
    }
    const imgObjId = getNextObjId();
    extraSpecs.push({
      objId: imgObjId,
      dictInnerText: `${encoded.mainDictInnerWithoutLength}${smaskClause}`,
      streamBytes: encoded.mainStreamBytes
    });
    encodedByUrl.set(dataUrl, imgObjId);
    return imgObjId;
  };
  return {
    extraSpecs,
    createPageRegistry: (): PageImageRegistry => {
      const xobjectRefs: string[] = [];
      return {
        xobjectRefs,
        registerImageUrl: (dataUrl: string): string | null => {
          const objId = resolveOrEncodeObjId(dataUrl);
          if (objId === null) return null;
          localImCounter += 1;
          const resName = `/Im${localImCounter}`;
          xobjectRefs.push(`${resName} ${objId} 0 R`);
          return resName;
        }
      };
    }
  };
}

function buildWppVectorPdfCoreSpecs(
  pageRefs: readonly string[],
  usedGlyphHex: ReadonlySet<string>,
  encoder: TextEncoder
): BinaryPdfObjectSpec[] {
  const cmapBytes = encoder.encode(buildToUnicodeCMapStream(usedGlyphHex));
  return [
    { objId: 1, dictInnerText: "/Type /Catalog /Pages 2 0 R" },
    { objId: 2, dictInnerText: `/Type /Pages /Kids [${pageRefs.join(" ")}] /Count ${pageRefs.length}` },
    { objId: 3, dictInnerText: "/Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R" },
    { objId: 4, dictInnerText: "/Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 /W [32 126 500]" },
    { objId: 5, dictInnerText: "", streamBytes: cmapBytes }
  ];
}

export function exportWppSlidesToVectorPdfBytes(
  slides: readonly WppSlideData[],
  aspectRatio: "16:9" | "4:3" = "16:9"
): Uint8Array {
  const encoder = new TextEncoder();
  const pageW = aspectRatio === "4:3" ? 720 : 842;
  const pageH = aspectRatio === "4:3" ? 540 : 474;
  const dims: PdfSlideDims = { pageW, pageH, scaleX: pageW / (aspectRatio === "4:3" ? 720 : 960), scaleY: pageH / 540 };
  const visibleSlides = slides.filter((slideItem) => !slideItem.isHidden);
  const targetSlides: readonly WppSlideData[] = visibleSlides.length > 0
    ? visibleSlides
    : [{ slideId: "empty-1", headline: "", subtitle: "", bullets: [], speakerNotes: "", layoutType: "blank" }];
  const usedGlyphHex = new Set<string>(["0020"]);
  let nextObjId = 6;
  const imgAlloc = createDeckPdfImageAllocator(() => nextObjId++);
  const pageSpecs: BinaryPdfObjectSpec[] = [];
  const pageRefs: string[] = [];
  targetSlides.forEach((sld, idx) => {
    const pageRegistry = imgAlloc.createPageRegistry();
    const streamTxt = renderSlidePageContentStream(sld, idx + 1, targetSlides.length, dims, usedGlyphHex, pageRegistry);
    const [pageObjId, streamObjId] = [nextObjId++, nextObjId++];
    pageRefs.push(`${pageObjId} 0 R`);
    const xobjPart = pageRegistry.xobjectRefs.length > 0 ? ` /XObject << ${pageRegistry.xobjectRefs.join(" ")} >>` : "";
    pageSpecs.push(
      { objId: pageObjId, dictInnerText: `/Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents ${streamObjId} 0 R /Resources << /Font << /F1 3 0 R >>${xobjPart} >>` },
      { objId: streamObjId, dictInnerText: "", streamBytes: encoder.encode(streamTxt) }
    );
  });
  return assembleBinaryPdf14Document([...buildWppVectorPdfCoreSpecs(pageRefs, usedGlyphHex, encoder), ...imgAlloc.extraSpecs, ...pageSpecs], 1);
}
