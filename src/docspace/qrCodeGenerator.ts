const SVG_NS = "http://www.w3.org/2000/svg";
const QUIET_ZONE_MODULES = 4;
const FORMAT_GENERATOR_POLY = 0x537;
const FORMAT_MASK_XOR = 0x5412;
const VERSION_GENERATOR_POLY = 0x1f25;
const LEVEL_L_FORMAT_BITS = 0b01;
const DEFAULT_MASK_PATTERN = 0;

interface QrVersionSpec {
  readonly version: number;
  readonly totalDataCodewords: number;
  readonly ecCodewordsPerBlock: number;
  readonly group1Blocks: number;
  readonly group1DataCodewords: number;
  readonly group2Blocks: number;
  readonly group2DataCodewords: number;
  readonly alignmentCenters: readonly number[];
}

const QR_LEVEL_L_SPECS: readonly QrVersionSpec[] = [
  { version: 1, totalDataCodewords: 19, ecCodewordsPerBlock: 7, group1Blocks: 1, group1DataCodewords: 19, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [] },
  { version: 2, totalDataCodewords: 34, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCodewords: 34, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 18] },
  { version: 3, totalDataCodewords: 55, ecCodewordsPerBlock: 15, group1Blocks: 1, group1DataCodewords: 55, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 22] },
  { version: 4, totalDataCodewords: 80, ecCodewordsPerBlock: 20, group1Blocks: 1, group1DataCodewords: 80, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 26] },
  { version: 5, totalDataCodewords: 108, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 108, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 30] },
  { version: 6, totalDataCodewords: 136, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 34] },
  { version: 7, totalDataCodewords: 156, ecCodewordsPerBlock: 20, group1Blocks: 2, group1DataCodewords: 78, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 22, 38] },
  { version: 8, totalDataCodewords: 194, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 97, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 24, 42] },
  { version: 9, totalDataCodewords: 232, ecCodewordsPerBlock: 30, group1Blocks: 2, group1DataCodewords: 116, group2Blocks: 0, group2DataCodewords: 0, alignmentCenters: [6, 26, 46] },
  { version: 10, totalDataCodewords: 274, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 2, group2DataCodewords: 69, alignmentCenters: [6, 28, 50] }
];

export function tryEncodeQrCodeMatrix(text: string): ReadonlyArray<ReadonlyArray<boolean>> | null {
  const payloadBytes = new TextEncoder().encode(text || " ");
  const spec = selectQrVersionSpec(payloadBytes.length);
  if (!spec) return null;
  const dataCodewords = encodeByteModeDataCodewords(payloadBytes, spec);
  const fullCodewords = buildInterleavedCodewords(dataCodewords, spec);
  const size = 17 + spec.version * 4;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  drawFunctionPatterns(modules, isFunction, spec);
  placeCodewordBitsAndMask(modules, isFunction, fullCodewords, DEFAULT_MASK_PATTERN);
  drawFormatInformation(modules, isFunction, DEFAULT_MASK_PATTERN);
  return modules;
}

export function encodeQrCodeMatrix(text: string): ReadonlyArray<ReadonlyArray<boolean>> | null {
  return tryEncodeQrCodeMatrix(text);
}

export function tryRenderQrCodeSvgElement(text: string, pixelSize = 148): SVGSVGElement | null {
  const matrix = tryEncodeQrCodeMatrix(text);
  if (!matrix) return null;
  const totalModules = matrix.length + QUIET_ZONE_MODULES * 2;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${totalModules} ${totalModules}`);
  svg.setAttribute("width", String(pixelSize));
  svg.setAttribute("height", String(pixelSize));
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("role", "img");
  const bgRect = document.createElementNS(SVG_NS, "rect");
  bgRect.setAttribute("width", String(totalModules));
  bgRect.setAttribute("height", String(totalModules));
  bgRect.setAttribute("fill", "#ffffff");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", buildQrSvgPathData(matrix));
  path.setAttribute("fill", "#0f172a");
  svg.append(bgRect, path);
  return svg;
}

export function renderQrCodeSvgElement(text: string, pixelSize = 148): SVGSVGElement {
  return tryRenderQrCodeSvgElement(text, pixelSize) ?? buildFallbackQrSvgElement(pixelSize);
}

function buildFallbackQrSvgElement(pixelSize: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 29 29");
  svg.setAttribute("width", String(pixelSize));
  svg.setAttribute("height", String(pixelSize));
  svg.setAttribute("role", "img");
  svg.dataset.qrFallback = "capacity-exceeded";
  const bgRect = document.createElementNS(SVG_NS, "rect");
  bgRect.setAttribute("width", "29");
  bgRect.setAttribute("height", "29");
  bgRect.setAttribute("fill", "var(--ds-surface-subtle, #f8fafc)");
  const borderRect = document.createElementNS(SVG_NS, "rect");
  borderRect.setAttribute("x", "3");
  borderRect.setAttribute("y", "3");
  borderRect.setAttribute("width", "23");
  borderRect.setAttribute("height", "23");
  borderRect.setAttribute("fill", "none");
  borderRect.setAttribute("stroke", "var(--ds-rule-strong, #94a3b8)");
  borderRect.setAttribute("stroke-dasharray", "2 2");
  svg.append(bgRect, borderRect);
  return svg;
}

function buildQrSvgPathData(matrix: ReadonlyArray<ReadonlyArray<boolean>>): string {
  const parts: string[] = [];
  for (let row = 0; row < matrix.length; row++) {
    const rowCells = matrix[row] ?? [];
    for (let col = 0; col < rowCells.length; col++) {
      if (rowCells[col]) {
        parts.push(`M${col + QUIET_ZONE_MODULES},${row + QUIET_ZONE_MODULES}h1v1h-1z`);
      }
    }
  }
  return parts.join("");
}

function selectQrVersionSpec(byteLength: number): QrVersionSpec | null {
  for (const spec of QR_LEVEL_L_SPECS) {
    const headerOverheadBytes = spec.version <= 9 ? 2 : 3;
    if (byteLength <= spec.totalDataCodewords - headerOverheadBytes) {
      return spec;
    }
  }
  return null;
}

function appendBitsToBuffer(bits: number[], value: number, bitLength: number): void {
  for (let shift = bitLength - 1; shift >= 0; shift--) {
    bits.push((value >>> shift) & 1);
  }
}

function encodeByteModeDataCodewords(payloadBytes: Uint8Array, spec: QrVersionSpec): number[] {
  const capacityBits = spec.totalDataCodewords * 8;
  const countBitLen = spec.version <= 9 ? 8 : 16;
  const bits: number[] = [];
  appendBitsToBuffer(bits, 0b0100, 4);
  appendBitsToBuffer(bits, payloadBytes.length, countBitLen);
  for (const byteVal of payloadBytes) {
    appendBitsToBuffer(bits, byteVal, 8);
  }
  appendBitsToBuffer(bits, 0, Math.min(4, capacityBits - bits.length));
  appendBitsToBuffer(bits, 0, (8 - (bits.length % 8)) % 8);
  const codewords: number[] = [];
  for (let idx = 0; idx < bits.length; idx += 8) {
    let byteAcc = 0;
    for (let bitOffset = 0; bitOffset < 8; bitOffset++) {
      byteAcc = (byteAcc << 1) | (bits[idx + bitOffset] ?? 0);
    }
    codewords.push(byteAcc);
  }
  let padToggle = 0;
  while (codewords.length < spec.totalDataCodewords) {
    codewords.push(padToggle % 2 === 0 ? 0xec : 0x11);
    padToggle += 1;
  }
  return codewords;
}

function gfMultiply(left: number, right: number): number {
  let product = 0;
  for (let bitIdx = 7; bitIdx >= 0; bitIdx--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    if ((right >>> bitIdx) & 1) {
      product ^= left;
    }
  }
  return product;
}

function buildReedSolomonDivisor(degree: number): number[] {
  const result = Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let step = 0; step < degree; step++) {
    for (let idx = 0; idx < degree; idx++) {
      result[idx] = gfMultiply(result[idx] ?? 0, root);
      if (idx + 1 < degree) {
        result[idx] ^= result[idx + 1] ?? 0;
      }
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function computeReedSolomonRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const remainder = Array<number>(divisor.length).fill(0);
  for (const byteVal of data) {
    const factor = byteVal ^ (remainder.shift() ?? 0);
    remainder.push(0);
    for (let idx = 0; idx < divisor.length; idx++) {
      remainder[idx] = (remainder[idx] ?? 0) ^ gfMultiply(divisor[idx] ?? 0, factor);
    }
  }
  return remainder;
}

function buildInterleavedCodewords(dataCodewords: readonly number[], spec: QrVersionSpec): number[] {
  const divisor = buildReedSolomonDivisor(spec.ecCodewordsPerBlock);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let cursor = 0;
  const totalBlocks = spec.group1Blocks + spec.group2Blocks;
  for (let blockIdx = 0; blockIdx < totalBlocks; blockIdx++) {
    const blockLen = blockIdx < spec.group1Blocks ? spec.group1DataCodewords : spec.group2DataCodewords;
    const chunk = dataCodewords.slice(cursor, cursor + blockLen);
    cursor += blockLen;
    dataBlocks.push(chunk);
    ecBlocks.push(computeReedSolomonRemainder(chunk, divisor));
  }
  const maxDataLen = Math.max(spec.group1DataCodewords, spec.group2DataCodewords);
  const interleaved: number[] = [];
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) interleaved.push(block[col] ?? 0);
    }
  }
  for (let col = 0; col < spec.ecCodewordsPerBlock; col++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[col] ?? 0);
    }
  }
  return interleaved;
}

function setFunctionModule(
  modules: boolean[][],
  isFunction: boolean[][],
  col: number,
  row: number,
  isDark: boolean
): void {
  const size = modules.length;
  if (row < 0 || row >= size || col < 0 || col >= size) return;
  modules[row][col] = isDark;
  isFunction[row][col] = true;
}

function drawFinderSquare(modules: boolean[][], isFunction: boolean[][], centerCol: number, centerRow: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunctionModule(modules, isFunction, centerCol + dx, centerRow + dy, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignmentSquare(modules: boolean[][], isFunction: boolean[][], centerCol: number, centerRow: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      setFunctionModule(modules, isFunction, centerCol + dx, centerRow + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
}

function drawFunctionPatterns(modules: boolean[][], isFunction: boolean[][], spec: QrVersionSpec): void {
  const size = modules.length;
  for (let idx = 0; idx < size; idx++) {
    setFunctionModule(modules, isFunction, 6, idx, idx % 2 === 0);
    setFunctionModule(modules, isFunction, idx, 6, idx % 2 === 0);
  }
  drawFinderSquare(modules, isFunction, 3, 3);
  drawFinderSquare(modules, isFunction, size - 4, 3);
  drawFinderSquare(modules, isFunction, 3, size - 4);
  const centers = spec.alignmentCenters;
  for (let rowIdx = 0; rowIdx < centers.length; rowIdx++) {
    for (let colIdx = 0; colIdx < centers.length; colIdx++) {
      const isCorner = (rowIdx === 0 && colIdx === 0) || (rowIdx === 0 && colIdx === centers.length - 1) || (rowIdx === centers.length - 1 && colIdx === 0);
      if (!isCorner) {
        drawAlignmentSquare(modules, isFunction, centers[colIdx] ?? 0, centers[rowIdx] ?? 0);
      }
    }
  }
  drawFormatInformation(modules, isFunction, DEFAULT_MASK_PATTERN);
  if (spec.version >= 7) {
    drawVersionInformation(modules, isFunction, spec.version);
  }
}

function drawVersionInformation(modules: boolean[][], isFunction: boolean[][], version: number): void {
  const size = modules.length;
  let rem = version << 12;
  for (let shift = 5; shift >= 0; shift--) {
    if ((rem >>> (shift + 12)) & 1) {
      rem ^= VERSION_GENERATOR_POLY << shift;
    }
  }
  const versionBits = (version << 12) | rem;
  for (let bitIdx = 0; bitIdx < 18; bitIdx++) {
    const isDark = ((versionBits >>> bitIdx) & 1) === 1;
    const major = Math.floor(bitIdx / 3);
    const minor = (bitIdx % 3) + size - 11;
    setFunctionModule(modules, isFunction, major, minor, isDark);
    setFunctionModule(modules, isFunction, minor, major, isDark);
  }
}

function computeFormatBits(maskPattern: number): number {
  const data5 = (LEVEL_L_FORMAT_BITS << 3) | maskPattern;
  let rem = data5 << 10;
  for (let shift = 4; shift >= 0; shift--) {
    if ((rem >>> (shift + 10)) & 1) {
      rem ^= FORMAT_GENERATOR_POLY << shift;
    }
  }
  return ((data5 << 10) | rem) ^ FORMAT_MASK_XOR;
}

function drawFormatInformation(modules: boolean[][], isFunction: boolean[][], maskPattern: number): void {
  const size = modules.length;
  const bits = computeFormatBits(maskPattern);
  const bitAt = (idx: number): boolean => ((bits >>> idx) & 1) === 1;
  for (let idx = 0; idx <= 5; idx++) setFunctionModule(modules, isFunction, 8, idx, bitAt(idx));
  setFunctionModule(modules, isFunction, 8, 7, bitAt(6));
  setFunctionModule(modules, isFunction, 8, 8, bitAt(7));
  setFunctionModule(modules, isFunction, 7, 8, bitAt(8));
  for (let idx = 9; idx < 15; idx++) setFunctionModule(modules, isFunction, 14 - idx, 8, bitAt(idx));
  for (let idx = 0; idx < 8; idx++) setFunctionModule(modules, isFunction, size - 1 - idx, 8, bitAt(idx));
  for (let idx = 8; idx < 15; idx++) setFunctionModule(modules, isFunction, 8, size - 15 + idx, bitAt(idx));
  setFunctionModule(modules, isFunction, 8, size - 8, true);
}

function placeCodewordBitsAndMask(
  modules: boolean[][],
  isFunction: ReadonlyArray<ReadonlyArray<boolean>>,
  codewords: readonly number[],
  maskPattern: number
): void {
  const size = modules.length;
  let bitCursor = 0;
  let isUpward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const row = isUpward ? size - 1 - step : step;
      for (let delta = 0; delta < 2; delta++) {
        const col = rightCol - delta;
        if (isFunction[row]?.[col]) continue;
        const rawBit = bitCursor < codewords.length * 8 && (((codewords[bitCursor >>> 3] ?? 0) >>> (7 - (bitCursor & 7))) & 1) === 1;
        bitCursor += 1;
        const invert = maskPattern === 0 ? (row + col) % 2 === 0 : false;
        modules[row][col] = rawBit !== invert;
      }
    }
    isUpward = !isUpward;
  }
}
