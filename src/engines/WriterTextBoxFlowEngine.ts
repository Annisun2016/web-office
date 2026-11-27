/**
 * 链接文本框跨容器文字流转引擎 (Linked Text Box Auto-Flow Engine)
 * 管理 Word / Writer 中文本框链接 (Story Threading)、溢出向后级联与回吸平衡。
 */

export interface TextBoxFlowOptions {
  maxForwardSteps?: number;
}

const DEFAULT_MAX_STEPS = 50;

function resolveDocumentRoot(root?: HTMLElement | Document): Document | null {
  if (root) {
    return "ownerDocument" in root && root.ownerDocument ? root.ownerDocument : (root as Document);
  }
  if (typeof document !== "undefined") {
    return document;
  }
  return null;
}

export function findTextBoxById(id: string, root?: HTMLElement | Document): HTMLElement | null {
  if (!id) return null;
  if (root && "querySelector" in root) {
    return root.querySelector<HTMLElement>(`[data-wo-tb-id="${id}"]`);
  }
  const docRoot = resolveDocumentRoot(root);
  if (docRoot && "querySelector" in docRoot) {
    return docRoot.querySelector<HTMLElement>(`[data-wo-tb-id="${id}"]`);
  }
  return null;
}

export function linkTextBoxes(firstBox: HTMLElement, secondBox: HTMLElement): void {
  if (!firstBox.dataset.woTbId) {
    firstBox.dataset.woTbId = `tb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  }
  if (!secondBox.dataset.woTbId) {
    secondBox.dataset.woTbId = `tb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  }
  firstBox.dataset.woTbNext = secondBox.dataset.woTbId;
  secondBox.dataset.woTbPrev = firstBox.dataset.woTbId;
}

export function unlinkTextBox(targetBox: HTMLElement, root?: HTMLElement | Document): void {
  const prevId = targetBox.dataset.woTbPrev;
  const nextId = targetBox.dataset.woTbNext;
  if (prevId) {
    const prevBox = findTextBoxById(prevId, root);
    if (prevBox) delete prevBox.dataset.woTbNext;
    delete targetBox.dataset.woTbPrev;
  }
  if (nextId) {
    const nextBox = findTextBoxById(nextId, root);
    if (nextBox) delete nextBox.dataset.woTbPrev;
    delete targetBox.dataset.woTbNext;
  }
}

export function getLinkedTextBoxChain(startBox: HTMLElement, root?: HTMLElement | Document): HTMLElement[] {
  let headBox = startBox;
  const visitedPrev = new Set<string>();
  while (headBox.dataset.woTbPrev) {
    const prevId = headBox.dataset.woTbPrev;
    if (visitedPrev.has(prevId)) break;
    visitedPrev.add(prevId);
    const prevBox = findTextBoxById(prevId, root);
    if (!prevBox) break;
    headBox = prevBox;
  }

  const chain: HTMLElement[] = [headBox];
  const visitedNext = new Set<string>();
  let currentBox = headBox;
  while (currentBox.dataset.woTbNext) {
    const nextId = currentBox.dataset.woTbNext;
    if (visitedNext.has(nextId)) break;
    visitedNext.add(nextId);
    const nextBox = findTextBoxById(nextId, root);
    if (!nextBox) break;
    chain.push(nextBox);
    currentBox = nextBox;
  }
  return chain;
}

export function isTextBoxOverflowing(box: HTMLElement): boolean {
  if (box.dataset.woSimulatedOverflow === "true") return true;
  if (box.dataset.woSimulatedOverflow === "false") return false;

  const maxChars = parseInt(box.dataset.woMaxChars ?? "0", 10);
  if (maxChars > 0 && (box.textContent ?? "").length > maxChars) {
    return true;
  }

  const maxChildren = parseInt(box.dataset.woMaxChildren ?? "0", 10);
  if (maxChildren > 0 && box.children.length > maxChildren) {
    return true;
  }

  if (typeof box.clientHeight === "number" && typeof box.scrollHeight === "number") {
    if (box.clientHeight > 0 && box.scrollHeight > box.clientHeight + 1) {
      return true;
    }
  }
  return false;
}

export function flowTextForward(sourceBox: HTMLElement, nextBox: HTMLElement): boolean {
  let movedAny = false;
  while (isTextBoxOverflowing(sourceBox) && sourceBox.lastChild) {
    const overflowNode = sourceBox.lastChild;
    if (nextBox.firstChild) {
      nextBox.insertBefore(overflowNode, nextBox.firstChild);
    } else {
      nextBox.appendChild(overflowNode);
    }
    movedAny = true;
  }
  return movedAny;
}

export function pullTextBackward(sourceBox: HTMLElement, nextBox: HTMLElement): boolean {
  let pulledAny = false;
  while (!isTextBoxOverflowing(sourceBox) && nextBox.firstChild) {
    const candidateNode = nextBox.firstChild;
    sourceBox.appendChild(candidateNode);
    if (isTextBoxOverflowing(sourceBox)) {
      if (nextBox.firstChild) {
        nextBox.insertBefore(candidateNode, nextBox.firstChild);
      } else {
        nextBox.appendChild(candidateNode);
      }
      break;
    }
    pulledAny = true;
  }
  return pulledAny;
}

export function synchronizeTextBoxChain(
  anyBoxInChain: HTMLElement,
  root?: HTMLElement | Document,
  options?: TextBoxFlowOptions
): boolean {
  const chain = getLinkedTextBoxChain(anyBoxInChain, root);
  if (chain.length <= 1) return false;

  const maxSteps = options?.maxForwardSteps ?? DEFAULT_MAX_STEPS;
  let totalChanged = false;
  let stepIndex = 0;

  while (stepIndex < maxSteps) {
    let stepChanged = false;
    for (let index = 0; index < chain.length - 1; index += 1) {
      const sourceBox = chain[index];
      const nextBox = chain[index + 1];
      if (isTextBoxOverflowing(sourceBox)) {
        const moved = flowTextForward(sourceBox, nextBox);
        if (moved) stepChanged = true;
      } else {
        const pulled = pullTextBackward(sourceBox, nextBox);
        if (pulled) stepChanged = true;
      }
    }
    if (!stepChanged) break;
    totalChanged = true;
    stepIndex += 1;
  }
  return totalChanged;
}
