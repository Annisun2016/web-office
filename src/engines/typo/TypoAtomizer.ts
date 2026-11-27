import {
  allowsBreakAfterInWord,
  classifyTypoChar,
  isEastAsianKind,
  isNarrowWordKind
} from "./TypoCharClass";
import { resolveTypoFontFace, runFontSizeTw, type TypoTextMeasurer } from "./TypoFontMetrics";
import {
  isHangablePunct,
  type TypoKinsokuRuleSet
} from "./TypoKinsokuTables";
import type { TypoAtom, TypoCharKind, TypoParagraph, TypoRun } from "./TypoModel";
import { snapGlyphAdvanceToCharGrid } from "./TypoDocGrid";
import { measureCombineCharactersAdvance } from "./TypoCombineCharacters";
import { calculateTextKerningSavingsTw } from "./TypoKerningTable";
import { applyPunctuationCompression } from "./TypoPunctuationCompression";

/**
 * 中西文自动间距宽度 (autoSpaceDE / autoSpaceDN)，按东亚字符字号的比例计算。
 * 假设值：默认模板中没有这个数值，这里取中文排版通行的 1/4 字宽。
 */
export const AUTO_SPACE_EM_RATIO = 0.25;

export interface TypoAtomizeOptions {
  kinsoku: TypoKinsokuRuleSet;
  compressPunctuation: boolean;
  charPitchTw?: number;
}

interface PendingWord {
  text: string;
  runIndex: number;
  charOffset: number;
  firstKind: TypoCharKind;
  lastKind: TypoCharKind;
}

function createAtom(text: string, run: TypoRun, runIndex: number, charOffset: number, kinds: [TypoCharKind, TypoCharKind]): TypoAtom {
  const isEastAsian = isEastAsianKind(kinds[0]);
  return {
    text,
    runIndex,
    charOffset,
    kind: kinds[0],
    lastKind: kinds[1],
    isEastAsian,
    fontSizeTw: runFontSizeTw(run.props),
    face: resolveTypoFontFace(run.props, isEastAsian),
    advanceTw: 0,
    compressLeadTw: 0,
    compressTrailTw: 0,
    autoSpaceBeforeTw: 0,
    glueToNext: false,
    noLineStart: false,
    noLineEnd: false,
    hangable: false
  };
}

function flushWord(word: PendingWord | null, runs: TypoRun[], out: TypoAtom[]): null {
  if (word) {
    out.push(createAtom(word.text, runs[word.runIndex], word.runIndex, word.charOffset, [word.firstKind, word.lastKind]));
  }
  return null;
}

function appendRunAtoms(runs: TypoRun[], runIndex: number, out: TypoAtom[]): void {
  const run = runs[runIndex];
  if (run.props.combineCharacters?.enabled) {
    const atom = createAtom(run.text, run, runIndex, 0, ["ideograph", "ideograph"]);
    atom.isEastAsian = true;
    out.push(atom);
    return;
  }
  if (run.props.ruby) {
    const atom = createAtom(run.text, run, runIndex, 0, ["ideograph", "ideograph"]);
    atom.isEastAsian = true;
    out.push(atom);
    return;
  }
  let word: PendingWord | null = null;
  let offset = 0;
  for (const ch of Array.from(run.text)) {
    const kind = classifyTypoChar(ch);
    if (isNarrowWordKind(kind)) {
      if (word) {
        word.text += ch;
        word.lastKind = kind;
      } else {
        word = { text: ch, runIndex, charOffset: offset, firstKind: kind, lastKind: kind };
      }
      if (allowsBreakAfterInWord(ch)) word = flushWord(word, runs, out);
    } else {
      word = flushWord(word, runs, out);
      out.push(createAtom(ch, run, runIndex, offset, [kind, kind]));
    }
    offset += ch.length;
  }
  flushWord(word, runs, out);
}

/** 跨 run 的同一西文单词 (如局部加粗的 "Ty|poLib") 不得在 run 边界处断开。 */
function markCrossRunGlue(atoms: TypoAtom[]): void {
  for (let i = 0; i + 1 < atoms.length; i += 1) {
    const cur = atoms[i];
    const next = atoms[i + 1];
    const curEndsWord = isNarrowWordKind(cur.lastKind) && !allowsBreakAfterInWord(cur.text.slice(-1));
    if (cur.runIndex !== next.runIndex && curEndsWord && isNarrowWordKind(next.kind)) {
      cur.glueToNext = true;
    }
  }
}

function applyKinsokuFlags(atoms: TypoAtom[], rules: TypoKinsokuRuleSet): void {
  for (const atom of atoms) {
    const chars = Array.from(atom.text);
    atom.noLineStart = rules.noLineStart.has(chars[0] ?? "");
    atom.noLineEnd = rules.noLineEnd.has(chars[chars.length - 1] ?? "");
    atom.hangable = chars.length === 1 && isHangablePunct(atom.text);
  }
}

function resolveAtomRawAdvance(atom: TypoAtom, measurer: TypoTextMeasurer, runs?: readonly TypoRun[]): number {
  if (atom.kind === "lineBreak" || atom.kind === "tab") return 0;
  const runProps = runs?.[atom.runIndex]?.props;
  if (runProps?.isDropCapChar) return 0;
  if (runProps?.tateChuYoko) return atom.fontSizeTw;
  if (runProps?.combineCharacters?.enabled) {
    return measureCombineCharactersAdvance(
      atom.text,
      atom.face,
      atom.fontSizeTw,
      measurer,
      runProps.combineCharacters.brackets
    );
  }
  const raw = measurer.measureAdvanceTw(atom.text, atom.face, atom.fontSizeTw);
  if (runProps?.ruby) {
    const rubySizeTw = runProps.ruby.hps ? runProps.ruby.hps * 10 : Math.round(atom.fontSizeTw * 0.5);
    const rubyAdvance = measurer.measureAdvanceTw(runProps.ruby.rubyText, atom.face, rubySizeTw);
    return Math.max(raw, rubyAdvance);
  }
  if (runProps?.kerningMinHalfPt !== undefined && (runProps.fontSizeHalfPt ?? 21) >= runProps.kerningMinHalfPt) {
    const savingsTw = calculateTextKerningSavingsTw(atom.text, atom.fontSizeTw, runProps.kerningMinHalfPt, runProps.fontSizeHalfPt);
    return Math.max(0, raw - savingsTw);
  }
  return raw;
}

interface AtomSpacingScaleMeta {
  charScaleX: number;
  letterSpacingTw: number;
  charPitchTw?: number;
}

const atomSpacingScaleRegistry = new WeakMap<TypoAtom, AtomSpacingScaleMeta>();

function measureAtoms(atoms: TypoAtom[], measurer: TypoTextMeasurer, charPitchTw?: number, runs?: readonly TypoRun[]): void {
  for (const atom of atoms) {
    const isZeroWidth = atom.kind === "lineBreak" || atom.kind === "tab";
    const runProps = runs?.[atom.runIndex]?.props;
    const scaleX = !isZeroWidth && runProps?.charScaleX && runProps.charScaleX > 0 ? runProps.charScaleX : 1;
    const rawAdvance = Math.round(resolveAtomRawAdvance(atom, measurer, runs) * scaleX);
    const snapped = charPitchTw && !isZeroWidth
      ? snapGlyphAdvanceToCharGrid(rawAdvance, charPitchTw, atom.isEastAsian)
      : rawAdvance;
    const perCharSpacing = !isZeroWidth && runProps?.letterSpacingTw ? runProps.letterSpacingTw : 0;
    const charCount = isZeroWidth ? 0 : Math.max(1, Array.from(atom.text).length);
    atom.advanceTw = Math.max(0, snapped + perCharSpacing * charCount);
    if (!isZeroWidth && (scaleX !== 1 || perCharSpacing !== 0 || charPitchTw)) {
      atomSpacingScaleRegistry.set(atom, { charScaleX: scaleX, letterSpacingTw: perCharSpacing, charPitchTw });
    }
  }
}

function needsAutoSpace(prevKind: TypoCharKind, nextKind: TypoCharKind, para: TypoParagraph): boolean {
  const pair = (firstKind: TypoCharKind, secondKind: TypoCharKind): boolean =>
    (prevKind === firstKind && nextKind === secondKind) || (prevKind === secondKind && nextKind === firstKind);
  return (para.props.autoSpaceDE && pair("ideograph", "latin")) || (para.props.autoSpaceDN && pair("ideograph", "digit"));
}

function applyAutoSpacing(atoms: TypoAtom[], para: TypoParagraph): void {
  for (let i = 1; i < atoms.length; i += 1) {
    const prev = atoms[i - 1];
    const cur = atoms[i];
    if (needsAutoSpace(prev.lastKind, cur.kind, para)) {
      const eaSizeTw = prev.isEastAsian ? prev.fontSizeTw : cur.fontSizeTw;
      cur.autoSpaceBeforeTw = eaSizeTw * AUTO_SPACE_EM_RATIO;
    }
  }
}

export function buildTypoAtoms(para: TypoParagraph, measurer: TypoTextMeasurer, options: TypoAtomizeOptions): TypoAtom[] {
  const atoms: TypoAtom[] = [];
  para.runs.forEach((_runItem, runIndex) => appendRunAtoms(para.runs, runIndex, atoms));
  markCrossRunGlue(atoms);
  applyKinsokuFlags(atoms, options.kinsoku);
  measureAtoms(atoms, measurer, options.charPitchTw, para.runs);
  if (options.compressPunctuation) applyPunctuationCompression(atoms);
  applyAutoSpacing(atoms, para);
  return atoms;
}

function resolveSplitAtomScaleAndSpacing(
  atom: TypoAtom,
  overrideOpts?: { charScaleX?: number; letterSpacingTw?: number }
): AtomSpacingScaleMeta {
  const regMeta = atomSpacingScaleRegistry.get(atom);
  const inlineMeta = atom as TypoAtom & { charScaleX?: number; letterSpacingTw?: number };
  const rawScale = overrideOpts?.charScaleX ?? regMeta?.charScaleX ?? inlineMeta.charScaleX ?? 1;
  const charScaleX = rawScale > 0 ? rawScale : 1;
  const letterSpacingTw = overrideOpts?.letterSpacingTw ?? regMeta?.letterSpacingTw ?? inlineMeta.letterSpacingTw ?? 0;
  return { charScaleX, letterSpacingTw, charPitchTw: regMeta?.charPitchTw };
}

function computeAtomSliceAdvanceTw(
  sliceText: string,
  charCount: number,
  atom: TypoAtom,
  measurer: TypoTextMeasurer,
  meta: AtomSpacingScaleMeta
): number {
  const scaledRaw = Math.round(measurer.measureAdvanceTw(sliceText, atom.face, atom.fontSizeTw) * meta.charScaleX);
  const snapped = meta.charPitchTw
    ? snapGlyphAdvanceToCharGrid(scaledRaw, meta.charPitchTw, atom.isEastAsian)
    : scaledRaw;
  return Math.max(0, snapped + charCount * meta.letterSpacingTw);
}

/** 紧急断词：单个西文词宽于整行时，按字符切出能放下的最长前缀 (至少 1 个字符)。 */
export function splitAtomToFit(
  atom: TypoAtom,
  availableTw: number,
  measurer: TypoTextMeasurer,
  styleOpts?: { charScaleX?: number; letterSpacingTw?: number }
): [TypoAtom, TypoAtom] | null {
  const chars = Array.from(atom.text);
  if (chars.length < 2) return null;
  const meta = resolveSplitAtomScaleAndSpacing(atom, styleOpts);
  let fitCount = 1;
  for (let count = 2; count < chars.length; count += 1) {
    if (computeAtomSliceAdvanceTw(chars.slice(0, count).join(""), count, atom, measurer, meta) > availableTw) break;
    fitCount = count;
  }
  const headText = chars.slice(0, fitCount).join("");
  const tailChars = chars.slice(fitCount);
  const head: TypoAtom = { ...atom, text: headText, lastKind: classifyTypoChar(chars[fitCount - 1]), glueToNext: false, noLineEnd: false };
  const tail: TypoAtom = { ...atom, text: tailChars.join(""), charOffset: atom.charOffset + headText.length, kind: classifyTypoChar(chars[fitCount]), autoSpaceBeforeTw: 0, noLineStart: false };
  head.advanceTw = computeAtomSliceAdvanceTw(head.text, fitCount, head, measurer, meta);
  tail.advanceTw = computeAtomSliceAdvanceTw(tail.text, tailChars.length, tail, measurer, meta);
  if (meta.charScaleX !== 1 || meta.letterSpacingTw !== 0 || meta.charPitchTw) {
    atomSpacingScaleRegistry.set(head, meta);
    atomSpacingScaleRegistry.set(tail, meta);
  }
  return [head, tail];
}
