import { t } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import { applyOfficialToneSandhi, ensureWordArtAndSegmentLoaded } from "./WoWordArtAndSegmentEngine";
import { getSelectedBlockElements, peekWriterRange } from "./WriterSelectionEngine";

export interface OfficialThmxColors {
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

export interface OfficialThmxTheme {
  id: string;
  name: string;
  colors: OfficialThmxColors;
  majorFont: string;
  minorFont: string;
}

interface ChineseDictAndThemeBundle {
  themeCount: number;
  themes: OfficialThmxTheme[];
  pinyinCount: number;
  pinyinMap: Record<string, string>;
  polyphoneRuleCount: number;
  polyphoneWords: Record<string, string>;
  strokeCount: number;
  strokeMap: Record<string, number>;
}

const DICT_AND_THEME_ENDPOINT = resolvePublicAssetUrl("wo_chinese_dict_and_themes.json");
const CJK_UNIFIED_START = 0x4e00;
const CJK_UNIFIED_END = 0x9fa5;
const MAX_POLYPHONE_WINDOW = 4;
const UNKNOWN_STROKE_FALLBACK = 0x1ffff;
const TONE_VOWEL_MAP: Record<string, readonly [string, number]> = {
  ā: ["a", 1], á: ["a", 2], ǎ: ["a", 3], à: ["a", 4],
  ē: ["e", 1], é: ["e", 2], ě: ["e", 3], è: ["e", 4],
  ī: ["i", 1], í: ["i", 2], ǐ: ["i", 3], ì: ["i", 4],
  ō: ["o", 1], ó: ["o", 2], ǒ: ["o", 3], ò: ["o", 4],
  ū: ["u", 1], ú: ["u", 2], ǔ: ["u", 3], ù: ["u", 4],
  ǖ: ["v", 1], ǘ: ["v", 2], ǚ: ["v", 3], ǜ: ["v", 4], ü: ["v", 5]
};

function buildFallbackThmxThemes(): OfficialThmxTheme[] {
  return [
    {
      id: "Office",
      name: t("writer.codec.defaultThemeName"),
      colors: {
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
      },
      majorFont: "PingFang SC",
      minorFont: "PingFang SC"
    }
  ];
}

let cachedBundle: ChineseDictAndThemeBundle | null = null;
let pendingBundlePromise: Promise<ChineseDictAndThemeBundle> | null = null;

export function ensureChineseDictAndThemesLoaded(): Promise<ChineseDictAndThemeBundle> {
  if (cachedBundle) return Promise.resolve(cachedBundle);
  if (pendingBundlePromise) return pendingBundlePromise;
  pendingBundlePromise = fetch(DICT_AND_THEME_ENDPOINT)
    .then((resp) => {
      if (!resp.ok) {
        throw new Error(t("writer.codec.dictThemeLoadFailed", { url: DICT_AND_THEME_ENDPOINT, status: resp.status }));
      }
      return resp.json() as Promise<ChineseDictAndThemeBundle>;
    })
    .then((data) => {
      cachedBundle = data;
      return data;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(t("writer.codec.dictThemeFallbackWarn", { msg }));
      const fallbackThemes = buildFallbackThmxThemes();
      const fallback: ChineseDictAndThemeBundle = {
        themeCount: fallbackThemes.length,
        themes: fallbackThemes,
        pinyinCount: 0,
        pinyinMap: {},
        polyphoneRuleCount: 0,
        polyphoneWords: {},
        strokeCount: 0,
        strokeMap: {}
      };
      cachedBundle = fallback;
      return fallback;
    });
  return pendingBundlePromise;
}

export function getLoadedOfficialThmxThemes(): OfficialThmxTheme[] {
  return cachedBundle?.themes.length ? cachedBundle.themes : buildFallbackThmxThemes();
}

export function findOfficialThmxById(themeId: string): OfficialThmxTheme {
  const list = getLoadedOfficialThmxThemes();
  return list.find((item) => item.id.toLowerCase() === themeId.toLowerCase()) ?? list[0];
}

function isCjkIdeograph(charStr: string): boolean {
  const code = charStr.codePointAt(0) ?? 0;
  return code >= CJK_UNIFIED_START && code <= CJK_UNIFIED_END;
}

export function resolveCharContextualPinyin(fullText: string, charIndex: number): string {
  const targetChar = fullText[charIndex] ?? "";
  if (!cachedBundle || !isCjkIdeograph(targetChar)) return "";

  for (let winLen = MAX_POLYPHONE_WINDOW; winLen >= 2; winLen -= 1) {
    const minStart = Math.max(0, charIndex - winLen + 1);
    const maxStart = Math.min(charIndex, fullText.length - winLen);
    for (let startIdx = minStart; startIdx <= maxStart; startIdx += 1) {
      const subWord = fullText.slice(startIdx, startIdx + winLen);
      const polyReading = cachedBundle.polyphoneWords[`${targetChar}:${subWord}`];
      if (polyReading) return polyReading;
    }
  }
  return cachedBundle.pinyinMap[targetChar] ?? "";
}

export function buildRubyAnnotatedHtml(plainText: string): string {
  void ensureWordArtAndSegmentLoaded();
  const chars = Array.from(plainText);
  const fullJoined = chars.join("");
  const basePinyins = chars.map((_ch, idx) => resolveCharContextualPinyin(fullJoined, idx));
  const tonedPinyins = applyOfficialToneSandhi(chars, basePinyins);
  const segments: string[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    const safeCh = chars[i].replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const py = tonedPinyins[i] ?? "";
    if (py) {
      segments.push(`<ruby class="wo-ruby-phonetic">${safeCh}<rt>${py}</rt></ruby>`);
    } else {
      segments.push(safeCh);
    }
  }
  return segments.join("");
}

function computeStringStrokeKey(text: string): number[] {
  const keys: number[] = [];
  for (const ch of Array.from(text.trim())) {
    const dictWeight = cachedBundle?.strokeMap[ch];
    if (dictWeight !== undefined) {
      keys.push(dictWeight);
    } else if (isCjkIdeograph(ch)) {
      keys.push(UNKNOWN_STROKE_FALLBACK + (ch.codePointAt(0) ?? 0));
    } else {
      keys.push(ch.codePointAt(0) ?? 0);
    }
  }
  return keys;
}

function splitSyllableBaseAndTone(rawSyllable: string): { base: string; tone: number } {
  let tone = 5;
  let base = "";
  for (const ch of Array.from(rawSyllable.toLowerCase())) {
    const mapped = TONE_VOWEL_MAP[ch];
    if (mapped) {
      base += mapped[0];
      tone = mapped[1];
    } else if (ch >= "1" && ch <= "5") {
      tone = Number(ch);
    } else {
      base += ch;
    }
  }
  return { base, tone };
}

function compareByPinyinAndTone(leftText: string, rightText: string): number {
  const lChars = Array.from(leftText.trim());
  const rChars = Array.from(rightText.trim());
  const lFull = lChars.join("");
  const rFull = rChars.join("");
  const minLen = Math.min(lChars.length, rChars.length);
  for (let i = 0; i < minLen; i += 1) {
    if (lChars[i] === rChars[i]) continue;
    const lRawPy = resolveCharContextualPinyin(lFull, i);
    const rRawPy = resolveCharContextualPinyin(rFull, i);
    if (lRawPy && rRawPy) {
      const lPart = splitSyllableBaseAndTone(lRawPy);
      const rPart = splitSyllableBaseAndTone(rRawPy);
      if (lPart.base !== rPart.base) return lPart.base < rPart.base ? -1 : 1;
      if (lPart.tone !== rPart.tone) return lPart.tone - rPart.tone;
    } else if (lRawPy !== rRawPy) {
      return lRawPy ? 1 : -1;
    }
    const locCmp = lChars[i].localeCompare(rChars[i], "zh-CN");
    if (locCmp !== 0) return locCmp;
    return (lChars[i].codePointAt(0) ?? 0) - (rChars[i].codePointAt(0) ?? 0);
  }
  return lChars.length - rChars.length;
}

function parseStrictSortableNumber(rawText: string): number {
  const cleaned = rawText.trim().replace(/^[¥$]/, "").replace(/,/g, "");
  if (!cleaned) return Number.NaN;
  const isPct = cleaned.endsWith("%");
  const core = isPct ? cleaned.slice(0, -1).trim() : cleaned;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(core)) return Number.NaN;
  const parsed = Number(core);
  return isPct ? parsed / 100 : parsed;
}

export function compareChineseStringsByMode(
  leftText: string,
  rightText: string,
  sortMode: "pinyin" | "stroke" | "numeric",
  isAscending: boolean
): number {
  const lEmpty = leftText.trim() === "";
  const rEmpty = rightText.trim() === "";
  if (lEmpty && rEmpty) return 0;
  if (lEmpty) return 1;
  if (rEmpty) return -1;
  const dir = isAscending ? 1 : -1;
  if (sortMode === "numeric") {
    const leftNum = parseStrictSortableNumber(leftText);
    const rightNum = parseStrictSortableNumber(rightText);
    const lIsNum = Number.isFinite(leftNum);
    const rIsNum = Number.isFinite(rightNum);
    if (lIsNum && rIsNum) return (leftNum - rightNum) * dir;
    if (lIsNum !== rIsNum) return (lIsNum ? -1 : 1) * dir;
  }
  if (sortMode === "stroke") {
    const leftStrokes = computeStringStrokeKey(leftText);
    const rightStrokes = computeStringStrokeKey(rightText);
    const minLen = Math.min(leftStrokes.length, rightStrokes.length);
    for (let i = 0; i < minLen; i += 1) {
      if (leftStrokes[i] !== rightStrokes[i]) return (leftStrokes[i] - rightStrokes[i]) * dir;
    }
    return (leftStrokes.length - rightStrokes.length) * dir;
  }
  return compareByPinyinAndTone(leftText, rightText) * dir;
}

function resolveWordToolTargetBlocks(pageEl: HTMLElement): HTMLElement[] {
  const activeRange = peekWriterRange(pageEl);
  if (activeRange && !activeRange.collapsed) {
    const selected = getSelectedBlockElements(pageEl).filter((el) => /^(P|LI|H[1-6])$/i.test(el.tagName));
    if (selected.length > 0) return selected;
  }
  return Array.from(pageEl.querySelectorAll<HTMLElement>("p, li"));
}

function collapseNonLatinWordSpaces(rawText: string): string {
  const noWideSpaces = rawText.replace(/\u3000+/g, "");
  return noWideSpaces.replace(/([ \t\u00a0]+)/g, (matchStr, _grp, offset: number, src: string) => {
    const prevChar = offset > 0 ? src[offset - 1] : "";
    const afterIdx = offset + matchStr.length;
    const nextChar = afterIdx < src.length ? src[afterIdx] : "";
    return /[A-Za-z0-9]/.test(prevChar) && /[A-Za-z0-9]/.test(nextChar) ? " " : "";
  });
}

function deleteBlankParagraphsInTargets(pageEl: HTMLElement, targets: HTMLElement[]): number {
  let removedCount = 0;
  for (const para of targets) {
    const hasMedia = Boolean(para.querySelector("img, svg, table, hr"));
    const cleanText = (para.textContent ?? "").replace(/[\s\u00a0\u3000]/g, "");
    if (!hasMedia && cleanText.length === 0 && pageEl.children.length > 1) {
      para.remove();
      removedCount += 1;
    }
  }
  return removedCount;
}

function deleteBlankParagraphsInPage(pageEl: HTMLElement): number {
  return deleteBlankParagraphsInTargets(pageEl, Array.from(pageEl.querySelectorAll<HTMLElement>("p")));
}

function stripLeadingSpacesInTextNode(rootEl: HTMLElement): void {
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
  const firstText = walker.nextNode() as Text | null;
  if (firstText && firstText.nodeValue) {
    firstText.nodeValue = firstText.nodeValue.replace(/^[\s\u00a0\u3000]+/, "");
  }
}

function stripAllSpacesInTextNodes(rootEl: HTMLElement): void {
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    if (cur.nodeValue) {
      cur.nodeValue = collapseNonLatinWordSpaces(cur.nodeValue);
    }
    cur = walker.nextNode() as Text | null;
  }
}

function convertSoftBreaksToParagraphs(targets: HTMLElement[]): void {
  targets.forEach((para) => {
    if (!para.querySelector("br")) return;
    const rawParts = para.innerHTML
      .split(/<br\s*\/?>/i)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (rawParts.length <= 1) {
      para.querySelectorAll("br").forEach((brEl) => brEl.remove());
      return;
    }
    const frag = document.createDocumentFragment();
    for (const htmlSegment of rawParts) {
      const nextPara = document.createElement("p");
      nextPara.style.cssText = para.style.cssText;
      nextPara.innerHTML = htmlSegment;
      frag.appendChild(nextPara);
    }
    para.replaceWith(frag);
  });
}

function executeSmartRearrangeOnPage(pageEl: HTMLElement): void {
  convertSoftBreaksToParagraphs(Array.from(pageEl.querySelectorAll<HTMLElement>("p")));
  deleteBlankParagraphsInPage(pageEl);
  pageEl.querySelectorAll<HTMLElement>("p").forEach((para) => {
    stripLeadingSpacesInTextNode(para);
    para.style.textIndent = "2em";
    para.style.lineHeight = "1.75";
    para.style.margin = "6px 0";
  });
  pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach((heading) => {
    stripLeadingSpacesInTextNode(heading);
    heading.style.textIndent = "0";
  });
}

function applyWordToolWhitespaceOrBreakCmd(pageEl: HTMLElement, normCmd: string): boolean {
  const targets = resolveWordToolTargetBlocks(pageEl);
  if (normCmd.includes("batchdelete_blankpage")) {
    pageEl.querySelectorAll("[data-wo-page-break]").forEach((brNode) => brNode.remove());
    deleteBlankParagraphsInTargets(pageEl, targets.filter((el) => el.tagName === "P"));
    return true;
  }
  if (normCmd.includes("deleteblankparagraph")) {
    deleteBlankParagraphsInTargets(pageEl, targets.filter((el) => el.tagName === "P"));
    return true;
  }
  if (normCmd.includes("deleteprefixspaces")) {
    targets.forEach(stripLeadingSpacesInTextNode);
    return true;
  }
  if (normCmd.includes("deletespaces")) {
    targets.forEach(stripAllSpacesInTextNodes);
    return true;
  }
  if (normCmd.includes("deletesoftreturn")) {
    targets.forEach((blk) => blk.querySelectorAll("br").forEach((brNode) => brNode.remove()));
    return true;
  }
  if (normCmd.includes("covertsoftreturntoreturn") || normCmd.includes("convertsoftreturn")) {
    convertSoftBreaksToParagraphs(targets.filter((el) => el.tagName === "P"));
    return true;
  }
  return false;
}

function convertToBlankParagraphSplitMode(pageEl: HTMLElement): void {
  const paras = Array.from(pageEl.querySelectorAll<HTMLElement>("p"));
  paras.forEach((para) => {
    para.style.marginTop = "0";
    para.style.marginBottom = "0";
    const isSelfBlank = (para.textContent ?? "").trim().length === 0 && !para.querySelector("img, table");
    const nextEl = para.nextElementSibling as HTMLElement | null;
    const isNextBlank = nextEl ? (nextEl.textContent ?? "").trim().length === 0 : true;
    if (!isSelfBlank && nextEl && !isNextBlank) {
      const blankPara = document.createElement("p");
      blankPara.innerHTML = "<br/>";
      para.after(blankPara);
    }
  });
}

function applyWordToolIndentOrKeepCmd(pageEl: HTMLElement, normCmd: string): boolean {
  const paras = resolveWordToolTargetBlocks(pageEl).filter((el) => el.tagName === "P");
  if (normCmd.includes("paragraphindent2spaces")) {
    paras.forEach((para) => { para.style.textIndent = "2em"; });
    return true;
  }
  if (normCmd.includes("texthangindent") || normCmd.includes("texthangalignment")) {
    paras.forEach((para) => {
      para.style.textIndent = "-2em";
      para.style.paddingLeft = "2em";
    });
    return true;
  }
  if (normCmd.includes("textkeepwhole") || normCmd.includes("textaswhole")) {
    paras.forEach((para) => { para.style.wordBreak = "keep-all"; });
    return true;
  }
  if (normCmd.includes("insertparagraphindent")) {
    paras.forEach((para) => {
      stripLeadingSpacesInTextNode(para);
      para.style.textIndent = "0";
      para.insertAdjacentText("afterbegin", "\u3000\u3000");
    });
    return true;
  }
  if (normCmd.includes("toblankparagraphsplitmode")) {
    convertToBlankParagraphSplitMode(pageEl);
    return true;
  }
  if (normCmd.includes("insertblankparagraphs")) {
    paras.forEach((para) => {
      const blankPara = document.createElement("p");
      blankPara.innerHTML = "<br/>";
      para.after(blankPara);
    });
    return true;
  }
  return false;
}

export function applyUiWordToolsCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (
    normCmd === "wordtools" ||
    normCmd.includes("smartrearrange") ||
    normCmd.includes("smartformatting") ||
    normCmd.includes("rearrangeparagraphs")
  ) {
    executeSmartRearrangeOnPage(pageEl);
    return true;
  }
  if (applyWordToolWhitespaceOrBreakCmd(pageEl, normCmd)) {
    return true;
  }
  return applyWordToolIndentOrKeepCmd(pageEl, normCmd);
}

function sortActiveTableRowsByColumn(
  activeTable: HTMLTableElement,
  colIdx: number,
  sortMode: "pinyin" | "stroke" | "numeric",
  isAscending: boolean
): boolean {
  const allRows = Array.from(activeTable.rows);
  if (allRows.length <= 2) return true;
  const dataRows = allRows.slice(1);
  dataRows.sort((leftRow, rightRow) =>
    compareChineseStringsByMode(
      leftRow.cells[colIdx]?.innerText ?? "",
      rightRow.cells[colIdx]?.innerText ?? "",
      sortMode,
      isAscending
    )
  );
  const tbody = activeTable.tBodies[0] ?? activeTable;
  dataRows.forEach((rowNode) => tbody.appendChild(rowNode));
  return true;
}

export function sortWriterTableOrParagraphs(pageEl: HTMLElement, normCmd: string): boolean {
  const isDescending = normCmd.includes("desc");
  const sortMode: "pinyin" | "stroke" | "numeric" = normCmd.includes("stroke")
    ? "stroke"
    : normCmd.includes("num")
      ? "numeric"
      : "pinyin";

  const sel = window.getSelection();
  const anchorEl =
    sel && sel.anchorNode
      ? sel.anchorNode.nodeType === Node.ELEMENT_NODE
        ? (sel.anchorNode as HTMLElement)
        : sel.anchorNode.parentElement
      : null;
  const activeCell = anchorEl?.closest<HTMLTableCellElement>("td, th");
  const activeTable = activeCell?.closest("table");

  if (activeTable && activeCell && pageEl.contains(activeTable)) {
    return sortActiveTableRowsByColumn(activeTable, activeCell.cellIndex, sortMode, !isDescending);
  }

  const paragraphs = Array.from(pageEl.children).filter(
    (node): node is HTMLElement => node.tagName === "P" && (node.textContent ?? "").trim().length > 0
  );
  if (paragraphs.length <= 1) return false;
  paragraphs.sort((leftPara, rightPara) =>
    compareChineseStringsByMode(leftPara.innerText, rightPara.innerText, sortMode, !isDescending)
  );
  const anchorAfter = paragraphs[0].previousElementSibling;
  paragraphs.forEach((paraNode) => {
    if (anchorAfter) anchorAfter.after(paraNode);
    else pageEl.appendChild(paraNode);
  });
  return true;
}

export function applyOfficialThmxToWriterPage(pageEl: HTMLElement, themeId: string): OfficialThmxTheme {
  const theme = findOfficialThmxById(themeId);
  pageEl.style.color = theme.colors.dk1;
  pageEl.style.fontFamily = `"${theme.minorFont}", "PingFang SC", sans-serif`;

  pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach((heading, idx) => {
    heading.style.color = idx === 0 ? theme.colors.dk2 : theme.colors.accent1;
    heading.style.fontFamily = `"${theme.majorFont}", "PingFang SC", sans-serif`;
  });
  pageEl.querySelectorAll<HTMLTableElement>("table").forEach((tbl) => {
    Array.from(tbl.rows).forEach((rowEl, rIdx) => {
      Array.from(rowEl.cells).forEach((cell) => {
        if (rIdx === 0) {
          cell.style.backgroundColor = theme.colors.accent1;
          cell.style.color = theme.colors.lt1;
        } else {
          cell.style.backgroundColor = rIdx % 2 === 1 ? theme.colors.lt1 : `${theme.colors.accent1}18`;
          cell.style.color = theme.colors.dk1;
        }
      });
    });
  });
  return theme;
}
