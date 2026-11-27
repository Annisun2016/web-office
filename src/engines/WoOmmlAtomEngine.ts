export const NS_OFFICE_MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";

export type OmmlAtomNode =
  | { kind: "OMathBox"; children: OmmlAtomNode[] }
  | { kind: "OMathRun"; text: string; isNormalText: boolean }
  | { kind: "OMathFrac"; num: OmmlAtomNode; den: OmmlAtomNode; hasBar: boolean }
  | { kind: "OMathRad"; deg: OmmlAtomNode | null; base: OmmlAtomNode }
  | { kind: "OMathSSup"; base: OmmlAtomNode; sup: OmmlAtomNode }
  | { kind: "OMathSSub"; base: OmmlAtomNode; sub: OmmlAtomNode }
  | { kind: "OMathSSubSup"; base: OmmlAtomNode; sub: OmmlAtomNode; sup: OmmlAtomNode }
  | { kind: "OMathSPre"; sub: OmmlAtomNode; sup: OmmlAtomNode; base: OmmlAtomNode }
  | { kind: "OMathNary"; chr: string; sub: OmmlAtomNode | null; sup: OmmlAtomNode | null; body: OmmlAtomNode }
  | { kind: "OMathDelim"; begChr: string; endChr: string; inner: OmmlAtomNode }
  | { kind: "OMathFunc"; funcName: string; arg: OmmlAtomNode }
  | { kind: "OMathAcc"; chr: string; base: OmmlAtomNode }
  | { kind: "OMathBar"; pos: "top" | "bot"; base: OmmlAtomNode }
  | { kind: "OMathLimLow"; base: OmmlAtomNode; lim: OmmlAtomNode }
  | { kind: "OMathLimUpp"; base: OmmlAtomNode; lim: OmmlAtomNode }
  | { kind: "OMathMat"; begChr: string; endChr: string; rows: OmmlAtomNode[][] }
  | { kind: "OMathEqArr"; lines: OmmlAtomNode[] };

const UNICODE_MATH_COMMANDS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", upsilon: "υ", phi: "φ", varphi: "ϕ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω", hbar: "ℏ", ell: "ℓ",
  pm: "±", mp: "∓", times: "×", div: "÷", cdot: "⋅", cdots: "⋯", ldots: "…",
  vdots: "⋮", ddots: "⋱", infty: "∞", partial: "∂", nabla: "∇", forall: "∀",
  exists: "∃", in: "∈", notin: "∉", subset: "⊂", supset: "⊃", subseteq: "⊆",
  supseteq: "⊇", cup: "∪", cap: "∩", oplus: "⊕", otimes: "⊗", odot: "⊙",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈",
  equiv: "≡", triangleq: "≜", sim: "∼", propto: "∝", perp: "⊥", parallel: "∥",
  to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒",
  Leftrightarrow: "⇔", Longleftrightarrow: "⟺", mapsto: "↦", uparrow: "↑",
  downarrow: "↓", rightleftharpoons: "⇌", langle: "⟨", rangle: "⟩", degc: "℃"
};

const NARY_OPERATORS: Record<string, string> = {
  int: "∫", iint: "∬", iiint: "∭", oint: "∮", oiint: "∯", oiiint: "∰",
  sum: "∑", prod: "∏", bigcup: "⋃", bigcap: "⋂", bigvee: "⋁", bigwedge: "⋀"
};

const LIMIT_OPERATORS = new Set(["lim", "min", "max", "sup", "inf"]);
const TRIG_FUNCTIONS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
  "sinh", "cosh", "tanh", "log", "ln", "lg", "exp", "det"
]);
const ACCENT_MARKS: Record<string, string> = {
  hat: "\u0302", check: "\u030C", tilde: "\u0303", widetilde: "\u0303",
  dot: "\u0307", ddot: "\u0308", vec: "\u20D7"
};

interface LatexCursor {
  src: string;
  pos: number;
}

function escapeMathHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function skipLatexSpaces(cur: LatexCursor): void {
  while (cur.pos < cur.src.length) {
    const ch = cur.src[cur.pos];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      cur.pos += 1;
    } else if (cur.src.startsWith("\\,", cur.pos) || cur.src.startsWith("\\;", cur.pos)) {
      cur.pos += 2;
    } else {
      break;
    }
  }
}

function readBracketGroup(cur: LatexCursor, openCh: string, closeCh: string): string {
  skipLatexSpaces(cur);
  if (cur.src[cur.pos] !== openCh) return "";
  cur.pos += 1;
  let depth = 1;
  const startIdx = cur.pos;
  while (cur.pos < cur.src.length && depth > 0) {
    const ch = cur.src[cur.pos];
    if (ch === "\\" && cur.pos + 1 < cur.src.length) {
      cur.pos += 2;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) depth -= 1;
    cur.pos += 1;
  }
  return cur.src.slice(startIdx, Math.max(startIdx, cur.pos - 1));
}

function parseSingleArgAtom(cur: LatexCursor): OmmlAtomNode {
  skipLatexSpaces(cur);
  if (cur.src[cur.pos] === "{") {
    const groupText = readBracketGroup(cur, "{", "}");
    return parseLatexToOmmlAst(groupText);
  }
  return parsePrimaryAtom(cur);
}

function parseEnvironmentBlock(cur: LatexCursor, envName: string): OmmlAtomNode {
  const endTag = `\\end{${envName}}`;
  const endIdx = cur.src.indexOf(endIdxSearchTarget(endTag), cur.pos);
  const body = endIdx >= 0 ? cur.src.slice(cur.pos, endIdx) : cur.src.slice(cur.pos);
  cur.pos = endIdx >= 0 ? endIdx + endTag.length : cur.src.length;
  const rawRows = body.split(/\\\\/).map((rowText) => rowText.trim()).filter(Boolean);
  if (envName === "cases") {
    const lines = rawRows.map((rowText) => parseLatexToOmmlAst(rowText.replace(/&/g, " ")));
    return { kind: "OMathDelim", begChr: "{", endChr: "", inner: { kind: "OMathEqArr", lines } };
  }
  if (envName === "aligned" || envName === "align" || envName === "eqArr" || envName === "gathered") {
    const lines = rawRows.map((rowText) => parseLatexToOmmlAst(rowText.replace(/&/g, " ").trim()));
    return { kind: "OMathEqArr", lines };
  }
  const rows = rawRows.map((rowText) => rowText.split("&").map((cell) => parseLatexToOmmlAst(cell.trim())));
  const bracketMap: Record<string, readonly [string, string]> = {
    matrix: ["", ""], pmatrix: ["(", ")"], bmatrix: ["[", "]"], Bmatrix: ["{", "}"], vmatrix: ["|", "|"], Vmatrix: ["‖", "‖"]
  };
  const pair = bracketMap[envName] ?? ["(", ")"];
  return { kind: "OMathMat", begChr: pair[0], endChr: pair[1], rows };
}

function endIdxSearchTarget(tag: string): string {
  return tag;
}

function readDelimiterToken(cur: LatexCursor): string {
  skipLatexSpaces(cur);
  if (cur.src.startsWith("\\{", cur.pos) || cur.src.startsWith("\\}", cur.pos)) {
    const brace = cur.src[cur.pos + 1];
    cur.pos += 2;
    return brace;
  }
  if (cur.src.startsWith("\\|", cur.pos)) {
    cur.pos += 2;
    return "‖";
  }
  if (cur.src.startsWith("\\langle", cur.pos)) {
    cur.pos += 7;
    return "⟨";
  }
  if (cur.src.startsWith("\\rangle", cur.pos)) {
    cur.pos += 7;
    return "⟩";
  }
  const ch = cur.src[cur.pos] ?? "";
  cur.pos += 1;
  return ch === "." ? "" : ch;
}

function parseLeftRightDelim(cur: LatexCursor): OmmlAtomNode {
  const begChr = readDelimiterToken(cur);
  let depth = 1;
  const startPos = cur.pos;
  let innerEnd = cur.src.length;
  while (cur.pos < cur.src.length) {
    if (cur.src.startsWith("\\left", cur.pos)) {
      depth += 1;
      cur.pos += 5;
    } else if (cur.src.startsWith("\\right", cur.pos)) {
      depth -= 1;
      if (depth === 0) {
        innerEnd = cur.pos;
        cur.pos += 6;
        const endChr = readDelimiterToken(cur);
        return { kind: "OMathDelim", begChr, endChr, inner: parseLatexToOmmlAst(cur.src.slice(startPos, innerEnd)) };
      }
      cur.pos += 6;
    } else {
      cur.pos += 1;
    }
  }
  return { kind: "OMathDelim", begChr, endChr: ")", inner: parseLatexToOmmlAst(cur.src.slice(startPos)) };
}

function parseControlSequenceAtom(cur: LatexCursor, cmd: string): OmmlAtomNode {
  if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
    return { kind: "OMathFrac", num: parseSingleArgAtom(cur), den: parseSingleArgAtom(cur), hasBar: true };
  }
  if (cmd === "binom") {
    const innerFrac: OmmlAtomNode = { kind: "OMathFrac", num: parseSingleArgAtom(cur), den: parseSingleArgAtom(cur), hasBar: false };
    return { kind: "OMathDelim", begChr: "(", endChr: ")", inner: innerFrac };
  }
  if (cmd === "sqrt") {
    skipLatexSpaces(cur);
    const degStr = cur.src[cur.pos] === "[" ? readBracketGroup(cur, "[", "]") : "";
    const deg = degStr ? parseLatexToOmmlAst(degStr) : null;
    return { kind: "OMathRad", deg, base: parseSingleArgAtom(cur) };
  }
  if (cmd === "begin") {
    return parseEnvironmentBlock(cur, readBracketGroup(cur, "{", "}"));
  }
  if (cmd === "left") {
    return parseLeftRightDelim(cur);
  }
  return parseSecondaryCommandAtom(cur, cmd);
}

function parseSecondaryCommandAtom(cur: LatexCursor, cmd: string): OmmlAtomNode {
  if (NARY_OPERATORS[cmd]) {
    const { sub, sup } = readOptionalSubSup(cur);
    return { kind: "OMathNary", chr: NARY_OPERATORS[cmd], sub, sup, body: parseSingleArgAtom(cur) };
  }
  if (LIMIT_OPERATORS.has(cmd)) {
    const { sub } = readOptionalSubSup(cur);
    const baseRun: OmmlAtomNode = { kind: "OMathRun", text: cmd, isNormalText: true };
    return sub ? { kind: "OMathLimLow", base: baseRun, lim: sub } : baseRun;
  }
  if (TRIG_FUNCTIONS.has(cmd)) {
    const { sub, sup } = readOptionalSubSup(cur);
    if (!sub && !sup) {
      return { kind: "OMathFunc", funcName: cmd, arg: parseSingleArgAtom(cur) };
    }
    const fnBase: OmmlAtomNode = { kind: "OMathRun", text: cmd, isNormalText: true };
    return { kind: "OMathBox", children: [attachSubSupNode(fnBase, sub, sup), parseSingleArgAtom(cur)] };
  }
  if (ACCENT_MARKS[cmd]) {
    return { kind: "OMathAcc", chr: ACCENT_MARKS[cmd], base: parseSingleArgAtom(cur) };
  }
  if (cmd === "overline" || cmd === "bar") {
    return { kind: "OMathBar", pos: "top", base: parseSingleArgAtom(cur) };
  }
  if (cmd === "underline" || cmd === "underbar") {
    return { kind: "OMathBar", pos: "bot", base: parseSingleArgAtom(cur) };
  }
  return parseFontOrSymbolCommand(cur, cmd);
}

function parseFontOrSymbolCommand(cur: LatexCursor, cmd: string): OmmlAtomNode {
  if (cmd === "stackrel" || cmd === "overset") {
    const upper = parseSingleArgAtom(cur);
    const base = parseSingleArgAtom(cur);
    return { kind: "OMathLimUpp", base, lim: upper };
  }
  if (cmd === "underset") {
    const lower = parseSingleArgAtom(cur);
    const base = parseSingleArgAtom(cur);
    return { kind: "OMathLimLow", base, lim: lower };
  }
  if (cmd === "operatorname") {
    const fnName = readBracketGroup(cur, "{", "}").trim() || "f";
    return { kind: "OMathFunc", funcName: fnName, arg: parseSingleArgAtom(cur) };
  }
  if (cmd === "xrightarrow") {
    const upper = parseSingleArgAtom(cur);
    return { kind: "OMathLimUpp", base: { kind: "OMathRun", text: "⟶", isNormalText: true }, lim: upper };
  }
  if (cmd === "mathrm" || cmd === "text" || cmd === "mathbf" || cmd === "mathcal") {
    const txt = readBracketGroup(cur, "{", "}");
    return { kind: "OMathRun", text: txt, isNormalText: cmd === "mathrm" || cmd === "text" };
  }
  const mappedGlyph = UNICODE_MATH_COMMANDS[cmd];
  if (mappedGlyph) {
    return { kind: "OMathRun", text: mappedGlyph, isNormalText: false };
  }
  return { kind: "OMathRun", text: cmd, isNormalText: true };
}

function readOptionalSubSup(cur: LatexCursor): { sub: OmmlAtomNode | null; sup: OmmlAtomNode | null } {
  let sub: OmmlAtomNode | null = null;
  let sup: OmmlAtomNode | null = null;
  for (let pass = 0; pass < 2; pass += 1) {
    skipLatexSpaces(cur);
    if (cur.src[cur.pos] === "_" && !sub) {
      cur.pos += 1;
      sub = parseSingleArgAtom(cur);
    } else if (cur.src[cur.pos] === "^" && !sup) {
      cur.pos += 1;
      sup = parseSingleArgAtom(cur);
    }
  }
  return { sub, sup };
}

function attachSubSupNode(
  base: OmmlAtomNode,
  sub: OmmlAtomNode | null,
  sup: OmmlAtomNode | null
): OmmlAtomNode {
  if (base.kind === "OMathRun" && base.text === "" && (sub || sup)) {
    return {
      kind: "OMathSPre",
      sub: sub ?? { kind: "OMathRun", text: "", isNormalText: true },
      sup: sup ?? { kind: "OMathRun", text: "", isNormalText: true },
      base: { kind: "OMathRun", text: "", isNormalText: true }
    };
  }
  if (sub && sup) return { kind: "OMathSSubSup", base, sub, sup };
  if (sup) return { kind: "OMathSSup", base, sup };
  if (sub) return { kind: "OMathSSub", base, sub };
  return base;
}

function parsePrimaryAtom(cur: LatexCursor): OmmlAtomNode {
  skipLatexSpaces(cur);
  if (cur.pos >= cur.src.length) return { kind: "OMathRun", text: "", isNormalText: true };
  const ch = cur.src[cur.pos];
  if (ch === "{") {
    const innerStr = readBracketGroup(cur, "{", "}");
    if (innerStr.trim() === "") return { kind: "OMathRun", text: "", isNormalText: true };
    return parseLatexToOmmlAst(innerStr);
  }
  if (ch === "\\") {
    cur.pos += 1;
    const startCmd = cur.pos;
    while (cur.pos < cur.src.length && /[A-Za-z]/.test(cur.src[cur.pos])) cur.pos += 1;
    if (cur.pos === startCmd && cur.pos < cur.src.length) {
      const escapedChar = cur.src[cur.pos];
      cur.pos += 1;
      return { kind: "OMathRun", text: escapedChar, isNormalText: true };
    }
    return parseControlSequenceAtom(cur, cur.src.slice(startCmd, cur.pos));
  }
  cur.pos += 1;
  const isPlain = /[0-9+\-=()[\]|/.,!<>:]/.test(ch);
  return { kind: "OMathRun", text: ch === "-" ? "−" : ch, isNormalText: isPlain };
}

export function parseLatexToOmmlAst(latexSource: string): OmmlAtomNode {
  const cur: LatexCursor = { src: latexSource.trim(), pos: 0 };
  const items: OmmlAtomNode[] = [];
  while (cur.pos < cur.src.length) {
    skipLatexSpaces(cur);
    if (cur.pos >= cur.src.length) break;
    const baseAtom = parsePrimaryAtom(cur);
    const { sub, sup } = readOptionalSubSup(cur);
    const combined = attachSubSupNode(baseAtom, sub, sup);
    if (combined.kind === "OMathSPre" && cur.pos < cur.src.length) {
      combined.base = parseSingleArgAtom(cur);
    }
    items.push(combined);
  }
  if (items.length === 0) return { kind: "OMathRun", text: "", isNormalText: true };
  return items.length === 1 ? items[0] : { kind: "OMathBox", children: items };
}

function renderCompoundAtomHtml(node: OmmlAtomNode): string {
  if (node.kind === "OMathNary") {
    const supHtml = node.sup ? `<span style="font-size:0.66em;line-height:1;">${renderOmmlAstToHtml(node.sup)}</span>` : "";
    const subHtml = node.sub ? `<span style="font-size:0.66em;line-height:1;">${renderOmmlAstToHtml(node.sub)}</span>` : "";
    return `<span data-komath="nary" style="display:inline-flex;align-items:center;vertical-align:middle;margin:0 2px;"><span style="display:inline-flex;flex-direction:column;align-items:center;margin-right:2px;">${supHtml}<span style="font-size:1.35em;line-height:1;">${escapeMathHtml(node.chr)}</span>${subHtml}</span><span>${renderOmmlAstToHtml(node.body)}</span></span>`;
  }
  if (node.kind === "OMathDelim") {
    return `<span data-komath="delim" style="display:inline-flex;align-items:center;vertical-align:middle;"><span style="font-size:1.22em;">${escapeMathHtml(node.begChr)}</span><span style="padding:0 2px;">${renderOmmlAstToHtml(node.inner)}</span><span style="font-size:1.22em;">${escapeMathHtml(node.endChr)}</span></span>`;
  }
  if (node.kind === "OMathMat") {
    const trs = node.rows
      .map((rowIdx) => `<tr>${rowIdx.map((colIdx) => `<td style="padding:1px 6px;text-align:center;">${renderOmmlAstToHtml(colIdx)}</td>`).join("")}</tr>`)
      .join("");
    return `<span data-komath="mat" style="display:inline-flex;align-items:center;vertical-align:middle;"><span style="font-size:1.45em;font-weight:300;">${escapeMathHtml(node.begChr)}</span><table style="display:inline-table;border-collapse:collapse;margin:0 2px;">${trs}</table><span style="font-size:1.45em;font-weight:300;">${escapeMathHtml(node.endChr)}</span></span>`;
  }
  if (node.kind === "OMathEqArr") {
    const stacked = node.lines.map((ln) => `<span style="text-align:left;">${renderOmmlAstToHtml(ln)}</span>`).join("");
    return `<span data-komath="eqArr" style="display:inline-flex;flex-direction:column;vertical-align:middle;gap:2px;">${stacked}</span>`;
  }
  return renderDecoratorAtomHtml(node);
}

function renderDecoratorAtomHtml(node: OmmlAtomNode): string {
  if (node.kind === "OMathAcc") {
    return `<span data-komath="acc" style="display:inline-block;position:relative;">${renderOmmlAstToHtml(node.base)}${escapeMathHtml(node.chr)}</span>`;
  }
  if (node.kind === "OMathBar") {
    const borderSide = node.pos === "top" ? "border-top" : "border-bottom";
    return `<span data-komath="bar" style="display:inline-block;${borderSide}:1px solid currentColor;padding:0 2px;">${renderOmmlAstToHtml(node.base)}</span>`;
  }
  if (node.kind === "OMathLimLow") {
    return `<span data-komath="limLow" style="display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 2px;line-height:1.05;"><span>${renderOmmlAstToHtml(node.base)}</span><span style="font-size:0.68em;">${renderOmmlAstToHtml(node.lim)}</span></span>`;
  }
  if (node.kind === "OMathLimUpp") {
    return `<span data-komath="limUpp" style="display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 2px;line-height:1.02;"><span style="font-size:0.66em;">${renderOmmlAstToHtml(node.lim)}</span><span>${renderOmmlAstToHtml(node.base)}</span></span>`;
  }
  if (node.kind === "OMathFunc") {
    return `<span data-komath="func"><span style="font-style:normal;margin-right:2px;">${escapeMathHtml(node.funcName)}</span>${renderOmmlAstToHtml(node.arg)}</span>`;
  }
  return "";
}

export function renderOmmlAstToHtml(node: OmmlAtomNode): string {
  if (node.kind === "OMathBox") return node.children.map(renderOmmlAstToHtml).join("");
  if (node.kind === "OMathRun") {
    const fontStyle = node.isNormalText || !/^[A-Za-zα-ω]$/.test(node.text) ? "normal" : "italic";
    return `<span style="font-style:${fontStyle};">${escapeMathHtml(node.text)}</span>`;
  }
  if (node.kind === "OMathFrac") {
    const barCss = node.hasBar ? "border-bottom:1px solid currentColor;" : "";
    return `<span data-komath="frac" style="display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 3px;line-height:1.08;"><span style="${barCss}padding:0 4px;font-size:0.9em;">${renderOmmlAstToHtml(node.num)}</span><span style="padding:0 4px;font-size:0.9em;">${renderOmmlAstToHtml(node.den)}</span></span>`;
  }
  if (node.kind === "OMathRad") {
    const degHtml = node.deg ? `<sup style="font-size:0.65em;margin-right:-2px;">${renderOmmlAstToHtml(node.deg)}</sup>` : "";
    return `<span data-komath="rad" style="display:inline-flex;align-items:baseline;margin:0 1px;">${degHtml}<span style="font-size:1.12em;">√</span><span style="border-top:1px solid currentColor;padding:0 3px;">${renderOmmlAstToHtml(node.base)}</span></span>`;
  }
  if (node.kind === "OMathSSup") {
    return `<span data-komath="sSup">${renderOmmlAstToHtml(node.base)}<sup style="font-size:0.7em;">${renderOmmlAstToHtml(node.sup)}</sup></span>`;
  }
  if (node.kind === "OMathSSub") {
    return `<span data-komath="sSub">${renderOmmlAstToHtml(node.base)}<sub style="font-size:0.7em;">${renderOmmlAstToHtml(node.sub)}</sub></span>`;
  }
  if (node.kind === "OMathSSubSup") {
    return `<span data-komath="sSubSup" style="display:inline-flex;align-items:center;">${renderOmmlAstToHtml(node.base)}<span style="display:inline-flex;flex-direction:column;font-size:0.68em;line-height:1.02;margin-left:1px;"><span>${renderOmmlAstToHtml(node.sup)}</span><span>${renderOmmlAstToHtml(node.sub)}</span></span></span>`;
  }
  if (node.kind === "OMathSPre") {
    return `<span data-komath="sPre" style="display:inline-flex;align-items:center;"><span style="display:inline-flex;flex-direction:column;font-size:0.68em;line-height:1.02;margin-right:1px;text-align:right;"><span>${renderOmmlAstToHtml(node.sup)}</span><span>${renderOmmlAstToHtml(node.sub)}</span></span>${renderOmmlAstToHtml(node.base)}</span>`;
  }
  return renderCompoundAtomHtml(node);
}

function serializeAtomBodyXml(node: OmmlAtomNode): string {
  if (node.kind === "OMathBox") return node.children.map(serializeAtomBodyXml).join("");
  if (node.kind === "OMathRun") {
    const norTag = node.isNormalText ? "<m:rPr><m:nor/></m:rPr>" : "";
    return `<m:r>${norTag}<m:t>${escapeMathHtml(node.text)}</m:t></m:r>`;
  }
  if (node.kind === "OMathFrac") {
    const fPr = node.hasBar ? "" : `<m:fPr><m:type m:val="noBar"/></m:fPr>`;
    return `<m:f>${fPr}<m:num>${serializeAtomBodyXml(node.num)}</m:num><m:den>${serializeAtomBodyXml(node.den)}</m:den></m:f>`;
  }
  if (node.kind === "OMathRad") {
    const rPr = node.deg ? "" : `<m:radPr><m:degHide m:val="1"/></m:radPr>`;
    const degXml = node.deg ? serializeAtomBodyXml(node.deg) : "";
    return `<m:rad>${rPr}<m:deg>${degXml}</m:deg><m:e>${serializeAtomBodyXml(node.base)}</m:e></m:rad>`;
  }
  if (node.kind === "OMathSSup") {
    return `<m:sSup><m:e>${serializeAtomBodyXml(node.base)}</m:e><m:sup>${serializeAtomBodyXml(node.sup)}</m:sup></m:sSup>`;
  }
  if (node.kind === "OMathSSub") {
    return `<m:sSub><m:e>${serializeAtomBodyXml(node.base)}</m:e><m:sub>${serializeAtomBodyXml(node.sub)}</m:sub></m:sSub>`;
  }
  if (node.kind === "OMathSSubSup") {
    return `<m:sSubSup><m:e>${serializeAtomBodyXml(node.base)}</m:e><m:sub>${serializeAtomBodyXml(node.sub)}</m:sub><m:sup>${serializeAtomBodyXml(node.sup)}</m:sup></m:sSubSup>`;
  }
  return serializeSecondaryAtomXml(node);
}

function serializeSecondaryAtomXml(node: OmmlAtomNode): string {
  if (node.kind === "OMathSPre") {
    return `<m:sPre><m:sub>${serializeAtomBodyXml(node.sub)}</m:sub><m:sup>${serializeAtomBodyXml(node.sup)}</m:sup><m:e>${serializeAtomBodyXml(node.base)}</m:e></m:sPre>`;
  }
  if (node.kind === "OMathNary") {
    return `<m:nary><m:naryPr><m:chr m:val="${escapeMathHtml(node.chr)}"/></m:naryPr><m:sub>${node.sub ? serializeAtomBodyXml(node.sub) : ""}</m:sub><m:sup>${node.sup ? serializeAtomBodyXml(node.sup) : ""}</m:sup><m:e>${serializeAtomBodyXml(node.body)}</m:e></m:nary>`;
  }
  if (node.kind === "OMathDelim") {
    return `<m:d><m:dPr><m:begChr m:val="${escapeMathHtml(node.begChr)}"/><m:endChr m:val="${escapeMathHtml(node.endChr)}"/></m:dPr><m:e>${serializeAtomBodyXml(node.inner)}</m:e></m:d>`;
  }
  if (node.kind === "OMathFunc") {
    return `<m:func><m:fName><m:r><m:rPr><m:nor/></m:rPr><m:t>${escapeMathHtml(node.funcName)}</m:t></m:r></m:fName><m:e>${serializeAtomBodyXml(node.arg)}</m:e></m:func>`;
  }
  if (node.kind === "OMathLimLow") {
    return `<m:limLow><m:e>${serializeAtomBodyXml(node.base)}</m:e><m:lim>${serializeAtomBodyXml(node.lim)}</m:lim></m:limLow>`;
  }
  if (node.kind === "OMathLimUpp") {
    return `<m:limUpp><m:e>${serializeAtomBodyXml(node.base)}</m:e><m:lim>${serializeAtomBodyXml(node.lim)}</m:lim></m:limUpp>`;
  }
  if (node.kind === "OMathAcc") {
    return `<m:acc><m:accPr><m:chr m:val="${escapeMathHtml(node.chr)}"/></m:accPr><m:e>${serializeAtomBodyXml(node.base)}</m:e></m:acc>`;
  }
  if (node.kind === "OMathBar") {
    return `<m:bar><m:barPr><m:pos m:val="${node.pos}"/></m:barPr><m:e>${serializeAtomBodyXml(node.base)}</m:e></m:bar>`;
  }
  if (node.kind === "OMathMat") {
    const mrs = node.rows.map((rowCells) => `<m:mr>${rowCells.map((cellItem) => `<m:e>${serializeAtomBodyXml(cellItem)}</m:e>`).join("")}</m:mr>`).join("");
    return `<m:d><m:dPr><m:begChr m:val="${escapeMathHtml(node.begChr)}"/><m:endChr m:val="${escapeMathHtml(node.endChr)}"/></m:dPr><m:e><m:m>${mrs}</m:m></m:e></m:d>`;
  }
  if (node.kind === "OMathEqArr") {
    return `<m:eqArr>${node.lines.map((lineNode) => `<m:e>${serializeAtomBodyXml(lineNode)}</m:e>`).join("")}</m:eqArr>`;
  }
  return "";
}

export interface OmmlXmlElementLike {
  readonly localName: string;
  readonly children: ArrayLike<OmmlXmlElementLike>;
  readonly textContent: string | null;
  getAttribute(name: string): string | null;
}

export function serializeOmmlAstToXml(node: OmmlAtomNode, isMathPara = false): string {
  const bodyXml = serializeAtomBodyXml(node);
  if (isMathPara) {
    return `<m:oMathPara xmlns:m="${NS_OFFICE_MATH}"><m:oMath>${bodyXml}</m:oMath></m:oMathPara>`;
  }
  return `<m:oMath xmlns:m="${NS_OFFICE_MATH}">${bodyXml}</m:oMath>`;
}

function childByLocal(el: OmmlXmlElementLike, local: string): OmmlXmlElementLike | undefined {
  return Array.from(el.children).find((ch) => ch.localName === local);
}

function getOmmlValAttr(parent: OmmlXmlElementLike | undefined, propLocal: string, fallback: string): string {
  const prop = parent ? childByLocal(parent, propLocal) : undefined;
  return prop?.getAttribute("m:val") ?? prop?.getAttribute("val") ?? fallback;
}

function parseOptionalOmmlSlot(slotEl: OmmlXmlElementLike | undefined): OmmlAtomNode | null {
  if (!slotEl) return null;
  if (slotEl.children.length === 0 && !(slotEl.textContent ?? "").trim()) return null;
  return parseOmmlElementList(slotEl);
}

function parseOmmlMatrixRows(matEl: OmmlXmlElementLike): OmmlAtomNode[][] {
  return Array.from(matEl.children)
    .filter((rowEl) => rowEl.localName === "mr")
    .map((rowEl) => Array.from(rowEl.children).filter((cellEl) => cellEl.localName === "e").map(parseOmmlElementList));
}

function parseOmmlElementList(container: OmmlXmlElementLike | undefined): OmmlAtomNode {
  if (!container) return { kind: "OMathRun", text: "", isNormalText: true };
  const parsed = Array.from(container.children).map(parseOmmlSingleXmlEl);
  if (parsed.length === 0) return { kind: "OMathRun", text: container.textContent ?? "", isNormalText: false };
  return parsed.length === 1 ? parsed[0] : { kind: "OMathBox", children: parsed };
}

function parseOmmlSingleXmlEl(el: OmmlXmlElementLike): OmmlAtomNode {
  const tag = el.localName;
  if (tag === "oMathPara") {
    const mathChildren = Array.from(el.children).filter((childEl) => childEl.localName === "oMath");
    if (mathChildren.length === 1) return parseOmmlElementList(mathChildren[0]);
    return parseOmmlElementList(el);
  }
  if (tag === "oMath" || tag === "e") return parseOmmlElementList(el);
  if (tag === "box") return parseOmmlElementList(childByLocal(el, "e") ?? el);
  if (tag === "r") {
    const isNor = Boolean(childByLocal(childByLocal(el, "rPr") ?? el, "nor"));
    return { kind: "OMathRun", text: childByLocal(el, "t")?.textContent ?? el.textContent ?? "", isNormalText: isNor };
  }
  if (tag === "f") {
    const fType = getOmmlValAttr(childByLocal(el, "fPr"), "type", "bar");
    return { kind: "OMathFrac", num: parseOmmlElementList(childByLocal(el, "num")), den: parseOmmlElementList(childByLocal(el, "den")), hasBar: fType !== "noBar" };
  }
  if (tag === "rad") {
    const deg = parseOptionalOmmlSlot(childByLocal(el, "deg"));
    return { kind: "OMathRad", deg, base: parseOmmlElementList(childByLocal(el, "e")) };
  }
  if (tag === "sSup") return { kind: "OMathSSup", base: parseOmmlElementList(childByLocal(el, "e")), sup: parseOmmlElementList(childByLocal(el, "sup")) };
  if (tag === "sSub") return { kind: "OMathSSub", base: parseOmmlElementList(childByLocal(el, "e")), sub: parseOmmlElementList(childByLocal(el, "sub")) };
  if (tag === "sSubSup") {
    return { kind: "OMathSSubSup", base: parseOmmlElementList(childByLocal(el, "e")), sub: parseOmmlElementList(childByLocal(el, "sub")), sup: parseOmmlElementList(childByLocal(el, "sup")) };
  }
  return parseOmmlSecondaryXmlEl(el);
}

function parseOmmlDelimiterXmlEl(el: OmmlXmlElementLike): OmmlAtomNode {
  const dPr = childByLocal(el, "dPr");
  const begChr = getOmmlValAttr(dPr, "begChr", "(");
  const endChr = getOmmlValAttr(dPr, "endChr", ")");
  const argEls = Array.from(el.children).filter((childEl) => childEl.localName === "e");
  if (argEls.length === 1 && argEls[0]!.children.length === 1 && argEls[0]!.children[0]!.localName === "m") {
    return { kind: "OMathMat", begChr, endChr, rows: parseOmmlMatrixRows(argEls[0]!.children[0]!) };
  }
  if (argEls.length <= 1) {
    return { kind: "OMathDelim", begChr, endChr, inner: parseOmmlElementList(argEls[0]) };
  }
  const sepChr = getOmmlValAttr(dPr, "sepChr", ",");
  const joined: OmmlAtomNode[] = [];
  argEls.forEach((argEl, idx) => {
    if (idx > 0) joined.push({ kind: "OMathRun", text: sepChr, isNormalText: true });
    joined.push(parseOmmlElementList(argEl));
  });
  return { kind: "OMathDelim", begChr, endChr, inner: { kind: "OMathBox", children: joined } };
}

function parseOmmlSecondaryXmlEl(el: OmmlXmlElementLike): OmmlAtomNode {
  const tag = el.localName;
  if (tag === "sPre") {
    return { kind: "OMathSPre", sub: parseOmmlElementList(childByLocal(el, "sub")), sup: parseOmmlElementList(childByLocal(el, "sup")), base: parseOmmlElementList(childByLocal(el, "e")) };
  }
  if (tag === "nary") {
    const chr = getOmmlValAttr(childByLocal(el, "naryPr"), "chr", "∫");
    return { kind: "OMathNary", chr, sub: parseOptionalOmmlSlot(childByLocal(el, "sub")), sup: parseOptionalOmmlSlot(childByLocal(el, "sup")), body: parseOmmlElementList(childByLocal(el, "e")) };
  }
  if (tag === "d") return parseOmmlDelimiterXmlEl(el);
  if (tag === "m") return { kind: "OMathMat", begChr: "", endChr: "", rows: parseOmmlMatrixRows(el) };
  if (tag === "eqArr") {
    const lines = Array.from(el.children).filter((childEl) => childEl.localName === "e").map(parseOmmlElementList);
    return { kind: "OMathEqArr", lines };
  }
  if (tag === "acc") {
    return { kind: "OMathAcc", chr: getOmmlValAttr(childByLocal(el, "accPr"), "chr", "\u0302"), base: parseOmmlElementList(childByLocal(el, "e")) };
  }
  if (tag === "bar") {
    const posRaw = getOmmlValAttr(childByLocal(el, "barPr"), "pos", "top");
    return { kind: "OMathBar", pos: posRaw === "bot" ? "bot" : "top", base: parseOmmlElementList(childByLocal(el, "e")) };
  }
  if (tag === "func") {
    const fNameAst = parseOmmlElementList(childByLocal(el, "fName"));
    const argAst = parseOmmlElementList(childByLocal(el, "e"));
    if (fNameAst.kind === "OMathRun") {
      return { kind: "OMathFunc", funcName: fNameAst.text.trim() || "sin", arg: argAst };
    }
    return { kind: "OMathBox", children: [fNameAst, argAst] };
  }
  if (tag === "limLow") return { kind: "OMathLimLow", base: parseOmmlElementList(childByLocal(el, "e")), lim: parseOmmlElementList(childByLocal(el, "lim")) };
  if (tag === "limUpp") return { kind: "OMathLimUpp", base: parseOmmlElementList(childByLocal(el, "e")), lim: parseOmmlElementList(childByLocal(el, "lim")) };
  return parseOmmlElementList(el);
}

function parseRawOmmlXmlString(xmlText: string): OmmlXmlElementLike {
  const decodeAttr = (val: string): string =>
    val.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const makeNode = (localName: string, attrs: Map<string, string>): OmmlXmlElementLike & { childList: OmmlXmlElementLike[]; rawTextParts: string[] } => ({
    localName,
    childList: [],
    rawTextParts: [],
    get children() { return this.childList; },
    get textContent() {
      return this.childList.length > 0 ? this.childList.map((ch) => ch.textContent ?? "").join("") : this.rawTextParts.join("");
    },
    getAttribute(attrName: string): string | null {
      if (attrs.has(attrName)) return attrs.get(attrName) ?? null;
      const bare = attrName.includes(":") ? attrName.split(":")[1]! : attrName;
      return attrs.get(bare) ?? attrs.get(`m:${bare}`) ?? null;
    }
  });
  const root = makeNode("root", new Map());
  const stack = [root];
  const tokenRe = /<\/(?:[A-Za-z0-9_]+:)?([A-Za-z0-9_]+)\s*>|<(?:[A-Za-z0-9_]+:)?([A-Za-z0-9_]+)((?:\s+[^>]*?)?)(\/?)>|([^<]+)/g;
  for (let tok = tokenRe.exec(xmlText); tok !== null; tok = tokenRe.exec(xmlText)) {
    const top = stack[stack.length - 1] ?? root;
    if (tok[1]) {
      if (stack.length > 1) stack.pop();
    } else if (tok[2]) {
      const attrs = new Map<string, string>();
      const attrRe = /([A-Za-z0-9_:]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      for (let am = attrRe.exec(tok[3] ?? ""); am !== null; am = attrRe.exec(tok[3] ?? "")) {
        attrs.set(am[1]!, decodeAttr(am[2] ?? am[3] ?? ""));
      }
      const el = makeNode(tok[2], attrs);
      top.childList.push(el);
      if (!tok[4]) stack.push(el);
    } else if (tok[5]) {
      top.rawTextParts.push(decodeAttr(tok[5]));
    }
  }
  return root.childList[0] ?? root;
}

export function parseOmmlXmlToAst(ommlElement: OmmlXmlElementLike | string): OmmlAtomNode {
  const resolvedEl = typeof ommlElement === "string" ? parseRawOmmlXmlString(ommlElement) : ommlElement;
  return parseOmmlSingleXmlEl(resolvedEl);
}

function formatLatexDelimToken(delimChr: string): string {
  if (!delimChr) return ".";
  if (delimChr === "{") return "\\{";
  if (delimChr === "}") return "\\}";
  if (delimChr === "‖") return "\\|";
  if (delimChr === "⟨") return "\\langle ";
  if (delimChr === "⟩") return "\\rangle ";
  return delimChr;
}

function resolveAccentLatexCommand(chr: string): string {
  const revMap: Readonly<Record<string, string>> = {
    "\u0302": "hat", "^": "hat", "\u02C6": "hat",
    "\u030C": "check", "\u02C7": "check",
    "\u0303": "tilde", "~": "tilde",
    "\u0307": "dot", "\u0308": "ddot",
    "\u20D7": "vec", "\u2192": "vec"
  };
  return revMap[chr] ?? "hat";
}

function resolveMatrixLatexEnv(begChr: string, endChr: string): string | null {
  if (begChr === "[" && endChr === "]") return "bmatrix";
  if (begChr === "{" && endChr === "}") return "Bmatrix";
  if (begChr === "|" && endChr === "|") return "vmatrix";
  if (begChr === "‖" && endChr === "‖") return "Vmatrix";
  if (begChr === "" && endChr === "") return "matrix";
  if (begChr === "(" && endChr === ")") return "pmatrix";
  return null;
}

function joinSerializedBoxChildren(children: readonly OmmlAtomNode[]): string {
  let acc = "";
  for (const childNode of children) {
    const part = serializeOmmlAstToLatex(childNode);
    if (!part) continue;
    if (acc && /\\[A-Za-z]+$/.test(acc) && /^[A-Za-z0-9]/.test(part)) {
      acc += ` ${part}`;
    } else {
      acc += part;
    }
  }
  return acc;
}

function serializeSecondaryOmmlAstToLatex(node: OmmlAtomNode): string {
  if (node.kind === "OMathSPre") {
    return `{}_{${serializeOmmlAstToLatex(node.sub)}}^{${serializeOmmlAstToLatex(node.sup)}}${serializeOmmlAstToLatex(node.base)}`;
  }
  if (node.kind === "OMathAcc") {
    return `\\${resolveAccentLatexCommand(node.chr)}{${serializeOmmlAstToLatex(node.base)}}`;
  }
  if (node.kind === "OMathBar") {
    const barCmd = node.pos === "bot" ? "\\underline" : "\\overline";
    return `${barCmd}{${serializeOmmlAstToLatex(node.base)}}`;
  }
  if (node.kind === "OMathFunc") {
    const fnName = node.funcName.trim();
    const argLatex = serializeOmmlAstToLatex(node.arg);
    if (TRIG_FUNCTIONS.has(fnName) || LIMIT_OPERATORS.has(fnName)) {
      return `\\${fnName}{${argLatex}}`;
    }
    return `\\operatorname{${fnName}}{${argLatex}}`;
  }
  if (node.kind === "OMathEqArr") {
    const linesBody = node.lines.map(serializeOmmlAstToLatex).join(" \\\\ ");
    return `\\begin{aligned} ${linesBody} \\end{aligned}`;
  }
  if (node.kind === "OMathLimLow") {
    const baseLatex = serializeOmmlAstToLatex(node.base).trim();
    const limLatex = serializeOmmlAstToLatex(node.lim);
    if (LIMIT_OPERATORS.has(baseLatex)) return `\\${baseLatex}_{${limLatex}}`;
    return baseLatex ? `\\underset{${limLatex}}{${baseLatex}}` : `\\lim_{${limLatex}}`;
  }
  if (node.kind === "OMathLimUpp") {
    return `\\stackrel{${serializeOmmlAstToLatex(node.lim)}}{${serializeOmmlAstToLatex(node.base)}}`;
  }
  return "";
}

export function serializeOmmlAstToLatex(node: OmmlAtomNode): string {
  if (node.kind === "OMathBox") return joinSerializedBoxChildren(node.children);
  if (node.kind === "OMathRun") return node.text === "−" ? "-" : node.text;
  if (node.kind === "OMathFrac") {
    const cmd = node.hasBar ? "\\frac" : "\\binom";
    return `${cmd}{${serializeOmmlAstToLatex(node.num)}}{${serializeOmmlAstToLatex(node.den)}}`;
  }
  if (node.kind === "OMathRad") {
    const degPart = node.deg ? `[${serializeOmmlAstToLatex(node.deg)}]` : "";
    return `\\sqrt${degPart}{${serializeOmmlAstToLatex(node.base)}}`;
  }
  if (node.kind === "OMathSSup") return `${serializeOmmlAstToLatex(node.base)}^{${serializeOmmlAstToLatex(node.sup)}}`;
  if (node.kind === "OMathSSub") return `${serializeOmmlAstToLatex(node.base)}_{${serializeOmmlAstToLatex(node.sub)}}`;
  if (node.kind === "OMathSSubSup") {
    return `${serializeOmmlAstToLatex(node.base)}_{${serializeOmmlAstToLatex(node.sub)}}^{${serializeOmmlAstToLatex(node.sup)}}`;
  }
  if (node.kind === "OMathNary") {
    const naryCmd = Object.entries(NARY_OPERATORS).find(([, glyph]) => glyph === node.chr)?.[0] ?? "int";
    const subStr = node.sub ? `_{${serializeOmmlAstToLatex(node.sub)}}` : "";
    const supStr = node.sup ? `^{${serializeOmmlAstToLatex(node.sup)}}` : "";
    return `\\${naryCmd}${subStr}${supStr} ${serializeOmmlAstToLatex(node.body)}`;
  }
  if (node.kind === "OMathDelim") {
    if (node.begChr === "{" && node.endChr === "" && node.inner.kind === "OMathEqArr") {
      return `\\begin{cases} ${node.inner.lines.map(serializeOmmlAstToLatex).join(" \\\\ ")} \\end{cases}`;
    }
    return `\\left${formatLatexDelimToken(node.begChr)} ${serializeOmmlAstToLatex(node.inner)} \\right${formatLatexDelimToken(node.endChr)}`;
  }
  if (node.kind === "OMathMat") {
    const body = node.rows.map((rowCells) => rowCells.map(serializeOmmlAstToLatex).join(" & ")).join(" \\\\ ");
    const envName = resolveMatrixLatexEnv(node.begChr, node.endChr);
    if (envName) return `\\begin{${envName}} ${body} \\end{${envName}}`;
    return `\\left${formatLatexDelimToken(node.begChr)} \\begin{matrix} ${body} \\end{matrix} \\right${formatLatexDelimToken(node.endChr)}`;
  }
  return serializeSecondaryOmmlAstToLatex(node);
}

