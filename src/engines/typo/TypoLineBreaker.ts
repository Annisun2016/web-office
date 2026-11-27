import { splitAtomToFit } from "./TypoAtomizer";
import { tryHyphenateAtom, SOFT_HYPHEN } from "./TypoHyphenation";
import type { TypoTextMeasurer } from "./TypoFontMetrics";
import { isOpenCompressiblePunct } from "./TypoKinsokuTables";
import type { TypoAtom, TypoTabStop } from "./TypoModel";
import { TYPO_EPSILON_TW } from "./TypoUnits";

/**
 * 贪心逐行折行 (first-fit)，规则顺序：
 *   1. 行尾空格不参与溢出判断，始终留在本行末尾；
 *   2. overflowPunct：溢出的可悬挂句读标点 (、。，．：；) 悬挂于边界外，前提是其后一个字符本身可以作行首；
 *   3. kinsoku 推出 (push-out)：自溢出点向前寻找第一个合法断点，新行首不得为「后置标点」、旧行尾不得为「前置标点」；
 *   4. 找不到合法断点时在溢出点强制断行；单个西文词宽于整行时按字符紧急切分。
 */

export interface TypoBreakContext {
  measurer: TypoTextMeasurer;
  kinsoku: boolean;
  overflowPunct: boolean;
  defaultTabStopTw: number;
  tabStops?: readonly TypoTabStop[];
  autoHyphenation?: boolean;
  compressPunctuation?: boolean;
}

export interface TypoLineSlice {
  start: number;
  end: number;
  hangsLastAtom: boolean;
  endsWithLineBreak: boolean;
}

export interface TypoLineFrame {
  availableTw: number;
  /** 行框左端相对栏左边界的偏移，用于计算默认制表位。 */
  leftTw: number;
}

export function resolveEffectiveLeadCompressTw(
  atom: TypoAtom,
  isLineStart: boolean,
  compressPunctuation = false
): number {
  if (atom.compressLeadTw > 0) return atom.compressLeadTw;
  if (isLineStart && compressPunctuation && isOpenCompressiblePunct(atom.text)) {
    return Math.round(atom.advanceTw / 2);
  }
  return 0;
}

export function atomWidthTw(atom: TypoAtom, isLineStart: boolean, compressPunctuation = false): number {
  const autoSpace = isLineStart ? 0 : atom.autoSpaceBeforeTw;
  const leadCompressTw = resolveEffectiveLeadCompressTw(atom, isLineStart, compressPunctuation);
  return autoSpace + atom.advanceTw - leadCompressTw - atom.compressTrailTw;
}

export interface FollowingSegmentMetrics {
  totalTw: number;
  beforeDotTw: number;
}

export function measureTabFollowingSegmentMetrics(
  atoms: readonly TypoAtom[],
  fromIdx: number,
  endIdx: number,
  compressPunctuation = false
): FollowingSegmentMetrics {
  let contentEndIdx = fromIdx;
  while (contentEndIdx < endIdx) {
    const curKind = atoms[contentEndIdx].kind;
    if (curKind === "tab" || curKind === "lineBreak") break;
    contentEndIdx += 1;
  }
  while (contentEndIdx > fromIdx && atoms[contentEndIdx - 1].kind === "space") {
    contentEndIdx -= 1;
  }
  let totalTw = 0;
  let beforeDotTw: number | null = null;
  for (let i = fromIdx; i < contentEndIdx; i += 1) {
    const atom = atoms[i];
    const stepWidth = atomWidthTw(atom, false, compressPunctuation);
    const halfDotIdx = atom.text.indexOf(".");
    const fullDotIdx = atom.text.indexOf("．");
    const dotPos = halfDotIdx >= 0 && fullDotIdx >= 0 ? Math.min(halfDotIdx, fullDotIdx) : Math.max(halfDotIdx, fullDotIdx);
    if (beforeDotTw === null && dotPos >= 0) {
      beforeDotTw = totalTw + (dotPos / Math.max(1, atom.text.length)) * stepWidth;
    }
    totalTw += stepWidth;
  }
  return { totalTw, beforeDotTw: beforeDotTw ?? totalTw };
}

export function resolveTabAdvance(
  lineLeftTw: number,
  xInLineTw: number,
  defaultTabStopTw: number,
  customStops?: readonly TypoTabStop[],
  followingMetrics: FollowingSegmentMetrics | number = 0
): { widthTw: number; leader: NonNullable<TypoTabStop["leader"]> } {
  const absX = lineLeftTw + xInLineTw;
  const totalTw = typeof followingMetrics === "number" ? followingMetrics : followingMetrics.totalTw;
  const beforeDotTw = typeof followingMetrics === "number" ? followingMetrics : followingMetrics.beforeDotTw;
  if (customStops && customStops.length > 0) {
    for (const stop of customStops) {
      if (stop.posTw > absX + TYPO_EPSILON_TW) {
        const alignShift =
          stop.align === "right"
            ? totalTw
            : stop.align === "decimal"
              ? beforeDotTw
              : stop.align === "center"
                ? totalTw / 2
                : 0;
        const candidateTw = stop.posTw - absX - alignShift;
        if (alignShift > 0 && candidateTw < -TYPO_EPSILON_TW) continue;
        return {
          widthTw: alignShift > 0 ? Math.max(0, candidateTw) : Math.max(20, candidateTw),
          leader: stop.leader ?? "none"
        };
      }
    }
  }
  const safeDefaultTw = Math.max(20, defaultTabStopTw);
  const nextStop = (Math.floor(absX / safeDefaultTw + TYPO_EPSILON_TW) + 1) * safeDefaultTw;
  return { widthTw: nextStop - absX, leader: "none" };
}

/** 默认制表位自栏左边界起每 defaultTabStop 一个；恰好落在制表位上时跳到下一个。 */
export function tabWidthTw(
  lineLeftTw: number,
  xInLineTw: number,
  tabStopTw: number,
  customStops?: readonly TypoTabStop[],
  followingMetrics: FollowingSegmentMetrics | number = 0
): number {
  return resolveTabAdvance(lineLeftTw, xInLineTw, tabStopTw, customStops, followingMetrics).widthTw;
}

function isValidBreakBefore(atoms: TypoAtom[], breakIdx: number, ctx: TypoBreakContext): boolean {
  const prev = atoms[breakIdx - 1];
  const next = atoms[breakIdx];
  if (prev.glueToNext || next.kind === "space") return false;
  if (ctx.kinsoku && (next.noLineStart || prev.noLineEnd)) return false;
  return true;
}

function canHangAt(atoms: TypoAtom[], i: number, ctx: TypoBreakContext): boolean {
  if (!ctx.overflowPunct || !atoms[i].hangable) return false;
  const after = atoms[i + 1];
  if (!after) return true;
  return !(ctx.kinsoku && after.noLineStart) && after.kind !== "space";
}

function resolveOverflow(atoms: TypoAtom[], start: number, i: number, ctx: TypoBreakContext): TypoLineSlice {
  if (canHangAt(atoms, i, ctx)) {
    return { start, end: i + 1, hangsLastAtom: true, endsWithLineBreak: false };
  }
  for (let breakIdx = i; breakIdx > start; breakIdx -= 1) {
    if (isValidBreakBefore(atoms, breakIdx, ctx)) {
      return { start, end: breakIdx, hangsLastAtom: false, endsWithLineBreak: false };
    }
  }
  return { start, end: i, hangsLastAtom: false, endsWithLineBreak: false };
}

function handleFirstAtomOverflow(atoms: TypoAtom[], i: number, frame: TypoLineFrame, ctx: TypoBreakContext): TypoLineSlice {
  const parts = splitAtomToFit(atoms[i], frame.availableTw, ctx.measurer);
  if (parts) atoms.splice(i, 1, parts[0], parts[1]);
  return { start: i, end: i + 1, hangsLastAtom: false, endsWithLineBreak: false };
}

/** 从 start 开始排出一行；会就地切分过宽的西文原子。 */
export function fitTypoLine(atoms: TypoAtom[], start: number, frame: TypoLineFrame, ctx: TypoBreakContext): TypoLineSlice {
  let curXTw = 0;
  for (let i = start; i < atoms.length; i += 1) {
    const atom = atoms[i];
    if (atom.kind === "lineBreak") {
      return { start, end: i + 1, hangsLastAtom: false, endsWithLineBreak: true };
    }
    const segMetrics = atom.kind === "tab" && ctx.tabStops?.length
      ? measureTabFollowingSegmentMetrics(atoms, i + 1, atoms.length, Boolean(ctx.compressPunctuation))
      : 0;
    const advanceTw = atom.kind === "tab"
      ? tabWidthTw(frame.leftTw, curXTw, ctx.defaultTabStopTw, ctx.tabStops, segMetrics)
      : atomWidthTw(atom, i === start, Boolean(ctx.compressPunctuation));
    if (atom.kind === "space" || curXTw + advanceTw <= frame.availableTw + TYPO_EPSILON_TW) {
      curXTw += advanceTw;
      continue;
    }
    const remainingTw = frame.availableTw - curXTw;
    if ((ctx.autoHyphenation || atom.text.includes(SOFT_HYPHEN)) && remainingTw > 300) {
      const splitResult = tryHyphenateAtom(atom, remainingTw, ctx.measurer);
      if (splitResult) {
        atoms.splice(i, 1, splitResult[0], splitResult[1]);
        return { start, end: i + 1, hangsLastAtom: false, endsWithLineBreak: false };
      }
    }
    if (i === start) return handleFirstAtomOverflow(atoms, i, frame, ctx);
    return resolveOverflow(atoms, start, i, ctx);
  }
  return { start, end: atoms.length, hangsLastAtom: false, endsWithLineBreak: false };
}

export function breakTypoLines(
  atoms: TypoAtom[],
  frameForLine: (lineIndex: number) => TypoLineFrame,
  ctx: TypoBreakContext
): TypoLineSlice[] {
  const slices: TypoLineSlice[] = [];
  let start = 0;
  while (start < atoms.length) {
    const slice = fitTypoLine(atoms, start, frameForLine(slices.length), ctx);
    slices.push(slice);
    start = slice.end;
  }
  const last = slices[slices.length - 1];
  if (slices.length === 0 || last.endsWithLineBreak) {
    slices.push({ start: atoms.length, end: atoms.length, hangsLastAtom: false, endsWithLineBreak: false });
  }
  return slices;
}
