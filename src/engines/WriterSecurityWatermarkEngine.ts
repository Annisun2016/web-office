export type SecurityWatermarkMode = "tile_text" | "dot_matrix" | "composite";

export interface SecurityWatermarkOptions {
  mode: SecurityWatermarkMode;
  text?: string;
  employeeId?: string;
  employeeName?: string;
  department?: string;
  clientIp?: string;
  timestamp?: string;
  angleDeg?: number;
  fontSizePx?: number;
  fontColor?: string;
  rowGapPx?: number;
  colGapPx?: number;
  stagger?: boolean;
  dotMatrixSecret?: string;
  dotMatrixAlpha?: number;
  dotSizePx?: number;
  enableAntiTamper?: boolean;
}

const DEFAULT_ANGLE_DEG = 45;
const DEFAULT_FONT_SIZE_PX = 14;
const DEFAULT_FONT_COLOR = "rgba(0, 0, 0, 0.13)";
const DEFAULT_ROW_GAP_PX = 130;
const DEFAULT_COL_GAP_PX = 180;
const DEFAULT_DOT_ALPHA = 0.035;
const DEFAULT_DOT_SIZE_PX = 1.5;
const DOT_MATRIX_DIM = 16;
const SYNC_CORNER_SIZE = 3;
const DEFAULT_PAGE_WIDTH_PX = 794;
const DEFAULT_PAGE_HEIGHT_PX = 1123;
const DOT_MATRIX_MARGIN_START_PX = 30;
const DOT_MATRIX_MARGIN_END_PX = 20;
const DOT_MATRIX_SPACING_PX = 80;

const antiTamperObservers = new WeakMap<HTMLElement, MutationObserver>();

export function formatWatermarkTemplate(options: SecurityWatermarkOptions): string {
  if (options.text) {
    return options.text
      .replace(/{name}/g, options.employeeName || "")
      .replace(/{id}/g, options.employeeId || "")
      .replace(/{dept}/g, options.department || "")
      .replace(/{ip}/g, options.clientIp || "")
      .replace(/{date}/g, options.timestamp || "")
      .trim();
  }
  const parts: string[] = [];
  if (options.employeeName) parts.push(options.employeeName);
  if (options.employeeId) parts.push(`(${options.employeeId})`);
  if (options.department) parts.push(options.department);
  if (options.clientIp) parts.push(options.clientIp);
  if (options.timestamp) parts.push(options.timestamp);
  return parts.length > 0 ? parts.join(" ") : "机密文档 · 禁止截屏外传";
}

export function calcTileGridCoordinates(
  width: number,
  height: number,
  colGap: number,
  rowGap: number,
  isStaggered: boolean
): Array<{ x: number; y: number }> {
  const coords: Array<{ x: number; y: number }> = [];
  const startX = -colGap;
  const endX = width + colGap;
  const startY = -rowGap;
  const endY = height + rowGap;
  let rowIndex = 0;
  for (let posY = startY; posY <= endY; posY += rowGap) {
    const offsetX = isStaggered && rowIndex % 2 === 1 ? colGap / 2 : 0;
    for (let posX = startX - offsetX; posX <= endX; posX += colGap) {
      coords.push({ x: Math.round(posX), y: Math.round(posY) });
    }
    rowIndex += 1;
  }
  return coords;
}

export function generateTileTextSvg(
  width: number,
  height: number,
  options: SecurityWatermarkOptions
): string {
  const text = formatWatermarkTemplate(options);
  const angle = options.angleDeg ?? DEFAULT_ANGLE_DEG;
  const fontSize = options.fontSizePx ?? DEFAULT_FONT_SIZE_PX;
  const color = options.fontColor ?? DEFAULT_FONT_COLOR;
  const colGap = options.colGapPx ?? DEFAULT_COL_GAP_PX;
  const rowGap = options.rowGapPx ?? DEFAULT_ROW_GAP_PX;
  const isStaggered = options.stagger !== false;

  const coords = calcTileGridCoordinates(width, height, colGap, rowGap, isStaggered);
  const textItems = coords.map(
    (coordPt) =>
      `<text x="${coordPt.x}" y="${coordPt.y}" transform="rotate(${angle}, ${coordPt.x}, ${coordPt.y})" ` +
      `text-anchor="middle" dominant-baseline="central">${escapeXml(text)}</text>`
  );

  return (
    `<g class="wo-wm-tiles" fill="${color}" font-family="sans-serif" ` +
    `font-size="${fontSize}px" font-weight="600" user-select="none">\n` +
    `  ${textItems.join("\n  ")}\n` +
    `</g>`
  );
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function stringToBitArray(str: string): number[] {
  const bytes = new TextEncoder().encode(str);
  const bits: number[] = [];
  for (const byteVal of bytes) {
    for (let i = 7; i >= 0; i -= 1) {
      bits.push((byteVal >> i) & 1);
    }
  }
  return bits;
}

export function bitArrayToString(bits: readonly number[]): string {
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let byteVal = 0;
    for (let j = 0; j < 8; j += 1) {
      byteVal = (byteVal << 1) | (bits[i + j]! & 1);
    }
    bytes.push(byteVal);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function isSyncCorner(row: number, col: number, dim: number, size: number): boolean {
  const isTopLeft = row < size && col < size;
  const isTopRight = row < size && col >= dim - size;
  const isBottomLeft = row >= dim - size && col < size;
  return isTopLeft || isTopRight || isBottomLeft;
}

export function encodeStringToDotMatrix(
  payload: string,
  matrixDim = DOT_MATRIX_DIM
): boolean[][] {
  const matrix: boolean[][] = Array.from({ length: matrixDim }, () =>
    Array.from({ length: matrixDim }, () => false)
  );
  for (let i = 0; i < matrixDim; i += 1) {
    for (let j = 0; j < matrixDim; j += 1) {
      if (isSyncCorner(i, j, matrixDim, SYNC_CORNER_SIZE)) {
        matrix[i]![j] = true;
      }
    }
  }
  const bits = stringToBitArray(payload);
  let bitIdx = 0;
  for (let i = 0; i < matrixDim && bitIdx < bits.length; i += 1) {
    for (let j = 0; j < matrixDim && bitIdx < bits.length; j += 1) {
      if (!isSyncCorner(i, j, matrixDim, SYNC_CORNER_SIZE)) {
        matrix[i]![j] = bits[bitIdx] === 1;
        bitIdx += 1;
      }
    }
  }
  return matrix;
}

export function decodeDotMatrixToString(
  matrix: readonly (readonly boolean[])[],
  matrixDim = DOT_MATRIX_DIM
): string {
  const bits: number[] = [];
  for (let i = 0; i < matrixDim; i += 1) {
    for (let j = 0; j < matrixDim; j += 1) {
      if (!isSyncCorner(i, j, matrixDim, SYNC_CORNER_SIZE)) {
        bits.push(matrix[i]?.[j] ? 1 : 0);
      }
    }
  }
  return bitArrayToString(bits);
}

function collectDotMatrixCircleNodes(
  matrix: readonly (readonly boolean[])[],
  width: number,
  height: number,
  dotSize: number,
  cellStep: number
): string[] {
  const matrixWidth = DOT_MATRIX_DIM * cellStep;
  const matrixHeight = DOT_MATRIX_DIM * cellStep;
  const circles: string[] = [];
  const endX = width - matrixWidth - DOT_MATRIX_MARGIN_END_PX;
  const endY = height - matrixHeight - DOT_MATRIX_MARGIN_END_PX;
  for (let my = DOT_MATRIX_MARGIN_START_PX; my <= endY; my += matrixHeight + DOT_MATRIX_SPACING_PX) {
    for (let mx = DOT_MATRIX_MARGIN_START_PX; mx <= endX; mx += matrixWidth + DOT_MATRIX_SPACING_PX) {
      for (let i = 0; i < DOT_MATRIX_DIM; i += 1) {
        for (let j = 0; j < DOT_MATRIX_DIM; j += 1) {
          if (matrix[i]?.[j]) {
            circles.push(`<circle cx="${mx + j * cellStep}" cy="${my + i * cellStep}" r="${dotSize}" />`);
          }
        }
      }
    }
  }
  return circles;
}

export function generateDotMatrixSvg(
  width: number,
  height: number,
  options: SecurityWatermarkOptions
): string {
  const secret = options.dotMatrixSecret || options.employeeId || "CONFIDENTIAL";
  const matrix = encodeStringToDotMatrix(secret, DOT_MATRIX_DIM);
  const dotSize = options.dotSizePx ?? DEFAULT_DOT_SIZE_PX;
  const alpha = options.dotMatrixAlpha ?? DEFAULT_DOT_ALPHA;
  const cellStep = Math.max(4, Math.floor(dotSize * 3.5));
  const circles = collectDotMatrixCircleNodes(matrix, width, height, dotSize, cellStep);
  return (
    `<g class="wo-wm-dots" fill="#000000" opacity="${alpha}">\n` +
    `  ${circles.join("\n  ")}\n` +
    `</g>`
  );
}

export function buildSecurityWatermarkSvg(
  width: number,
  height: number,
  options: SecurityWatermarkOptions
): string {
  const layers: string[] = [];
  if (options.mode === "tile_text" || options.mode === "composite") {
    layers.push(generateTileTextSvg(width, height, options));
  }
  if (options.mode === "dot_matrix" || options.mode === "composite") {
    layers.push(generateDotMatrixSvg(width, height, options));
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `style="position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:9;" ` +
    `data-wo-security-watermark="1">\n` +
    `  ${layers.join("\n  ")}\n` +
    `</svg>`
  );
}

export function applySecurityWatermarkToElement(
  pageEl: HTMLElement,
  options: SecurityWatermarkOptions
): HTMLElement {
  removeSecurityWatermarks(pageEl);
  const pageWidth = pageEl.clientWidth || DEFAULT_PAGE_WIDTH_PX;
  const pageHeight = pageEl.clientHeight || DEFAULT_PAGE_HEIGHT_PX;
  const svgMarkup = buildSecurityWatermarkSvg(pageWidth, pageHeight, options);

  const container = document.createElement("div");
  container.className = "wo-security-watermark-overlay";
  container.setAttribute("data-wo-security-watermark-layer", "1");
  container.style.cssText = "position:absolute;left:0;top:0;right:0;bottom:0;pointer-events:none;overflow:hidden;z-index:9;";
  container.innerHTML = svgMarkup;
  pageEl.appendChild(container);
  return container;
}

export function applySecurityWatermarkToDocument(
  root: HTMLElement,
  options: SecurityWatermarkOptions
): void {
  antiTamperObservers.get(root)?.disconnect();
  antiTamperObservers.delete(root);
  const pages = root.querySelectorAll<HTMLElement>(".wo-page, .wo-typo-page, [data-page-index]");
  if (pages.length > 0) {
    pages.forEach((pageNode) => applySecurityWatermarkToElement(pageNode, options));
  } else {
    applySecurityWatermarkToElement(root, options);
  }
  if (options.enableAntiTamper && typeof MutationObserver !== "undefined") {
    attachAntiTamperObserver(root, options);
  }
}

export function removeSecurityWatermarks(container: HTMLElement): void {
  antiTamperObservers.get(container)?.disconnect();
  antiTamperObservers.delete(container);
  const layers = container.querySelectorAll("[data-wo-security-watermark-layer], [data-wo-security-watermark]");
  layers.forEach((layerEl) => {
    const htmlLayer = layerEl as HTMLElement;
    antiTamperObservers.get(htmlLayer)?.disconnect();
    antiTamperObservers.delete(htmlLayer);
    layerEl.remove();
  });
}

export function attachAntiTamperObserver(
  targetEl: HTMLElement,
  options: SecurityWatermarkOptions
): MutationObserver {
  antiTamperObservers.get(targetEl)?.disconnect();
  const observer = new MutationObserver(() => {
    const existing = targetEl.querySelector("[data-wo-security-watermark-layer]");
    if (!existing) {
      const pageWidth = targetEl.clientWidth || DEFAULT_PAGE_WIDTH_PX;
      const pageHeight = targetEl.clientHeight || DEFAULT_PAGE_HEIGHT_PX;
      const svgMarkup = buildSecurityWatermarkSvg(pageWidth, pageHeight, { ...options, enableAntiTamper: false });
      const overlay = document.createElement("div");
      overlay.className = "wo-security-watermark-overlay";
      overlay.setAttribute("data-wo-security-watermark-layer", "1");
      overlay.style.cssText = "position:absolute;left:0;top:0;right:0;bottom:0;pointer-events:none;overflow:hidden;z-index:9;";
      overlay.innerHTML = svgMarkup;
      targetEl.appendChild(overlay);
    }
  });
  observer.observe(targetEl, { childList: true, subtree: false });
  antiTamperObservers.set(targetEl, observer);
  return observer;
}
