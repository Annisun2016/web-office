/**
 * 文字组件运行态深水区派发子模块：表格计算、斜线表头、公式转译、OLE 原位激活与 JS 宏
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import {
  createWriterMacroRecorderPanel,
  openDocumentSlimAndBatchModal,
  openWriterMailMergeMappingModal
} from "./FrontierAdvancedUiPanels";
import { isEnglishLocale } from "../i18n";
import { DeepParityDispatchHost } from "./WriterDeepParityDispatch";
import { WriterChineseCurrencyEngine } from "./WriterChineseCurrencyEngine";
import { WriterDiagonalHeaderEngine } from "./WriterDiagonalHeaderEngine";
import { WriterMultiDiagonalHeaderEngine } from "./WriterMultiDiagonalHeaderEngine";
import { WriterTableContinuationEngine } from "./WriterTableContinuationEngine";
import { createFractionAst, renderOmmlAstToWysiwygHtml } from "./WriterWysiwygMathEngine";
import {
  executeRealInPlaceOleActivate,
  executeRealOmmlMathMlTranslate,
  executeRealTableFormulaDepCalc,
  executeRealTableQuickCalculate,
  executeRealOfficeJsMacro
} from "./WriterProofingAndMacroCommands";

function insertSnippet(host: DeepParityDispatchHost, html: string): void {
  if (host.onInsertHtml) host.onInsertHtml(html);
  else host.page.insertAdjacentHTML("beforeend", html);
  host.onCommitMutation();
}

export function dispatchTableMathAndMacroCommands(host: DeepParityDispatchHost): boolean {
  if (dispatchTableCalculationAndHeaders(host)) return true;
  if (dispatchMathOleAndMacro(host)) return true;
  return false;
}

function dispatchTableQuickAndBanner(host: DeepParityDispatchHost, isEn: boolean): boolean {
  const { norm, payloadValue } = host;
  if (norm === "tablecontinuationbanner") {
    const banner = WriterTableContinuationEngine.renderContinuationBanner({ tableId: "tbl_1", title: payloadValue || (isEn ? "Table 1 Summary" : "表1 统计汇总"), totalColumns: 4 });
    insertSnippet(host, banner);
    showCommandExecutionToast(isEn ? "Table continuation banner generated" : "跨页表格（续表）提示行已生成");
    return true;
  }
  if (norm === "tablequickcalculate") {
    executeRealTableQuickCalculate(host.page, payloadValue, host.onCommitMutation);
    return true;
  }
  if (norm === "tableformuladepcalc") {
    executeRealTableFormulaDepCalc(host.page, payloadValue, host.onCommitMutation);
    return true;
  }
  return false;
}

function dispatchTableCalculationAndHeaders(host: DeepParityDispatchHost): boolean {
  const { norm, payloadValue } = host;
  const isEn = isEnglishLocale();
  if (norm === "chinesecurrencyconvert") {
    const rawNum = payloadValue || "1234.56";
    const capital = isEn ? `CNY ${rawNum}` : WriterChineseCurrencyEngine.convertToChineseCurrency(rawNum);
    insertSnippet(host, `<span class="wo-rmb-capital">${capital}</span>`);
    showCommandExecutionToast(isEn ? `Currency formatted: ${capital}` : `人民币大写转换完成: ${capital}`);
    return true;
  }
  if (norm === "diagonalheader") {
    const res = WriterDiagonalHeaderEngine.renderDiagonalHeader({ kind: "single", widthPx: 140, heightPx: 54, labels: isEn ? ["Item", "Amount"] : ["项目", "金额"] });
    insertSnippet(host, res.html);
    showCommandExecutionToast(isEn ? "Diagonal table header generated" : "表格斜线表头已生成");
    return true;
  }
  if (norm === "multidiagonalheader") {
    const res = WriterMultiDiagonalHeaderEngine.layoutHeader({
      type: "three-quadrant", widthPx: 180, heightPx: 72,
      colTitle: isEn ? "Quarter" : "季度", rowTitle: isEn ? "Region" : "地区", diagTitle: isEn ? "Metric" : "指标"
    });
    insertSnippet(host, res.html);
    showCommandExecutionToast(isEn ? "Multi-diagonal table header generated" : "多维多斜线表头已生成");
    return true;
  }
  return dispatchTableQuickAndBanner(host, isEn);
}

function dispatchMathOleAndMacro(host: DeepParityDispatchHost): boolean {
  const { page, norm, payloadValue, onCommitMutation, onInsertHtml } = host;
  const isEn = isEnglishLocale();
  if (norm === "ommlmathmltranslate") {
    executeRealOmmlMathMlTranslate(page, payloadValue, onInsertHtml, onCommitMutation);
    return true;
  }
  if (norm === "wysiwygmathinsert") {
    const ast = createFractionAst("x+1", "2");
    insertSnippet(host, renderOmmlAstToWysiwygHtml(ast));
    showCommandExecutionToast(isEn ? "WYSIWYG equation slot inserted" : "二维所见即所得公式槽位已插入");
    return true;
  }
  if (norm === "inplaceoleactivate") {
    executeRealInPlaceOleActivate(page, onInsertHtml, onCommitMutation);
    return true;
  }
  if (norm === "runjsmacro") {
    executeRealOfficeJsMacro(page, payloadValue, onCommitMutation);
    return true;
  }
  if (norm === "macrorecorderpanel" || norm === "recordmacropanel") {
    if (typeof document !== "undefined") {
      createWriterMacroRecorderPanel(document.body, (jsCode) => {
        if (jsCode.trim()) executeRealOfficeJsMacro(page, jsCode, onCommitMutation);
      });
    }
    return true;
  }
  if (norm === "mailmergemapping" || norm === "mailmergewizard") {
    if (typeof document !== "undefined") {
      openWriterMailMergeMappingModal(["姓名", "部门", "日期"], ["姓名", "部门"], (mapping) => {
        showCommandExecutionToast(isEn ? "Mail merge mapping applied" : `邮件合并映射已应用 (${Object.keys(mapping).length} 项)`);
        onCommitMutation?.();
      });
    }
    return true;
  }
  if (norm === "docslimbatch") {
    if (typeof document !== "undefined") {
      openDocumentSlimAndBatchModal((fileName) => {
        showCommandExecutionToast(isEn ? `Slimmed ${fileName}` : `已完成瘦身处理：${fileName}`);
      });
    }
    return true;
  }
  return false;
}
