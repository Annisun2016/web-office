/**
 * 触控屏双指缩放（Pinch-to-Zoom）、手写笔压感宽度映射与 @media print 混合纸张方向直打样式引擎。
 */

const PRINT_STYLE_ID = "wo-hybrid-media-print-style";

/** E5-01: 注入浏览器原生打印（window.print）样式表，隔离壳层 UI 并支持纵横混合纸张方向。 */
export function ensureHybridMediaPrintStylesInjected(): void {
  if (typeof document === "undefined" || document.getElementById(PRINT_STYLE_ID)) return;
  const styleEl = document.createElement("style");
  styleEl.id = PRINT_STYLE_ID;
  styleEl.textContent = [
    "@page { margin: 12mm; }",
    "@page wo-portrait { size: A4 portrait; }",
    "@page wo-landscape { size: A4 landscape; }",
    "@media print {",
    "  .shell-header, .ribbon-ribbon-wrapper, .shell-status-bar, .wo-macro-drawer, .wo-modal-backdrop, [data-wo-slicer-card], [data-wo-smartart-toolbar] { display: none !important; }",
    "  body, html { background: #fff !important; overflow: visible !important; }",
    "  [data-wo-page-orient='portrait'] { page: wo-portrait; break-after: page; }",
    "  [data-wo-page-orient='landscape'] { page: wo-landscape; break-after: page; }",
    "}"
  ].join("\n");
  document.head.appendChild(styleEl);
}

/** E5-01: 根据 PointerEvent 手写笔压感值（0..1）映射平滑动态墨迹线宽。 */
export function computeStylusPressureStrokeWidth(
  baseWidthPx: number,
  pressure: number,
  pointerType: string = "pen"
): number {
  const safeBase = Math.max(0.5, baseWidthPx);
  if (pointerType !== "pen" || !Number.isFinite(pressure) || pressure <= 0) return safeBase;
  const clamped = Math.max(0.1, Math.min(1, pressure));
  return Number((safeBase * (0.45 + clamped * 1.1)).toFixed(2));
}

/** E5-01: 计算双指触控间距并换算相对缩放百分比（Pinch-to-Zoom）。 */
export function computePinchZoomPercent(
  initialDistancePx: number,
  currentDistancePx: number,
  initialZoomPercent: number,
  minZoom = 25,
  maxZoom = 400
): number {
  if (initialDistancePx <= 0 || currentDistancePx <= 0) return initialZoomPercent;
  const scaled = Math.round(initialZoomPercent * (currentDistancePx / initialDistancePx));
  return Math.max(minZoom, Math.min(maxZoom, scaled));
}

/** E5-01: 为指定画布容器绑定双指捏合缩放手势，返回清理函数。 */
export function bindPinchToZoomGesture(
  target: HTMLElement,
  getCurrentZoom: () => number,
  onZoomChange: (nextZoom: number) => void
): () => void {
  let startDist = 0;
  let startZoom = 100;
  const distOf = (touches: TouchList): number => {
    const dx = touches[0]!.clientX - touches[1]!.clientX;
    const dy = touches[0]!.clientY - touches[1]!.clientY;
    return Math.hypot(dx, dy);
  };
  const onTouchStart = (ev: TouchEvent): void => {
    if (ev.touches.length === 2) {
      startDist = distOf(ev.touches);
      startZoom = getCurrentZoom();
    }
  };
  const onTouchMove = (ev: TouchEvent): void => {
    if (ev.touches.length === 2 && startDist > 0) {
      ev.preventDefault();
      onZoomChange(computePinchZoomPercent(startDist, distOf(ev.touches), startZoom));
    }
  };
  const onTouchEnd = (): void => { startDist = 0; };
  target.addEventListener("touchstart", onTouchStart, { passive: true });
  target.addEventListener("touchmove", onTouchMove, { passive: false });
  target.addEventListener("touchend", onTouchEnd, { passive: true });
  return () => {
    target.removeEventListener("touchstart", onTouchStart);
    target.removeEventListener("touchmove", onTouchMove);
    target.removeEventListener("touchend", onTouchEnd);
  };
}
