export type FindSearchDirection = "all" | "down" | "up";
export type FindScopeKind = "main" | "selection" | "headerFooter";

export interface FindFormatFilter {
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  isHighlight?: boolean;
}

export interface WriterFindOptions {
  queryText: string;
  replaceText: string;
  direction: FindSearchDirection;
  isCaseSensitive: boolean;
  isWholeWord: boolean;
  isUseWildcards: boolean;
  isMatchPrefix: boolean;
  isMatchSuffix: boolean;
  isMatchHalfFull: boolean;
  isIgnorePunct: boolean;
  isIgnoreSpace: boolean;
  scope: FindScopeKind;
  findFormat: FindFormatFilter;
  replaceFormat: FindFormatFilter;
}

export interface TextMatchSpan {
  start: number;
  end: number;
  matchedText: string;
  captures?: string[];
}

export interface NormalizedSearchBuffer {
  normalizedText: string;
  startMap: number[];
  endMap: number[];
}

export type GoToTargetKind =
  | "page"
  | "section"
  | "line"
  | "bookmark"
  | "comment"
  | "footnote"
  | "endnote"
  | "field"
  | "table"
  | "graphic"
  | "equation"
  | "object"
  | "heading";

export type ParsedGoToCommand =
  | { kind: "relative"; delta: number }
  | { kind: "absolute"; index: number }
  | { kind: "named"; name: string };

const FULL_WIDTH_SPACE = "\u3000";
const PUNCTUATION_RE = /[\p{P}\p{S}]/u;

export function createDefaultFindOptions(): WriterFindOptions {
  return {
    queryText: "",
    replaceText: "",
    direction: "all",
    isCaseSensitive: false,
    isWholeWord: false,
    isUseWildcards: false,
    isMatchPrefix: false,
    isMatchSuffix: false,
    isMatchHalfFull: false,
    isIgnorePunct: false,
    isIgnoreSpace: false,
    scope: "main",
    findFormat: {},
    replaceFormat: {}
  };
}

export function foldFullWidthChar(ch: string): string {
  if (ch === FULL_WIDTH_SPACE) return " ";
  const code = ch.charCodeAt(0);
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0);
  return ch;
}

export function buildNormalizedSearchBuffer(
  rawText: string,
  opts: Pick<WriterFindOptions, "isMatchHalfFull" | "isIgnorePunct" | "isIgnoreSpace">
): NormalizedSearchBuffer {
  const chars: string[] = [];
  const startMap: number[] = [];
  const endMap: number[] = [];
  for (let i = 0; i < rawText.length; ) {
    const codePoint = rawText.codePointAt(i) ?? 0;
    const unitStep = codePoint > 0xffff ? 2 : 1;
    const rawSymbol = rawText.slice(i, i + unitStep);
    if (opts.isIgnoreSpace && (rawSymbol === " " || rawSymbol === "\t")) {
      i += unitStep;
      continue;
    }
    if (opts.isIgnorePunct && PUNCTUATION_RE.test(rawSymbol)) {
      i += unitStep;
      continue;
    }
    const folded = unitStep === 1 && !opts.isMatchHalfFull ? foldFullWidthChar(rawSymbol) : rawSymbol;
    for (let j = 0; j < folded.length; j += 1) {
      chars.push(folded[j]);
      startMap.push(i + Math.min(j, unitStep - 1));
      endMap.push(i + Math.min(j + 1, unitStep));
    }
    i += unitStep;
  }
  return { normalizedText: chars.join(""), startMap, endMap };
}

function escapeRegexChar(rawChar: string): string {
  return rawChar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function convertWildcardBracket(bracketToken: string): string {
  if (bracketToken.startsWith("[!") && bracketToken.length > 3) {
    return `[^${bracketToken.slice(2)}`;
  }
  return bracketToken;
}

function mapCaretEscapeInWildcard(code: string): string {
  if (code === "p" || code === "l") return "\n";
  if (code === "t") return "\t";
  if (code === "?") return "[^\\n]";
  if (code === "#") return "\\d";
  if (code === "$") return "[A-Za-z]";
  return escapeRegexChar(code);
}

function isTrailingWildcardStar(query: string, starIndex: number): boolean {
  for (let i = starIndex + 1; i < query.length; i += 1) {
    if (query[i] !== ")") return false;
  }
  return true;
}

function consumeWildcardBraceOrBracket(
  query: string,
  idx: number,
  canQuantifyPrev: boolean,
  prevClosedGroupHadRepeat: boolean
): { piece: string; nextIdx: number; nextCanQuantify: boolean; isQuantifier: boolean } | null {
  const ch = query[idx];
  if (ch === "{") {
    const closeBrace = query.indexOf("}", idx + 1);
    if (canQuantifyPrev && closeBrace > idx && /^\{\d+(?:,\d*)?\}$/.test(query.slice(idx, closeBrace + 1))) {
      const quantToken = prevClosedGroupHadRepeat ? "" : query.slice(idx, closeBrace + 1);
      return { piece: quantToken, nextIdx: closeBrace + 1, nextCanQuantify: false, isQuantifier: true };
    }
    return { piece: "\\{", nextIdx: idx + 1, nextCanQuantify: true, isQuantifier: false };
  }
  if (ch === "[") {
    const closeIdx = query.indexOf("]", idx + 1);
    if (closeIdx > idx) {
      return { piece: convertWildcardBracket(query.slice(idx, closeIdx + 1)), nextIdx: closeIdx + 1, nextCanQuantify: true, isQuantifier: false };
    }
    return { piece: "\\[", nextIdx: idx + 1, nextCanQuantify: true, isQuantifier: false };
  }
  return null;
}

function markStackTopHasRepeat(stack: boolean[]): void {
  if (stack.length > 0) stack[stack.length - 1] = true;
}

interface WildcardStepState {
  out: string;
  canQuantifyPrev: boolean;
  lastClosedGroupHadRepeat: boolean;
  groupRepeatStack: boolean[];
}

const WILDCARD_WORD_CHAR_CLASS = "[A-Za-z0-9_\\u00C0-\\u024F\\u0400-\\u04FF\\u4E00-\\u9FFF\\u3400-\\u4DBF]";

function consumeWildcardBoundaryOrGroup(ch: string, state: WildcardStepState): boolean {
  if (ch === "<" || ch === ">") {
    state.out +=
      ch === "<"
        ? `(?<!${WILDCARD_WORD_CHAR_CLASS})(?=${WILDCARD_WORD_CHAR_CLASS})`
        : `(?<=${WILDCARD_WORD_CHAR_CLASS})(?!${WILDCARD_WORD_CHAR_CLASS})`;
    state.canQuantifyPrev = false;
    state.lastClosedGroupHadRepeat = false;
    return true;
  }
  if (ch === "(") {
    state.out += "(";
    state.groupRepeatStack.push(false);
    state.canQuantifyPrev = false;
    state.lastClosedGroupHadRepeat = false;
    return true;
  }
  if (ch === ")") {
    state.out += ")";
    const innerHadRepeat = state.groupRepeatStack.pop() ?? false;
    if (innerHadRepeat) markStackTopHasRepeat(state.groupRepeatStack);
    state.canQuantifyPrev = true;
    state.lastClosedGroupHadRepeat = innerHadRepeat;
    return true;
  }
  return false;
}

function consumeSingleWildcardChar(query: string, idx: number, state: WildcardStepState): void {
  const ch = query[idx];
  if (consumeWildcardBoundaryOrGroup(ch, state)) return;
  if (ch === "*") {
    if (!state.lastClosedGroupHadRepeat) state.out += isTrailingWildcardStar(query, idx) ? "[^\\n]*" : "[^\\n]*?";
    markStackTopHasRepeat(state.groupRepeatStack);
    state.canQuantifyPrev = false;
    state.lastClosedGroupHadRepeat = false;
    return;
  }
  if (ch === "?") {
    state.out += "[^\\n]";
    state.canQuantifyPrev = true;
    state.lastClosedGroupHadRepeat = false;
    return;
  }
  if (ch === "@") {
    if (state.canQuantifyPrev) {
      if (!state.lastClosedGroupHadRepeat) state.out += "+";
      markStackTopHasRepeat(state.groupRepeatStack);
      state.canQuantifyPrev = false;
    } else if (!state.out.endsWith("+")) {
      state.out += "@";
      state.canQuantifyPrev = true;
    }
    state.lastClosedGroupHadRepeat = false;
    return;
  }
  state.out += escapeRegexChar(ch);
  state.canQuantifyPrev = true;
  state.lastClosedGroupHadRepeat = false;
}

export function convertWildcardQuery(query: string): string {
  const state: WildcardStepState = {
    out: "",
    canQuantifyPrev: false,
    lastClosedGroupHadRepeat: false,
    groupRepeatStack: []
  };
  let idx = 0;
  while (idx < query.length) {
    const ch = query[idx];
    if (ch === "^" && idx + 1 < query.length) {
      state.out += mapCaretEscapeInWildcard(query[idx + 1]);
      state.canQuantifyPrev = true;
      state.lastClosedGroupHadRepeat = false;
      idx += 2;
      continue;
    }
    const compound = consumeWildcardBraceOrBracket(query, idx, state.canQuantifyPrev, state.lastClosedGroupHadRepeat);
    if (compound) {
      state.out += compound.piece;
      if (compound.isQuantifier) markStackTopHasRepeat(state.groupRepeatStack);
      idx = compound.nextIdx;
      state.canQuantifyPrev = compound.nextCanQuantify;
      state.lastClosedGroupHadRepeat = false;
      continue;
    }
    consumeSingleWildcardChar(query, idx, state);
    idx += 1;
  }
  return state.out;
}

function convertLiteralQueryWithSpecials(query: string, opts: WriterFindOptions): string {
  let out = "";
  let idx = 0;
  while (idx < query.length) {
    const ch = query[idx];
    if (ch === "^" && idx + 1 < query.length) {
      const code = query[idx + 1];
      if (code === "p" || code === "l") out += "\n";
      else if (code === "t") out += "\t";
      else if (code === "?") out += ".";
      else if (code === "#") out += "\\d";
      else if (code === "$") out += "[A-Za-z]";
      else out += escapeRegexChar(`^${code}`);
      idx += 2;
      continue;
    }
    if (opts.isIgnoreSpace && (ch === " " || ch === "\t")) { idx += 1; continue; }
    if (opts.isIgnorePunct && PUNCTUATION_RE.test(ch)) { idx += 1; continue; }
    out += escapeRegexChar(opts.isMatchHalfFull ? ch : foldFullWidthChar(ch));
    idx += 1;
  }
  return out;
}

export function buildSearchRegex(opts: WriterFindOptions): RegExp | null {
  if (!opts.queryText) return null;
  const basePattern = opts.isUseWildcards
    ? convertWildcardQuery(opts.queryText)
    : convertLiteralQueryWithSpecials(opts.queryText, opts);
  if (!basePattern) return null;
  const needLeftBoundary = opts.isWholeWord || opts.isMatchPrefix;
  const needRightBoundary = opts.isWholeWord || opts.isMatchSuffix;
  const left = needLeftBoundary ? "(?<![\\p{L}\\p{N}_])" : "";
  const right = needRightBoundary ? "(?![\\p{L}\\p{N}_])" : "";
  const flags = opts.isCaseSensitive ? "gu" : "giu";
  try {
    return new RegExp(`${left}${basePattern}${right}`, flags);
  } catch (err) {
    console.warn("查找表达式解析失败:", err);
    return new RegExp(escapeRegexChar(opts.queryText), flags);
  }
}

export function findMatchSpansInText(rawText: string, opts: WriterFindOptions): TextMatchSpan[] {
  const matcher = buildSearchRegex(opts);
  if (!matcher) return [];
  const normBuf = buildNormalizedSearchBuffer(rawText, opts);
  const spans: TextMatchSpan[] = [];
  let execResult = matcher.exec(normBuf.normalizedText);
  while (execResult !== null) {
    const normStart = execResult.index;
    const normEnd = normStart + execResult[0].length;
    if (normEnd > normStart && normStart < normBuf.startMap.length && normEnd - 1 < normBuf.endMap.length) {
      const origStart = normBuf.startMap[normStart];
      const origEnd = normBuf.endMap[normEnd - 1];
      const captures = execResult.length > 1 ? execResult.slice(1).map((grp) => grp ?? "") : undefined;
      spans.push({ start: origStart, end: origEnd, matchedText: rawText.slice(origStart, origEnd), captures });
    }
    if (execResult[0].length === 0) {
      const zeroWidthCodePoint = normBuf.normalizedText.codePointAt(matcher.lastIndex) ?? 0;
      matcher.lastIndex += zeroWidthCodePoint > 0xffff ? 2 : 1;
    }
    execResult = matcher.exec(normBuf.normalizedText);
  }
  return spans;
}

export const HARD_PARAGRAPH_BREAK_SENTINEL = "\uE000";

export function expandReplacementTokens(
  rawTemplate: string,
  matchedText: string,
  clipboardPlain = "",
  captures?: readonly string[],
  options?: { hardBreakSentinel?: string }
): string {
  const hardBreakOut = options?.hardBreakSentinel ?? "\n";
  let out = "";
  let idx = 0;
  while (idx < rawTemplate.length) {
    const ch = rawTemplate[idx]!;
    const nextCh = idx + 1 < rawTemplate.length ? rawTemplate[idx + 1]! : "";
    if (ch === "^" && nextCh) {
      if (nextCh === "&") out += matchedText;
      else if (nextCh === "c") out += clipboardPlain;
      else if (nextCh === "t") out += "\t";
      else if (nextCh === "p") out += hardBreakOut;
      else if (nextCh === "l") out += "\n";
      else out += `^${nextCh}`;
      idx += 2;
      continue;
    }
    if (ch === "\\" && nextCh) {
      if (nextCh === "\\") { out += "\\"; idx += 2; continue; }
      if (/[1-9]/.test(nextCh) && captures) {
        out += captures[Number(nextCh) - 1] ?? "";
        idx += 2;
        continue;
      }
    }
    if (ch === "$" && nextCh) {
      if (nextCh === "$") { out += "$"; idx += 2; continue; }
      if (/[1-9]/.test(nextCh) && captures) {
        out += captures[Number(nextCh) - 1] ?? "";
        idx += 2;
        continue;
      }
    }
    out += ch;
    idx += 1;
  }
  return out;
}

export function parseGoToStepInput(rawVal: string, directionHint: -1 | 0 | 1): ParsedGoToCommand {
  const trimmed = rawVal.trim();
  if (!trimmed) return { kind: "relative", delta: directionHint === -1 ? -1 : 1 };
  if (/^[+-]\d+$/.test(trimmed)) return { kind: "relative", delta: Number.parseInt(trimmed, 10) };
  if (/^\d+$/.test(trimmed)) return { kind: "absolute", index: Math.max(1, Number.parseInt(trimmed, 10)) };
  return { kind: "named", name: trimmed };
}
