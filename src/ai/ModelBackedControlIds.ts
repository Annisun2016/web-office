/**
 * B 类（用户自配模型）控件 ID 判定：纯数据与纯函数叶子模块，不依赖任何 UI/引擎模块。
 * 功能区（Ribbon/RibbonPopupMenu）只需判定 ID 时从此处导入，避免把 AI 治理守卫拉入静态导入环。
 */
export const MODEL_BACKED_CTRL_IDS: ReadonlySet<string> = new Set([
  // 开始 / 审阅 > AI 校对 / 全文润色
  "CheckSpellToolBarList_Home",
  "CheckSpellingToolBar_home_aiproofread",
  "CheckSpellingToolBar_home_refine",
  "CheckSpellToolBarList_Review",
  "CheckSpellingToolBar_review_aiproofread",
  "CheckSpellingToolBar_refine",
  // 智能排版 > AI 段落整理
  "AITypesetEntryList",
  "AIParaTidy",
  // 插入 > 公式 下拉 与 公式助手 > AI 写公式、AI 图片识别公式
  "toolbar_AIWriteFormula",
  "equationtools_AIWriteFormula",
  "toolbar_EquationRecognition",
  "equationtools_EquationRecognition",
  // 引用 > 插入 AI 目录
  "AITableOfContents",
  // 表格工具 / 表格样式 > AI 美化表格
  "AITableStyleInTool",
  "AITableStyleInStyle",
  // 工具 > AI 听记、AI 生成标书
  "KAppCommand",
  "app_CT_WorkSpace_AK20250819VFFERA_",
  // 图片工具 > AI 抠图、AI 变清晰、AI 消除、AI 工具及全部子项
  "DigOutPictureBackground",
  "photomattingeditlite_PicToolMenu",
  "photoerasepeneditlite_pictool",
  "app_photomattingapp",
  "app_photorepairapp_menu",
  "app_photorepairapp_clarity",
  "app_photorepairapp_enhance",
  "app_photorepairapp_portraitbeauty",
  "app_photorepairapp_enlarge",
  "app_photoerasepen2_menu",
  "app_photoerasepen2_eraserclear",
  "app_photoerasepen2_removewatermark",
  "app_photoerasepen2_removehandwriting",
  "app_photoerasepen2_removeshadow",
  "app_photoerasepen2_removenoise",
  "app_photoai_menu",
  "photomattinglite_pictool",
  "photoeditlite_magicmodify",
  "photoerasepenlite_pictool",
  "photorepairlite_pictool",
  "app_photoenchantapp",
  "photoexpandlite_pictool",
  "app_photoportraitapp",
  "app_photoailongchart",
  "app_photoaiproductimage",
  "app_photoaiposterimage"
]);

/** 控件 (功能区按钮与下拉父控件)：带外壳前缀的 B 类控件后缀。 */
export const MODEL_BACKED_CTRL_SUFFIX_PATTERN =
  /AIAllSelect(List)?$|AITidySymbol$|AIConvertToTableRainbow$|ContractReviewMenu$|AIAutoSeparatePage$|Text2Image_insert$|Text2Image_pictool_addimage$/;

/** 下拉项：只取各功能的执行项，父控件作为下拉项时不重复显示。 */
export const MODEL_BACKED_SUBITEM_SUFFIX_PATTERN =
  /AIAllSelect$|AITidySymbol$|AIConvertToTableRainbow$|AIAutoSeparatePage$|Text2Image_insert$|Text2Image_pictool_addimage$/;

const LOWERED_MODEL_CTRL_IDS: ReadonlySet<string> = new Set(
  Array.from(MODEL_BACKED_CTRL_IDS, (item) => item.toLowerCase())
);

const EXTRA_DISPATCHED_AI_CMD_PATTERN =
  /(?:aiproofread|proofreadaicmd|proofreadaiappcommandinquickmenu|proofreadquickmenucmd|checkspellingtoolbar_ai|checkspellingtoolbar_home_spell|aiparatidy|aitidysymbol|aiallselect(?:list)?|aiconverttotablerainbow|aiwriteformula|aitableofcontents|contractreviewmenu|aitablestyleintool|aitablestyleinstyle|aiautoseparatepage|equationrecognition|text2image_(?:insert|pictool_addimage))$/i;

export function isModelBackedControlId(controlId: string): boolean {
  return MODEL_BACKED_CTRL_IDS.has(controlId) || MODEL_BACKED_CTRL_SUFFIX_PATTERN.test(controlId);
}

export function isModelBackedSubItemId(subItemId: string): boolean {
  return MODEL_BACKED_CTRL_IDS.has(subItemId) || MODEL_BACKED_SUBITEM_SUFFIX_PATTERN.test(subItemId);
}

export function isEmbeddedAiCommandId(controlId: string): boolean {
  if (!controlId) return false;
  if (isModelBackedControlId(controlId) || isModelBackedSubItemId(controlId)) return true;
  const lowered = controlId.trim().toLowerCase();
  return LOWERED_MODEL_CTRL_IDS.has(lowered) || EXTRA_DISPATCHED_AI_CMD_PATTERN.test(lowered);
}

export function isMutatingEmbeddedAiCommandId(controlId: string): boolean {
  if (!isEmbeddedAiCommandId(controlId)) return false;
  const lowered = controlId.trim().toLowerCase();
  if (/aiallselect(?:list)?$/.test(lowered) || /contractreviewmenu$/.test(lowered)) {
    return false;
  }
  return true;
}
