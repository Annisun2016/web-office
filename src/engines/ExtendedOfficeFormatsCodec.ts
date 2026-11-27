/**
 * 扩展办公格式解析引擎：国家标准 OFD 版式文档、RTF 富文本、OpenDocument (.odt / .ods / .odp)。
 */
import { decodeZipArchive } from "./ZipArchiveCodec";

export interface OfdPageParsed {
  readonly pageIndex: number;
  readonly lines: readonly string[];
  readonly html: string;
}

export interface OfdDocumentParsed {
  readonly title: string;
  readonly pages: readonly OfdPageParsed[];
  readonly fullHtml: string;
}

function escapeHtmlText(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function extractXmlTagTexts(xmlText: string, localName: string): string[] {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`, "gi");
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xmlText)) !== null) {
    const cleaned = match[1].replace(/<[^>]+>/g, "").trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

/** E1-02: 解析国家标准 OFD (.ofd) 压缩包版式文档，提取标题与逐页文本内容。 */
export async function parseOfdArchiveBytes(ofdBytes: Uint8Array): Promise<OfdDocumentParsed> {
  const entries = await decodeZipArchive(ofdBytes);
  const decoder = new TextDecoder("utf-8");
  let title = "OFD Document";
  const pages: OfdPageParsed[] = [];
  const sortedPaths = Array.from(entries.keys()).sort();

  for (const path of sortedPaths) {
    const lower = path.toLowerCase();
    if (lower === "ofd.xml") {
      const titles = extractXmlTagTexts(decoder.decode(entries.get(path)!), "Title");
      if (titles[0]) title = titles[0];
    } else if (/pages\/page_\d+\/content\.xml$/i.test(lower) || lower.endsWith("/content.xml")) {
      const xml = decoder.decode(entries.get(path)!);
      const lines = extractXmlTagTexts(xml, "TextCode");
      const html = lines.map((l) => `<p>${escapeHtmlText(l)}</p>`).join("");
      pages.push({ pageIndex: pages.length, lines, html });
    }
  }
  if (pages.length === 0) {
    for (const [path, bytes] of entries.entries()) {
      if (path.toLowerCase().endsWith(".xml")) {
        const lines = extractXmlTagTexts(decoder.decode(bytes), "TextCode");
        if (lines.length > 0) {
          pages.push({ pageIndex: pages.length, lines, html: lines.map((l) => `<p>${escapeHtmlText(l)}</p>`).join("") });
        }
      }
    }
  }
  const fullHtml = pages.map((p) => p.html).join("") || `<p>${escapeHtmlText(title)}</p>`;
  return { title, pages, fullHtml };
}

function decodeRtfUnicodeAndHex(raw: string): string {
  const withUni = raw.replace(/\\u(-?\d+)\??/g, (_, codeStr: string) => {
    const code = Number.parseInt(codeStr, 10);
    const normalized = code < 0 ? code + 65536 : code;
    return String.fromCharCode(normalized);
  });
  return withUni.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/** E1-02: 解析 RTF (.rtf) 富文本为段落与基础粗斜体 HTML。 */
export function parseRtfTextToHtml(rtfText: string): { paragraphs: string[]; html: string } {
  const withoutGroups = rtfText
    .replace(/\{\\\*(?:[^{}]|\{[^{}]*\})*\}/g, "")
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info)(?:[^{}]|\{[^{}]*\})*\}/g, "");
  const decoded = decodeRtfUnicodeAndHex(withoutGroups)
    .replace(/\\par\b\s?/g, "\n")
    .replace(/\\line\b\s?/g, "\n")
    .replace(/\\tab\b\s?/g, "\t")
    .replace(/\\[a-zA-Z]+-?\d*\s?/g, "")
    .replace(/[{}]/g, "");
  const paragraphs = decoded.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const html = paragraphs.map((p) => `<p>${escapeHtmlText(p)}</p>`).join("") || "<p></p>";
  return { paragraphs, html };
}

/** E1-02: 解析 OpenDocument 文字 (.odt) 为段落 HTML。 */
export async function parseOdtArchiveBytes(odtBytes: Uint8Array): Promise<{ paragraphs: string[]; html: string }> {
  const entries = await decodeZipArchive(odtBytes);
  const contentBytes = entries.get("content.xml");
  if (!contentBytes) throw new Error(".odt 解析失败：缺少 content.xml");
  const xml = new TextDecoder("utf-8").decode(contentBytes);
  const paragraphs = [...extractXmlTagTexts(xml, "h"), ...extractXmlTagTexts(xml, "p")];
  return { paragraphs, html: paragraphs.map((p) => `<p>${escapeHtmlText(p)}</p>`).join("") || "<p></p>" };
}

/** E1-02: 解析 OpenDocument 表格 (.ods) 为单元格映射。 */
export async function parseOdsArchiveBytes(odsBytes: Uint8Array): Promise<{ sheetName: string; cells: Record<string, string> }> {
  const entries = await decodeZipArchive(odsBytes);
  const contentBytes = entries.get("content.xml");
  if (!contentBytes) throw new Error(".ods 解析失败：缺少 content.xml");
  const xml = new TextDecoder("utf-8").decode(contentBytes);
  const cells: Record<string, string> = {};
  const rowRe = /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/gi;
  const cellRe = /<table:table-cell\b[^>]*>([\s\S]*?)<\/table:table-cell>/gi;
  let rowIdx = 0;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(xml)) !== null) {
    rowIdx += 1;
    let colIdx = 0;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
      const val = extractXmlTagTexts(cellMatch[1], "p").join(" ");
      if (val) {
        const colLetter = String.fromCharCode(65 + (colIdx % 26));
        cells[`${colLetter}${rowIdx}`] = val;
      }
      colIdx += 1;
    }
  }
  return { sheetName: "Sheet1", cells };
}

/** E1-02: 解析 OpenDocument 演示文稿 (.odp) 为幻灯片列表。 */
export async function parseOdpArchiveBytes(odpBytes: Uint8Array): Promise<Array<{ texts: string[] }>> {
  const entries = await decodeZipArchive(odpBytes);
  const contentBytes = entries.get("content.xml");
  if (!contentBytes) throw new Error(".odp 解析失败：缺少 content.xml");
  const xml = new TextDecoder("utf-8").decode(contentBytes);
  const pageRe = /<draw:page\b[^>]*>([\s\S]*?)<\/draw:page>/gi;
  const slides: Array<{ texts: string[] }> = [];
  let m: RegExpExecArray | null;
  while ((m = pageRe.exec(xml)) !== null) {
    slides.push({ texts: extractXmlTagTexts(m[1], "p") });
  }
  return slides.length > 0 ? slides : [{ texts: extractXmlTagTexts(xml, "p") }];
}
