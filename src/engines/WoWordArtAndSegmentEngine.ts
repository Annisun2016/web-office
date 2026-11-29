import { t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";

export interface WordArtSchemePalette {
  dk1: string;
  lt1: string;
  dk2: string;
  lt2: string;
  accent1: string;
  accent2: string;
  accent3: string;
  accent4: string;
  accent5: string;
  accent6: string;
}

export interface WordArtColorNode {
  kind: "scheme" | "srgb";
  val: string;
  mods: Record<string, number>;
}

export interface WordArtStopSpec {
  pos: number;
  color: WordArtColorNode;
}

export interface WordArtShadowSpec {
  blurPx: number;
  distPx: number;
  dirDeg: number;
  color: WordArtColorNode | null;
}

export interface WordArtGlowSpec {
  radPx: number;
  color: WordArtColorNode | null;
}

export interface OfficialWordArtPreset {
  typeId: number;
  fillMode: "solid" | "grad" | "pattern" | "none";
  gradAngleDeg: number;
  patternPreset: string;
  fillStops: WordArtStopSpec[];
  strokePt: number;
  strokeColor: WordArtColorNode | null;
  shadow: WordArtShadowSpec | null;
  glow: WordArtGlowSpec | null;
  hasReflection: boolean;
  has3dBevel: boolean;
}

export interface ToneSandhiFirRule {
  orig: string;
  sandhi: string;
  tokens: string[];
}

export interface EndNoteUiAction {
  id: string;
  label: string;
  supertip: string;
}

export interface ChineseSegmentReport {
  words: string[];
  chineseWordCount: number;
  singleCharCount: number;
  suspectFragments: string[];
}

interface WordArtAndSegmentBundle {
  wordArtCount: number;
  wordArtPresets: OfficialWordArtPreset[];
  firRuleCount: number;
  firRules: ToneSandhiFirRule[];
  secPhraseCount: number;
  secPhrases: Record<string, string[]>;
  totalCorpusFreq: number;
  vocabCount: number;
  unigramFreq: Record<string, number>;
  endNoteActions: EndNoteUiAction[];
}

const BUNDLE_ENDPOINT = resolvePublicAssetUrl("wo_wordart_and_segment.json");
const OPENXML_MOD_UNIT = 100000;
const DEG_TO_RAD = Math.PI / 180;
const MAX_SEGMENT_WORD_LEN = 6;
const UNKNOWN_CHAR_FREQ = 0.5;
const MIN_SUSPECT_RUN_LEN = 3;
const CJK_CHAR_START = 0x4e00;
const CJK_CHAR_END = 0x9fa5;

export const DEFAULT_WORDART_PALETTE: WordArtSchemePalette = {
  dk1: "#000000",
  lt1: "#FFFFFF",
  dk2: "#1F497D",
  lt2: "#EEECE1",
  accent1: "#3662EC",
  accent2: "#C0504D",
  accent3: "#9BBB59",
  accent4: "#8064A2",
  accent5: "#4BACC6",
  accent6: "#F79646"
};

const FALLBACK_WORDART_PRESETS: OfficialWordArtPreset[] = [
  {
    typeId: 1,
    fillMode: "solid",
    gradAngleDeg: 90,
    patternPreset: "",
    fillStops: [{ pos: 0, color: { kind: "scheme", val: "tx1", mods: {} } }],
    strokePt: 0,
    strokeColor: null,
    shadow: { blurPx: 4, distPx: 2, dirDeg: 45, color: { kind: "scheme", val: "dk1", mods: { alpha: 40000 } } },
    glow: null,
    hasReflection: false,
    has3dBevel: false
  }
];

let cachedAssetBundle: WordArtAndSegmentBundle | null = null;
let pendingAssetPromise: Promise<WordArtAndSegmentBundle> | null = null;

export function ensureWordArtAndSegmentLoaded(): Promise<WordArtAndSegmentBundle> {
  if (cachedAssetBundle) return Promise.resolve(cachedAssetBundle);
  if (pendingAssetPromise) return pendingAssetPromise;
  pendingAssetPromise = fetch(BUNDLE_ENDPOINT)
    .then((resp) => {
      if (!resp.ok) {
        throw new Error(t("writer.codec.wordArtLoadFailed", { url: BUNDLE_ENDPOINT, status: resp.status }));
      }
      return resp.json() as Promise<WordArtAndSegmentBundle>;
    })
    .then((bundleData) => {
      cachedAssetBundle = bundleData;
      return bundleData;
    })
    .catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      console.warn(t("writer.codec.wordArtFallbackWarn", { detail }));
      const fallbackBundle: WordArtAndSegmentBundle = {
        wordArtCount: FALLBACK_WORDART_PRESETS.length,
        wordArtPresets: FALLBACK_WORDART_PRESETS,
        firRuleCount: 0,
        firRules: [],
        secPhraseCount: 0,
        secPhrases: {},
        totalCorpusFreq: 7804833,
        vocabCount: 0,
        unigramFreq: {},
        endNoteActions: []
      };
      cachedAssetBundle = fallbackBundle;
      return fallbackBundle;
    });
  return pendingAssetPromise;
}

export function getLoadedWordArtPresets(): OfficialWordArtPreset[] {
  return cachedAssetBundle?.wordArtPresets.length
    ? cachedAssetBundle.wordArtPresets
    : FALLBACK_WORDART_PRESETS;
}

export function getLoadedEndNoteActions(): EndNoteUiAction[] {
  return cachedAssetBundle?.endNoteActions ?? [];
}

function resolveSchemeKeyHex(schemeKey: string, palette: WordArtSchemePalette): string {
  const mappedKey =
    schemeKey === "tx1"
      ? "dk1"
      : schemeKey === "bg1"
        ? "lt1"
        : schemeKey === "tx2"
          ? "dk2"
          : schemeKey === "bg2"
            ? "lt2"
            : schemeKey;
  const paletteRecord = palette as unknown as Record<string, string>;
  return paletteRecord[mappedKey] ?? palette.accent1;
}

function parseHexToRgbTuple(hexStr: string): [number, number, number] {
  const clean = hexStr.replace("#", "").padEnd(6, "0");
  const red = Number.parseInt(clean.slice(0, 2), 16) || 0;
  const green = Number.parseInt(clean.slice(2, 4), 16) || 0;
  const blue = Number.parseInt(clean.slice(4, 6), 16) || 0;
  return [red, green, blue];
}

export function resolveWordArtColorCss(
  colorNode: WordArtColorNode | null,
  palette: WordArtSchemePalette = DEFAULT_WORDART_PALETTE
): string {
  if (!colorNode) return palette.accent1;
  const baseHex =
    colorNode.kind === "scheme" ? resolveSchemeKeyHex(colorNode.val, palette) : colorNode.val;
  let [red, green, blue] = parseHexToRgbTuple(baseHex);

  const lumMod = (colorNode.mods.lumMod ?? OPENXML_MOD_UNIT) / OPENXML_MOD_UNIT;
  const lumOff = (colorNode.mods.lumOff ?? 0) / OPENXML_MOD_UNIT;
  const tintRatio = (colorNode.mods.tint ?? 0) / OPENXML_MOD_UNIT;

  const adjustChannel = (channel: number): number => {
    let val = channel * lumMod + 255 * lumOff;
    if (tintRatio > 0) {
      val = val + (255 - val) * (1 - tintRatio);
    }
    return Math.max(0, Math.min(255, Math.round(val)));
  };
  red = adjustChannel(red);
  green = adjustChannel(green);
  blue = adjustChannel(blue);

  const alphaMod = colorNode.mods.alpha !== undefined ? colorNode.mods.alpha / OPENXML_MOD_UNIT : 1;
  if (alphaMod < 0.999) {
    return `rgba(${red}, ${green}, ${blue}, ${alphaMod.toFixed(2)})`;
  }
  return `rgb(${red}, ${green}, ${blue})`;
}

function computeWordArtShadowCss(
  preset: OfficialWordArtPreset,
  palette: WordArtSchemePalette
): string {
  const shadows: string[] = [];
  if (preset.has3dBevel) {
    shadows.push("1px 1px 0 #cbd5e1", "2px 2px 0 #94a3b8", "3px 3px 4px rgba(15,23,42,0.35)");
  }
  if (preset.shadow) {
    const rad = preset.shadow.dirDeg * DEG_TO_RAD;
    const offsetX = (Math.cos(rad) * preset.shadow.distPx).toFixed(1);
    const offsetY = (Math.sin(rad) * preset.shadow.distPx).toFixed(1);
    const shClr = resolveWordArtColorCss(preset.shadow.color, palette);
    shadows.push(`${offsetX}px ${offsetY}px ${preset.shadow.blurPx}px ${shClr}`);
  }
  if (preset.glow) {
    const glowClr = resolveWordArtColorCss(preset.glow.color, palette);
    shadows.push(`0 0 ${preset.glow.radPx}px ${glowClr}`, `0 0 ${preset.glow.radPx * 1.8}px ${glowClr}`);
  }
  return shadows.length > 0 ? `text-shadow:${shadows.join(",")};` : "";
}

export function computeWordArtInlineCss(
  preset: OfficialWordArtPreset,
  palette: WordArtSchemePalette = DEFAULT_WORDART_PALETTE
): string {
  const rules: string[] = ["font-weight:800;", "display:inline-block;", "line-height:1.25;"];
  if (preset.fillMode === "none") {
    rules.push("color:transparent;");
  } else if (preset.fillMode === "grad" && preset.fillStops.length >= 2) {
    const stopList = preset.fillStops
      .map((stop) => `${resolveWordArtColorCss(stop.color, palette)} ${stop.pos}%`)
      .join(", ");
    rules.push(`background-image:linear-gradient(${preset.gradAngleDeg}deg, ${stopList});`);
    rules.push("-webkit-background-clip:text;", "background-clip:text;", "color:transparent;");
  } else if (preset.fillMode === "pattern" && preset.fillStops.length >= 2) {
    const fgCss = resolveWordArtColorCss(preset.fillStops[0].color, palette);
    const bgCss = resolveWordArtColorCss(preset.fillStops[1].color, palette);
    rules.push(`background-image:repeating-linear-gradient(-45deg, ${fgCss} 0 3px, ${bgCss} 3px 6px);`);
    rules.push("-webkit-background-clip:text;", "background-clip:text;", "color:transparent;");
  } else {
    const solidCss = resolveWordArtColorCss(preset.fillStops[0]?.color ?? null, palette);
    rules.push(`color:${solidCss};`);
  }

  if (preset.strokePt > 0 && preset.strokeColor) {
    const strokeCss = resolveWordArtColorCss(preset.strokeColor, palette);
    rules.push(`-webkit-text-stroke:${Math.max(0.6, preset.strokePt)}pt ${strokeCss};`);
  }
  const shadowRule = computeWordArtShadowCss(preset, palette);
  if (shadowRule) rules.push(shadowRule);
  return rules.join("");
}

export function buildEditableWordArtHtml(
  typeId: number,
  sampleText: string,
  palette: WordArtSchemePalette = DEFAULT_WORDART_PALETTE
): string {
  const presets = getLoadedWordArtPresets();
  const target = presets.find((item) => item.typeId === typeId) ?? presets[0];
  const coreCss = computeWordArtInlineCss(target, palette);
  const safeText = sampleText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const reflectionAttr = target.hasReflection ? ` data-wo-wordart-reflect="${safeText}"` : "";
  const reflectClass = target.hasReflection ? " wo-wordart-box has-reflection" : " wo-wordart-box";
  return `<div data-wo-shape="1" data-wo-wordart-type="${target.typeId}" class="${reflectClass}" style="margin:14px 0;padding:8px 14px;display:inline-block;"><span contenteditable="true" style="font-size:28pt;${coreCss}"${reflectionAttr}>${safeText}</span></div>`;
}

function applySingleFirRuleAtPosition(
  chars: string[],
  pinyins: string[],
  pos: number,
  rule: ToneSandhiFirRule
): void {
  if (pos + rule.tokens.length > chars.length) return;
  let targetSlot = -1;
  for (let k = 0; k < rule.tokens.length; k += 1) {
    const patToken = rule.tokens[k];
    if (patToken === "#") continue;
    if (chars[pos + k] !== patToken) return;
    if (pinyins[pos + k] === rule.orig) {
      targetSlot = pos + k;
    }
  }
  if (targetSlot >= 0) {
    pinyins[targetSlot] = rule.sandhi;
  }
}

export function applyOfficialToneSandhi(chars: string[], basePinyins: string[]): string[] {
  const adjusted = [...basePinyins];
  if (!cachedAssetBundle) return adjusted;

  const joined = chars.join("");
  for (const [phrase, pySeq] of Object.entries(cachedAssetBundle.secPhrases)) {
    let searchFrom = 0;
    while (searchFrom <= joined.length - phrase.length) {
      const hitIdx = joined.indexOf(phrase, searchFrom);
      if (hitIdx < 0) break;
      for (let k = 0; k < pySeq.length && hitIdx + k < adjusted.length; k += 1) {
        adjusted[hitIdx + k] = pySeq[k];
      }
      searchFrom = hitIdx + phrase.length;
    }
  }

  for (let i = 0; i < chars.length; i += 1) {
    for (const firRule of cachedAssetBundle.firRules) {
      applySingleFirRuleAtPosition(chars, adjusted, i, firRule);
    }
  }
  return adjusted;
}

function isSingleCjkChar(charVal: string): boolean {
  const code = charVal.codePointAt(0) ?? 0;
  return code >= CJK_CHAR_START && code <= CJK_CHAR_END;
}

function segmentPureCjkRun(cjkRun: string): string[] {
  const chars = Array.from(cjkRun);
  const runLen = chars.length;
  if (runLen <= 1) return chars;

  const freqTable = cachedAssetBundle?.unigramFreq ?? {};
  const totalFreq = cachedAssetBundle?.totalCorpusFreq ?? 7804833;
  const bestScore = new Float64Array(runLen + 1).fill(-Infinity);
  const nextBoundary = new Int32Array(runLen + 1);
  bestScore[runLen] = 0;

  for (let i = runLen - 1; i >= 0; i -= 1) {
    const maxEnd = Math.min(runLen, i + MAX_SEGMENT_WORD_LEN);
    for (let j = i + 1; j <= maxEnd; j += 1) {
      const candidate = chars.slice(i, j).join("");
      const rawFreq = j - i === 1 ? (freqTable[candidate] ?? 2) : (freqTable[candidate] ?? 0);
      if (j - i > 1 && rawFreq === 0) continue;
      const logProb = Math.log(Math.max(UNKNOWN_CHAR_FREQ, rawFreq) / totalFreq);
      const candidateScore = logProb + bestScore[j];
      if (candidateScore > bestScore[i]) {
        bestScore[i] = candidateScore;
        nextBoundary[i] = j;
      }
    }
  }

  const tokens: string[] = [];
  let cursor = 0;
  while (cursor < runLen) {
    const endIdx = nextBoundary[cursor] > cursor ? nextBoundary[cursor] : cursor + 1;
    tokens.push(chars.slice(cursor, endIdx).join(""));
    cursor = endIdx;
  }
  return tokens;
}

export function segmentChineseByUnigramViterbi(plainText: string): ChineseSegmentReport {
  const words: string[] = [];
  const suspectFragments: string[] = [];
  let chineseWordCount = 0;
  let singleCharCount = 0;

  const runs = plainText.match(/[\u4e00-\u9fa5]+|[A-Za-z0-9_]+/g) ?? [];
  for (const runStr of runs) {
    if (!isSingleCjkChar(runStr[0] ?? "")) {
      words.push(runStr);
      continue;
    }
    const segTokens = segmentPureCjkRun(runStr);
    let consecutiveSingles: string[] = [];
    for (const tok of segTokens) {
      words.push(tok);
      chineseWordCount += 1;
      if (tok.length === 1) {
        singleCharCount += 1;
        consecutiveSingles.push(tok);
      } else {
        if (consecutiveSingles.length >= MIN_SUSPECT_RUN_LEN) {
          suspectFragments.push(consecutiveSingles.join(""));
        }
        consecutiveSingles = [];
      }
    }
    if (consecutiveSingles.length >= MIN_SUSPECT_RUN_LEN) {
      suspectFragments.push(consecutiveSingles.join(""));
    }
  }
  return { words, chineseWordCount, singleCharCount, suspectFragments };
}

function ensureEndnoteSectionElement(pageEl: HTMLElement): HTMLElement {
  let sectionEl = pageEl.querySelector<HTMLElement>("section.wo-endnote-section");
  if (!sectionEl) {
    sectionEl = document.createElement("section");
    sectionEl.className = "wo-endnote-section";
    const divider = document.createElement("div");
    divider.className = "wo-endnote-divider";
    divider.textContent = t("writer.canvas.endnoteSectionHeading");
    sectionEl.appendChild(divider);
    pageEl.appendChild(sectionEl);
  }
  return sectionEl;
}

export function insertInteractiveEndnoteCitation(
  pageEl: HTMLElement,
  noteDetailText: string
): number {
  const existingRefs = pageEl.querySelectorAll<HTMLElement>("sup[data-wo-endnote-ref]");
  const nextNum = existingRefs.length + 1;
  const refId = `wo-en-ref-${nextNum}`;
  const noteId = `wo-en-note-${nextNum}`;

  const supEl = Object.assign(document.createElement("sup"), {
    id: refId,
    className: "wo-endnote-sup",
    textContent: `[${nextNum}]`,
    title: t("writer.canvas.endnoteJumpToNoteTip", { num: nextNum })
  });
  supEl.dataset.woEndnoteRef = String(nextNum);
  supEl.addEventListener("click", () => {
    document.getElementById(noteId)?.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && pageEl.contains(sel.anchorNode)) {
    const range = sel.getRangeAt(0);
    range.collapse(false);
    range.insertNode(supEl);
  } else {
    (pageEl.querySelector("p:last-of-type") ?? pageEl).appendChild(supEl);
  }

  const sectionEl = ensureEndnoteSectionElement(pageEl);
  const itemDiv = Object.assign(document.createElement("div"), { id: noteId, className: "wo-endnote-item" });
  const backTip = t("writer.canvas.endnoteJumpBackTip").replace(/"/g, "&quot;");
  itemDiv.innerHTML = `<span class="wo-endnote-back" title="${backTip}">[${nextNum}] ↑</span> <span contenteditable="true">${noteDetailText}</span>`;
  itemDiv.querySelector(".wo-endnote-back")?.addEventListener("click", () => {
    document.getElementById(refId)?.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  sectionEl.appendChild(itemDiv);
  return nextNum;
}

