export type PdfMatrix6 = [number, number, number, number, number, number];

export interface PositionedPdfTextRun {
  x: number;
  y: number;
  endX: number;
  fontSize: number;
  text: string;
}

export interface PdfFontCMapLookup {
  cmapTable: Map<number, string>;
  codeUnitBytes: 1 | 2 | 0;
  twoByteRanges: Array<{ lo: number; hi: number }>;
}

export type StreamToken =
  | { kind: "num"; val: number }
  | { kind: "name"; val: string }
  | { kind: "str"; bytes: Uint8Array; isHex: boolean }
  | { kind: "arr"; items: Array<{ bytes?: Uint8Array; isHex?: boolean; kern?: number }> }
  | { kind: "op"; val: string };

interface GraphicsStackEntry {
  ctm: PdfMatrix6;
  fontName: string;
  fontSize: number;
  leading: number;
  charSpace: number;
  wordSpace: number;
  horizScale: number;
  textRise: number;
}

interface FullPageExecState {
  ctm: PdfMatrix6;
  inBt: boolean;
  fontName: string;
  fontSize: number;
  leading: number;
  charSpace: number;
  wordSpace: number;
  horizScale: number;
  textRise: number;
  tm: PdfMatrix6;
  tlm: PdfMatrix6;
  stack: GraphicsStackEntry[];
  lastMovePt: [number, number] | null;
  vectorBoxCount: number;
  vectorOrthoLineCount: number;
}

const PDF_ROW_Y_TOLERANCE_PT = 4.5;
const PDF_TABLE_COL_GAP_PT = 24;
const COLUMN_GUTTER_MIN_PT = 10;

export function multiplyPdfMatrices(leftMat: PdfMatrix6, rightMat: PdfMatrix6): PdfMatrix6 {
  const [a1, b1, c1, d1, e1, f1] = leftMat;
  const [a2, b2, c2, d2, e2, f2] = rightMat;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2
  ];
}

function transformPointByMatrix(px: number, py: number, mat: PdfMatrix6): [number, number] {
  return [px * mat[0] + py * mat[2] + mat[4], px * mat[1] + py * mat[3] + mat[5]];
}

function readBalancedLiteralBytes(src: string, openParenIdx: number): { bytes: Uint8Array; nextIdx: number } {
  const bytes: number[] = [];
  let depth = 1;
  let pos = openParenIdx + 1;
  while (pos < src.length && depth > 0) {
    const ch = src[pos]!;
    if (ch === "\\") {
      pos += 1;
      if (pos >= src.length) break;
      const esc = src[pos]!;
      if (esc >= "0" && esc <= "7") {
        let oct = esc;
        if (pos + 1 < src.length && src[pos + 1]! >= "0" && src[pos + 1]! <= "7") oct += src[++pos];
        if (pos + 1 < src.length && src[pos + 1]! >= "0" && src[pos + 1]! <= "7") oct += src[++pos];
        bytes.push(Number.parseInt(oct, 8) & 0xff);
      } else if (esc === "n") bytes.push(0x0a);
      else if (esc === "r") bytes.push(0x0d);
      else if (esc === "t") bytes.push(0x09);
      else if (esc === "b") bytes.push(0x08);
      else if (esc === "f") bytes.push(0x0c);
      else if (esc === "\r" || esc === "\n") {
        if (esc === "\r" && src[pos + 1] === "\n") pos += 1;
      } else bytes.push(esc.charCodeAt(0) & 0xff);
      pos += 1;
      continue;
    }
    if (ch === "(") { depth += 1; bytes.push(0x28); pos += 1; continue; }
    if (ch === ")") { depth -= 1; if (depth > 0) bytes.push(0x29); pos += 1; continue; }
    bytes.push(src.charCodeAt(pos) & 0xff);
    pos += 1;
  }
  return { bytes: Uint8Array.from(bytes), nextIdx: pos };
}

function readHexBracketBytes(src: string, openAngleIdx: number): { bytes: Uint8Array; nextIdx: number } {
  const closeIdx = src.indexOf(">", openAngleIdx + 1);
  const end = closeIdx >= 0 ? closeIdx : src.length;
  let cleanHex = src.slice(openAngleIdx + 1, end).replace(/\s+/g, "");
  if (cleanHex.length % 2 === 1) cleanHex += "0";
  const bytes = new Uint8Array(cleanHex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(cleanHex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return { bytes, nextIdx: closeIdx >= 0 ? closeIdx + 1 : src.length };
}

function readTjArrayToken(src: string, openBracketIdx: number): { token: StreamToken; nextIdx: number } {
  const items: Array<{ bytes?: Uint8Array; isHex?: boolean; kern?: number }> = [];
  let pos = openBracketIdx + 1;
  while (pos < src.length) {
    const ch = src[pos]!;
    if (ch <= " ") { pos += 1; continue; }
    if (ch === "%") {
      while (pos < src.length && src[pos] !== "\n" && src[pos] !== "\r") pos += 1;
      continue;
    }
    if (ch === "]") { pos += 1; break; }
    if (ch === "(") {
      const lit = readBalancedLiteralBytes(src, pos);
      items.push({ bytes: lit.bytes, isHex: false });
      pos = lit.nextIdx;
    } else if (ch === "<" && src[pos + 1] !== "<") {
      const hex = readHexBracketBytes(src, pos);
      items.push({ bytes: hex.bytes, isHex: true });
      pos = hex.nextIdx;
    } else {
      const numMatch = src.slice(pos).match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)/);
      if (numMatch) {
        items.push({ kern: Number.parseFloat(numMatch[0]) });
        pos += numMatch[0].length;
      } else {
        pos += 1;
      }
    }
  }
  return { token: { kind: "arr", items }, nextIdx: pos };
}

function skipInlineImageDataIfBi(src: string, word: string, afterWordPos: number): number {
  if (word !== "BI") return afterWordPos;
  const eiHit = /[\s\r\n]EI(?=[\s\r\n/<([]|$)/.exec(src.slice(afterWordPos));
  return eiHit ? afterWordPos + eiHit.index + eiHit[0].length : src.length;
}

function scanWordOrNumberStreamToken(
  streamText: string,
  pos: number,
  tokens: StreamToken[]
): number {
  const wordHit = streamText.slice(pos).match(/^[^\s/<>[\]()%]+/);
  if (!wordHit) return pos + 1;
  const word = wordHit[0];
  const nextPos = skipInlineImageDataIfBi(streamText, word, pos + word.length);
  if (nextPos !== pos + word.length) return nextPos;
  const asNum = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(word) ? Number.parseFloat(word) : Number.NaN;
  tokens.push(Number.isFinite(asNum) ? { kind: "num", val: asNum } : { kind: "op", val: word });
  return nextPos;
}

export function tokenizeFullPdfContentStream(streamText: string): StreamToken[] {
  const tokens: StreamToken[] = [];
  let pos = 0;
  while (pos < streamText.length) {
    const ch = streamText[pos]!;
    if (ch <= " ") { pos += 1; continue; }
    if (ch === "%") {
      while (pos < streamText.length && streamText[pos] !== "\n" && streamText[pos] !== "\r") pos += 1;
      continue;
    }
    if (streamText.slice(pos, pos + 2) === "<<" || streamText.slice(pos, pos + 2) === ">>") {
      pos += 2;
      continue;
    }
    if (ch === "(") {
      const lit = readBalancedLiteralBytes(streamText, pos);
      tokens.push({ kind: "str", bytes: lit.bytes, isHex: false });
      pos = lit.nextIdx;
    } else if (ch === "<") {
      const hex = readHexBracketBytes(streamText, pos);
      tokens.push({ kind: "str", bytes: hex.bytes, isHex: true });
      pos = hex.nextIdx;
    } else if (ch === "[") {
      const arr = readTjArrayToken(streamText, pos);
      tokens.push(arr.token);
      pos = arr.nextIdx;
    } else if (ch === "/") {
      const nameStr = streamText.slice(pos + 1).match(/^[^\s/<>[\]()%]+/)?.[0] ?? "";
      tokens.push({ kind: "name", val: nameStr });
      pos += 1 + nameStr.length;
    } else {
      pos = scanWordOrNumberStreamToken(streamText, pos, tokens);
    }
  }
  return tokens;
}

function estimateTextAdvanceInTextSpace(text: string, fontSize: number): number {
  let emSum = 0;
  for (const ch of Array.from(text)) {
    const codePoint = ch.codePointAt(0) ?? 0x20;
    if (codePoint > 0x7f) emSum += 1.0;
    else if (codePoint === 0x20) emSum += 0.28;
    else if (codePoint >= 0x41 && codePoint <= 0x5a) emSum += 0.6;
    else emSum += 0.46;
  }
  return emSum * fontSize;
}

function applyTdToFullState(state: FullPageExecState, tx: number, ty: number): void {
  const [mA, mB, mC, mD, mE, mF] = state.tlm;
  const nextE = tx * mA + ty * mC + mE;
  const nextF = tx * mB + ty * mD + mF;
  state.tlm = [mA, mB, mC, mD, nextE, nextF];
  state.tm = [mA, mB, mC, mD, nextE, nextF];
}

function emitPositionedTextChunk(
  rawText: string,
  startTm: PdfMatrix6,
  endTm: PdfMatrix6,
  state: FullPageExecState,
  runs: PositionedPdfTextRun[],
  onWatermark: (wm: string) => void
): void {
  const trimmed = rawText.trim();
  if (!trimmed) return;
  const effStart = multiplyPdfMatrices(startTm, state.ctm);
  const effEnd = multiplyPdfMatrices(endTm, state.ctm);
  const isDiagonal = Math.abs(effStart[1]) > 0.05 && Math.abs(effStart[2]) > 0.05;
  if (isDiagonal) {
    onWatermark(trimmed);
    return;
  }
  const minX = Math.min(effStart[4], effEnd[4]);
  const maxX = Math.max(minX + 2, Math.max(effStart[4], effEnd[4]));
  const scaleFactor = Math.hypot(effStart[0], effStart[1]) || Math.hypot(effStart[2], effStart[3]) || 1;
  const effFontPt = Math.max(4, state.fontSize * scaleFactor);
  runs.push({ x: minX, y: effStart[5], endX: maxX, fontSize: effFontPt, text: trimmed });
}

function pushGraphicsStateSnapshot(state: FullPageExecState): void {
  if (state.stack.length >= 128) return;
  state.stack.push({
    ctm: [...state.ctm],
    fontName: state.fontName,
    fontSize: state.fontSize,
    leading: state.leading,
    charSpace: state.charSpace,
    wordSpace: state.wordSpace,
    horizScale: state.horizScale,
    textRise: state.textRise
  });
}

function popGraphicsStateSnapshot(state: FullPageExecState): void {
  const popped = state.stack.pop();
  if (!popped) return;
  state.ctm = popped.ctm;
  state.fontName = popped.fontName;
  state.fontSize = popped.fontSize;
  state.leading = popped.leading;
  state.charSpace = popped.charSpace;
  state.wordSpace = popped.wordSpace;
  state.horizScale = popped.horizScale;
  state.textRise = popped.textRise;
}

function handleGraphicsOrPathOp(op: string, stackOperands: readonly StreamToken[], state: FullPageExecState): boolean {
  const len = stackOperands.length;
  const readNum = (idx: number): number => (stackOperands[idx]?.kind === "num" ? (stackOperands[idx] as { kind: "num"; val: number }).val : 0);
  if (op === "q") { pushGraphicsStateSnapshot(state); return true; }
  if (op === "Q") { popGraphicsStateSnapshot(state); return true; }
  if (op === "cm" && len >= 6) {
    const deltaMat: PdfMatrix6 = [readNum(len - 6), readNum(len - 5), readNum(len - 4), readNum(len - 3), readNum(len - 2), readNum(len - 1)];
    state.ctm = multiplyPdfMatrices(deltaMat, state.ctm);
    return true;
  }
  if (op === "BT") {
    state.inBt = true;
    state.tm = [1, 0, 0, 1, 0, 0];
    state.tlm = [1, 0, 0, 1, 0, 0];
    return true;
  }
  if (op === "ET") { state.inBt = false; return true; }
  return handleVectorGridPathOp(op, stackOperands, state);
}

function handleVectorGridPathOp(op: string, stackOperands: readonly StreamToken[], state: FullPageExecState): boolean {
  const len = stackOperands.length;
  const readNum = (idx: number): number => (stackOperands[idx]?.kind === "num" ? (stackOperands[idx] as { kind: "num"; val: number }).val : 0);
  if (op === "re" && len >= 4) {
    const [x0, y0] = transformPointByMatrix(readNum(len - 4), readNum(len - 3), state.ctm);
    const [x1, y1] = transformPointByMatrix(readNum(len - 4) + readNum(len - 2), readNum(len - 3) + readNum(len - 1), state.ctm);
    const widthPt = Math.abs(x1 - x0);
    const heightPt = Math.abs(y1 - y0);
    if (widthPt >= 10 && heightPt >= 8 && (widthPt < 530 || heightPt < 720)) {
      state.vectorBoxCount += 1;
    }
    return true;
  }
  if (op === "m" && len >= 2) {
    state.lastMovePt = transformPointByMatrix(readNum(len - 2), readNum(len - 1), state.ctm);
    return true;
  }
  if (op === "l" && len >= 2) {
    const nextPt = transformPointByMatrix(readNum(len - 2), readNum(len - 1), state.ctm);
    if (state.lastMovePt) {
      const dx = Math.abs(nextPt[0] - state.lastMovePt[0]);
      const dy = Math.abs(nextPt[1] - state.lastMovePt[1]);
      if ((dx >= 20 && dy <= 1.5) || (dy >= 14 && dx <= 1.5)) state.vectorOrthoLineCount += 1;
    }
    state.lastMovePt = nextPt;
    return true;
  }
  return false;
}

function handleTextStateScalarOp(op: string, stackOperands: readonly StreamToken[], state: FullPageExecState): boolean {
  const len = stackOperands.length;
  if (len < 1 || stackOperands[len - 1]?.kind !== "num") return false;
  const numVal = (stackOperands[len - 1] as { kind: "num"; val: number }).val;
  if (op === "TL") { state.leading = numVal; return true; }
  if (op === "Tc") { state.charSpace = numVal; return true; }
  if (op === "Tw") { state.wordSpace = numVal; return true; }
  if (op === "Tz") { state.horizScale = numVal > 0 ? numVal : 100; return true; }
  if (op === "Ts") { state.textRise = numVal; return true; }
  return false;
}

function computeTextAdvanceWithPdfState(text: string, state: FullPageExecState): number {
  const baseAdv = estimateTextAdvanceInTextSpace(text, state.fontSize);
  const chars = Array.from(text);
  let spaceCount = 0;
  for (const ch of chars) {
    if (ch === " ") spaceCount += 1;
  }
  const scaledRatio = state.horizScale > 0 ? state.horizScale / 100 : 1;
  return (baseAdv + state.charSpace * chars.length + state.wordSpace * spaceCount) * scaledRatio;
}

function handleTextPositionOrFontOp(op: string, stackOperands: readonly StreamToken[], state: FullPageExecState): boolean {
  const len = stackOperands.length;
  if (op === "Tf" && len >= 2) {
    const szTok = stackOperands[len - 1];
    const fnTok = stackOperands[len - 2];
    if (fnTok?.kind === "name") state.fontName = fnTok.val;
    if (szTok?.kind === "num" && szTok.val > 0) state.fontSize = szTok.val;
    return true;
  }
  if (handleTextStateScalarOp(op, stackOperands, state)) return true;
  if (op === "Tm" && len >= 6) {
    const nums = stackOperands.slice(len - 6).map((item) => (item.kind === "num" ? item.val : 0));
    state.tm = [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!, nums[5]!];
    state.tlm = [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!, nums[5]!];
    return true;
  }
  if ((op === "Td" || op === "TD") && len >= 2) {
    const tx = stackOperands[len - 2]?.kind === "num" ? (stackOperands[len - 2] as { kind: "num"; val: number }).val : 0;
    const ty = stackOperands[len - 1]?.kind === "num" ? (stackOperands[len - 1] as { kind: "num"; val: number }).val : 0;
    if (op === "TD") state.leading = -ty;
    applyTdToFullState(state, tx, ty);
    return true;
  }
  if (op === "T*") {
    applyTdToFullState(state, 0, -state.leading);
    return true;
  }
  return false;
}

function processTjArrayWithCtm(
  items: ReadonlyArray<{ bytes?: Uint8Array; isHex?: boolean; kern?: number }>,
  decodeBytes: (bytes: Uint8Array, isHex: boolean) => string,
  state: FullPageExecState,
  runs: PositionedPdfTextRun[],
  onWatermark: (wm: string) => void
): void {
  let buf = "";
  let bufStartTm: PdfMatrix6 = [...state.tm];
  const flushBuf = (): void => {
    if (buf.trim()) emitPositionedTextChunk(buf, bufStartTm, state.tm, state, runs, onWatermark);
    buf = "";
  };
  for (const item of items) {
    if (item.bytes !== undefined) {
      const seg = decodeBytes(item.bytes, Boolean(item.isHex));
      if (!buf) bufStartTm = [...state.tm];
      buf += seg;
      const adv = computeTextAdvanceWithPdfState(seg, state);
      state.tm[4] += adv * state.tm[0];
      state.tm[5] += adv * state.tm[1];
    } else if (item.kern !== undefined) {
      const shiftEm = -item.kern / 1000;
      const scaledRatio = state.horizScale > 0 ? state.horizScale / 100 : 1;
      const deltaText = shiftEm * state.fontSize * scaledRatio;
      if (shiftEm >= 1.8) {
        flushBuf();
      } else if (shiftEm >= 0.18 && buf.length > 0 && !buf.endsWith(" ")) {
        buf += " ";
      }
      state.tm[4] += deltaText * state.tm[0];
      state.tm[5] += deltaText * state.tm[1];
    }
  }
  flushBuf();
}

function executeTextShowingOp(
  op: string,
  operandStack: readonly StreamToken[],
  state: FullPageExecState,
  decodeBytesForFont: (rawBytes: Uint8Array, fontName: string, isHex: boolean) => string,
  runs: PositionedPdfTextRun[],
  onWatermark: (wm: string) => void
): void {
  const len = operandStack.length;
  if ((op === "Tj" || op === "'" || op === '"') && len >= 1) {
    if (op === '"' && len >= 3) {
      if (operandStack[len - 3]?.kind === "num") state.wordSpace = (operandStack[len - 3] as { kind: "num"; val: number }).val;
      if (operandStack[len - 2]?.kind === "num") state.charSpace = (operandStack[len - 2] as { kind: "num"; val: number }).val;
    }
    if (op === "'" || op === '"') applyTdToFullState(state, 0, -state.leading);
    const strTok = operandStack[len - 1];
    if (strTok?.kind === "str") {
      const decodedTxt = decodeBytesForFont(strTok.bytes, state.fontName, strTok.isHex);
      const beforeTm: PdfMatrix6 = [...state.tm];
      const adv = computeTextAdvanceWithPdfState(decodedTxt, state);
      state.tm[4] += adv * state.tm[0];
      state.tm[5] += adv * state.tm[1];
      const riseBeforeTm: PdfMatrix6 = [beforeTm[0], beforeTm[1], beforeTm[2], beforeTm[3], beforeTm[4], beforeTm[5] + state.textRise];
      const riseAfterTm: PdfMatrix6 = [state.tm[0], state.tm[1], state.tm[2], state.tm[3], state.tm[4], state.tm[5] + state.textRise];
      emitPositionedTextChunk(decodedTxt, riseBeforeTm, riseAfterTm, state, runs, onWatermark);
    }
    return;
  }
  if (op === "TJ" && len >= 1 && operandStack[len - 1]?.kind === "arr") {
    const arrTok = operandStack[len - 1] as Extract<StreamToken, { kind: "arr" }>;
    processTjArrayWithCtm(
      arrTok.items,
      (rawBytes, isHex) => decodeBytesForFont(rawBytes, state.fontName, isHex),
      state,
      runs,
      onWatermark
    );
  }
}

export function extractPositionedRunsWithCtmStack(
  contentStream: string,
  decodeBytesForFont: (rawBytes: Uint8Array, fontName: string, isHex: boolean) => string
): { runs: PositionedPdfTextRun[]; watermarkText?: string; hasVectorGrid: boolean } {
  const tokens = tokenizeFullPdfContentStream(contentStream);
  const state: FullPageExecState = {
    ctm: [1, 0, 0, 1, 0, 0], inBt: false, fontName: "", fontSize: 12, leading: 0,
    charSpace: 0, wordSpace: 0, horizScale: 100, textRise: 0,
    tm: [1, 0, 0, 1, 0, 0], tlm: [1, 0, 0, 1, 0, 0], stack: [], lastMovePt: null,
    vectorBoxCount: 0, vectorOrthoLineCount: 0
  };
  const runs: PositionedPdfTextRun[] = [];
  let watermarkText: string | undefined;
  const operandStack: StreamToken[] = [];
  for (const tok of tokens) {
    if (tok.kind !== "op") {
      operandStack.push(tok);
      continue;
    }
    if (!handleGraphicsOrPathOp(tok.val, operandStack, state) && !handleTextPositionOrFontOp(tok.val, operandStack, state)) {
      executeTextShowingOp(tok.val, operandStack, state, decodeBytesForFont, runs, (wm) => { watermarkText = wm; });
    }
    operandStack.length = 0;
  }
  const hasVectorGrid = state.vectorBoxCount >= 2 || state.vectorOrthoLineCount >= 4;
  return { runs, watermarkText, hasVectorGrid };
}

interface ClusteredTextLine {
  y: number;
  minX: number;
  maxX: number;
  fontSize: number;
  cols: string[];
  joinedText: string;
}

function clusterRunsIntoHorizontalLines(
  runs: readonly PositionedPdfTextRun[],
  splitTableCols: boolean
): ClusteredTextLine[] {
  if (runs.length === 0) return [];
  const sorted = [...runs].sort((left, right) =>
    Math.abs(right.y - left.y) > PDF_ROW_Y_TOLERANCE_PT ? right.y - left.y : left.x - right.x
  );
  const rawClusters: PositionedPdfTextRun[][] = [];
  for (const run of sorted) {
    const prev = rawClusters[rawClusters.length - 1];
    if (prev && Math.abs(prev[0]!.y - run.y) <= PDF_ROW_Y_TOLERANCE_PT) prev.push(run);
    else rawClusters.push([run]);
  }
  return rawClusters.map((lineRuns) => {
    lineRuns.sort((leftRun, rightRun) => leftRun.x - rightRun.x);
    const cols: string[] = [lineRuns[0]!.text];
    let maxFontPt = lineRuns[0]!.fontSize;
    for (let i = 1; i < lineRuns.length; i += 1) {
      const prevRun = lineRuns[i - 1]!;
      const curRun = lineRuns[i]!;
      if (curRun.fontSize > maxFontPt) maxFontPt = curRun.fontSize;
      const gap = curRun.x - prevRun.endX;
      if (splitTableCols && gap >= PDF_TABLE_COL_GAP_PT) {
        cols.push(curRun.text);
      } else {
        cols[cols.length - 1] += gap > 1.5 ? ` ${curRun.text}` : curRun.text;
      }
    }
    const minX = Math.min(...lineRuns.map((item) => item.x));
    const maxX = Math.max(...lineRuns.map((item) => item.endX));
    return { y: lineRuns[0]!.y, minX, maxX, fontSize: maxFontPt, cols, joinedText: cols.join("   ") };
  });
}

function isCjkChar(charStr: string | undefined): boolean {
  if (!charStr) return false;
  const cp = charStr.codePointAt(0) ?? 0;
  return (cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xffef);
}

function joinWrappedParagraphTexts(prevText: string, nextText: string): string {
  const cleanPrev = prevText.trimEnd();
  const cleanNext = nextText.trimStart();
  if (!cleanPrev) return cleanNext;
  if (!cleanNext) return cleanPrev;
  if (/[A-Za-z]-$/.test(cleanPrev) && /^[a-z]/.test(cleanNext)) {
    return `${cleanPrev.slice(0, -1)}${cleanNext}`;
  }
  const lastCh = Array.from(cleanPrev).pop();
  const firstCh = Array.from(cleanNext)[0];
  if (isCjkChar(lastCh) || isCjkChar(firstCh)) {
    return `${cleanPrev}${cleanNext}`;
  }
  return `${cleanPrev} ${cleanNext}`;
}

function canMergeAdjacentProseLines(
  prev: ClusteredTextLine,
  curr: ClusteredTextLine,
  colLeft: number,
  colSpan: number
): boolean {
  if (prev.cols.length !== 1 || curr.cols.length !== 1 || colSpan < 76) return false;
  const verticalGap = prev.y - curr.y;
  const refFont = Math.max(prev.fontSize, curr.fontSize);
  if (verticalGap <= PDF_ROW_Y_TOLERANCE_PT || verticalGap > refFont * 2.15) return false;
  if (Math.abs(prev.fontSize - curr.fontSize) > 1.5) return false;
  if (prev.maxX < colLeft + colSpan * 0.68) return false;
  if (curr.minX > prev.minX + refFont * 1.4) return false;
  if (/^(?:[•·\-*]|\d+[.)、]|[（(]\d+[)）])\s*/.test(curr.joinedText)) return false;
  if (/[。！？!?；;:：]$/.test(prev.joinedText.trim()) && prev.maxX < colLeft + colSpan * 0.88) return false;
  return true;
}

function mergeWrappedLinesInBlock(
  lines: readonly ClusteredTextLine[],
  hasVectorGrid: boolean
): { paragraphs: string[]; tableRows: string[][] } {
  const paragraphs: string[] = [];
  const tableRows: string[][] = [];
  if (lines.length === 0) return { paragraphs, tableRows };
  const singleColLines = lines.filter((ln) => ln.cols.length === 1);
  const colLeft = singleColLines.length > 0 ? Math.min(...singleColLines.map((ln) => ln.minX)) : 0;
  const colRight = singleColLines.length > 0 ? Math.max(...singleColLines.map((ln) => ln.maxX)) : 0;
  const colSpan = colRight - colLeft;

  let pendingLine: ClusteredTextLine | undefined;
  for (const line of lines) {
    if (line.cols.length >= 2) tableRows.push(line.cols);
    if (!hasVectorGrid && pendingLine !== undefined && canMergeAdjacentProseLines(pendingLine, line, colLeft, colSpan)) {
      pendingLine = {
        y: line.y,
        minX: Math.min(pendingLine.minX, line.minX),
        maxX: Math.max(pendingLine.maxX, line.maxX),
        fontSize: pendingLine.fontSize,
        cols: [joinWrappedParagraphTexts(pendingLine.joinedText, line.joinedText)],
        joinedText: joinWrappedParagraphTexts(pendingLine.joinedText, line.joinedText)
      };
      continue;
    }
    if (pendingLine !== undefined) paragraphs.push(pendingLine.joinedText);
    pendingLine = { ...line };
  }
  if (pendingLine !== undefined) paragraphs.push(pendingLine.joinedText);
  return { paragraphs, tableRows };
}

function findVerticalColumnGutterMidpoints(
  bodyRuns: readonly PositionedPdfTextRun[],
  minBoundX: number,
  maxBoundX: number
): number[] {
  const totalSpan = maxBoundX - minBoundX;
  if (totalSpan < 190 || bodyRuns.length < 2) return [];
  const intervals = bodyRuns
    .map((run) => ({ start: run.x, end: run.endX }))
    .sort((left, right) => (left.start !== right.start ? left.start - right.start : left.end - right.end));
  const merged: Array<{ start: number; end: number }> = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end + 1) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ start: iv.start, end: iv.end });
    }
  }
  const innerLo = minBoundX + totalSpan * 0.2;
  const innerHi = maxBoundX - totalSpan * 0.2;
  const midpoints: number[] = [];
  for (let i = 1; i < merged.length; i += 1) {
    const gapStart = merged[i - 1]!.end;
    const gapEnd = merged[i]!.start;
    if (gapEnd - gapStart >= COLUMN_GUTTER_MIN_PT && gapStart >= innerLo && gapEnd <= innerHi) {
      midpoints.push((gapStart + gapEnd) / 2);
    }
  }
  return midpoints.slice(0, 3);
}

function looksLikeMultiColumnProseBuckets(buckets: ReadonlyArray<readonly PositionedPdfTextRun[]>): boolean {
  if (buckets.length < 2 || buckets.some((col) => col.length === 0)) return false;
  const lineSets = buckets.map((col) => clusterRunsIntoHorizontalLines(col, false));
  const hasMultiRowsInAnyCol = lineSets.some((lines) => lines.length >= 2);
  const hasWideProseLine = lineSets.some((lines) =>
    lines.some((ln) => ln.maxX - ln.minX >= 72 || Array.from(ln.joinedText).length >= 10)
  );
  const unequalLineCounts = new Set(lineSets.map((lines) => lines.length)).size > 1;
  return hasWideProseLine || (hasMultiRowsInAnyCol && unequalLineCounts);
}

function hasMidBandColumnGapInRow(
  rowRuns: readonly PositionedPdfTextRun[],
  innerLo: number,
  innerHi: number
): boolean {
  if (rowRuns.length < 2) return false;
  const sorted = [...rowRuns].sort((left, right) => left.x - right.x);
  let curEnd = sorted[0]!.endX;
  for (let i = 1; i < sorted.length; i += 1) {
    const nxt = sorted[i]!;
    if (nxt.x - curEnd >= COLUMN_GUTTER_MIN_PT && curEnd >= innerLo && nxt.x <= innerHi) {
      return true;
    }
    curEnd = Math.max(curEnd, nxt.endX);
  }
  return false;
}

function partitionHeaderBodyFooterRuns(runs: readonly PositionedPdfTextRun[]): {
  headerRuns: PositionedPdfTextRun[];
  bodyRuns: PositionedPdfTextRun[];
  footerRuns: PositionedPdfTextRun[];
  minX: number;
  maxX: number;
} {
  const minX = Math.min(...runs.map((item) => item.x));
  const maxX = Math.max(...runs.map((item) => item.endX));
  const span = maxX - minX;
  const coarseLines = clusterRunsIntoHorizontalLines(runs, true);
  if (span < 190 || coarseLines.length < 2) {
    return { headerRuns: [], bodyRuns: [...runs], footerRuns: [], minX, maxX };
  }
  const innerLo = minX + span * 0.2;
  const innerHi = maxX - span * 0.2;
  const isFullSpanBanner = (ln: ClusteredTextLine): boolean => {
    if (ln.cols.length !== 1 || ln.maxX - ln.minX <= span * 0.65) return false;
    const nearRuns = runs.filter((run) => Math.abs(run.y - ln.y) <= PDF_ROW_Y_TOLERANCE_PT * 1.5);
    return !hasMidBandColumnGapInRow(nearRuns, innerLo, innerHi);
  };
  let topCutY = Number.POSITIVE_INFINITY;
  let idxTop = 0;
  while (idxTop < coarseLines.length && isFullSpanBanner(coarseLines[idxTop]!)) {
    topCutY = coarseLines[idxTop]!.y - PDF_ROW_Y_TOLERANCE_PT;
    idxTop += 1;
  }
  let botCutY = Number.NEGATIVE_INFINITY;
  let idxBot = coarseLines.length - 1;
  while (idxBot > idxTop && isFullSpanBanner(coarseLines[idxBot]!)) {
    botCutY = coarseLines[idxBot]!.y + PDF_ROW_Y_TOLERANCE_PT;
    idxBot -= 1;
  }
  const headerRuns = runs.filter((run) => run.y > topCutY);
  const footerRuns = runs.filter((run) => run.y <= topCutY && run.y < botCutY);
  const bodyRuns = runs.filter((run) => run.y <= topCutY && run.y >= botCutY);
  return { headerRuns, bodyRuns, footerRuns, minX, maxX };
}

export function reconstructMultiColumnPdfLayout(
  runs: readonly PositionedPdfTextRun[],
  hasVectorGrid = false
): { paragraphs: string[]; tableRows: string[][] } {
  if (runs.length === 0) return { paragraphs: [], tableRows: [] };
  if (!hasVectorGrid && runs.length >= 2) {
    const { headerRuns, bodyRuns, footerRuns, minX, maxX } = partitionHeaderBodyFooterRuns(runs);
    const gutters = findVerticalColumnGutterMidpoints(bodyRuns, minX, maxX);
    if (gutters.length > 0) {
      const buckets: PositionedPdfTextRun[][] = Array.from({ length: gutters.length + 1 }, () => []);
      for (const run of bodyRuns) {
        const midX = (run.x + run.endX) / 2;
        const colIdx = gutters.findIndex((cutX) => midX < cutX);
        buckets[colIdx < 0 ? gutters.length : colIdx]!.push(run);
      }
      if (looksLikeMultiColumnProseBuckets(buckets)) {
        const allParagraphs: string[] = [];
        if (headerRuns.length > 0) {
          allParagraphs.push(...mergeWrappedLinesInBlock(clusterRunsIntoHorizontalLines(headerRuns, false), false).paragraphs);
        }
        for (const colRuns of buckets) {
          const colLines = clusterRunsIntoHorizontalLines(colRuns, false);
          allParagraphs.push(...mergeWrappedLinesInBlock(colLines, false).paragraphs);
        }
        if (footerRuns.length > 0) {
          allParagraphs.push(...mergeWrappedLinesInBlock(clusterRunsIntoHorizontalLines(footerRuns, false), false).paragraphs);
        }
        return { paragraphs: allParagraphs, tableRows: [] };
      }
    }
  }
  const singleFlowLines = clusterRunsIntoHorizontalLines(runs, true);
  return mergeWrappedLinesInBlock(singleFlowLines, hasVectorGrid);
}
