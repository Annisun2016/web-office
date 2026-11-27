import type { ColumnSettings } from "../ColumnSettings";
import type { LineNumberingState } from "../LineNumbering";
import type { TextDirectionMode } from "../TextDirectionSettings";

export const PKG_SCHEMA_BASE = "http://schemas.openxmlformats.org";
export const NS_CONTENT_TYPES = `${PKG_SCHEMA_BASE}/package/2006/content-types`;
export const NS_PKG_RELS = `${PKG_SCHEMA_BASE}/package/2006/relationships`;
export const NS_OFFICE_REL = `${PKG_SCHEMA_BASE}/officeDocument/2006/relationships`;
export const NS_WORD_MAIN = `${PKG_SCHEMA_BASE}/wordprocessingml/2006/main`;
export const NS_DRAWING_WP = `${PKG_SCHEMA_BASE}/drawingml/2006/wordprocessingDrawing`;
export const NS_DRAWING_MAIN = `${PKG_SCHEMA_BASE}/drawingml/2006/main`;
export const NS_DRAWING_PIC = `${PKG_SCHEMA_BASE}/drawingml/2006/picture`;
export const NS_MC = `${PKG_SCHEMA_BASE}/markup-compatibility/2006`;
export const NS_WORD_2010 = "http://schemas.microsoft.com/office/word/2010/wordml";
export const NS_WORD_2012 = "http://schemas.microsoft.com/office/word/2012/wordml";
export const NS_WORD_SHAPE = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";

export const REL_TYPE_OFFICE_DOC = `${NS_OFFICE_REL}/officeDocument`;
export const REL_TYPE_STYLES = `${NS_OFFICE_REL}/styles`;
export const REL_TYPE_SETTINGS = `${NS_OFFICE_REL}/settings`;
export const REL_TYPE_NUMBERING = `${NS_OFFICE_REL}/numbering`;
export const REL_TYPE_HEADER = `${NS_OFFICE_REL}/header`;
export const REL_TYPE_FOOTER = `${NS_OFFICE_REL}/footer`;
export const REL_TYPE_COMMENTS = `${NS_OFFICE_REL}/comments`;
export const REL_TYPE_COMMENTS_EXTENDED = "http://schemas.microsoft.com/office/2011/relationships/commentsExtended";
export const REL_TYPE_ENDNOTES = `${NS_OFFICE_REL}/endnotes`;
export const REL_TYPE_FOOTNOTES = `${NS_OFFICE_REL}/footnotes`;
export const REL_TYPE_IMAGE = `${NS_OFFICE_REL}/image`;
export const REL_TYPE_HYPERLINK = `${NS_OFFICE_REL}/hyperlink`;
export const REL_TYPE_OLE_OBJECT = `${NS_OFFICE_REL}/oleObject`;
export const REL_TYPE_PACKAGE = `${NS_OFFICE_REL}/package`;
export const REL_TYPE_CUSTOM_XML = `${NS_OFFICE_REL}/customXml`;
export const REL_TYPE_CUSTOM_XML_PROPS = `${NS_OFFICE_REL}/customXmlProps`;
export const REL_TYPE_SIGNATURE_ORIGIN = `${PKG_SCHEMA_BASE}/package/2006/relationships/digital-signature/origin`;
export const REL_TYPE_SIGNATURE = `${PKG_SCHEMA_BASE}/package/2006/relationships/digital-signature/signature`;

const WORD_MIME_PREFIX = "application/vnd.openxmlformats-officedocument.wordprocessingml";
export const MIME_WORD_MAIN = `${WORD_MIME_PREFIX}.document.main+xml`;
export const MIME_WORD_STYLES = `${WORD_MIME_PREFIX}.styles+xml`;
export const MIME_WORD_SETTINGS = `${WORD_MIME_PREFIX}.settings+xml`;
export const MIME_WORD_NUMBERING = `${WORD_MIME_PREFIX}.numbering+xml`;
export const MIME_WORD_HEADER = `${WORD_MIME_PREFIX}.header+xml`;
export const MIME_WORD_FOOTER = `${WORD_MIME_PREFIX}.footer+xml`;
export const MIME_WORD_COMMENTS = `${WORD_MIME_PREFIX}.comments+xml`;
export const MIME_WORD_COMMENTS_EXTENDED = `${WORD_MIME_PREFIX}.commentsExtended+xml`;
export const MIME_WORD_ENDNOTES = `${WORD_MIME_PREFIX}.endnotes+xml`;
export const MIME_WORD_FOOTNOTES = `${WORD_MIME_PREFIX}.footnotes+xml`;
export const MIME_OLE_OBJECT = "application/vnd.openxmlformats-officedocument.oleObject";
export const MIME_PACKAGE = "application/vnd.openxmlformats-officedocument.package";
export const MIME_CUSTOM_XML_PROPS = "application/vnd.openxmlformats-officedocument.customXmlProperties+xml";
export const MIME_SIGNATURE_ORIGIN = "application/vnd.openxmlformats-package.digital-signature-origin";
export const MIME_SIGNATURE_XML = "application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml";

export const EMU_PER_CSS_PX = 9525;
export const TWIPS_PER_PT = 20;
export const TWIPS_PER_CSS_PX = 15;
export const DEFAULT_NORMAL_HALF_PT = 21;

export const PAPER_TWIPS_BY_KEY: Readonly<Record<string, { widthTw: number; heightTw: number }>> = {
  a4: { widthTw: 11906, heightTw: 16838 },
  a3: { widthTw: 16838, heightTw: 23811 },
  a5: { widthTw: 8391, heightTw: 11906 },
  b4: { widthTw: 14570, heightTw: 20636 },
  b5: { widthTw: 9979, heightTw: 14173 },
  "16k": { widthTw: 10433, heightTw: 14740 },
  "32k": { widthTw: 7370, heightTw: 10433 },
  letter: { widthTw: 12240, heightTw: 15840 },
  legal: { widthTw: 12240, heightTw: 20160 },
  tabloid: { widthTw: 15840, heightTw: 24480 },
  executive: { widthTw: 10440, heightTw: 15120 }
};

export type LiteNode = LiteTextNode | LiteElement;

export interface LiteTextNode {
  readonly kind: "text";
  readonly text: string;
}

export interface LiteElement {
  readonly kind: "element";
  readonly tagName: string;
  readonly localName: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly childNodes: readonly LiteNode[];
  readonly children: readonly LiteElement[];
  readonly textContent: string;
  getAttribute(name: string): string | null;
}

export interface DocxDocGridSetup {
  type: "default" | "lines" | "linesAndChars" | "snapToChars";
  linePitchTw: number;
  charSpace?: number;
}

export interface DocxPageBordersSpec {
  style: string;
  colorHex: string;
  widthPt: number;
}

export interface DocxWatermarkSpec {
  text: string;
  color?: string;
  rotateDeg?: number;
  opacity?: number;
}

export interface DocxSectionSetup {
  paperKey: string;
  widthTw: number;
  heightTw: number;
  isLandscape: boolean;
  marginTopTw: number;
  marginBottomTw: number;
  marginLeftTw: number;
  marginRightTw: number;
  gutterTw?: number;
  isMirrorMargins?: boolean;
  headerDistanceTw: number;
  footerDistanceTw: number;
  columns: ColumnSettings;
  lineNumbering: LineNumberingState;
  docGrid?: DocxDocGridSetup;
  notesSettings?: DocxNotesSettings;
  pageBorders?: DocxPageBordersSpec;
  pageNumberFormat?: string;
  pageNumberStart?: number;
  textDirection?: TextDirectionMode;
}

export interface DocxRawHfPartBundle {
  xmlText: string;
  relsXmlText?: string;
  mediaEntries?: Array<{ fileName: string; bytes: Uint8Array; extension: string; mimeType: string }>;
  renderedTextSnapshot: string;
}

export interface DocxHeaderFooterData {
  headerText: string;
  footerTemplate: string;
  firstHeaderText?: string;
  firstFooterTemplate?: string;
  evenHeaderText?: string;
  evenFooterTemplate?: string;
  sectionHeaderByIdx?: Record<number | string, string>;
  sectionFooterByIdx?: Record<number | string, string>;
  rawHeaderParts?: Record<string, DocxRawHfPartBundle>;
  rawFooterParts?: Record<string, DocxRawHfPartBundle>;
  hasHeaderBottomRule: boolean;
  isFirstPageDifferent: boolean;
  isOddEvenDifferent: boolean;
}

export type DocxProtectionEditMode = "none" | "readOnly" | "comments" | "trackedChanges" | "forms";

export interface DocxNotePrSetup {
  pos?: "pageBottom" | "beneathText" | "docEnd" | "sectEnd";
  numFmt?: "decimal" | "decimalEnclosedCircle" | "lowerRoman" | "upperRoman" | "lowerLetter" | "upperLetter" | "symbol";
  numStart?: number;
  numRestart?: "continuous" | "eachSect" | "eachPage";
}

export interface DocxNotesSettings {
  footnotePr?: DocxNotePrSetup;
  endnotePr?: DocxNotePrSetup;
}

export interface DocxDocumentProtection {
  edit: DocxProtectionEditMode;
  enforcement: boolean;
  isFormatLimited?: boolean;
  isEditLimited?: boolean;
  password?: string;
  cryptProviderType?: string;
  cryptAlgorithmClass?: string;
  cryptAlgorithmType?: string;
  cryptAlgorithmSid?: number;
  cryptSpinCount?: number;
  hash?: string;
  salt?: string;
}

export interface DocxSignatureReference {
  uri: string;
  digestMethod: string;
  digestValue: string;
  isValid?: boolean;
}

export interface DocxDigitalSignatureSummary {
  id: string;
  subjectName?: string;
  issuerName?: string;
  signingTime?: string;
  comments?: string;
  certificateBase64?: string;
  references: DocxSignatureReference[];
  isValid: boolean;
  status: "VALID" | "TAMPERED" | "CORRUPTED";
}

export interface DocxSignatureFileEntry {
  fileName: string;
  bytes: Uint8Array;
}

export interface DocxCustomXmlPart {
  itemId: string;
  xmlContent: string;
  partName: string;
  propsPartName: string;
  schemaRefs?: string[];
}

export interface DocxExportOptions {
  section?: Partial<DocxSectionSetup>;
  headerFooter?: Partial<DocxHeaderFooterData>;
  protection?: DocxDocumentProtection;
  notesSettings?: DocxNotesSettings;
  pageBackgroundHex?: string;
  pageBorders?: DocxPageBordersSpec;
  watermark?: DocxWatermarkSpec;
  embeddings?: DocxEmbeddingEntry[];
  customXmlParts?: DocxCustomXmlPart[];
  signatureFiles?: DocxSignatureFileEntry[];
  preserveSignatures?: boolean;
}

export interface DocxImportedDocument {
  html: string;
  section: DocxSectionSetup;
  headerFooter: DocxHeaderFooterData;
  hasCustomHeaderFooter: boolean;
  protection?: DocxDocumentProtection;
  notesSettings?: DocxNotesSettings;
  pageBackgroundHex?: string;
  pageBorders?: DocxPageBordersSpec;
  watermark?: DocxWatermarkSpec;
  embeddings?: Map<string, Uint8Array>;
  customXmlParts?: DocxCustomXmlPart[];
  signatures?: DocxDigitalSignatureSummary[];
  signatureFiles?: DocxSignatureFileEntry[];
  embeddedFonts?: Map<string, Uint8Array>;
}

export interface DocxRelationshipEntry {
  id: string;
  type: string;
  target: string;
  isExternal?: boolean;
}

export interface DocxMediaEntry {
  relId: string;
  partName: string;
  extension: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface DocxEmbeddingEntry {
  relId: string;
  partName: string;
  fileName: string;
  progId: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface DocxCommentEntry {
  id: number;
  author: string;
  dateIso: string;
  text: string;
  isResolved?: boolean;
  repliesJson?: string;
  paraId?: string;
  parentParaId?: string;
  isReplyChild?: boolean;
}

export interface DocxNoteEntry {
  id: number;
  text: string;
}

export interface DocxListRegistration {
  numId: number;
  kind: "bullet" | "decimal" | "outline";
  numFmt?: string;
  start?: number;
  styleCode?: string;
  bulletChar?: string;
  explicitLevels?: DocxNumberingLevelInfo[];
  abstractNumKey?: string;
  startOverrides?: Array<{ ilvl: number; start: number }>;
}

export interface DocxExportContext {
  nextRelSeq: number;
  nextBookmarkId: number;
  nextRevisionId: number;
  nextDocPrId: number;
  nextCommentId?: number;
  rels: DocxRelationshipEntry[];
  media: DocxMediaEntry[];
  embeddings: DocxEmbeddingEntry[];
  customXmlParts: DocxCustomXmlPart[];
  signatureFiles: DocxSignatureFileEntry[];
  comments: DocxCommentEntry[];
  endnotes: Map<number, string>;
  footnotes: Map<number, string>;
  lists: DocxListRegistration[];
  usedStyleIds?: Set<string>;
  serializeBlockChildrenToXml?: (containerEl: LiteElement, bodyWidthTw: number, ctx: DocxExportContext) => string;
  headingOutlineNumId?: number;
  headingOutlineLinkedByLvl?: Map<number, number>;
  sectionBreakIndex?: number;
  nextHfPartSeq?: number;
  headerFooter?: DocxHeaderFooterData;
  watermark?: DocxWatermarkSpec;
  inheritedSectionSetup?: DocxSectionSetup;
  hfEntries?: Array<{ fileName: string; content: Uint8Array }>;
  hfOverrides?: Array<{ partName: string; contentType: string }>;
}

export interface DocxBorderSideSpec {
  val: string;
  szEighthPt: number;
  colorHex: string;
}

export interface DocxTableBordersSpec {
  top?: DocxBorderSideSpec;
  bottom?: DocxBorderSideSpec;
  left?: DocxBorderSideSpec;
  right?: DocxBorderSideSpec;
  insideH?: DocxBorderSideSpec;
  insideV?: DocxBorderSideSpec;
}

export type DocxTableConditionType =
  | "firstRow"
  | "lastRow"
  | "firstCol"
  | "lastCol"
  | "band1Horz"
  | "band2Horz"
  | "band1Vert"
  | "band2Vert";

export interface DocxTableStylePrSpec {
  fillHex?: string;
  borders?: DocxTableBordersSpec;
  isBold?: boolean;
  isItalic?: boolean;
  colorHex?: string;
}

export interface DocxTableLookSpec {
  val?: string;
  firstRow?: boolean;
  lastRow?: boolean;
  firstColumn?: boolean;
  lastColumn?: boolean;
  noHBand?: boolean;
  noVBand?: boolean;
}

export interface DocxStyleResolved {
  styleId: string;
  name: string;
  basedOn?: string;
  nextStyleId?: string;
  isDefault?: boolean;
  isCustom?: boolean;
  styleType?: "paragraph" | "character" | "table";
  fontFamily?: string;
  asciiFontFamily?: string;
  eastAsiaFontFamily?: string;
  headingLevel?: number;
  isBlockquote?: boolean;
  halfPtSize?: number;
  isBold?: boolean;
  isItalic?: boolean;
  colorHex?: string;
  jc?: string;
  beforeTw?: number;
  afterTw?: number;
  lineTw?: number;
  lineRule?: string;
  leftTw?: number;
  rightTw?: number;
  firstLineTw?: number;
  hangingTw?: number;
  firstLineChars?: number;
  numId?: number;
  ilvl?: number;
  hasBottomBorder?: boolean;
  tableBorders?: DocxTableBordersSpec;
  tblCellShadingHex?: string;
  tblStylePrMap?: Partial<Record<DocxTableConditionType, DocxTableStylePrSpec>>;
}

export interface DocxNumberingLevelInfo {
  ilvl: number;
  numFmt: string;
  lvlText: string;
  start?: number;
  leftTw?: number;
  hangingTw?: number;
  firstLineTw?: number;
  lvlJc?: "left" | "center" | "right";
  suff?: "tab" | "space" | "nothing";
  halfPtSize?: number;
  isBold?: boolean;
  isLgl?: boolean;
  lvlRestart?: number;
  linkedStyleId?: string;
}

export interface DocxNumberingResolved {
  numId: number;
  isBullet: boolean;
  isMultiLevel: boolean;
  levels: Map<number, DocxNumberingLevelInfo>;
}

export interface DocxImportContext {
  relsById: Map<string, DocxRelationshipEntry>;
  mediaDataUrlsByPart: Map<string, string>;
  embeddingsByPart: Map<string, Uint8Array>;
  embeddingDataUrlsByPart: Map<string, string>;
  customXmlParts: DocxCustomXmlPart[];
  customXmlPartsByItemId: Map<string, DocxCustomXmlPart>;
  signatures: DocxDigitalSignatureSummary[];
  signatureFiles: DocxSignatureFileEntry[];
  stylesById: Map<string, DocxStyleResolved>;
  numberingById: Map<number, DocxNumberingResolved>;
  themeColorsBySlot?: Map<string, string>;
  majorLatinFont?: string;
  majorEastAsiaFont?: string;
  minorLatinFont?: string;
  minorEastAsiaFont?: string;
  listCountersByNumId?: Map<number, { values: number[]; started: boolean[] }>;
  commentsById: Map<number, DocxCommentEntry>;
  endnotesById: Map<number, string>;
  footnotesById: Map<number, string>;
  referencedEndnotes: Array<{ id: number; text: string }>;
  referencedFootnotes: Array<{ id: number; text: string }>;
  embeddedFonts?: Map<string, Uint8Array>;
  convertBlockChildrenToHtml?: (containerEl: LiteElement, ctx: DocxImportContext) => string;
}

export interface InheritedRunStyle {
  isBold: boolean;
  isItalic: boolean;
  underlineKind: "" | "single" | "double" | "thick" | "dotted" | "dashed" | "dashDot" | "dashDotDot" | "wave";
  underlineColorHex: string | null;
  isStrike: boolean;
  isDoubleStrike: boolean;
  vertAlign: "" | "superscript" | "subscript";
  halfPtSize: number;
  colorHex: string | null;
  highlightHex: string | null;
  highlightName?: string | null;
  fontName: string | null;
  asciiFontName?: string | null;
  eastAsiaFontName?: string | null;
  rStyleId?: string | null;
  charSpacingTw: number;
  hasEmphasisDot: boolean;
  charBorderHex?: string | null;
  charScalePct?: number;
  kerningHalfPt?: number;
  combineCharacters?: {
    enabled: boolean;
    brackets?: "none" | "round" | "curly" | "square" | "angle";
  };
  tateChuYoko?: {
    enabled: boolean;
    compress?: boolean;
  };
}
