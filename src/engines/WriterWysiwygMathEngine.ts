import {
  parseLatexToOmmlAst,
  serializeOmmlAstToLatex,
  serializeOmmlAstToXml,
  type OmmlAtomNode
} from "./WoOmmlAtomEngine";

export type MathSlotType = "run" | "num" | "den" | "base" | "deg" | "sup" | "sub" | "inner";

export interface MathSlotMeta {
  slotType: MathSlotType;
  path: string;
  isEmpty: boolean;
}

const PLACEHOLDER_GLYPH = "□";

export function renderWysiwygSlot(
  innerHtml: string,
  slotType: MathSlotType,
  path: string,
  extraCss = ""
): string {
  const isEmpty = !innerHtml || innerHtml.trim() === "" || innerHtml.trim() === PLACEHOLDER_GLYPH;
  const content = isEmpty ? `<span class="wo-math-empty-ph" style="color:#94a3b8;user-select:none;">${PLACEHOLDER_GLYPH}</span>` : innerHtml;
  return (
    `<span class="wo-math-slot wo-slot-${slotType}" data-math-slot="${slotType}" data-math-path="${path}" ` +
    `contenteditable="true" spellcheck="false" style="display:inline-block;min-width:12px;outline:none;border-radius:2px;padding:1px 2px;${extraCss}">` +
    content +
    `</span>`
  );
}

function renderScriptMathAtom(node: OmmlAtomNode, path: string): string | null {
  if (node.kind === "OMathSSup") {
    const baseSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.base, `${path}.base`), "base", `${path}.base`);
    const supSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.sup, `${path}.sup`), "sup", `${path}.sup`, "font-size:0.7em;vertical-align:super;");
    return `<span data-komath="sSup" class="wo-math-sup">${baseSlot}${supSlot}</span>`;
  }
  if (node.kind === "OMathSSub") {
    const baseSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.base, `${path}.base`), "base", `${path}.base`);
    const subSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.sub, `${path}.sub`), "sub", `${path}.sub`, "font-size:0.7em;vertical-align:sub;");
    return `<span data-komath="sSub" class="wo-math-sub">${baseSlot}${subSlot}</span>`;
  }
  if (node.kind === "OMathSSubSup") {
    const baseSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.base, `${path}.base`), "base", `${path}.base`);
    const supSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.sup, `${path}.sup`), "sup", `${path}.sup`, "font-size:0.7em;vertical-align:super;");
    const subSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.sub, `${path}.sub`), "sub", `${path}.sub`, "font-size:0.7em;vertical-align:sub;");
    return `<span data-komath="sSubSup" class="wo-math-subsup">${baseSlot}${supSlot}${subSlot}</span>`;
  }
  return null;
}

export function renderOmmlAstToWysiwygHtml(node: OmmlAtomNode, path = "0"): string {
  if (node.kind === "OMathBox") {
    return node.children.map((child, idx) => renderOmmlAstToWysiwygHtml(child, `${path}.${idx}`)).join("");
  }
  if (node.kind === "OMathRun") return renderWysiwygSlot(escapeXml(node.text), "run", `${path}.r`);
  if (node.kind === "OMathFrac") {
    const numSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.num, `${path}.num`), "num", `${path}.num`, "border-bottom:1px solid currentColor;text-align:center;");
    const denSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.den, `${path}.den`), "den", `${path}.den`, "text-align:center;");
    return `<span data-komath="frac" class="wo-math-frac" style="display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 3px;">${numSlot}${denSlot}</span>`;
  }
  if (node.kind === "OMathRad") {
    const degSlot = node.deg ? renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.deg, `${path}.deg`), "deg", `${path}.deg`, "font-size:0.65em;vertical-align:super;") : "";
    const baseSlot = renderWysiwygSlot(renderOmmlAstToWysiwygHtml(node.base, `${path}.base`), "base", `${path}.base`, "border-top:1px solid currentColor;padding:0 3px;");
    return `<span data-komath="rad" class="wo-math-rad" style="display:inline-flex;align-items:baseline;margin:0 1px;">${degSlot}<span style="font-size:1.1em;user-select:none;">√</span>${baseSlot}</span>`;
  }
  return renderScriptMathAtom(node, path) ?? renderFallbackAtom(node, path);
}

function renderFallbackAtom(node: OmmlAtomNode, path: string): string {
  if (node.kind === "OMathDelim") {
    const innerHtml = renderOmmlAstToWysiwygHtml(node.inner, `${path}.inner`);
    const innerSlot = renderWysiwygSlot(innerHtml, "inner", `${path}.inner`);
    return `<span>${escapeXml(node.begChr)}${innerSlot}${escapeXml(node.endChr)}</span>`;
  }
  return `<span class="wo-math-leaf" data-math-path="${path}">${escapeXml(node.kind)}</span>`;
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function handleMathSlot2DNavigation(
  event: KeyboardEvent,
  currentSlotEl: HTMLElement,
  container: HTMLElement
): boolean {
  const slotType = currentSlotEl.getAttribute("data-math-slot");
  const fracParent = currentSlotEl.closest(".wo-math-frac");

  if (event.key === "ArrowUp" && fracParent && slotType === "den") {
    const numEl = fracParent.querySelector<HTMLElement>('[data-math-slot="num"]');
    if (numEl) {
      focusSlot(numEl);
      event.preventDefault();
      return true;
    }
  }

  if (event.key === "ArrowDown" && fracParent && slotType === "num") {
    const denEl = fracParent.querySelector<HTMLElement>('[data-math-slot="den"]');
    if (denEl) {
      focusSlot(denEl);
      event.preventDefault();
      return true;
    }
  }

  if (event.key === "Tab") {
    const allSlots = Array.from(container.querySelectorAll<HTMLElement>(".wo-math-slot"));
    const curIdx = allSlots.indexOf(currentSlotEl);
    if (curIdx !== -1) {
      const nextIdx = event.shiftKey ? curIdx - 1 : curIdx + 1;
      if (nextIdx >= 0 && nextIdx < allSlots.length) {
        focusSlot(allSlots[nextIdx]);
        event.preventDefault();
        return true;
      }
    }
  }

  return false;
}

function focusSlot(slotEl: HTMLElement): void {
  slotEl.focus();
  const range = document.createRange();
  range.selectNodeContents(slotEl);
  range.collapse(false);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

export function updateAstNodeBySlotPath(
  root: OmmlAtomNode,
  path: string,
  newVal: string
): OmmlAtomNode {
  const parts = path.split(".").filter(Boolean);
  return updateAstRecur(root, parts, 1, newVal);
}

function updateAstRecur(
  cur: OmmlAtomNode,
  parts: string[],
  idx: number,
  val: string
): OmmlAtomNode {
  if (cur.kind === "OMathRun") {
    return { ...cur, text: val };
  }
  if (idx >= parts.length) return cur;
  const token = parts[idx];

  if (cur.kind === "OMathFrac") {
    if (token === "num") {
      return { ...cur, num: updateAstRecur(cur.num, parts, idx + 1, val) };
    }
    if (token === "den") {
      return { ...cur, den: updateAstRecur(cur.den, parts, idx + 1, val) };
    }
  }
  if (cur.kind === "OMathRad" && token === "base") {
    return { ...cur, base: updateAstRecur(cur.base, parts, idx + 1, val) };
  }
  if (cur.kind === "OMathSSup") {
    if (token === "base") return { ...cur, base: updateAstRecur(cur.base, parts, idx + 1, val) };
    if (token === "sup") return { ...cur, sup: updateAstRecur(cur.sup, parts, idx + 1, val) };
  }
  if (cur.kind === "OMathSSub") {
    if (token === "base") return { ...cur, base: updateAstRecur(cur.base, parts, idx + 1, val) };
    if (token === "sub") return { ...cur, sub: updateAstRecur(cur.sub, parts, idx + 1, val) };
  }
  if (cur.kind === "OMathSSubSup") {
    if (token === "base") return { ...cur, base: updateAstRecur(cur.base, parts, idx + 1, val) };
    if (token === "sup") return { ...cur, sup: updateAstRecur(cur.sup, parts, idx + 1, val) };
    if (token === "sub") return { ...cur, sub: updateAstRecur(cur.sub, parts, idx + 1, val) };
  }
  if (cur.kind === "OMathBox") {
    const childIdx = parseInt(token, 10);
    if (!isNaN(childIdx) && cur.children[childIdx]) {
      const nextChildren = [...cur.children];
      nextChildren[childIdx] = updateAstRecur(cur.children[childIdx], parts, idx + 1, val);
      return { ...cur, children: nextChildren };
    }
  }
  return cur;
}

export function createFractionAst(numStr: string, denStr: string): OmmlAtomNode {
  return {
    kind: "OMathFrac",
    hasBar: true,
    num: { kind: "OMathRun", text: numStr, isNormalText: false },
    den: { kind: "OMathRun", text: denStr, isNormalText: false }
  };
}

export function createRadicalAst(baseStr: string, degStr?: string): OmmlAtomNode {
  return {
    kind: "OMathRad",
    deg: degStr ? { kind: "OMathRun", text: degStr, isNormalText: false } : null,
    base: { kind: "OMathRun", text: baseStr, isNormalText: false }
  };
}

export function createSuperSubAst(baseStr: string, supStr?: string, subStr?: string): OmmlAtomNode {
  const baseNode: OmmlAtomNode = { kind: "OMathRun", text: baseStr, isNormalText: false };
  if (supStr && subStr) {
    return {
      kind: "OMathSSubSup",
      base: baseNode,
      sup: { kind: "OMathRun", text: supStr, isNormalText: false },
      sub: { kind: "OMathRun", text: subStr, isNormalText: false }
    };
  }
  if (supStr) {
    return {
      kind: "OMathSSup",
      base: baseNode,
      sup: { kind: "OMathRun", text: supStr, isNormalText: false }
    };
  }
  return {
    kind: "OMathSSub",
    base: baseNode,
    sub: { kind: "OMathRun", text: subStr || "", isNormalText: false }
  };
}

export function syncWysiwygFormulaToElement(eqEl: HTMLElement, ast: OmmlAtomNode): void {
  const latex = serializeOmmlAstToLatex(ast);
  const ommlXml = serializeOmmlAstToXml(ast);
  eqEl.setAttribute("data-wo-equation", "1");
  eqEl.setAttribute("data-wo-latex", latex);
  eqEl.setAttribute("data-wo-omml", ommlXml);
  eqEl.innerHTML = renderOmmlAstToWysiwygHtml(ast);
}

export function initWysiwygMathElement(
  eqEl: HTMLElement,
  initialLatex?: string,
  onCommit?: (latex: string) => void
): void {
  let ast: OmmlAtomNode = initialLatex ? parseLatexToOmmlAst(initialLatex) : createFractionAst("a", "b");
  syncWysiwygFormulaToElement(eqEl, ast);

  eqEl.addEventListener("input", (e) => {
    const target = e.target as HTMLElement;
    const path = target.getAttribute("data-math-path");
    if (path) {
      const text = target.textContent || "";
      ast = updateAstNodeBySlotPath(ast, path, text);
      const latex = serializeOmmlAstToLatex(ast);
      eqEl.setAttribute("data-wo-latex", latex);
      onCommit?.(latex);
    }
  });

  eqEl.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement;
    if (target.classList.contains("wo-math-slot")) {
      handleMathSlot2DNavigation(e, target, eqEl);
    }
  });
}
