const DOM_ELEMENT_NODE = 1;
const DOM_TEXT_NODE = 3;

const MERGEABLE_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "DIV", "BLOCKQUOTE", "PRE"]);
const TABLE_PROTECTED_TAGS = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH"]);
const REMOVABLE_INLINE_TAGS = new Set(["B", "STRONG", "I", "EM", "U", "S", "STRIKE", "SPAN", "FONT", "MARK", "SUB", "SUP"]);
const INLINE_VOID_CONTENT_TAGS = new Set(["IMG", "BR", "HR"]);

function isProtectedSemanticInline(el: HTMLElement): boolean {
  const getAttr = (name: string): string | null =>
    typeof el.getAttribute === "function" ? el.getAttribute(name) : null;
  return Boolean(
    getAttr("data-wo-bookmark") ||
    getAttr("data-wo-perm-start") ||
    getAttr("data-wo-perm-end") ||
    getAttr("data-wo-equation") ||
    getAttr("data-wo-footnote-ref") ||
    getAttr("data-wo-endnote-ref") ||
    getAttr("data-wo-comment")
  );
}

export function findEnclosingMergeableBlock(startNode: Node | null, boundaryRoot: Node): HTMLElement | null {
  if (!startNode) return null;
  let cur: Node | null = startNode.nodeType === DOM_ELEMENT_NODE ? startNode : startNode.parentNode;
  while (cur && cur !== boundaryRoot) {
    if (cur.nodeType === DOM_ELEMENT_NODE) {
      const el = cur as HTMLElement;
      const upperTag = (el.tagName ?? "").toUpperCase();
      if (TABLE_PROTECTED_TAGS.has(upperTag)) return null;
      if (el.id === "wo-writer-active-page") return null;
      if (MERGEABLE_BLOCK_TAGS.has(upperTag)) return el;
    }
    cur = cur.parentNode;
  }
  return null;
}

export function removeIntermediateNodesBetweenAnchors(
  commonRoot: Node,
  firstNode: Text,
  lastNode: Text
): HTMLElement[] {
  if (firstNode === lastNode) return [];
  const cursorState: { phase: "before" | "between" | "after" } = { phase: "before" };
  const toRemove: Node[] = [];
  const touchedParents: HTMLElement[] = [];

  const walk = (cur: Node): boolean => {
    if (cursorState.phase === "after") return true;
    if (cur === firstNode) {
      cursorState.phase = "between";
      return false;
    }
    if (cur === lastNode) {
      cursorState.phase = "after";
      return true;
    }
    if (cursorState.phase === "between" && cur.nodeType === DOM_ELEMENT_NODE) {
      const el = cur as HTMLElement;
      const tag = (el.tagName ?? "").toUpperCase();
      if (INLINE_VOID_CONTENT_TAGS.has(tag) && !el.contains?.(lastNode)) {
        if (el.parentElement) touchedParents.push(el.parentElement);
        toRemove.push(el);
        return false;
      }
    }
    for (const child of Array.from(cur.childNodes ?? [])) {
      if (walk(child)) return true;
    }
    return false;
  };

  walk(commonRoot);
  for (const deadNode of toRemove) {
    deadNode.parentNode?.removeChild(deadNode);
  }
  return touchedParents;
}

export function pruneEmptyInlineAncestors(leafParent: Node | null, stopBlock: Node | null): void {
  let cur: Node | null = leafParent;
  while (cur && cur !== stopBlock && cur.nodeType === DOM_ELEMENT_NODE) {
    const el = cur as HTMLElement;
    const nextParent = el.parentNode;
    const upperTag = (el.tagName ?? "").toUpperCase();
    if (!REMOVABLE_INLINE_TAGS.has(upperTag) || isProtectedSemanticInline(el)) break;
    const hasMeaningfulChild = Array.from(el.childNodes ?? []).some((child) => {
      if (child.nodeType === DOM_TEXT_NODE) return ((child as Text).data ?? child.nodeValue ?? "").length > 0;
      return child.nodeType === DOM_ELEMENT_NODE;
    });
    if (hasMeaningfulChild) break;
    el.remove();
    cur = nextParent;
  }
}

function isBlockEffectivelyEmpty(blockEl: HTMLElement): boolean {
  const children = Array.from(blockEl.childNodes ?? []);
  return children.every((child) => {
    if (child.nodeType === DOM_TEXT_NODE) return ((child as Text).data ?? child.nodeValue ?? "") === "";
    if (child.nodeType === DOM_ELEMENT_NODE) {
      const tag = ((child as HTMLElement).tagName ?? "").toUpperCase();
      return tag === "BR";
    }
    return true;
  });
}

export function mergeCrossBlockRangeRemainder(
  commonRoot: Node,
  firstAnchorOrBlock: Node | null,
  lastAnchorOrBlock: Node | null
): void {
  if (!firstAnchorOrBlock || !lastAnchorOrBlock) return;
  const startBlock = findEnclosingMergeableBlock(firstAnchorOrBlock, commonRoot);
  const endBlock = findEnclosingMergeableBlock(lastAnchorOrBlock, commonRoot);
  if (!startBlock || !endBlock || startBlock === endBlock) return;
  if (!startBlock.parentNode || startBlock.parentNode !== endBlock.parentNode) return;

  let cursorSib = startBlock.nextSibling;
  while (cursorSib && cursorSib !== endBlock) {
    const nextSib = cursorSib.nextSibling;
    if (cursorSib.nodeType === DOM_ELEMENT_NODE && isBlockEffectivelyEmpty(cursorSib as HTMLElement)) {
      cursorSib.parentNode?.removeChild(cursorSib);
    }
    cursorSib = nextSib;
  }

  const startHasContent = !isBlockEffectivelyEmpty(startBlock);
  if (startHasContent) {
    for (const child of Array.from(startBlock.childNodes ?? [])) {
      if (child.nodeType === DOM_ELEMENT_NODE && ((child as HTMLElement).tagName ?? "").toUpperCase() === "BR") {
        const isTrailingPlaceholder = child === startBlock.lastChild;
        if (isTrailingPlaceholder) child.parentNode?.removeChild(child);
      }
    }
  }

  const movingChildren = Array.from(endBlock.childNodes ?? []);
  for (const child of movingChildren) {
    if (startHasContent && child.nodeType === DOM_ELEMENT_NODE && ((child as HTMLElement).tagName ?? "").toUpperCase() === "BR" && movingChildren.length === 1) {
      continue;
    }
    startBlock.appendChild(child);
  }
  endBlock.remove();
  if (startBlock.childNodes.length === 0) {
    startBlock.appendChild(document.createElement("br"));
  }
}
