import { t } from "../i18n/core";

const TABLE_SEP_RE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HR_RE = /^(?:---+|\*\*\*+|___+)$/;
const UL_ITEM_RE = /^(\s*)(?:[-*+•▪◦])\s+(.+)$/;
const OL_ITEM_RE = /^(\s*)(\d+)\.\s+(.+)$/;
const TASK_ITEM_RE = /^\[([ xX])\]\s+(.*)$/;
const INLINE_TOKEN_RE =
  /(<br\s*\/?>|`[^`\n]+`|\*\*(?:(?!\*\*)[^\n])+\*\*|~~(?:(?!~~)[^\n])+~~|\*[^*\n]+\*|!\[[^\]\n]*\]\([^\s)\n]+\)|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/gi;
const MAX_INLINE_NEST_DEPTH = 6;

const WORD_MAIN_H1_STYLE = "font-size:20pt;font-weight:700;color:#0F172A;text-align:center;margin-top:4pt;margin-bottom:8pt;line-height:1.4;";
const WORD_META_LINE_STYLE = "font-size:9.5pt;color:#64748B;text-align:center;margin-top:0pt;margin-bottom:14pt;border-bottom:1px solid #CBD5E1;line-height:1.5;";
const WORD_CODE_LINE_STYLE = "font-family:Consolas,monospace;font-size:9.5pt;background-color:#F1F5F9;color:#0F172A;margin:2pt 0;margin-left:8pt;line-height:1.45;";
const WORD_QUOTE_PARA_STYLE = "border-left:3pt solid #164E63;padding-left:8pt;color:#475569;background-color:#F8FAFC;margin-left:8pt;margin-top:3pt;margin-bottom:5pt;font-size:10pt;line-height:1.65;";
const WORD_INLINE_CODE_STYLE = "font-family:Consolas,monospace;background-color:#F1F5F9;color:#0F172A;font-size:9.5pt;padding:1pt 3pt;";

export function renderMarkdownToWordHtml(title: string, metaLine: string, markdown: string): string {
  const frag = renderMarkdownToFragment(markdown);
  const blocks = Array.from(frag.children);
  const host = document.createElement("div");
  const hasLeadingH1 = blocks.length > 0 && blocks[0].tagName.toLowerCase() === "h1";
  const h1 = hasLeadingH1 ? (blocks[0].cloneNode(true) as HTMLElement) : document.createElement("h1");
  h1.removeAttribute("class");
  h1.setAttribute("style", WORD_MAIN_H1_STYLE);
  if (!hasLeadingH1) {
    h1.textContent = title;
  } else {
    styleInlineWordNodes(h1);
  }
  const meta = document.createElement("p");
  meta.setAttribute("style", WORD_META_LINE_STYLE);
  meta.textContent = metaLine;
  host.append(h1, meta);
  const startIdx = hasLeadingH1 ? 1 : 0;
  for (let idx = startIdx; idx < blocks.length; idx += 1) {
    appendWordStyledBlock(host, blocks[idx]);
  }
  return host.innerHTML || "<p></p>";
}

function appendWordStyledBlock(host: HTMLElement, el: Element): void {
  const tag = el.tagName.toLowerCase();
  if (tag === "ul" || tag === "ol") {
    host.appendChild(styleWordListElement(el));
    return;
  }
  if (tag === "blockquote") {
    appendWordBlockquoteParagraphs(host, el);
    return;
  }
  if (tag === "div" && el.classList.contains("ds-ai-md-table-wrap")) {
    const tbl = el.querySelector("table");
    if (tbl) host.appendChild(styleWordTable(tbl));
    return;
  }
  if (tag === "div" && el.classList.contains("ds-ai-code-wrap")) {
    appendWordCodeFenceParagraphs(host, el);
    return;
  }
  host.appendChild(styleSimpleWordElement(el));
}

function appendWordCodeFenceParagraphs(host: HTMLElement, codeWrap: Element): void {
  const pre = codeWrap.querySelector("pre");
  if (!pre) return;
  const rawCode = (pre.textContent ?? "").replace(/\r\n/g, "\n");
  const codeLines = rawCode.split("\n");
  for (const rawLine of codeLines) {
    const paraEl = document.createElement("p");
    paraEl.setAttribute("style", WORD_CODE_LINE_STYLE);
    const preserved = rawLine.replace(/^\s+/, (spaces) => "\u00A0".repeat(spaces.length));
    paraEl.textContent = preserved.length > 0 ? preserved : "\u00A0";
    host.appendChild(paraEl);
  }
}

function appendWordBlockquoteParagraphs(host: HTMLElement, quoteEl: Element): void {
  const childParas = Array.from(quoteEl.querySelectorAll("p"));
  if (childParas.length === 0) {
    const single = document.createElement("p");
    single.setAttribute("style", WORD_QUOTE_PARA_STYLE);
    single.textContent = quoteEl.textContent ?? "";
    host.appendChild(single);
    return;
  }
  for (const srcPara of childParas) {
    const paraEl = srcPara.cloneNode(true) as HTMLElement;
    paraEl.removeAttribute("class");
    paraEl.setAttribute("style", WORD_QUOTE_PARA_STYLE);
    styleInlineWordNodes(paraEl);
    host.appendChild(paraEl);
  }
}

function styleWordListElement(listEl: Element): HTMLElement {
  const clone = listEl.cloneNode(true) as HTMLElement;
  clone.removeAttribute("class");
  clone.setAttribute("style", "margin-top:4pt;margin-bottom:8pt;");
  for (const subList of Array.from(clone.querySelectorAll("ul, ol"))) {
    subList.removeAttribute("class");
    subList.setAttribute("style", "margin-top:2pt;margin-bottom:4pt;");
  }
  for (const liEl of Array.from(clone.querySelectorAll("li"))) {
    const isSub = liEl.classList.contains("ds-ai-md-li-sub") || liEl.hasAttribute("data-wo-list-level");
    liEl.removeAttribute("class");
    if (isSub && !liEl.hasAttribute("data-wo-list-level")) {
      liEl.setAttribute("data-wo-list-level", "1");
    }
    liEl.setAttribute(
      "style",
      isSub
        ? "font-size:10pt;color:#334155;line-height:1.7;margin-top:2pt;margin-bottom:3pt;"
        : "font-size:10.5pt;color:#1E293B;line-height:1.75;margin-top:3pt;margin-bottom:4pt;"
    );
    styleInlineWordNodes(liEl);
  }
  return clone;
}

function styleWordTable(srcTable: Element): HTMLElement {
  const tbl = srcTable.cloneNode(true) as HTMLElement;
  tbl.removeAttribute("class");
  tbl.setAttribute("style", "border-collapse:collapse;width:100%;margin-top:8pt;margin-bottom:12pt;font-size:10pt;");
  for (const th of Array.from(tbl.querySelectorAll("th"))) {
    const align = resolveCellAlign(th.style.textAlign);
    th.setAttribute(
      "style",
      `background-color:#EFF6FF;color:#1E3A8A;font-weight:700;border:1px solid #CBD5E1;padding:6pt 8pt;line-height:1.5;text-align:${align};`
    );
    styleInlineWordNodes(th);
  }
  for (const td of Array.from(tbl.querySelectorAll("td"))) {
    const align = resolveCellAlign(td.style.textAlign);
    td.setAttribute(
      "style",
      `border:1px solid #CBD5E1;padding:6pt 8pt;color:#1E293B;line-height:1.55;text-align:${align};`
    );
    styleInlineWordNodes(td);
  }
  return tbl;
}

function resolveCellAlign(rawAlign: string): "left" | "center" | "right" {
  const clean = rawAlign.trim().toLowerCase();
  if (clean === "center" || clean === "right") return clean;
  return "left";
}

function styleSimpleWordElement(el: Element): HTMLElement {
  const clone = el.cloneNode(true) as HTMLElement;
  const tag = clone.tagName.toLowerCase();
  clone.removeAttribute("class");
  if (tag === "hr") {
    const rulePara = document.createElement("p");
    rulePara.setAttribute("style", "border-bottom:1px solid #CBD5E1;margin-top:8pt;margin-bottom:8pt;");
    return rulePara;
  }
  if (tag === "h1") {
    clone.setAttribute("style", "font-size:16pt;font-weight:700;color:#0F172A;margin-top:16pt;margin-bottom:8pt;line-height:1.45;");
  } else if (tag === "h2") {
    clone.setAttribute("style", "font-size:14pt;font-weight:700;color:#1E3A8A;margin-top:16pt;margin-bottom:8pt;line-height:1.45;border-bottom:1px solid #E2E8F0;");
  } else if (tag === "h3") {
    clone.setAttribute("style", "font-size:12pt;font-weight:700;color:#0F172A;margin-top:12pt;margin-bottom:6pt;line-height:1.45;");
  } else if (tag === "h4" || tag === "h5" || tag === "h6") {
    clone.setAttribute("style", "font-size:11pt;font-weight:700;color:#1E293B;margin-top:10pt;margin-bottom:4pt;line-height:1.45;");
  } else {
    clone.setAttribute("style", "font-size:10.5pt;color:#1E293B;line-height:1.75;margin-top:4pt;margin-bottom:8pt;");
  }
  styleInlineWordNodes(clone);
  return clone;
}

function styleInlineWordNodes(container: HTMLElement): void {
  for (const codeEl of Array.from(container.querySelectorAll("code"))) {
    codeEl.removeAttribute("class");
    codeEl.setAttribute("style", WORD_INLINE_CODE_STYLE);
  }
  for (const anchorEl of Array.from(container.querySelectorAll("a"))) {
    anchorEl.removeAttribute("class");
    anchorEl.setAttribute("style", "color:#164E63;text-decoration:underline;");
  }
  for (const imgEl of Array.from(container.querySelectorAll("img"))) {
    imgEl.removeAttribute("class");
    imgEl.setAttribute("style", "max-width:100%;height:auto;border-radius:4pt;");
  }
}

export function renderMarkdownToFragment(markdown: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let idx = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (!trimmed) {
      idx += 1;
      continue;
    }
    const step = tryConsumeBlock(lines, idx, frag);
    if (step > 0) {
      idx += step;
      continue;
    }
    idx += consumeParagraph(lines, idx, frag);
  }
  return frag;
}

function tryConsumeBlock(lines: string[], idx: number, frag: DocumentFragment): number {
  const trimmed = lines[idx].trim();
  if (trimmed.startsWith("```")) return consumeCodeFence(lines, idx, frag);
  if (isTableHeaderAt(lines, idx)) return consumeMarkdownTable(lines, idx, frag);
  if (HR_RE.test(trimmed)) {
    const hr = document.createElement("hr");
    hr.className = "ds-ai-md-hr";
    frag.appendChild(hr);
    return 1;
  }
  const headingMatch = HEADING_RE.exec(trimmed);
  if (headingMatch) {
    frag.appendChild(buildHeadingEl(headingMatch[1].length, headingMatch[2]));
    return 1;
  }
  if (trimmed.startsWith(">")) return consumeBlockquote(lines, idx, frag);
  if (UL_ITEM_RE.test(lines[idx]) || OL_ITEM_RE.test(lines[idx])) return consumeListBlock(lines, idx, frag);
  return 0;
}

function isTableHeaderAt(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  return lines[idx].includes("|") && TABLE_SEP_RE.test(lines[idx + 1].trim());
}

function consumeCodeFence(lines: string[], startIdx: number, frag: DocumentFragment): number {
  const lang = lines[startIdx].trim().slice(3).trim();
  const codeLines: string[] = [];
  let idx = startIdx + 1;
  while (idx < lines.length && !lines[idx].trim().startsWith("```")) {
    codeLines.push(lines[idx]);
    idx += 1;
  }
  const wrap = document.createElement("div");
  wrap.className = "ds-ai-code-wrap";
  const toolbar = document.createElement("div");
  toolbar.className = "ds-ai-code-toolbar";
  const langSpan = document.createElement("span");
  langSpan.className = "ds-ai-code-lang";
  langSpan.textContent = lang || "code";
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "ds-ai-code-copy-btn";
  copyBtn.dataset.aiCopyCode = "1";
  copyBtn.textContent = t("docspace.r12.copyCodeBtn");
  toolbar.append(langSpan, copyBtn);

  const pre = document.createElement("pre");
  pre.className = "ds-ai-code-block";
  const codeEl = document.createElement("code");
  if (lang) codeEl.dataset.lang = lang;
  codeEl.textContent = codeLines.join("\n");
  pre.appendChild(codeEl);
  wrap.append(toolbar, pre);
  frag.appendChild(wrap);
  return (idx < lines.length ? idx + 1 : idx) - startIdx;
}

function consumeMarkdownTable(lines: string[], startIdx: number, frag: DocumentFragment): number {
  const headers = splitTableRow(lines[startIdx]);
  const aligns = parseTableAligns(lines[startIdx + 1]);
  const tableWrap = document.createElement("div");
  tableWrap.className = "ds-ai-md-table-wrap";
  const table = document.createElement("table");
  table.className = "ds-ai-md-table";
  table.appendChild(buildTableHead(headers, aligns));
  const tbody = document.createElement("tbody");
  let idx = startIdx + 2;
  while (idx < lines.length && lines[idx].trim().includes("|")) {
    tbody.appendChild(buildTableBodyRow(splitTableRow(lines[idx]), headers.length, aligns));
    idx += 1;
  }
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  frag.appendChild(tableWrap);
  return idx - startIdx;
}

function splitTableRow(line: string): string[] {
  const clean = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return clean.split("|").map((cell) => cell.trim());
}

function parseTableAligns(sepLine: string): Array<"left" | "center" | "right"> {
  return splitTableRow(sepLine).map((cell) => {
    const isLeft = cell.startsWith(":");
    const isRight = cell.endsWith(":");
    if (isLeft && isRight) return "center";
    if (isRight) return "right";
    return "left";
  });
}

function buildTableHead(headers: string[], aligns: Array<"left" | "center" | "right">): HTMLElement {
  const thead = document.createElement("thead");
  const tr = document.createElement("tr");
  headers.forEach((cell, colIdx) => {
    const th = document.createElement("th");
    if (aligns[colIdx]) th.style.textAlign = aligns[colIdx];
    appendInlineMarkdown(th, cell);
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  return thead;
}

function buildTableBodyRow(
  cells: string[],
  colCount: number,
  aligns: Array<"left" | "center" | "right">
): HTMLElement {
  const tr = document.createElement("tr");
  const total = Math.max(colCount, cells.length);
  for (let colIdx = 0; colIdx < total; colIdx += 1) {
    const td = document.createElement("td");
    if (aligns[colIdx]) td.style.textAlign = aligns[colIdx];
    appendInlineMarkdown(td, cells[colIdx] ?? "");
    tr.appendChild(td);
  }
  return tr;
}

function buildHeadingEl(level: number, text: string): HTMLElement {
  const clamped = Math.min(Math.max(level, 1), 6);
  const el = document.createElement(`h${clamped}`);
  el.className = `ds-ai-md-h ds-ai-md-h${clamped}`;
  appendInlineMarkdown(el, text.trim());
  return el;
}

function consumeBlockquote(lines: string[], startIdx: number, frag: DocumentFragment): number {
  const quote = document.createElement("blockquote");
  quote.className = "ds-ai-md-quote";
  let idx = startIdx;
  while (idx < lines.length && lines[idx].trim().startsWith(">")) {
    const lineContent = lines[idx].trim().replace(/^>\s?/, "");
    if (lineContent) {
      const paraEl = document.createElement("p");
      paraEl.className = "ds-ai-md-p";
      appendInlineMarkdown(paraEl, lineContent);
      quote.appendChild(paraEl);
    }
    idx += 1;
  }
  if (quote.children.length === 0) {
    const emptyPara = document.createElement("p");
    emptyPara.className = "ds-ai-md-p";
    quote.appendChild(emptyPara);
  }
  frag.appendChild(quote);
  return idx - startIdx;
}

interface ParsedMarkdownListItem {
  isOrdered: boolean;
  level: number;
  content: string;
}

interface ListNestFrame {
  level: number;
  isOrdered: boolean;
  listEl: HTMLElement;
  lastLi: HTMLElement | null;
}

function parseMarkdownListLine(rawLine: string): ParsedMarkdownListItem | null {
  const ulMatch = UL_ITEM_RE.exec(rawLine);
  const olMatch = ulMatch ? null : OL_ITEM_RE.exec(rawLine);
  if (!ulMatch && !olMatch) return null;
  const rawIndent = ulMatch ? ulMatch[1] : olMatch![1];
  const rawBody = ulMatch ? ulMatch[2] : olMatch![3];
  const indentLen = rawIndent.replace(/\t/g, "  ").length;
  const level = Math.min(4, Math.floor(indentLen / 2));
  const taskMatch = TASK_ITEM_RE.exec(rawBody.trim());
  const content = taskMatch
    ? `${taskMatch[1].toLowerCase() === "x" ? "☑ " : "☐ "}${taskMatch[2]}`
    : rawBody;
  return { isOrdered: Boolean(olMatch), level, content };
}

function createStyledListContainer(isOrdered: boolean): HTMLElement {
  const listEl = document.createElement(isOrdered ? "ol" : "ul");
  listEl.className = isOrdered ? "ds-ai-md-ol" : "ds-ai-md-ul";
  return listEl;
}

function resolveTargetListFrame(stack: ListNestFrame[], item: ParsedMarkdownListItem): ListNestFrame {
  while (stack.length > 1 && stack[stack.length - 1]!.level > item.level) {
    stack.pop();
  }
  const topFrame = stack[stack.length - 1]!;
  if (item.level > topFrame.level) {
    const childList = createStyledListContainer(item.isOrdered);
    (topFrame.lastLi ?? topFrame.listEl).appendChild(childList);
    const nextFrame: ListNestFrame = { level: item.level, isOrdered: item.isOrdered, listEl: childList, lastLi: null };
    stack.push(nextFrame);
    return nextFrame;
  }
  if (item.level > 0 && stack.length > 1 && topFrame.isOrdered !== item.isOrdered) {
    stack.pop();
    const parentFrame = stack[stack.length - 1]!;
    const siblingList = createStyledListContainer(item.isOrdered);
    (parentFrame.lastLi ?? parentFrame.listEl).appendChild(siblingList);
    const switchedFrame: ListNestFrame = { level: item.level, isOrdered: item.isOrdered, listEl: siblingList, lastLi: null };
    stack.push(switchedFrame);
    return switchedFrame;
  }
  return topFrame;
}

function consumeListBlock(lines: string[], startIdx: number, frag: DocumentFragment): number {
  const firstItem = parseMarkdownListLine(lines[startIdx]);
  if (!firstItem) return 0;
  const rootList = createStyledListContainer(firstItem.isOrdered);
  const stack: ListNestFrame[] = [{ level: 0, isOrdered: firstItem.isOrdered, listEl: rootList, lastLi: null }];
  let idx = startIdx;
  while (idx < lines.length) {
    const item = parseMarkdownListLine(lines[idx]);
    if (!item) break;
    if (item.level === 0 && item.isOrdered !== firstItem.isOrdered) break;
    const frame = resolveTargetListFrame(stack, item);
    const liEl = document.createElement("li");
    liEl.className = item.level >= 1 ? "ds-ai-md-li-sub" : "ds-ai-md-li-item";
    if (item.level >= 1) {
      liEl.setAttribute("data-wo-list-level", String(item.level));
    }
    appendInlineMarkdown(liEl, item.content);
    frame.listEl.appendChild(liEl);
    frame.lastLi = liEl;
    idx += 1;
  }
  frag.appendChild(rootList);
  return idx - startIdx;
}

function consumeParagraph(lines: string[], startIdx: number, frag: DocumentFragment): number {
  const buf: string[] = [];
  let idx = startIdx;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (!trimmed || isSpecialBlockStart(lines, idx)) break;
    buf.push(trimmed);
    idx += 1;
  }
  const paraEl = document.createElement("p");
  paraEl.className = "ds-ai-md-p";
  buf.forEach((line, lineIdx) => {
    if (lineIdx > 0) paraEl.appendChild(document.createElement("br"));
    appendInlineMarkdown(paraEl, line);
  });
  frag.appendChild(paraEl);
  return Math.max(1, idx - startIdx);
}

function isSpecialBlockStart(lines: string[], idx: number): boolean {
  const trimmed = lines[idx].trim();
  return (
    trimmed.startsWith("```") ||
    isTableHeaderAt(lines, idx) ||
    HR_RE.test(trimmed) ||
    HEADING_RE.test(trimmed) ||
    trimmed.startsWith(">") ||
    UL_ITEM_RE.test(lines[idx]) ||
    OL_ITEM_RE.test(lines[idx])
  );
}

function appendInlineMarkdown(parent: HTMLElement, text: string, depth = 0): void {
  if (depth >= MAX_INLINE_NEST_DEPTH) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  const parts = text.split(INLINE_TOKEN_RE);
  for (const part of parts) {
    if (!part) continue;
    const node = buildInlineTokenNode(part, depth);
    parent.appendChild(node ?? document.createTextNode(part));
  }
}

function buildInlineTokenNode(token: string, depth: number): HTMLElement | null {
  if (/^<br\s*\/?>$/i.test(token)) {
    return document.createElement("br");
  }
  if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
    const codeEl = document.createElement("code");
    codeEl.className = "ds-ai-md-code";
    codeEl.textContent = token.slice(1, -1);
    return codeEl;
  }
  if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
    const strongEl = document.createElement("strong");
    appendInlineMarkdown(strongEl, token.slice(2, -2), depth + 1);
    return strongEl;
  }
  if (token.startsWith("~~") && token.endsWith("~~") && token.length > 4) {
    const strikeEl = document.createElement("s");
    appendInlineMarkdown(strikeEl, token.slice(2, -2), depth + 1);
    return strikeEl;
  }
  if (token.startsWith("*") && token.endsWith("*") && token.length > 2) {
    const emEl = document.createElement("em");
    appendInlineMarkdown(emEl, token.slice(1, -1), depth + 1);
    return emEl;
  }
  if (token.startsWith("![")) {
    return buildInlineImageTokenNode(token);
  }
  return buildInlineLinkTokenNode(token, depth);
}

export function isSafeMarkdownImageUrl(rawUrl: string): boolean {
  const clean = (rawUrl || "").trim();
  if (!clean || /[\s\u0000-\u001f]/.test(clean)) {
    return false;
  }
  if (clean.startsWith("/")) {
    return !clean.startsWith("//") && !clean.startsWith("/\\");
  }
  if (!/^https?:\/\//i.test(clean)) {
    return false;
  }
  try {
    const parsed = new URL(clean);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? false : false;
  }
}

function buildInlineImageTokenNode(token: string): HTMLElement | null {
  const imgMatch = /^!\[([^\]\n]*)\]\(([^\s)\n]+)\)$/.exec(token);
  if (!imgMatch) return null;
  const altText = imgMatch[1];
  const rawSrc = imgMatch[2].trim();
  if (!isSafeMarkdownImageUrl(rawSrc)) {
    return null;
  }
  const imgEl = document.createElement("img");
  imgEl.className = "ds-ai-md-img";
  imgEl.src = rawSrc;
  imgEl.alt = altText;
  imgEl.loading = "lazy";
  imgEl.decoding = "async";
  imgEl.setAttribute("loading", "lazy");
  return imgEl;
}

function buildInlineLinkTokenNode(token: string, depth: number): HTMLElement | null {
  const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
  if (!linkMatch) return null;
  const anchorEl = document.createElement("a");
  anchorEl.className = "ds-ai-md-link";
  anchorEl.href = linkMatch[2];
  anchorEl.target = "_blank";
  anchorEl.rel = "noopener noreferrer";
  appendInlineMarkdown(anchorEl, linkMatch[1], depth + 1);
  return anchorEl;
}
