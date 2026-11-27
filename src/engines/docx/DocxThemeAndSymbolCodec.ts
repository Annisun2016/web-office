import type { CustomNumberedSpec, NumberStyleId, OutlineLevelSpec } from "../OutlineNumberingModel";
import type { DocxNumberingLevelInfo, LiteElement } from "./DocxTypes";
import { escapeXml, findChildByLocal, findChildrenByLocal, findDescendantsByLocal, getAttrByLocal, parseXmlDocument } from "./DocxXmlDom";

declare module "./DocxTypes" {
  interface DocxExportOptions {
    headingOutlineSpec?: string;
  }

  interface DocxExportContext {
    usedStyleIds?: Set<string>;
    numIdByGroupId?: Map<string, number>;
  }

  interface DocxImportContext {
    defaultParagraphStyle?: DocxStyleResolved;
  }

  interface DocxStyleResolved {
    leftChars?: number;
    rightChars?: number;
    hangingChars?: number;
    beforeLines?: number;
    afterLines?: number;
  }

  interface DocxNumberingLevelInfo {
    tabPosTw?: number;
    firstLineChars?: number;
    bulletFont?: string;
  }
}

export interface DocxThemeResolved {
  majorLatinFont: string;
  majorEastAsiaFont: string;
  minorLatinFont: string;
  minorEastAsiaFont: string;
  colorsBySlot: Map<string, string>;
}

const WINGDINGS_LOW_MAP: Readonly<Record<number, string>> = {
  0x21: "✏", 0x22: "✂", 0x28: "☎", 0x29: "✆", 0x2a: "✉", 0x36: "⌛",
  0x4a: "☺", 0x4b: "😐", 0x4c: "☹", 0x4e: "☠", 0x52: "☼", 0x54: "❄", 0x56: "✞",
  0x6c: "●", 0x6d: "❍", 0x6e: "■", 0x6f: "□", 0x70: "❑", 0x71: "❒", 0x73: "⧫",
  0x74: "❖", 0x75: "◆", 0x76: "❖", 0x9f: "•", 0xa1: "○", 0xa4: "◉", 0xa7: "▪",
  0xa8: "☐", 0xab: "★", 0xac: "✶", 0xb2: "✧", 0xb6: "✰", 0xb7: "•", 0xd8: "➢",
  0xdc: "➲", 0xe0: "➡", 0xe8: "➔", 0xef: "⇦", 0xf0: "⇨", 0xf1: "⇧", 0xf2: "⇩",
  0xfb: "✗", 0xfc: "✔", 0xfd: "☒", 0xfe: "☑"
};

const WINGDINGS2_LOW_MAP: Readonly<Record<number, string>> = {
  0x50: "✓", 0x51: "✗", 0x52: "☑", 0x53: "☒", 0x54: "☒",
  0x97: "•", 0x98: "●", 0x99: "○", 0x9e: "▪", 0xa2: "■", 0xa3: "□",
  0xac: "◆", 0xaf: "★", 0xb5: "✦"
};

const WEBDINGS_LOW_MAP: Readonly<Record<number, string>> = {
  0x33: "⏴", 0x34: "⏵", 0x35: "⏶", 0x36: "⏷", 0x3c: "⏪", 0x3d: "⏸", 0x3e: "⏩",
  0x61: "✓", 0x63: "⬜", 0x67: "⬛", 0x69: "ℹ", 0x6e: "●", 0x72: "✖", 0x73: "❓",
  0x78: "🚫", 0x7e: "⚡", 0x96: "❀", 0xb4: "☀"
};

const SYMBOL_LOW_MAP: Readonly<Record<number, string>> = {
  0x22: "∀", 0x24: "∃", 0x2a: "∗", 0x2d: "−", 0x40: "≅",
  0x41: "Α", 0x42: "Β", 0x43: "Χ", 0x44: "Δ", 0x45: "Ε", 0x46: "Φ", 0x47: "Γ",
  0x48: "Η", 0x49: "Ι", 0x4a: "ϑ", 0x4b: "Κ", 0x4c: "Λ", 0x4d: "Μ", 0x4e: "Ν",
  0x4f: "Ο", 0x50: "Π", 0x51: "Θ", 0x52: "Ρ", 0x53: "Σ", 0x54: "Τ", 0x55: "Υ",
  0x56: "ς", 0x57: "Ω", 0x58: "Ξ", 0x59: "Ψ", 0x5a: "Ζ", 0x5c: "∴", 0x5e: "⊥",
  0x61: "α", 0x62: "β", 0x63: "χ", 0x64: "δ", 0x65: "ε", 0x66: "φ", 0x67: "γ",
  0x68: "η", 0x69: "ι", 0x6a: "ϕ", 0x6b: "κ", 0x6c: "λ", 0x6d: "μ", 0x6e: "ν",
  0x6f: "ο", 0x70: "π", 0x71: "θ", 0x72: "ρ", 0x73: "σ", 0x74: "τ", 0x75: "υ",
  0x76: "ϖ", 0x77: "ω", 0x78: "ξ", 0x79: "ψ", 0x7a: "ζ", 0x7e: "∼",
  0xa3: "≤", 0xa5: "∞", 0xab: "↔", 0xac: "←", 0xad: "↑", 0xae: "→", 0xaf: "↓",
  0xb0: "°", 0xb1: "±", 0xb3: "≥", 0xb4: "×", 0xb5: "∝", 0xb6: "∂", 0xb7: "•",
  0xb8: "÷", 0xb9: "≠", 0xba: "≡", 0xbb: "≈", 0xbc: "…", 0xc4: "⊗", 0xc5: "⊕",
  0xc6: "∅", 0xc7: "∩", 0xc8: "∪", 0xcc: "⊂", 0xcd: "⊆", 0xce: "∈", 0xcf: "∉",
  0xd1: "∇", 0xd2: "®", 0xd3: "©", 0xd4: "™", 0xd5: "∏", 0xd6: "√", 0xd7: "⋅",
  0xd9: "∧", 0xda: "∨", 0xdb: "⇔", 0xdc: "⇐", 0xdd: "⇑", 0xde: "⇒", 0xdf: "⇓",
  0xe0: "◊", 0xe5: "∑", 0xf2: "∫"
};

const LEGACY_OFFICE_PUA_FALLBACK: Readonly<Record<number, string>> = {
  0xf052: "☑",
  0xf0fc00: "✔"
};

function resolveSymbolFontTable(fontName?: string | null): Readonly<Record<number, string>> | null {
  const normalized = (fontName ?? "").trim().toLowerCase();
  if (normalized === "wingdings") return WINGDINGS_LOW_MAP;
  if (normalized === "wingdings 2") return WINGDINGS2_LOW_MAP;
  if (normalized === "webdings") return WEBDINGS_LOW_MAP;
  if (normalized === "symbol") return SYMBOL_LOW_MAP;
  return null;
}

export function isKnownSymbolFontName(fontName?: string | null): boolean {
  return resolveSymbolFontTable(fontName) !== null;
}

export function mapSymbolCodePointByFont(codePoint: number, fontName?: string | null): string | null {
  const table = resolveSymbolFontTable(fontName);
  if (table) {
    if ((codePoint >= 0x20 && codePoint <= 0xff) || (codePoint >= 0xf020 && codePoint <= 0xf0ff)) {
      return table[codePoint & 0xff] ?? null;
    }
    return LEGACY_OFFICE_PUA_FALLBACK[codePoint] ?? null;
  }
  if (fontName && fontName.trim().length > 0) return null;
  if (LEGACY_OFFICE_PUA_FALLBACK[codePoint]) return LEGACY_OFFICE_PUA_FALLBACK[codePoint]!;
  if (codePoint >= 0xf020 && codePoint <= 0xf0ff) {
    return WINGDINGS_LOW_MAP[codePoint & 0xff] ?? WINGDINGS2_LOW_MAP[codePoint & 0xff] ?? null;
  }
  return null;
}

export function normalizeLegacyBulletAndPuaText(rawText: string, symbolFont?: string | null): string {
  if (!rawText) return "";
  const hasSymFont = isKnownSymbolFontName(symbolFont);
  let changed = false;
  const chars = Array.from(rawText).map((ch) => {
    const cp = ch.codePointAt(0) ?? 0;
    const mapped = hasSymFont ? mapSymbolCodePointByFont(cp, symbolFont) : mapSymbolCodePointByFont(cp, null);
    if (mapped) {
      changed = true;
      return mapped;
    }
    return ch;
  });
  return changed ? chars.join("") : rawText;
}

export function resolveLegacySymElementChar(symEl: LiteElement): string {
  const rawChar = (getAttrByLocal(symEl, "char") ?? "").trim().toUpperCase().replace(/^0X/, "");
  if (!rawChar) return "";
  const codePoint = Number.parseInt(rawChar, 16);
  if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return "";
  const fontAttr = getAttrByLocal(symEl, "font");
  const mapped = fontAttr ? mapSymbolCodePointByFont(codePoint, fontAttr) : mapSymbolCodePointByFont(codePoint, "Wingdings");
  if (mapped) return mapped;
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return "";
  return String.fromCodePoint(codePoint);
}

function extractEastAsiaFontFromGroup(fontGroupEl: LiteElement | undefined): string {
  if (!fontGroupEl) return "";
  const eaAttr = getAttrByLocal(findChildByLocal(fontGroupEl, "ea"), "typeface") ?? "";
  if (eaAttr) return eaAttr;
  for (const fontEl of findChildrenByLocal(fontGroupEl, "font")) {
    const script = getAttrByLocal(fontEl, "script") ?? "";
    if (script === "Hans" || script === "Jpan") {
      const tf = getAttrByLocal(fontEl, "typeface") ?? "";
      if (tf) return tf;
    }
  }
  return "";
}

function extractSchemeHexFromSlot(slotEl: LiteElement): string | null {
  const srgb = getAttrByLocal(findChildByLocal(slotEl, "srgbClr"), "val");
  if (srgb) return srgb.toUpperCase();
  const sysClr = findChildByLocal(slotEl, "sysClr");
  const lastClr = getAttrByLocal(sysClr, "lastClr");
  if (lastClr) return lastClr.toUpperCase();
  const valAttr = getAttrByLocal(sysClr, "val") ?? "";
  if (/windowtext/i.test(valAttr)) return "000000";
  if (/window/i.test(valAttr)) return "FFFFFF";
  return null;
}

export function parseDocxThemeXml(xmlText: string | undefined): DocxThemeResolved {
  const fallback: DocxThemeResolved = {
    majorLatinFont: "Calibri Light",
    majorEastAsiaFont: "宋体",
    minorLatinFont: "Calibri",
    minorEastAsiaFont: "宋体",
    colorsBySlot: new Map<string, string>([
      ["dk1", "000000"], ["lt1", "FFFFFF"], ["dk2", "44546A"], ["lt2", "E7E6E6"],
      ["accent1", "5B9BD5"], ["accent2", "ED7D31"], ["accent3", "A5A5A5"],
      ["accent4", "FFC000"], ["accent5", "4472C4"], ["accent6", "70AD47"],
      ["hlink", "0563C1"], ["folHlink", "954F72"],
      ["text1", "000000"], ["background1", "FFFFFF"], ["text2", "44546A"], ["background2", "E7E6E6"]
    ])
  };
  if (!xmlText) return fallback;
  const root = parseXmlDocument(xmlText);
  const clrScheme = findDescendantsByLocal(root, "clrScheme")[0];
  if (clrScheme) {
    for (const slotEl of clrScheme.children) {
      const hex = extractSchemeHexFromSlot(slotEl);
      if (hex) fallback.colorsBySlot.set(slotEl.localName, hex);
    }
    fallback.colorsBySlot.set("text1", fallback.colorsBySlot.get("dk1") ?? "000000");
    fallback.colorsBySlot.set("background1", fallback.colorsBySlot.get("lt1") ?? "FFFFFF");
    fallback.colorsBySlot.set("text2", fallback.colorsBySlot.get("dk2") ?? "44546A");
    fallback.colorsBySlot.set("background2", fallback.colorsBySlot.get("lt2") ?? "E7E6E6");
  }
  const fontScheme = findDescendantsByLocal(root, "fontScheme")[0];
  const majorEl = findChildByLocal(fontScheme, "majorFont");
  const minorEl = findChildByLocal(fontScheme, "minorFont");
  fallback.majorLatinFont = getAttrByLocal(findChildByLocal(majorEl, "latin"), "typeface") || fallback.majorLatinFont;
  fallback.minorLatinFont = getAttrByLocal(findChildByLocal(minorEl, "latin"), "typeface") || fallback.minorLatinFont;
  fallback.majorEastAsiaFont = extractEastAsiaFontFromGroup(majorEl) || fallback.majorEastAsiaFont;
  fallback.minorEastAsiaFont = extractEastAsiaFontFromGroup(minorEl) || fallback.minorEastAsiaFont;
  return fallback;
}

export function resolveThemeFontName(themeToken: string | null | undefined, theme?: DocxThemeResolved): string | undefined {
  if (!themeToken) return undefined;
  const resolved = theme ?? parseDocxThemeXml(undefined);
  if (themeToken.startsWith("majorEastAsia")) return resolved.majorEastAsiaFont;
  if (themeToken.startsWith("minorEastAsia")) return resolved.minorEastAsiaFont;
  if (themeToken.startsWith("major")) return resolved.majorLatinFont;
  if (themeToken.startsWith("minor")) return resolved.minorLatinFont;
  return undefined;
}

export function applyThemeTintOrShadeHex(baseHex: string, themeTintHex?: string | null, themeShadeHex?: string | null): string {
  const clean = baseHex.replace(/^#/, "").padStart(6, "0").slice(0, 6);
  let rChan = Number.parseInt(clean.slice(0, 2), 16);
  let gChan = Number.parseInt(clean.slice(2, 4), 16);
  let bChan = Number.parseInt(clean.slice(4, 6), 16);
  if (themeShadeHex) {
    const shadeFactor = Math.max(0, Math.min(255, Number.parseInt(themeShadeHex, 16))) / 255;
    if (Number.isFinite(shadeFactor)) {
      rChan = Math.round(rChan * shadeFactor);
      gChan = Math.round(gChan * shadeFactor);
      bChan = Math.round(bChan * shadeFactor);
    }
  } else if (themeTintHex) {
    const tintFactor = Math.max(0, Math.min(255, Number.parseInt(themeTintHex, 16))) / 255;
    if (Number.isFinite(tintFactor)) {
      rChan = Math.round(rChan * tintFactor + 255 * (1 - tintFactor));
      gChan = Math.round(gChan * tintFactor + 255 * (1 - tintFactor));
      bChan = Math.round(bChan * tintFactor + 255 * (1 - tintFactor));
    }
  }
  return [rChan, gChan, bChan].map((ch) => Math.max(0, Math.min(255, ch)).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function resolveWordColorElementHex(
  el: LiteElement | undefined,
  valAttrName: string,
  themeAttrName: string,
  tintAttrName: string,
  shadeAttrName: string,
  theme?: DocxThemeResolved
): string | undefined {
  if (!el) return undefined;
  const direct = getAttrByLocal(el, valAttrName);
  if (direct && direct !== "auto" && direct !== "none" && /^[0-9a-fA-F]{6}$/.test(direct)) {
    return direct.toUpperCase();
  }
  const slotName = getAttrByLocal(el, themeAttrName);
  if (!slotName) return undefined;
  const baseHex = theme?.colorsBySlot.get(slotName);
  if (!baseHex) return undefined;
  return applyThemeTintOrShadeHex(baseHex, getAttrByLocal(el, tintAttrName), getAttrByLocal(el, shadeAttrName));
}

const HEAVENLY_STEMS = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
const EARTHLY_BRANCHES = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
const CIRCLED_IDEOGRAPHS = ["㊀", "㊁", "㊂", "㊃", "㊄", "㊅", "㊆", "㊇", "㊈", "㊉"];
const FULLSTOP_DIGITS = Array.from("⒈⒉⒊⒋⒌⒍⒎⒏⒐⒑⒒⒓⒔⒕⒖⒗⒘⒙⒚⒛");
const IDEOGRAPH_DIGITAL_CHARS = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function renderChineseFourDigitSection(
  sec: number,
  digits: readonly string[],
  units: readonly string[],
  omitLeadOne: boolean
): string {
  if (sec === 0) return "";
  if (omitLeadOne && sec >= 10 && sec < 20) {
    return `${units[1]}${sec === 10 ? "" : digits[sec % 10]}`;
  }
  let out = "";
  let zeroPending = false;
  for (let pos = 3; pos >= 0; pos -= 1) {
    const digitVal = Math.floor(sec / 10 ** pos) % 10;
    if (digitVal === 0) {
      if (out.length > 0) zeroPending = true;
    } else {
      if (zeroPending) { out += digits[0]; zeroPending = false; }
      out += `${digits[digitVal]}${units[pos]}`;
    }
  }
  return out;
}

export function formatChineseMyriadInt(
  numVal: number,
  digits: readonly string[],
  isLegal: boolean,
  myriadUnit = "万"
): string {
  if (numVal <= 0) return digits[0];
  const units = isLegal ? ["", "拾", "佰", "仟"] : ["", "十", "百", "千"];
  if (numVal < 10000) return renderChineseFourDigitSection(numVal, digits, units, !isLegal);
  const high = Math.floor(numVal / 10000);
  const low = numVal % 10000;
  const highStr = `${renderChineseFourDigitSection(high, digits, units, !isLegal)}${myriadUnit}`;
  if (low === 0) return highStr;
  return `${highStr}${low < 1000 ? digits[0] : ""}${renderChineseFourDigitSection(low, digits, units, false)}`;
}

export function formatExtendedChineseOoxmlCounter(safeVal: number, numFmt: string): string | null {
  switch (numFmt) {
    case "ideographTraditional":
      return HEAVENLY_STEMS[(safeVal - 1) % HEAVENLY_STEMS.length];
    case "ideographZodiac":
      return EARTHLY_BRANCHES[(safeVal - 1) % EARTHLY_BRANCHES.length];
    case "ideographZodiacTraditional":
      return `${HEAVENLY_STEMS[(safeVal - 1) % 10]}${EARTHLY_BRANCHES[(safeVal - 1) % 12]}`;
    case "ideographEnclosedCircle":
      return safeVal <= CIRCLED_IDEOGRAPHS.length ? CIRCLED_IDEOGRAPHS[safeVal - 1] : String(safeVal);
    case "ideographDigital":
      return Array.from(String(safeVal)).map((ch) => IDEOGRAPH_DIGITAL_CHARS[Number(ch)] ?? ch).join("");
    case "decimalEnclosedFullstop":
      return safeVal <= FULLSTOP_DIGITS.length ? FULLSTOP_DIGITS[safeVal - 1] : `${safeVal}.`;
    case "decimalFullWidth":
    case "decimalFullWidth2":
      return Array.from(String(safeVal)).map((ch) => String.fromCodePoint(0xff10 + Number(ch))).join("");
    default:
      return null;
  }
}

export function mapOutlineStyleIdToOoxmlFmt(styleId: NumberStyleId): string {
  switch (styleId) {
    case 1: return "upperRoman";
    case 2: return "lowerRoman";
    case 3: return "upperLetter";
    case 4: return "lowerLetter";
    case 28: return "decimalEnclosedCircle";
    case 37: return "chineseCounting";
    case 255: return "none";
    default: return "decimal";
  }
}

export function convertOutlineSpecsToDocxLevels(specs: readonly OutlineLevelSpec[]): DocxNumberingLevelInfo[] {
  return specs.map((sp, idx) => {
    const isHanging = sp.firstLineIndentTw < 0;
    const suff: "tab" | "space" | "nothing" = sp.followWith === "none" ? "nothing" : sp.followWith === "space" ? "space" : "tab";
    const tabPosTw = suff === "tab" ? (sp.leftIndentTw > 0 ? sp.leftIndentTw : Math.max(420, Math.abs(sp.firstLineIndentTw))) : undefined;
    return {
      ilvl: idx,
      numFmt: mapOutlineStyleIdToOoxmlFmt(sp.numberStyle),
      lvlText: sp.formatTemplate,
      start: sp.startAt,
      leftTw: sp.leftIndentTw,
      hangingTw: isHanging ? Math.abs(sp.firstLineIndentTw) : undefined,
      firstLineTw: !isHanging && sp.firstLineIndentTw > 0 ? sp.firstLineIndentTw : undefined,
      tabPosTw,
      lvlJc: sp.numberAlignment,
      suff,
      isLgl: sp.isLegalStyle || undefined,
      lvlRestart: sp.restartAfterLevel === 0 ? 0 : (sp.restartAfterLevel > 0 ? sp.restartAfterLevel : undefined),
      linkedStyleId: sp.linkedHeadingLevel >= 1 && sp.linkedHeadingLevel <= 9 ? `Heading${sp.linkedHeadingLevel}` : undefined
    };
  });
}

export function convertCustomNumSpecToDocxLevels(spec: CustomNumberedSpec): DocxNumberingLevelInfo[] {
  const fmt = mapOutlineStyleIdToOoxmlFmt(spec.numberStyle);
  const hangTw = Math.max(0, spec.textIndentTw - spec.alignedAtTw);
  return Array.from({ length: 9 }, (_unused, idx) => ({
    ilvl: idx,
    numFmt: fmt,
    lvlText: idx === 0 ? spec.formatTemplate : `%${idx + 1}.`,
    start: idx === 0 ? spec.startAt : 1,
    leftTw: idx === 0 ? spec.textIndentTw : (idx + 1) * 420,
    hangingTw: idx === 0 ? hangTw : 240,
    tabPosTw: idx === 0 ? spec.tabSpaceTw : (idx + 1) * 420,
    lvlJc: spec.numberAlignment,
    suff: "tab"
  }));
}

export function serializeDocxLevelInfoToXml(lvl: DocxNumberingLevelInfo): string {
  const startVal = lvl.start ?? 1;
  const pStyleXml = lvl.linkedStyleId ? `<w:pStyle w:val="${escapeXml(lvl.linkedStyleId)}"/>` : "";
  const isLglXml = lvl.isLgl ? "<w:isLgl/>" : "";
  const restartXml = lvl.lvlRestart !== undefined ? `<w:lvlRestart w:val="${lvl.lvlRestart}"/>` : "";
  const effectiveSuff = lvl.suff ?? "tab";
  const suffXml = effectiveSuff !== "tab" ? `<w:suff w:val="${effectiveSuff}"/>` : "";
  const jcVal = lvl.lvlJc ?? "left";
  const tabPos = effectiveSuff === "tab" ? (lvl.tabPosTw ?? lvl.leftTw) : undefined;
  const tabsXml = tabPos !== undefined && tabPos > 0 ? `<w:tabs><w:tab w:val="num" w:pos="${tabPos}"/></w:tabs>` : "";
  const leftAttr = lvl.leftTw !== undefined ? ` w:left="${lvl.leftTw}"` : "";
  const hangAttr = lvl.hangingTw !== undefined ? ` w:hanging="${lvl.hangingTw}"` : "";
  const firstAttr = lvl.hangingTw === undefined && lvl.firstLineTw !== undefined ? ` w:firstLine="${lvl.firstLineTw}"` : "";
  const firstChAttr = lvl.hangingTw === undefined && lvl.firstLineTw === undefined && lvl.firstLineChars !== undefined ? ` w:firstLineChars="${lvl.firstLineChars}"` : "";
  const indXml = leftAttr || hangAttr || firstAttr || firstChAttr ? `<w:ind${leftAttr}${hangAttr}${firstAttr}${firstChAttr}/>` : "";
  const pPrXml = tabsXml || indXml ? `<w:pPr>${tabsXml}${indXml}</w:pPr>` : "";
  const cleanText = normalizeLegacyBulletAndPuaText(lvl.lvlText, lvl.bulletFont);
  return `<w:lvl w:ilvl="${lvl.ilvl}"><w:start w:val="${startVal}"/><w:numFmt w:val="${escapeXml(lvl.numFmt)}"/>${restartXml}${pStyleXml}${isLglXml}${suffXml}<w:lvlText w:val="${escapeXml(cleanText)}"/><w:lvlJc w:val="${jcVal}"/>${pPrXml}</w:lvl>`;
}
