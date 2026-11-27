/**
 * 文字组件运行态深水区派发子模块：中文微排版、大纲阅读、拼版与文本框流
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale } from "../i18n";
import { DeepParityDispatchHost, transformPageTextNodesInPlace } from "./WriterDeepParityDispatch";
import { refreshCrossReferencesInDom } from "./WriterCaptionAndCrossReferenceEngine";
import { WriterChineseListNumberingEngine } from "./WriterChineseListNumberingEngine";
import { WriterChineseNumberingCascadeEngine } from "./WriterChineseNumberingCascadeEngine";
import { WriterChinesePageNumberingEngine } from "./WriterChinesePageNumberingEngine";
import { WriterChineseTextToolboxEngine } from "./WriterChineseTextToolboxEngine";
import { WriterEmphasisMarkEngine } from "./WriterEmphasisMarkEngine";
import { WriterEnclosedCharacterEngine } from "./WriterEnclosedCharacterEngine";
import { generateGenkoSheetSvg, DEFAULT_GENKO_CONFIG } from "./WriterGenkoSheetEngine";
import { WriterLinkedTextBoxEngine } from "./WriterLinkedTextBoxEngine";
import { applyRestartNumberingAt, findEnclosingListAndItem } from "./WriterListContinuationEngine";
import { collectOutlineNodes } from "./WriterNavigationOutlineEngine";
import { WriterPhoneticPolyphoneEngine } from "./WriterPhoneticPolyphoneEngine";
import {
  executeRealBookletImposition,
  executeRealBookReadingMode,
  executeRealHeadingCollapse
} from "./WriterProofingAndMacroCommands";
import { WriterRareCharacterEngine } from "./WriterRareCharacterEngine";
import { WriterTateChuYokoEngine } from "./WriterTateChuYokoEngine";
import { linkTextBoxes } from "./WriterTextBoxFlowEngine";
import { WriterTwoLineInOneEngine } from "./WriterTwoLineInOneEngine";

function insertSnippet(host: DeepParityDispatchHost, html: string): void {
  if (host.onInsertHtml) host.onInsertHtml(html);
  else host.page.insertAdjacentHTML("beforeend", html);
  host.onCommitMutation();
}

export function dispatchLayoutAndMicroTypoCommands(host: DeepParityDispatchHost): boolean {
  if (dispatchChineseTypography(host)) return true;
  if (dispatchListAndOutline(host)) return true;
  if (dispatchReadingAndTextBoxFlow(host)) return true;
  return false;
}

function dispatchMicroTypoMarks(host: DeepParityDispatchHost): boolean {
  const { norm, payloadValue } = host;
  const isEn = isEnglishLocale();
  if (norm === "insertemphasismark" || (norm === "emphasismark" && Boolean(payloadValue))) {
    insertSnippet(host, WriterEmphasisMarkEngine.renderEmphasisText(payloadValue || (isEn ? "Key Text" : "重点内容"), "dot"));
    showCommandExecutionToast(isEn ? "Emphasis marks inserted" : "中文着重号排版已插入");
    return true;
  }
  if (norm === "enclosedcharacter") {
    insertSnippet(host, WriterEnclosedCharacterEngine.renderEnclosedCharacter({ text: payloadValue || "1", shape: "circle" }).html);
    showCommandExecutionToast(isEn ? "Enclosed character inserted" : "带圈字符已插入");
    return true;
  }
  if (norm === "twolineinone") {
    insertSnippet(
      host,
      WriterTwoLineInOneEngine.renderTwoLineInOne({
        firstLineText: payloadValue || (isEn ? "Top" : "双行"),
        secondLineText: isEn ? "Sub" : "合一",
        brackets: "parentheses"
      }).html
    );
    showCommandExecutionToast(isEn ? "Two-lines-in-one layout inserted" : "双行合一排版已插入");
    return true;
  }
  if (norm === "tatechuyoko") {
    insertSnippet(host, WriterTateChuYokoEngine.renderTateChuYokoHtml(payloadValue || (isEn ? "2026" : "2026年")));
    showCommandExecutionToast(isEn ? "Horizontal-in-vertical layout applied" : "竖排纵中横排版已应用");
    return true;
  }
  return false;
}

function dispatchChineseTypography(host: DeepParityDispatchHost): boolean {
  const { page, norm, payloadValue, onCommitMutation } = host;
  const isEn = isEnglishLocale();
  if (norm === "chinesetexttoolbox") {
    transformPageTextNodesInPlace(
      page,
      (raw) => WriterChineseTextToolboxEngine.oneClickFormatChineseDocument(raw.split("\n")).paragraphs.join("\n"),
      true
    );
    onCommitMutation();
    showCommandExecutionToast(isEn ? "One-click text cleanup completed" : "中文排版文字工具箱一键智能规整已完成");
    return true;
  }
  if (dispatchMicroTypoMarks(host)) return true;
  if (norm === "phoneticpolyphone") {
    insertSnippet(host, WriterPhoneticPolyphoneEngine.generateRubyHtml(payloadValue || (isEn ? "Ruby" : "银行行走")));
    showCommandExecutionToast(isEn ? "Phonetic guide generated" : "多音字上下文消歧注音已生成");
    return true;
  }
  if (norm === "rarecharacterwrap") {
    if (!page.childNodes || page.childNodes.length === 0) {
      page.innerHTML = WriterRareCharacterEngine.wrapRareCharacters(page.innerText || "");
    } else if (typeof document !== "undefined") {
      page.querySelectorAll<HTMLElement>("p, li, span").forEach((el) => {
        if (el.children.length === 0 && el.textContent) {
          el.innerHTML = WriterRareCharacterEngine.wrapRareCharacters(el.textContent);
        }
      });
    }
    onCommitMutation();
    showCommandExecutionToast(isEn ? "Rare and PUA character fallback applied" : "生僻字与 PUA 字符基线保真包裹已应用");
    return true;
  }
  return false;
}

function dispatchOutlineAndRefRefresh(host: DeepParityDispatchHost, isEn: boolean): boolean {
  const { page, norm } = host;
  if (norm === "refreshcrossreferences") {
    const updated = refreshCrossReferencesInDom(page);
    showCommandExecutionToast(isEn ? `Captions and cross-references refreshed (${updated} updated)` : `图表题注与交叉引用已刷新（更新 ${updated} 处）`);
    return true;
  }
  if (norm === "restartlistnumbering") {
    const firstLi = page.querySelector("li");
    const found = firstLi ? findEnclosingListAndItem(firstLi) : null;
    if (found) applyRestartNumberingAt(page, found.itemElement, 1);
    showCommandExecutionToast(isEn ? "List numbering restarted" : "多级列表已重新开始编号");
    return true;
  }
  if (norm === "headingcollapse") {
    executeRealHeadingCollapse(page, host.onCommitMutation);
    return true;
  }
  if (norm === "navigationoutlinecollect") {
    const nodes = collectOutlineNodes(page);
    showCommandExecutionToast(isEn ? `Document outline extracted (${nodes.length} nodes)` : `文档大纲已提取（共 ${nodes.length} 个章节节点）`);
    return true;
  }
  return false;
}

function dispatchListAndOutline(host: DeepParityDispatchHost): boolean {
  const { norm, payloadValue } = host;
  const isEn = isEnglishLocale();
  if (norm === "chineselistnumbering") {
    const label = isEn ? "I" : WriterChineseListNumberingEngine.formatNumber(1, "heavenly-stems");
    insertSnippet(host, isEn ? `<p>${label}. List Item</p>` : `<p>${label}、列表项</p>`);
    showCommandExecutionToast(isEn ? "Traditional list numbering inserted" : "中文传统天干地支/章节编号已插入");
    return true;
  }
  if (norm === "chinesenumberingcascade") {
    const next = WriterChineseNumberingCascadeEngine.handleEnterKey(payloadValue || (isEn ? "1. Overview" : "一、总则"));
    insertSnippet(host, `<p>${next.insertPrefix}</p>`);
    showCommandExecutionToast(isEn ? "Cascading multilevel numbering incremented" : "公文多级大写序号级联递增已执行");
    return true;
  }
  if (norm === "chinesepagenumbering") {
    const footer = WriterChinesePageNumberingEngine.renderPageNumberFooter({ currentPage: 1, totalPages: 1, format: "hyphen", alignment: "mirror-outside" });
    insertSnippet(host, footer);
    showCommandExecutionToast(isEn ? "Hyphenated page number inserted" : "中式公文页码已插入");
    return true;
  }
  return dispatchOutlineAndRefRefresh(host, isEn);
}

function dispatchReadingAndTextBoxFlow(host: DeepParityDispatchHost): boolean {
  const { page, norm, onCommitMutation } = host;
  const isEn = isEnglishLocale();
  if (norm === "bookreadingmode") {
    executeRealBookReadingMode(page);
    return true;
  }
  if (norm === "bookletimposition") {
    executeRealBookletImposition(page, onCommitMutation);
    return true;
  }
  if (norm === "genkosheetoverlay") {
    const svg = generateGenkoSheetSvg({ ...DEFAULT_GENKO_CONFIG, isEnabled: true }, 24, 24);
    insertSnippet(host, `<div class="wo-genko-sheet">${svg}</div>`);
    showCommandExecutionToast(isEn ? "Manuscript grid generated" : "标准稿纸网格已生成");
    return true;
  }
  if (norm === "linkedtextboxflow") {
    const flow = WriterLinkedTextBoxEngine.flowTextThroughChain(
      page.innerText || (isEn ? "Linked text box content" : "链式文本框内容"),
      [{ id: "tb_1", capacityChars: 40, nextBoxId: "tb_2" }, { id: "tb_2", capacityChars: 40 }]
    );
    const boxes = page.querySelectorAll<HTMLElement>("[data-wo-textbox]");
    if (boxes.length >= 2) linkTextBoxes(boxes[0], boxes[1]);
    const rendered = flow.allocations
      .map((box) => WriterLinkedTextBoxEngine.renderBoxHtml(box.boxId, box.content, flow.hasOverflow))
      .join("");
    insertSnippet(host, rendered);
    showCommandExecutionToast(isEn ? "Linked text box overflow layout applied" : "多文本框链式串联与溢流排版已执行");
    return true;
  }
  return false;
}
