/**
 * 文字组件运行态深水区派发子模块：公文、印章、条码、OFD、合规与简繁转译
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale } from "../i18n";
import { convertTextByOfficialWordDic } from "./WoTcscAndSpellEngine";
import { DeepParityDispatchHost, transformPageTextNodesInPlace } from "./WriterDeepParityDispatch";
import { generateOfficialDocumentTemplateHtml, type OfficialDocConfig } from "./WriterOfficialDocumentEngine";
import { WriterOfficialStampEngine } from "./WriterOfficialStampEngine";
import { WriterJointSealAlignmentEngine } from "./WriterJointSealAlignmentEngine";
import { WriterOfficialDocQrTrackerEngine } from "./WriterOfficialDocQrTrackerEngine";
import { WriterDocSignOffAlignEngine } from "./WriterDocSignOffAlignEngine";
import { WriterDocGridSnappingEngine, GBT9704_OFFICIAL_GRID } from "./WriterDocGridSnappingEngine";
import { WriterExamSealingLineEngine } from "./WriterExamSealingLineEngine";
import { WriterOfdPackageEngine } from "./WriterOfdPackageEngine";
import { WriterPoliticalComplianceEngine } from "./WriterPoliticalComplianceEngine";
import { WriterTraditionalSimplifiedEngine } from "./WriterTraditionalSimplifiedEngine";
import { WriterArcStampLayoutEngine } from "./WriterArcStampLayoutEngine";
import { WriterBarcodeAndQrEngine } from "./WriterBarcodeAndQrEngine";
import { WriterBarcodeEngine } from "./WriterBarcodeEngine";
import { executeRealProofDocNumber } from "./WriterProofingAndMacroCommands";

function insertSnippet(host: DeepParityDispatchHost, html: string): void {
  if (host.onInsertHtml) host.onInsertHtml(html);
  else host.page.insertAdjacentHTML("beforeend", html);
  host.onCommitMutation();
}

export function dispatchGovAndStampCommands(host: DeepParityDispatchHost): boolean {
  if (host.norm === "proofdocnumber") {
    executeRealProofDocNumber(host.page, host.onCommitMutation);
    return true;
  }
  if (dispatchOfficialDocAndGrid(host)) return true;
  if (dispatchStampAndBarcode(host)) return true;
  if (dispatchComplianceAndScript(host)) return true;
  return false;
}

function buildDefaultOfficialDocSample(payloadValue?: string): OfficialDocConfig {
  if (isEnglishLocale()) {
    return {
      issuerLogoText: payloadValue || "Official Notice of the General Office",
      documentNumber: "Doc No. [2026] 1",
      title: "Notice on Advancing Digital Administration",
      primaryRecipient: "All Provincial and Municipal Departments",
      bodyParagraphs: ["The following notice is hereby issued regarding digital administration:"],
      issuingAuthority: "General Office",
      issuingDate: "March 25, 2026",
      printOffice: "Secretariat of the General Office",
      printDate: "March 25, 2026"
    };
  }
  return {
    issuerLogoText: payloadValue || "中华人民共和国国务院办公厅文件",
    documentNumber: "国办发〔2026〕1号",
    title: "关于推进数字政务建设的通知",
    primaryRecipient: "各省、自治区、直辖市人民政府",
    bodyParagraphs: ["现就推进数字政务建设有关事项通知如下："],
    issuingAuthority: "国务院办公厅",
    issuingDate: "2026年3月25日",
    printOffice: "国务院办公厅秘书局",
    printDate: "2026年3月25日"
  };
}

function dispatchSealingAndOfdCommands(host: DeepParityDispatchHost, isEn: boolean): boolean {
  const { page, norm } = host;
  if (norm === "examsealingline") {
    const html = WriterExamSealingLineEngine.generateSealingLineHtml({ position: "left", pageWidthPx: 794, pageHeightPx: 1123 });
    insertSnippet(host, html);
    showCommandExecutionToast(isEn ? "Exam sealing line generated" : "考卷密封线与装订填空栏已生成");
    return true;
  }
  if (norm === "exportofdpackage") {
    const pkg = WriterOfdPackageEngine.generateOfdPackage(
      { docId: "doc_1", title: isEn ? "Official Archive" : "公文归档", author: "Web Office", creationDate: new Date().toISOString() },
      [{ pageId: 1, widthMm: 210, heightMm: 297, textObjects: [{ id: "t1", x: 28, y: 37, size: 5.5, text: page.innerText || "" }] }]
    );
    const partCount = Object.keys(pkg.files).length;
    showCommandExecutionToast(isEn ? `OFD archive package generated (${partCount} core parts)` : `国标 OFD 归档包已生成（${partCount} 个核心部件）`);
    return true;
  }
  return false;
}

function dispatchOfficialDocAndGrid(host: DeepParityDispatchHost): boolean {
  const { page, norm, payloadValue } = host;
  const isEn = isEnglishLocale();
  if (norm === "officialdoctemplate") {
    insertSnippet(host, generateOfficialDocumentTemplateHtml(buildDefaultOfficialDocSample(payloadValue)));
    showCommandExecutionToast(isEn ? "Official document template inserted" : "GB/T 9704-2012 党政机关公文模板已插入");
    return true;
  }
  if (norm === "docgridsnapping") {
    const lines = (page.innerText || (isEn ? "Document Grid Text" : "公文网格正文")).split("\n");
    const pages = WriterDocGridSnappingEngine.alignTextToDocGrid(lines, GBT9704_OFFICIAL_GRID);
    if (pages.length > 0) insertSnippet(host, WriterDocGridSnappingEngine.renderGridPageHtml(pages[0], GBT9704_OFFICIAL_GRID));
    showCommandExecutionToast(isEn ? "Official 22x28 character grid snapping applied" : "公文物理字符网格（22行×28字）吸附排版已应用");
    return true;
  }
  if (norm === "docsignoffalign") {
    const layout = WriterDocSignOffAlignEngine.layoutSignOff({
      documentNumber: isEn ? "Doc No. [2026] 12" : "国办发〔2026〕12号",
      signers: isEn ? [{ name: "John Doe" }, { name: "Jane Smith" }] : [{ name: "张三" }, { name: "李四" }],
      containerWidthPx: 590
    });
    insertSnippet(host, layout.html);
    showCommandExecutionToast(isEn ? "Document number and sign-off alignment inserted" : "发文字号与多签发人对称排布已插入");
    return true;
  }
  return dispatchSealingAndOfdCommands(host, isEn);
}

function dispatchQrAndBarcodeCommands(host: DeepParityDispatchHost, isEn: boolean): boolean {
  const { norm, payloadValue } = host;
  if (norm === "officialdocqr") {
    const qr = WriterOfficialDocQrTrackerEngine.buildOfficialDocQr({
      docId: "gov-2026-001",
      issuingAuthority: isEn ? "General Office" : "国务院办公厅",
      docNumber: isEn ? "Doc [2026] 1" : "国办发〔2026〕1号",
      title: isEn ? "Official Document QR" : "电子公文防伪追溯码",
      signDate: "20260325"
    });
    insertSnippet(host, `<div class="wo-doc-qr">${qr.svgXml}</div>`);
    showCommandExecutionToast(isEn ? "Official traceability QR code inserted" : "电子公文防伪追溯二维码已插入");
    return true;
  }
  if (norm === "insertbarcode128" || norm === "insertbarcodeandqr") {
    const codeText = payloadValue || "WO20260001";
    const svg = norm === "insertbarcode128"
      ? WriterBarcodeEngine.generateBarcodeSvg(codeText)
      : WriterBarcodeAndQrEngine.generateBarcode({ type: "CODE128", content: codeText }).svgXml;
    insertSnippet(host, `<div class="wo-barcode">${svg}</div>`);
    showCommandExecutionToast(isEn ? `Vector barcode inserted: ${codeText}` : `矢量条码已插入: ${codeText}`);
    return true;
  }
  return false;
}

function dispatchStampAndBarcode(host: DeepParityDispatchHost): boolean {
  const { norm, payloadValue } = host;
  const isEn = isEnglishLocale();
  if (norm === "officialstamp") {
    const svg = WriterOfficialStampEngine.generateStampSvg({ companyName: payloadValue || (isEn ? "Official Organization Seal" : "示例机关单位印章"), sizePx: 140 });
    insertSnippet(host, `<div class="wo-official-stamp">${svg}</div>`);
    showCommandExecutionToast(isEn ? "Official seal inserted" : "红头公章已插入");
    return true;
  }
  if (norm === "jointsealalignment") {
    const authorities = isEn ? [{ name: "Agency A" }, { name: "Agency B" }, { name: "Agency C" }] : [{ name: "甲机关" }, { name: "乙机关" }, { name: "丙机关" }];
    const res = WriterJointSealAlignmentEngine.layoutJointSeals({ authorities, dateText: isEn ? "March 25, 2026" : "2026年3月25日" });
    insertSnippet(host, res.html);
    showCommandExecutionToast(isEn ? "Joint multi-agency seal grid arranged" : "联合行文多发文机关印章网格已排布");
    return true;
  }
  if (norm === "arcstamplayout") {
    const res = WriterArcStampLayoutEngine.renderArcStampSvg({ text: payloadValue || (isEn ? "DEMONSTRATION AUTHORITY" : "中华人民共和国示范单位"), radiusPx: 64 });
    insertSnippet(host, `<div class="wo-arc-stamp">${res.svgMarkup}</div>`);
    showCommandExecutionToast(isEn ? "Polar arc seal vector graphic generated" : "极坐标弧形印章矢量图已生成");
    return true;
  }
  return dispatchQrAndBarcodeCommands(host, isEn);
}

function applyComplianceAction(page: HTMLElement, isFix: boolean, isEn: boolean, onCommit: () => void): void {
  if (isFix) {
    let fixedCount = 0;
    transformPageTextNodesInPlace(page, (raw) => {
      const fixed = WriterPoliticalComplianceEngine.autoFixText(raw);
      fixedCount += fixed.fixedCount;
      return fixed.fixedText;
    });
    onCommit();
    showCommandExecutionToast(isEn ? `Terminology compliance auto-fixed (${fixedCount} items)` : `政务公文规范词库已自动修正 ${fixedCount} 处`);
    return;
  }
  const report = WriterPoliticalComplianceEngine.inspectText(page.innerText || "");
  const msg = report.isCompliant
    ? (isEn ? "Compliance check passed with zero issues" : "政务公文合规校对通过，未发现违规表述")
    : (isEn ? `Compliance check found ${report.totalIssues} issues (${report.criticalCount} critical)` : `合规校对发现 ${report.totalIssues} 处问题（严重 ${report.criticalCount} 处）`);
  showCommandExecutionToast(msg);
}

function dispatchComplianceAndScript(host: DeepParityDispatchHost): boolean {
  const { page, norm, payloadValue, onCommitMutation } = host;
  const isEn = isEnglishLocale();
  if (norm === "politicalcompliancecheck" || norm === "politicalcompliancefix") {
    applyComplianceAction(page, norm === "politicalcompliancefix", isEn, onCommitMutation);
    return true;
  }
  if (norm === "tosimplifiedchinese" || norm === "totraditionalchinese" || norm === "scriptvariantconvert") {
    const dir = norm === "totraditionalchinese" || payloadValue === "zh-TW" ? "sc2tc" : "tc2sc";
    let totalChanged = 0;
    transformPageTextNodesInPlace(page, (raw) => {
      const officialRes = convertTextByOfficialWordDic(raw, dir, true);
      if (officialRes.changedCount > 0) { totalChanged += officialRes.changedCount; return officialRes.convertedText; }
      const fallback = WriterTraditionalSimplifiedEngine.convert(raw, { targetVariant: dir === "sc2tc" ? "zh-TW" : "zh-CN", convertRegionalTerms: true });
      totalChanged += fallback.termReplacements + fallback.charReplacements;
      return fallback.convertedText;
    });
    onCommitMutation();
    showCommandExecutionToast(isEn ? `Script conversion completed (${totalChanged} items converted)` : `两岸简繁与词汇转换完成（共转换 ${totalChanged} 处）`);
    return true;
  }
  return false;
}
