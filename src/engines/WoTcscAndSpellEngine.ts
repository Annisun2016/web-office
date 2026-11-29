import { t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import { peekWriterRange } from "./WriterSelectionEngine";

export interface RegionalTermVariant {
  head: string;
  twTerm: string;
  cnTerm: string;
}

interface RawHunspellAffixRuleGroup {
  crossProduct: boolean;
  entries: Array<[string, string, string]>;
}

interface RawHunspellAffSpec {
  tryChars: string;
  nosuggestFlag: string;
  iconv: Array<[string, string]>;
  rep: Array<[string, string]>;
  compoundRules: string[];
  pfx: Record<string, RawHunspellAffixRuleGroup>;
  sfx: Record<string, RawHunspellAffixRuleGroup>;
}

interface WoTcscAndSpellBundle {
  wordDicTotalRows: number;
  identityGuardCount?: number;
  charDicDelegateCount?: number;
  maxPhraseLen: number;
  sc2tcChar: Record<string, string>;
  tc2scChar: Record<string, string>;
  sc2tcPhrases: Record<string, string>;
  tc2scPhrases: Record<string, string>;
  charDicSlot0?: Record<string, string>;
  charDicSlot1?: Record<string, string>;
  regionalVariants: RegionalTermVariant[];
  hunspellAff?: RawHunspellAffSpec;
  hunspellStemCount?: number;
  hunspellStems?: Record<string, string>;
}

interface CompiledAffixEntry {
  flag: string;
  canCross: boolean;
  strip: string;
  add: string;
  condRegex: RegExp | null;
}

export type TcscDirection = "sc2tc" | "tc2sc" | "auto";

const TCSC_SPELL_BUNDLE_URL = resolvePublicAssetUrl("wo_tcsc_and_spellcheck.json");
const DEFAULT_MAX_PHRASE_WINDOW = 8;
const MAX_SUGGESTION_COUNT = 5;
const MIN_SPELLCHECK_WORD_LEN = 2;
const FALLBACK_TRY_CHARS = "esianrtolcdugmphbyfvkwz'";
const ORDINAL_COMPOUND_REGEX = /^\d+(?:11th|12th|13th|[0456789]th|1st|2nd|3rd)$/i;

let cachedTcscBundle: WoTcscAndSpellBundle | null = null;
let compiledPfxEntries: CompiledAffixEntry[] = [];
let compiledSfxEntries: CompiledAffixEntry[] = [];
let pendingTcscPromise: Promise<WoTcscAndSpellBundle> | null = null;

function compileAffixTables(affSpec: RawHunspellAffSpec | undefined): void {
  compiledPfxEntries = [];
  compiledSfxEntries = [];
  if (!affSpec) return;
  for (const [flag, group] of Object.entries(affSpec.pfx)) {
    for (const [strip, add, cond] of group.entries) {
      const condRegex = cond && cond !== "." ? new RegExp(`^${cond}`) : null;
      compiledPfxEntries.push({ flag, canCross: group.crossProduct, strip, add, condRegex });
    }
  }
  for (const [flag, group] of Object.entries(affSpec.sfx)) {
    for (const [strip, add, cond] of group.entries) {
      const condRegex = cond && cond !== "." ? new RegExp(`${cond}$`) : null;
      compiledSfxEntries.push({ flag, canCross: group.crossProduct, strip, add, condRegex });
    }
  }
}

export function ensureTcscAndSpellLoaded(): Promise<WoTcscAndSpellBundle> {
  if (cachedTcscBundle) return Promise.resolve(cachedTcscBundle);
  if (pendingTcscPromise) return pendingTcscPromise;
  pendingTcscPromise = fetch(TCSC_SPELL_BUNDLE_URL)
    .then((response) => {
      if (!response.ok) {
        throw new Error(t("writer.codec.tcscLoadFailed", { url: TCSC_SPELL_BUNDLE_URL, status: response.status }));
      }
      return response.json() as Promise<WoTcscAndSpellBundle>;
    })
    .then((bundleData) => {
      cachedTcscBundle = bundleData;
      compileAffixTables(bundleData.hunspellAff);
      return bundleData;
    })
    .catch((loadError: unknown) => {
      const errorMessage = loadError instanceof Error ? loadError.message : String(loadError);
      console.warn(t("writer.codec.tcscFallbackWarn", { detail: errorMessage }));
      const emptyFallback: WoTcscAndSpellBundle = {
        wordDicTotalRows: 0,
        maxPhraseLen: DEFAULT_MAX_PHRASE_WINDOW,
        sc2tcChar: {},
        tc2scChar: {},
        sc2tcPhrases: {},
        tc2scPhrases: {},
        regionalVariants: []
      };
      cachedTcscBundle = emptyFallback;
      return emptyFallback;
    });
  return pendingTcscPromise;
}

function detectPredominantDirection(textSample: string, bundleData: WoTcscAndSpellBundle): "sc2tc" | "tc2sc" {
  let tradScore = 0;
  let simpScore = 0;
  for (const charToken of Array.from(textSample)) {
    if (bundleData.tc2scChar[charToken] && bundleData.tc2scChar[charToken] !== charToken) {
      tradScore += 1;
    } else if (bundleData.sc2tcChar[charToken] && bundleData.sc2tcChar[charToken] !== charToken) {
      simpScore += 1;
    }
  }
  return tradScore > simpScore ? "tc2sc" : "sc2tc";
}

function applyCharDicRegionalTerms(
  inputText: string,
  resolvedDirection: "sc2tc" | "tc2sc",
  variants: RegionalTermVariant[]
): { outputText: string; replacedTerms: number } {
  let currentText = inputText;
  let replacedTerms = 0;
  for (const ruleItem of variants) {
    const fromTerm = resolvedDirection === "sc2tc" ? ruleItem.cnTerm : ruleItem.twTerm;
    const toTerm = resolvedDirection === "sc2tc" ? ruleItem.twTerm : ruleItem.cnTerm;
    if (fromTerm.length >= 2 && fromTerm !== toTerm && currentText.includes(fromTerm)) {
      const pieces = currentText.split(fromTerm);
      replacedTerms += pieces.length - 1;
      currentText = pieces.join(toTerm);
    }
  }
  return { outputText: currentText, replacedTerms };
}

function greedyMapCodePoints(
  codePoints: readonly string[],
  maxWin: number,
  phraseDict: Record<string, string>,
  charDict: Record<string, string>
): { outputText: string; changedUnits: number } {
  const outChunks: string[] = [];
  let changedUnits = 0;
  let cursorIndex = 0;
  while (cursorIndex < codePoints.length) {
    let matchedLen = 0;
    for (let winSize = Math.min(maxWin, codePoints.length - cursorIndex); winSize >= 2; winSize -= 1) {
      const candidateSlice = codePoints.slice(cursorIndex, cursorIndex + winSize).join("");
      const mappedPhrase = phraseDict[candidateSlice];
      if (mappedPhrase !== undefined) {
        outChunks.push(mappedPhrase);
        if (mappedPhrase !== candidateSlice) changedUnits += 1;
        matchedLen = winSize;
        break;
      }
    }
    if (matchedLen > 0) {
      cursorIndex += matchedLen;
    } else {
      const curChar = codePoints[cursorIndex];
      const mappedChar = charDict[curChar] ?? curChar;
      if (mappedChar !== curChar) changedUnits += 1;
      outChunks.push(mappedChar);
      cursorIndex += 1;
    }
  }
  return { outputText: outChunks.join(""), changedUnits };
}

export function convertTextByOfficialWordDic(
  sourceText: string,
  direction: TcscDirection,
  shouldApplyRegionalTerms = true
): { convertedText: string; changedCount: number; resolvedDirection: "sc2tc" | "tc2sc" } {
  const bundleData = cachedTcscBundle;
  if (!bundleData || !sourceText) {
    return { convertedText: sourceText, changedCount: 0, resolvedDirection: "sc2tc" };
  }
  const resolvedDir = direction === "auto" ? detectPredominantDirection(sourceText, bundleData) : direction;
  const regionalStep = shouldApplyRegionalTerms
    ? applyCharDicRegionalTerms(sourceText, resolvedDir, bundleData.regionalVariants)
    : { outputText: sourceText, replacedTerms: 0 };
  const phraseDict = resolvedDir === "sc2tc" ? bundleData.sc2tcPhrases : bundleData.tc2scPhrases;
  const charDict = resolvedDir === "sc2tc" ? bundleData.sc2tcChar : bundleData.tc2scChar;
  const codePoints = Array.from(regionalStep.outputText);
  const maxWin = Math.min(bundleData.maxPhraseLen || DEFAULT_MAX_PHRASE_WINDOW, codePoints.length);
  const mapped = greedyMapCodePoints(codePoints, maxWin, phraseDict, charDict);
  return {
    convertedText: mapped.outputText,
    changedCount: regionalStep.replacedTerms + mapped.changedUnits,
    resolvedDirection: resolvedDir
  };
}

function collectEditableTextNodes(rootContainer: Node): Text[] {
  const textNodes: Text[] = [];
  const treeWalker = document.createTreeWalker(rootContainer, NodeFilter.SHOW_TEXT);
  let currentNode = treeWalker.nextNode() as Text | null;
  while (currentNode) {
    const parentEl = currentNode.parentElement;
    const shouldSkip = Boolean(
      parentEl?.closest("[data-wo-find-ignore='1'], [data-wo-equation='1'], rt, code, script, style")
    );
    if (!shouldSkip && (currentNode.nodeValue ?? "").trim().length > 0) {
      textNodes.push(currentNode);
    }
    currentNode = treeWalker.nextNode() as Text | null;
  }
  return textNodes;
}

function convertRangeTextNodesPreservingTags(
  pageElement: HTMLElement,
  activeRange: Range,
  resolvedDir: "sc2tc" | "tc2sc",
  shouldApplyRegionalTerms: boolean
): number {
  let changed = 0;
  for (const textNode of collectEditableTextNodes(pageElement)) {
    if (!activeRange.intersectsNode(textNode)) continue;
    const raw = textNode.nodeValue ?? "";
    const startIdx = textNode === activeRange.startContainer ? activeRange.startOffset : 0;
    const endIdx = textNode === activeRange.endContainer ? activeRange.endOffset : raw.length;
    if (endIdx <= startIdx) continue;
    const res = convertTextByOfficialWordDic(raw.slice(startIdx, endIdx), resolvedDir, shouldApplyRegionalTerms);
    if (res.changedCount > 0) {
      textNode.nodeValue = raw.slice(0, startIdx) + res.convertedText + raw.slice(endIdx);
      changed += res.changedCount;
    }
  }
  return changed;
}

export function convertElementDomTcsc(
  pageElement: HTMLElement,
  direction: TcscDirection,
  shouldApplyRegionalTerms = true
): { changedCount: number; resolvedDirection: "sc2tc" | "tc2sc" } {
  const activeRange = peekWriterRange(pageElement);
  const sampleText = activeRange && !activeRange.collapsed ? activeRange.toString() : (pageElement.innerText || "");
  const fullDir =
    direction === "auto" && cachedTcscBundle
      ? detectPredominantDirection(sampleText, cachedTcscBundle)
      : direction === "tc2sc"
        ? "tc2sc"
        : "sc2tc";

  if (activeRange && !activeRange.collapsed) {
    const changed = convertRangeTextNodesPreservingTags(pageElement, activeRange, fullDir, shouldApplyRegionalTerms);
    return { changedCount: changed, resolvedDirection: fullDir };
  }

  let totalChanged = 0;
  for (const textNode of collectEditableTextNodes(pageElement)) {
    const res = convertTextByOfficialWordDic(textNode.nodeValue ?? "", fullDir, shouldApplyRegionalTerms);
    if (res.changedCount > 0) {
      textNode.nodeValue = res.convertedText;
      totalChanged += res.changedCount;
    }
  }
  return { changedCount: totalChanged, resolvedDirection: fullDir };
}

function applyHunspellIconv(rawWord: string, affSpec: RawHunspellAffSpec | undefined): string {
  let normalized = rawWord;
  for (const [fromSeq, toSeq] of affSpec?.iconv ?? [["’", "'"]]) {
    if (normalized.includes(fromSeq)) normalized = normalized.split(fromSeq).join(toSeq);
  }
  return normalized;
}

function hasValidHunspellStem(
  lowerWord: string,
  stems: Record<string, string>,
  forbidNosuggest: boolean,
  nosuggestFlag: string
): boolean {
  const directFlags = stems[lowerWord];
  if (directFlags !== undefined && (!forbidNosuggest || !directFlags.includes(nosuggestFlag))) {
    return true;
  }
  for (const sfx of compiledSfxEntries) {
    if (!lowerWord.endsWith(sfx.add)) continue;
    const candStem = lowerWord.slice(0, lowerWord.length - sfx.add.length) + sfx.strip;
    const stemFlags = stems[candStem];
    if (stemFlags?.includes(sfx.flag) && (!sfx.condRegex || sfx.condRegex.test(candStem))) {
      if (!forbidNosuggest || !stemFlags.includes(nosuggestFlag)) return true;
    }
  }
  return hasValidPrefixOrCrossStem(lowerWord, stems, forbidNosuggest, nosuggestFlag);
}

function hasValidPrefixOrCrossStem(
  lowerWord: string,
  stems: Record<string, string>,
  forbidNosuggest: boolean,
  nosuggestFlag: string
): boolean {
  for (const pfx of compiledPfxEntries) {
    if (!lowerWord.startsWith(pfx.add)) continue;
    const afterPfx = pfx.strip + lowerWord.slice(pfx.add.length);
    const directFlags = stems[afterPfx];
    if (directFlags?.includes(pfx.flag) && (!pfx.condRegex || pfx.condRegex.test(afterPfx))) {
      if (!forbidNosuggest || !directFlags.includes(nosuggestFlag)) return true;
    }
    if (!pfx.canCross) continue;
    for (const sfx of compiledSfxEntries) {
      if (!sfx.canCross || !afterPfx.endsWith(sfx.add)) continue;
      const rootStem = afterPfx.slice(0, afterPfx.length - sfx.add.length) + sfx.strip;
      const rootFlags = stems[rootStem];
      if (
        rootFlags?.includes(pfx.flag) &&
        rootFlags.includes(sfx.flag) &&
        (!pfx.condRegex || pfx.condRegex.test(rootStem)) &&
        (!sfx.condRegex || sfx.condRegex.test(rootStem))
      ) {
        if (!forbidNosuggest || !rootFlags.includes(nosuggestFlag)) return true;
      }
    }
  }
  return false;
}

export function isEnglishWordSpelledCorrectly(rawWord: string): boolean {
  const stems = cachedTcscBundle?.hunspellStems;
  if (!stems) return true;
  const converted = applyHunspellIconv(rawWord, cachedTcscBundle?.hunspellAff).replace(/^'+|'+$/g, "");
  if (converted.length < MIN_SPELLCHECK_WORD_LEN) return true;
  if (ORDINAL_COMPOUND_REGEX.test(converted)) return true;
  if (converted === converted.toUpperCase() && converted.length <= 6) return true;
  if (converted.includes("-")) {
    return converted.split("-").every((part) => !part || isEnglishWordSpelledCorrectly(part));
  }
  if (!/^[A-Za-z']+$/.test(converted)) return true;
  const lower = converted.toLowerCase();
  const withoutPossessive = lower.endsWith("'s") ? lower.slice(0, -2) : lower;
  const nosuggestFlag = cachedTcscBundle?.hunspellAff?.nosuggestFlag ?? "!";
  return hasValidHunspellStem(withoutPossessive, stems, false, nosuggestFlag);
}

function matchOriginalCasing(candidateLower: string, originalWord: string): string {
  if (originalWord.length > 1 && originalWord === originalWord.toUpperCase()) {
    return candidateLower.toUpperCase();
  }
  if (originalWord[0] && originalWord[0] === originalWord[0].toUpperCase()) {
    return candidateLower[0].toUpperCase() + candidateLower.slice(1);
  }
  return candidateLower;
}

function collectRepRuleCandidates(
  targetLower: string,
  repRules: Array<[string, string]>,
  isAllowedCandidate: (cand: string) => boolean,
  outSet: Set<string>
): void {
  for (const [rawPat, rawRep] of repRules) {
    const isAnchoredStart = rawPat.startsWith("^");
    const isAnchoredEnd = rawPat.endsWith("$");
    const cleanPat = rawPat.replace(/^\^|\$$/g, "");
    const cleanRep = rawRep.replace(/_/g, " ");
    if (!cleanPat || !targetLower.includes(cleanPat)) continue;
    let searchIdx = targetLower.indexOf(cleanPat);
    while (searchIdx !== -1 && outSet.size < MAX_SUGGESTION_COUNT) {
      const isValidStart = !isAnchoredStart || searchIdx === 0;
      const isValidEnd = !isAnchoredEnd || searchIdx + cleanPat.length === targetLower.length;
      if (isValidStart && isValidEnd) {
        const replaced = targetLower.slice(0, searchIdx) + cleanRep + targetLower.slice(searchIdx + cleanPat.length);
        if (replaced.split(" ").every((piece) => isAllowedCandidate(piece))) outSet.add(replaced);
      }
      searchIdx = targetLower.indexOf(cleanPat, searchIdx + 1);
    }
  }
}

export function suggestEnglishCorrections(misspelledWord: string): string[] {
  const stems = cachedTcscBundle?.hunspellStems;
  if (!stems) return [];
  const affSpec = cachedTcscBundle?.hunspellAff;
  const nosuggestFlag = affSpec?.nosuggestFlag ?? "!";
  const target = applyHunspellIconv(misspelledWord, affSpec).toLowerCase();
  const candidates = new Set<string>();
  const isAllowed = (cand: string): boolean => hasValidHunspellStem(cand, stems, true, nosuggestFlag);

  collectRepRuleCandidates(target, affSpec?.rep ?? [], isAllowed, candidates);

  const tryChars = (affSpec?.tryChars ?? FALLBACK_TRY_CHARS).toLowerCase();
  for (let i = 0; i < target.length && candidates.size < MAX_SUGGESTION_COUNT; i += 1) {
    if (i + 1 < target.length) {
      const swapped = target.slice(0, i) + target[i + 1] + target[i] + target.slice(i + 2);
      if (isAllowed(swapped)) candidates.add(swapped);
    }
    const deleted = target.slice(0, i) + target.slice(i + 1);
    if (deleted.length >= 2 && isAllowed(deleted)) candidates.add(deleted);
    for (let j = 0; j < tryChars.length && candidates.size < MAX_SUGGESTION_COUNT; j += 1) {
      const ch = tryChars[j];
      const subbed = target.slice(0, i) + ch + target.slice(i + 1);
      if (subbed !== target && isAllowed(subbed)) candidates.add(subbed);
      const inserted = target.slice(0, i) + ch + target.slice(i);
      if (isAllowed(inserted)) candidates.add(inserted);
    }
  }
  return Array.from(candidates)
    .slice(0, MAX_SUGGESTION_COUNT)
    .map((cand) => matchOriginalCasing(cand, misspelledWord));
}

function buildHighlightedMisspelledFragment(
  rawContent: string,
  tokenRegex: RegExp
): { fragment: DocumentFragment; nodeErrors: number } {
  const fragment = document.createDocumentFragment();
  let lastEnd = 0;
  let nodeErrors = 0;
  tokenRegex.lastIndex = 0;
  let curMatch = tokenRegex.exec(rawContent);
  while (curMatch !== null) {
    const wordToken = curMatch[1];
    if (curMatch.index > lastEnd) {
      fragment.appendChild(document.createTextNode(rawContent.slice(lastEnd, curMatch.index)));
    }
    if (!isEnglishWordSpelledCorrectly(wordToken)) {
      const errSpan = document.createElement("span");
      errSpan.className = "wo-en-misspelled wo-spell-suspect";
      errSpan.dataset.misspelled = wordToken;
      errSpan.title = t("writer.canvas.enMisspelledTip");
      errSpan.textContent = wordToken;
      fragment.appendChild(errSpan);
      nodeErrors += 1;
    } else {
      fragment.appendChild(document.createTextNode(wordToken));
    }
    lastEnd = curMatch.index + wordToken.length;
    curMatch = tokenRegex.exec(rawContent);
  }
  if (lastEnd < rawContent.length) {
    fragment.appendChild(document.createTextNode(rawContent.slice(lastEnd)));
  }
  return { fragment, nodeErrors };
}

export function markMisspelledEnglishWordsInDom(pageElement: HTMLElement): number {
  pageElement.querySelectorAll("span.wo-en-misspelled").forEach((spanNode) => {
    spanNode.replaceWith(document.createTextNode(spanNode.textContent ?? ""));
  });
  if (!cachedTcscBundle?.hunspellStems) return 0;

  let errorTotal = 0;
  for (const textNode of collectEditableTextNodes(pageElement)) {
    const content = textNode.nodeValue ?? "";
    if (!/[A-Za-z]{3,}/.test(content)) continue;
    const tokenRegex = /\b([A-Za-z][A-Za-z'’]{2,20})\b/g;
    let hasErrorInNode = false;
    let matchItem = tokenRegex.exec(content);
    while (matchItem !== null) {
      if (!isEnglishWordSpelledCorrectly(matchItem[1])) {
        hasErrorInNode = true;
        break;
      }
      matchItem = tokenRegex.exec(content);
    }
    if (!hasErrorInNode) continue;
    const built = buildHighlightedMisspelledFragment(content, tokenRegex);
    errorTotal += built.nodeErrors;
    textNode.replaceWith(built.fragment);
  }
  return errorTotal;
}
