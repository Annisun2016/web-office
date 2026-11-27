import { isEnglishLocale } from "../i18n";
import { getActiveRevisionAuthorName } from "./WriterReviewConfigStore";

const REVISION_BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, th";

function formatIsoUtc(nowDate: Date): string {
  return nowDate.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isSameAuthorIns(insEl: HTMLElement): boolean {
  const activeAuthor = getActiveRevisionAuthorName().trim();
  const insAuthor = (insEl.dataset.revAuthor || activeAuthor).trim();
  return insAuthor === activeAuthor;
}

function createEmptyTrackedDelShell(): HTMLElement {
  const nowDate = new Date();
  const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
  const delEl = document.createElement("del");
  delEl.className = "wo-rev-del";
  delEl.dataset.revId = `rev-${nowDate.getTime()}-${Math.random().toString(36).slice(2, 6)}`;
  delEl.dataset.revAuthor = getActiveRevisionAuthorName();
  delEl.dataset.revDate = formatIsoUtc(nowDate);
  delEl.dataset.revTime = nowDate.toLocaleTimeString(localeTag, { hour: "2-digit", minute: "2-digit" });
  return delEl;
}

function hasMeaningfulPayload(rootNode: ParentNode): boolean {
  if ((rootNode.textContent ?? "").length > 0) return true;
  if (typeof (rootNode as Element).querySelector === "function") {
    return Boolean((rootNode as Element).querySelector("[data-wo-equation], img, svg, math, table, hr"));
  }
  return false;
}

function appendWrappedDeletedSubtree(sourceFrag: DocumentFragment, outFrag: DocumentFragment): void {
  let pendingDel: HTMLElement | null = null;
  const flushPending = (): void => {
    if (pendingDel && hasMeaningfulPayload(pendingDel)) {
      outFrag.appendChild(pendingDel);
    }
    pendingDel = null;
  };
  for (const childNode of Array.from(sourceFrag.childNodes)) {
    if (childNode.nodeType === Node.ELEMENT_NODE) {
      const childEl = childNode as HTMLElement;
      const lowerTag = childEl.tagName.toLowerCase();
      if (lowerTag === "ins" && childEl.classList.contains("wo-rev-ins") && isSameAuthorIns(childEl)) {
        continue;
      }
      if (lowerTag === "del" && childEl.classList.contains("wo-rev-del")) {
        flushPending();
        outFrag.appendChild(childEl);
        continue;
      }
      const processedInner = processExtractedFragment(childEl);
      if (!processedInner) continue;
      if (!pendingDel) pendingDel = createEmptyTrackedDelShell();
      pendingDel.appendChild(processedInner);
      continue;
    }
    if ((childNode.textContent ?? "").length === 0) continue;
    if (!pendingDel) pendingDel = createEmptyTrackedDelShell();
    pendingDel.appendChild(childNode);
  }
  flushPending();
}

function processExtractedFragment(hostEl: HTMLElement): HTMLElement | DocumentFragment | null {
  if (hostEl.hasAttribute("data-wo-equation") || hostEl.tagName.toLowerCase() === "img") {
    return hostEl;
  }
  const innerIn = document.createDocumentFragment();
  while (hostEl.firstChild) innerIn.appendChild(hostEl.firstChild);
  const innerOut = document.createDocumentFragment();
  let plainRunFrag = document.createDocumentFragment();
  const flushPlainRun = (): void => {
    if (!hasMeaningfulPayload(plainRunFrag)) return;
    const shellClone = hostEl.cloneNode(false) as HTMLElement;
    shellClone.appendChild(plainRunFrag);
    innerOut.appendChild(shellClone);
    plainRunFrag = document.createDocumentFragment();
  };
  for (const subChild of Array.from(innerIn.childNodes)) {
    if (subChild.nodeType === Node.ELEMENT_NODE) {
      const subEl = subChild as HTMLElement;
      const subTag = subEl.tagName.toLowerCase();
      if (subTag === "ins" && subEl.classList.contains("wo-rev-ins") && isSameAuthorIns(subEl)) {
        continue;
      }
      if (subTag === "del" && subEl.classList.contains("wo-rev-del")) {
        flushPlainRun();
        innerOut.appendChild(subEl);
        continue;
      }
    }
    plainRunFrag.appendChild(subChild);
  }
  flushPlainRun();
  return innerOut.childNodes.length > 0 ? innerOut : null;
}

function insertProcessedFragmentAtRange(range: Range, outFrag: DocumentFragment, pageEl: HTMLElement): Node | null {
  const firstInserted = outFrag.firstChild;
  if (!firstInserted) return null;
  const startHost = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;
  const enclosingIns = startHost?.closest<HTMLElement>("ins.wo-rev-ins") ?? null;
  if (enclosingIns && pageEl.contains(enclosingIns) && enclosingIns.parentNode) {
    const tailRange = document.createRange();
    tailRange.setStart(range.startContainer, range.startOffset);
    tailRange.setEnd(enclosingIns, enclosingIns.childNodes.length);
    const tailFrag = tailRange.extractContents();
    let refSibling: Node | null = enclosingIns.nextSibling;
    if (hasMeaningfulPayload(tailFrag)) {
      const tailIns = enclosingIns.cloneNode(false) as HTMLElement;
      tailIns.dataset.revId = `rev-${Date.now()}-tail`;
      tailIns.appendChild(tailFrag);
      enclosingIns.parentNode.insertBefore(tailIns, refSibling);
      refSibling = tailIns;
    }
    enclosingIns.parentNode.insertBefore(outFrag, refSibling);
    if (!hasMeaningfulPayload(enclosingIns)) enclosingIns.remove();
    return firstInserted;
  }
  range.insertNode(outFrag);
  return firstInserted;
}

function cleanupEmptyInlineAfterTrackedDelete(scopeBlock: HTMLElement, pageEl: HTMLElement): void {
  scopeBlock.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del, b, strong, i, em, u, s, span").forEach((elItem) => {
    if (elItem.hasAttribute("data-wo-equation") || elItem.hasAttribute("data-wo-bookmark")) return;
    if (!hasMeaningfulPayload(elItem) && elItem.querySelectorAll("br").length === 0) {
      elItem.remove();
    }
  });
  if (scopeBlock !== pageEl && !hasMeaningfulPayload(scopeBlock) && scopeBlock.querySelectorAll("br").length === 0) {
    scopeBlock.appendChild(document.createElement("br"));
  }
}

function tryHandleEnclosedDelOrInsRange(
  range: Range,
  sel: Selection,
  pageEl: HTMLElement,
  ancestorEl: HTMLElement | null,
  scopeBlock: HTMLElement
): boolean {
  const hostDel = ancestorEl?.closest<HTMLElement>("del.wo-rev-del") ?? null;
  if (hostDel && pageEl.contains(hostDel)) {
    range.setStartBefore(hostDel);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }
  const hostIns = ancestorEl?.closest<HTMLElement>("ins.wo-rev-ins") ?? null;
  if (hostIns && pageEl.contains(hostIns) && isSameAuthorIns(hostIns)) {
    range.deleteContents();
    if (!hasMeaningfulPayload(hostIns)) {
      range.setStartBefore(hostIns);
      range.collapse(true);
      hostIns.remove();
    }
    cleanupEmptyInlineAfterTrackedDelete(scopeBlock, pageEl);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }
  return false;
}

export function executeTrackedRangeDeletion(range: Range, sel: Selection, pageEl: HTMLElement): boolean {
  if (range.collapsed) return false;
  const ancestorEl = range.commonAncestorContainer instanceof HTMLElement
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentElement;
  const scopeBlock = ancestorEl?.closest<HTMLElement>(REVISION_BLOCK_SELECTOR) ?? pageEl;
  if (tryHandleEnclosedDelOrInsRange(range, sel, pageEl, ancestorEl, scopeBlock)) return true;
  const extracted = range.extractContents();
  if (!hasMeaningfulPayload(extracted)) {
    cleanupEmptyInlineAfterTrackedDelete(scopeBlock, pageEl);
    return true;
  }
  const outFrag = document.createDocumentFragment();
  appendWrappedDeletedSubtree(extracted, outFrag);
  const firstInserted = insertProcessedFragmentAtRange(range, outFrag, pageEl);
  if (firstInserted && firstInserted.parentNode) {
    range.setStartBefore(firstInserted);
    range.collapse(true);
  }
  cleanupEmptyInlineAfterTrackedDelete(scopeBlock, pageEl);
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

export function deduplicateCrossBlockComments(commentNodes: readonly HTMLElement[]): HTMLElement[] {
  const seenSpanIds = new Set<string>();
  const uniqueNodes: HTMLElement[] = [];
  for (const cmNode of commentNodes) {
    const spanId = cmNode.getAttribute("data-wo-comment-span-id") || "";
    if (spanId) {
      if (seenSpanIds.has(spanId)) continue;
      seenSpanIds.add(spanId);
    }
    uniqueNodes.push(cmNode);
  }
  return uniqueNodes;
}
