import { PX_PER_PT } from "../FontSizeScale";
import { sanitizeXml10Text } from "../Xml10Sanitizer";
import { TWIPS_PER_CSS_PX, TWIPS_PER_PT, type LiteElement, type LiteNode } from "./DocxTypes";

export const MAX_XML_ELEMENT_COUNT = 250_000;
export const MAX_XML_NESTING_DEPTH = 256;

const MAX_UNICODE_CODE_POINT = 0x10ffff;
const SURROGATE_MIN_CODE_POINT = 0xd800;
const SURROGATE_MAX_CODE_POINT = 0xdfff;
const UNICODE_REPLACEMENT_CHAR = "\uFFFD";

const HTML_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "wbr"]);
const TWIPS_PER_CM = 567;
const TWIPS_PER_MM = 56.7;
const TWIPS_PER_IN = 1440;
const DEFAULT_BASE_FONT_PT = 10.5;
const MIN_HALF_PT = 2;
const MAX_COLOR_CHANNEL = 255;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0"
};

const WORD_HIGHLIGHT_TO_HEX: Readonly<Record<string, string>> = {
  yellow: "FFFF00",
  green: "00FF00",
  cyan: "00FFFF",
  magenta: "FF00FF",
  blue: "0000FF",
  red: "FF0000",
  darkBlue: "000080",
  darkCyan: "008080",
  darkGreen: "008000",
  darkMagenta: "800080",
  darkRed: "800000",
  darkYellow: "808000",
  darkGray: "808080",
  lightGray: "C0C0C0",
  black: "000000",
  white: "FFFFFF"
};

export function escapeXml(raw: string): string {
  return sanitizeXml10Text(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeNumericEntityCodePoint(rawDigits: string, radix: number): string {
  const codePoint = Number.parseInt(rawDigits, radix);
  if (
    !Number.isFinite(codePoint) ||
    !Number.isInteger(codePoint) ||
    codePoint <= 0 ||
    codePoint > MAX_UNICODE_CODE_POINT ||
    (codePoint >= SURROGATE_MIN_CODE_POINT && codePoint <= SURROGATE_MAX_CODE_POINT)
  ) {
    return UNICODE_REPLACEMENT_CHAR;
  }
  return String.fromCodePoint(codePoint);
}

export function unescapeXml(raw: string): string {
  return raw.replace(
    /&(#x-?[0-9a-fA-F]+|#X-?[0-9a-fA-F]+|#-?[0-9]+|[a-zA-Z]+);/g,
    (fullMatch, entityBody: string) => {
      if (entityBody.startsWith("#x") || entityBody.startsWith("#X")) {
        return decodeNumericEntityCodePoint(entityBody.slice(2), 16);
      }
      if (entityBody.startsWith("#")) {
        return decodeNumericEntityCodePoint(entityBody.slice(1), 10);
      }
      return NAMED_ENTITIES[entityBody] ?? fullMatch;
    }
  );
}

function collectSubtreeTextIterative(rootChildNodes: readonly LiteNode[]): string {
  if (rootChildNodes.length === 0) return "";
  const textParts: string[] = [];
  const pendingStack: LiteNode[] = [];
  for (let i = rootChildNodes.length - 1; i >= 0; i -= 1) {
    pendingStack.push(rootChildNodes[i]!);
  }
  while (pendingStack.length > 0) {
    const current = pendingStack.pop()!;
    if (current.kind === "text") {
      if (current.text) textParts.push(current.text);
    } else {
      for (let i = current.childNodes.length - 1; i >= 0; i -= 1) {
        pendingStack.push(current.childNodes[i]!);
      }
    }
  }
  return textParts.join("");
}

export function createLiteElement(
  tagName: string,
  attrs: Map<string, string>,
  childNodes: LiteNode[]
): LiteElement {
  const colonPos = tagName.indexOf(":");
  const localName = colonPos >= 0 ? tagName.slice(colonPos + 1) : tagName;
  const children = childNodes.filter((node): node is LiteElement => node.kind === "element");
  let cachedTextContent: string | null = null;
  return {
    kind: "element",
    tagName,
    localName,
    attrs,
    childNodes,
    children,
    get textContent(): string {
      if (cachedTextContent === null) {
        cachedTextContent = collectSubtreeTextIterative(childNodes);
      }
      return cachedTextContent;
    },
    getAttribute(name: string): string | null {
      return attrs.get(name) ?? null;
    }
  };
}

function parseTagAttributes(attrChunk: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrRegex = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match = attrRegex.exec(attrChunk);
  while (match !== null) {
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(match[1], unescapeXml(rawVal));
    match = attrRegex.exec(attrChunk);
  }
  return attrs;
}

interface MutableLiteFrame {
  tagName: string;
  localLower: string;
  attrs: Map<string, string>;
  nodes: LiteNode[];
}

interface XmlParseBudget {
  elementCount: number;
}

function incrementAndCheckXmlElementBudget(budget: XmlParseBudget, currentDepth: number): void {
  budget.elementCount += 1;
  if (budget.elementCount > MAX_XML_ELEMENT_COUNT) {
    throw new Error(`XML 安全拦截：文档元素节点数超过安全上限 (${MAX_XML_ELEMENT_COUNT})`);
  }
  if (currentDepth > MAX_XML_NESTING_DEPTH) {
    throw new Error(`XML 安全拦截：文档标签嵌套深度 (${currentDepth}) 超过安全上限 (${MAX_XML_NESTING_DEPTH})`);
  }
}

function closeFrameIntoParent(stack: MutableLiteFrame[]): void {
  if (stack.length <= 1) return;
  const top = stack.pop()!;
  const built = createLiteElement(top.tagName, top.attrs, top.nodes);
  stack[stack.length - 1].nodes.push(built);
}

function skipSpecialMarkup(source: string, ltPos: number, stack: MutableLiteFrame[]): number | null {
  if (source.startsWith("<!--", ltPos)) {
    const endIdx = source.indexOf("-->", ltPos + 4);
    return endIdx >= 0 ? endIdx + 3 : source.length;
  }
  if (source.startsWith("<![CDATA[", ltPos)) {
    const endIdx = source.indexOf("]]>", ltPos + 9);
    const text = endIdx >= 0 ? source.slice(ltPos + 9, endIdx) : source.slice(ltPos + 9);
    stack[stack.length - 1].nodes.push({ kind: "text", text });
    return endIdx >= 0 ? endIdx + 3 : source.length;
  }
  if (source.startsWith("<?", ltPos) || source.startsWith("<!", ltPos)) {
    const gtIdx = source.indexOf(">", ltPos + 2);
    return gtIdx >= 0 ? gtIdx + 1 : source.length;
  }
  return null;
}

function findTagClosingBracket(source: string, startIdx: number): number {
  let quoteChar = "";
  for (let i = startIdx; i < source.length; i += 1) {
    const charAt = source[i];
    if (quoteChar) {
      if (charAt === quoteChar) quoteChar = "";
    } else if (charAt === '"' || charAt === "'") {
      quoteChar = charAt;
    } else if (charAt === ">") {
      return i;
    }
  }
  return -1;
}

function handleTagToken(
  rawInside: string,
  isHtmlMode: boolean,
  stack: MutableLiteFrame[],
  budget: XmlParseBudget
): void {
  const trimmed = rawInside.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("/")) {
    const closeName = trimmed.slice(1).trim();
    const closeLocal = (closeName.includes(":") ? closeName.split(":")[1] : closeName).toLowerCase();
    for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
      if (stack[idx].localLower === closeLocal) {
        while (stack.length > idx) closeFrameIntoParent(stack);
        return;
      }
    }
    return;
  }
  const isSelfClosing = trimmed.endsWith("/");
  const body = isSelfClosing ? trimmed.slice(0, -1).trim() : trimmed;
  const spaceMatch = body.match(/^([^\s/]+)([\s\S]*)$/);
  if (!spaceMatch) return;
  const rawName = spaceMatch[1];
  const normalizedName = isHtmlMode ? rawName.toLowerCase() : rawName;
  const localLower = (rawName.includes(":") ? rawName.split(":")[1] : rawName).toLowerCase();
  const attrs = parseTagAttributes(spaceMatch[2]);
  incrementAndCheckXmlElementBudget(budget, stack.length);
  if (isSelfClosing || (isHtmlMode && HTML_VOID_TAGS.has(localLower))) {
    stack[stack.length - 1].nodes.push(createLiteElement(normalizedName, attrs, []));
  } else {
    stack.push({ tagName: normalizedName, localLower, attrs, nodes: [] });
  }
}

function parseMarkupWithStateMachine(source: string, isHtmlMode: boolean): LiteElement {
  const stack: MutableLiteFrame[] = [{ tagName: "root", localLower: "root", attrs: new Map(), nodes: [] }];
  const budget: XmlParseBudget = { elementCount: 0 };
  let cursor = 0;
  while (cursor < source.length) {
    const ltPos = source.indexOf("<", cursor);
    if (ltPos < 0) {
      stack[stack.length - 1].nodes.push({ kind: "text", text: unescapeXml(source.slice(cursor)) });
      break;
    }
    if (ltPos > cursor) {
      stack[stack.length - 1].nodes.push({ kind: "text", text: unescapeXml(source.slice(cursor, ltPos)) });
    }
    const skipped = skipSpecialMarkup(source, ltPos, stack);
    if (skipped !== null) {
      cursor = skipped;
      continue;
    }
    const gtPos = findTagClosingBracket(source, ltPos + 1);
    if (gtPos < 0) break;
    handleTagToken(source.slice(ltPos + 1, gtPos), isHtmlMode, stack, budget);
    cursor = gtPos + 1;
  }
  while (stack.length > 1) closeFrameIntoParent(stack);
  return createLiteElement("root", new Map(), stack[0].nodes);
}

export function parseXmlDocument(xmlText: string): LiteElement {
  const root = parseMarkupWithStateMachine(xmlText, false);
  return root.children[0] ?? root;
}

function convertNativeDomToLite(domEl: Element, budget: XmlParseBudget, depth: number): LiteElement {
  incrementAndCheckXmlElementBudget(budget, depth);
  const attrs = new Map<string, string>();
  for (let i = 0; i < domEl.attributes.length; i += 1) {
    const attr = domEl.attributes[i];
    attrs.set(attr.name, attr.value);
  }
  const childNodes: LiteNode[] = [];
  domEl.childNodes.forEach((child) => {
    if (child.nodeType === 3) {
      childNodes.push({ kind: "text", text: child.textContent ?? "" });
    } else if (child.nodeType === 1) {
      childNodes.push(convertNativeDomToLite(child as Element, budget, depth + 1));
    }
  });
  return createLiteElement(domEl.tagName.toLowerCase(), attrs, childNodes);
}

export function parseHtmlToLiteRoot(htmlContent: string): LiteElement {
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(`<div data-docx-root="1">${htmlContent}</div>`, "text/html");
    const wrapper = doc.querySelector("[data-docx-root='1']") ?? doc.body;
    return convertNativeDomToLite(wrapper, { elementCount: 0 }, 0);
  }
  return parseMarkupWithStateMachine(htmlContent, true);
}

export function findChildByLocal(parent: LiteElement | undefined, localName: string): LiteElement | undefined {
  return parent?.children.find((childEl) => childEl.localName === localName);
}

export function findChildrenByLocal(parent: LiteElement | undefined, localName: string): LiteElement[] {
  return parent ? parent.children.filter((childEl) => childEl.localName === localName) : [];
}

export function findDescendantsByLocal(parent: LiteElement, localName: string): LiteElement[] {
  const out: LiteElement[] = [];
  const visit = (node: LiteElement): void => {
    for (const childEl of node.children) {
      if (childEl.localName === localName) out.push(childEl);
      visit(childEl);
    }
  };
  visit(parent);
  return out;
}

export function getAttrByLocal(el: LiteElement | undefined, localAttr: string): string | null {
  if (!el) return null;
  const direct = el.attrs.get(localAttr) ?? el.attrs.get(`w:${localAttr}`) ?? el.attrs.get(`r:${localAttr}`);
  if (direct !== undefined) return direct;
  for (const [key, val] of el.attrs.entries()) {
    const colon = key.indexOf(":");
    if ((colon >= 0 ? key.slice(colon + 1) : key) === localAttr) return val;
  }
  return null;
}

export function isWordBoolOn(propEl: LiteElement | undefined): boolean {
  if (!propEl) return false;
  const val = getAttrByLocal(propEl, "val");
  return val !== "0" && val !== "false" && val !== "none" && val !== "off";
}

export function parseInlineStyleMap(styleAttr: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!styleAttr) return map;
  for (const part of styleAttr.split(";")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (key && val) map.set(key, val);
  }
  return map;
}

export function normalizeHexColor(cssColor: string | undefined | null): string | null {
  if (!cssColor) return null;
  const trimmed = cssColor.trim();
  if (!trimmed || trimmed === "transparent" || trimmed === "inherit" || trimmed === "initial") return null;
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) return `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`.toUpperCase();
    return hex.length >= 6 ? hex.slice(0, 6).toUpperCase() : null;
  }
  const rgbMatch = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?/i);
  if (!rgbMatch) return WORD_HIGHLIGHT_TO_HEX[trimmed] ?? null;
  if (rgbMatch[4] !== undefined && Number.parseFloat(rgbMatch[4]) === 0) return null;
  return [rgbMatch[1], rgbMatch[2], rgbMatch[3]]
    .map((numStr) => Math.min(MAX_COLOR_CHANNEL, Number.parseInt(numStr, 10)).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

export function resolveHighlightColorHex(wordHighlightVal: string | null): string | null {
  if (!wordHighlightVal || wordHighlightVal === "none") return null;
  return WORD_HIGHLIGHT_TO_HEX[wordHighlightVal] ?? normalizeHexColor(`#${wordHighlightVal}`);
}

export function parseCssLengthToTwips(rawCss: string | undefined, basePt = DEFAULT_BASE_FONT_PT): number | null {
  if (!rawCss) return null;
  const lower = rawCss.trim().toLowerCase();
  if (lower.endsWith("%")) return null;
  const num = Number.parseFloat(lower);
  if (!Number.isFinite(num)) return null;
  if (lower.endsWith("tw")) return Math.round(num);
  if (lower.endsWith("pt")) return Math.round(num * TWIPS_PER_PT);
  if (lower.endsWith("cm")) return Math.round(num * TWIPS_PER_CM);
  if (lower.endsWith("mm")) return Math.round(num * TWIPS_PER_MM);
  if (lower.endsWith("in")) return Math.round(num * TWIPS_PER_IN);
  if (lower.endsWith("em") || lower.endsWith("rem")) return Math.round(num * basePt * TWIPS_PER_PT);
  return Math.round(num * TWIPS_PER_CSS_PX);
}

export function parseCssLengthToHalfPt(rawCss: string | undefined, fallbackHalfPt: number): number {
  if (!rawCss) return fallbackHalfPt;
  const lower = rawCss.trim().toLowerCase();
  const num = Number.parseFloat(lower);
  if (!Number.isFinite(num) || num <= 0) return fallbackHalfPt;
  const ptVal = lower.endsWith("px") ? num / PX_PER_PT : lower.endsWith("em") ? num * DEFAULT_BASE_FONT_PT : num;
  return Math.max(MIN_HALF_PT, Math.round(ptVal * 2));
}

export function parseCssLengthToPx(rawCss: string | undefined | null): number | null {
  if (!rawCss) return null;
  const lower = rawCss.trim().toLowerCase();
  if (lower.endsWith("%")) return null;
  const twips = parseCssLengthToTwips(lower);
  return twips !== null ? Math.max(1, Math.round(twips / TWIPS_PER_CSS_PX)) : null;
}

export function twipsToPtStr(twips: number): string {
  const ptVal = Math.round((twips / TWIPS_PER_PT) * 100) / 100;
  return `${ptVal}pt`;
}
