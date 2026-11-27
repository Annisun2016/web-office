/**
 * 数学公式扩展功能（CT_EquationTools）：
 * - OMML 与 LaTeX 互相转换（RB_ExtMathor_OMML2LaTex / RB_ExtMathor_LaTex2OMML）
 * - 结构画廊（分数、上下标、根式、积分、大型运算符、括号、函数、导数符号、极限、矩阵、运算符）
 * - 符号库（基础数学、希腊字母、字母类、箭头、求反、手写体、几何学）
 * - 公式选项与设置对话框（DetailedSettingsList_EquationTools / EquationToolsFormatSetting）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";

const EQUATION_TEMPLATES: Readonly<Record<string, string>> = {
  equationfractiongallery: "\\frac{a}{b}",
  equationscriptgallery: "x^{2}",
  equationradicalgallery: "\\sqrt{x}",
  equationintegralgallery: "\\int_{a}^{b} f(x)dx",
  equationlargeoperatorgallery: "\\sum_{i=1}^{n}",
  equationdelimitergallery: "\\left( x \\right)",
  equationfunctiongallery: "\\sin(x)",
  equationaccentgallery: "\\dot{x}",
  equationlimitgallery: "\\lim_{x \\to 0}",
  equationmatrixgallery: "\\begin{matrix} a & b \\\\ c & d \\end{matrix}",
  equationoperatorgallery: "\\pm",
  equationoperatorsymbol: "\\times",
  equationbasicmathsymbol: "\\pm",
  equationgreekletterssymbol: "\\alpha",
  equationletterlikesymbol: "\\mathbb{R}",
  equationarrowssymbol: "\\rightarrow",
  equationnegatedrelationssymbol: "\\neq",
  equationscriptssymbol: "\\mathcal{F}",
  equationgeometrysymbol: "\\angle"
};

function insertEquationSpanAtSelection(latexCode: string): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const eqSpan = document.createElement("span");
  eqSpan.dataset.woEquation = "1";
  eqSpan.dataset.woLatex = latexCode;
  eqSpan.contentEditable = "false";
  eqSpan.style.cssText = "display:inline-block;padding:2px 6px;margin:0 2px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:4px;font-family:serif;font-style:italic;";
  eqSpan.textContent = latexCode;
  range.insertNode(eqSpan);
  range.setStartAfter(eqSpan);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function convertOmmlToLatex(pageEl: HTMLElement): boolean {
  const selectedEq = pageEl.querySelector<HTMLElement>("[data-wo-equation='1']");
  if (!selectedEq) return false;
  const latexStr = selectedEq.dataset.woLatex || selectedEq.textContent || "";
  const textNode = document.createTextNode(`$${latexStr}$`);
  selectedEq.replaceWith(textNode);
  showCommandExecutionToast(t("writer.equationExtras.convertedToLatexToast"));
  return true;
}

function convertLatexToOmml(pageEl: HTMLElement): boolean {
  const selection = window.getSelection();
  const selectedText = selection?.toString()?.trim() ?? "";
  const cleanLatex = selectedText.replace(/^\$|\$$/g, "") || "E = mc^2";
  if (!selection || selection.rangeCount === 0) {
    const fallbackSpan = document.createElement("span");
    fallbackSpan.dataset.woEquation = "1";
    fallbackSpan.dataset.woLatex = cleanLatex;
    pageEl.appendChild(fallbackSpan);
  } else {
    insertEquationSpanAtSelection(cleanLatex);
  }
  showCommandExecutionToast(t("writer.equationExtras.convertedToProfessionalToast"));
  return true;
}

export function openEquationSettingsDialog(pageEl?: HTMLElement): void {
  const fontSelect = document.createElement("select");
  fontSelect.style.cssText = "flex:1;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  for (const fontName of ["Cambria Math", "Latin Modern Math", "STIX Two Math"]) {
    fontSelect.appendChild(Object.assign(document.createElement("option"), { value: fontName, textContent: fontName }));
  }
  const body = document.createElement("div");
  body.dataset.objectName = "DlgEquationSettings";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const labelRow = document.createElement("label");
  labelRow.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
  labelRow.append(document.createTextNode(t("writer.equationExtras.mathFontLabel")), fontSelect);
  body.appendChild(labelRow);
  openWriterFormDialog({
    title: t("writer.equationExtras.settingsDialogTitle"),
    dialogId: "wo-equation-settings-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const chosenFont = fontSelect.value || "Cambria Math";
      const targetRoot = pageEl ?? (typeof document !== "undefined" ? document.getElementById("wo-writer-active-page") : null);
      targetRoot?.querySelectorAll<HTMLElement>("[data-wo-equation='1']").forEach((eq) => {
        eq.style.fontFamily = `'${chosenFont}', serif`;
      });
      showCommandExecutionToast(t("writer.equationExtras.settingsAppliedToast"));
      return true;
    }
  });
}

export function applyEquationToolCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "rb_extmathor_omml2latex") return convertOmmlToLatex(pageEl);
  if (normCmd === "rb_extmathor_latex2omml") return convertLatexToOmml(pageEl);
  if (
    normCmd === "detailedsettingslist_equationtools" ||
    normCmd === "equationtoolsformatsetting" ||
    normCmd === "equationformat" ||
    normCmd === "equationtools" ||
    normCmd === "formulanumber" ||
    normCmd === "formulafont" ||
    normCmd === "equationtransfer"
  ) {
    openEquationSettingsDialog(pageEl);
    return true;
  }
  const template = EQUATION_TEMPLATES[normCmd];
  if (template) {
    insertEquationSpanAtSelection(template);
    showCommandExecutionToast(t("writer.equationExtras.insertedToast"));
    return true;
  }
  return false;
}
