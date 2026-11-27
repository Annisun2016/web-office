import { t } from "../i18n";

export interface OutlineNode {
  id: string;
  title: string;
  level: number;
  headingElement: HTMLElement;
  sectionNodes: HTMLElement[];
  children: OutlineNode[];
  isCollapsed?: boolean;
}

export interface OutlineReorderResult {
  success: boolean;
  sourceHeadingId: string;
  targetHeadingId: string;
  position: "before" | "after";
  movedNodeCount: number;
}

const OUTLINE_PANE_ID = "wo-writer-interactive-outline-pane";

export function getHeadingLevel(el: HTMLElement): number {
  const tagName = el.tagName.toLowerCase();
  const match = tagName.match(/^h([1-6])$/);
  if (match) return parseInt(match[1], 10);
  const dataLvl = el.getAttribute("data-outline-level") || el.getAttribute("data-heading-level");
  if (dataLvl) {
    const parsed = parseInt(dataLvl, 10);
    if (parsed >= 1 && parsed <= 6) return parsed;
  }
  return 0;
}

export function extractHeadingTitle(el: HTMLElement): string {
  const text = (el.innerText || el.textContent || "").trim();
  return text.length > 0 ? text : t("writer.miscUi.untitledHeading");
}

export function collectOutlineNodes(container: HTMLElement): OutlineNode[] {
  const allElements = Array.from(container.children) as HTMLElement[];
  const headingIndices: Array<{ index: number; el: HTMLElement; level: number }> = [];

  for (let i = 0; i < allElements.length; i++) {
    const lvl = getHeadingLevel(allElements[i]);
    if (lvl > 0) {
      headingIndices.push({ index: i, el: allElements[i], level: lvl });
    }
  }

  const nodes: OutlineNode[] = [];
  for (let k = 0; k < headingIndices.length; k++) {
    const cur = headingIndices[k];
    let nextBoundaryIndex = allElements.length;
    for (let j = k + 1; j < headingIndices.length; j++) {
      if (headingIndices[j].level <= cur.level) {
        nextBoundaryIndex = headingIndices[j].index;
        break;
      }
    }
    const sectionNodes = allElements.slice(cur.index, nextBoundaryIndex);
    const id = cur.el.id || `wo-heading-${k + 1}`;
    if (!cur.el.id) cur.el.id = id;

    nodes.push({
      id,
      title: extractHeadingTitle(cur.el),
      level: cur.level,
      headingElement: cur.el,
      sectionNodes,
      children: [],
      isCollapsed: false
    });
  }

  return buildOutlineHierarchy(nodes);
}

function buildOutlineHierarchy(flatNodes: OutlineNode[]): OutlineNode[] {
  const rootTree: OutlineNode[] = [];
  const stack: OutlineNode[] = [];

  for (const node of flatNodes) {
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      rootTree.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }
  return rootTree;
}

export function isDescendantSection(sourceNode: OutlineNode, targetNode: OutlineNode): boolean {
  if (sourceNode.id === targetNode.id) return true;
  for (const child of sourceNode.children) {
    if (isDescendantSection(child, targetNode)) return true;
  }
  return false;
}

export function reorderDocumentSection(
  sourceNode: OutlineNode,
  targetNode: OutlineNode,
  position: "before" | "after"
): OutlineReorderResult {
  if (sourceNode.id === targetNode.id || isDescendantSection(sourceNode, targetNode)) {
    return { success: false, sourceHeadingId: sourceNode.id, targetHeadingId: targetNode.id, position, movedNodeCount: 0 };
  }

  const parent = targetNode.headingElement.parentNode;
  if (!parent) {
    return { success: false, sourceHeadingId: sourceNode.id, targetHeadingId: targetNode.id, position, movedNodeCount: 0 };
  }

  const targetAnchor = position === "before"
    ? targetNode.headingElement
    : targetNode.sectionNodes[targetNode.sectionNodes.length - 1].nextSibling;

  const nodesToMove = [...sourceNode.sectionNodes];
  for (const el of nodesToMove) {
    parent.insertBefore(el, targetAnchor);
  }

  return {
    success: true,
    sourceHeadingId: sourceNode.id,
    targetHeadingId: targetNode.id,
    position,
    movedNodeCount: nodesToMove.length
  };
}

export function promoteHeadingLevel(headingEl: HTMLElement): number {
  const curLevel = getHeadingLevel(headingEl);
  if (curLevel <= 1) return curLevel;
  const targetTag = `h${curLevel - 1}`;
  return replaceHeadingTag(headingEl, targetTag, curLevel - 1);
}

export function demoteHeadingLevel(headingEl: HTMLElement): number {
  const curLevel = getHeadingLevel(headingEl);
  if (curLevel >= 6) return curLevel;
  const targetTag = `h${curLevel + 1}`;
  return replaceHeadingTag(headingEl, targetTag, curLevel + 1);
}

function replaceHeadingTag(el: HTMLElement, newTagName: string, newLevel: number): number {
  const parent = el.parentNode;
  if (!parent) return newLevel;
  const nextEl = document.createElement(newTagName);
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    nextEl.setAttribute(attr.name, attr.value);
  }
  while (el.firstChild) {
    nextEl.appendChild(el.firstChild);
  }
  parent.replaceChild(nextEl, el);
  return newLevel;
}

export function renderOutlineTreeHtml(nodes: readonly OutlineNode[], depth = 0): string {
  if (nodes.length === 0) return "";
  const items = nodes.map((n) => {
    const indentPx = depth * 14 + 8;
    const hasKids = n.children.length > 0;
    const arrow = hasKids ? (n.isCollapsed ? "▶ " : "▼ ") : "• ";
    const childHtml = !n.isCollapsed && hasKids ? renderOutlineTreeHtml(n.children, depth + 1) : "";
    return (
      `<div class="wo-outline-item" data-heading-id="${n.id}" data-level="${n.level}" draggable="true" ` +
      `style="padding:4px 8px 4px ${indentPx}px;cursor:grab;font-size:12px;display:flex;flex-direction:column;">` +
      `  <div class="wo-outline-row" style="display:flex;align-items:center;gap:6px;">` +
      `    <span class="wo-outline-toggle" style="user-select:none;color:#64748b;">${arrow}</span>` +
      `    <span class="wo-outline-label" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(n.title)}</span>` +
      `  </div>` +
      `  ${childHtml}` +
      `</div>`
    );
  });
  return items.join("");
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function toggleInteractiveOutlinePane(
  pageEl: HTMLElement,
  onCommitMutation?: () => void
): HTMLElement | null {
  const existing = document.getElementById(OUTLINE_PANE_ID);
  if (existing) {
    existing.remove();
    return null;
  }

  const workspace = pageEl.closest(".wo-workspace-main") || pageEl.parentElement;
  if (!workspace) return null;

  const pane = document.createElement("aside");
  pane.id = OUTLINE_PANE_ID;
  pane.className = "wo-writer-outline-nav-pane";
  pane.style.cssText = "width:240px;background:#f8fafc;border-right:1px solid #e2e8f0;display:flex;flex-direction:column;height:100%;overflow-y:auto;z-index:20;";

  const header = document.createElement("div");
  header.style.cssText = "padding:10px 12px;font-weight:700;font-size:13px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;";
  header.innerHTML = `<span>${t("writer.miscUi.outlineNavTitle")}</span><button type="button" class="wo-pane-close" style="border:none;background:none;cursor:pointer;font-size:14px;">✕</button>`;
  pane.appendChild(header);

  const treeBox = document.createElement("div");
  treeBox.className = "wo-outline-tree-box";
  pane.appendChild(treeBox);

  const refreshTree = (): void => {
    const outline = collectOutlineNodes(pageEl);
    treeBox.innerHTML = renderOutlineTreeHtml(outline);
    bindOutlineInteractions(pane, pageEl, outline, () => {
      refreshTree();
      onCommitMutation?.();
    });
  };

  header.querySelector(".wo-pane-close")?.addEventListener("click", () => pane.remove());
  refreshTree();
  workspace.prepend(pane);
  return pane;
}

function bindOutlineInteractions(
  pane: HTMLElement,
  pageEl: HTMLElement,
  flatNodes: OutlineNode[],
  onMutated: () => void
): void {
  const itemEls = pane.querySelectorAll<HTMLElement>(".wo-outline-item");
  let draggedId: string | null = null;

  itemEls.forEach((el) => {
    el.addEventListener("dragstart", (e) => {
      draggedId = el.getAttribute("data-heading-id");
      if (e.dataTransfer) {
        e.dataTransfer.setData("text/plain", draggedId || "");
        e.dataTransfer.effectAllowed = "move";
      }
    });

    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      el.style.borderTop = "2px solid #3b82f6";
    });

    el.addEventListener("dragleave", () => {
      el.style.borderTop = "";
    });

    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.style.borderTop = "";
      const targetId = el.getAttribute("data-heading-id");
      if (!draggedId || !targetId || draggedId === targetId) return;

      const flat = flattenOutlineNodes(flatNodes);
      const srcNode = flat.find((n) => n.id === draggedId);
      const tgtNode = flat.find((n) => n.id === targetId);
      if (srcNode && tgtNode) {
        reorderDocumentSection(srcNode, tgtNode, "before");
        onMutated();
      }
    });

    el.querySelector(".wo-outline-row")?.addEventListener("click", () => {
      const headingId = el.getAttribute("data-heading-id");
      const targetEl = pageEl.querySelector(`#${headingId}`);
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

export function flattenOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  const res: OutlineNode[] = [];
  const recur = (list: readonly OutlineNode[]): void => {
    for (const item of list) {
      res.push(item);
      if (item.children.length > 0) recur(item.children);
    }
  };
  recur(nodes);
  return res;
}
