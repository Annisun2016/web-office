/**
 * 排版引擎的段落 / 文本行数据模型。
 * 所有几何量单位均为 twips。
 */

export type TypoJustification = "left" | "center" | "right" | "both" | "distribute";
export type TypoLineRule = "auto" | "exact" | "atLeast";
export type TypoCharKind = "ideograph" | "fullwidthPunct" | "latin" | "digit" | "space" | "tab" | "lineBreak" | "other";

export interface TypoRubyProps {
  rubyText: string;
  align?: "center" | "distributeSpace" | "distributeLetter" | "left" | "right";
  hps?: number;
  hpsRaise?: number;
  hpsBaseText?: number;
}

export interface TypoRunProps {
  /** 东亚字体 (w:rFonts/@w:eastAsia)，可为逻辑字体名 (宋体) 或现成的 CSS font-family 列表。 */
  eastAsiaFont: string;
  /** 西文字体 (w:rFonts/@w:ascii / @w:hAnsi)。 */
  asciiFont: string;
  /** 字号，半磅 (w:sz)。 */
  fontSizeHalfPt: number;
  bold: boolean;
  italic: boolean;
  /** CSS 颜色；w:color="auto" 对应黑色。 */
  color: string;
  /** 文字装饰 (w:u / w:strike / w:highlight / 上下标 / 着重号 / 文本效果)：绘制层使用。 */
  underline?: boolean;
  /** 下划线样式与颜色 (拼写检查为红色波浪线)；缺省为实线、文字颜色。 */
  underlineStyle?: "solid" | "double" | "thick" | "dotted" | "dashed" | "dashDot" | "dashDotDot" | "wavy";
  underlineColor?: string;
  strike?: boolean;
  /** 突出显示 (文字背景) 的 CSS 颜色；空串或缺省为无。 */
  highlight?: string;
  /** 字符底纹 (区别于荧光突出显示)。 */
  charShading?: string;
  /** 上标 / 下标基线偏移。 */
  script?: "superscript" | "subscript";
  /** 着重号。 */
  emphasisMark?: boolean;
  /** 字符边框或带圈字符外框。 */
  charBorder?: {
    cssBorder: string;
    isEnclosedCircle?: boolean;
    encloseShape?: "circle" | "square" | "triangle" | "rhombus";
  };
  /** 文本视觉效果（阴影 / 轮廓 / 渐变 / 字间距 / 3D 变换 / 倒影）。 */
  textShadow?: string;
  textStroke?: string;
  textGradient?: string;
  letterSpacingTw?: number;
  charScaleX?: number;
  transformCss?: string;
  reflectionCss?: string;
  /** 超链接目标与悬停提示（供页面视图 Ctrl/⌘+单击跳转与悬浮提示）。 */
  href?: string;
  linkTitle?: string;
  /** 正文内按所在物理页实时替换的页码域类型。 */
  dynamicPageField?: "PAGE" | "NUMPAGES";
  /** 当页页底物理脚注引用元数据。 */
  footnoteEntry?: TypoFootnoteEntry;
  /** 中文双行合一与字符合并 (w:eastAsianLayout w:combine="true")。 */
  combineCharacters?: {
    enabled: boolean;
    brackets?: "none" | "round" | "curly" | "square" | "angle";
  };
  /** 西文字偶间距微调门限 (半磅，w:kern)，字号大于等于此值时启用。 */
  kerningMinHalfPt?: number;
  /** 中文版式拼音指南与注音 (w:ruby)。 */
  ruby?: TypoRubyProps;
  /** 纵中横 (w:eastAsianLayout w:vert="1")。 */
  tateChuYoko?: boolean;
  /** 首字下沉首字标记（保留在 run 模型供选区/编辑，行内零占位防重影）。 */
  isDropCapChar?: boolean;
}

export interface TypoFootnoteEntry {
  id: string;
  marker: string;
  text: string;
}

export interface TypoNotesConfig {
  footnoteFormat?: "arabic" | "circled" | "romanLower" | "romanUpper" | "alphaLower" | "alphaUpper" | "symbol";
  startAt?: number;
  numberingRule?: "continuous" | "eachSection" | "eachPage";
  footnotePos?: "bottomOfPage" | "belowText" | "pageBottom" | "beneathText";
  endnotePos?: "endOfDoc" | "endOfSection" | "docEnd" | "sectEnd";
}

export interface TypoTabStop {
  posTw: number;
  align?: "left" | "center" | "right" | "decimal";
  leader?: "none" | "dotted" | "dashed" | "solid" | "middleDot";
}

export interface TypoParagraphBorders {
  top?: string;
  bottom?: string;
  left?: string;
  right?: string;
  between?: string;
}

export interface TypoParagraphProps {
  jc: TypoJustification;
  indLeftTw: number;
  indRightTw: number;
  /** 正值为首行缩进，负值为悬挂缩进 (w:ind/@w:firstLine 与 @w:hanging)。 */
  indFirstLineTw: number;
  spacingBeforeTw: number;
  spacingAfterTw: number;
  lineRule: TypoLineRule;
  /** lineRule=auto 时为 240 分之一倍行距；exact/atLeast 时为 twips。 */
  lineValue: number;
  snapToGrid: boolean;
  kinsoku: boolean;
  overflowPunct: boolean;
  topLinePunct?: boolean;
  autoSpaceDE: boolean;
  autoSpaceDN: boolean;
  widowControl: boolean;
  keepLines?: boolean;
  keepNext?: boolean;
  pageBreakBefore?: boolean;
  wordWrapLatin?: boolean;
  tabStops?: readonly TypoTabStop[];
  direction?: "ltr" | "rtl";
  borders?: TypoParagraphBorders;
  shadingColor?: string;
  autoHyphenation?: boolean;
  noHyphenate?: boolean;
  noPunctuationKerning?: boolean;
  textAlignment?: "auto" | "top" | "center" | "baseline" | "bottom";
}

export interface TypoRun {
  text: string;
  props: TypoRunProps;
  /** 由编辑器 DOM 提取时记录；纯模型 (测试、页眉页脚) 没有。 */
  source?: TypoRunSource;
}

/**
 * run 与编辑器 DOM 的对应关系 (页面视图编辑用)。
 * - 文本 run：node 为 Text 节点，offsets[i] 是 run.text 第 i 个 UTF-16 位置在 node.nodeValue 中的偏移，长度 text.length + 1；
 *   空白折叠、去掉的零宽空格都会让两者不一一对应。
 * - 换行 run ("\n")：node 为 <br>，offsets 为 [0, 1]，分别表示 <br> 之前与之后。
 */
export interface TypoRunSource {
  node: Node;
  offsets: number[];
}

/** 项目符号/编号 (绘制在首行文字左侧，不参与折行)。 */
export interface TypoListMarker {
  text: string;
  props: TypoRunProps;
  /** 符号随首行文字排在行内（list-style-position: inside）：首行文字向右让出符号宽度。 */
  isInside?: boolean;
  /** 编号位置（相对版心左侧，缇）：给出时符号按对齐方式锚定到此处，否则右对齐到首行文字左侧。 */
  numberPositionTw?: number;
  /** 编号对齐方式（对应 OpenXML w:lvlJc）。 */
  numberAlign?: "left" | "center" | "right";
  /** 编号后缀间距类型（对应 OpenXML w:suff）。 */
  followWith?: "tab" | "space" | "none";
  /** 编号级显式制表位（对应 OpenXML w:lvl/w:pPr/w:tabs/w:tab[@w:val='num']/@w:pos，缇）。 */
  tabPosTw?: number;
}

export interface TypoFloatingZone {
  side: "left" | "right" | "both";
  widthTw: number;
  heightTw: number;
  gapTw: number;
  layerMode?: "behind" | "inFront";
  source?: HTMLElement;
}

export interface TypoDropCapSpec {
  mode: "dropped" | "margin";
  charText: string;
  lines: number;
  distTw: number;
  fontFamily: string;
}

export interface TypoParagraph {
  runs: TypoRun[];
  props: TypoParagraphProps;
  /** 段落标记 (¶) 的字符属性，空段落的行高由它决定。 */
  markProps: TypoRunProps;
  listMarker?: TypoListMarker;
  /** 行号：本段禁止编号（禁止用于当前段落）。 */
  isLineNumberSuppressed?: boolean;
  /** 段内锚定的浮动环绕对象 (四周型 / 紧密型 / 上下型 / 衬于文字下方 / 浮于文字上方)。 */
  floatingZones?: readonly TypoFloatingZone[];
  /** 首字下沉或悬挂配置。 */
  dropCap?: TypoDropCapSpec;
  /** 是否命中「选择格式相似的文本」多段落高亮。 */
  isSimilarSelected?: boolean;
}

export interface TypoTableRowMetrics {
  rowHeightsTw: readonly number[];
  headerRowCount: number;
  cantSplitRows?: readonly boolean[];
}

export interface TypoTableSlice {
  startRow: number;
  endRow: number;
  repeatHeaderCount: number;
}

/** 分页输入：正文中的块级内容。source 为编辑器中对应的 DOM 元素 (用于不透明块的克隆绘制)。 */
export type TypoFlowBlock =
  | { kind: "paragraph"; paragraph: TypoParagraph; source?: HTMLElement }
  | {
      kind: "opaque";
      heightTw: number;
      spacingBeforeTw: number;
      spacingAfterTw: number;
      source?: HTMLElement;
      cantSplit?: boolean;
      tableRows?: TypoTableRowMetrics;
    }
  | {
      kind: "pageBreak";
      source?: HTMLElement;
      /** 奇数页 / 偶数页分节符：换到下一个奇数 / 偶数页（必要时多出一张空白页）。 */
      parity?: "odd" | "even";
      /** 分栏符：换到下一栏（单栏时换页）。 */
      isColumnBreak?: boolean;
      /** 分节后目标页面纸张方向。 */
      sectionOrientation?: "portrait" | "landscape";
      /** 分节后页码起始值 (w:pgNumType w:start)。 */
      pageNumberStart?: number;
      /** 分节后独立纸张尺寸 (twips)。 */
      sectionWidthTw?: number;
      sectionHeightTw?: number;
      /** 连续分节符：不换页，在当前页推进 Y 偏移并切换分栏配置。 */
      isContinuousSection?: boolean;
      sectionColsCount?: number;
      sectionColSpaceTw?: number;
      sectionHasColSep?: boolean;
    };

export interface TypoFontFace {
  /** CSS font-family 列表。 */
  cssFamily: string;
  weight: number;
  italic: boolean;
}

/** 排版原子：不可再分的折行单元 (一个东亚字符、一个西文词片段、一个空格/制表符/换行符)。 */
export interface TypoAtom {
  text: string;
  runIndex: number;
  /** 在所属 run.text 中的 UTF-16 起始偏移。 */
  charOffset: number;
  kind: TypoCharKind;
  lastKind: TypoCharKind;
  isEastAsian: boolean;
  fontSizeTw: number;
  face: TypoFontFace;
  advanceTw: number;
  /** compressPunctuation：开头标点被挤掉的前半空白。 */
  compressLeadTw: number;
  /** compressPunctuation：收尾标点被挤掉的后半空白。 */
  compressTrailTw: number;
  /** autoSpaceDE / autoSpaceDN：与前一原子之间插入的中西文间距 (行首不生效)。 */
  autoSpaceBeforeTw: number;
  /** 与下一原子之间禁止断行 (跨 run 的同一西文单词)。 */
  glueToNext: boolean;
  noLineStart: boolean;
  noLineEnd: boolean;
  hangable: boolean;
}

export interface TypoPositionedGlyph {
  atomIndex: number;
  text: string;
  runIndex: number;
  charOffset: number;
  /** 字形占位框左端 (相对栏左边界)。 */
  xTw: number;
  /** 字形绘制原点相对占位框左端的偏移 (前半被挤压时为负)。 */
  drawOffsetTw: number;
  widthTw: number;
  fontSizeTw: number;
  face: TypoFontFace;
  isEastAsian: boolean;
  kind: TypoCharKind;
  tabLeader?: "none" | "dotted" | "dashed" | "solid" | "middleDot";
  yOffsetTw?: number;
}

export interface TypoLineLayout {
  /** 相对段落内容区顶端 (已含段前间距)。 */
  topTw: number;
  heightTw: number;
  /** 基线相对行顶端的距离。 */
  baselineTw: number;
  /** 行框左端相对栏左边界的偏移 (含左缩进与首行缩进)。 */
  leftTw: number;
  availableTw: number;
  naturalWidthTw: number;
  /** 字形颜色等 run 属性可由 glyph.runIndex 回查 TypoParagraph.runs。 */
  glyphs: TypoPositionedGlyph[];
  isLastLine: boolean;
  /** 行末为手动换行符 (Shift+Enter)。 */
  endsWithLineBreak: boolean;
  hasHangingPunct: boolean;
}

export interface TypoParagraphLayout {
  spacingBeforeTw: number;
  spacingAfterTw: number;
  lines: TypoLineLayout[];
  /** 全部行高之和 (不含段前段后)。 */
  linesHeightTw: number;
  /** 段前 + 行高之和 + 段后。 */
  totalHeightTw: number;
}
