import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { refreshAllTableFormulasInPage } from "./WriterTableToolsDialogs";
import { formatFieldNumber, INSERT_NUMBER_SWITCHES, type FieldNumberSwitch } from "./FieldNumberFormat";
import { unwrapOrRemoveCommentNode } from "./WriterCommentThreadEngine";
import { insertHtmlAtActiveCaret } from "./WriterSelectionEngine";
import {
  buildFormattedTocBlockHtml,
  readTocOptionsFromElement
} from "./WriterTocDialog";
import { renumberAllCaptionSeqFields } from "./WriterReferencesDialogs";
import {
  tokenizeFieldCode,
  applyFieldSwitches,
  evaluateIfField,
  evaluateStyleRefField,
  evaluateFileNameField,
  unwrapNestedFields,
  evaluateSimpleArithmetic
} from "./WriterFieldEvaluator";

/**
 * 键入自动更正管道与通用域代码求值引擎 (Phase C2)。
 * 支持行首自动列表、破折号/箭头/省略号/版权号与智能引号配对，
 * 以及 PAGE / NUMPAGES / DATE / TIME / AUTHOR / TITLE / WORDS / CHARS / SEQ / REF / TOC / = 域的 Alt+F9 切换与 F9 刷新。
 */

export interface InlineAutoCorrectReplacement {
  deleteCount: number;
  insertText: string;
}

const INLINE_SYMBOL_RULES: ReadonlyArray<{ suffix: string; replacement: string }> = [
  { suffix: "-->", replacement: "→" },
  { suffix: "<--", replacement: "←" },
  { suffix: "<=>", replacement: "⇔" },
  { suffix: "--", replacement: "——" },
  { suffix: "...", replacement: "…" },
  { suffix: "(c)", replacement: "©" },
  { suffix: "(C)", replacement: "©" },
  { suffix: "(r)", replacement: "®" },
  { suffix: "(R)", replacement: "®" },
  { suffix: "(tm)", replacement: "™" },
  { suffix: "(TM)", replacement: "™" }
];

export function evaluateInlineAutoCorrect(textBeforeAndInserted: string): InlineAutoCorrectReplacement | null {
  if (!textBeforeAndInserted) return null;
  const lastChar = textBeforeAndInserted.slice(-1);
  if (lastChar === '"') {
    const prevCh = textBeforeAndInserted.length >= 2 ? textBeforeAndInserted[textBeforeAndInserted.length - 2] : "";
    const isOpening = !prevCh || /[\s([{（【《「『]/.test(prevCh);
    return { deleteCount: 1, insertText: isOpening ? "“" : "”" };
  }
  for (const rule of INLINE_SYMBOL_RULES) {
    if (textBeforeAndInserted.endsWith(rule.suffix)) {
      if (rule.suffix === "--" && textBeforeAndInserted.endsWith("---")) continue;
      return { deleteCount: rule.suffix.length, insertText: rule.replacement };
    }
  }
  return null;
}

export function detectAutoListLinePrefix(lineTextBeforeSpace: string): "bullet" | "ordered" | null {
  if (lineTextBeforeSpace === "*" || lineTextBeforeSpace === "-") return "bullet";
  if (lineTextBeforeSpace === "1." || lineTextBeforeSpace === "1)") return "ordered";
  return null;
}

let autoNumberingEnabled = true;

/** 查询/切换键入行首编号前缀自动转为编号或项目符号列表。 */
export function isAutoNumberingEnabled(): boolean {
  return autoNumberingEnabled;
}

export function setAutoNumberingEnabled(enabled: boolean): void {
  autoNumberingEnabled = enabled;
}

export function applyAutoCorrectOnSelectionInDom(pageEl: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.anchorNode || !pageEl.contains(sel.anchorNode)) return false;
  if (sel.anchorNode.nodeType !== Node.TEXT_NODE) return false;
  const textNode = sel.anchorNode as Text;
  const offset = sel.anchorOffset;
  const prefix = (textNode.nodeValue ?? "").slice(0, offset);

  if (autoNumberingEnabled && prefix.endsWith(" ")) {
    const trimmedBeforeSpace = prefix.slice(0, -1);
    const listKind = detectAutoListLinePrefix(trimmedBeforeSpace);
    const blockEl = textNode.parentElement?.closest<HTMLElement>("p, div");
    if (listKind && blockEl && pageEl.contains(blockEl) && (blockEl.textContent ?? "").trim() === trimmedBeforeSpace) {
      const restText = (textNode.nodeValue ?? "").slice(offset);
      const listTag = listKind === "bullet" ? "ul" : "ol";
      const listEl = document.createElement(listTag);
      const liEl = document.createElement("li");
      liEl.textContent = restText;
      if (!restText) liEl.appendChild(document.createElement("br"));
      listEl.appendChild(liEl);
      blockEl.replaceWith(listEl);
      const nextRange = document.createRange();
      nextRange.setStart(liEl, 0);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      return true;
    }
  }

  const ruleHit = evaluateInlineAutoCorrect(prefix);
  if (!ruleHit) return false;
  const raw = textNode.nodeValue ?? "";
  const startCut = offset - ruleHit.deleteCount;
  if (startCut < 0) return false;
  textNode.nodeValue = raw.slice(0, startCut) + ruleHit.insertText + raw.slice(offset);
  const nextCaret = startCut + ruleHit.insertText.length;
  const range = document.createRange();
  range.setStart(textNode, nextCaret);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

export interface FieldEvalEnvironment {
  pageNumber?: number;
  totalPages?: number;
  sectionPages?: number;
  docTitle?: string;
  author?: string;
  now?: Date;
  plainBodyText?: string;
  headings?: readonly string[];
  bookmarks?: ReadonlyMap<string, string>;
  seqCounters?: Map<string, number>;
}

function evalFormulaNumberField(code: string): string | null {
  const match = code.match(/^=\s*(-?\d+(?:\.\d+)?)\s*\\\*\s*([A-Za-z0-9_]+)/);
  if (!match) return null;
  const val = Number(match[1]);
  const sw = match[2] as FieldNumberSwitch;
  if (!INSERT_NUMBER_SWITCHES.includes(sw)) return String(val);
  try {
    return formatFieldNumber(val, sw);
  } catch (fmtErr: unknown) {
    return fmtErr instanceof Error ? String(val) : String(val);
  }
}

const FIELD_CJK_CHAR_RE = /[\u4e00-\u9fa5\u3400-\u4dbf\uf900-\ufaff]/g;
const FIELD_WESTERN_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

export type PhysicalElementPageResolver = (
  pageEl: HTMLElement,
  targetEl: Element
) => number | null | undefined;

let activePhysicalPageResolver: PhysicalElementPageResolver | null = null;

export function registerPhysicalElementPageResolver(resolver: PhysicalElementPageResolver | null): void {
  activePhysicalPageResolver = resolver;
}

export function countMixedFieldWords(rawText: string): number {
  const normalized = rawText.replace(/\u200B/g, "");
  const asianChars = (normalized.match(FIELD_CJK_CHAR_RE) ?? []).length;
  const westernWords = (normalized.replace(FIELD_CJK_CHAR_RE, " ").match(FIELD_WESTERN_WORD_RE) ?? []).length;
  return asianChars + westernWords;
}

function evaluateBaseBuiltinField(
  head: string,
  arg1: string,
  env: FieldEvalEnvironment
): string | null {
  const now = env.now ?? new Date();
  const locale = isEnglishLocale() ? "en-US" : "zh-CN";

  if (head === "PAGE") return String(env.pageNumber ?? 1);
  if (head === "NUMPAGES") return String(env.totalPages ?? 1);
  if (head === "SECTIONPAGES") return String(env.sectionPages ?? env.totalPages ?? 1);
  if (head === "DATE") return now.toLocaleDateString(locale);
  if (head === "TIME") return now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (head === "AUTHOR") return env.author ?? "Web Office User";
  if (head === "TITLE") return env.docTitle ?? (isEnglishLocale() ? "Untitled Document" : "未命名文档");
  if (head === "CHARS" || head === "NUMCHARS") {
    return String((env.plainBodyText ?? "").replace(/\u200B/g, "").replace(/\s+/g, "").length);
  }
  if (head === "WORDS" || head === "NUMWORDS") {
    return String(countMixedFieldWords(env.plainBodyText ?? ""));
  }
  if (head === "SEQ") {
    const seqKey = arg1 || "Default";
    const counters = env.seqCounters ?? new Map<string, number>();
    const nextVal = (counters.get(seqKey) ?? 0) + 1;
    counters.set(seqKey, nextVal);
    return String(nextVal);
  }
  if (head === "REF") return env.bookmarks?.get(arg1) ?? `[${arg1 || "REF"}]`;
  if (head === "TOC") {
    const list = env.headings ?? [];
    return list.length > 0 ? list.join(" / ") : t("writer.deepFeatures.tocEmptyPlaceholder");
  }
  return null;
}

export function resolveAnyElementPageNumber(
  pageEl: HTMLElement,
  targetEl: Element,
  customResolver?: PhysicalElementPageResolver
): number {
  const resolver = customResolver ?? activePhysicalPageResolver;
  if (resolver) {
    const physicalPage = resolver(pageEl, targetEl);
    if (typeof physicalPage === "number" && Number.isFinite(physicalPage) && physicalPage >= 1) {
      return Math.floor(physicalPage);
    }
  }
  const children = Array.from(pageEl.children);
  let currentPage = 1;
  for (const childItem of children) {
    const isPageBreak =
      childItem.hasAttribute("data-wo-page-break") ||
      (childItem.hasAttribute("data-wo-section-break") &&
        childItem.getAttribute("data-wo-section-break") !== "continuous");
    if (isPageBreak) {
      currentPage += 1;
    }
    if (childItem === targetEl || childItem.contains(targetEl)) {
      return currentPage;
    }
  }
  return currentPage;
}

function evaluateArithmeticFormulaField(rawCode: string): string | null {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith("=")) return null;
  const expr = trimmed.slice(1).trim();
  const num = evaluateSimpleArithmetic(expr);
  return num !== null ? String(num) : null;
}

export function evaluateWriterFieldCode(rawCode: string, env: FieldEvalEnvironment = {}): string {
  const unnested = unwrapNestedFields(rawCode, (innerCode) => evaluateWriterFieldCode(innerCode, env));
  const code = unnested.trim();
  const formulaRes = evalFormulaNumberField(code) ?? evaluateArithmeticFormulaField(code);
  if (formulaRes !== null) return formulaRes;

  const parsedTokens = tokenizeFieldCode(code);
  const head = parsedTokens.head;
  const arg1 = parsedTokens.argumentsList[0] ?? "";

  if (head === "IF") {
    return evaluateIfField(parsedTokens.argumentsList, env);
  }
  if (head === "STYLEREF") {
    return evaluateStyleRefField(parsedTokens.argumentsList, env);
  }
  if (head === "FILENAME") {
    return evaluateFileNameField(parsedTokens, env);
  }

  const baseResult = evaluateBaseBuiltinField(head, arg1, env);
  const rawEvaluated = baseResult !== null ? baseResult : code;
  return applyFieldSwitches(rawEvaluated, parsedTokens, env);
}

const FIELD_EXCLUDED_CHROME_SELECTOR = [
  "del.wo-rev-del",
  "[data-wo-footnote-store]",
  "section.wo-footnote-store",
  "section.wo-endnote-section",
  "sup[data-wo-footnote-ref]",
  "sup[data-wo-endnote-ref]",
  "[data-wo-ui-chrome]",
  "[data-wo-find-ignore]",
  "[data-wo-watermark]",
  "[data-wo-xe]",
  "[data-wo-field-code='WORDS']",
  "[data-wo-field-code='NUMWORDS']",
  "[data-wo-field-code='CHARS']",
  "[data-wo-field-code='NUMCHARS']"
].join(", ");

function extractCleanFieldBodyClone(pageEl: HTMLElement): HTMLElement | null {
  if (typeof pageEl.cloneNode !== "function" || typeof pageEl.querySelectorAll !== "function") {
    return null;
  }
  const clone = pageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[data-wo-comment]").forEach((commentEl) => unwrapOrRemoveCommentNode(commentEl));
  clone.querySelectorAll(FIELD_EXCLUDED_CHROME_SELECTOR).forEach((chromeEl) => chromeEl.remove());
  clone.querySelectorAll<HTMLElement>("[data-wo-field-code]").forEach((fieldNode) => {
    const head = (fieldNode.getAttribute?.("data-wo-field-code") ?? "").trim().split(/\s+/)[0]?.toUpperCase();
    if (head === "WORDS" || head === "NUMWORDS" || head === "CHARS" || head === "NUMCHARS") {
      fieldNode.remove();
    }
  });
  return clone;
}

export function collectFieldEnvironmentFromDom(
  pageEl: HTMLElement,
  totalPages = 1,
  docTitle = ""
): FieldEvalEnvironment {
  const cleanClone = extractCleanFieldBodyClone(pageEl);
  const scanRoot = cleanClone ?? pageEl;
  const bookmarks = new Map<string, string>();
  if (typeof scanRoot.querySelectorAll === "function") {
    scanRoot.querySelectorAll<HTMLElement>("[data-wo-bookmark], [id]").forEach((bmEl) => {
      const key = bmEl.getAttribute?.("data-wo-bookmark") ?? bmEl.dataset?.woBookmark ?? bmEl.id;
      const text = (bmEl.textContent ?? "").trim() || (bmEl.parentElement?.textContent ?? "").trim();
      if (key) bookmarks.set(key, text);
    });
  }
  const headings =
    typeof scanRoot.querySelectorAll === "function"
      ? Array.from(scanRoot.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"))
          .map((hEl) => (hEl.textContent ?? "").trim())
          .filter(Boolean)
      : [];
  return {
    pageNumber: 1,
    totalPages: Math.max(1, totalPages),
    docTitle: docTitle || (isEnglishLocale() ? "Document" : "文档"),
    plainBodyText: (scanRoot.innerText || scanRoot.textContent || "").replace(/\u200B/g, ""),
    headings,
    bookmarks,
    seqCounters: new Map()
  };
}

export function toggleAllFieldsCodeDisplay(
  pageEl: HTMLElement,
  totalPages = 1,
  docTitle = "",
  pageResolver?: PhysicalElementPageResolver
): { count: number; isShowingCode: boolean } {
  const fields = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-field-code]"));
  if (fields.length === 0) return { count: 0, isShowingCode: false };
  const shouldShowCode = fields.some((fieldItem) => fieldItem.getAttribute("data-wo-field-showing-code") !== "1");
  if (!shouldShowCode) {
    renumberAllCaptionSeqFields(pageEl);
  }
  const env = collectFieldEnvironmentFromDom(pageEl, totalPages, docTitle);
  for (const fieldItem of fields) {
    const code = fieldItem.getAttribute("data-wo-field-code") ?? "";
    if (shouldShowCode) {
      fieldItem.setAttribute("data-wo-field-showing-code", "1");
      fieldItem.textContent = `{ ${code} }`;
      continue;
    }
    fieldItem.removeAttribute("data-wo-field-showing-code");
    if (fieldItem.getAttribute("data-wo-caption-seq") === "1") continue;
    const elementPage = resolveAnyElementPageNumber(pageEl, fieldItem, pageResolver);
    const spatial = evaluateDomSpatialField(pageEl, fieldItem, code, pageResolver);
    fieldItem.textContent = spatial ?? evaluateWriterFieldCode(code, { ...env, pageNumber: elementPage });
  }
  return { count: fields.length, isShowingCode: shouldShowCode };
}

function resolveElementSectionPageCount(
  pageEl: HTMLElement,
  fieldEl: HTMLElement,
  totalPages: number,
  pageResolver?: PhysicalElementPageResolver
): number {
  const children = Array.from(pageEl.children);
  if (children.length === 0) return Math.max(1, totalPages);
  let secStartIdx = 0;
  let secEndIdx = children.length - 1;
  const fieldTopIdx = children.findIndex((item) => item === fieldEl || item.contains(fieldEl));
  if (fieldTopIdx < 0) return Math.max(1, totalPages);
  for (let i = fieldTopIdx - 1; i >= 0; i -= 1) {
    if (children[i]?.hasAttribute("data-wo-section-break")) {
      secStartIdx = i + 1;
      break;
    }
  }
  for (let i = fieldTopIdx; i < children.length; i += 1) {
    if (children[i]?.hasAttribute("data-wo-section-break")) {
      secEndIdx = i;
      break;
    }
  }
  const firstEl = children[Math.min(secStartIdx, secEndIdx)] ?? fieldEl;
  const lastEl = children[Math.max(secStartIdx, secEndIdx)] ?? fieldEl;
  const startPg = resolveAnyElementPageNumber(pageEl, firstEl, pageResolver);
  const endPg = resolveAnyElementPageNumber(pageEl, lastEl, pageResolver);
  return Math.max(1, endPg - startPg + 1);
}

function extractTargetNumberText(targetEl: HTMLElement): string {
  const seqSpan = targetEl.querySelector?.("[data-wo-caption-seq]");
  if (seqSpan?.textContent?.trim()) return seqSpan.textContent.trim();
  if (targetEl.dataset?.woCaptionSeq) return targetEl.dataset.woCaptionSeq;
  if (targetEl.dataset?.woFootnoteRef) return targetEl.dataset.woFootnoteRef;
  if (targetEl.dataset?.woEndnoteRef) return targetEl.dataset.woEndnoteRef;
  const leadingNum = (targetEl.textContent ?? "").trim().match(/^([0-9]+(?:[.-][0-9]+)*|[一二三四五六七八九十]+|[A-Z]+)/);
  return leadingNum ? leadingNum[1]! : (targetEl.textContent ?? "").trim();
}

function evaluateDomSpatialField(
  pageEl: HTMLElement,
  fieldEl: HTMLElement,
  rawCode: string,
  pageResolver?: PhysicalElementPageResolver,
  totalPages = 1
): string | null {
  const parts = rawCode.trim().split(/\s+/);
  const head = (parts[0] ?? "").toUpperCase();
  if (head === "SECTIONPAGES") {
    return String(resolveElementSectionPageCount(pageEl, fieldEl, totalPages, pageResolver));
  }
  const targetId = (parts[1] ?? "").replace(/^"|"$/g, "");
  if (!targetId) return null;
  const escapedId =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(targetId)
      : targetId.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
  const targetEl =
    pageEl.querySelector<HTMLElement>(`[data-wo-bookmark="${escapedId}"]`) ??
    pageEl.querySelector<HTMLElement>(`[data-wo-caption-id="${escapedId}"]`) ??
    pageEl.querySelector<HTMLElement>(`#${escapedId}`);
  if (!targetEl) return null;
  if (head === "PAGEREF") {
    return String(resolveAnyElementPageNumber(pageEl, targetEl, pageResolver));
  }
  if (head === "REF" && parts.includes("\\p")) {
    const cmp = targetEl.compareDocumentPosition(fieldEl);
    const isAbove = Boolean(cmp & Node.DOCUMENT_POSITION_FOLLOWING);
    return t(isAbove ? "writer.captionDlg.xrefAbove" : "writer.captionDlg.xrefBelow");
  }
  if (head === "REF" && parts.includes("\\n")) {
    return extractTargetNumberText(targetEl);
  }
  if (head === "REF") {
    return (targetEl.textContent ?? "").trim() || (targetEl.parentElement?.textContent ?? "").trim();
  }
  return null;
}

function refreshTocBlocksInPage(pageEl: HTMLElement): number {
  const tocNodes = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-toc='1']"));
  for (const tocEl of tocNodes) {
    const savedOpts = readTocOptionsFromElement(tocEl);
    const rebuilt = buildFormattedTocBlockHtml(pageEl, { ...savedOpts, shouldPageBreakAfter: false });
    const tpl = document.createElement("template");
    tpl.innerHTML = rebuilt.html;
    const nextToc = tpl.content.firstElementChild as HTMLElement | null;
    if (nextToc) tocEl.replaceWith(nextToc);
  }
  return tocNodes.length;
}

export function refreshAllFieldsInPage(
  pageEl: HTMLElement,
  totalPages = 1,
  docTitle = "",
  pageResolver?: PhysicalElementPageResolver
): number {
  renumberAllCaptionSeqFields(pageEl);
  const tblRefreshed = refreshAllTableFormulasInPage(pageEl);
  const tocRefreshed = refreshTocBlocksInPage(pageEl);
  const fields = Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-field-code]"));
  if (fields.length === 0) return tblRefreshed + tocRefreshed;
  const env = collectFieldEnvironmentFromDom(pageEl, totalPages, docTitle);
  for (const fieldItem of fields) {
    const code = fieldItem.getAttribute("data-wo-field-code") ?? "";
    if (fieldItem.getAttribute("data-wo-field-showing-code") === "1") {
      fieldItem.textContent = `{ ${code} }`;
      continue;
    }
    if (fieldItem.getAttribute("data-wo-caption-seq") === "1") continue;
    const elementPage = resolveAnyElementPageNumber(pageEl, fieldItem, pageResolver);
    const elementEnv = { ...env, pageNumber: elementPage };
    const result =
      evaluateDomSpatialField(pageEl, fieldItem, code, pageResolver, totalPages) ??
      evaluateWriterFieldCode(code, elementEnv);
    fieldItem.textContent = result;
  }
  return fields.length + tblRefreshed + tocRefreshed;
}

function getCommonFieldTypes(): ReadonlyArray<{ code: string; needsArg?: string }> {
  const ifArg = isEnglishLocale() ? 'PAGE > 1 "Continued" "Cover"' : 'PAGE > 1 "续页" "封面"';
  return [
    { code: "PAGE" },
    { code: "NUMPAGES" },
    { code: "DATE" },
    { code: "TIME" },
    { code: "IF", needsArg: ifArg },
    { code: "STYLEREF", needsArg: "Heading 1" },
    { code: "FILENAME", needsArg: "\\p" },
    { code: "SEQ", needsArg: "Figure" },
    { code: "REF", needsArg: "bm1" },
    { code: "CHARS" },
    { code: "WORDS" },
    { code: "TOC" },
    { code: "AUTHOR" },
    { code: "TITLE" }
  ];
}

function buildInsertFieldFormControls(): { body: HTMLElement; getCode: () => string } {
  const fieldTypes = getCommonFieldTypes();
  const body = document.createElement("div");
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;font-size:12px;";
  const typeSelect = document.createElement("select");
  typeSelect.name = "fieldTypeSelect";
  typeSelect.className = "writer-find-input";
  for (const item of fieldTypes) {
    typeSelect.appendChild(Object.assign(document.createElement("option"), { value: item.code, textContent: item.code }));
  }
  const paramInput = Object.assign(document.createElement("input"), {
    type: "text",
    name: "fieldParamInput",
    className: "writer-find-input",
    placeholder: "Figure / bm1"
  });
  const previewBox = document.createElement("code");
  previewBox.style.cssText = "padding:6px 8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:4px;";
  const getCode = (): string => {
    const arg = paramInput.value.trim();
    return arg ? `${typeSelect.value} ${arg}` : typeSelect.value;
  };
  const syncPreview = (): void => { previewBox.textContent = `{ ${getCode()} }`; };
  typeSelect.addEventListener("change", () => {
    paramInput.value = fieldTypes.find((it) => it.code === typeSelect.value)?.needsArg ?? "";
    syncPreview();
  });
  paramInput.addEventListener("input", syncPreview);
  syncPreview();
  const wrapField = (lblKey: string, ctrl: HTMLElement): HTMLElement => {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;flex-direction:column;gap:4px;";
    lbl.append(document.createTextNode(t(lblKey)), ctrl);
    return lbl;
  };
  body.append(
    wrapField("writer.deepFeatures.fieldTypeLabel", typeSelect),
    wrapField("writer.deepFeatures.fieldParamLabel", paramInput),
    wrapField("writer.deepFeatures.fieldPreviewLabel", previewBox)
  );
  return { body, getCode };
}

export function openInsertFieldDialog(
  pageEl: HTMLElement,
  totalPages = 1,
  onApplied?: () => void
): void {
  const { body, getCode } = buildInsertFieldFormControls();
  openWriterFormDialog({
    title: t("writer.deepFeatures.fieldDialogTitle"),
    dialogId: "wo-insert-field-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      const code = getCode();
      const env = collectFieldEnvironmentFromDom(pageEl, totalPages);
      const evaluated = evaluateWriterFieldCode(code, env);
      const safeCode = code.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
      const safeRes = evaluated.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      insertHtmlAtActiveCaret(pageEl, `<span data-wo-field-code="${safeCode}">${safeRes}</span>`);
      showCommandExecutionToast(t("writer.deepFeatures.fieldInsertedToast", { code }));
      onApplied?.();
      return true;
    }
  });
}
