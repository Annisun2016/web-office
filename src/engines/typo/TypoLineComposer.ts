import {
  atomWidthTw,
  measureTabFollowingSegmentMetrics,
  resolveEffectiveLeadCompressTw,
  resolveTabAdvance,
  type TypoLineFrame,
  type TypoLineSlice
} from "./TypoLineBreaker";
import type { TypoAtom, TypoJustification, TypoPositionedGlyph, TypoTabStop } from "./TypoModel";

/**
 * 行内定位与对齐 (jc)。两端对齐 (both) 的扩展规则：
 * - 多余宽度平均分配给“可扩展间隙”：间隙两侧任一为东亚字符，或间隙前为西文空格；
 * - 仅扩展最后一个制表符之后的片段；
 * - 段落末行不扩展；settings.xml 含 w:doNotExpandShiftReturn，因此手动换行 (Shift+Enter) 结束的行也不扩展；
 * - 行尾空格与悬挂标点不计入自然宽度。
 * 分散对齐 (distribute) 连末行一起扩展。
 */

export interface TypoComposeOptions {
  jc: TypoJustification;
  isLastLine: boolean;
  doNotExpandShiftReturn: boolean;
  defaultTabStopTw: number;
  tabStops?: readonly TypoTabStop[];
  compressPunctuation?: boolean;
}

export interface TypoComposedLine {
  glyphs: TypoPositionedGlyph[];
  naturalWidthTw: number;
}

interface MeasuredSlot {
  atom: TypoAtom;
  index: number;
  widthTw: number;
  leadSpaceTw: number;
  leadCompressTw: number;
  tabLeader?: "none" | "dotted" | "dashed" | "solid" | "middleDot";
}

function measureSlots(
  atoms: TypoAtom[],
  slice: TypoLineSlice,
  frame: TypoLineFrame,
  tabStopTw: number,
  customStops?: readonly TypoTabStop[],
  compressPunctuation = false
): MeasuredSlot[] {
  const slots: MeasuredSlot[] = [];
  let cursorX = 0;
  for (let i = slice.start; i < slice.end; i += 1) {
    const atom = atoms[i];
    const isStart = i === slice.start;
    const isTab = atom.kind === "tab";
    if (isTab) {
      const segMetrics = customStops?.length
        ? measureTabFollowingSegmentMetrics(atoms, i + 1, slice.end, compressPunctuation)
        : { totalTw: 0, beforeDotTw: 0 };
      const resolved = resolveTabAdvance(frame.leftTw, cursorX, tabStopTw, customStops, segMetrics);
      slots.push({ atom, index: i, widthTw: resolved.widthTw, leadSpaceTw: 0, leadCompressTw: 0, tabLeader: resolved.leader });
      cursorX += resolved.widthTw;
    } else {
      const widthTw = atomWidthTw(atom, isStart, compressPunctuation);
      const leadCompressTw = resolveEffectiveLeadCompressTw(atom, isStart, compressPunctuation);
      slots.push({ atom, index: i, widthTw, leadSpaceTw: isStart ? 0 : atom.autoSpaceBeforeTw, leadCompressTw });
      cursorX += widthTw;
    }
  }
  return slots;
}

function findContentEnd(slots: MeasuredSlot[], hangsLastAtom: boolean): number {
  let end = slots.length;
  if (end > 0 && slots[end - 1].atom.kind === "lineBreak") end -= 1;
  if (hangsLastAtom) return end - 1;
  while (end > 0 && slots[end - 1].atom.kind === "space") end -= 1;
  return end;
}

function isExpandableGap(left: TypoAtom, right: TypoAtom): boolean {
  return left.isEastAsian || right.isEastAsian || left.kind === "space";
}

function markExpansionGaps(slots: MeasuredSlot[], contentEnd: number): boolean[] {
  const gaps = slots.map(() => false);
  let from = 0;
  for (let k = 0; k < contentEnd; k += 1) {
    if (slots[k].atom.kind === "tab") from = k + 1;
  }
  for (let k = from; k + 1 < contentEnd; k += 1) {
    gaps[k] = isExpandableGap(slots[k].atom, slots[k + 1].atom);
  }
  return gaps;
}

function shouldExpandLine(slice: TypoLineSlice, opts: TypoComposeOptions): boolean {
  if (opts.jc === "distribute") return true;
  if (opts.jc !== "both" || opts.isLastLine) return false;
  return !(slice.endsWithLineBreak && opts.doNotExpandShiftReturn);
}

function resolveAlignOffset(jc: TypoJustification, extraTw: number): number {
  const free = Math.max(0, extraTw);
  if (jc === "center") return free / 2;
  if (jc === "right") return free;
  return 0;
}

function toGlyph(slot: MeasuredSlot, xTw: number): TypoPositionedGlyph {
  const atom = slot.atom;
  return {
    atomIndex: slot.index,
    text: atom.text,
    runIndex: atom.runIndex,
    charOffset: atom.charOffset,
    xTw: xTw + slot.leadSpaceTw,
    drawOffsetTw: -slot.leadCompressTw,
    widthTw: slot.widthTw - slot.leadSpaceTw,
    fontSizeTw: atom.fontSizeTw,
    face: atom.face,
    isEastAsian: atom.isEastAsian,
    kind: atom.kind,
    tabLeader: slot.tabLeader
  };
}

function buildCharDistributedGlyphs(
  slot: MeasuredSlot,
  extraTw: number
): TypoPositionedGlyph[] | null {
  const chars = Array.from(slot.atom.text);
  if (chars.length <= 1) return null;
  const charCount = chars.length;
  const charWidthTw = slot.widthTw / charCount;
  const stepGapTw = extraTw / (charCount - 1);
  let cursorX = 0;
  let charOff = slot.atom.charOffset;
  const out: TypoPositionedGlyph[] = [];
  for (let i = 0; i < charCount; i += 1) {
    const ch = chars[i];
    out.push({
      atomIndex: slot.index,
      text: ch,
      runIndex: slot.atom.runIndex,
      charOffset: charOff,
      xTw: cursorX,
      drawOffsetTw: 0,
      widthTw: charWidthTw,
      fontSizeTw: slot.atom.fontSizeTw,
      face: slot.atom.face,
      isEastAsian: slot.atom.isEastAsian,
      kind: slot.atom.kind
    });
    charOff += ch.length;
    cursorX += charWidthTw + (i < charCount - 1 ? stepGapTw : 0);
  }
  return out;
}

export function composeTypoLine(
  atoms: TypoAtom[],
  slice: TypoLineSlice,
  frame: TypoLineFrame,
  opts: TypoComposeOptions
): TypoComposedLine {
  const slots = measureSlots(atoms, slice, frame, opts.defaultTabStopTw, opts.tabStops, Boolean(opts.compressPunctuation));
  const contentEnd = findContentEnd(slots, slice.hangsLastAtom);
  const naturalWidthTw = slots.slice(0, contentEnd).reduce((sum, slot) => sum + slot.widthTw, 0);
  const extraTw = frame.availableTw - naturalWidthTw;
  const gaps = markExpansionGaps(slots, contentEnd);
  let gapCount = gaps.filter(Boolean).length;
  if (opts.jc === "distribute" && extraTw > 0 && gapCount === 0) {
    if (contentEnd > 1) {
      for (let k = 0; k + 1 < contentEnd; k += 1) gaps[k] = true;
      gapCount = contentEnd - 1;
    } else if (contentEnd === 1) {
      const distributedGlyphs = buildCharDistributedGlyphs(slots[0], extraTw);
      if (distributedGlyphs) return { glyphs: distributedGlyphs, naturalWidthTw };
    }
  }
  const isExpanding = shouldExpandLine(slice, opts) && extraTw > 0 && gapCount > 0;
  const perGapTw = isExpanding ? extraTw / gapCount : 0;
  let posX = isExpanding ? 0 : resolveAlignOffset(opts.jc, extraTw);
  const glyphs = slots.map((slot, slotIdx) => {
    const glyph = toGlyph(slot, posX);
    posX += slot.widthTw + (gaps[slotIdx] ? perGapTw : 0);
    return glyph;
  });
  return { glyphs, naturalWidthTw };
}
