import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { formatListMarkerText } from "./typo/TypoListMarker";
import {
  adjustSelectedOutlineItemLevels,
  clearOutlineAndCustomAttrs,
  clearPageHeadingOutlineMarkers,
  parseCustomNumberedFromElement,
  parseOutlineSpecFromElement,
  refreshCustomNumberedListDom,
  refreshOutlineListDom,
  refreshPageHeadingOutlineMarkers
} from "./OutlineNumberingDom";
import { hasLinkedHeadingStyles, type OutlineLevelSpec } from "./OutlineNumberingModel";
import { openBulletsNumberingDialog, type CurrentListState, type ListFormatChoice } from "./WriterBulletsNumberingDialog";
import { openWriterParagraphDialog } from "./WriterParagraphDialog";
import { openWriterTabsDialog } from "./WriterTabsDialog";
import { isAutoNumberingEnabled, setAutoNumberingEnabled } from "./WriterAutoCorrectAndFields";
import {
  getSelectedBlockElements,
  mutateSelectedBlocksCss,
  selectNodeAndSaveRange
} from "./WriterSelectionEngine";

interface WoListSpec {
  isRemoveOnly: boolean;
  isCustomModal: boolean;
  listTag: "ol" | "ul";
  styleCode: string;
  displayZh: string;
  leftIndentTw?: number;
  firstLineIndentTw?: number;
}

const HEADING_STYLE_BY_LEVEL: Record<number, { fontSize: string; fontWeight: string; color: string; margin: string }> = {
  1: { fontSize: "22pt", fontWeight: "700", color: "#1f2329", margin: "16px 0 8px" },
  2: { fontSize: "18pt", fontWeight: "700", color: "#1e40af", margin: "14px 0 6px" },
  3: { fontSize: "15pt", fontWeight: "600", color: "#1d4ed8", margin: "12px 0 6px" },
  4: { fontSize: "13pt", fontWeight: "600", color: "#2563eb", margin: "10px 0 4px" },
  5: { fontSize: "11pt", fontWeight: "600", color: "#3b82f6", margin: "8px 0 4px" },
  6: { fontSize: "10.5pt", fontWeight: "600", color: "#64748b", margin: "6px 0 4px" }
};

const LINE_SPACING_STEP = 0.2;
const MIN_LINE_SPACING = 1.0;
const MAX_LINE_SPACING = 3.5;
const DEFAULT_LINE_SPACING = 1.65;
const INDENT_STEP_PX = 28;
const MAX_BLOCK_INDENT_PX = 560;

interface PresetPatternRule {
  tokens: readonly string[];
  styleCode: string;
  labelKey: string;
  leftIndentTw: number;
  firstLineIndentTw: number;
}

const NUMBERING_PRESET_RULES: readonly PresetPatternRule[] = [
  { tokens: ["cnparen", "cn-fullparen", "（一）", "中文括号"], styleCode: "num-cn-fullparen", labelKey: "writer.bulletsNumbering.numCnFullParen", leftIndentTw: 0, firstLineIndentTw: 420 },
  { tokens: ["fullparen", "both-paren", "bothparen", "(1)"], styleCode: "num-both-paren", labelKey: "writer.bulletsNumbering.numBothParen", leftIndentTw: 425, firstLineIndentTw: -425 },
  { tokens: ["circle", "带圈", "①"], styleCode: "num-circle", labelKey: "writer.listAndParagraph.numCircle", leftIndentTw: 0, firstLineIndentTw: 400 },
  { tokens: ["paren", "括号", "1)"], styleCode: "num-paren", labelKey: "writer.listAndParagraph.numParen", leftIndentTw: 425, firstLineIndentTw: -425 },
  { tokens: ["chinese", "一、", "中文"], styleCode: "num-chinese", labelKey: "writer.listAndParagraph.numChinese", leftIndentTw: 0, firstLineIndentTw: 420 },
  { tokens: ["roman", "罗马"], styleCode: "num-roman", labelKey: "writer.listAndParagraph.numRoman", leftIndentTw: 425, firstLineIndentTw: -425 },
  { tokens: ["upperalpha", "大写字母"], styleCode: "num-upper-alpha", labelKey: "writer.listAndParagraph.numUpperAlpha", leftIndentTw: 425, firstLineIndentTw: -425 },
  { tokens: ["loweralpha", "小写字母", "a.b.c"], styleCode: "num-lower-alpha", labelKey: "writer.listAndParagraph.numLowerAlpha", leftIndentTw: 425, firstLineIndentTw: -425 }
];

const BULLET_PRESET_RULES: readonly PresetPatternRule[] = [
  { tokens: ["circle", "空心", "○"], styleCode: "bullet-circle", labelKey: "writer.listAndParagraph.bulletCircle", leftIndentTw: 420, firstLineIndentTw: -420 },
  { tokens: ["square", "方块", "■"], styleCode: "bullet-square", labelKey: "writer.listAndParagraph.bulletSquare", leftIndentTw: 420, firstLineIndentTw: -420 },
  { tokens: ["diamond", "菱形", "◆"], styleCode: "bullet-diamond", labelKey: "writer.listAndParagraph.bulletDiamond", leftIndentTw: 420, firstLineIndentTw: -420 },
  { tokens: ["arrow", "箭头", "➢"], styleCode: "bullet-arrow", labelKey: "writer.listAndParagraph.bulletArrow", leftIndentTw: 420, firstLineIndentTw: -420 },
  { tokens: ["check", "对勾", "✓", "✔"], styleCode: "bullet-check", labelKey: "writer.listAndParagraph.bulletCheck", leftIndentTw: 420, firstLineIndentTw: -420 },
  { tokens: ["star", "★", "✧", "星"], styleCode: "bullet-star", labelKey: "writer.bulletsNumbering.customBullet", leftIndentTw: 420, firstLineIndentTw: -420 }
];

function isListRemovePayload(combinedText: string, noneToken: string): boolean {
  return (
    combinedText.includes(noneToken) ||
    combinedText.endsWith("|none") ||
    combinedText.endsWith(" none") ||
    combinedText.endsWith("|无") ||
    combinedText.includes("__无")
  );
}

function resolveNumberingListSpec(combinedText: string, hasExplicitSubPayload: boolean): WoListSpec {
  if (combinedText.includes("morenumbering") || combinedText.includes("custom") || combinedText.includes("其他编号") || combinedText.includes("自定义")) {
    return { isRemoveOnly: false, isCustomModal: true, listTag: "ol", styleCode: "num-arabic", displayZh: t("writer.listAndParagraph.numCustom") };
  }
  if (hasExplicitSubPayload && isListRemovePayload(combinedText, "numbering_none")) {
    return { isRemoveOnly: true, isCustomModal: false, listTag: "ol", styleCode: "", displayZh: t("writer.listAndParagraph.numNone") };
  }
  const hit = NUMBERING_PRESET_RULES.find((rule) => rule.tokens.some((tok) => combinedText.includes(tok)));
  if (hit) {
    return { isRemoveOnly: false, isCustomModal: false, listTag: "ol", styleCode: hit.styleCode, displayZh: t(hit.labelKey), leftIndentTw: hit.leftIndentTw, firstLineIndentTw: hit.firstLineIndentTw };
  }
  return { isRemoveOnly: false, isCustomModal: false, listTag: "ol", styleCode: "num-arabic", displayZh: t("writer.listAndParagraph.numArabic"), leftIndentTw: 425, firstLineIndentTw: -425 };
}

function resolveBulletListSpec(combinedText: string, hasExplicitSubPayload: boolean): WoListSpec {
  if (combinedText.includes("morebullets") || combinedText.includes("custom") || combinedText.includes("自定义")) {
    return { isRemoveOnly: false, isCustomModal: true, listTag: "ul", styleCode: "bullet-disc", displayZh: t("writer.listAndParagraph.bulletCustom") };
  }
  if (hasExplicitSubPayload && isListRemovePayload(combinedText, "bullet_none")) {
    return { isRemoveOnly: true, isCustomModal: false, listTag: "ul", styleCode: "", displayZh: t("writer.listAndParagraph.bulletNone") };
  }
  const hit = BULLET_PRESET_RULES.find((rule) => rule.tokens.some((tok) => combinedText.includes(tok)));
  if (hit) {
    return { isRemoveOnly: false, isCustomModal: false, listTag: "ul", styleCode: hit.styleCode, displayZh: t(hit.labelKey), leftIndentTw: hit.leftIndentTw, firstLineIndentTw: hit.firstLineIndentTw };
  }
  return { isRemoveOnly: false, isCustomModal: false, listTag: "ul", styleCode: "bullet-disc", displayZh: t("writer.listAndParagraph.bulletDisc"), leftIndentTw: 420, firstLineIndentTw: -420 };
}

function flattenNestedBlockInsideLi(liElement: HTMLElement): void {
  const innerHeadingOrPara = liElement.querySelector<HTMLElement>(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > p");
  if (!innerHeadingOrPara) return;
  const origTag = innerHeadingOrPara.tagName.toLowerCase();
  liElement.dataset.woOrigTag = origTag;
  const computed = window.getComputedStyle(innerHeadingOrPara);
  liElement.style.fontSize = innerHeadingOrPara.style.fontSize || computed.fontSize;
  liElement.style.fontWeight = innerHeadingOrPara.style.fontWeight || computed.fontWeight;
  liElement.style.color = innerHeadingOrPara.style.color || computed.color;
  const alignVal = innerHeadingOrPara.style.textAlign || computed.textAlign;
  if (alignVal) {
    liElement.style.textAlign = alignVal;
    liElement.style.listStylePosition = alignVal === "center" ? "inside" : "outside";
  }
  while (innerHeadingOrPara.firstChild) {
    liElement.insertBefore(innerHeadingOrPara.firstChild, innerHeadingOrPara);
  }
  innerHeadingOrPara.remove();
}

function convertBlockElementToLi(sourceBlock: HTMLElement): HTMLLIElement {
  const liEl = document.createElement("li");
  const origTag = sourceBlock.tagName.toLowerCase();
  liEl.dataset.woOrigTag = origTag;
  const headingMatch = origTag.match(/^h([1-6])$/);
  if (headingMatch) {
    liEl.dataset.woOutlineLevel = headingMatch[1];
  } else if (sourceBlock.dataset.woOutlineLevel) {
    liEl.dataset.woOutlineLevel = sourceBlock.dataset.woOutlineLevel;
  }
  if (sourceBlock.dataset.woStyleId) liEl.dataset.woStyleId = sourceBlock.dataset.woStyleId;
  const computed = window.getComputedStyle(sourceBlock);
  if (origTag.startsWith("h") || sourceBlock.style.fontSize) {
    liEl.style.fontSize = sourceBlock.style.fontSize || computed.fontSize;
  }
  if (origTag.startsWith("h") || sourceBlock.style.fontWeight) {
    liEl.style.fontWeight = sourceBlock.style.fontWeight || computed.fontWeight;
  }
  if (sourceBlock.style.fontFamily) liEl.style.fontFamily = sourceBlock.style.fontFamily;
  if (origTag.startsWith("h") || sourceBlock.style.color) {
    liEl.style.color = sourceBlock.style.color || computed.color;
  }
  if (sourceBlock.style.lineHeight) liEl.style.lineHeight = sourceBlock.style.lineHeight;
  if (origTag.startsWith("h") || sourceBlock.style.marginTop) {
    liEl.style.marginTop = sourceBlock.style.marginTop || computed.marginTop;
  }
  if (origTag.startsWith("h") || sourceBlock.style.marginBottom) {
    liEl.style.marginBottom = sourceBlock.style.marginBottom || computed.marginBottom;
  }
  const alignVal = sourceBlock.style.textAlign;
  if (alignVal) {
    liEl.style.textAlign = alignVal;
    liEl.style.listStylePosition = alignVal === "center" ? "inside" : "outside";
  }
  while (sourceBlock.firstChild) {
    liEl.appendChild(sourceBlock.firstChild);
  }
  return liEl;
}

function copyRestoredBlockStylesFromLi(liEl: HTMLElement, restoredBlock: HTMLElement): void {
  if (liEl.style.fontSize) restoredBlock.style.fontSize = liEl.style.fontSize;
  if (liEl.style.fontWeight) restoredBlock.style.fontWeight = liEl.style.fontWeight;
  if (liEl.style.fontFamily) restoredBlock.style.fontFamily = liEl.style.fontFamily;
  if (liEl.style.color) restoredBlock.style.color = liEl.style.color;
  if (liEl.style.textAlign) restoredBlock.style.textAlign = liEl.style.textAlign;
  if (liEl.style.lineHeight) restoredBlock.style.lineHeight = liEl.style.lineHeight;
  if (liEl.style.marginTop) restoredBlock.style.marginTop = liEl.style.marginTop;
  if (liEl.style.marginBottom) restoredBlock.style.marginBottom = liEl.style.marginBottom;
  if (liEl.dataset.woStyleId) restoredBlock.dataset.woStyleId = liEl.dataset.woStyleId;
}

const OL_CODE_TO_STYLE_TYPE: Readonly<Record<string, string>> = {
  "num-arabic": "decimal",
  "num-paren": "wo-num-paren",
  "num-both-paren": "wo-num-both-paren",
  "num-circle": "wo-num-circle",
  "num-circle-ideo": "wo-num-circle-ideo",
  "num-chinese": "wo-num-chinese",
  "num-cn-fullparen": "wo-num-chinese-fullparen",
  "num-full-stop": "wo-num-full-stop",
  "num-roman": "upper-roman",
  "num-upper-alpha": "upper-alpha",
  "num-lower-alpha": "lower-alpha"
};
const OL_WEST_SUB_CYCLE = ["decimal", "lower-alpha", "lower-roman"] as const;
const OL_CN_SUB_CYCLE = ["wo-num-chinese", "wo-num-chinese-fullparen", "decimal", "wo-num-paren"] as const;
const SUB_LEVEL_STEP_TW = 420;

function syncConventionalOlLevelMarkers(listEl: HTMLElement, items: HTMLElement[], code: string): void {
  const hasSubLevels = items.some((el) => (Number.parseInt(el.dataset.woListLevel ?? "0", 10) || 0) > 0);
  if (!hasSubLevels) {
    items.forEach((liEl) => {
      delete liEl.dataset.woListMarker;
      liEl.style.removeProperty("list-style-type");
    });
    return;
  }
  const startVal = Number.parseInt(listEl.getAttribute("start") ?? "1", 10) || 1;
  const baseStyle = OL_CODE_TO_STYLE_TYPE[code] ?? (window.getComputedStyle(listEl).listStyleType || "decimal");
  const isChineseBase = baseStyle.includes("chinese") || baseStyle === "cjk-ideographic";
  const counters = Array.from({ length: 9 }, (_, idx) => (idx === 0 ? startVal - 1 : 0));
  for (const liEl of items) {
    const lvl = Math.min(8, Math.max(0, Number.parseInt(liEl.dataset.woListLevel ?? "0", 10) || 0));
    counters[lvl] += 1;
    for (let lower = lvl + 1; lower < 9; lower += 1) counters[lower] = 0;
    const lvlStyle = lvl === 0
      ? baseStyle
      : (isChineseBase ? OL_CN_SUB_CYCLE[Math.min(lvl, OL_CN_SUB_CYCLE.length - 1)] : OL_WEST_SUB_CYCLE[lvl % OL_WEST_SUB_CYCLE.length]);
    const markerText = formatListMarkerText(lvlStyle, counters[lvl]);
    liEl.dataset.woListMarker = markerText;
    liEl.style.setProperty("list-style-type", `"${markerText.replace(/"/g, "")} "`);
  }
}

export function refreshWriterListContainerDom(listEl: HTMLElement | null): void {
  if (!listEl || (listEl.tagName !== "OL" && listEl.tagName !== "UL")) return;
  const code = listEl.dataset.woList ?? "";
  if (code === "outline" || listEl.dataset.woOutlineSpec) {
    refreshOutlineListDom(listEl);
    return;
  }
  if (code === "num-custom" || listEl.dataset.woCustomNum) {
    refreshCustomNumberedListDom(listEl);
    return;
  }
  const items = Array.from(listEl.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.tagName === "LI");
  const isUl = listEl.tagName === "UL";
  const ulCycle = ["disc", "circle", "square"];
  const isParentHanging =
    listEl.dataset.woNumberPositionTw !== undefined ||
    (listEl.style.listStylePosition !== "inside" && !(Number.parseFloat(listEl.style.textIndent) > 0));
  const basePosTw = Number.parseInt(listEl.dataset.woNumberPositionTw ?? "0", 10) || 0;
  for (const liEl of items) {
    const lvl = Math.min(8, Math.max(0, Number.parseInt(liEl.dataset.woListLevel ?? "0", 10) || 0));
    liEl.style.marginLeft = lvl > 0 ? `${lvl * INDENT_STEP_PX}px` : "";
    if (isParentHanging && lvl >= 1) liEl.dataset.woNumberPositionTw = String(basePosTw + lvl * SUB_LEVEL_STEP_TW);
    else delete liEl.dataset.woNumberPositionTw;
    if (isUl && lvl > 0) liEl.style.listStyleType = ulCycle[lvl % ulCycle.length];
    else if (isUl) liEl.style.removeProperty("list-style-type");
  }
  if (!isUl) syncConventionalOlLevelMarkers(listEl, items, code);
}

export function unwrapLiElementToOriginBlock(liEl: HTMLElement): HTMLElement {
  flattenNestedBlockInsideLi(liEl);
  const parentList = liEl.parentElement;
  if (!parentList || (parentList.tagName !== "OL" && parentList.tagName !== "UL")) {
    return liEl;
  }
  const restoredTag = liEl.dataset.woOrigTag || "p";
  const restoredBlock = document.createElement(restoredTag);
  copyRestoredBlockStylesFromLi(liEl, restoredBlock);
  while (liEl.firstChild) {
    restoredBlock.appendChild(liEl.firstChild);
  }
  if (!restoredBlock.firstChild) {
    restoredBlock.appendChild(document.createElement("br"));
  }

  const trailingItems: Element[] = [];
  let nextItem = liEl.nextElementSibling;
  while (nextItem) {
    trailingItems.push(nextItem);
    nextItem = nextItem.nextElementSibling;
  }
  liEl.remove();
  parentList.after(restoredBlock);

  if (trailingItems.length > 0) {
    const tailList = parentList.cloneNode(false) as HTMLElement;
    trailingItems.forEach((tailNode) => tailList.appendChild(tailNode));
    restoredBlock.after(tailList);
    refreshWriterListContainerDom(tailList);
  }
  if (parentList.children.length === 0) {
    parentList.remove();
  } else {
    refreshWriterListContainerDom(parentList);
  }
  return restoredBlock;
}

function mutateExistingListContainer(
  listEl: HTMLElement,
  targetTag: "ol" | "ul",
  styleCode: string,
  startNum?: number
): HTMLElement {
  let hostList = listEl;
  if (listEl.tagName.toLowerCase() !== targetTag) {
    const swapped = document.createElement(targetTag);
    while (listEl.firstChild) {
      swapped.appendChild(listEl.firstChild);
    }
    listEl.replaceWith(swapped);
    hostList = swapped;
  }
  hostList.classList.add("wo-doc-list");
  hostList.style.removeProperty("list-style-type");
  hostList.style.removeProperty("list-style-position");
  hostList.style.removeProperty("padding-left");
  hostList.style.removeProperty("text-indent");
  delete hostList.dataset.woNumberPositionTw;
  clearOutlineAndCustomAttrs(hostList);
  hostList.dataset.woList = styleCode;
  if (styleCode === "bullet-star") {
    hostList.style.setProperty("list-style-type", '"★  "');
  }
  if (targetTag === "ol" && startNum && startNum >= 1) {
    hostList.setAttribute("start", String(startNum));
  }
  Array.from(hostList.children).forEach((childNode) => {
    if (childNode instanceof HTMLElement && childNode.tagName === "LI") {
      flattenNestedBlockInsideLi(childNode);
    }
  });
  return hostList;
}

function wrapOrMutateBlocksIntoList(
  uniqueTargets: HTMLElement[],
  spec: WoListSpec,
  startNum?: number
): HTMLElement | null {
  const existingLists = new Set<HTMLElement>();
  const nonListBlocks: HTMLElement[] = [];
  for (const itemEl of uniqueTargets) {
    if (itemEl.tagName === "LI" && itemEl.parentElement) {
      existingLists.add(itemEl.parentElement);
    } else {
      nonListBlocks.push(itemEl);
    }
  }
  let focusNode: HTMLElement | null = null;
  existingLists.forEach((listEl) => {
    const updatedList = mutateExistingListContainer(listEl, spec.listTag, spec.styleCode, startNum);
    if (spec.leftIndentTw !== undefined && spec.firstLineIndentTw !== undefined) {
      applyListIndents(updatedList, spec.leftIndentTw, spec.firstLineIndentTw);
    }
    refreshWriterListContainerDom(updatedList);
    focusNode = updatedList.querySelector("li") ?? updatedList;
  });
  if (nonListBlocks.length > 0) {
    const newList = document.createElement(spec.listTag);
    newList.className = "wo-doc-list";
    newList.dataset.woList = spec.styleCode;
    if (spec.styleCode === "bullet-star") {
      newList.style.setProperty("list-style-type", '"★  "');
    }
    if (spec.listTag === "ol" && startNum && startNum >= 1) {
      newList.setAttribute("start", String(startNum));
    }
    if (spec.leftIndentTw !== undefined && spec.firstLineIndentTw !== undefined) {
      applyListIndents(newList, spec.leftIndentTw, spec.firstLineIndentTw);
    }
    nonListBlocks[0].before(newList);
    for (const blk of nonListBlocks) {
      const createdLi = convertBlockElementToLi(blk);
      newList.appendChild(createdLi);
      blk.remove();
      focusNode = createdLi;
    }
  }
  return focusNode;
}

function applyListSpecToBlocks(
  pageEl: HTMLElement,
  spec: WoListSpec,
  startNum?: number
): void {
  const rawBlocks = getSelectedBlockElements(pageEl);
  if (rawBlocks.length === 0) return;

  const uniqueTargets = Array.from(
    new Set(rawBlocks.map((itemEl) => itemEl.closest<HTMLElement>("li") ?? itemEl))
  );
  const isAllInSameStyle = uniqueTargets.every((itemEl) => {
    if (itemEl.tagName !== "LI" || !itemEl.parentElement) return false;
    const parentTag = itemEl.parentElement.tagName.toLowerCase();
    const curCode = itemEl.parentElement.dataset.woList || (parentTag === "ol" ? "num-arabic" : "bullet-disc");
    return parentTag === spec.listTag && curCode === spec.styleCode && !startNum;
  });

  if (spec.isRemoveOnly || isAllInSameStyle) {
    let lastRestored: HTMLElement | null = null;
    for (const itemEl of uniqueTargets) {
      if (itemEl.tagName === "LI") {
        lastRestored = unwrapLiElementToOriginBlock(itemEl);
      }
    }
    if (lastRestored) selectNodeAndSaveRange(lastRestored);
    showCommandExecutionToast(t("writer.listAndParagraph.listRemovedToast"));
    return;
  }

  const focusNode = wrapOrMutateBlocksIntoList(uniqueTargets, spec, startNum);
  if (focusNode) selectNodeAndSaveRange(focusNode);
  showCommandExecutionToast(t("writer.listAndParagraph.listAppliedToast", { style: spec.displayZh }));
}

const CM_PER_PX = 2.54 / 96;

/** 光标所在列表的类型、样式、自定义符号与文字缩进（供「项目符号和编号」对话框初始化）。 */
export function readCurrentListState(pageEl: HTMLElement): CurrentListState {
  const firstBlock = getSelectedBlockElements(pageEl)[0];
  const listEl = firstBlock?.closest<HTMLElement>("ol, ul") ?? null;
  if (!listEl || !pageEl.contains(listEl)) {
    const headingLevels = parseOutlineSpecFromElement(pageEl);
    if (firstBlock?.dataset.woHeadingMarker && headingLevels) {
      return {
        listTag: "ol",
        styleCode: "outline",
        bulletText: "",
        textIndentCm: 0,
        outlinePresetId: pageEl.dataset.woHeadingOutlinePreset,
        outlineLevels: headingLevels
      };
    }
    return { listTag: null, styleCode: "", bulletText: "", textIndentCm: 0 };
  }
  const listTag = listEl.tagName === "OL" ? "ol" : "ul";
  const quoted = listEl.style.listStyleType.match(/^"(.*)"$/s);
  const paddingPx = Number.parseFloat(window.getComputedStyle(listEl).paddingLeft) || 0;
  return {
    listTag,
    styleCode: listEl.dataset.woList || (listTag === "ol" ? "num-arabic" : "bullet-disc"),
    bulletText: quoted ? quoted[1].trim() : "",
    textIndentCm: Math.round(paddingPx * CM_PER_PX * 100) / 100,
    outlinePresetId: listEl.dataset.woOutlinePreset,
    outlineLevels: parseOutlineSpecFromElement(listEl),
    customNumbered: parseCustomNumberedFromElement(listEl)
  };
}

const TWIPS_PER_CM = 567;

/**
 * 按原版列表库的缩进写列表样式：首行缩进为负（悬挂）时符号画在左内边距中（outside），
 * 首行缩进为正时符号随首行文字缩进（inside），后续行回到左缩进位置。
 */
function applyListIndents(listEl: HTMLElement, leftTw: number, firstLineTw: number): void {
  const isHanging = firstLineTw < 0;
  listEl.style.listStylePosition = isHanging ? "outside" : "inside";
  listEl.style.paddingLeft = `${Math.round((leftTw / TWIPS_PER_CM) * 100) / 100}cm`;
  listEl.style.textIndent = isHanging ? "" : `${Math.round((firstLineTw / TWIPS_PER_CM) * 100) / 100}cm`;
  if (isHanging) listEl.dataset.woNumberPositionTw = String(Math.max(0, leftTw + firstLineTw));
  else delete listEl.dataset.woNumberPositionTw;
}

function applyCustomListDecorations(listEl: HTMLElement, choice: ListFormatChoice): void {
  if (choice.styleCode === "bullet-custom" && choice.bulletText) {
    listEl.style.setProperty("list-style-type", `"${choice.bulletText.replace(/"/g, "")}  "`);
  }
  if (choice.styleCode === "outline" && choice.outlineLevels) {
    listEl.dataset.woOutlineSpec = JSON.stringify(choice.outlineLevels);
    listEl.dataset.woOutlinePreset = choice.outlinePresetId ?? "outline-custom";
    refreshOutlineListDom(listEl);
    return;
  }
  if (choice.styleCode === "num-custom" && choice.customNumbered) {
    listEl.dataset.woCustomNum = JSON.stringify(choice.customNumbered);
    refreshCustomNumberedListDom(listEl);
    return;
  }
  if (choice.leftIndentTw !== undefined && choice.firstLineIndentTw !== undefined) {
    applyListIndents(listEl, choice.leftIndentTw, choice.firstLineIndentTw);
  } else if (choice.textIndentCm !== undefined && choice.textIndentCm >= 0) {
    listEl.style.paddingLeft = `${choice.textIndentCm}cm`;
  }
}

/** 「继续前一列表」：与紧邻的前一个同类列表合并；「重新开始编号」：编号从 1 开始。 */
function applyListContinuation(listEl: HTMLElement, choice: ListFormatChoice): HTMLElement {
  if (choice.listTag !== "ol") return listEl;
  const previous = listEl.previousElementSibling;
  if (choice.isContinue && previous instanceof HTMLElement && previous.tagName === "OL") {
    while (listEl.firstChild) previous.appendChild(listEl.firstChild);
    listEl.remove();
    return previous;
  }
  if (!choice.isContinue) listEl.setAttribute("start", "1");
  return listEl;
}

function applyLinkedHeadingOutline(pageEl: HTMLElement, levels: OutlineLevelSpec[], presetId: string, targets: HTMLElement[]): void {
  const firstLinked = levels.find((item) => item.linkedHeadingLevel >= 1 && item.linkedHeadingLevel <= 6)?.linkedHeadingLevel ?? 1;
  let lastFocused: HTMLElement | null = null;
  for (const blk of targets) {
    if (/^H[1-6]$/i.test(blk.tagName)) {
      lastFocused = blk;
    } else {
      lastFocused = replaceBlockWithHeadingOrBody(blk, firstLinked);
    }
  }
  pageEl.dataset.woHeadingOutlineSpec = JSON.stringify(levels);
  pageEl.dataset.woHeadingOutlinePreset = presetId;
  refreshPageHeadingOutlineMarkers(pageEl);
  if (lastFocused) selectNodeAndSaveRange(lastFocused);
}

/** 「项目符号和编号」对话框确定：按所选样式设置列表（不做“再次选择同一样式即取消”的切换）。 */
export function applyWriterListFormat(pageEl: HTMLElement, choice: ListFormatChoice): void {
  const label = t(choice.labelKey);
  const targets = Array.from(new Set(getSelectedBlockElements(pageEl).map((itemEl) => itemEl.closest<HTMLElement>("li") ?? itemEl)));
  if (choice.styleCode === "none") {
    if (targets.some((blk) => /^H[1-6]$/i.test(blk.tagName)) && pageEl.dataset.woHeadingOutlineSpec) {
      clearPageHeadingOutlineMarkers(pageEl);
    }
    applyListSpecToBlocks(pageEl, { isRemoveOnly: true, isCustomModal: false, listTag: choice.listTag, styleCode: "", displayZh: label });
    return;
  }
  if (targets.length === 0) return;
  if (choice.styleCode === "outline" && choice.outlineLevels && hasLinkedHeadingStyles(choice.outlineLevels)) {
    applyLinkedHeadingOutline(pageEl, choice.outlineLevels, choice.outlinePresetId ?? "outline-1", targets);
    showCommandExecutionToast(t("writer.listAndParagraph.listAppliedToast", { style: label }));
    return;
  }
  const spec: WoListSpec = { isRemoveOnly: false, isCustomModal: false, listTag: choice.listTag, styleCode: choice.styleCode, displayZh: label };
  const focusNode = wrapOrMutateBlocksIntoList(targets, spec);
  const listEl = focusNode?.closest<HTMLElement>("ol, ul");
  if (listEl) applyCustomListDecorations(applyListContinuation(listEl, choice), choice);
  if (focusNode) selectNodeAndSaveRange(focusNode);
  showCommandExecutionToast(t("writer.listAndParagraph.listAppliedToast", { style: label }));
}

let recentBulletSpec: WoListSpec | null = null;
let recentNumberingSpec: WoListSpec | null = null;

export function applyWoListCommand(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue = "",
  labelText = ""
): boolean {
  if (normCmd === "autonumberingswitch" || normCmd.endsWith("__autonumberingswitch")) {
    const nextState = !isAutoNumberingEnabled();
    setAutoNumberingEnabled(nextState);
    showCommandExecutionToast(t(nextState ? "writer.bulletsNumbering.autoNumberOnToast" : "writer.bulletsNumbering.autoNumberOffToast"));
    return true;
  }
  if (normCmd.includes("changelistlevel")) {
    const levelMatch = `${normCmd} ${payloadValue}`.match(/([1-9])/);
    const targetLvl = levelMatch ? Number.parseInt(levelMatch[1], 10) - 1 : 1;
    const touchedLists = new Set<HTMLElement>();
    mutateSelectedBlocksCss(pageEl, (blk) => {
      blk.dataset.woListLevel = String(targetLvl);
      blk.style.marginLeft = targetLvl > 0 ? `${targetLvl * INDENT_STEP_PX}px` : "";
      const hostList = blk.closest<HTMLElement>("ol, ul");
      if (hostList) touchedLists.add(hostList);
    });
    touchedLists.forEach((listEl) => refreshWriterListContainerDom(listEl));
    return true;
  }
  const isBulletCmd = normCmd.includes("bullet");
  const isNumberCmd = normCmd.includes("numbering");
  if (!isBulletCmd && !isNumberCmd) return false;

  const combined = `${normCmd} ${payloadValue.toLowerCase()} ${labelText.toLowerCase()}`;
  const hasExplicitSub = Boolean(payloadValue) || normCmd.includes("_");
  let spec = isNumberCmd
    ? resolveNumberingListSpec(combined, hasExplicitSub)
    : resolveBulletListSpec(combined, hasExplicitSub);

  if (!hasExplicitSub) {
    if (isBulletCmd && recentBulletSpec) spec = recentBulletSpec;
    else if (isNumberCmd && recentNumberingSpec) spec = recentNumberingSpec;
  } else if (!spec.isRemoveOnly && !spec.isCustomModal) {
    if (isBulletCmd) recentBulletSpec = spec;
    else if (isNumberCmd) recentNumberingSpec = spec;
  }

  if (spec.isCustomModal) {
    openBulletsNumberingDialog(isNumberCmd ? "numbered" : "bulleted", readCurrentListState(pageEl), (choice) => applyWriterListFormat(pageEl, choice));
    return true;
  }
  applyListSpecToBlocks(pageEl, spec);
  return true;
}

function applyIndentStepToPageBlocks(pageEl: HTMLElement, isIncrease: boolean): boolean {
  if (adjustSelectedOutlineItemLevels(getSelectedBlockElements(pageEl), isIncrease ? 1 : -1)) {
    return true;
  }
  const deltaPx = isIncrease ? INDENT_STEP_PX : -INDENT_STEP_PX;
  const touchedConventionalLists = new Set<HTMLElement>();
  mutateSelectedBlocksCss(pageEl, (blockEl) => {
    if (blockEl.tagName === "LI") {
      const curListLvl = Number.parseInt(blockEl.dataset.woListLevel ?? "0", 10) || 0;
      const nextListLvl = Math.min(8, Math.max(0, curListLvl + (isIncrease ? 1 : -1)));
      blockEl.dataset.woListLevel = String(nextListLvl);
      blockEl.style.marginLeft = nextListLvl > 0 ? `${nextListLvl * INDENT_STEP_PX}px` : "";
      if (blockEl.parentElement) touchedConventionalLists.add(blockEl.parentElement);
      return;
    }
    const curMargin = Number.parseFloat(window.getComputedStyle(blockEl).marginLeft) || 0;
    const nextMargin = Math.min(MAX_BLOCK_INDENT_PX, Math.max(0, Math.round(curMargin + deltaPx)));
    blockEl.style.marginLeft = nextMargin > 0 ? `${nextMargin}px` : "";
  });
  touchedConventionalLists.forEach((listEl) => refreshWriterListContainerDom(listEl));
  return true;
}

export function applyWoAlignmentOrIndentCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd.includes("formatalign")) {
    const isDistributed = normCmd.includes("distributed");
    const isJustify = normCmd.includes("justify") || isDistributed;
    const alignVal = normCmd.includes("center")
      ? "center"
      : normCmd.includes("right")
        ? "right"
        : isJustify
          ? "justify"
          : "left";
    mutateSelectedBlocksCss(pageEl, (blockEl) => {
      blockEl.style.textAlign = alignVal;
      blockEl.style.setProperty("text-align-last", isDistributed ? "justify" : "auto");
      if (blockEl.tagName === "LI") {
        blockEl.style.listStylePosition = alignVal === "center" ? "inside" : "outside";
      }
    });
    return true;
  }
  if (normCmd.includes("increaseindent") || normCmd.includes("decreaseindent")) {
    return applyIndentStepToPageBlocks(pageEl, normCmd.includes("increaseindent"));
  }
  return false;
}

function readBlockLineHeightRatio(blockEl: HTMLElement): number {
  const inlineLh = blockEl.style.lineHeight;
  if (inlineLh && !inlineLh.endsWith("px") && !inlineLh.endsWith("pt")) {
    const parsedRatio = Number.parseFloat(inlineLh);
    if (Number.isFinite(parsedRatio) && parsedRatio > 0) return parsedRatio;
  }
  const computed = window.getComputedStyle(blockEl);
  const fontPx = Number.parseFloat(computed.fontSize) || 14;
  const linePx = Number.parseFloat(computed.lineHeight);
  return Number.isFinite(linePx) && linePx > 0 ? Number((linePx / fontPx).toFixed(2)) : DEFAULT_LINE_SPACING;
}

export function openParagraphSettingsDialog(pageEl: HTMLElement, onApply?: () => void): void {
  openWriterParagraphDialog(pageEl, {
    onApply: () => onApply?.(),
    onOpenTabsDialog: () => openWriterTabsDialog(pageEl, () => onApply?.())
  });
}

export function applyWoLineSpacingCommand(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue = ""
): boolean {
  if (!normCmd.includes("linespacing")) return false;
  const combined = `${normCmd} ${payloadValue.toLowerCase()}`;
  if (combined.includes("linespacingmore") || combined.includes("more") || combined.includes("其他")) {
    openParagraphSettingsDialog(pageEl);
    return true;
  }
  if (normCmd === "reducelinespacing" || normCmd === "increaselinespacing") {
    const stepDelta = normCmd === "increaselinespacing" ? LINE_SPACING_STEP : -LINE_SPACING_STEP;
    let updatedVal = DEFAULT_LINE_SPACING;
    mutateSelectedBlocksCss(pageEl, (blockEl) => {
      updatedVal = Math.min(MAX_LINE_SPACING, Math.max(MIN_LINE_SPACING, Number((readBlockLineHeightRatio(blockEl) + stepDelta).toFixed(2))));
      blockEl.style.lineHeight = String(updatedVal);
    });
    showCommandExecutionToast(t("writer.listAndParagraph.lineSpacingAdjustedToast", { value: updatedVal }));
    return true;
  }
  const numMatch = combined.match(/([1-3])[._]([0-9]{1,2})/);
  const targetRatio = numMatch ? `${numMatch[1]}.${numMatch[2]}` : "1.5";
  mutateSelectedBlocksCss(pageEl, (blk) => { blk.style.lineHeight = targetRatio; });
  showCommandExecutionToast(t("writer.listAndParagraph.lineSpacingSetToast", { value: targetRatio }));
  return true;
}

function replaceBlockWithHeadingOrBody(blockEl: HTMLElement, targetLevel: number): HTMLElement {
  const actualBlock = blockEl.tagName === "LI" ? unwrapLiElementToOriginBlock(blockEl) : blockEl;
  const clampedLevel = Math.min(9, Math.max(0, targetLevel));
  const nextTag = clampedLevel >= 1 && clampedLevel <= 6 ? `h${clampedLevel}` : "p";
  const replacement = document.createElement(nextTag);
  while (actualBlock.firstChild) {
    replacement.appendChild(actualBlock.firstChild);
  }
  const stylePreset = HEADING_STYLE_BY_LEVEL[clampedLevel];
  if (stylePreset) {
    replacement.style.fontSize = stylePreset.fontSize;
    replacement.style.fontWeight = stylePreset.fontWeight;
    replacement.style.color = stylePreset.color;
    replacement.style.margin = stylePreset.margin;
    replacement.style.textIndent = "0pt";
  } else {
    replacement.style.fontSize = "10.5pt";
    replacement.style.fontWeight = "400";
    replacement.style.color = "#1f2329";
    replacement.style.margin = "6px 0";
    replacement.style.textIndent = "0pt";
  }
  if (clampedLevel >= 7) replacement.dataset.woOutlineLevel = String(clampedLevel);
  actualBlock.replaceWith(replacement);
  return replacement;
}

function computeTargetBlockOutlineLevel(blk: HTMLElement, combined: string, normCmd: string): number {
  const tagMatch = blk.tagName.match(/^H([1-6])$/i);
  const dataLvl = Number.parseInt(blk.dataset.woOutlineLevel ?? "", 10);
  const curLevel = tagMatch ? Number.parseInt(tagMatch[1], 10) : dataLvl >= 7 && dataLvl <= 9 ? dataLvl : 0;
  const explicitMatch = combined.match(/toclevel([1-9])/);
  if (explicitMatch) return Number.parseInt(explicitMatch[1], 10);
  if (combined.includes("toclevelbody") || combined.includes("tocnormal") || normCmd.includes("demotetolowest")) return 0;
  if (normCmd.includes("promotetohighest")) return 1;
  if (normCmd.includes("promote")) return curLevel === 0 ? 3 : Math.max(1, curLevel - 1);
  if (normCmd.includes("demote")) return curLevel === 0 ? 0 : curLevel >= 9 ? 0 : curLevel + 1;
  return curLevel;
}

export function applyWoOutlineLevelCommand(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue = ""
): boolean {
  const combined = `${normCmd} ${payloadValue.toLowerCase()}`;
  const isTocCmd =
    combined.includes("toclevel") || combined.includes("tocnormal") ||
    normCmd.includes("promote") || normCmd.includes("demote");
  if (!isTocCmd) return false;

  const blocks = getSelectedBlockElements(pageEl);
  if (blocks.length === 0) return true;
  let lastCreated: HTMLElement | null = null;
  let lastLevel = 0;
  for (const blk of blocks) {
    lastLevel = computeTargetBlockOutlineLevel(blk, combined, normCmd);
    lastCreated = replaceBlockWithHeadingOrBody(blk, lastLevel);
  }
  if (lastCreated) {
    refreshPageHeadingOutlineMarkers(pageEl);
    selectNodeAndSaveRange(lastCreated);
    const levelLabel =
      lastLevel === 0
        ? t("writer.listAndParagraph.outlineBodyText")
        : t("writer.listAndParagraph.outlineLevelN", { level: lastLevel });
    showCommandExecutionToast(t("writer.listAndParagraph.outlineSetToast", { label: levelLabel }));
  }
  return true;
}

export function openTabsSettingsModalDialog(pageEl: HTMLElement, onApply?: () => void): void {
  openWriterTabsDialog(pageEl, () => onApply?.());
}
