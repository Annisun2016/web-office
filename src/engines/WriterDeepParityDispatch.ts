import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale } from "../i18n";
import { WriterSmartParagraphBeautifyEngine } from "./WriterSmartParagraphBeautifyEngine";
import { WriterGovDocSignetBoardEngine } from "./WriterGovDocSignetBoardEngine";
import { WriterPreprintedOverlayEngine } from "./WriterPreprintedOverlayEngine";
import { WriterReferenceCitationEngine } from "./WriterReferenceCitationEngine";
import { WriterChineseTableStyleEngine } from "./WriterChineseTableStyleEngine";
import { WriterHalfFullWidthConverter } from "./WriterHalfFullWidthConverter";
import { WriterDataMaskingEngine } from "./WriterDataMaskingEngine";
import { WriterDynamicSecurityWatermarkEngine } from "./WriterDynamicSecurityWatermarkEngine";
import { WriterTextTableConvertEngine } from "./WriterTextTableConvertEngine";
import { WriterGovDocNumberProofingEngine } from "./WriterGovDocNumberProofingEngine";
import { dispatchGovAndStampCommands } from "./WriterDeepParityGovDispatch";
import { dispatchLayoutAndMicroTypoCommands } from "./WriterDeepParityLayoutDispatch";
import { dispatchTableMathAndMacroCommands } from "./WriterDeepParityTableAndMathDispatch";
import { dispatchSecurityAndInspectionCommands } from "./WriterDeepParitySecurityDispatch";

export interface DeepParityDispatchHost {
  page: HTMLElement;
  norm: string;
  payloadValue?: string;
  onCommitMutation: () => void;
  onInsertHtml?: (html: string) => void;
}

export function transformPageTextNodesInPlace(
  page: HTMLElement,
  mapper: (text: string) => string,
  paragraphLevel = false
): void {
  if (!page.childNodes || page.childNodes.length === 0) {
    page.innerText = mapper(page.innerText || "");
    return;
  }
  if (paragraphLevel && typeof page.querySelectorAll === "function") {
    const blocks = page.querySelectorAll<HTMLElement>("p, li, blockquote");
    if (blocks.length > 0) {
      blocks.forEach((blk) => {
        if (blk.children.length === 0) {
          blk.textContent = mapper(blk.textContent ?? "");
        } else {
          transformDomSubtreeTextNodes(blk, mapper);
        }
      });
      return;
    }
  }
  transformDomSubtreeTextNodes(page, mapper);
}

function transformDomSubtreeTextNodes(root: Node, mapper: (text: string) => string): void {
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.nodeType === 3) {
      const orig = cur.nodeValue ?? "";
      if (orig.trim() !== "") cur.nodeValue = mapper(orig);
      continue;
    }
    const tag = (cur as HTMLElement).tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "SVG") continue;
    for (let i = cur.childNodes.length - 1; i >= 0; i -= 1) {
      stack.push(cur.childNodes[i]);
    }
  }
}

export function dispatchDeepParityCommands(host: DeepParityDispatchHost): boolean {
  if (dispatchSmartTextCommands(host)) return true;
  if (dispatchGovDocCommands(host)) return true;
  if (dispatchCitationAndDataCommands(host)) return true;
  if (dispatchTableAndWatermarkCommands(host)) return true;
  if (dispatchGovAndStampCommands(host)) return true;
  if (dispatchLayoutAndMicroTypoCommands(host)) return true;
  if (dispatchTableMathAndMacroCommands(host)) return true;
  if (dispatchSecurityAndInspectionCommands(host)) return true;
  return false;
}

function dispatchSmartTextCommands(host: DeepParityDispatchHost): boolean {
  const { page, norm, onCommitMutation } = host;
  const isEn = isEnglishLocale();

  if (norm === "smartbeautify" || norm === "clearemptylines" || norm === "indenttwocharacters") {
    transformPageTextNodesInPlace(
      page,
      (raw) =>
        WriterSmartParagraphBeautifyEngine.beautifyText(raw, {
          removeEmptyLines: true,
          mergeBrokenLines: norm !== "indenttwocharacters",
          indentTwoCharacters: true
        }),
      true
    );
    showCommandExecutionToast(isEn ? "Smart paragraph formatting and 2-character indentation applied" : "段落智能排版与两字符缩进整理已完成");
    onCommitMutation();
    return true;
  }

  if (norm === "tofullwidth" || norm === "tohalfwidth") {
    const isFull = norm === "tofullwidth";
    transformPageTextNodesInPlace(page, (raw) =>
      isFull ? WriterHalfFullWidthConverter.toFullWidth(raw) : WriterHalfFullWidthConverter.toHalfWidth(raw)
    );
    showCommandExecutionToast(
      isEn
        ? (isFull ? "Punctuation and characters converted to full-width" : "Punctuation and characters converted to half-width")
        : (isFull ? "标点与字符已转换为全角" : "标点与字符已转换为半角")
    );
    onCommitMutation();
    return true;
  }

  return false;
}

function buildSignetBoardHtmlByLocale(isEn: boolean): string {
  return WriterGovDocSignetBoardEngine.renderSignetBoard(
    isEn
      ? { recipients: ["Provincial and Municipal Governments", "Ministries and Affiliated Agencies"], issuingDepartment: "General Office Secretariat", issueDate: "Issued on March 25, 2026" }
      : { recipients: ["各省、自治区、直辖市人民政府", "国务院各部委、各直属机构"], issuingDepartment: "国务院办公厅秘书一局", issueDate: "2026年3月25日印发" }
  );
}

function dispatchGovDocCommands(host: DeepParityDispatchHost): boolean {
  const { page, norm, onCommitMutation, onInsertHtml } = host;
  const isEn = isEnglishLocale();
  if (norm === "govdocsignetboard") {
    const boardHtml = buildSignetBoardHtmlByLocale(isEn);
    if (onInsertHtml) onInsertHtml(boardHtml);
    else page.insertAdjacentHTML("beforeend", boardHtml);
    showCommandExecutionToast(isEn ? "Official document colophon inserted" : "标准国家公文版记已插入");
    onCommitMutation();
    return true;
  }
  if (norm === "preprintedoverlay") {
    const targetMode = page.classList.contains("wo-preprinted-overlay-active") ? "screenNormal" : "preprintedOverlay";
    WriterPreprintedOverlayEngine.togglePreprintedMode(page, targetMode);
    const msg = targetMode === "preprintedOverlay"
      ? (isEn ? "Preprinted form overlay mode enabled" : "已开启红头公文预印套打模式")
      : (isEn ? "Normal document display mode restored" : "已恢复公文普通显示模式");
    showCommandExecutionToast(msg);
    onCommitMutation();
    return true;
  }
  if (norm === "proofdocnumber") {
    const firstLine = (page.innerText || "").split("\n").find((l) => l.includes("号") || l.includes("No.")) || "";
    const diag = WriterGovDocNumberProofingEngine.proofDocNumber(firstLine);
    const msg = diag.isValid
      ? (isEn ? "Document number complies with standard" : "发文字号符合国家规范")
      : (isEn ? `Document number normalized: ${diag.normalizedText}` : `发文字号已规范化为: ${diag.normalizedText}`);
    showCommandExecutionToast(msg);
    return true;
  }
  return false;
}

function dispatchCitationAndDataCommands(host: DeepParityDispatchHost): boolean {
  const { page, norm, onCommitMutation } = host;
  const isEn = isEnglishLocale();

  if (norm === "compresscitations" || norm === "gbt7714citation") {
    page.innerHTML = WriterReferenceCitationEngine.compressCitationsInText(page.innerHTML);
    showCommandExecutionToast(isEn ? "Consecutive reference citations merged into ranges" : "GB/T 7714 参考文献连续引用已自动范围化合并");
    onCommitMutation();
    return true;
  }

  if (norm === "masksensitivedata") {
    let idTotal = 0;
    let phoneTotal = 0;
    let bankTotal = 0;
    transformPageTextNodesInPlace(page, (raw) => {
      const res = WriterDataMaskingEngine.maskDocumentText(raw, { strategy: "mask" });
      idTotal += res.idCardCount;
      phoneTotal += res.phoneCount;
      bankTotal += res.bankCardCount;
      return res.maskedText;
    });
    showCommandExecutionToast(
      isEn
        ? `Sensitive data masked: ${idTotal} IDs, ${phoneTotal} phones, ${bankTotal} bank cards`
        : `敏感数据脱敏完成: 身份证 ${idTotal} 处, 手机 ${phoneTotal} 处, 银行卡 ${bankTotal} 处`
    );
    onCommitMutation();
    return true;
  }

  return false;
}

function toggleScreenSecurityWatermark(isEn: boolean): void {
  const existing = document.querySelector(".wo-security-watermark-overlay");
  if (existing) {
    existing.remove();
    showCommandExecutionToast(isEn ? "Screen security watermark removed" : "已移除屏幕防截屏安全水印");
    return;
  }
  const overlayHtml = WriterDynamicSecurityWatermarkEngine.generateWatermarkOverlay({
    userName: isEn ? "Confidential User" : "保密人员",
    userCode: "SEC-8801",
    opacity: 0.12
  });
  document.body.insertAdjacentHTML("beforeend", overlayHtml);
  showCommandExecutionToast(isEn ? "Full-screen anti-capture security watermark enabled" : "已启用全屏防翻拍动态密集点阵安全水印");
}

function dispatchTableAndWatermarkCommands(host: DeepParityDispatchHost): boolean {
  const { page, norm, onCommitMutation } = host;
  const isEn = isEnglishLocale();
  if (norm === "threelinetable" || norm === "tablezebrastripes") {
    const tables = page.querySelectorAll("table");
    if (tables.length === 0) {
      showCommandExecutionToast(isEn ? "No table found on current page" : "当前页面未找到可应用样式的表格");
      return true;
    }
    tables.forEach((tbl) => {
      tbl.outerHTML = WriterChineseTableStyleEngine.applyTableClasses(tbl.outerHTML, { enableZebra: norm === "tablezebrastripes", hasSummaryRow: true });
    });
    showCommandExecutionToast(isEn ? "Three-line table and zebra stripe style applied" : "中式财务三线表与斑马纹样式已应用");
    onCommitMutation();
    return true;
  }
  if (norm === "tiledsecuritywatermark" || norm === "screensecuritywatermark") {
    toggleScreenSecurityWatermark(isEn);
    return true;
  }
  if (norm === "texttotsvtable") {
    const res = WriterTextTableConvertEngine.textToTable(page.innerText || "");
    if (res.rows.length > 0) {
      page.innerHTML = res.html;
      showCommandExecutionToast(isEn ? `Converted text to ${res.rows.length}x${res.columnCount} table` : `已将纯文本转换为 ${res.rows.length} 行 ${res.columnCount} 列标准数据表格`);
      onCommitMutation();
    }
    return true;
  }
  return false;
}
