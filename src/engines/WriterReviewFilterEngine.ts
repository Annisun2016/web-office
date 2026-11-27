import { isEnglishLocale } from "../i18n";

export type ReviewDisplayMode = "simple_markup" | "all_markup" | "no_markup" | "original";

export interface ReviewerStats {
  author: string;
  insertionsCount: number;
  deletionsCount: number;
  commentsCount: number;
  formatChangesCount: number;
}

export interface ReviewFilterOptions {
  displayMode: ReviewDisplayMode;
  selectedReviewers?: readonly string[] | null;
  shouldShowComments?: boolean;
  shouldShowInsAndDel?: boolean;
  shouldShowFormatChange?: boolean;
  startDateIso?: string;
  endDateIso?: string;
}

function getDefaultReviewer(): string {
  return isEnglishLocale() ? "Reviewer" : "审阅者";
}

export function collectReviewerStatistics(container: Element): ReviewerStats[] {
  const defaultReviewer = getDefaultReviewer();
  const statsMap = new Map<string, ReviewerStats>();
  const ensureStats = (authorName: string): ReviewerStats => {
    const key = authorName.trim() || defaultReviewer;
    let entry = statsMap.get(key);
    if (!entry) {
      entry = { author: key, insertionsCount: 0, deletionsCount: 0, commentsCount: 0, formatChangesCount: 0 };
      statsMap.set(key, entry);
    }
    return entry;
  };

  container.querySelectorAll("ins.wo-rev-ins").forEach((el) => {
    const author = el.getAttribute("data-rev-author") || defaultReviewer;
    ensureStats(author).insertionsCount++;
  });
  container.querySelectorAll("del.wo-rev-del").forEach((el) => {
    const author = el.getAttribute("data-rev-author") || defaultReviewer;
    ensureStats(author).deletionsCount++;
  });
  container.querySelectorAll("[data-wo-comment]").forEach((el) => {
    const author = el.getAttribute("data-rev-author") || el.getAttribute("data-comment-author") || defaultReviewer;
    ensureStats(author).commentsCount++;
  });
  container.querySelectorAll("[data-wo-rev-format]").forEach((el) => {
    const author = el.getAttribute("data-rev-author") || defaultReviewer;
    ensureStats(author).formatChangesCount++;
  });
  const locale = isEnglishLocale() ? "en-US" : "zh-CN";
  return Array.from(statsMap.values()).sort((leftStat, rightStat) =>
    leftStat.author.localeCompare(rightStat.author, locale)
  );
}

export function isRevisionNodeActiveByFilter(node: Element, options: ReviewFilterOptions): boolean {
  const defaultReviewer = getDefaultReviewer();
  const author = (node.getAttribute("data-rev-author") || node.getAttribute("data-comment-author") || defaultReviewer).trim();
  if (options.selectedReviewers && options.selectedReviewers.length > 0) {
    if (!options.selectedReviewers.includes(author)) return false;
  }
  const dateStr = node.getAttribute("data-rev-date") || node.getAttribute("data-rev-time") || "";
  if (options.startDateIso && dateStr) {
    const lhs = options.startDateIso.length === 10 ? dateStr.slice(0, 10) : dateStr;
    if (lhs < options.startDateIso) return false;
  }
  if (options.endDateIso && dateStr) {
    const lhs = options.endDateIso.length === 10 ? dateStr.slice(0, 10) : dateStr;
    if (lhs > options.endDateIso) return false;
  }
  return true;
}

export function applyReviewFilterToDom(pageEl: HTMLElement, options: ReviewFilterOptions): void {
  pageEl.setAttribute("data-wo-review-display-mode", options.displayMode);
  pageEl.classList.remove("wo-review-mode-simple", "wo-review-mode-all", "wo-review-mode-none", "wo-review-mode-original");
  if (options.displayMode === "simple_markup") pageEl.classList.add("wo-review-mode-simple");
  else if (options.displayMode === "all_markup") pageEl.classList.add("wo-review-mode-all");
  else if (options.displayMode === "no_markup") pageEl.classList.add("wo-review-mode-none");
  else if (options.displayMode === "original") pageEl.classList.add("wo-review-mode-original");

  const nodes = pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del, [data-wo-comment]");
  for (const node of nodes) {
    if (node.hasAttribute("data-wo-comment")) {
      const isPureBadge = isPureCommentBadgeHtmlSpan(
        `data-wo-find-ignore="${node.getAttribute("data-wo-find-ignore") ?? ""}" data-wo-comment-badge="${node.getAttribute("data-wo-comment-badge") ?? ""}" data-wo-comment-range="${node.getAttribute("data-wo-comment-range") ?? ""}" data-comment-text="${node.getAttribute("data-comment-text") ?? node.getAttribute("data-wo-comment-text") ?? ""}" class="${node.className ?? ""}"`,
        node.innerHTML ?? node.textContent ?? ""
      );
      if (isPureBadge) node.setAttribute("data-wo-comment-badge", "1");
      else node.setAttribute("data-wo-comment-range", "1");
    }
    const active = isRevisionNodeActiveByFilter(node, options);
    if (!active) {
      node.setAttribute("data-wo-rev-filtered", "1");
    } else {
      node.removeAttribute("data-wo-rev-filtered");
    }
  }
}

function isPureCommentBadgeHtmlSpan(attrs: string, innerHtml: string): boolean {
  if (/\bdata-wo-(?:find-ignore|comment-badge)\s*=\s*["']?1/i.test(attrs) || /\bwo-comment-badge\b/i.test(attrs)) {
    return true;
  }
  if (/\bdata-wo-comment-range\s*=\s*["']?1/i.test(attrs) || /<[a-zA-Z]/.test(innerHtml)) {
    return false;
  }
  const trimmedBody = innerHtml.trim();
  if (!trimmedBody) return true;
  const textMatch = attrs.match(/\bdata-(?:wo-)?comment-text\s*=\s*["']([^"']*)["']/i);
  const attrText = (textMatch?.[1] ?? "").trim();
  if (trimmedBody.startsWith("[") && trimmedBody.endsWith("]")) {
    return !attrText || trimmedBody === `[${attrText}]`;
  }
  return false;
}

function findMatchingClosingSpanEnd(html: string, contentStart: number): { innerEnd: number; closeEnd: number } | null {
  const tagRe = /<\/?span\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let depth = 1;
  for (let match = tagRe.exec(html); match !== null; match = tagRe.exec(html)) {
    const token = match[0];
    if (token.startsWith("</")) {
      depth -= 1;
      if (depth === 0) return { innerEnd: match.index, closeEnd: tagRe.lastIndex };
    } else if (!token.endsWith("/>")) {
      depth += 1;
    }
  }
  return null;
}

function unwrapOrStripCommentSpansInHtml(rawHtml: string): string {
  const openRe = /<span\b([^>]*\bdata-wo-comment(?:\b|=)[^>]*)>/i;
  let current = rawHtml;
  let cursor = 0;
  while (cursor < current.length) {
    const rest = current.slice(cursor);
    const openMatch = openRe.exec(rest);
    if (!openMatch) break;
    const spanStart = cursor + openMatch.index;
    const contentStart = spanStart + openMatch[0].length;
    const closed = findMatchingClosingSpanEnd(current, contentStart);
    if (!closed) break;
    const innerHtml = current.slice(contentStart, closed.innerEnd);
    const replacement = isPureCommentBadgeHtmlSpan(openMatch[1] ?? "", innerHtml)
      ? ""
      : unwrapOrStripCommentSpansInHtml(innerHtml);
    current = current.slice(0, spanStart) + replacement + current.slice(closed.closeEnd);
    cursor = spanStart + replacement.length;
  }
  return current;
}

export function filterDocumentHtmlForView(rawHtml: string, options: ReviewFilterOptions): string {
  let result = rawHtml;
  if (options.displayMode === "original") {
    result = result.replace(/<ins\b[^>]*>[\s\S]*?<\/ins>/gi, "");
    result = result.replace(/<del\b[^>]*>([\s\S]*?)<\/del>/gi, "$1");
    return unwrapOrStripCommentSpansInHtml(result);
  }
  if (options.displayMode === "no_markup") {
    result = result.replace(/<del\b[^>]*>[\s\S]*?<\/del>/gi, "");
    result = result.replace(/<ins\b[^>]*>([\s\S]*?)<\/ins>/gi, "$1");
    return unwrapOrStripCommentSpansInHtml(result);
  }
  if (options.selectedReviewers && options.selectedReviewers.length > 0) {
    const defaultReviewer = getDefaultReviewer();
    const selected = new Set(options.selectedReviewers);
    result = result.replace(/<ins\b([^>]*)>([\s\S]*?)<\/ins>/gi, (match, attrs: string, content: string) => {
      const authorMatch = attrs.match(/data-rev-author="([^"]*)"/i);
      const author = authorMatch ? authorMatch[1].trim() : defaultReviewer;
      return selected.has(author) ? match : content;
    });
    result = result.replace(/<del\b([^>]*)>([\s\S]*?)<\/del>/gi, (match, attrs: string) => {
      const authorMatch = attrs.match(/data-rev-author="([^"]*)"/i);
      const author = authorMatch ? authorMatch[1].trim() : defaultReviewer;
      return selected.has(author) ? match : "";
    });
  }
  return result;
}

function finalizeFilteredDomAfterRevisionChange(pageEl: HTMLElement, touchedParents: ReadonlySet<HTMLElement>): void {
  const blockSelector = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, th";
  const blockTagRe = /^(p|h[1-6]|li|blockquote|pre|td|th)$/i;
  pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del").forEach((shell) => {
    if ((shell.textContent ?? "") === "" && shell.querySelectorAll("img, br, svg").length === 0) shell.remove();
  });
  for (const parentEl of touchedParents) {
    if (typeof parentEl.normalize === "function") parentEl.normalize();
    const blockEl = (typeof parentEl.closest === "function" ? parentEl.closest<HTMLElement>(blockSelector) : null) ?? parentEl;
    if (typeof blockEl.normalize === "function") blockEl.normalize();
    const isBlock = typeof blockEl.matches === "function"
      ? blockEl.matches(blockSelector)
      : blockTagRe.test(blockEl.tagName ?? "");
    const hasMedia = typeof blockEl.querySelectorAll === "function"
      ? blockEl.querySelectorAll("br, img, hr, table, svg, input").length > 0
      : false;
    if (blockEl !== pageEl && isBlock && (blockEl.textContent ?? "") === "" && !hasMedia) {
      blockEl.appendChild(document.createElement("br"));
    }
  }
  if (typeof pageEl.normalize === "function") pageEl.normalize();
}

export function acceptReviewerRevisions(pageEl: HTMLElement, targetAuthor: string): { acceptedCount: number } {
  const defaultReviewer = getDefaultReviewer();
  const touchedParents = new Set<HTMLElement>();
  let acceptedCount = 0;
  const insList = pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins");
  for (const ins of insList) {
    const author = (ins.getAttribute("data-rev-author") || defaultReviewer).trim();
    if (author === targetAuthor && ins.parentNode) {
      if (ins.parentElement) touchedParents.add(ins.parentElement);
      while (ins.firstChild) ins.parentNode.insertBefore(ins.firstChild, ins);
      ins.remove();
      acceptedCount++;
    }
  }
  const delList = pageEl.querySelectorAll<HTMLElement>("del.wo-rev-del");
  for (const del of delList) {
    const author = (del.getAttribute("data-rev-author") || defaultReviewer).trim();
    if (author === targetAuthor) {
      if (del.parentElement) touchedParents.add(del.parentElement);
      del.remove();
      acceptedCount++;
    }
  }
  finalizeFilteredDomAfterRevisionChange(pageEl, touchedParents);
  return { acceptedCount };
}

export function rejectReviewerRevisions(pageEl: HTMLElement, targetAuthor: string): { rejectedCount: number } {
  const defaultReviewer = getDefaultReviewer();
  const touchedParents = new Set<HTMLElement>();
  let rejectedCount = 0;
  const insList = pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins");
  for (const ins of insList) {
    const author = (ins.getAttribute("data-rev-author") || defaultReviewer).trim();
    if (author === targetAuthor) {
      if (ins.parentElement) touchedParents.add(ins.parentElement);
      ins.remove();
      rejectedCount++;
    }
  }
  const delList = pageEl.querySelectorAll<HTMLElement>("del.wo-rev-del");
  for (const del of delList) {
    const author = (del.getAttribute("data-rev-author") || defaultReviewer).trim();
    if (author === targetAuthor && del.parentNode) {
      if (del.parentElement) touchedParents.add(del.parentElement);
      while (del.firstChild) del.parentNode.insertBefore(del.firstChild, del);
      del.remove();
      rejectedCount++;
    }
  }
  finalizeFilteredDomAfterRevisionChange(pageEl, touchedParents);
  return { rejectedCount };
}
