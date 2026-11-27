/**
 * 严格的不可信富文本 HTML 净化内核：
 * - 彻底移除危险标签及可引发命名空间二次解析 mXSS / 样式劫持遮挡水印的标签（svg, math, template, style 等）
 * - 移除全部 on* 事件属性与 srcdoc / formaction / xlink:href
 * - 对 href / src / action 先解码实体并剥离控制字符与空白，再执行严格协议白名单校验
 * - 对内联 style 移除 url(、expression(、-moz-binding、position:fixed 等注入与图层劫持声明
 */

import { normalizeMsoClipboardHtml } from "./WriterMsoHtmlNormalizer";

export { normalizeMsoClipboardHtml };

export const MAX_INLINE_DATA_IMAGE_CHARS = 2 * 1024 * 1024;
export const MAX_TOTAL_INLINE_DATA_IMAGE_CHARS = 4 * 1024 * 1024;

const FORBIDDEN_ELEMENT_SELECTOR =
  "script, style, svg, math, template, iframe, frame, frameset, object, embed, applet, link, meta, base, noscript, input, button, select, textarea, option, optgroup";

const UNWRAP_SHELL_ELEMENT_SELECTOR = "form, fieldset";

const UNCONDITIONAL_REMOVED_ATTRS: ReadonlySet<string> = new Set([
  "srcdoc",
  "xlink:href"
]);

const URL_WHITELIST_ATTRS: ReadonlySet<string> = new Set([
  "href",
  "src",
  "action",
  "poster",
  "cite",
  "background",
  "longdesc",
  "data",
  "formaction"
]);

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=%-]+$/i;
const DANGEROUS_SCHEME_PROBE_REGEX = /^(?:javascript|vbscript|livescript|mocha|file|filesystem|blob):/i;
const DANGEROUS_CSS_TOKEN_REGEX =
  /url\s*\(|expression\s*\(|-moz-binding|behavior\s*:|@import|position\s*:\s*fixed\b|z-index\s*:\s*[+-]?\d{4,}/i;
const FORBIDDEN_CONTAINER_REGEX =
  /<(script|style|svg|math|template|iframe|frame|frameset|object|embed|applet|noscript|button|select|textarea|option|optgroup)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const FORBIDDEN_VOID_TAG_REGEX =
  /<\/?(?:script|style|svg|math|template|iframe|frame|frameset|object|embed|applet|link|meta|form|fieldset|input|button|select|textarea|option|optgroup|base|noscript)\b[^>]*\/?>/gi;

function decodeCssEscapes(rawCss: string): string {
  return rawCss.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_fullMatch, hexCode?: string, literalChar?: string) => {
    if (hexCode) {
      const codePoint = Number.parseInt(hexCode, 16);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint);
      }
    }
    return literalChar ?? "";
  });
}

function decodeHtmlNumericEntities(rawVal: string): string {
  return rawVal
    .replace(/&#x([0-9a-fA-F]+);?/g, (_matchStr, hexStr: string) => {
      const cp = Number.parseInt(hexStr, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#([0-9]+);?/g, (_matchStr, decStr: string) => {
      const cp = Number.parseInt(decStr, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&(tab|newline|colon);/gi, (_matchStr, named: string) => {
      const lower = named.toLowerCase();
      if (lower === "colon") return ":";
      return lower === "tab" ? "\t" : "\n";
    });
}

export function sanitizeInlineStyleValue(rawStyle: string): string {
  const withoutComments = decodeHtmlNumericEntities(rawStyle).replace(/\/\*[\s\S]*?\*\//g, "");
  const keptDeclarations: string[] = [];
  for (const rawDecl of withoutComments.split(";")) {
    const trimmedDecl = rawDecl.trim();
    if (!trimmedDecl) continue;
    const normalizedProbe = decodeCssEscapes(trimmedDecl).replace(/[\u0000-\u001f]+/g, "");
    if (DANGEROUS_CSS_TOKEN_REGEX.test(normalizedProbe)) continue;
    keptDeclarations.push(trimmedDecl);
  }
  return keptDeclarations.join("; ");
}

interface InlineDataImageBudget {
  usedChars: number;
}

function decodeAsciiPercentObfuscation(compactUrl: string): string {
  let probe = compactUrl.slice(0, 256);
  for (let passIdx = 0; passIdx < 3; passIdx += 1) {
    const nextProbe = decodeHtmlNumericEntities(
      probe.replace(/%([0-9a-fA-F]{2})/g, (fullHex, hexPair: string) => {
        const byteVal = Number.parseInt(hexPair, 16);
        return byteVal <= 0x7f ? String.fromCharCode(byteVal) : fullHex;
      })
    ).replace(/[\u0000-\u0020\u007f]+/g, "");
    if (nextProbe === probe) break;
    probe = nextProbe;
  }
  return probe;
}

export function isSafeRichHtmlUrl(rawUrl: string): boolean {
  if (rawUrl.length > MAX_INLINE_DATA_IMAGE_CHARS + 128) return false;
  const decodedUrl = decodeHtmlNumericEntities(rawUrl);
  const compactUrl = decodedUrl.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (!compactUrl || compactUrl.startsWith("#")) return true;
  const probeUrl = decodeAsciiPercentObfuscation(compactUrl);
  if (compactUrl.startsWith("//") || probeUrl.startsWith("//")) return false;
  if (DANGEROUS_SCHEME_PROBE_REGEX.test(probeUrl)) return false;
  if (/^data:/i.test(probeUrl) || /^data:/i.test(compactUrl)) {
    return compactUrl.length <= MAX_INLINE_DATA_IMAGE_CHARS && SAFE_DATA_IMAGE_REGEX.test(compactUrl);
  }
  if (/^(?:https?:|mailto:|tel:)/i.test(compactUrl)) return true;
  if (/^[^/?#]*:/.test(compactUrl) || /^[^/?#]*:/.test(probeUrl)) return false;
  return true;
}

function isUrlAllowedWithinInlineBudget(rawUrl: string, budget: InlineDataImageBudget): boolean {
  if (!isSafeRichHtmlUrl(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (/^data:image\//i.test(trimmed)) {
    const compactLen = trimmed.replace(/[\u0000-\u0020\u007f]+/g, "").length;
    if (compactLen > MAX_INLINE_DATA_IMAGE_CHARS) return false;
    if (budget.usedChars + compactLen > MAX_TOTAL_INLINE_DATA_IMAGE_CHARS) return false;
    budget.usedChars += compactLen;
  }
  return true;
}

function stripUnsafeAttributesOnElement(element: Element, budget: InlineDataImageBudget): void {
  for (const attrItem of Array.from(element.attributes)) {
    const lowerName = attrItem.name.toLowerCase();
    if (lowerName.startsWith("on") || UNCONDITIONAL_REMOVED_ATTRS.has(lowerName)) {
      element.removeAttribute(attrItem.name);
      continue;
    }
    if (lowerName === "id" && attrItem.value.trim() === "ds-vdr-watermark-overlay") {
      element.removeAttribute(attrItem.name);
      continue;
    }
    if (URL_WHITELIST_ATTRS.has(lowerName) && !isUrlAllowedWithinInlineBudget(attrItem.value, budget)) {
      element.removeAttribute(attrItem.name);
      continue;
    }
    if (lowerName === "style") {
      const cleanedStyle = sanitizeInlineStyleValue(attrItem.value);
      if (!cleanedStyle) {
        element.removeAttribute(attrItem.name);
      } else if (cleanedStyle !== attrItem.value) {
        element.setAttribute("style", cleanedStyle);
      }
    }
  }
}

function removeCommentNodesInSubtree(rootNode: Node): void {
  if (typeof document === "undefined" || typeof NodeFilter === "undefined") return;
  if (typeof document.createTreeWalker !== "function") return;
  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_COMMENT);
  const commentNodes: Comment[] = [];
  let currentNode = walker.nextNode();
  while (currentNode) {
    commentNodes.push(currentNode as Comment);
    currentNode = walker.nextNode();
  }
  for (const commentItem of commentNodes) {
    commentItem.parentNode?.removeChild(commentItem);
  }
}

function unwrapFormShellElements(rootBody: HTMLElement): void {
  const shells = Array.from(rootBody.querySelectorAll(UNWRAP_SHELL_ELEMENT_SELECTOR));
  for (let i = shells.length - 1; i >= 0; i -= 1) {
    const shell = shells[i];
    const parent = shell.parentNode;
    if (!parent) continue;
    while (shell.firstChild) {
      parent.insertBefore(shell.firstChild, shell);
    }
    parent.removeChild(shell);
  }
}

function runDomParserSanitizePass(htmlMarkup: string): string {
  const parsedDoc = new DOMParser().parseFromString(htmlMarkup, "text/html");
  if (
    !parsedDoc ||
    typeof parsedDoc.querySelectorAll !== "function" ||
    !parsedDoc.body ||
    typeof parsedDoc.body.querySelectorAll !== "function" ||
    typeof document === "undefined" ||
    typeof document.createTreeWalker !== "function"
  ) {
    return sanitizeWithoutDomParserFallback(htmlMarkup);
  }
  unwrapFormShellElements(parsedDoc.body);
  parsedDoc.querySelectorAll(FORBIDDEN_ELEMENT_SELECTOR).forEach((blockedNode) => blockedNode.remove());
  removeCommentNodesInSubtree(parsedDoc.body);
  const budget: InlineDataImageBudget = { usedChars: 0 };
  parsedDoc.body.querySelectorAll("*").forEach((elem) => stripUnsafeAttributesOnElement(elem, budget));
  parsedDoc.body.querySelectorAll("img").forEach((imgEl) => {
    const srcVal = (imgEl.getAttribute("src") ?? "").trim();
    if (!srcVal) imgEl.remove();
  });
  return parsedDoc.body.innerHTML;
}

function sanitizeAttributeListText(rawAttrs: string, budget: InlineDataImageBudget): string {
  const attrPattern = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const safeParts: string[] = [];
  let matchItem = attrPattern.exec(rawAttrs);
  while (matchItem !== null) {
    const rawName = matchItem[1];
    const lowerName = rawName.toLowerCase();
    const rawVal = matchItem[2] ?? matchItem[3] ?? matchItem[4] ?? "";
    const hasVal = matchItem[2] !== undefined || matchItem[3] !== undefined || matchItem[4] !== undefined;
    matchItem = attrPattern.exec(rawAttrs);
    if (lowerName.startsWith("on") || UNCONDITIONAL_REMOVED_ATTRS.has(lowerName)) continue;
    if (lowerName === "id" && rawVal.trim() === "ds-vdr-watermark-overlay") continue;
    if (URL_WHITELIST_ATTRS.has(lowerName) && !isUrlAllowedWithinInlineBudget(rawVal, budget)) continue;
    if (lowerName === "style") {
      const cleanedStyle = sanitizeInlineStyleValue(rawVal);
      if (cleanedStyle) safeParts.push(`style="${cleanedStyle.replace(/"/g, "&quot;")}"`);
      continue;
    }
    safeParts.push(hasVal ? `${rawName}="${rawVal.replace(/"/g, "&quot;")}"` : rawName);
  }
  return safeParts.length > 0 ? ` ${safeParts.join(" ")}` : "";
}

function sanitizeWithoutDomParserFallback(rawHtml: string): string {
  let working = rawHtml;
  for (let passIdx = 0; passIdx < 3; passIdx += 1) {
    const previous = working;
    working = working
      .replace(FORBIDDEN_CONTAINER_REGEX, "")
      .replace(FORBIDDEN_VOID_TAG_REGEX, "")
      .replace(/<!--[\s\S]*?(?:-->|$)/g, "");
    if (working === previous) break;
  }
  const budget: InlineDataImageBudget = { usedChars: 0 };
  const openTagPattern = /<([a-zA-Z0-9-]+)((?:\s+(?:"[^"]*"|'[^']*'|[^>"'/])+)*)\s*(\/?)>/g;
  return working.replace(openTagPattern, (_fullTag, tagName: string, attrChunk?: string, selfSlash?: string) => {
    const cleanedAttrs = attrChunk ? sanitizeAttributeListText(attrChunk, budget) : "";
    if (tagName.toLowerCase() === "img" && !/\bsrc="(?!\s*")[^"]+"/i.test(cleanedAttrs)) {
      return "";
    }
    return `<${tagName}${cleanedAttrs}${selfSlash ?? ""}>`;
  });
}

function tryDownscaleSingleDataImageSync(dataUri: string): string {
  if (typeof document === "undefined" || typeof Image === "undefined") return dataUri;
  try {
    const probeImg = new Image();
    probeImg.src = dataUri;
    if (!probeImg.complete || probeImg.naturalWidth <= 0 || probeImg.naturalHeight <= 0) return dataUri;
    const maxEdge = 1600;
    const scaleRatio = Math.min(1, maxEdge / Math.max(probeImg.naturalWidth, probeImg.naturalHeight));
    const targetWidth = Math.max(1, Math.round(probeImg.naturalWidth * scaleRatio));
    const targetHeight = Math.max(1, Math.round(probeImg.naturalHeight * scaleRatio));
    const canvasEl = document.createElement("canvas");
    canvasEl.width = targetWidth;
    canvasEl.height = targetHeight;
    const ctx2d = canvasEl.getContext("2d");
    if (!ctx2d) return dataUri;
    ctx2d.drawImage(probeImg, 0, 0, targetWidth, targetHeight);
    const compressed = canvasEl.toDataURL("image/jpeg", 0.82);
    return compressed.startsWith("data:image/") && compressed.length < dataUri.length ? compressed : dataUri;
  } catch (downscaleErr: unknown) {
    return downscaleErr instanceof Error ? dataUri : dataUri;
  }
}

export function compressOversizedPasteDataImagesInHtml(rawHtml: string): string {
  if (!rawHtml || !rawHtml.includes("data:image/")) return rawHtml;
  return rawHtml.replace(/data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=%-]+/gi, (matchedUri) => {
    if (matchedUri.length <= MAX_INLINE_DATA_IMAGE_CHARS) return matchedUri;
    return tryDownscaleSingleDataImageSync(matchedUri);
  });
}

export function sanitizeUntrustedRichHtml(rawHtml: string): string {
  if (!rawHtml) return "";
  const msoNormalized = normalizeMsoClipboardHtml(rawHtml);
  if (typeof DOMParser === "undefined") {
    return sanitizeWithoutDomParserFallback(msoNormalized);
  }
  const firstPassHtml = runDomParserSanitizePass(msoNormalized);
  return firstPassHtml.includes("<") ? runDomParserSanitizePass(firstPassHtml) : firstPassHtml;
}

export function sanitizeImportedHtml(rawHtml: string): string {
  return sanitizeUntrustedRichHtml(rawHtml);
}
