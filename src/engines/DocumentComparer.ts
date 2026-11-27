/**
 * 文档比较结果生成器（审阅 → 比较）。
 * 将原文档与修订文档的 HTML 按比较设置提取为段落序列，调用 TextDiff 对齐后生成带修订标记（ins / del）的 HTML。
 * 依据见 docs/writer-provenance.json 的 MergeCompare 条目。
 */

import { escapeHtmlText } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import {
  diffParagraphs,
  hasAnyParagraphDifference,
  type DiffOp,
  type ParagraphDiffEntry,
  type RevisionGranularity
} from "./TextDiff";

export interface DocumentCompareSettings {
  originalAuthor: string;
  revisedAuthor: string;
  granularity: RevisionGranularity;
  shouldIncludeInsertDelete: boolean;
  shouldIncludeTable: boolean;
  shouldIncludeComment: boolean;
  shouldIncludeFootEndNote: boolean;
  shouldIncludeTextBox: boolean;
  shouldCompareCase: boolean;
  shouldIncludeField: boolean;
  shouldCompareBlank: boolean;
}

export interface DocumentCompareOutcome {
  hasDifference: boolean;
  mergedHtml: string;
  entries: ParagraphDiffEntry[];
}

export interface DocumentRevisionItem {
  id: string;
  type: "insert" | "delete";
  author: string;
  timeText: string;
  text: string;
  paragraphIndex: number;
}

const BLOCK_TAGS: ReadonlySet<string> = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "PRE"]);

function stripExcludedSubtrees(rootEl: HTMLElement, settings: DocumentCompareSettings): void {
  if (!settings.shouldIncludeTable) rootEl.querySelectorAll("table").forEach((el) => el.remove());
  if (!settings.shouldIncludeTextBox) rootEl.querySelectorAll("[data-wo-shape], [data-wo-textbox]").forEach((el) => el.remove());
  if (!settings.shouldIncludeField) rootEl.querySelectorAll("[data-wo-field-code]").forEach((el) => el.remove());
  if (!settings.shouldIncludeComment) rootEl.querySelectorAll("[data-wo-comment]").forEach((el) => el.remove());
  if (!settings.shouldIncludeFootEndNote) rootEl.querySelectorAll("[data-wo-footnote], [data-wo-endnote]").forEach((el) => el.remove());
}

/** 从文档 HTML 中按比较设置提取参与比对的段落文本序列。 */
export function extractComparableParagraphsFromHtml(html: string, settings: DocumentCompareSettings): string[] {
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    stripExcludedSubtrees(doc.body, settings);
    const paragraphs: string[] = [];
    const collectNode = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const trimmed = (node.textContent ?? "").trim();
        if (trimmed) paragraphs.push(trimmed);
        return;
      }
      if (!(node instanceof HTMLElement)) return;
      if (node.tagName === "TABLE") {
        node.querySelectorAll("tr").forEach((rowEl) => {
          const cells = Array.from(rowEl.querySelectorAll("th, td")).map((cell) => (cell.textContent ?? "").trim());
          paragraphs.push(cells.join("\t"));
        });
        return;
      }
      if (BLOCK_TAGS.has(node.tagName)) {
        const text = (node.textContent ?? "").replace(/\u200B/g, "");
        if (text.length > 0) paragraphs.push(text);
        return;
      }
      Array.from(node.childNodes).forEach(collectNode);
    };
    Array.from(doc.body.childNodes).forEach(collectNode);
    return paragraphs;
  }
  return extractParagraphsWithoutDom(html);
}

function extractParagraphsWithoutDom(html: string): string[] {
  const clean = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "");
  const blocks = clean.split(/<\/(?:p|h[1-6]|li|blockquote|div)>/gi);
  const out: string[] = [];
  for (const blk of blocks) {
    const text = blk.replace(/<[^>]+>/g, "").replace(/\u200B/g, "").trim();
    if (text) out.push(text);
  }
  return out.length > 0 ? out : [clean.replace(/<[^>]+>/g, "").trim()].filter(Boolean);
}

function buildRevisionSpanHtml(
  kind: "ins" | "del",
  rawText: string,
  authorName: string,
  revIndex: number,
  timeText: string
): string {
  const cls = kind === "ins" ? "wo-rev-ins" : "wo-rev-del";
  const authorAttr = escapeHtmlText(authorName.trim() || t("writer.common.defaultReviewer"));
  const safeText = escapeHtmlText(rawText);
  return `<${kind} class="${cls}" data-rev-id="cmp-${revIndex}" data-rev-author="${authorAttr}" data-rev-time="${escapeHtmlText(timeText)}">${safeText}</${kind}>`;
}

function renderInlineOpsHtml(
  ops: readonly DiffOp[],
  settings: DocumentCompareSettings,
  nextRevIndex: () => number,
  timeText: string
): string {
  return ops
    .map((op) => {
      if (op.kind === "equal") return escapeHtmlText(op.text);
      if (op.kind === "delete") {
        return buildRevisionSpanHtml("del", op.text, settings.originalAuthor, nextRevIndex(), timeText);
      }
      return buildRevisionSpanHtml("ins", op.text, settings.revisedAuthor, nextRevIndex(), timeText);
    })
    .join("");
}

/** 将段落级差异序列渲染为带修订标记（ins / del）的段落 HTML。 */
export function renderParagraphDiffToHtml(
  entries: readonly ParagraphDiffEntry[],
  settings: DocumentCompareSettings,
  timeText?: string
): string {
  const resolvedTime = timeText ?? t("writer.common.justNow");
  let revCounter = 0;
  const nextIndex = (): number => {
    revCounter += 1;
    return revCounter;
  };
  const htmlBlocks = entries.map((entry) => {
    if (entry.kind === "equal") return `<p>${escapeHtmlText(entry.after)}</p>`;
    if (entry.kind === "delete") {
      return `<p>${buildRevisionSpanHtml("del", entry.before, settings.originalAuthor, nextIndex(), resolvedTime)}</p>`;
    }
    if (entry.kind === "insert") {
      return `<p>${buildRevisionSpanHtml("ins", entry.after, settings.revisedAuthor, nextIndex(), resolvedTime)}</p>`;
    }
    return `<p>${renderInlineOpsHtml(entry.inline, settings, nextIndex, resolvedTime)}</p>`;
  });
  return htmlBlocks.join("") || "<p></p>";
}

export function compareParagraphLists(
  originalParagraphs: readonly string[],
  revisedParagraphs: readonly string[],
  settings: DocumentCompareSettings,
  timeText?: string
): DocumentCompareOutcome {
  const entries = diffParagraphs(originalParagraphs, revisedParagraphs, {
    granularity: settings.granularity,
    shouldCompareCase: settings.shouldCompareCase,
    shouldCompareBlank: settings.shouldCompareBlank,
    shouldIncludeInsertDelete: settings.shouldIncludeInsertDelete
  });
  const hasDifference = hasAnyParagraphDifference(entries);
  const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
  const resolvedTime = timeText ?? new Date().toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" });
  return {
    hasDifference,
    mergedHtml: hasDifference ? renderParagraphDiffToHtml(entries, settings, resolvedTime) : "",
    entries
  };
}

export function compareWriterHtmlDocuments(
  originalHtml: string,
  revisedHtml: string,
  settings: DocumentCompareSettings
): DocumentCompareOutcome {
  const originalParas = extractComparableParagraphsFromHtml(originalHtml, settings);
  const revisedParas = extractComparableParagraphsFromHtml(revisedHtml, settings);
  return compareParagraphLists(originalParas, revisedParas, settings);
}

export function extractRevisionsFromHtml(html: string): DocumentRevisionItem[] {
  if (!html) return [];
  const items: DocumentRevisionItem[] = [];
  const regex = /<(ins|del|span)\b([^>]*data-rev-(?:id|author|type)[^>]*)>([\s\S]*?)<\/\1>/gi;
  let match = regex.exec(html);
  let idx = 0;
  while (match !== null) {
    const tag = match[1].toLowerCase();
    const attrs = match[2];
    const content = match[3].replace(/<[^>]+>/g, "");
    const idMatch = attrs.match(/data-rev-id="([^"]+)"/);
    const authorMatch = attrs.match(/data-rev-author="([^"]+)"/);
    const timeMatch = attrs.match(/data-rev-time="([^"]+)"/);
    const typeMatch = attrs.match(/data-rev-type="([^"]+)"/);
    const isIns = tag === "ins" || attrs.includes("wo-rev-ins") || typeMatch?.[1] === "insert";
    items.push({
      id: idMatch ? idMatch[1] : `rev-${idx + 1}`,
      type: isIns ? "insert" : "delete",
      author: authorMatch ? authorMatch[1] : (isEnglishLocale() ? "Reviewer" : "审阅者"),
      timeText: timeMatch ? timeMatch[1] : "",
      text: content,
      paragraphIndex: idx
    });
    idx += 1;
    match = regex.exec(html);
  }
  return items;
}

/** 接受单条修订：如果是 insert 则保留内容脱去标签；如果是 delete 则彻底删除。 */
export function acceptRevision(html: string, revId: string): string {
  if (!html || !revId) return html;
  const escapedId = revId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<(ins|del|span)\\b([^>]*data-rev-id="${escapedId}"[^>]*)>([\\s\\S]*?)<\\/\\1>`, "i");
  const match = pattern.exec(html);
  if (!match) return html;
  const tag = match[1].toLowerCase();
  const attrs = match[2];
  const inner = match[3];
  const isIns = tag === "ins" || attrs.includes("wo-rev-ins") || attrs.includes('data-rev-type="insert"');
  return html.replace(pattern, isIns ? inner : "");
}

/** 拒绝单条修订：如果是 insert 则彻底删除；如果是 delete 则保留内容脱去标签。 */
export function rejectRevision(html: string, revId: string): string {
  if (!html || !revId) return html;
  const escapedId = revId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<(ins|del|span)\\b([^>]*data-rev-id="${escapedId}"[^>]*)>([\\s\\S]*?)<\\/\\1>`, "i");
  const match = pattern.exec(html);
  if (!match) return html;
  const tag = match[1].toLowerCase();
  const attrs = match[2];
  const inner = match[3];
  const isIns = tag === "ins" || attrs.includes("wo-rev-ins") || attrs.includes('data-rev-type="insert"');
  return html.replace(pattern, isIns ? "" : inner);
}

/** 一键接受全文所有修订（合并为修订后纯净内容）。 */
export function acceptAllRevisions(html: string): string {
  if (!html) return "";
  let res = html;
  res = res.replace(/<(?:del\b[^>]*|span\b[^>]*class="[^"]*wo-rev-del[^"]*"[^>]*)>[\s\S]*?<\/(?:del|span)>/gi, "");
  res = res.replace(/<(?:ins\b[^>]*|span\b[^>]*class="[^"]*wo-rev-ins[^"]*"[^>]*)>([\s\S]*?)<\/(?:ins|span)>/gi, "$1");
  return res;
}

/** 一键拒绝全文所有修订（恢复为原文档纯净内容）。 */
export function rejectAllRevisions(html: string): string {
  if (!html) return "";
  let res = html;
  res = res.replace(/<(?:ins\b[^>]*|span\b[^>]*class="[^"]*wo-rev-ins[^"]*"[^>]*)>[\s\S]*?<\/(?:ins|span)>/gi, "");
  res = res.replace(/<(?:del\b[^>]*|span\b[^>]*class="[^"]*wo-rev-del[^"]*"[^>]*)>([\s\S]*?)<\/(?:del|span)>/gi, "$1");
  return res;
}

/**
 * 基于 Myers 差分算法对比双文档，并提取侧边气泡修订列表。
 */
export function compareDocumentsWithMyers(
  originalHtml: string,
  revisedHtml: string,
  settings?: Partial<DocumentCompareSettings>
): DocumentCompareOutcome & { revisions: DocumentRevisionItem[] } {
  const isEn = isEnglishLocale();
  const fullSettings: DocumentCompareSettings = {
    originalAuthor: isEn ? "Original Author" : "原作者",
    revisedAuthor: isEn ? "Reviewer" : "修订者",
    granularity: "char",
    shouldIncludeInsertDelete: true,
    shouldIncludeTable: true,
    shouldIncludeComment: true,
    shouldIncludeFootEndNote: true,
    shouldIncludeTextBox: true,
    shouldCompareCase: true,
    shouldIncludeField: true,
    shouldCompareBlank: true,
    ...settings
  };
  const outcome = compareWriterHtmlDocuments(originalHtml, revisedHtml, fullSettings);
  const revisions = extractRevisionsFromHtml(outcome.mergedHtml);
  return {
    ...outcome,
    revisions
  };
}
