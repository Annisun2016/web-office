import { isEnglishLocale, t, tRibbonSubItem } from "../i18n";
import type { UiRibbonControl, UiSubmenuItem } from "../types/woBundle";
import { isModelBackedSubItemId } from "../ai/ModelBackedControlIds";
import { populateStructuredColorPaletteMenu } from "./RibbonColorPalette";
import {
  ensureChineseDictAndThemesLoaded,
  getLoadedOfficialThmxThemes
} from "../engines/WoWordToolsAndChineseEngine";
import {
  computeWordArtInlineCss,
  ensureWordArtAndSegmentLoaded,
  getLoadedWordArtPresets
} from "../engines/WoWordArtAndSegmentEngine";
import { getAllStyleDefinitions } from "../engines/StyleRegistry";
import { isExcludedHardwareOrPluginId } from "../engines/WriterCommandStatus";
import { getLastCustomMarginsTwips } from "../engines/WriterPaginationAndRuler";
import {
  clearActiveCascadeSubmenus,
  resolveCascadeSubmenuItems,
  showHoverCascadeSubmenu
} from "./RibbonCascadeAndGalleries";
import { createOfficeIconNode } from "./OfficeIconResolver";

const TABLE_GRID_ROWS = 8;
const TABLE_GRID_COLS = 10;
const TOAST_DURATION_MS = 2400;
const BUSY_TOAST_DURATION_MS = 120_000;

let activeToastTimer = 0;

export interface WoStylePresetItem {
  id: string;
  key: string;
  canonicalName: string;
  name: string;
  tag: string;
  size: string;
  weight: string;
  color: string;
}

export function getLocalizedStylePresets(): WoStylePresetItem[] {
  return getAllStyleDefinitions()
    .filter((style) => style.isQuickStyle || style.isCustom)
    .map((style) => ({
      id: style.id,
      key: style.key,
      canonicalName: style.canonicalName,
      name: style.name,
      tag: style.tag.toUpperCase(),
      size: `${Math.min(17, Math.max(10, Math.round(style.fontSizePt)))}px`,
      weight: style.isBold ? "700" : "400",
      color: style.color
    }));
}

interface BuiltinSubmenuEntry extends UiSubmenuItem {
  separatorBefore?: boolean;
}

const FONT_EFFECT_PRESET_SUB_IDS = new Set([
  "FontShadow",
  "FontReflection",
  "FontGlow",
  "FontThreeDRotation",
  "FontTransform"
]);

const checkedSubitemIds = new Set<string>();

export function syncCheckedSubitemIds(activeIds: Iterable<string>): void {
  checkedSubitemIds.clear();
  for (const itemId of activeIds) {
    if (itemId) checkedSubitemIds.add(itemId);
  }
}

const SHARED_WRITER_BORDER_SUBITEMS: BuiltinSubmenuEntry[] = [
  { id: "BottomBorder", label: "下框线", iconUrl: "", shortcut: "" },
  { id: "TopBorder", label: "上框线", iconUrl: "", shortcut: "" },
  { id: "LeftBorder", label: "左框线", iconUrl: "", shortcut: "" },
  { id: "RightBorder", label: "右框线", iconUrl: "", shortcut: "" },
  { id: "NoBorder", label: "无框线", iconUrl: "", shortcut: "", separatorBefore: true },
  { id: "AllBorders", label: "所有框线", iconUrl: "", shortcut: "", separatorBefore: true },
  { id: "OutsideBorders", label: "外侧框线", iconUrl: "", shortcut: "" },
  { id: "CrossBorder", label: "内部框线", iconUrl: "", shortcut: "" },
  { id: "HMiddleBorder", label: "内部横框线", iconUrl: "", shortcut: "" },
  { id: "VMiddleBorder", label: "内部竖框线", iconUrl: "", shortcut: "" }
];

const SHARED_WPP_SLIDE_LAYOUT_SUBITEMS: BuiltinSubmenuEntry[] = [
  { id: "SlideLayout_title", label: "Title Slide", iconUrl: "", shortcut: "" },
  { id: "SlideLayout_titleAndContent", label: "Title and Content", iconUrl: "", shortcut: "" },
  { id: "SlideLayout_twoColumn", label: "Two Content", iconUrl: "", shortcut: "" },
  { id: "SlideLayout_titleOnly", label: "Title Only", iconUrl: "", shortcut: "" },
  { id: "SlideLayout_blank", label: "Blank", iconUrl: "", shortcut: "" }
];

const GALLERY_BUILTIN_SUBITEMS: Record<string, BuiltinSubmenuEntry[]> = {
  Layout: SHARED_WPP_SLIDE_LAYOUT_SUBITEMS,
  NewSlideReplaceLayout: SHARED_WPP_SLIDE_LAYOUT_SUBITEMS,
  LayoutInDesignTab: SHARED_WPP_SLIDE_LAYOUT_SUBITEMS,
  NewSlideReplaceLayoutInDesignTab: SHARED_WPP_SLIDE_LAYOUT_SUBITEMS,
  SlideLayoutGallery: SHARED_WPP_SLIDE_LAYOUT_SUBITEMS,
  RbTableOutsideBorder: [
    ...SHARED_WRITER_BORDER_SUBITEMS,
    { id: "BordersAndShading", label: "边框和底纹...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  TableOutsideBorder: [
    ...SHARED_WRITER_BORDER_SUBITEMS,
    { id: "BordersandShadingInDesignTab", label: "边框和底纹...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  Underline: [
    { id: "Underline_Single", label: "单下划线 (Single)", iconUrl: "", shortcut: "Ctrl+U" },
    { id: "Underline_Double", label: "双下划线 (Double)", iconUrl: "", shortcut: "" },
    { id: "Underline_Thick", label: "粗下划线 (Thick)", iconUrl: "", shortcut: "" },
    { id: "Underline_Dotted", label: "点式下划线 (Dotted)", iconUrl: "", shortcut: "" },
    { id: "Underline_Dashed", label: "虚线下划线 (Dashed)", iconUrl: "", shortcut: "" },
    { id: "Underline_DashDot", label: "点划线 (Dash-Dot)", iconUrl: "", shortcut: "" },
    { id: "Underline_DashDotDot", label: "双点划线 (Dash-Dot-Dot)", iconUrl: "", shortcut: "" },
    { id: "Underline_Wavy", label: "波浪线 (Wavy)", iconUrl: "", shortcut: "" },
    { id: "MoreUnderlines", label: "其他下划线...", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "UnderLineColor", label: "下划线颜色", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  // 智能排版下拉的其它项 (论文排版等) 尚未验证，这里只放已实现的 AI 段落整理。
  AITypesetEntryList: [{ id: "AIParaTidy", label: "AI 段落整理", iconUrl: "", shortcut: "" }],
  // 图片工具 > AI 工具下拉：去除数据包中同名重复的镜像项，保留唯一执行项。
  app_photoai_menu: [
    { id: "photomattinglite_pictool", label: "AI 抠图", iconUrl: "", shortcut: "" },
    { id: "photoeditlite_magicmodify", label: "AI 无痕改字", iconUrl: "", shortcut: "" },
    { id: "photoerasepenlite_pictool", label: "AI 消除", iconUrl: "", shortcut: "" },
    { id: "photorepairlite_pictool", label: "AI 变清晰", iconUrl: "", shortcut: "" },
    { id: "app_photoenchantapp", label: "AI 局部改图", iconUrl: "", shortcut: "" },
    { id: "photoexpandlite_pictool", label: "AI 扩图", iconUrl: "", shortcut: "" },
    { id: "app_photoportraitapp", label: "AI 形象照", iconUrl: "", shortcut: "" },
    { id: "app_photoailongchart", label: "AI 总结生图", iconUrl: "", shortcut: "" },
    { id: "app_photoaiproductimage", label: "AI 商品图", iconUrl: "", shortcut: "" },
    { id: "app_photoaiposterimage", label: "AI 海报图", iconUrl: "", shortcut: "" }
  ],
  DocerBullets: [
    { id: "Bullet_None", label: "无 (取消项目符号)", iconUrl: "", shortcut: "" },
    { id: "Bullet_Disc", label: "● 实心圆点项目符号", iconUrl: "", shortcut: "" },
    { id: "Bullet_Circle", label: "○ 空心圆点项目符号", iconUrl: "", shortcut: "" },
    { id: "Bullet_Square", label: "■ 实心方块项目符号", iconUrl: "", shortcut: "" },
    { id: "Bullet_Diamond", label: "◆ 菱形项目符号", iconUrl: "", shortcut: "" },
    { id: "Bullet_Arrow", label: "➢ 箭头项目符号", iconUrl: "", shortcut: "" },
    { id: "Bullet_Check", label: "✓ 对勾项目符号", iconUrl: "", shortcut: "" },
    { id: "AITidySymbol", label: "AI 整理符号", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "ChangeListLevel", label: "更改列表级别", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "MoreBullets", label: "自定义项目符号", iconUrl: "", shortcut: "" }
  ],
  Numbering: [
    { id: "Numbering_None", label: "无 (取消编号)", iconUrl: "", shortcut: "" },
    { id: "Numbering_Arabic", label: "1. 2. 3. 阿拉伯数字编号", iconUrl: "", shortcut: "" },
    { id: "Numbering_Paren", label: "1) 2) 3) 括号数字编号", iconUrl: "", shortcut: "" },
    { id: "Numbering_Circle", label: "① ② ③ 带圈数字编号", iconUrl: "", shortcut: "" },
    { id: "Numbering_Chinese", label: "一、二、三、 中文序号", iconUrl: "", shortcut: "" },
    { id: "Numbering_UpperAlpha", label: "A. B. C. 大写字母编号", iconUrl: "", shortcut: "" },
    { id: "Numbering_LowerAlpha", label: "a. b. c. 小写字母编号", iconUrl: "", shortcut: "" },
    { id: "Numbering_Roman", label: "I. II. III. 罗马数字编号", iconUrl: "", shortcut: "" },
    { id: "ChangeListLevel", label: "更改列表级别", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "AutoNumberingSwitch", label: "开启自动编号", iconUrl: "", shortcut: "" },
    { id: "MoreNumbering", label: "其他编号", iconUrl: "", shortcut: "" }
  ],
  m_LineSpacing: [
    { id: "LineSpacing1_0", label: "1.0 倍单倍行距", iconUrl: "", shortcut: "" },
    { id: "LineSpacing1_15", label: "1.15 倍紧凑行距", iconUrl: "", shortcut: "" },
    { id: "LineSpacing1_5", label: "1.5 倍标准行距", iconUrl: "", shortcut: "" },
    { id: "LineSpacing2_0", label: "2.0 倍双倍行距", iconUrl: "", shortcut: "" },
    { id: "LineSpacing2_5", label: "2.5 倍行距", iconUrl: "", shortcut: "" },
    { id: "LineSpacing3_0", label: "3.0 倍行距", iconUrl: "", shortcut: "" },
    { id: "LineSpacingMore", label: "其他行距与段落设置...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  TOCLevelCbx: [
    { id: "TOCLevelBody", label: "普通文本 (正文)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel1", label: "1 级目录 (标题 1)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel2", label: "2 级目录 (标题 2)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel3", label: "3 级目录 (标题 3)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel4", label: "4 级目录 (标题 4)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel5", label: "5 级目录 (标题 5)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel6", label: "6 级目录 (标题 6)", iconUrl: "", shortcut: "" },
    { id: "TOCLevel7", label: "7 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel8", label: "8 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel9", label: "9 级目录", iconUrl: "", shortcut: "" }
  ],
  m_tocLevel: [
    { id: "TOCLevel1", label: "1 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel2", label: "2 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel3", label: "3 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel4", label: "4 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel5", label: "5 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel6", label: "6 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel7", label: "7 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel8", label: "8 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCLevel9", label: "9 级目录", iconUrl: "", shortcut: "" },
    { id: "TOCNormal", label: "普通文本", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  m_Margins: [
    { id: "Margin_LastCustom", label: "上次自定义设置", iconUrl: "", shortcut: "" },
    { id: "Margin_Normal", label: "常规 (上下 2.54 厘米，左右 3.18 厘米)", iconUrl: "", shortcut: "" },
    { id: "Margin_Narrow", label: "窄 (上下 1.27 厘米，左右 1.27 厘米)", iconUrl: "", shortcut: "" },
    { id: "Margin_Moderate", label: "适中 (上下 2.54 厘米，左右 1.91 厘米)", iconUrl: "", shortcut: "" },
    { id: "Margin_Wide", label: "宽 (上下 2.54 厘米，左右 5.08 厘米)", iconUrl: "", shortcut: "" },
    { id: "Margin_Official", label: "公文标准 (上 3.7 厘米，下 3.5 厘米)", iconUrl: "", shortcut: "" },
    { id: "MoreMargins", label: "自定义页边距...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  m_PageSize: [
    { id: "PageSize_A4", label: "A4 标准纸张 (210 × 297 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_A3", label: "A3 宽幅纸张 (297 × 420 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_A5", label: "A5 紧凑纸张 (148 × 210 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_B4", label: "B4 纸张 (257 × 364 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_B5", label: "B5 书籍纸张 (176 × 250 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_16K", label: "16开公文纸 (184 × 260 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_32K", label: "32开书籍纸 (130 × 184 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_Letter", label: "信纸 Letter (215.9 × 279.4 毫米)", iconUrl: "", shortcut: "" },
    { id: "PageSize_Legal", label: "法律专用纸 Legal (215.9 × 355.6 毫米)", iconUrl: "", shortcut: "" },
    { id: "OtherPageSize", label: "其他页面大小...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  PageOrientation: [
    { id: "Orientation_Portrait", label: "纵向纸张 (Portrait)", iconUrl: "", shortcut: "" },
    { id: "Orientation_Landscape", label: "横向纸张 (Landscape)", iconUrl: "", shortcut: "" }
  ],
  Shape: [
    { id: "Shape_Rect", label: "矩形", iconUrl: "", shortcut: "" },
    { id: "Shape_RoundRect", label: "圆角矩形", iconUrl: "", shortcut: "" },
    { id: "Shape_Oval", label: "椭圆 / 正圆形", iconUrl: "", shortcut: "" },
    { id: "Shape_Arrow", label: "导流箭头图形", iconUrl: "", shortcut: "" },
    { id: "Shape_FlowProcess", label: "流程图：处理工序框", iconUrl: "", shortcut: "" },
    { id: "Shape_FlowDecision", label: "流程图：条件判断菱形", iconUrl: "", shortcut: "" },
    { id: "Shape_Star", label: "五角星", iconUrl: "", shortcut: "" },
    { id: "Shape_Callout", label: "云朵批注气泡框", iconUrl: "", shortcut: "" },
    { id: "InsertCanvas", label: "新建绘图画布", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  NumberFormatGallery: [
    { id: "NumFmt_General", label: "常规 (General)", iconUrl: "", shortcut: "" },
    { id: "NumFmt_Comma", label: "数值 (1,234.00)", iconUrl: "", shortcut: "" },
    { id: "NumFmt_Currency", label: "人民币货币 (¥1,234.00)", iconUrl: "", shortcut: "" },
    { id: "NumFmt_Percent", label: "百分比 (85.0%)", iconUrl: "", shortcut: "" }
  ],
  TableTools_Insert: [
    { id: "InsertRowAboveInTableToolTab", label: "在上方插入行", iconUrl: "", shortcut: "" },
    { id: "InsertRowBelowInTableToolTab", label: "在下方插入行", iconUrl: "", shortcut: "" },
    { id: "InsertColumnLeftInTableToolTab", label: "在左侧插入列", iconUrl: "", shortcut: "" },
    { id: "InsertColumnRightInTableToolTab", label: "在右侧插入列", iconUrl: "", shortcut: "" }
  ],
  DeleteInTableToolTab: [
    { id: "DeleteRowsInTableToolTab", label: "删除行", iconUrl: "", shortcut: "" },
    { id: "DeleteColumnsInTableToolTab", label: "删除列", iconUrl: "", shortcut: "" },
    { id: "DeleteCellsInTableToolTab", label: "删除单元格", iconUrl: "", shortcut: "" },
    { id: "DeleteTableInTableToolTab", label: "删除表格", iconUrl: "", shortcut: "" }
  ],
  TableAutoAdjust: [
    { id: "TableToolAutoFitWindow", label: "根据窗口自动调整表格", iconUrl: "", shortcut: "" },
    { id: "TableToolAutoFitContent", label: "根据内容自动调整表格", iconUrl: "", shortcut: "" },
    { id: "TableToolTransposeTable", label: "表格行列转置", iconUrl: "", shortcut: "" }
  ],
  RecentFastCalcInTableToolTab: [
    { id: "FastCalcSum", label: "快速求和 (SUM)", iconUrl: "", shortcut: "" },
    { id: "FastCalcAverage", label: "快速平均值 (AVERAGE)", iconUrl: "", shortcut: "" },
    { id: "FastCalcMax", label: "最大值 (MAX)", iconUrl: "", shortcut: "" },
    { id: "FastCalcMin", label: "最小值 (MIN)", iconUrl: "", shortcut: "" }
  ],
  TextWrappingMenuInPictureTool: [
    { id: "TextWrappingInLineWithTextPopup", label: "嵌入型", iconUrl: "", shortcut: "" },
    { id: "TextWrappingSquarePopup", label: "四周型环绕", iconUrl: "", shortcut: "" },
    { id: "TextWrappingTopAndBottomPopup", label: "上下型环绕", iconUrl: "", shortcut: "" }
  ],
  TextWrappingMenuInDrawingToolTab: [
    { id: "TextWrappingInLineWithTextPopup", label: "嵌入型", iconUrl: "", shortcut: "" },
    { id: "TextWrappingSquarePopup", label: "四周型环绕", iconUrl: "", shortcut: "" },
    { id: "TextWrappingTopAndBottomPopup", label: "上下型环绕", iconUrl: "", shortcut: "" }
  ],
  RotateInPictureTool: [
    { id: "RotateRightPopup", label: "向右旋转 90°", iconUrl: "", shortcut: "" },
    { id: "RotateLeftPopup", label: "向左旋转 90°", iconUrl: "", shortcut: "" },
    { id: "FlipHorizontalPopup", label: "水平翻转", iconUrl: "", shortcut: "" },
    { id: "FlipVerticalPopup", label: "垂直翻转", iconUrl: "", shortcut: "" }
  ],
  WordTools: [
    { id: "SmartRearrange", label: "智能格式整理 (SmartRearrange)", iconUrl: "", shortcut: "F" },
    { id: "DeleteBlankParagraph", label: "删除空段 (DeleteBlankParagraph)", iconUrl: "", shortcut: "E" },
    { id: "DeletePrefixSpaces", label: "删除段首空格 (DeletePrefixSpaces)", iconUrl: "", shortcut: "P" },
    { id: "DeleteSpaces", label: "删除全部空格 (DeleteSpaces)", iconUrl: "", shortcut: "W" },
    { id: "DeleteSoftReturn", label: "删除换行符 (DeleteSoftReturn)", iconUrl: "", shortcut: "S" },
    { id: "CovertSoftReturnToReturn", label: "换行符转为回车 (SoftReturn→Return)", iconUrl: "", shortcut: "B" },
    { id: "ParagraphIndent2Spaces", label: "段落首行缩进 2 字符", iconUrl: "", shortcut: "I" },
    { id: "InsertParagraphIndent", label: "将缩进转为全角空格", iconUrl: "", shortcut: "C" },
    { id: "InsertBlankParagraphs", label: "段间插入空段", iconUrl: "", shortcut: "A" }
  ],
  m_CharacterScaling: [
    { id: "CombineCharactersRainbow", label: "合并字符", iconUrl: "", shortcut: "" },
    { id: "TwoLinesInOne", label: "双行合一", iconUrl: "", shortcut: "" },
    { id: "FitText", label: "调整宽度", iconUrl: "", shortcut: "" },
    { id: "CharacterScalingNumber", label: "字符缩放", iconUrl: "", shortcut: "" },
    { id: "PhoneticGuide", label: "拼音指南 (Pinyin.dic 上下文多音字注音)", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "EncloseCharacters", label: "带圈字符 (EncloseCharacters)", iconUrl: "", shortcut: "" }
  ],
  m_Sort_Filter: [
    { id: "Sort_PinyinAsc", label: "按拼音/数值升序排序", iconUrl: "", shortcut: "" },
    { id: "Sort_PinyinDesc", label: "按拼音/数值降序排序", iconUrl: "", shortcut: "" },
    { id: "Sort_StrokeAsc", label: "按国标笔画数升序排序", iconUrl: "", shortcut: "" },
    { id: "CustomSort", label: "自定义排序...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  sp_AcceptChange: [
    { id: "ReviewAcceptAndMoveNext", label: "接受并移到下一处", iconUrl: "", shortcut: "" },
    { id: "AcceptChange", label: "接受当前修订", iconUrl: "", shortcut: "" },
    { id: "ReviewAcceptAllChangesShown", label: "接受所有显示的修订", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "AcceptAllChanges", label: "接受对文档所做的所有修订", iconUrl: "", shortcut: "" }
  ],
  sp_RejectRevision: [
    { id: "ReviewRejectAndMoveNext", label: "拒绝并移到下一处", iconUrl: "", shortcut: "" },
    { id: "RejectRevision", label: "拒绝当前修订", iconUrl: "", shortcut: "" },
    { id: "ReviewRejectAllChangesShown", label: "拒绝所有显示的修订", iconUrl: "", shortcut: "", separatorBefore: true },
    { id: "RejectAllChanges", label: "拒绝对文档所做的所有修订", iconUrl: "", shortcut: "" }
  ],
  rFreezeOptions: [
    { id: "FreezeTopRow", label: "冻结首行 (保持第 1 行可见)", iconUrl: "", shortcut: "" },
    { id: "FreezeFirstCol", label: "冻结首列 (保持 A 列可见)", iconUrl: "", shortcut: "" },
    { id: "FreezeBoth", label: "同时冻结首行与首列", iconUrl: "", shortcut: "" },
    { id: "UnfreezePanes", label: "取消冻结窗格", iconUrl: "", shortcut: "" }
  ],
  sp_RbBorderAndDrawBorder: [
    { id: "BottomBorder", label: "下框线 (Bottom Border)", iconUrl: "", shortcut: "" },
    { id: "TopBorder", label: "上框线 (Top Border)", iconUrl: "", shortcut: "" },
    { id: "LeftBorder", label: "左框线 (Left Border)", iconUrl: "", shortcut: "" },
    { id: "RightBorder", label: "右框线 (Right Border)", iconUrl: "", shortcut: "" },
    { id: "NoBorder", label: "无框线 (No Border)", iconUrl: "", shortcut: "" },
    { id: "AllBorders", label: "所有框线 (All Borders)", iconUrl: "", shortcut: "" },
    { id: "OutsideBorders", label: "外侧框线 (Outside Borders)", iconUrl: "", shortcut: "" },
    { id: "ThickBoxBorder", label: "粗匣框线 (Thick Box Border)", iconUrl: "", shortcut: "" }
  ],
  m_Clear: [
    { id: "RbClearAll", label: "全部清除 (内容+格式+批注)", iconUrl: "", shortcut: "" },
    { id: "RbClearFormats", label: "清除格式 (保留数据与公式)", iconUrl: "", shortcut: "" },
    { id: "RbClearContents", label: "清除内容 (Delete)", iconUrl: "", shortcut: "Del" },
    { id: "RbClearComments", label: "清除批注", iconUrl: "", shortcut: "" }
  ],
  sp_Paste: [
    { id: "Paste", label: "粘贴全部 (公式与格式)", iconUrl: "", shortcut: "⌘V" },
    { id: "PasteValues", label: "粘贴为数值 (仅结果值)", iconUrl: "", shortcut: "" },
    { id: "PasteFormats", label: "仅粘贴格式", iconUrl: "", shortcut: "" },
    { id: "PasteTranspose", label: "转置粘贴 (行列互换)", iconUrl: "", shortcut: "" },
    { id: "PasteSpecial", label: "选择性粘贴...", iconUrl: "", shortcut: "", separatorBefore: true }
  ],
  sp_AutoSum_Home: [
    { id: "FastCalcSum", label: "求和 (SUM)", iconUrl: "", shortcut: "Alt+=" },
    { id: "FastCalcAverage", label: "平均值 (AVERAGE)", iconUrl: "", shortcut: "" },
    { id: "FastCalcCount", label: "计数 (COUNT)", iconUrl: "", shortcut: "" },
    { id: "FastCalcMax", label: "最大值 (MAX)", iconUrl: "", shortcut: "" },
    { id: "FastCalcMin", label: "最小值 (MIN)", iconUrl: "", shortcut: "" }
  ],
  sp_AutoSum_01: [
    { id: "FastCalcSum", label: "求和 (SUM)", iconUrl: "", shortcut: "Alt+=" },
    { id: "FastCalcAverage", label: "平均值 (AVERAGE)", iconUrl: "", shortcut: "" },
    { id: "FastCalcCount", label: "计数 (COUNT)", iconUrl: "", shortcut: "" },
    { id: "FastCalcMax", label: "最大值 (MAX)", iconUrl: "", shortcut: "" },
    { id: "FastCalcMin", label: "最小值 (MIN)", iconUrl: "", shortcut: "" }
  ],
  sp_Merge: [
    { id: "MergeAndCenter", label: "合并后居中", iconUrl: "", shortcut: "" },
    { id: "UnmergeCells", label: "取消单元格合并", iconUrl: "", shortcut: "" }
  ],
  TableBorderStyle: [
    { id: "BorderStyle_Solid", label: "― 实线", iconUrl: "", shortcut: "" },
    { id: "BorderStyle_Dashed", label: "--- 虚线", iconUrl: "", shortcut: "" },
    { id: "BorderStyle_Dotted", label: "··· 点线", iconUrl: "", shortcut: "" },
    { id: "BorderStyle_Double", label: "═ 双实线", iconUrl: "", shortcut: "" }
  ],
  TableBorderWidth: [
    { id: "BorderWidth_0_25", label: "0.25 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_0_5", label: "0.5 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_0_75", label: "0.75 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_1_0", label: "1.0 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_1_5", label: "1.5 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_2_25", label: "2.25 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_3_0", label: "3.0 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_4_5", label: "4.5 磅", iconUrl: "", shortcut: "" },
    { id: "BorderWidth_6_0", label: "6.0 磅", iconUrl: "", shortcut: "" }
  ],
  TableSelect: [
    { id: "SelectCellInTableToolTab", label: "选择单元格", iconUrl: "", shortcut: "" },
    { id: "SelectRowInTableToolTab", label: "选择行", iconUrl: "", shortcut: "" },
    { id: "SelectColumnInTableToolTab", label: "选择列", iconUrl: "", shortcut: "" },
    { id: "SelectTableInTableToolTab", label: "选择表格", iconUrl: "", shortcut: "" }
  ]
};

const WRITER_PASTE_SUBITEMS: BuiltinSubmenuEntry[] = [
  { id: "ExpandOriginFormatPaste", label: "保留源格式", iconUrl: "", shortcut: "" },
  { id: "ExpandPasteMatchingFormat", label: "匹配当前格式", iconUrl: "", shortcut: "" },
  { id: "ExpandPasteText", label: "只粘贴文本", iconUrl: "", shortcut: "Ctrl+Shift+Alt+V" },
  { id: "PasteSpecial", label: "选择性粘贴...", iconUrl: "", shortcut: "Ctrl+Alt+V", separatorBefore: true },
  { id: "m_DefaultPaste", label: "设置默认粘贴", iconUrl: "", shortcut: "" }
];

const RECENT_DOCS_STORAGE_KEY = "wo_recent_documents_v1";

export interface RecentDocEntry {
  name: string;
  kind: "writer" | "et" | "wpp" | "pdf";
  openedAtIso: string;
}

export function readRecentDocumentEntries(): RecentDocEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENT_DOCS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RecentDocEntry[]).slice(0, 8) : [];
  } catch (readErr: unknown) {
    return readErr instanceof Error && readErr.message.length === 0 ? [] : [];
  }
}

export function recordRecentDocumentEntry(name: string, kind: RecentDocEntry["kind"]): void {
  if (typeof localStorage === "undefined" || !name.trim()) return;
  try {
    const prev = readRecentDocumentEntries().filter((it) => it.name !== name);
    const next: RecentDocEntry[] = [{ name: name.trim(), kind, openedAtIso: new Date().toISOString() }, ...prev].slice(0, 8);
    localStorage.setItem(RECENT_DOCS_STORAGE_KEY, JSON.stringify(next));
  } catch (writeErr: unknown) {
    if (writeErr instanceof Error && writeErr.message.length === 0) return;
  }
}

const FILE_MENU_ITEMS: UiSubmenuItem[] = [
  { id: "FileNewBlank", label: "新建空白文字文档 (.docx)", iconUrl: "", shortcut: "⌘N" },
  { id: "FileNewSheet", label: "新建空白电子表格 (.xlsx)", iconUrl: "", shortcut: "" },
  { id: "FileNewSlideDeck", label: "新建空白演示文稿 (.pptx)", iconUrl: "", shortcut: "" },
  { id: "FileNewFromTemplate", label: "从内置模板新建...", iconUrl: "", shortcut: "" },
  { id: "FileOpenLocal", label: "打开本地文件 (.docx / .doc / .xlsx / .xls / .pptx / .ppt / .pdf)...", iconUrl: "", shortcut: "⌘O" },
  { id: "FileSaveAs", label: "另存为...", iconUrl: "", shortcut: "⇧⌘S" },
  { id: "FileExportDocx", label: "导出为标准 Word 文档 (.docx)", iconUrl: "", shortcut: "⌘S" },
  { id: "FileExportPdf", label: "导出为原生矢量 PDF (.pdf)", iconUrl: "", shortcut: "" },
  { id: "FileExportXlsx", label: "导出为标准 Excel 工作簿 (.xlsx)", iconUrl: "", shortcut: "" },
  { id: "FileExportPptx", label: "导出为标准 PowerPoint 演示文稿 (.pptx)", iconUrl: "", shortcut: "" },
  { id: "FileExportCsv", label: "导出当前表格为 CSV (.csv)", iconUrl: "", shortcut: "" },
  { id: "FilePrintWindow", label: "打印预览与输出 PDF...", iconUrl: "", shortcut: "⌘P" },
  { id: "FileCloseCurrent", label: "关闭当前文档", iconUrl: "", shortcut: "⌥W" },
  { id: "FileResetWorkspace", label: "重置本地持久化缓存", iconUrl: "", shortcut: "" }
];

const ALLOWED_LOCAL_SUB_IDS = new Set([
  "onlinedocumenttheme",
  "app_photonewbatchapp_picturetools_allrotation",
  "app_photowatermark",
  "app_photo2pdf",
  "aispeaker"
]);

function isPureOfflineSubItem(subItem: UiSubmenuItem): boolean {
  if (isExcludedHardwareOrPluginId(subItem.id || "")) return false;
  if (isModelBackedSubItemId(subItem.id || "")) return true;
  const lowId = (subItem.id || "").toLowerCase();
  const lowLabel = (subItem.label || "").toLowerCase();
  if (!lowLabel && !lowId) return false;
  if (lowId === "exportarmydictionarycommand") return false;
  if (ALLOWED_LOCAL_SUB_IDS.has(lowId)) return true;
  if (/ai|在线|云|会员|去水印|他人一起|processon|资源夹|素材中心/.test(lowLabel)) return false;
  if (/^(app_|ai_)|online|coop|processon|vip/.test(lowId)) {
    return ALLOWED_LOCAL_SUB_IDS.has(lowId);
  }
  return true;
}

const EXTENSIBLE_ET_MENUS = new Set(["sp_RbBorderAndDrawBorder", "m_Clear", "sp_Paste"]);

export function getMergedSubmenuItems(ctrl: UiRibbonControl): BuiltinSubmenuEntry[] {
  const isWriterPaste =
    ctrl.id === "sp_Paste" &&
    typeof document !== "undefined" &&
    document.getElementById("wo-writer-active-page") !== null;
  const builtin = isWriterPaste ? WRITER_PASTE_SUBITEMS : GALLERY_BUILTIN_SUBITEMS[ctrl.id];
  if (builtin && builtin.length > 0) {
    const hasCustomMargin = Boolean(getLastCustomMarginsTwips());
    const baseItems: BuiltinSubmenuEntry[] = builtin
      .filter((sub) => sub.id !== "Margin_LastCustom" || hasCustomMargin)
      .map((sub) => ({
        ...sub,
        label: t(`shell.builtinSubItems.${sub.id}`)
      }));
    if (!isWriterPaste && EXTENSIBLE_ET_MENUS.has(ctrl.id)) {
      const existingIds = new Set(baseItems.map((it) => (it.id || "").toLowerCase()));
      (ctrl.subItems ?? []).forEach((extra, extraIdx) => {
        const low = (extra.id || "").toLowerCase();
        if (!low || low === "buttomborder" || low.startsWith("rb_listtitle_")) return;
        if (!existingIds.has(low) && isPureOfflineSubItem(extra)) {
          existingIds.add(low);
          const translated = tRibbonSubItem(ctrl.id, extra.id, extraIdx, extra.label || extra.id);
          baseItems.push({ ...extra, label: translated });
        }
      });
    }
    return baseItems;
  }
  const seen = new Set<string>();
  return (ctrl.subItems ?? []).filter((sub) => {
    if (!isPureOfflineSubItem(sub)) return false;
    const key = `${sub.id ?? ""}|${sub.label ?? ""}`;
    if (sub.id && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function hasControlDropdownMenu(ctrl: UiRibbonControl): boolean {
  return getMergedSubmenuItems(ctrl).length > 0;
}

export function closeActiveRibbonPopup(): void {
  clearActiveCascadeSubmenus();
  if (typeof document === "undefined") return;
  const existing = document.getElementById("wo-active-popup-menu");
  if (existing) {
    existing.remove();
  }
}

export function showCommandExecutionToast(message: string): void {
  if (typeof document === "undefined" || typeof window === "undefined" || !document.body) return;
  const old = document.getElementById("wo-command-toast");
  if (old) old.remove();
  if (activeToastTimer) window.clearTimeout(activeToastTimer);
  const toast = document.createElement("div");
  toast.id = "wo-command-toast";
  toast.className = "wo-toast-banner";
  toast.textContent = `✓ ${message}`;
  document.body.appendChild(toast);
  // 朗读提示在浏览器语音合成期间常驻？不，只对异步请求类“正在…/…”延长保留，避免朗读测试受影响：
  const isAsyncBusy =
    (message.startsWith("正在") && message.endsWith("…")) ||
    (/^(?:Checking|Filtering|Tidying|Converting|Generating|Reviewing|Analyzing|Recognizing|Processing|Transcribing)\b/i.test(message) &&
      (message.endsWith("…") || message.endsWith("...")));
  activeToastTimer = window.setTimeout(() => toast.remove(), isAsyncBusy ? BUSY_TOAST_DURATION_MS : TOAST_DURATION_MS);
}

export function showNativeDialogModal(title: string, htmlBody: string): void {
  document.getElementById("wo-native-modal")?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = "wo-native-modal";
  backdrop.className = "wo-modal-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "wo-modal-dialog";
  const headerEl = document.createElement("div");
  headerEl.className = "wo-modal-header";
  headerEl.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:var(--ribbon-bg);border-bottom:1px solid var(--ribbon-border);";
  const titleStrong = document.createElement("strong");
  titleStrong.style.cssText = "font-size:13px;color:var(--text-primary);";
  titleStrong.textContent = title;
  const closeBtn = Object.assign(document.createElement("button"), {
    id: "wo-modal-close-btn",
    type: "button",
    className: "shell-action-pill",
    textContent: t("shell.common.confirm")
  });
  closeBtn.addEventListener("click", () => backdrop.remove());
  headerEl.append(titleStrong, closeBtn);

  const bodyEl = document.createElement("div");
  bodyEl.className = "wo-modal-body";
  bodyEl.style.cssText = "padding:16px;font-size:12px;line-height:1.8;color:var(--text-primary);";
  bodyEl.innerHTML = htmlBody;

  dialog.append(headerEl, bodyEl);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) backdrop.remove();
  });
}

function createPopupContainer(anchorRect: DOMRect, maxWidthPx = 280): HTMLElement {
  closeActiveRibbonPopup();
  const menu = document.createElement("div");
  menu.id = "wo-active-popup-menu";
  menu.className = "wo-popup-menu";
  menu.style.maxWidth = `${maxWidthPx}px`;
  menu.style.top = `${Math.min(anchorRect.bottom + 4, window.innerHeight - 320)}px`;
  menu.style.left = `${Math.min(anchorRect.left, window.innerWidth - maxWidthPx - 16)}px`;
  menu.addEventListener("mousedown", (ev) => ev.preventDefault());

  const onOutsideClick = (ev: MouseEvent) => {
    if (!menu.contains(ev.target as Node)) {
      closeActiveRibbonPopup();
      window.removeEventListener("mousedown", onOutsideClick);
    }
  };
  window.setTimeout(() => window.addEventListener("mousedown", onOutsideClick), 10);
  return menu;
}

function attachCascadeHoverToRow(
  btn: HTMLButtonElement,
  ctrl: UiRibbonControl,
  subId: string,
  onSelectSubItem: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): boolean {
  const cascadeChildren = resolveCascadeSubmenuItems(ctrl.id, subId);
  if (!cascadeChildren) {
    btn.addEventListener("mouseenter", () => clearActiveCascadeSubmenus());
    return false;
  }
  btn.classList.add("ribbon-popup-item", "has-submenu");
  btn.addEventListener("mouseenter", () => {
    showHoverCascadeSubmenu(btn, cascadeChildren, (picked) => {
      closeActiveRibbonPopup();
      onSelectSubItem(ctrl, { id: picked.id, label: picked.label, iconUrl: "", shortcut: "" });
    });
  });
  return true;
}

function appendGallerySubitemsFooter(
  menu: HTMLElement,
  ctrl?: UiRibbonControl,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  if (!ctrl || !onSelectSubItem) return;
  const subs = getMergedSubmenuItems(ctrl);
  if (subs.length === 0) return;
  const isBuiltin = Boolean(GALLERY_BUILTIN_SUBITEMS[ctrl.id]?.length);
  const divider = document.createElement("div");
  divider.className = "wo-popup-divider";
  menu.appendChild(divider);
  subs.forEach((sub, idx) => {
    const localLabel = isBuiltin ? sub.label : tRibbonSubItem(ctrl.id, sub.id, idx, sub.label || sub.id);
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item" });
    btn.dataset.woSubId = sub.id || "";
    const left = Object.assign(document.createElement("span"), { className: "wo-popup-item-left" });
    left.append(
      createOfficeIconNode({ iconUrl: sub.iconUrl, commandId: sub.id || ctrl.id, label: localLabel, sizePx: 16 }),
      Object.assign(document.createElement("span"), { textContent: localLabel })
    );
    btn.appendChild(left);
    const hasCascade = attachCascadeHoverToRow(btn, ctrl, sub.id || "", onSelectSubItem);
    btn.addEventListener("click", () => {
      if (hasCascade) {
        const items = resolveCascadeSubmenuItems(ctrl.id, sub.id || "");
        if (items) showHoverCascadeSubmenu(btn, items, (picked) => { closeActiveRibbonPopup(); onSelectSubItem(ctrl, { id: picked.id, label: picked.label, iconUrl: "", shortcut: "" }); });
        return;
      }
      closeActiveRibbonPopup();
      onSelectSubItem(ctrl, { ...sub, label: localLabel });
    });
    menu.appendChild(btn);
  });
}

export function showStyleGalleryPopup(
  anchorEl: HTMLElement,
  onSelectPreset: (preset: WoStylePresetItem) => void,
  ctrl?: UiRibbonControl,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const menu = createPopupContainer(anchorEl.getBoundingClientRect(), 340);
  const header = document.createElement("div");
  header.style.padding = "4px 8px";
  header.style.fontSize = "11px";
  header.style.fontWeight = "600";
  header.style.color = "var(--text-primary)";
  header.textContent = t("shell.popup.styleGalleryHeader");
  menu.appendChild(header);

  const grid = document.createElement("div");
  grid.className = "wo-style-gallery-popup-grid";
  for (const preset of getLocalizedStylePresets()) {
    const card = document.createElement("button");
    card.className = "ribbon-style-card";
    card.dataset.woStyleId = preset.id;
    card.style.width = "98px";
    const sample = document.createElement("span");
    sample.style.fontSize = preset.size;
    sample.style.fontWeight = preset.weight;
    sample.style.color = preset.color;
    sample.textContent = "AaBbCc";
    const lbl = document.createElement("span");
    lbl.className = "ribbon-style-card-label";
    lbl.style.fontSize = "10px";
    lbl.style.color = "#475569";
    lbl.textContent = preset.name;
    card.append(sample, lbl);
    card.addEventListener("click", () => {
      closeActiveRibbonPopup();
      onSelectPreset(preset);
    });
    grid.appendChild(card);
  }
  menu.appendChild(grid);
  appendGallerySubitemsFooter(menu, ctrl, onSelectSubItem);
  document.body.appendChild(menu);
}

function appendRecentDocsSectionToMenu(
  menu: HTMLElement,
  onSelectFileAction: (actionId: string, label: string) => void
): void {
  const recentHeader = document.createElement("div");
  recentHeader.style.cssText = "border-top:1px solid var(--ribbon-border);margin-top:6px;padding:6px 8px 2px;font-size:11px;font-weight:600;color:var(--text-secondary);";
  recentHeader.textContent = t("shell.fileMenu.FileRecentHeader");
  menu.appendChild(recentHeader);
  const recentItems = readRecentDocumentEntries();
  if (recentItems.length === 0) {
    const emptyEl = document.createElement("div");
    emptyEl.style.cssText = "padding:4px 8px;font-size:11px;color:var(--text-muted);";
    emptyEl.textContent = t("shell.fileMenu.FileRecentEmpty");
    menu.appendChild(emptyEl);
    return;
  }
  for (const recItem of recentItems) {
    const rBtn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item" });
    rBtn.dataset.recentDocName = recItem.name;
    const leftSpan = Object.assign(document.createElement("span"), {
      className: "wo-popup-item-left",
      textContent: `🕘 ${recItem.name}`
    });
    leftSpan.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    rBtn.appendChild(leftSpan);
    rBtn.addEventListener("click", () => {
      closeActiveRibbonPopup();
      onSelectFileAction(`FileOpenRecent:${recItem.name}`, recItem.name);
    });
    menu.appendChild(rBtn);
  }
}

function isDocSpaceEditorSessionActive(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  return (
    document.body.classList.contains("is-docspace-editor-session") ||
    document.body.dataset.dsEditorSession === "true"
  );
}

function resolveDocSpaceMenuLabel(i18nKey: string, zhFallback: string, enFallback: string): string {
  const translated = t(i18nKey);
  if (translated && translated !== i18nKey) return translated;
  return isEnglishLocale() ? enFallback : zhFallback;
}

function appendFileMenuRowButton(
  menu: HTMLElement,
  actionId: string,
  localLabel: string,
  shortcutText: string,
  onSelectFileAction: (id: string, lbl: string) => void
): void {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "wo-popup-item";
  btn.dataset.fileActionId = actionId;
  const left = Object.assign(document.createElement("span"), { className: "wo-popup-item-left" });
  left.append(
    createOfficeIconNode({ iconUrl: "", commandId: actionId, label: localLabel, sizePx: 16 }),
    Object.assign(document.createElement("span"), { textContent: localLabel })
  );
  const right = Object.assign(document.createElement("span"), { className: "wo-popup-shortcut", textContent: shortcutText });
  btn.append(left, right);
  btn.addEventListener("click", () => {
    closeActiveRibbonPopup();
    onSelectFileAction(actionId, localLabel);
  });
  menu.appendChild(btn);
}

function appendCloudSessionTopFileActions(
  menu: HTMLElement,
  onSelectFileAction: (actionId: string, label: string) => void
): void {
  const saveLbl = resolveDocSpaceMenuLabel("docspace.editor.fileMenuSaveCloud", "保存到协作空间", "Save to DocSpace");
  const copyLbl = resolveDocSpaceMenuLabel("docspace.editor.saveCopyBtn", "另存副本到空间", "Save Copy to Space");
  const backLbl = resolveDocSpaceMenuLabel("docspace.editor.completedBackBtn", "返回协作空间", "Back to DocSpace");
  appendFileMenuRowButton(menu, "DocSpaceSaveNow", saveLbl, "⌘S", onSelectFileAction);
  appendFileMenuRowButton(menu, "DocSpaceSaveCopy", copyLbl, "", onSelectFileAction);
  appendFileMenuRowButton(menu, "DocSpaceBackToSpace", backLbl, "", onSelectFileAction);
  menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
}

const HIDDEN_CLOUD_FILE_MENU_IDS = new Set([
  "FileNewBlank",
  "FileNewSheet",
  "FileNewSlideDeck",
  "FileNewFromTemplate",
  "FileOpenLocal",
  "FileCloseCurrent",
  "FileResetWorkspace"
]);

export function showFileDropdownMenu(
  anchorEl: HTMLElement,
  onSelectFileAction: (actionId: string, label: string) => void,
  compKind?: "writer" | "et" | "wpp" | "pdf"
): void {
  const menu = createPopupContainer(anchorEl.getBoundingClientRect());
  const isCloudSession = isDocSpaceEditorSessionActive();
  if (isCloudSession) {
    appendCloudSessionTopFileActions(menu, onSelectFileAction);
  }
  const visibleItems = FILE_MENU_ITEMS.filter((item) => {
    if (isCloudSession && HIDDEN_CLOUD_FILE_MENU_IDS.has(item.id)) return false;
    if (!compKind) return true;
    if (item.id === "FileExportDocx") return compKind === "writer";
    if (item.id === "FileExportXlsx" || item.id === "FileExportCsv") return compKind === "et";
    if (item.id === "FileExportPptx") return compKind === "wpp";
    return true;
  });
  for (const item of visibleItems) {
    const localLabel = t(`shell.fileMenu.${item.id}`);
    const effShortcut = isCloudSession && item.id === "FileExportDocx" ? "" : item.shortcut;
    appendFileMenuRowButton(menu, item.id, localLabel, effShortcut, onSelectFileAction);
  }
  if (!isCloudSession) {
    appendRecentDocsSectionToMenu(menu, onSelectFileAction);
  }
  document.body.appendChild(menu);
}

export function showColorPalettePopup(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onPickColor: (ctrl: UiRibbonControl, hexColor: string) => void,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const menu = createPopupContainer(anchorEl.getBoundingClientRect(), 256);
  populateStructuredColorPaletteMenu(
    menu,
    ctrl,
    onPickColor,
    closeActiveRibbonPopup,
    showCommandExecutionToast,
    onSelectSubItem
  );
  document.body.appendChild(menu);
}

function updateGridCellHighlight(
  cells: HTMLElement[],
  hoverRow: number,
  hoverCol: number
): void {
  for (const cell of cells) {
    const rowIdx = Number.parseInt(cell.dataset.row ?? "0", 10);
    const colIdx = Number.parseInt(cell.dataset.col ?? "0", 10);
    cell.className =
      rowIdx <= hoverRow && colIdx <= hoverCol
        ? "wo-table-grid-cell highlighted"
        : "wo-table-grid-cell";
  }
}

function appendWriterInsertTableAction(
  menu: HTMLElement,
  ctrl: UiRibbonControl,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  if (!onSelectSubItem || !document.getElementById("wo-writer-active-page")) return;
  const divider = document.createElement("div");
  divider.className = "wo-popup-divider";
  const label = t("shell.builtinSubItems.InsertTableInToolbar");
  const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item" });
  btn.dataset.woSubId = "InsertTableInToolbar";
  btn.appendChild(Object.assign(document.createElement("span"), { className: "wo-popup-item-left", textContent: label }));
  btn.addEventListener("click", () => {
    closeActiveRibbonPopup();
    onSelectSubItem(ctrl, { id: "InsertTableInToolbar", label, iconUrl: "", shortcut: "" });
  });
  menu.append(divider, btn);
}

export function showTableGridPickerPopup(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onPickGridSize: (ctrl: UiRibbonControl, gridSpec: string) => void,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const menu = createPopupContainer(anchorEl.getBoundingClientRect());
  const header = Object.assign(document.createElement("div"), {
    textContent: t("shell.popup.insertTableHeader", { rows: 3, cols: 4 })
  });
  header.style.cssText = "padding:4px 8px;font-size:11px;font-weight:600;color:var(--text-primary);";
  menu.appendChild(header);
  const grid = Object.assign(document.createElement("div"), { className: "wo-table-grid-picker" });
  const allCells: HTMLElement[] = [];
  for (let i = 1; i <= TABLE_GRID_ROWS; i += 1) {
    for (let j = 1; j <= TABLE_GRID_COLS; j += 1) {
      const cell = Object.assign(document.createElement("button"), { className: "wo-table-grid-cell" });
      cell.dataset.row = String(i);
      cell.dataset.col = String(j);
      cell.addEventListener("mouseenter", () => {
        header.textContent = t("shell.popup.insertTableHeader", { rows: i, cols: j });
        updateGridCellHighlight(allCells, i, j);
      });
      cell.addEventListener("click", () => { closeActiveRibbonPopup(); onPickGridSize(ctrl, `${i}x${j}`); });
      allCells.push(cell);
      grid.appendChild(cell);
    }
  }
  updateGridCellHighlight(allCells, 3, 4);
  menu.appendChild(grid);
  appendWriterInsertTableAction(menu, ctrl, onSelectSubItem);
  appendGallerySubitemsFooter(menu, ctrl, onSelectSubItem);
  document.body.appendChild(menu);
}

function showFontEffectPresetsPopup(
  anchorEl: HTMLElement,
  parentCtrl: UiRibbonControl,
  sub: BuiltinSubmenuEntry,
  localLabel: string,
  onSelectSubItem: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const menu = createPopupContainer(anchorEl.getBoundingClientRect(), 220);
  const presets: Array<{ id: string; label: string }> = [
    { id: `${sub.id}_None`, label: t("shell.palette.noEffect") },
    { id: sub.id, label: localLabel },
    { id: `${sub.id}_Glow`, label: `${localLabel} (${t("shell.palette.presetSuffix")})` }
  ];
  for (const presetItem of presets) {
    const rowBtn = document.createElement("button");
    rowBtn.type = "button";
    rowBtn.className = "wo-popup-item";
    rowBtn.dataset.woSubId = presetItem.id;
    rowBtn.textContent = presetItem.label;
    rowBtn.addEventListener("click", () => {
      closeActiveRibbonPopup();
      onSelectSubItem(parentCtrl, { ...sub, id: presetItem.id, label: presetItem.label });
    });
    menu.appendChild(rowBtn);
  }
  document.body.appendChild(menu);
}

function buildSubmenuRowButton(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  sub: BuiltinSubmenuEntry,
  localLabel: string,
  onSelectSubItem: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  const isChecked = Boolean(sub.id && checkedSubitemIds.has(sub.id));
  btn.className = isChecked ? "wo-popup-item active" : "wo-popup-item";
  btn.dataset.woSubId = sub.id || "";
  btn.dataset.woChecked = isChecked ? "1" : "0";
  const left = document.createElement("span");
  left.className = "wo-popup-item-left";
  left.appendChild(Object.assign(document.createElement("span"), { className: "wo-popup-check" }));
  left.appendChild(
    createOfficeIconNode({
      iconUrl: sub.iconUrl,
      commandId: sub.id || ctrl.id,
      label: localLabel,
      sizePx: 16
    })
  );
  left.appendChild(Object.assign(document.createElement("span"), { textContent: localLabel }));
  const isEffectSub = ctrl.id === "FontEffects" && Boolean(sub.id && FONT_EFFECT_PRESET_SUB_IDS.has(sub.id));
  attachCascadeHoverToRow(btn, ctrl, sub.id || "", onSelectSubItem);
  const right = Object.assign(document.createElement("span"), {
    className: "wo-popup-shortcut",
    textContent: isEffectSub ? "▸" : sub.shortcut
  });
  btn.append(left, right);
  btn.addEventListener("click", () => {
    if (btn.disabled) return;
    closeActiveRibbonPopup();
    if (isEffectSub) showFontEffectPresetsPopup(anchorEl, ctrl, sub, localLabel, onSelectSubItem);
    else onSelectSubItem(ctrl, { ...sub, label: localLabel });
  });
  return btn;
}

export function showControlSubmenuPopup(
  anchorEl: HTMLElement,
  ctrl: UiRibbonControl,
  onSelectSubItem: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  const menu = createPopupContainer(anchorEl.getBoundingClientRect());
  const isWriterPaste =
    ctrl.id === "sp_Paste" &&
    typeof document !== "undefined" &&
    document.getElementById("wo-writer-active-page") !== null;
  const isBuiltinGallery = isWriterPaste || Boolean(GALLERY_BUILTIN_SUBITEMS[ctrl.id]?.length);
  const subList = getMergedSubmenuItems(ctrl);
  for (let idx = 0; idx < subList.length; idx += 1) {
    const sub = subList[idx];
    if (sub.separatorBefore && idx > 0) {
      menu.appendChild(Object.assign(document.createElement("div"), { className: "wo-popup-divider" }));
    }
    const localLabel = isBuiltinGallery
      ? sub.label
      : tRibbonSubItem(ctrl.id, sub.id, idx, sub.label || sub.id);
    menu.appendChild(buildSubmenuRowButton(anchorEl, ctrl, sub, localLabel, onSelectSubItem));
  }
  document.body.appendChild(menu);
}


export function showOfficialThemeGalleryPopup(
  anchorEl: HTMLElement,
  onSelectThemeId: (themeId: string, themeName: string) => void,
  ctrl?: UiRibbonControl,
  onSelectSubItem?: (parentCtrl: UiRibbonControl, subItem: UiSubmenuItem) => void
): void {
  ensureChineseDictAndThemesLoaded().then(() => {
    const themes = getLoadedOfficialThmxThemes();
    const menu = createPopupContainer(anchorEl.getBoundingClientRect(), 380);
    const header = document.createElement("div");
    header.style.cssText = "padding:6px 10px;font-size:11px;font-weight:700;color:var(--text-primary);";
    header.textContent = t("shell.popup.thmxGalleryHeader", { count: themes.length });
    menu.appendChild(header);

    const grid = document.createElement("div");
    grid.className = "wo-thmx-gallery-grid";
    for (const thm of themes) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "wo-thmx-card";
      const bar = document.createElement("div");
      bar.className = "wo-thmx-swatches";
      for (const clr of [thm.colors.dk2, thm.colors.accent1, thm.colors.accent2, thm.colors.accent3, thm.colors.accent4]) {
        const dot = document.createElement("span");
        dot.style.background = clr;
        bar.appendChild(dot);
      }
      const lbl = document.createElement("span");
      lbl.className = "wo-thmx-name";
      lbl.textContent = `${thm.name} (${thm.majorFont})`;
      card.append(bar, lbl);
      card.addEventListener("click", () => {
        closeActiveRibbonPopup();
        onSelectThemeId(thm.id, thm.name);
      });
      grid.appendChild(card);
    }
    menu.appendChild(grid);
    appendGallerySubitemsFooter(menu, ctrl, onSelectSubItem);
    document.body.appendChild(menu);
  });
}

export function showOfficialWordArtGalleryPopup(
  anchorEl: HTMLElement,
  onSelectTypeId: (typeId: number) => void
): void {
  ensureWordArtAndSegmentLoaded().then(() => {
    const presets = getLoadedWordArtPresets();
    const menu = createPopupContainer(anchorEl.getBoundingClientRect(), 340);
    const header = document.createElement("div");
    header.style.cssText = "padding:6px 10px;font-size:11px;font-weight:700;color:var(--text-primary);";
    header.textContent = t("shell.popup.wordArtGalleryHeader", { count: presets.length });
    menu.appendChild(header);

    const grid = document.createElement("div");
    grid.className = "wo-wordart-gallery-grid";
    for (const preset of presets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wo-wordart-cell-btn";
      btn.title = t("shell.popup.wordArtCellTitle", { typeId: preset.typeId, fillMode: preset.fillMode });
      const sample = document.createElement("span");
      sample.style.cssText = `font-size:16pt;${computeWordArtInlineCss(preset)}`;
      sample.textContent = t("shell.popup.wordArtSample");
      btn.appendChild(sample);
      btn.addEventListener("click", () => {
        closeActiveRibbonPopup();
        onSelectTypeId(preset.typeId);
      });
      grid.appendChild(btn);
    }
    menu.appendChild(grid);
    document.body.appendChild(menu);
  });
}
