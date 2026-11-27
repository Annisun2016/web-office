/**
 * XLSX 标准 OOXML 数据验证 (<dataValidations>)、条件格式 (<conditionalFormatting>) 与差异格式池 (<dxfs>) 双向同构编解码器
 * 对齐 ECMA-376 SpreadsheetML 规范，无需私有扩展即可与 Microsoft Excel / 桌面办公表格双向互通
 */

import {
  ensureWorksheetRuntimeObjects,
  isCoordInsideRangeString,
  type EtVisualCondRuleMode,
  type IEtRuntimeConditionalRule
} from "./EtContextualTabActivator";
import type { DataValidationType, ErrorAlertStyle, IDataValidationRule, ValidationOperator } from "./EtDataValidationEngine";
import { buildCellCoordString, parseCellCoordString } from "./EtFormulaEvaluator";
import type { EtWorksheetData } from "./EtSpreadsheetCanvas";
import {
  decodeXmlEntities,
  normalizeHexRgb,
  readXmlAttr,
  rgbAttrToCssHex,
  stripOoxmlFormulaFunctionPrefixes
} from "./EtXlsxStyleAndMetaHelper";
import { sanitizeXml10Text } from "./Xml10Sanitizer";

function escapeXmlStr(raw: string): string {
  return sanitizeXml10Text(raw).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const DV_TYPE_TO_XML: Readonly<Record<DataValidationType, string>> = {
  ANY: "none",
  WHOLE_NUMBER: "whole",
  DECIMAL: "decimal",
  LIST: "list",
  DATE: "date",
  TEXT_LENGTH: "textLength",
  CUSTOM: "custom"
};

const XML_TO_DV_TYPE: Readonly<Record<string, DataValidationType>> = {
  none: "ANY",
  whole: "WHOLE_NUMBER",
  decimal: "DECIMAL",
  list: "LIST",
  date: "DATE",
  textlength: "TEXT_LENGTH",
  custom: "CUSTOM"
};

const DV_OP_TO_XML: Readonly<Record<ValidationOperator, string>> = {
  BETWEEN: "between",
  NOT_BETWEEN: "notBetween",
  EQUAL: "equal",
  NOT_EQUAL: "notEqual",
  GREATER_THAN: "greaterThan",
  LESS_THAN: "lessThan",
  GREATER_EQUAL: "greaterThanOrEqual",
  LESS_EQUAL: "lessThanOrEqual"
};

const XML_TO_DV_OP: Readonly<Record<string, ValidationOperator>> = {
  between: "BETWEEN",
  notbetween: "NOT_BETWEEN",
  equal: "EQUAL",
  notequal: "NOT_EQUAL",
  greaterthan: "GREATER_THAN",
  lessthan: "LESS_THAN",
  greaterthanorequal: "GREATER_EQUAL",
  lessthanorequal: "LESS_EQUAL"
};

export interface XlsxDxfCatalog {
  dxfsXml: string;
  registerHighlightDxf: (bgHex: string, textHex?: string) => number;
}

export function createXlsxDxfBuilder(): {
  registerHighlightDxf: (bgHex: string, textHex?: string) => number;
  buildDxfsXml: () => string;
} {
  const dxfNodes: string[] = [];
  const keyMap = new Map<string, number>();
  return {
    registerHighlightDxf: (bgHex: string, textHex = "#991b1b"): number => {
      const k = `${bgHex}|${textHex}`;
      const existing = keyMap.get(k);
      if (existing !== undefined) return existing;
      const bgRgb = normalizeHexRgb(bgHex) ?? "FFFECACA";
      const fgRgb = normalizeHexRgb(textHex) ?? "FF991B1B";
      const idx = dxfNodes.push(
        `<dxf><font><color rgb="${fgRgb}"/></font><fill><patternFill patternType="solid"><fgColor rgb="${bgRgb}"/><bgColor rgb="${bgRgb}"/></patternFill></fill></dxf>`
      ) - 1;
      keyMap.set(k, idx);
      return idx;
    },
    buildDxfsXml: () => (dxfNodes.length > 0 ? `<dxfs count="${dxfNodes.length}">${dxfNodes.join("")}</dxfs>` : "")
  };
}

export function parseDxfsColorsFromStylesXml(stylesXml: string): string[] {
  const dxfsBody = stylesXml.match(/<dxfs\b[^>]*>([\s\S]*?)<\/dxfs>/i)?.[1] ?? "";
  return Array.from(dxfsBody.matchAll(/<dxf\b[^>]*>([\s\S]*?)<\/dxf>/gi)).map((mItem) => {
    const bgMatch = mItem[1].match(/<(?:bgColor|fgColor)\b[^>]*\brgb="([^"]+)"/i);
    return rgbAttrToCssHex(bgMatch?.[1]) ?? "#fecaca";
  });
}

export type XlsxCellIsOperator =
  | "lessThan"
  | "lessThanOrEqual"
  | "greaterThan"
  | "greaterThanOrEqual"
  | "equal"
  | "notEqual"
  | "between"
  | "notBetween";

export interface IEtExtendedConditionalRule extends IEtRuntimeConditionalRule {
  cellIsOperator?: XlsxCellIsOperator;
  threshold2?: number;
  formula1?: string;
  formula2?: string;
  useFormula2Tag?: boolean;
  cfGroupKey?: string;
  stopIfTrue?: boolean;
  sqrefAnchor?: string;
}

const XML_TO_CELL_IS_OP: Readonly<Record<string, XlsxCellIsOperator>> = {
  lessthan: "lessThan",
  lessthanorequal: "lessThanOrEqual",
  greaterthan: "greaterThan",
  greaterthanorequal: "greaterThanOrEqual",
  equal: "equal",
  notequal: "notEqual",
  between: "between",
  notbetween: "notBetween"
};

export function isQuotedStaticValidationList(rawFormula1: string): boolean {
  if (rawFormula1.length < 2 || !rawFormula1.startsWith('"') || !rawFormula1.endsWith('"')) {
    return false;
  }
  return !rawFormula1.slice(1, -1).replace(/""/g, "").includes('"');
}

export function isFormulaLikeListValidationExpr(rawFormula1: string): boolean {
  const trimmed = rawFormula1.trim();
  if (!trimmed || isQuotedStaticValidationList(trimmed)) return false;
  if (trimmed.startsWith("=")) return true;
  if (/^[A-Za-z_][A-Za-z0-9_.]*\s*\(/.test(trimmed)) return true;
  if (/^(?:'(?:''|[^'])+'|[A-Za-z0-9_.\u4e00-\u9fa5]+)!/.test(trimmed)) return true;
  if (/^\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+$/.test(trimmed)) return true;
  return false;
}

function parseSafeConditionalScalarNumber(raw: number | string | undefined): number {
  if (raw === undefined) return Number.NaN;
  if (typeof raw === "number") return raw;
  const trimmed = raw.trim();
  if (!trimmed || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return Number.NaN;
  const [mantissa] = trimmed.replace(/^[+-]/, "").split(/[eE]/);
  const sigDigits = (mantissa ?? "").replace(".", "").replace(/^0+/, "");
  return sigDigits.length <= 15 ? Number(trimmed) : Number.NaN;
}

export function evaluateCellIsConditionalRule(
  cellValue: number | string,
  operator: XlsxCellIsOperator,
  bound1: number | string,
  bound2?: number | string
): boolean {
  const numVal = parseSafeConditionalScalarNumber(cellValue);
  const numB1 = parseSafeConditionalScalarNumber(bound1);
  const numB2 = parseSafeConditionalScalarNumber(bound2);
  if (Number.isFinite(numVal) && Number.isFinite(numB1)) {
    if (operator === "lessThan") return numVal < numB1;
    if (operator === "lessThanOrEqual") return numVal <= numB1;
    if (operator === "greaterThan") return numVal > numB1;
    if (operator === "greaterThanOrEqual") return numVal >= numB1;
    if (operator === "equal") return numVal === numB1;
    if (operator === "notEqual") return numVal !== numB1;
    if (!Number.isFinite(numB2)) return false;
    const [lowVal, highVal] = [Math.min(numB1, numB2), Math.max(numB1, numB2)];
    return operator === "between" ? numVal >= lowVal && numVal <= highVal : numVal < lowVal || numVal > highVal;
  }
  const strVal = String(cellValue).toLowerCase();
  const strB1 = String(bound1).replace(/^"|"$/g, "").toLowerCase();
  if (operator === "equal") return strVal === strB1;
  if (operator === "notEqual") return strVal !== strB1;
  if (Number.isFinite(numVal) || Number.isFinite(numB1) || strVal === "" || strB1 === "") return false;
  if (operator === "lessThan") return strVal < strB1;
  if (operator === "lessThanOrEqual") return strVal <= strB1;
  if (operator === "greaterThan") return strVal > strB1;
  if (operator === "greaterThanOrEqual") return strVal >= strB1;
  if (bound2 === undefined) return false;
  const strB2 = String(bound2).replace(/^"|"$/g, "").toLowerCase();
  const [lowStr, highStr] = strB1 <= strB2 ? [strB1, strB2] : [strB2, strB1];
  return operator === "between" ? strVal >= lowStr && strVal <= highStr : strVal < lowStr || strVal > highStr;
}

function serializeCellIsCfRuleXml(
  extRule: IEtExtendedConditionalRule,
  dxfId: number,
  priority: number
): string {
  const op: XlsxCellIsOperator = extRule.cellIsOperator ?? (extRule.mode === "lessThan" ? "lessThan" : "greaterThan");
  const f1Text = extRule.formula1 !== undefined
    ? extRule.formula1.replace(/^=/, "")
    : String(extRule.threshold ?? 0);
  const needsSecond = op === "between" || op === "notBetween";
  const f2Text = extRule.formula2 !== undefined
    ? extRule.formula2.replace(/^=/, "")
    : extRule.threshold2 !== undefined
      ? String(extRule.threshold2)
      : needsSecond
        ? "0"
        : "";
  const secondNode = needsSecond || f2Text !== ""
    ? extRule.useFormula2Tag
      ? `<formula2>${escapeXmlStr(f2Text)}</formula2>`
      : `<formula>${escapeXmlStr(f2Text)}</formula>`
    : "";
  const stopAttr = extRule.stopIfTrue ? ' stopIfTrue="1"' : "";
  return `<cfRule type="cellIs" operator="${op}" dxfId="${dxfId}" priority="${priority}"${stopAttr}><formula>${escapeXmlStr(f1Text)}</formula>${secondNode}</cfRule>`;
}

function serializeSingleCfRule(
  rule: IEtRuntimeConditionalRule,
  priority: number,
  registerDxf: (bgHex: string, textHex?: string) => number
): string {
  const stopAttr = (rule as IEtExtendedConditionalRule).stopIfTrue ? ' stopIfTrue="1"' : "";
  if (rule.mode === "dataBar") {
    const rgb = normalizeHexRgb(rule.barColor ?? "#3b82f6") ?? "FF3B82F6";
    return `<cfRule type="dataBar" priority="${priority}"${stopAttr}><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="${rgb}"/></dataBar></cfRule>`;
  }
  if (rule.mode === "colorScale") {
    return `<cfRule type="colorScale" priority="${priority}"${stopAttr}><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale></cfRule>`;
  }
  if (rule.mode === "trafficLights" || rule.mode === "arrows3") {
    const setType = rule.mode === "arrows3" ? "3Arrows" : "3TrafficLights1";
    return `<cfRule type="iconSet" priority="${priority}"${stopAttr}><iconSet iconSet="${setType}"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet></cfRule>`;
  }
  const dxfId = registerDxf(rule.barColor ?? "#fecaca");
  if (rule.mode === "duplicate") {
    return `<cfRule type="duplicateValues" dxfId="${dxfId}" priority="${priority}"${stopAttr}/>`;
  }
  if (rule.mode === "formula") {
    const fExpr = escapeXmlStr((rule.formulaExpr ?? "TRUE").replace(/^=/, ""));
    return `<cfRule type="expression" dxfId="${dxfId}" priority="${priority}"${stopAttr}><formula>${fExpr}</formula></cfRule>`;
  }
  return serializeCellIsCfRuleXml(rule as IEtExtendedConditionalRule, dxfId, priority);
}

export function buildConditionalFormattingXmlBlocks(
  sheet: EtWorksheetData,
  registerDxf: (bgHex: string, textHex?: string) => number
): string {
  const rules = (sheet.runtimeObjects?.conditionalRules ?? []) as IEtExtendedConditionalRule[];
  if (rules.length === 0) return "";
  const groupedBlocks: Array<{ sqrefParts: string[]; rule: IEtExtendedConditionalRule }> = [];
  const groupIndexByKey = new Map<string, number>();
  for (const ruleItem of rules) {
    const cleanSeg = (ruleItem.range || "A1").replace(/\$/g, "").trim();
    if (ruleItem.cfGroupKey && groupIndexByKey.has(ruleItem.cfGroupKey)) {
      const targetIdx = groupIndexByKey.get(ruleItem.cfGroupKey)!;
      if (!groupedBlocks[targetIdx].sqrefParts.includes(cleanSeg)) {
        groupedBlocks[targetIdx].sqrefParts.push(cleanSeg);
      }
      continue;
    }
    if (ruleItem.cfGroupKey) groupIndexByKey.set(ruleItem.cfGroupKey, groupedBlocks.length);
    groupedBlocks.push({ sqrefParts: [cleanSeg], rule: ruleItem });
  }
  return groupedBlocks
    .map((blockItem, idx) => {
      const sqref = escapeXmlStr(blockItem.sqrefParts.join(" "));
      return `<conditionalFormatting sqref="${sqref}">${serializeSingleCfRule(blockItem.rule, idx + 1, registerDxf)}</conditionalFormatting>`;
    })
    .join("");
}

function compactCoordsToSqref(coords: readonly string[]): string {
  const byCol = new Map<number, number[]>();
  const rest: string[] = [];
  for (const coord of coords) {
    const parsedPos = parseCellCoordString(coord);
    if (!parsedPos) { rest.push(coord); continue; }
    const list = byCol.get(parsedPos.col) ?? [];
    list.push(parsedPos.row);
    byCol.set(parsedPos.col, list);
  }
  const segments: string[] = [...rest];
  for (const [col, rows] of byCol.entries()) {
    rows.sort((leftRow, rightRow) => leftRow - rightRow);
    let runStart = rows[0];
    let prev = rows[0];
    for (let i = 1; i <= rows.length; i += 1) {
      if (i < rows.length && rows[i] === prev + 1) { prev = rows[i]; continue; }
      const sCoord = buildCellCoordString(runStart, col);
      segments.push(prev > runStart ? `${sCoord}:${buildCellCoordString(prev, col)}` : sCoord);
      if (i < rows.length) { runStart = rows[i]; prev = rows[i]; }
    }
  }
  return segments.join(" ");
}

const MAX_DIRECT_DV_CELLS = 10_000;

function encodeListValidationFormula1Xml(rawF1: string): string {
  if (!rawF1) return "";
  if (isQuotedStaticValidationList(rawF1)) return rawF1;
  if (isFormulaLikeListValidationExpr(rawF1)) return rawF1.replace(/^=/, "").trim();
  return `"${rawF1.replace(/"/g, '""')}"`;
}

function serializeSingleDvRuleNode(rule: IDataValidationRule, sqref: string): string {
  const xmlType = DV_TYPE_TO_XML[rule.type] ?? "list";
  const opAttr = rule.type !== "LIST" && rule.type !== "CUSTOM" && rule.operator ? ` operator="${DV_OP_TO_XML[rule.operator] ?? "between"}"` : "";
  const blankAttr = rule.allowBlank !== false ? ' allowBlank="1"' : ' allowBlank="0"';
  const dropAttr = rule.type === "LIST" && rule.showDropDown === false ? ' showDropDown="1"' : "";
  const errStyle = rule.errorStyle === "WARNING" ? ' errorStyle="warning"' : rule.errorStyle === "INFORMATION" ? ' errorStyle="information"' : "";
  const pTitle = rule.inputTitle ? ` promptTitle="${escapeXmlStr(rule.inputTitle)}"` : "";
  const pMsg = rule.inputMessage ? ` prompt="${escapeXmlStr(rule.inputMessage)}"` : "";
  const errTitle = rule.errorTitle ? ` errorTitle="${escapeXmlStr(rule.errorTitle)}"` : "";
  const errMsg = rule.errorMessage ? ` error="${escapeXmlStr(rule.errorMessage)}"` : "";
  const rawF1 = (rule.formula1 ?? "").trim();
  const xmlF1 = rule.type === "LIST" ? encodeListValidationFormula1Xml(rawF1) : rawF1.replace(/^=/, "");
  const f1Node = xmlF1 ? `<formula1>${escapeXmlStr(xmlF1)}</formula1>` : "";
  const f2Node = rule.formula2 ? `<formula2>${escapeXmlStr(rule.formula2.replace(/^=/, ""))}</formula2>` : "";
  return `<dataValidation type="${xmlType}"${opAttr}${blankAttr}${dropAttr}${errStyle}${pTitle}${pMsg}${errTitle}${errMsg} showInputMessage="1" showErrorMessage="1" sqref="${escapeXmlStr(sqref)}">${f1Node}${f2Node}</dataValidation>`;
}

export function buildDataValidationsXmlBlock(sheet: EtWorksheetData): string {
  const map = sheet.runtimeObjects?.validationRules;
  const rangeList = sheet.runtimeObjects?.validationRanges ?? [];
  if ((!map || Object.keys(map).length === 0) && rangeList.length === 0) return "";
  const dvNodes: string[] = rangeList
    .filter((entry) => entry.sqref && entry.rule.type !== "ANY")
    .map((entry) => serializeSingleDvRuleNode(entry.rule, entry.sqref));
  const grouped = new Map<string, { rule: IDataValidationRule; coords: string[] }>();
  for (const [coord, rule] of Object.entries(map ?? {})) {
    if (!rule || rule.type === "ANY") continue;
    const isCoveredByLargeRange = rangeList.some((entry) =>
      entry.sqref.trim().split(/\s+/).some((seg) => seg && isCoordInsideRangeString(coord, seg))
    );
    if (isCoveredByLargeRange) continue;
    const { sqrefAnchor: _ignoredAnchor, ...cleanRuleForGroup } = rule;
    const sig = JSON.stringify(cleanRuleForGroup);
    const emptyCoords: string[] = [];
    const bucket = grouped.get(sig) ?? { rule: cleanRuleForGroup, coords: emptyCoords };
    bucket.coords.push(coord);
    grouped.set(sig, bucket);
  }
  for (const { rule, coords } of grouped.values()) {
    dvNodes.push(serializeSingleDvRuleNode(rule, compactCoordsToSqref(coords)));
  }
  return dvNodes.length > 0 ? `<dataValidations count="${dvNodes.length}">${dvNodes.join("")}</dataValidations>` : "";
}

function expandSqrefWithLargeRangeGuard(sqref: string): { coords: string[]; hasLargeRange: boolean } {
  const coords: string[] = [];
  let hasLargeRange = false;
  for (const seg of sqref.trim().split(/\s+/)) {
    if (!seg) continue;
    const parts = seg.replace(/\$/g, "").toUpperCase().split(":");
    const p1 = parseCellCoordString(parts[0] ?? "");
    const p2 = parseCellCoordString(parts[1] ?? parts[0] ?? "");
    if (!p1 || !p2) continue;
    const spanRows = Math.abs(p2.row - p1.row) + 1;
    const spanCols = Math.abs(p2.col - p1.col) + 1;
    if (spanRows * spanCols > MAX_DIRECT_DV_CELLS) {
      hasLargeRange = true;
      const sampleMaxR = Math.min(Math.max(p1.row, p2.row), Math.min(p1.row, p2.row) + 255);
      const sampleMaxC = Math.min(Math.max(p1.col, p2.col), Math.min(p1.col, p2.col) + 31);
      for (let i = Math.min(p1.row, p2.row); i <= sampleMaxR; i += 1) {
        for (let j = Math.min(p1.col, p2.col); j <= sampleMaxC; j += 1) coords.push(buildCellCoordString(i, j));
      }
      continue;
    }
    for (let i = Math.min(p1.row, p2.row); i <= Math.max(p1.row, p2.row); i += 1) {
      for (let j = Math.min(p1.col, p2.col); j <= Math.max(p1.col, p2.col); j += 1) coords.push(buildCellCoordString(i, j));
    }
  }
  return { coords, hasLargeRange };
}

function parseCfFormulaOperands(body: string): {
  f1Text: string;
  f2Text: string;
  useFormula2Tag: boolean;
} {
  const formulaTags = Array.from(body.matchAll(/<formula\b[^>]*>([\s\S]*?)<\/formula>/gi)).map((fMatch) =>
    decodeXmlEntities(fMatch[1] ?? "").trim()
  );
  const f1Alt = decodeXmlEntities(body.match(/<formula1\b[^>]*>([\s\S]*?)<\/formula1>/i)?.[1] ?? "").trim();
  const f2Explicit = decodeXmlEntities(body.match(/<formula2\b[^>]*>([\s\S]*?)<\/formula2>/i)?.[1] ?? "").trim();
  const f1Text = stripOoxmlFormulaFunctionPrefixes(formulaTags[0] ?? f1Alt);
  const secondStd = formulaTags[1] ?? "";
  const f2Text = stripOoxmlFormulaFunctionPrefixes(secondStd !== "" ? secondStd : f2Explicit);
  return { f1Text, f2Text, useFormula2Tag: secondStd === "" && f2Explicit !== "" };
}

function buildImportedCfRuleBase(
  rAttrs: string,
  body: string,
  dxfColors: readonly string[]
): Omit<IEtExtendedConditionalRule, "id" | "range"> {
  const rType = (readXmlAttr(rAttrs, "type") ?? "").toLowerCase();
  const opLow = (readXmlAttr(rAttrs, "operator") ?? "").toLowerCase();
  const dxfId = Number(readXmlAttr(rAttrs, "dxfId") ?? "-1");
  const { f1Text, f2Text, useFormula2Tag } = parseCfFormulaOperands(body);
  const barRgb = body.match(/<color\b[^>]*\brgb="([^"]+)"/i)?.[1];
  const isCellIs = rType === "cellis" || (!rType && Boolean(opLow));
  const cellIsOp: XlsxCellIsOperator | undefined = isCellIs ? (XML_TO_CELL_IS_OP[opLow] ?? "greaterThan") : undefined;
  const mode: EtVisualCondRuleMode =
    rType === "databar" ? "dataBar" : rType === "colorscale" ? "colorScale" : rType === "duplicatevalues" ? "duplicate"
    : rType === "iconset" ? (/arrow/i.test(body) ? "arrows3" : "trafficLights")
    : rType === "expression" ? "formula" : cellIsOp === "lessThan" || cellIsOp === "lessThanOrEqual" ? "lessThan" : "greaterThan";
  const parsed1 = parseSafeConditionalScalarNumber(f1Text);
  const parsed2 = parseSafeConditionalScalarNumber(f2Text);
  const num1 = Number.isFinite(parsed1) ? parsed1 : undefined;
  const num2 = Number.isFinite(parsed2) ? parsed2 : undefined;
  const stopRaw = (readXmlAttr(rAttrs, "stopIfTrue") ?? "").toLowerCase();
  const stopIfTrue = stopRaw === "1" || stopRaw === "true";
  return {
    mode,
    ...(cellIsOp ? { cellIsOperator: cellIsOp } : {}),
    ...(num1 !== undefined ? { threshold: num1 } : {}),
    ...(num2 !== undefined ? { threshold2: num2 } : {}),
    ...(isCellIs && f1Text ? { formula1: f1Text } : {}),
    ...(isCellIs && f2Text ? { formula2: f2Text } : {}),
    ...(isCellIs && useFormula2Tag ? { useFormula2Tag: true } : {}),
    ...(stopIfTrue ? { stopIfTrue: true } : {}),
    formulaExpr: mode === "formula" && f1Text ? (f1Text.startsWith("=") ? f1Text : `=${f1Text}`) : undefined,
    barColor: rgbAttrToCssHex(barRgb) ?? (dxfId >= 0 ? dxfColors[dxfId] : undefined)
  };
}

function parseConditionalFormattingIntoSheet(sheetXml: string, dxfColors: readonly string[], sheet: EtWorksheetData): void {
  let seq = 1;
  let grpSeq = 1;
  for (const cfBlock of sheetXml.matchAll(/<conditionalFormatting\b([^>]*)>([\s\S]*?)<\/conditionalFormatting>/gi)) {
    const rawSqref = (readXmlAttr(cfBlock[1], "sqref") ?? "A1").trim();
    const sqrefSegs = rawSqref.split(/\s+/).map((seg) => seg.trim()).filter((seg) => seg.length > 0);
    const activeSegs = sqrefSegs.length > 0 ? sqrefSegs : ["A1"];
    const firstParts = activeSegs[0]!.split(":");
    const anchorStart = parseCellCoordString(firstParts[0] ?? "A1");
    const anchorEnd = parseCellCoordString(firstParts[1] ?? firstParts[0] ?? "A1");
    const sqrefAnchor =
      anchorStart && anchorEnd
        ? buildCellCoordString(Math.min(anchorStart.row, anchorEnd.row), Math.min(anchorStart.col, anchorEnd.col))
        : undefined;
    for (const rMatch of cfBlock[2].matchAll(/<cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/cfRule>)/gi)) {
      const ruleBase = buildImportedCfRuleBase(rMatch[1], rMatch[2] ?? "", dxfColors);
      const cfGroupKey = activeSegs.length > 1 ? `imp_cf_grp_${grpSeq++}` : undefined;
      const targetRules = ensureWorksheetRuntimeObjects(sheet).conditionalRules as IEtExtendedConditionalRule[];
      for (const segItem of activeSegs) {
        targetRules.push({
          id: `imp_cf_${seq++}`,
          range: segItem.toUpperCase(),
          ...ruleBase,
          ...(cfGroupKey ? { cfGroupKey } : {}),
          ...(sqrefAnchor ? { sqrefAnchor } : {})
        });
      }
    }
  }
}

function decodeImportedListFormula1(dvType: DataValidationType, rawF1: string): string {
  if (dvType !== "LIST" || !rawF1) return rawF1;
  if (isQuotedStaticValidationList(rawF1)) {
    return rawF1.slice(1, -1).replace(/""/g, '"');
  }
  return rawF1.startsWith("=") ? rawF1 : `=${rawF1}`;
}

export function parseStandardValidationsAndCfIntoSheet(sheetXml: string, dxfColors: readonly string[], sheet: EtWorksheetData): void {
  parseConditionalFormattingIntoSheet(sheetXml, dxfColors, sheet);
  const dvSection = sheetXml.match(/<dataValidations\b[^>]*>([\s\S]*?)<\/dataValidations>/i)?.[1] ?? "";
  for (const dvMatch of dvSection.matchAll(/<dataValidation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/dataValidation>)/gi)) {
    const [attrs, inner] = [dvMatch[1], dvMatch[2] ?? ""];
    const dvType = XML_TO_DV_TYPE[(readXmlAttr(attrs, "type") ?? "list").toLowerCase()] ?? "LIST";
    const dvOp = XML_TO_DV_OP[(readXmlAttr(attrs, "operator") ?? "between").toLowerCase()];
    const rawF1 = stripOoxmlFormulaFunctionPrefixes(decodeXmlEntities(inner.match(/<formula1\b[^>]*>([\s\S]*?)<\/formula1>/i)?.[1] ?? "").trim());
    const rawF2 = stripOoxmlFormulaFunctionPrefixes(decodeXmlEntities(inner.match(/<formula2\b[^>]*>([\s\S]*?)<\/formula2>/i)?.[1] ?? "").trim());
    const cleanF1 = decodeImportedListFormula1(dvType, rawF1);
    const errStRaw = (readXmlAttr(attrs, "errorStyle") ?? "stop").toLowerCase();
    const errorStyle: ErrorAlertStyle = errStRaw === "warning" ? "WARNING" : errStRaw === "information" ? "INFORMATION" : "STOP";
    const rule: IDataValidationRule = {
      type: dvType, operator: dvOp, formula1: cleanF1 || undefined, formula2: rawF2 || undefined,
      allowBlank: readXmlAttr(attrs, "allowBlank") !== "0", showDropDown: readXmlAttr(attrs, "showDropDown") !== "1", errorStyle,
      inputTitle: readXmlAttr(attrs, "promptTitle") ? decodeXmlEntities(readXmlAttr(attrs, "promptTitle")!) : undefined,
      inputMessage: readXmlAttr(attrs, "prompt") ? decodeXmlEntities(readXmlAttr(attrs, "prompt")!) : undefined,
      errorTitle: readXmlAttr(attrs, "errorTitle") ? decodeXmlEntities(readXmlAttr(attrs, "errorTitle")!) : undefined,
      errorMessage: readXmlAttr(attrs, "error") ? decodeXmlEntities(readXmlAttr(attrs, "error")!) : undefined
    };
    const runtime = ensureWorksheetRuntimeObjects(sheet);
    const rawSqref = (readXmlAttr(attrs, "sqref") ?? "").trim();
    const firstSeg = rawSqref.split(/\s+/)[0] ?? "";
    const firstParts = firstSeg.replace(/\$/g, "").toUpperCase().split(":");
    const pStart = parseCellCoordString(firstParts[0] ?? "");
    const pEnd = parseCellCoordString(firstParts[1] ?? firstParts[0] ?? "");
    const sqrefAnchor = pStart && pEnd ? buildCellCoordString(Math.min(pStart.row, pEnd.row), Math.min(pStart.col, pEnd.col)) : undefined;
    const expanded = expandSqrefWithLargeRangeGuard(rawSqref);
    if (expanded.hasLargeRange && rawSqref) {
      runtime.validationRanges = runtime.validationRanges ?? [];
      runtime.validationRanges.push({ sqref: rawSqref, rule: { ...rule, ...(sqrefAnchor ? { sqrefAnchor } : {}) } });
    }
    for (const coord of expanded.coords) {
      runtime.validationRules[coord] = { ...rule, ...(sqrefAnchor ? { sqrefAnchor } : {}) };
    }
  }
}
