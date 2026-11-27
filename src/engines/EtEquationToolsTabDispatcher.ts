/**
 * 电子表格 (ET) 公式工具上下文选项卡 (CT_EquationTools) 派发器
 * 对齐 dist/shell_bundle.json 中 3 个功能组 16 个控件
 */

export type EtEquationFormatMode = "professional" | "linear" | "normal_text";

export interface IEtEquationToolsContext {
  formatMode: EtEquationFormatMode;
  latexExpression: string;
  insertedStructures: string[];
}

const STRUCTURE_TEMPLATES: Record<string, string> = {
  equationfractiongallery: "\\frac{a}{b}",
  equationscriptgallery: "x^{2}",
  equationradicalgallery: "\\sqrt{x}",
  equationintegralgallery: "\\int_{a}^{b} f(x)dx",
  equationlargeoperatorgallery: "\\sum_{i=1}^{n} x_i",
  equationdelimitergallery: "\\left( x \\right)",
  equationfunctiongallery: "\\sin(x)",
  equationaccentgallery: "\\hat{x}",
  equationlimitgallery: "\\lim_{x \\to 0}",
  equationoperatorgallery: "\\pm",
  equationmatrixgallery: "\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}"
};

export class EtEquationToolsTabDispatcher {
  public static dispatch(
    ctx: IEtEquationToolsContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (norm === "equationprofessional") {
      ctx.formatMode = "professional";
      return true;
    }
    if (norm === "equationlinearformat") {
      ctx.formatMode = "linear";
      return true;
    }
    if (norm === "equationnormaltext") {
      ctx.formatMode = "normal_text";
      return true;
    }
    if (norm === "equationinsertgallery" || norm === "equationsymbolsinsertgallery") {
      const token = payloadValue || "\\alpha + \\beta";
      ctx.latexExpression = `${ctx.latexExpression} ${token}`.trim();
      return true;
    }
    const tpl = STRUCTURE_TEMPLATES[norm];
    if (tpl) {
      const snippet = payloadValue || tpl;
      ctx.insertedStructures.push(norm);
      ctx.latexExpression = `${ctx.latexExpression} ${snippet}`.trim();
      return true;
    }
    return false;
  }
}
