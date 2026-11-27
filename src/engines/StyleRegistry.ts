import { t } from "../i18n";
import { refreshPageHeadingOutlineMarkers } from "./OutlineNumberingDom";
import { unwrapLiElementToOriginBlock } from "./WriterListAndParagraphEngine";
import {
  applyInlineCssToSelection,
  clearFormattingInSelection,
  getSelectedBlockElements,
  peekWriterRange,
  resolveBlockStyleIdForSelection,
  selectNodeAndSaveRange,
  setSavedWriterRange
} from "./WriterSelectionEngine";

export type StyleKind = "paragraph" | "character" | "linked";

export interface StyleDefinition {
  id: string;
  key: string;
  name: string;
  canonicalName: string;
  tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote";
  kind: StyleKind;
  basedOn: string;
  nextStyle: string;
  fontFamily: string;
  fontSizePt: number;
  color: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  textAlign: "left" | "center" | "right" | "justify";
  lineHeightRatio: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  indentLeftCh: number;
  firstLineIndentCh?: number;
  firstLineTw?: number;
  hangingTw?: number;
  leftTw?: number;
  rightTw?: number;
  lineRule?: "auto" | "exact" | "atLeast";
  lineTw?: number;
  outlineLevel?: number;
  isCustom: boolean;
  isQuickStyle: boolean;
  addToTemplate?: boolean;
  extraCss?: Record<string, string>;
}

const BUILTIN_STYLES: readonly StyleDefinition[] = [
  { id: "normal", key: "normal", name: "正文", canonicalName: "正文", tag: "p", kind: "paragraph", basedOn: "", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#1f2329", isBold: false, isItalic: false, isUnderline: false, textAlign: "justify", lineHeightRatio: 1, spaceBeforePt: 0, spaceAfterPt: 0, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "noSpacing", key: "noSpacing", name: "无间隔", canonicalName: "无间隔", tag: "p", kind: "paragraph", basedOn: "", nextStyle: "noSpacing", fontFamily: "宋体", fontSizePt: 10.5, color: "#475569", isBold: false, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1, spaceBeforePt: 0, spaceAfterPt: 0, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "heading1", key: "heading1", name: "标题 1", canonicalName: "标题 1", tag: "h1", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 22, color: "#1f2329", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.5, spaceBeforePt: 12, spaceAfterPt: 8, indentLeftCh: 0, outlineLevel: 1, isCustom: false, isQuickStyle: true },
  { id: "heading2", key: "heading2", name: "标题 2", canonicalName: "标题 2", tag: "h2", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "黑体", fontSizePt: 16, color: "#1e40af", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.5, spaceBeforePt: 10, spaceAfterPt: 6, indentLeftCh: 0, outlineLevel: 2, isCustom: false, isQuickStyle: true },
  { id: "heading3", key: "heading3", name: "标题 3", canonicalName: "标题 3", tag: "h3", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 15, color: "#1d4ed8", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.5, spaceBeforePt: 8, spaceAfterPt: 6, indentLeftCh: 0, outlineLevel: 3, isCustom: false, isQuickStyle: true },
  { id: "heading4", key: "heading4", name: "标题 4", canonicalName: "标题 4", tag: "h4", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "黑体", fontSizePt: 14, color: "#2563eb", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.5, spaceBeforePt: 8, spaceAfterPt: 4, indentLeftCh: 0, outlineLevel: 4, isCustom: false, isQuickStyle: true },
  { id: "heading5", key: "heading5", name: "标题 5", canonicalName: "标题 5", tag: "h5", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 12, color: "#3b82f6", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.2, spaceBeforePt: 6, spaceAfterPt: 4, indentLeftCh: 0, outlineLevel: 5, isCustom: false, isQuickStyle: false },
  { id: "heading6", key: "heading6", name: "标题 6", canonicalName: "标题 6", tag: "h6", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "黑体", fontSizePt: 10.5, color: "#64748b", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.2, spaceBeforePt: 6, spaceAfterPt: 4, indentLeftCh: 0, outlineLevel: 6, isCustom: false, isQuickStyle: false },
  { id: "heading7", key: "heading7", name: "标题 7", canonicalName: "标题 7", tag: "p", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#475569", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.15, spaceBeforePt: 4, spaceAfterPt: 2, indentLeftCh: 0, outlineLevel: 7, isCustom: false, isQuickStyle: false },
  { id: "heading8", key: "heading8", name: "标题 8", canonicalName: "标题 8", tag: "p", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#64748b", isBold: false, isItalic: true, isUnderline: false, textAlign: "left", lineHeightRatio: 1.15, spaceBeforePt: 4, spaceAfterPt: 2, indentLeftCh: 0, outlineLevel: 8, isCustom: false, isQuickStyle: false },
  { id: "heading9", key: "heading9", name: "标题 9", canonicalName: "标题 9", tag: "p", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "黑体", fontSizePt: 10, color: "#64748b", isBold: false, isItalic: true, isUnderline: false, textAlign: "left", lineHeightRatio: 1.15, spaceBeforePt: 4, spaceAfterPt: 2, indentLeftCh: 0, outlineLevel: 9, isCustom: false, isQuickStyle: false },
  { id: "titleCover", key: "titleCover", name: "标题 (封面)", canonicalName: "标题 (封面)", tag: "h1", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "Calibri Light", fontSizePt: 26, color: "#0f172a", isBold: true, isItalic: false, isUnderline: false, textAlign: "center", lineHeightRatio: 1.2, spaceBeforePt: 12, spaceAfterPt: 6, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "subtitle", key: "subtitle", name: "副标题", canonicalName: "副标题", tag: "h3", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "Calibri", fontSizePt: 14, color: "#64748b", isBold: false, isItalic: false, isUnderline: false, textAlign: "center", lineHeightRatio: 1.15, spaceBeforePt: 4, spaceAfterPt: 8, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "subtleEmphasis", key: "subtleEmphasis", name: "不明显强调", canonicalName: "不明显强调", tag: "p", kind: "character", basedOn: "", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#64748b", isBold: false, isItalic: true, isUnderline: false, textAlign: "left", lineHeightRatio: 1, spaceBeforePt: 0, spaceAfterPt: 0, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "emphasisItalic", key: "emphasisItalic", name: "强调 (斜体)", canonicalName: "强调 (斜体)", tag: "p", kind: "character", basedOn: "", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#d93026", isBold: false, isItalic: true, isUnderline: false, textAlign: "left", lineHeightRatio: 1, spaceBeforePt: 0, spaceAfterPt: 0, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "intenseEmphasis", key: "intenseEmphasis", name: "明显强调", canonicalName: "明显强调", tag: "p", kind: "character", basedOn: "", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#3662ec", isBold: true, isItalic: true, isUnderline: false, textAlign: "left", lineHeightRatio: 1, spaceBeforePt: 0, spaceAfterPt: 0, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "quote", key: "quote", name: "引用", canonicalName: "引用", tag: "blockquote", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 11, color: "#475569", isBold: false, isItalic: true, isUnderline: false, textAlign: "left", lineHeightRatio: 1.2, spaceBeforePt: 6, spaceAfterPt: 6, indentLeftCh: 2, isCustom: false, isQuickStyle: true, extraCss: { "border-left": "4px solid #cbd5e1", "padding-left": "12px" } },
  { id: "intenseQuote", key: "intenseQuote", name: "明显引用", canonicalName: "明显引用", tag: "blockquote", kind: "linked", basedOn: "normal", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 11, color: "#3662ec", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.2, spaceBeforePt: 8, spaceAfterPt: 8, indentLeftCh: 2, isCustom: false, isQuickStyle: true, extraCss: { "border-left": "4px solid #3662ec", "padding-left": "12px" } },
  { id: "bookTitle", key: "bookTitle", name: "书籍标题", canonicalName: "书籍标题", tag: "p", kind: "character", basedOn: "", nextStyle: "normal", fontFamily: "宋体", fontSizePt: 10.5, color: "#1f2329", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1, spaceBeforePt: 0, spaceAfterPt: 0, indentLeftCh: 0, isCustom: false, isQuickStyle: true },
  { id: "tocHeading", key: "tocHeading", name: "目录标题", canonicalName: "目录标题", tag: "h1", kind: "paragraph", basedOn: "heading1", nextStyle: "normal", fontFamily: "黑体", fontSizePt: 16, color: "#1e40af", isBold: true, isItalic: false, isUnderline: false, textAlign: "left", lineHeightRatio: 1.2, spaceBeforePt: 12, spaceAfterPt: 4, indentLeftCh: 0, isCustom: false, isQuickStyle: true }
];

const STYLE_LIST_OVERRIDES = new Map<string, Partial<StyleDefinition>>();
const customStyles: StyleDefinition[] = [];
const explicitCustomFieldsMap = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
let customStyleSeq = 1;

export interface WriterStyleRegistrySnapshot {
  customStyles: StyleDefinition[];
  builtinOverrides: Array<[string, Partial<StyleDefinition>]>;
  explicitCustomFields: Array<[string, string[]]>;
  customStyleSeq: number;
}

export function captureStyleRegistrySnapshot(): WriterStyleRegistrySnapshot {
  return {
    customStyles: customStyles.map((item) => ({ ...item, ...(item.extraCss ? { extraCss: { ...item.extraCss } } : {}) })),
    builtinOverrides: Array.from(STYLE_LIST_OVERRIDES.entries()).map(([keyName, patchVal]) => [keyName, { ...patchVal }]),
    explicitCustomFields: Array.from(explicitCustomFieldsMap.entries()).map(([keyName, fieldSet]) => [keyName, Array.from(fieldSet)]),
    customStyleSeq
  };
}

export function restoreStyleRegistrySnapshot(snapshot?: WriterStyleRegistrySnapshot | null): void {
  customStyles.length = 0;
  STYLE_LIST_OVERRIDES.clear();
  explicitCustomFieldsMap.clear();
  customStyleSeq = snapshot?.customStyleSeq && snapshot.customStyleSeq >= 1 ? snapshot.customStyleSeq : 1;
  if (snapshot) {
    for (const item of snapshot.customStyles ?? []) {
      customStyles.push({ ...item, ...(item.extraCss ? { extraCss: { ...item.extraCss } } : {}) });
    }
    for (const [keyName, patchVal] of snapshot.builtinOverrides ?? []) {
      STYLE_LIST_OVERRIDES.set(keyName, { ...patchVal });
    }
    for (const [keyName, fieldArr] of snapshot.explicitCustomFields ?? []) {
      explicitCustomFieldsMap.set(keyName, new Set(fieldArr));
    }
  }
  emitStyleChange();
}

export function resetStyleRegistryToDefault(): void {
  restoreStyleRegistrySnapshot(null);
}

function emitStyleChange(): void {
  listeners.forEach((cb) => cb());
}

export function subscribeStyleRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function mergeStyleIndentPatch<T extends Partial<StyleDefinition>>(base: T, patch: Partial<StyleDefinition>): T & Partial<StyleDefinition> {
  const merged = { ...base, ...patch };
  const hasPatchHanging = patch.hangingTw !== undefined && patch.hangingTw > 0;
  const hasPatchFirstLine = (patch.firstLineTw !== undefined && patch.firstLineTw > 0) || (patch.firstLineIndentCh !== undefined && patch.firstLineIndentCh > 0);
  if (hasPatchHanging) {
    merged.firstLineTw = undefined;
    merged.firstLineIndentCh = undefined;
  } else if (hasPatchFirstLine) {
    merged.hangingTw = undefined;
  } else if (patch.firstLineTw === 0 && !patch.hangingTw) {
    merged.hangingTw = undefined;
    merged.firstLineIndentCh = undefined;
  } else if (patch.hangingTw === 0 && !patch.firstLineTw) {
    merged.firstLineTw = undefined;
  }
  return merged;
}

export function getAllStyleDefinitions(): StyleDefinition[] {
  const rawBuiltins = BUILTIN_STYLES.map((item) => {
    const localized = t(`shell.stylePresets.${item.key}`);
    const displayName = localized && !localized.includes("shell.stylePresets.") ? localized : item.name;
    const override = STYLE_LIST_OVERRIDES.get(item.id);
    const merged = override ? mergeStyleIndentPatch(item, override) : item;
    return { ...merged, name: displayName } as StyleDefinition;
  });
  const combined = [...rawBuiltins, ...customStyles];
  const byId = new Map(combined.map((st) => [st.id, st]));
  return combined.map((st) => resolveInheritedStyleProps(st, byId, 0));
}

function resolveInheritedStyleProps(
  style: StyleDefinition,
  byId: Map<string, StyleDefinition>,
  depth: number
): StyleDefinition {
  if (!style.basedOn || depth > 6) return style;
  const parentRaw = byId.get(style.basedOn);
  if (!parentRaw) return style;
  const parentResolved = resolveInheritedStyleProps(parentRaw, byId, depth + 1);
  const parentOverride = STYLE_LIST_OVERRIDES.get(parentResolved.id);
  const selfOverride = STYLE_LIST_OVERRIDES.get(style.id);
  const explicitSelf = explicitCustomFieldsMap.get(style.id);
  const inheritedPatch: Partial<StyleDefinition> = {};
  const srcParent = parentOverride ? { ...parentResolved, ...parentOverride } : parentResolved;
  if (parentOverride || parentResolved.isCustom) {
    const hasOwnFont = Boolean(selfOverride?.fontFamily || explicitSelf?.has("fontFamily"));
    const hasOwnColor = Boolean(selfOverride?.color || explicitSelf?.has("color"));
    const hasOwnLh = Boolean(selfOverride?.lineHeightRatio || explicitSelf?.has("lineHeightRatio"));
    if (!hasOwnFont && srcParent.fontFamily) inheritedPatch.fontFamily = srcParent.fontFamily;
    if (!hasOwnColor && srcParent.color) inheritedPatch.color = srcParent.color;
    if ((parentOverride?.lineHeightRatio || parentResolved.isCustom) && !hasOwnLh) {
      inheritedPatch.lineHeightRatio = srcParent.lineHeightRatio;
    }
  }
  return { ...style, ...inheritedPatch };
}

export function hasBuiltinStyleOverrides(styleId: string): boolean {
  return STYLE_LIST_OVERRIDES.has(styleId);
}

export function applyNextStyleAfterEnterOnBlock(pageEl: HTMLElement, prevBlock: HTMLElement | null): void {
  if (!prevBlock) return;
  const prevStyleId = resolveBlockStyleIdForSelection(prevBlock);
  const prevDef = findStyleDefinitionById(prevStyleId);
  if (!prevDef?.nextStyle || prevDef.nextStyle === prevDef.id) return;
  const nextDef = findStyleDefinitionById(prevDef.nextStyle);
  const nextSibling = prevBlock.nextElementSibling as HTMLElement | null;
  if (!nextDef || !nextSibling || !pageEl.contains(nextSibling)) return;
  const css = toStyleCssMap(nextDef);
  if (nextSibling.tagName.toLowerCase() !== nextDef.tag) {
    const replacement = document.createElement(nextDef.tag);
    replacement.innerHTML = nextSibling.innerHTML || "<br/>";
    Object.entries(css).forEach(([propKey, propVal]) => replacement.style.setProperty(propKey, propVal));
    replacement.dataset.woStyleId = nextDef.id;
    nextSibling.replaceWith(replacement);
    const sel = window.getSelection();
    if (sel) {
      const rng = document.createRange();
      rng.setStart(replacement, 0);
      rng.collapse(true);
      sel.removeAllRanges();
      sel.addRange(rng);
    }
  } else {
    Object.entries(css).forEach(([propKey, propVal]) => nextSibling.style.setProperty(propKey, propVal));
    nextSibling.dataset.woStyleId = nextDef.id;
  }
}

export function findStyleDefinitionById(styleId: string): StyleDefinition | undefined {
  return getAllStyleDefinitions().find((item) => item.id === styleId);
}

export function findStyleByAlias(aliasName: string): StyleDefinition | undefined {
  const low = aliasName.trim().toLowerCase();
  return getAllStyleDefinitions().find(
    (item) => item.id.toLowerCase() === low || item.name.toLowerCase() === low || item.canonicalName.toLowerCase() === low
  );
}

export function generateNextCustomStyleName(): string {
  return t("writer.stylesPane.defaultNewName", { index: customStyleSeq });
}

export function validateStyleName(rawName: string, editingId?: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return "writer.stylesPane.errEmptyName";
  const conflict = getAllStyleDefinitions().find(
    (item) => item.id !== editingId && (item.name.toLowerCase() === trimmed.toLowerCase() || item.canonicalName.toLowerCase() === trimmed.toLowerCase())
  );
  return conflict ? "writer.stylesPane.errDuplicateName" : null;
}

function recordInitialExplicitCustomFields(
  styleId: string,
  spec: Pick<StyleDefinition, "basedOn" | "fontFamily" | "color" | "lineHeightRatio">
): void {
  const fieldSet = explicitCustomFieldsMap.get(styleId) ?? new Set<string>();
  const parentDef = spec.basedOn ? findStyleDefinitionById(spec.basedOn) : undefined;
  if (!parentDef) {
    if (spec.fontFamily) fieldSet.add("fontFamily");
    if (spec.color) fieldSet.add("color");
    if (spec.lineHeightRatio) fieldSet.add("lineHeightRatio");
  } else {
    if (spec.fontFamily && spec.fontFamily !== parentDef.fontFamily) fieldSet.add("fontFamily");
    if (spec.color && spec.color.toLowerCase() !== parentDef.color.toLowerCase()) fieldSet.add("color");
    if (spec.lineHeightRatio && spec.lineHeightRatio !== parentDef.lineHeightRatio) fieldSet.add("lineHeightRatio");
  }
  explicitCustomFieldsMap.set(styleId, fieldSet);
}

export function registerCustomStyle(input: Omit<StyleDefinition, "id" | "key" | "isCustom" | "canonicalName">): StyleDefinition {
  const id = `custom_${customStyleSeq}`;
  customStyleSeq += 1;
  const normalized = mergeStyleIndentPatch({}, input);
  const created: StyleDefinition = {
    ...(input as StyleDefinition),
    ...normalized,
    id,
    key: id,
    canonicalName: input.name.trim(),
    isCustom: true
  };
  recordInitialExplicitCustomFields(id, created);
  customStyles.push(created);
  emitStyleChange();
  return created;
}

export function upsertImportedDocxCustomStyle(spec: StyleDefinition): StyleDefinition {
  const builtinHit = BUILTIN_STYLES.find((st) => st.id.toLowerCase() === spec.id.toLowerCase());
  if (builtinHit) return builtinHit;
  const existingIdx = customStyles.findIndex((st) => st.id === spec.id);
  const normalized = mergeStyleIndentPatch({ ...spec, key: spec.id, isCustom: true }, spec) as StyleDefinition;
  recordInitialExplicitCustomFields(normalized.id, normalized);
  if (existingIdx >= 0) customStyles[existingIdx] = normalized;
  else customStyles.push(normalized);
  emitStyleChange();
  return normalized;
}

export function updateRegisteredStyle(styleId: string, patch: Partial<StyleDefinition>): StyleDefinition | null {
  const customIdx = customStyles.findIndex((item) => item.id === styleId);
  if (customIdx >= 0) {
    customStyles[customIdx] = mergeStyleIndentPatch(customStyles[customIdx]!, patch) as StyleDefinition;
    const fieldSet = explicitCustomFieldsMap.get(styleId) ?? new Set<string>();
    if (patch.fontFamily !== undefined) fieldSet.add("fontFamily");
    if (patch.color !== undefined) fieldSet.add("color");
    if (patch.lineHeightRatio !== undefined) fieldSet.add("lineHeightRatio");
    explicitCustomFieldsMap.set(styleId, fieldSet);
    emitStyleChange();
    return customStyles[customIdx]!;
  }
  const builtin = BUILTIN_STYLES.find((item) => item.id === styleId);
  if (!builtin) return null;
  const prevOverride = STYLE_LIST_OVERRIDES.get(styleId) ?? {};
  STYLE_LIST_OVERRIDES.set(styleId, mergeStyleIndentPatch(prevOverride, patch));
  emitStyleChange();
  return findStyleDefinitionById(styleId) ?? null;
}

export function deleteRegisteredStyle(styleId: string): boolean {
  const idx = customStyles.findIndex((item) => item.id === styleId);
  if (idx < 0) return false;
  customStyles.splice(idx, 1);
  explicitCustomFieldsMap.delete(styleId);
  emitStyleChange();
  return true;
}

function resolveStyleTextIndentCss(style: StyleDefinition): string {
  if (style.hangingTw && style.hangingTw > 0) {
    return `-${Number((style.hangingTw / 20).toFixed(2))}pt`;
  }
  if (style.firstLineTw !== undefined && style.firstLineTw > 0) {
    return `${Number((style.firstLineTw / 20).toFixed(2))}pt`;
  }
  if (style.firstLineIndentCh && style.firstLineIndentCh !== 0) {
    return `${Number((style.firstLineIndentCh * style.fontSizePt).toFixed(2))}pt`;
  }
  return "0pt";
}

function resolveStyleLineHeightCss(style: StyleDefinition): string {
  if ((style.lineRule === "exact" || style.lineRule === "atLeast") && style.lineTw && style.lineTw > 0) {
    return `${Number((style.lineTw / 20).toFixed(2))}pt`;
  }
  return String(style.lineHeightRatio);
}

export function toStyleCssMap(style: StyleDefinition): Record<string, string> {
  const leftMarginCss = style.leftTw !== undefined
    ? (style.leftTw > 0 ? `${Number((style.leftTw / 20).toFixed(2))}pt` : "")
    : (style.indentLeftCh > 0 ? `${Number((style.indentLeftCh * 10.5).toFixed(2))}pt` : "");
  const rightMarginCss = style.rightTw && style.rightTw > 0 ? `${Number((style.rightTw / 20).toFixed(2))}pt` : "";
  const css: Record<string, string> = {
    "font-family": `"${style.fontFamily}", sans-serif`,
    "font-size": `${style.fontSizePt}pt`,
    color: style.color,
    "font-weight": style.isBold ? "700" : "400",
    "font-style": style.isItalic ? "italic" : "normal",
    "text-decoration": style.isUnderline ? "underline" : "none",
    "text-align": style.textAlign,
    "text-indent": resolveStyleTextIndentCss(style),
    "line-height": resolveStyleLineHeightCss(style),
    "margin-top": style.spaceBeforePt > 0 ? `${style.spaceBeforePt}pt` : "0pt",
    "margin-bottom": style.spaceAfterPt > 0 ? `${style.spaceAfterPt}pt` : "0pt",
    "margin-left": leftMarginCss,
    "margin-right": rightMarginCss
  };
  return { ...css, ...(style.extraCss ?? {}) };
}

function applyResolvedCssMapToBlock(blockEl: HTMLElement, css: Record<string, string>): void {
  const isListItem = blockEl.tagName === "LI";
  for (const [propKey, propVal] of Object.entries(css)) {
    if (isListItem && propKey === "margin-left" && !propVal) continue;
    if (isListItem && propKey === "text-indent" && propVal === "0pt") continue;
    blockEl.style.setProperty(propKey, propVal);
  }
}

const WHOLE_BLOCK_CONFLICT_PROPS = ["font-size", "font-weight", "font-family", "color", "font-style", "line-height", "text-decoration"];

function stripWholeBlockConflictingSpans(blockEl: HTMLElement): void {
  const blockCleanLen = (blockEl.textContent ?? "").replace(/[\s\u200B]+/g, "").length;
  const spans = Array.from(blockEl.querySelectorAll<HTMLElement>("span")).reverse();
  for (const spanEl of spans) {
    if (spanEl.dataset.woFieldCode || spanEl.dataset.woFootnoteRef || spanEl.dataset.woEquation || spanEl.dataset.woShape || spanEl.dataset.woDropChar) {
      continue;
    }
    const spanCleanLen = (spanEl.textContent ?? "").replace(/[\s\u200B]+/g, "").length;
    if (blockCleanLen > 0 && spanCleanLen < blockCleanLen && spanCleanLen > 0) continue;
    for (const prop of WHOLE_BLOCK_CONFLICT_PROPS) spanEl.style.removeProperty(prop);
    if (!spanEl.className && !spanEl.id && Object.keys(spanEl.dataset).length === 0 && spanEl.style.cssText.trim() === "") {
      while (spanEl.firstChild) spanEl.parentNode?.insertBefore(spanEl.firstChild, spanEl);
      spanEl.remove();
    }
  }
}

function transformAndStyleSingleBlock(rawBlock: HTMLElement, style: StyleDefinition, css: Record<string, string>): HTMLElement {
  const unwrapped = rawBlock.tagName === "LI" ? unwrapLiElementToOriginBlock(rawBlock) : rawBlock;
  let targetBlk = unwrapped;
  if (unwrapped.tagName.toLowerCase() !== style.tag && unwrapped.parentElement) {
    const replacement = document.createElement(style.tag);
    if (unwrapped.id) replacement.id = unwrapped.id;
    while (unwrapped.firstChild) replacement.appendChild(unwrapped.firstChild);
    unwrapped.replaceWith(replacement);
    targetBlk = replacement;
  }
  stripWholeBlockConflictingSpans(targetBlk);
  delete targetBlk.dataset.woOrigBlockFs;
  delete targetBlk.dataset.woAutoTightLh;
  targetBlk.style.removeProperty("text-indent");
  applyResolvedCssMapToBlock(targetBlk, css);
  targetBlk.dataset.woStyleId = style.id;
  targetBlk.dataset.woCustomStyle = style.name;
  if (style.outlineLevel) {
    targetBlk.dataset.woOutlineLevel = String(style.outlineLevel);
  } else {
    delete targetBlk.dataset.woOutlineLevel;
    delete targetBlk.dataset.woHeadingMarker;
    delete targetBlk.dataset.woHeadingOutlineIndented;
  }
  return targetBlk;
}

function restoreSelectionAcrossStyledBlocks(styledBlocks: HTMLElement[], wasCollapsed: boolean): void {
  if (styledBlocks.length === 0) return;
  const rng = document.createRange();
  if (wasCollapsed && styledBlocks.length === 1) {
    rng.setStart(styledBlocks[0], 0);
    rng.collapse(true);
  } else {
    rng.setStart(styledBlocks[0], 0);
    const last = styledBlocks[styledBlocks.length - 1];
    rng.setEnd(last, last.childNodes.length);
  }
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(rng);
  }
  setSavedWriterRange(rng);
}

function extractRangeCleanCharCount(selRange: Range): number {
  const rawStr = typeof selRange.toString === "function" ? selRange.toString() : "";
  if (rawStr) return rawStr.replace(/[\s\u200B]+/g, "").length;
  try {
    const frag = selRange.cloneContents();
    return (frag.textContent ?? "").replace(/[\s\u200B]+/g, "").length;
  } catch (rangeErr: unknown) {
    return rangeErr instanceof Error ? 0 : 0;
  }
}

function shouldApplyLinkedStyleInline(prevRange: Range | null, blocks: readonly HTMLElement[]): boolean {
  if (!prevRange || prevRange.collapsed || blocks.length !== 1) return false;
  const blockCleanLen = (blocks[0]!.textContent ?? "").replace(/[\s\u200B]+/g, "").length;
  if (blockCleanLen === 0) return false;
  const selCleanLen = extractRangeCleanCharCount(prevRange);
  return selCleanLen > 0 && selCleanLen < blockCleanLen;
}

export function applyStyleDefinitionToPage(pageEl: HTMLElement, style: StyleDefinition): void {
  const prevRange = peekWriterRange(pageEl);
  const blocks = style.kind === "character" ? [] : getSelectedBlockElements(pageEl);
  if (style.kind === "character" || (style.kind === "linked" && shouldApplyLinkedStyleInline(prevRange, blocks))) {
    const charCss: Record<string, string> = {
      "font-family": `"${style.fontFamily}", sans-serif`,
      "font-size": `${style.fontSizePt}pt`,
      color: style.color,
      "font-weight": style.isBold ? "700" : "400",
      "font-style": style.isItalic ? "italic" : "normal",
      "text-decoration": style.isUnderline ? "underline" : "none"
    };
    applyInlineCssToSelection(pageEl, charCss, Object.keys(charCss));
    return;
  }
  const wasCollapsed = Boolean(prevRange?.collapsed);
  if (blocks.length === 0) return;
  const css = toStyleCssMap(style);
  const styledBlocks = blocks.map((blk) => transformAndStyleSingleBlock(blk, style, css));
  refreshPageHeadingOutlineMarkers(pageEl);
  restoreSelectionAcrossStyledBlocks(styledBlocks, wasCollapsed);
}

export function refreshCascadedStyleBlocksInPage(pageEl: HTMLElement): void {
  const allStyles = new Map(getAllStyleDefinitions().map((st) => [st.id, st]));
  pageEl.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6, blockquote, li").forEach((blk) => {
    const stId = resolveBlockStyleIdForSelection(blk);
    const resolved = allStyles.get(stId);
    if (!resolved) return;
    applyResolvedCssMapToBlock(blk, toStyleCssMap(resolved));
  });
}

export { resolveBlockStyleIdForSelection as resolveBlockStyleId };

export function findBlocksMatchingStyleId(pageEl: HTMLElement, styleId: string): HTMLElement[] {
  const all = Array.from(pageEl.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6, blockquote, li"));
  return all.filter((blk) => resolveBlockStyleIdForSelection(blk) === styleId);
}

export function selectAllStyleInstances(pageEl: HTMLElement, styleId: string): number {
  const matched = findBlocksMatchingStyleId(pageEl, styleId);
  if (matched.length === 0) return 0;
  const range = document.createRange();
  range.setStartBefore(matched[0]);
  range.setEndAfter(matched[matched.length - 1]);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  selectNodeAndSaveRange(matched[0]);
  return matched.length;
}

export function cascadeUpdateAllStyleInstances(pageEl: HTMLElement, style: StyleDefinition): number {
  const matchedBlocks = findBlocksMatchingStyleId(pageEl, style.id);
  const css = toStyleCssMap(style);
  for (const blockItem of matchedBlocks) {
    applyResolvedCssMapToBlock(blockItem, css);
    blockItem.dataset.woStyleId = style.id;
    blockItem.dataset.woCustomStyle = style.name;
    if (style.outlineLevel) {
      blockItem.dataset.woOutlineLevel = String(style.outlineLevel);
    } else if (style.tag === "p" || blockItem.tagName === "LI") {
      delete blockItem.dataset.woOutlineLevel;
    }
  }
  return matchedBlocks.length;
}

export function clearInstancesByStyleId(pageEl: HTMLElement, styleId: string): number {
  const matched = findBlocksMatchingStyleId(pageEl, styleId);
  for (const blk of matched) {
    selectNodeAndSaveRange(blk);
    clearFormattingInSelection(pageEl);
    delete blk.dataset.woStyleId;
    delete blk.dataset.woCustomStyle;
  }
  return matched.length;
}

export function updateStyleToMatchBlock(styleId: string, blockEl: HTMLElement): StyleDefinition | null {
  const cs = window.getComputedStyle(blockEl);
  const weightNum = Number.parseInt(cs.fontWeight, 10);
  const sizePx = Number.parseFloat(cs.fontSize) || 14;
  return updateRegisteredStyle(styleId, {
    fontFamily: cs.fontFamily.split(",")[0]?.replace(/["']/g, "").trim() || "宋体",
    fontSizePt: Number(((sizePx * 72) / 96).toFixed(1)),
    color: cs.color,
    isBold: cs.fontWeight === "bold" || weightNum >= 600,
    isItalic: cs.fontStyle === "italic",
    textAlign: (["left", "center", "right", "justify"].includes(cs.textAlign) ? cs.textAlign : "left") as StyleDefinition["textAlign"]
  });
}

export function describeStyleFormatting(style: StyleDefinition): string {
  const parts = [style.fontFamily, `${style.fontSizePt}pt`];
  if (style.isBold) parts.push(t("writer.stylesPane.descBold"));
  if (style.isItalic) parts.push(t("writer.stylesPane.descItalic"));
  if (style.isUnderline) parts.push(t("writer.stylesPane.descUnderline"));
  parts.push(t(`writer.paragraphDialog.align${style.textAlign[0].toUpperCase()}${style.textAlign.slice(1)}`));
  if (style.spaceBeforePt > 0) parts.push(t("writer.stylesPane.descSpaceBefore", { pt: style.spaceBeforePt }));
  if (style.spaceAfterPt > 0) parts.push(t("writer.stylesPane.descSpaceAfter", { pt: style.spaceAfterPt }));
  return parts.join(", ");
}
