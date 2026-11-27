import type {
  DocxBorderSideSpec,
  DocxExportContext,
  DocxImportContext,
  DocxStyleResolved,
  DocxTableBordersSpec,
  DocxTableConditionType,
  DocxTableLookSpec,
  DocxTableStylePrSpec,
  LiteElement
} from "./DocxTypes";
import {
  escapeXml,
  findChildByLocal,
  findChildrenByLocal,
  findDescendantsByLocal,
  getAttrByLocal,
  isWordBoolOn,
  parseInlineStyleMap
} from "./DocxXmlDom";

const VALID_TABLE_COND_TYPES = new Set<DocxTableConditionType>([
  "firstRow",
  "lastRow",
  "firstCol",
  "lastCol",
  "band1Horz",
  "band2Horz",
  "band1Vert",
  "band2Vert"
]);

function parseBorderSideNode(sideEl: LiteElement | undefined): DocxBorderSideSpec | undefined {
  if (!sideEl) return undefined;
  const val = getAttrByLocal(sideEl, "val") ?? "single";
  const szRaw = Number.parseInt(getAttrByLocal(sideEl, "sz") ?? "4", 10);
  const rawColor = (getAttrByLocal(sideEl, "color") ?? "000000").replace(/^#/, "");
  return {
    val,
    szEighthPt: Number.isFinite(szRaw) && szRaw > 0 ? szRaw : 4,
    colorHex: /^[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor.toUpperCase() : "000000"
  };
}

function parseBordersContainer(bordersEl: LiteElement | undefined): DocxTableBordersSpec | undefined {
  if (!bordersEl) return undefined;
  const parsed: DocxTableBordersSpec = {
    top: parseBorderSideNode(findChildByLocal(bordersEl, "top")),
    bottom: parseBorderSideNode(findChildByLocal(bordersEl, "bottom")),
    left: parseBorderSideNode(findChildByLocal(bordersEl, "left")),
    right: parseBorderSideNode(findChildByLocal(bordersEl, "right")),
    insideH: parseBorderSideNode(findChildByLocal(bordersEl, "insideH")),
    insideV: parseBorderSideNode(findChildByLocal(bordersEl, "insideV"))
  };
  return Object.values(parsed).some(Boolean) ? parsed : undefined;
}

export function extractTableStyleConditionalMap(
  styleEl: LiteElement
): { tblCellShadingHex?: string; tblStylePrMap?: Partial<Record<DocxTableConditionType, DocxTableStylePrSpec>> } {
  const tblPr = findChildByLocal(styleEl, "tblPr");
  const baseShd = getAttrByLocal(findChildByLocal(tblPr, "shd"), "fill");
  const tblCellShadingHex =
    baseShd && baseShd.toLowerCase() !== "auto" && /^[0-9a-fA-F]{6}$/.test(baseShd)
      ? baseShd.toUpperCase()
      : undefined;
  const condNodes = findChildrenByLocal(styleEl, "tblStylePr");
  if (condNodes.length === 0) return { tblCellShadingHex };
  const tblStylePrMap: Partial<Record<DocxTableConditionType, DocxTableStylePrSpec>> = {};
  for (const condEl of condNodes) {
    const rawType = (getAttrByLocal(condEl, "type") ?? "") as DocxTableConditionType;
    if (!VALID_TABLE_COND_TYPES.has(rawType)) continue;
    const tcPr = findChildByLocal(condEl, "tcPr");
    const rPr = findChildByLocal(condEl, "rPr");
    const shdFill = getAttrByLocal(findChildByLocal(tcPr, "shd"), "fill");
    const colorVal = getAttrByLocal(findChildByLocal(rPr, "color"), "val");
    const spec: DocxTableStylePrSpec = {
      fillHex: shdFill && /^[0-9a-fA-F]{6}$/.test(shdFill) ? shdFill.toUpperCase() : undefined,
      borders: parseBordersContainer(findChildByLocal(tcPr, "tcBorders")),
      isBold: rPr ? isWordBoolOn(findChildByLocal(rPr, "b")) : undefined,
      isItalic: rPr ? isWordBoolOn(findChildByLocal(rPr, "i")) : undefined,
      colorHex: colorVal && /^[0-9a-fA-F]{6}$/.test(colorVal) ? colorVal.toUpperCase() : undefined
    };
    tblStylePrMap[rawType] = spec;
  }
  return { tblCellShadingHex, tblStylePrMap };
}

function serializeBorderSideTag(tagName: string, side: DocxBorderSideSpec | undefined): string {
  if (!side) return "";
  return `<w:${tagName} w:val="${escapeXml(side.val)}" w:sz="${side.szEighthPt}" w:space="0" w:color="${escapeXml(side.colorHex)}"/>`;
}

function serializeSixBordersBlock(tagName: string, borders: DocxStyleResolved["tableBorders"]): string {
  if (!borders) return "";
  return (
    `<w:${tagName}>` +
    serializeBorderSideTag("top", borders.top) +
    serializeBorderSideTag("left", borders.left) +
    serializeBorderSideTag("bottom", borders.bottom) +
    serializeBorderSideTag("right", borders.right) +
    serializeBorderSideTag("insideH", borders.insideH) +
    serializeBorderSideTag("insideV", borders.insideV) +
    `</w:${tagName}>`
  );
}

export function serializeTableStyleXml(style: DocxStyleResolved): string {
  const basedOnXml = style.basedOn ? `<w:basedOn w:val="${escapeXml(style.basedOn)}"/>` : "";
  const tblBordersXml = serializeSixBordersBlock("tblBorders", style.tableBorders);
  const shdXml = style.tblCellShadingHex
    ? `<w:shd w:val="clear" w:color="auto" w:fill="${escapeXml(style.tblCellShadingHex)}"/>`
    : "";
  const tblPrXml = tblBordersXml || shdXml ? `<w:tblPr>${shdXml}${tblBordersXml}</w:tblPr>` : `<w:tblPr/>`;
  const condChunks: string[] = [];
  for (const [condKey, spec] of Object.entries(style.tblStylePrMap ?? {})) {
    if (!spec) continue;
    const rPrBits =
      (spec.isBold ? "<w:b/>" : "") +
      (spec.isItalic ? "<w:i/>" : "") +
      (spec.colorHex ? `<w:color w:val="${escapeXml(spec.colorHex)}"/>` : "");
    const tcBordersBits = serializeSixBordersBlock("tcBorders", spec.borders);
    const tcShdBits = spec.fillHex ? `<w:shd w:val="clear" w:color="auto" w:fill="${escapeXml(spec.fillHex)}"/>` : "";
    const rPrXml = rPrBits ? `<w:rPr>${rPrBits}</w:rPr>` : "";
    const tcPrXml = tcBordersBits || tcShdBits ? `<w:tcPr>${tcBordersBits}${tcShdBits}</w:tcPr>` : "";
    condChunks.push(`<w:tblStylePr w:type="${escapeXml(condKey)}">${rPrXml}${tcPrXml}</w:tblStylePr>`);
  }
  return (
    `<w:style w:type="table" w:styleId="${escapeXml(style.styleId)}">` +
    `<w:name w:val="${escapeXml(style.name)}"/>${basedOnXml}${tblPrXml}${condChunks.join("")}</w:style>`
  );
}

export function parseTblLookElement(tblLookEl: LiteElement | undefined): DocxTableLookSpec | undefined {
  if (!tblLookEl) return undefined;
  const valHex = getAttrByLocal(tblLookEl, "val");
  const mask = valHex && /^[0-9a-fA-F]+$/.test(valHex) ? Number.parseInt(valHex, 16) : 0;
  const readFlag = (attrName: string, bitMask: number): boolean => {
    const raw = getAttrByLocal(tblLookEl, attrName);
    if (raw !== null && raw !== undefined) {
      return raw === "1" || raw.toLowerCase() === "true" || raw.toLowerCase() === "on";
    }
    return (mask & bitMask) !== 0;
  };
  return {
    val: valHex ?? undefined,
    firstRow: readFlag("firstRow", 0x0020),
    lastRow: readFlag("lastRow", 0x0040),
    firstColumn: readFlag("firstColumn", 0x0080),
    lastColumn: readFlag("lastColumn", 0x0100),
    noHBand: readFlag("noHBand", 0x0200),
    noVBand: readFlag("noVBand", 0x0400)
  };
}

export function buildTblLookXmlFromSpec(look: DocxTableLookSpec | undefined): string {
  if (!look) return "";
  const boolBit = (flag: boolean | undefined): string => (flag ? "1" : "0");
  const valAttr = look.val ? ` w:val="${escapeXml(look.val)}"` : "";
  return (
    `<w:tblLook${valAttr} w:firstRow="${boolBit(look.firstRow)}" w:lastRow="${boolBit(look.lastRow)}" ` +
    `w:firstColumn="${boolBit(look.firstColumn)}" w:lastColumn="${boolBit(look.lastColumn)}" ` +
    `w:noHBand="${boolBit(look.noHBand)}" w:noVBand="${boolBit(look.noVBand)}"/>`
  );
}

/** OOXML 常用内置表格样式兜底定义（当 styles.xml 省略内置表样式细节时使用）。 */
const BUILTIN_OFFICE_TABLE_STYLE_FALLBACKS: Readonly<Record<string, Partial<Record<DocxTableConditionType, DocxTableStylePrSpec>>>> = {
  gridtable4accent1: {
    firstRow: { fillHex: "4472C4", colorHex: "FFFFFF", isBold: true },
    band1Horz: { fillHex: "D9E2F3" },
    lastRow: { isBold: true }
  },
  lightshading: {
    firstRow: { isBold: true },
    band1Horz: { fillHex: "F2F2F2" },
    lastRow: { isBold: true }
  },
  mediumshading1: {
    firstRow: { fillHex: "000000", colorHex: "FFFFFF", isBold: true },
    band1Horz: { fillHex: "D9D9D9" },
    lastRow: { isBold: true }
  }
};

export function getBuiltinTableStyleFallbackMap(
  styleId: string | undefined
): Partial<Record<DocxTableConditionType, DocxTableStylePrSpec>> | undefined {
  if (!styleId) return undefined;
  const normalized = styleId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return BUILTIN_OFFICE_TABLE_STYLE_FALLBACKS[normalized];
}

export function resolveConditionalCellStyleForSlot(
  tblStyle: DocxStyleResolved | undefined,
  tblLook: DocxTableLookSpec | undefined,
  rowIdx: number,
  totalRows: number,
  colIdx: number,
  totalCols: number
): DocxTableStylePrSpec {
  const merged: DocxTableStylePrSpec = {};
  if (!tblStyle) return merged;
  if (tblStyle.tblCellShadingHex) merged.fillHex = tblStyle.tblCellShadingHex;
  const map = tblStyle.tblStylePrMap ?? getBuiltinTableStyleFallbackMap(tblStyle.styleId);
  if (!map) return merged;
  const applySpec = (condType: DocxTableConditionType): void => {
    const item = map[condType];
    if (!item) return;
    if (item.fillHex) merged.fillHex = item.fillHex;
    if (item.borders) merged.borders = { ...(merged.borders ?? {}), ...item.borders };
    if (item.isBold !== undefined) merged.isBold = item.isBold;
    if (item.isItalic !== undefined) merged.isItalic = item.isItalic;
    if (item.colorHex) merged.colorHex = item.colorHex;
  };
  const useFirstRow = tblLook ? Boolean(tblLook.firstRow) : true;
  const useLastRow = Boolean(tblLook?.lastRow);
  const useFirstCol = Boolean(tblLook?.firstColumn);
  const useLastCol = Boolean(tblLook?.lastColumn);
  const useHBand = !tblLook?.noHBand;
  const useVBand = !tblLook?.noVBand;
  const isFirstRow = useFirstRow && rowIdx === 0;
  const isLastRow = useLastRow && totalRows > 1 && rowIdx === totalRows - 1;
  if (useHBand && !isFirstRow && !isLastRow) {
    const dataRowOffset = useFirstRow ? rowIdx - 1 : rowIdx;
    applySpec(dataRowOffset % 2 === 0 ? "band1Horz" : "band2Horz");
  }
  if (useVBand) applySpec(colIdx % 2 === 0 ? "band1Vert" : "band2Vert");
  if (useFirstCol && colIdx === 0) applySpec("firstCol");
  if (useLastCol && totalCols > 1 && colIdx === totalCols - 1) applySpec("lastCol");
  if (isLastRow) applySpec("lastRow");
  if (isFirstRow) applySpec("firstRow");
  return merged;
}

export interface DropCapFrameMeta {
  mode: "dropped" | "margin";
  lines: number;
  distPt: number;
  dropFont?: string;
}

export function extractDropCapFrameMetaFromPara(paraEl: LiteElement): DropCapFrameMeta | null {
  const pPr = findChildByLocal(paraEl, "pPr");
  const framePr = findChildByLocal(pPr, "framePr");
  const rawDrop = getAttrByLocal(framePr, "dropCap");
  if (!framePr || (rawDrop !== "drop" && rawDrop !== "margin")) return null;
  const rawLines = Number.parseInt(getAttrByLocal(framePr, "lines") ?? "3", 10);
  const rawHSpaceTw = Number.parseInt(getAttrByLocal(framePr, "hSpace") ?? "0", 10);
  const firstRun = findDescendantsByLocal(paraEl, "r")[0];
  const rFonts = findChildByLocal(findChildByLocal(firstRun, "rPr"), "rFonts");
  const dropFont = getAttrByLocal(rFonts, "eastAsia") ?? getAttrByLocal(rFonts, "ascii") ?? undefined;
  return {
    mode: rawDrop === "margin" ? "margin" : "dropped",
    lines: Number.isFinite(rawLines) ? Math.max(2, Math.min(10, rawLines)) : 3,
    distPt: Number.isFinite(rawHSpaceTw) && rawHSpaceTw > 0 ? Math.round((rawHSpaceTw / 20) * 10) / 10 : 0,
    dropFont
  };
}

export function buildDropCapSpanHtml(dropCharText: string, meta: DropCapFrameMeta): string {
  const fontCss = meta.dropFont ? `font-family:${escapeXml(meta.dropFont)};` : "";
  const marginRightCss = meta.distPt > 0 ? `${meta.distPt}pt` : "6px";
  return (
    `<span data-wo-drop-char="1" style="float:left;font-size:${meta.lines * 1.15}em;line-height:0.86;` +
    `padding-right:4px;margin-right:${marginRightCss};font-weight:700;${fontCss}">${escapeXml(dropCharText)}</span>`
  );
}

export function mergeDropCapIntoBodyHtml(bodyParaHtml: string, meta: DropCapFrameMeta, dropCharText: string): string {
  const dropAttrs =
    ` data-wo-drop-cap="${meta.mode}" data-wo-drop-lines="${meta.lines}" data-wo-drop-dist-pt="${meta.distPt}"` +
    (meta.dropFont ? ` data-wo-drop-font="${escapeXml(meta.dropFont)}"` : "");
  const spanHtml = buildDropCapSpanHtml(dropCharText, meta);
  return bodyParaHtml.replace(/^<([a-zA-Z0-9]+)(\s[^>]*)?>/, (_fullOpen, tagName: string, restAttrs = "") => {
    return `<${tagName}${restAttrs}${dropAttrs}>${spanHtml}`;
  });
}

export function splitDropCapBlockForExport(blockEl: LiteElement): {
  mode: "drop" | "margin";
  lines: number;
  hSpaceTw: number;
  dropFont: string;
  dropCharText: string;
  cleanedBodyEl: LiteElement;
} | null {
  const rawMode = blockEl.attrs.get("data-wo-drop-cap");
  if (rawMode !== "dropped" && rawMode !== "drop" && rawMode !== "margin") return null;
  const rawLines = Number.parseInt(blockEl.attrs.get("data-wo-drop-lines") ?? "3", 10);
  const lines = Number.isFinite(rawLines) ? Math.max(2, Math.min(10, rawLines)) : 3;
  const rawDistPt = Number.parseFloat(blockEl.attrs.get("data-wo-drop-dist-pt") ?? "0");
  const hSpaceTw = Number.isFinite(rawDistPt) && rawDistPt > 0 ? Math.max(0, Math.round(rawDistPt * 20)) : 0;
  let dropFont = blockEl.attrs.get("data-wo-drop-font") ?? "";
  let dropCharText = "";
  const filteredChildren: LiteElement[] = [];
  for (const childNode of blockEl.children) {
    if (!dropCharText && childNode.attrs.get("data-wo-drop-char") === "1") {
      dropCharText = childNode.textContent;
      if (!dropFont) {
        const inlineStyles = parseInlineStyleMap(childNode.attrs.get("style") ?? null);
        dropFont = (inlineStyles.get("font-family") ?? "").replace(/['"]/g, "").trim();
      }
      continue;
    }
    filteredChildren.push(childNode);
  }
  if (!dropCharText) {
    const allChars = Array.from(blockEl.textContent);
    if (allChars.length === 0) return null;
    dropCharText = allChars[0]!;
  }
  const nextAttrs = new Map(blockEl.attrs);
  nextAttrs.delete("data-wo-drop-cap");
  nextAttrs.delete("data-wo-drop-lines");
  nextAttrs.delete("data-wo-drop-dist-pt");
  nextAttrs.delete("data-wo-drop-font");
  return {
    mode: rawMode === "margin" ? "margin" : "drop",
    lines,
    hSpaceTw,
    dropFont,
    dropCharText,
    cleanedBodyEl: { ...blockEl, attrs: nextAttrs, children: filteredChildren }
  };
}

export function buildDropCapFirstParaXml(
  mode: "drop" | "margin",
  lines: number,
  hSpaceTw: number,
  dropFont: string,
  dropCharText: string,
  extraPPrInnerXml: string
): string {
  const hSpaceAttr = hSpaceTw > 0 ? ` w:hSpace="${hSpaceTw}"` : "";
  const frameXml = `<w:framePr w:dropCap="${mode}" w:lines="${lines}"${hSpaceAttr} w:wrap="around" w:vAnchor="text" w:hAnchor="page"/>`;
  const rFontsXml = dropFont
    ? `<w:rPr><w:rFonts w:ascii="${escapeXml(dropFont)}" w:hAnsi="${escapeXml(dropFont)}" w:eastAsia="${escapeXml(dropFont)}"/></w:rPr>`
    : "";
  return `<w:p><w:pPr>${extraPPrInnerXml}${frameXml}<w:keepNext/></w:pPr><w:r>${rFontsXml}<w:t xml:space="preserve">${escapeXml(dropCharText)}</w:t></w:r></w:p>`;
}

export function renderTxbxRichInnerHtml(
  txbxContent: LiteElement | undefined,
  ctx: DocxImportContext,
  fallbackInline: (nodeEl: LiteElement) => string
): { html: string; hasBlockStructures: boolean } {
  if (!txbxContent) return { html: "", hasBlockStructures: false };
  const hasNestedTable = findChildrenByLocal(txbxContent, "tbl").length > 0;
  const hasListPara = findChildrenByLocal(txbxContent, "p").some((paraNode) =>
    Boolean(findChildByLocal(findChildByLocal(paraNode, "pPr"), "numPr"))
  );
  if (ctx.convertBlockChildrenToHtml && (hasNestedTable || hasListPara || txbxContent.children.length > 0)) {
    return {
      html: ctx.convertBlockChildrenToHtml(txbxContent, ctx),
      hasBlockStructures: hasNestedTable || hasListPara
    };
  }
  const paras = txbxContent.children
    .filter((childNode) => childNode.localName === "p")
    .map((pNode) => `<span data-wo-tb-p="1" style="display:block;">${fallbackInline(pNode) || "<br/>"}</span>`);
  return {
    html: paras.length > 0 ? paras.join("") : escapeXml(txbxContent.textContent || ""),
    hasBlockStructures: false
  };
}

export function buildTxbxInnerXmlWithFallback(
  shapeEl: LiteElement,
  ctx: DocxExportContext,
  fallbackRuns: (containerNode: LiteElement) => string
): string {
  if (ctx.serializeBlockChildrenToXml) {
    const blockXml = ctx.serializeBlockChildrenToXml(shapeEl, 5000, ctx);
    if (blockXml) return blockXml;
  }
  const runs = fallbackRuns(shapeEl);
  return `<w:p>${runs}</w:p>`;
}
