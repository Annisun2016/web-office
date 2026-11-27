/**
 * 插入 → 对象附件（文件中的文字、附件）本地文件读取、解析与卡片构建。
 * 依据见 docs/writer-provenance.json 的 sp_InsertObject 条目。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { escapeHtmlText, formatFileSize, pickLocalFile } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { importDocxBytesToHtml } from "./DocxCodec";
import { sanitizeImportedHtml } from "./HtmlSanitizer";

const TEXT_FROM_FILE_ACCEPT = ".docx,.txt,.md,.html,.htm";

export interface ParseTextFromFileDeps {
  parseDocx?: (bytes: Uint8Array) => Promise<string>;
  sanitizeHtml?: (rawHtml: string) => string;
}

export function formatAttachmentSize(byteLength: number): string {
  return formatFileSize(byteLength);
}

export function convertPlainTextToParagraphHtml(rawText: string): string {
  const normalized = rawText.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";
  return normalized
    .split("\n")
    .map((lineText) => (lineText.length === 0 ? "<p><br></p>" : `<p>${escapeHtmlText(lineText)}</p>`))
    .join("");
}

export async function parseTextFromUploadedFile(
  fileName: string,
  bytes: Uint8Array,
  deps: ParseTextFromFileDeps = {}
): Promise<string> {
  const lowerName = fileName.toLowerCase();
  const sanitize = deps.sanitizeHtml ?? sanitizeImportedHtml;
  const parseDocx = deps.parseDocx ?? importDocxBytesToHtml;
  if (lowerName.endsWith(".docx")) {
    return sanitize(await parseDocx(bytes));
  }
  const textContent = new TextDecoder("utf-8").decode(bytes);
  if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) {
    return sanitize(textContent);
  }
  return convertPlainTextToParagraphHtml(textContent);
}

export function buildFileAttachmentCardHtml(
  fileName: string,
  byteLength: number,
  downloadHref: string,
  embedBase64?: string,
  progId?: string
): string {
  const dotIdx = fileName.lastIndexOf(".");
  const extBadge = dotIdx > 0 && dotIdx < fileName.length - 1
    ? fileName.slice(dotIdx + 1).toUpperCase().slice(0, 6)
    : t("writer.insertFile.attachmentBadge");
  const safeName = escapeHtmlText(fileName);
  const safeHref = escapeHtmlText(downloadHref);
  const safeSize = escapeHtmlText(formatAttachmentSize(byteLength));
  const safeDownload = escapeHtmlText(t("writer.insertFile.downloadLabel"));
  const oleAttr = embedBase64 ? ' data-wo-ole-object="1"' : "";
  const b64Attr = embedBase64 ? ` data-wo-embed-base64="${escapeHtmlText(embedBase64)}"` : "";
  const progAttr = progId ? ` data-wo-prog-id="${escapeHtmlText(progId)}"` : "";
  return (
    `<span contenteditable="false" data-wo-file-attachment="1"${oleAttr}${b64Attr}${progAttr} data-file-name="${safeName}" ` +
    `style="display:inline-flex;align-items:center;gap:8px;padding:6px 10px;margin:4px 2px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;font-size:12px;color:#1f2329;vertical-align:middle;">` +
    `<span style="padding:2px 6px;border-radius:4px;background:#e0e7ff;color:#1d4ed8;font-weight:700;font-size:10px;">${escapeHtmlText(extBadge)}</span>` +
    `<span style="font-weight:600;">${safeName}</span>` +
    `<span style="color:#64748b;">(${safeSize})</span>` +
    `<a href="${safeHref}" download="${safeName}" style="color:#3662ec;text-decoration:none;font-weight:500;">${safeDownload}</a>` +
    `</span>`
  );
}

async function readAndInsertTextFile(
  pickedFile: File,
  insertHtml: (html: string) => void,
  onMutated: () => void
): Promise<void> {
  try {
    const buffer = await pickedFile.arrayBuffer();
    const html = await parseTextFromUploadedFile(pickedFile.name, new Uint8Array(buffer));
    if (!html.trim()) {
      showCommandExecutionToast(t("writer.insertFile.emptyFileToast", { name: pickedFile.name }));
      return;
    }
    insertHtml(html);
    onMutated();
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    showCommandExecutionToast(t("writer.insertFile.readFailedToast", { name: pickedFile.name, reason }));
  }
}

export function triggerInsertTextFromFile(insertHtml: (html: string) => void, onMutated: () => void): void {
  pickLocalFile(TEXT_FROM_FILE_ACCEPT, (pickedFile) => {
    void readAndInsertTextFile(pickedFile, insertHtml, onMutated);
  });
}

export function triggerInsertFileAttachment(insertHtml: (html: string) => void, onMutated: () => void): void {
  pickLocalFile("*/*", (pickedFile) => {
    try {
      const objectUrl = URL.createObjectURL(pickedFile);
      insertHtml(buildFileAttachmentCardHtml(pickedFile.name, pickedFile.size, objectUrl));
      onMutated();
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      showCommandExecutionToast(t("writer.insertFile.readFailedToast", { name: pickedFile.name, reason }));
    }
  });
}
