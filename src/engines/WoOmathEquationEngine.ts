import type { UiRibbonControl, UiSubmenuItem } from "../types/woBundle";
import { isModelBackedSubItemId } from "../ai/ModelBackedControls";
import { isEnglishLocale, t, tRibbonSubItem } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import {
  parseLatexToOmmlAst,
  parseOmmlXmlToAst,
  renderOmmlAstToHtml,
  serializeOmmlAstToLatex,
  serializeOmmlAstToXml
} from "./WoOmmlAtomEngine";
import { createOfficeIconNode } from "../components/OfficeIconResolver";

export interface OmathStructureItem {
  itemId: string;
  title: string;
  svgUrl: string;
  svgDataUri: string;
  latex: string;
  linearDisplay: string;
}

interface OmathStructureGallery {
  controlId: string;
  folderName: string;
  title: string;
  count: number;
  items: OmathStructureItem[];
}

interface OmathSymbolPalette {
  title: string;
  symbols: string[];
}

interface UnicodeMathTooltipItem {
  label: string;
  commands: string[];
}

interface WoOmathGalleryBundle {
  totalUnpackedOmathAssets: number;
  mathFonts: string[];
  unicodeMathTooltips?: UnicodeMathTooltipItem[];
  galleries: Record<string, OmathStructureGallery>;
  symbolPalettes: Record<string, OmathSymbolPalette>;
}

const OMATH_BUNDLE_URL = resolvePublicAssetUrl("wo_omath_gallery.json");
const OMATH_POPUP_DOM_ID = "wo-omath-gallery-popup";
const OMATH_MODAL_DOM_ID = "wo-omath-editor-modal";
const MATH_FONT_STACK = '"DejaVu Math TeX Gyre", "Cambria Math", "Times New Roman", serif';

const OMATH_GALLERY_IDS = new Set([
  "EquationInsert",
  "MathEquationInsert",
  "PhysicsEquationInsert",
  "ChemistryEquationInsert",
  "CollectFormulaInsert",
  "EquationFractionGallery",
  "EquationScriptGallery",
  "EquationRadicalGallery",
  "EquationIntegralGallery",
  "EquationLargeOperatorGallery",
  "EquationDelimiterGallery",
  "EquationFunctionGallery",
  "EquationAccentGallery",
  "EquationLimitGallery",
  "EquationOperatorGallery",
  "EquationMatrixGallery"
]);

const OMATH_SYMBOL_IDS = new Set([
  "EquationBasicMathSymbol",
  "EquationGreekLettersSymbol",
  "EquationLetterLikeSymbol",
  "EquationNegatedRelationsSymbol",
  "EquationOperatorSymbol",
  "EquationScriptsSymbol",
  "EquationArrowsSymbol",
  "EquationGeometrySymbol"
]);

let cachedOmathBundle: WoOmathGalleryBundle | null = null;
let pendingOmathPromise: Promise<WoOmathGalleryBundle> | null = null;

export function isOmathGalleryOrSymbolControl(controlId: string): boolean {
  return OMATH_GALLERY_IDS.has(controlId) || OMATH_SYMBOL_IDS.has(controlId);
}

export function closeOmathFloatingPopups(): void {
  document.getElementById(OMATH_POPUP_DOM_ID)?.remove();
}

export function ensureOmathGalleryLoaded(): Promise<WoOmathGalleryBundle> {
  if (cachedOmathBundle) return Promise.resolve(cachedOmathBundle);
  if (pendingOmathPromise) return pendingOmathPromise;
  pendingOmathPromise = fetch(OMATH_BUNDLE_URL)
    .then((response) => {
      if (!response.ok) {
        throw new Error(t("writer.equation.loadFailed", { url: OMATH_BUNDLE_URL, status: response.status }));
      }
      return response.json() as Promise<WoOmathGalleryBundle>;
    })
    .then((bundleData) => {
      cachedOmathBundle = bundleData;
      return bundleData;
    })
    .catch((loadError: unknown) => {
      const errorDetail = loadError instanceof Error ? loadError.message : String(loadError);
      console.warn(t("writer.equation.fallbackWarn", { detail: errorDetail }));
      const emptyFallback: WoOmathGalleryBundle = {
        totalUnpackedOmathAssets: 0,
        mathFonts: [],
        galleries: {},
        symbolPalettes: {}
      };
      cachedOmathBundle = emptyFallback;
      return emptyFallback;
    });
  return pendingOmathPromise;
}

function escapeHtmlSafe(rawText: string): string {
  return rawText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderProfessionalOmathInnerHtml(latexSource: string): string {
  const astRoot = parseLatexToOmmlAst(latexSource);
  return renderOmmlAstToHtml(astRoot);
}

export function buildInteractiveOmathNodeHtml(
  latexSource: string,
  displayMode: "professional" | "linear" = "professional",
  isMathPara = false
): string {
  const astRoot = parseLatexToOmmlAst(latexSource);
  const ommlXml = serializeOmmlAstToXml(astRoot, isMathPara);
  const safeLatexAttr = escapeHtmlSafe(latexSource);
  const safeOmmlAttr = escapeHtmlSafe(ommlXml);
  const paraAttr = isMathPara ? ` data-wo-omath-para="1"` : "";
  const layoutCss = isMathPara
    ? "display:flex;justify-content:center;align-items:center;gap:4px;padding:6px 12px;margin:8px 0;"
    : "display:inline-flex;align-items:center;gap:4px;padding:4px 12px;margin:3px 4px;";
  const renderedInner =
    displayMode === "linear" ? `<code>${safeLatexAttr}</code>` : renderOmmlAstToHtml(astRoot);
  const safeTip = escapeHtmlSafe(t("writer.equation.dblClickEditTip"));
  return `<span data-wo-equation="1"${paraAttr} data-wo-latex="${safeLatexAttr}" data-wo-omml="${safeOmmlAttr}" data-wo-omath-mode="${displayMode}" contenteditable="false" title="${safeTip}" style="${layoutCss}background:#f8fafc;border:1px solid #cbd5e1;border-radius:5px;font-family:${escapeHtmlSafe(MATH_FONT_STACK)};font-size:13pt;color:#0f172a;cursor:pointer;user-select:none;">${renderedInner}</span>`;
}

const GALLERY_TITLE_EN: Readonly<Record<string, string>> = {
  "内置常用数学公式 (Common)": "Built-in Math Equations (Common)",
  "内置物理公式 (Physics)": "Built-in Physics Equations (Physics)",
  "内置化学方程式 (Chemistry)": "Built-in Chemistry Equations (Chemistry)",
  "分式 (KOMathFrac)": "Fraction (KOMathFrac)",
  "上下标 (KOMathSSubSup)": "Script (KOMathSSubSup)",
  "根式 (KOMathRad)": "Radical (KOMathRad)",
  "积分 (KOMathNary)": "Integral (KOMathNary)",
  "大型运算符 (KOMathNary)": "Large Operator (KOMathNary)",
  "括号定界符 (KOMathDelim)": "Bracket (KOMathDelim)",
  "三角与双曲函数 (KOMathFunc)": "Function (KOMathFunc)",
  "导数与重音帽 (KOMathAcc/Bar)": "Accent (KOMathAcc/Bar)",
  "极限与对数 (KOMathLimLow)": "Limit and Log (KOMathLimLow)",
  "运算符结构 (KOMathBox)": "Operator (KOMathBox)",
  "矩阵与方程组 (KOMathMat/EqArr)": "Matrix (KOMathMat/EqArr)"
};

const EQUATION_ITEM_TITLE_EN: Readonly<Record<string, string>> = {
  "勾股定理": "Pythagorean Theorem",
  "二次公式": "Quadratic Formula",
  "二项式定理": "Binomial Theorem",
  "泰勒展开式": "Taylor Expansion",
  "傅里叶级数": "Fourier Series",
  "圆的面积": "Area of a Circle",
  "三角恒等式 1": "Trigonometric Identity 1",
  "三角恒等式 2": "Trigonometric Identity 2",
  "e 的 x 次幂的泰勒展开式": "Taylor Expansion of Exponential",
  "余弦定理": "Law of Cosines",
  "高斯积分": "Gaussian Integral",
  "欧拉恒等式": "Euler's Identity",
  "导数极限定义": "Limit Definition of Derivative",
  "牛顿第二定律": "Newton's Second Law",
  "万有引力定律": "Law of Universal Gravitation",
  "质能方程": "Mass-Energy Equivalence",
  "动能定理": "Work-Energy Theorem",
  "库仑定律": "Coulomb's Law",
  "欧姆与闭合电路定律": "Ohm's Law",
  "法拉第电磁感应定律": "Faraday's Law of Induction",
  "理想气体状态方程": "Ideal Gas Law",
  "薛定谔方程": "Schrodinger Equation",
  "氢气燃烧合成水": "Hydrogen Combustion",
  "碳酸钙高温分解": "Calcium Carbonate Decomposition",
  "合成氨可逆反应": "Ammonia Synthesis",
  "酸碱中和离子反应": "Acid-Base Neutralization",
  "化学平衡常数": "Chemical Equilibrium Constant"
};

const STRUCTURE_PREFIX_EN: ReadonlyArray<readonly [string, string]> = [
  ["分式", "Fraction"],
  ["上下标", "Script"],
  ["根式", "Radical"],
  ["积分", "Integral"],
  ["大型运算符", "Large Operator"],
  ["括号定界符", "Bracket"],
  ["三角与双曲函数", "Function"],
  ["导数与重音帽", "Accent"],
  ["极限与对数", "Limit and Log"],
  ["运算符结构", "Operator"],
  ["矩阵与方程组", "Matrix"]
];

const SYMBOL_PALETTE_TITLE_EN: Readonly<Record<string, string>> = {
  "基础数学 (basicMath)": "Basic Math",
  "希腊字母 (greekLetters)": "Greek Letters",
  "字母类符号 (letterLikeSymbols)": "Letter-Like Symbols",
  "否定关系运算符 (negatedRelations)": "Negated Relations",
  "运算符 (operator)": "Operators",
  "手写体与花体 (scripts)": "Scripts",
  "箭头符号 (arrows)": "Arrows",
  "几何符号 (geometry)": "Geometry"
};

export function localizeOmathGalleryTitle(rawTitle: string): string {
  if (!isEnglishLocale()) return rawTitle;
  if (GALLERY_TITLE_EN[rawTitle]) return GALLERY_TITLE_EN[rawTitle];
  const parenMatch = rawTitle.match(/\(([A-Za-z0-9_/\s-]+)\)/);
  if (parenMatch) return parenMatch[1];
  return /[\u4e00-\u9fa5]/.test(rawTitle) ? "Equation Gallery" : rawTitle;
}

export function localizeOmathItemTitle(rawTitle: string): string {
  if (!isEnglishLocale()) return rawTitle;
  if (EQUATION_ITEM_TITLE_EN[rawTitle]) return EQUATION_ITEM_TITLE_EN[rawTitle];
  for (const [zhPrefix, enPrefix] of STRUCTURE_PREFIX_EN) {
    if (rawTitle.startsWith(zhPrefix)) {
      return `${enPrefix}${rawTitle.slice(zhPrefix.length)}`;
    }
  }
  return /[\u4e00-\u9fa5]/.test(rawTitle) ? "Equation Template" : rawTitle;
}

export function localizeOmathSymbolPaletteTitle(rawTitle: string): string {
  if (!isEnglishLocale()) return rawTitle;
  if (SYMBOL_PALETTE_TITLE_EN[rawTitle]) return SYMBOL_PALETTE_TITLE_EN[rawTitle];
  const parenMatch = rawTitle.match(/\(([A-Za-z0-9_/\s-]+)\)/);
  if (parenMatch) return parenMatch[1];
  return /[\u4e00-\u9fa5]/.test(rawTitle) ? "Math Symbols" : rawTitle;
}

function renderStructureGridItems(
  gridHost: HTMLElement,
  gallery: OmathStructureGallery,
  onSelectLatex: (latex: string, title: string) => void
): void {
  gridHost.innerHTML = "";
  gridHost.style.cssText = "display:grid;grid-template-columns:repeat(4,1fr);gap:6px;max-height:295px;overflow-y:auto;padding:4px;";
  for (const structItem of gallery.items) {
    const localizedTitle = localizeOmathItemTitle(structItem.title);
    const cellBtn = document.createElement("button");
    cellBtn.type = "button";
    cellBtn.title = `${localizedTitle}\nLaTeX: ${structItem.latex}`;
    cellBtn.style.cssText = "display:flex;flex-direction:column;align-items:center;justify-content:center;padding:6px 4px;background:#fff;border:1px solid #e2e8f0;border-radius:5px;cursor:pointer;min-height:64px;";
    const previewNode = createOfficeIconNode({
      iconUrl: structItem.svgDataUri || structItem.svgUrl,
      commandId: structItem.itemId || gallery.controlId || "equation",
      label: localizedTitle,
      sizePx: 24,
      widthPx: 44,
      heightPx: 36
    });
    const captionSpan = document.createElement("span");
    captionSpan.style.cssText = "font-size:10px;color:#475569;margin-top:3px;max-width:74px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    captionSpan.textContent = localizedTitle;
    cellBtn.append(previewNode, captionSpan);
    cellBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    cellBtn.addEventListener("click", () => {
      closeOmathFloatingPopups();
      onSelectLatex(structItem.latex, localizedTitle);
    });
    gridHost.appendChild(cellBtn);
  }
}

function renderSymbolGridItems(
  gridHost: HTMLElement,
  palette: OmathSymbolPalette,
  tooltips: UnicodeMathTooltipItem[],
  onSelectSymbol: (latexOrSym: string, title: string) => void
): void {
  gridHost.style.cssText = "display:grid;grid-template-columns:repeat(8,1fr);gap:4px;padding:4px;";
  const paletteTitle = localizeOmathSymbolPaletteTitle(palette.title);
  palette.symbols.forEach((symGlyph, idx) => {
    const symBtn = document.createElement("button");
    symBtn.type = "button";
    symBtn.textContent = symGlyph;
    const tipHint = tooltips[idx] ? ` (${tooltips[idx].commands[0]})` : "";
    symBtn.title = `${paletteTitle}: ${symGlyph}${tipHint}`;
    symBtn.style.cssText = `height:32px;background:#fff;border:1px solid #e2e8f0;border-radius:4px;font-family:${MATH_FONT_STACK};font-size:15px;cursor:pointer;`;
    symBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    symBtn.addEventListener("click", () => {
      closeOmathFloatingPopups();
      onSelectSymbol(symGlyph, `${paletteTitle} ${symGlyph}`);
    });
    gridHost.appendChild(symBtn);
  });
}

function buildPredefinedCategorySwitcher(
  bundleData: WoOmathGalleryBundle,
  gridBody: HTMLElement,
  headerLabel: HTMLElement,
  onInsertEquation: (latexOrSymbol: string, label: string, isStandaloneSymbol: boolean) => void
): HTMLElement {
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:4px;margin-bottom:6px;";
  const tabs: ReadonlyArray<readonly [string, string]> = [
    ["EquationInsert", t("writer.equation.catMath")],
    ["PhysicsEquationInsert", t("writer.equation.catPhysics")],
    ["ChemistryEquationInsert", t("writer.equation.catChemistry")]
  ];
  for (const [tabId, tabTitle] of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shell-action-pill";
    btn.style.fontSize = "11px";
    btn.textContent = tabTitle;
    btn.addEventListener("mousedown", (ev) => ev.preventDefault());
    btn.addEventListener("click", () => {
      const spec = bundleData.galleries[tabId];
      if (!spec) return;
      headerLabel.textContent = t("writer.equation.galleryHeader", { title: localizeOmathGalleryTitle(spec.title), count: spec.count });
      renderStructureGridItems(gridBody, spec, (latex, title) => onInsertEquation(latex, title, false));
    });
    bar.appendChild(btn);
  }
  return bar;
}

function appendOmathModelSubitems(
  panel: HTMLElement,
  ctrl?: UiRibbonControl,
  onSelectSubItem?: (subItem: UiSubmenuItem) => void
): void {
  if (!ctrl || !onSelectSubItem) return;
  const allSubs = ctrl.subItems ?? [];
  const modelSubs = allSubs.filter((sub) => isModelBackedSubItemId(sub.id || ""));
  if (modelSubs.length === 0) return;
  const divider = document.createElement("div");
  divider.style.cssText = "border-top:1px solid #e2e8f0;margin:6px 0 2px;";
  panel.appendChild(divider);
  for (const sub of modelSubs) {
    const subIdx = Math.max(0, allSubs.indexOf(sub));
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wo-popup-item";
    const left = document.createElement("span");
    left.className = "wo-popup-item-left";
    left.textContent = tRibbonSubItem(ctrl.id, sub.id || "", subIdx, sub.label || sub.id);
    btn.appendChild(left);
    btn.addEventListener("click", () => {
      closeOmathFloatingPopups();
      onSelectSubItem(sub);
    });
    panel.appendChild(btn);
  }
}

export function showOfficialOmathGalleryPopup(
  anchorElement: HTMLElement,
  controlId: string,
  onInsertEquation: (latexOrSymbol: string, label: string, isStandaloneSymbol: boolean) => void,
  ctrl?: UiRibbonControl,
  onSelectSubItem?: (subItem: UiSubmenuItem) => void
): void {
  void ensureOmathGalleryLoaded().then((bundleData) => {
    closeOmathFloatingPopups();
    const resolvedId = controlId === "CollectFormulaInsert" ? "ChemistryEquationInsert" : controlId;
    const anchorRect = anchorElement.getBoundingClientRect();
    const panel = document.createElement("div");
    panel.id = OMATH_POPUP_DOM_ID;
    panel.className = "wo-popup-menu";
    panel.dataset.woFindIgnore = "1";
    panel.style.cssText = `position:fixed;z-index:10025;width:364px;padding:8px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 10px 28px rgba(15,23,42,0.16);top:${Math.min(anchorRect.bottom + 4, window.innerHeight - 380)}px;left:${Math.min(anchorRect.left, window.innerWidth - 380)}px;`;

    const gallerySpec = bundleData.galleries[resolvedId];
    const symbolSpec = bundleData.symbolPalettes[resolvedId];
    const headerBar = document.createElement("div");
    headerBar.style.cssText = "padding:2px 4px 6px;border-bottom:1px solid #e2e8f0;margin-bottom:6px;font-size:12px;font-weight:600;color:#1e293b;";
    headerBar.textContent = gallerySpec
      ? t("writer.equation.galleryHeader", { title: localizeOmathGalleryTitle(gallerySpec.title), count: gallerySpec.count })
      : t("writer.equation.symbolHeader", { title: symbolSpec ? localizeOmathSymbolPaletteTitle(symbolSpec.title) : t("writer.equation.defaultPanelTitle") });
    panel.appendChild(headerBar);

    const gridBody = document.createElement("div");
    if (resolvedId === "EquationInsert" || resolvedId === "MathEquationInsert" || resolvedId === "PhysicsEquationInsert" || resolvedId === "ChemistryEquationInsert") {
      panel.appendChild(buildPredefinedCategorySwitcher(bundleData, gridBody, headerBar, onInsertEquation));
    }
    if (gallerySpec) {
      renderStructureGridItems(gridBody, gallerySpec, (latex, title) => onInsertEquation(latex, title, false));
    } else if (symbolSpec) {
      renderSymbolGridItems(gridBody, symbolSpec, bundleData.unicodeMathTooltips ?? [], (sym, title) => onInsertEquation(sym, title, true));
    }
    panel.appendChild(gridBody);
    appendOmathModelSubitems(panel, ctrl, onSelectSubItem);
    document.body.appendChild(panel);
  });
}

export function togglePageEquationsDisplayFormat(pageElement: HTMLElement): number {
  const eqNodes = Array.from(pageElement.querySelectorAll<HTMLElement>("[data-wo-equation='1']"));
  for (const eqEl of eqNodes) {
    const rawLatex = eqEl.dataset.woLatex ?? "E = mc^2";
    const curMode = eqEl.dataset.woOmathMode === "linear" ? "linear" : "professional";
    const nextMode = curMode === "professional" ? "linear" : "professional";
    const isMathPara = eqEl.dataset.woOmathPara === "1";
    const astRoot = parseLatexToOmmlAst(rawLatex);
    eqEl.dataset.woOmathMode = nextMode;
    eqEl.dataset.woOmml = serializeOmmlAstToXml(astRoot, isMathPara);
    eqEl.innerHTML = nextMode === "linear" ? `<code>${escapeHtmlSafe(rawLatex)}</code>` : renderOmmlAstToHtml(astRoot);
  }
  return eqNodes.length;
}

export function setPageEquationsExplicitFormat(pageElement: HTMLElement, targetMode: "linear" | "professional"): number {
  const eqNodes = Array.from(pageElement.querySelectorAll<HTMLElement>("[data-wo-equation]"));
  for (const eqEl of eqNodes) {
    const rawLatex = eqEl.dataset.woLatex ?? eqEl.textContent?.trim() ?? "E = mc^2";
    const isMathPara = eqEl.dataset.woOmathPara === "1";
    eqEl.dataset.woLatex = rawLatex;
    const astRoot = parseLatexToOmmlAst(rawLatex);
    eqEl.dataset.woOmathMode = targetMode;
    eqEl.dataset.woOmml = serializeOmmlAstToXml(astRoot, isMathPara);
    eqEl.innerHTML = targetMode === "linear" ? `<code>${escapeHtmlSafe(rawLatex)}</code>` : renderOmmlAstToHtml(astRoot);
  }
  return eqNodes.length;
}

const MATH_FONT_CANDIDATES = [
  "Cambria Math",
  "Latin Modern Math",
  "STIX Two Math",
  "Times New Roman"
] as const;

export function cycleOrSetEquationFont(pageElement: HTMLElement): string {
  const eqNodes = Array.from(pageElement.querySelectorAll<HTMLElement>("[data-wo-equation]"));
  const curFont = eqNodes[0]?.dataset.woMathFont ?? MATH_FONT_CANDIDATES[0];
  const nextIdx = (MATH_FONT_CANDIDATES.indexOf(curFont as typeof MATH_FONT_CANDIDATES[number]) + 1) % MATH_FONT_CANDIDATES.length;
  const chosen = MATH_FONT_CANDIDATES[nextIdx];
  eqNodes.forEach((eqEl) => {
    eqEl.dataset.woMathFont = chosen;
    eqEl.style.fontFamily = `"${chosen}", serif`;
  });
  return chosen;
}

export function togglePageEquationsNumbering(pageElement: HTMLElement): number {
  const eqNodes = Array.from(pageElement.querySelectorAll<HTMLElement>("[data-wo-equation]"));
  const hasAny = eqNodes.some((el) => el.querySelector("[data-wo-eq-num]") !== null);
  eqNodes.forEach((eqEl, idx) => {
    eqEl.querySelectorAll("[data-wo-eq-num]").forEach((old) => old.remove());
    if (!hasAny) {
      const badge = document.createElement("span");
      badge.dataset.woEqNum = String(idx + 1);
      badge.style.cssText = "margin-left:14px;font-size:11pt;color:#475569;";
      badge.textContent = `(${idx + 1})`;
      eqEl.appendChild(badge);
    }
  });
  return eqNodes.length;
}

function createModalQuickPresetChips(onPickLatex: (presetLatex: string) => void): HTMLElement {
  const chipRow = document.createElement("div");
  chipRow.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;";
  const presets: ReadonlyArray<readonly [string, string]> = [
    [t("writer.equation.presetQuadratic"), String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`],
    [t("writer.equation.presetFourier"), String.raw`f(x) = a_0 + \sum_{n=1}^{\infty} a_n \cos\frac{n\pi x}{L}`],
    [t("writer.equation.presetSchrodinger"), String.raw`i\hbar\frac{\partial \Psi}{\partial t} = -\frac{\hbar^2}{2m}\nabla^2\Psi + V\Psi`],
    [t("writer.equation.presetMatrix2x2"), String.raw`\begin{pmatrix} a_{11} & a_{12} \\ a_{21} & a_{22} \end{pmatrix}`]
  ];
  for (const [chipTitle, chipLatex] of presets) {
    const chipBtn = document.createElement("button");
    chipBtn.type = "button";
    chipBtn.className = "shell-action-pill";
    chipBtn.textContent = `+ ${chipTitle}`;
    chipBtn.addEventListener("click", () => onPickLatex(chipLatex));
    chipRow.appendChild(chipBtn);
  }
  return chipRow;
}

function createOmmlSyncPanel(
  initialOmml: string,
  onOmmlEditedToLatex: (convertedLatex: string) => void
): { container: HTMLElement; ommlArea: HTMLTextAreaElement } {
  const wrap = document.createElement("div");
  wrap.style.marginBottom = "10px";
  const labelRow = document.createElement("div");
  labelRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#475569;margin-bottom:4px;";
  labelRow.textContent = t("writer.equation.ommlTreeLabel");

  const parseBtn = document.createElement("button");
  parseBtn.type = "button";
  parseBtn.className = "shell-action-pill";
  parseBtn.style.fontSize = "10px";
  parseBtn.textContent = t("writer.equation.parseOmmlBtn");
  labelRow.appendChild(parseBtn);

  const ommlArea = document.createElement("textarea");
  ommlArea.rows = 3;
  ommlArea.value = initialOmml;
  ommlArea.style.cssText = "width:100%;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;font-family:monospace;font-size:11px;color:#334155;background:#f8fafc;box-sizing:border-box;";

  parseBtn.addEventListener("click", () => {
    const xmlDoc = new DOMParser().parseFromString(ommlArea.value, "application/xml");
    if (!xmlDoc.querySelector("parsererror") && xmlDoc.documentElement) {
      onOmmlEditedToLatex(serializeOmmlAstToLatex(parseOmmlXmlToAst(xmlDoc.documentElement)));
    }
  });
  wrap.append(labelRow, ommlArea);
  return { container: wrap, ommlArea };
}

function createOmathModalShell(): { backdrop: HTMLElement; dialogBox: HTMLElement } {
  const backdrop = document.createElement("div");
  backdrop.id = OMATH_MODAL_DOM_ID;
  backdrop.dataset.woFindIgnore = "1";
  backdrop.style.cssText = "position:fixed;inset:0;z-index:10040;background:rgba(15,23,42,0.42);display:flex;align-items:center;justify-content:center;";
  const dialogBox = document.createElement("div");
  dialogBox.style.cssText = "width:560px;background:#fff;border-radius:10px;padding:18px 20px;box-shadow:0 20px 48px rgba(15,23,42,0.28);";
  const titleEl = document.createElement("div");
  titleEl.style.cssText = "font-size:15px;font-weight:700;color:#0f172a;margin-bottom:8px;";
  titleEl.textContent = t("writer.equation.editorTitle");
  dialogBox.appendChild(titleEl);
  backdrop.appendChild(dialogBox);
  return { backdrop, dialogBox };
}

export function openOmathInteractiveEditorModal(
  existingEquationEl: HTMLElement | null,
  onCommitEquationHtml: (finalHtml: string, updatedExisting: boolean) => void
): void {
  document.getElementById(OMATH_MODAL_DOM_ID)?.remove();
  const initialLatex = existingEquationEl?.dataset.woLatex ?? String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`;
  const initialAst = parseLatexToOmmlAst(initialLatex);
  const { backdrop, dialogBox } = createOmathModalShell();

  const previewStage = document.createElement("div");
  previewStage.style.cssText = `min-height:74px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:12px;margin-bottom:8px;font-family:${MATH_FONT_STACK};font-size:16pt;`;
  previewStage.innerHTML = renderOmmlAstToHtml(initialAst);

  const latexTextarea = document.createElement("textarea");
  latexTextarea.value = initialLatex;
  latexTextarea.rows = 2;
  latexTextarea.style.cssText = "width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:6px;font-family:monospace;font-size:12px;margin-bottom:8px;box-sizing:border-box;";

  const ommlSync = createOmmlSyncPanel(serializeOmmlAstToXml(initialAst), (revLatex) => {
    latexTextarea.value = revLatex;
    previewStage.innerHTML = renderProfessionalOmathInnerHtml(revLatex);
  });
  const syncFromLatex = (nextLatex: string): void => {
    const ast = parseLatexToOmmlAst(nextLatex);
    previewStage.innerHTML = renderOmmlAstToHtml(ast);
    ommlSync.ommlArea.value = serializeOmmlAstToXml(ast);
  };
  latexTextarea.addEventListener("input", () => syncFromLatex(latexTextarea.value));

  dialogBox.append(
    createModalQuickPresetChips((picked) => { latexTextarea.value = picked; syncFromLatex(picked); }),
    previewStage,
    latexTextarea,
    ommlSync.container,
    buildOmathModalFooterButtons(backdrop, latexTextarea, existingEquationEl, onCommitEquationHtml)
  );
  document.body.appendChild(backdrop);
  latexTextarea.focus();
}

function buildOmathModalFooterButtons(
  backdropEl: HTMLElement,
  latexInput: HTMLTextAreaElement,
  existingEquationEl: HTMLElement | null,
  onCommitEquationHtml: (finalHtml: string, isUpdatedExisting: boolean) => void
): HTMLElement {
  const footerRow = document.createElement("div");
  footerRow.style.cssText = "display:flex;justify-content:flex-end;gap:8px;";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "shell-action-pill";
  cancelBtn.textContent = t("writer.common.cancel");
  cancelBtn.addEventListener("click", () => backdropEl.remove());

  const applyBtn = document.createElement("button");
  applyBtn.type = "button";
  applyBtn.className = "shell-action-pill";
  applyBtn.style.cssText = "background:#d93026;color:#fff;border-color:#d93026;";
  applyBtn.textContent = existingEquationEl
    ? t("writer.equation.updateEquationBtn")
    : t("writer.equation.insertEquationBtn");
  applyBtn.addEventListener("click", () => {
    const finalLatex = latexInput.value.trim() || "E = mc^2";
    const astRoot = parseLatexToOmmlAst(finalLatex);
    if (existingEquationEl) {
      const isMathPara = existingEquationEl.dataset.woOmathPara === "1";
      existingEquationEl.dataset.woLatex = finalLatex;
      existingEquationEl.dataset.woOmml = serializeOmmlAstToXml(astRoot, isMathPara);
      existingEquationEl.dataset.woOmathMode = "professional";
      existingEquationEl.innerHTML = renderOmmlAstToHtml(astRoot);
      onCommitEquationHtml("", true);
    } else {
      onCommitEquationHtml(buildInteractiveOmathNodeHtml(finalLatex, "professional"), false);
    }
    backdropEl.remove();
  });

  footerRow.append(cancelBtn, applyBtn);
  return footerRow;
}
