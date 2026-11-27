import { classifyTypoChar, isEastAsianKind } from "../TypoCharClass";
import type { TypoTextMeasurer } from "../TypoFontMetrics";
import type { TypoFlowBlock, TypoParagraph, TypoParagraphProps, TypoRun } from "../TypoModel";
import { NORMAL_DOTM_SECTION, NORMAL_DOTM_SETTINGS, NORMAL_PARAGRAPH_PROPS, NORMAL_RUN_PROPS, getBodyWidthTw } from "../TypoNormalDotmBaseline";
import { DEFAULT_KINSOKU } from "../TypoKinsokuTables";
import type { TypoLayoutEnvironment } from "../TypoParagraphLayouter";

/**
 * 固定度量：东亚字符 1em、西文 0.5em、空格 0.25em；ascent 0.86em / descent 0.14em (宋体 win 度量比例)。
 * 与真实字体无关，用于在 Node 环境中确定性地校验折行、对齐、网格与分页规则。
 */
export const FIXED_MEASURER: TypoTextMeasurer = {
  measureAdvanceTw(text, _face, sizeTw) {
    let em = 0;
    for (const ch of Array.from(text)) {
      const kind = classifyTypoChar(ch);
      em += isEastAsianKind(kind) ? 1 : kind === "space" ? 0.25 : 0.5;
    }
    return em * sizeTw;
  },
  measureExtentsTw(_face, sizeTw) {
    return { ascentTw: 0.86 * sizeTw, descentTw: 0.14 * sizeTw };
  },
  measureLayoutExtentsTw(_face, sizeTw) {
    return { ascentTw: 0.86 * sizeTw, descentTw: 0.14 * sizeTw, isCjkFont: null };
  }
};

export const NORMAL_ENV: TypoLayoutEnvironment = {
  section: NORMAL_DOTM_SECTION,
  settings: NORMAL_DOTM_SETTINGS,
  kinsokuRules: DEFAULT_KINSOKU,
  measurer: FIXED_MEASURER,
  columnWidthTw: getBodyWidthTw(NORMAL_DOTM_SECTION)
};

/** 五号满行：版心 8306tw / 210tw = 39 字。 */
export const FULL_LINE_HAN = "汉".repeat(39);

export function run(text: string, over: Partial<TypoRun["props"]> = {}): TypoRun {
  return { text, props: { ...NORMAL_RUN_PROPS, ...over } };
}

export function para(content: string | TypoRun[], props: Partial<TypoParagraphProps> = {}): TypoParagraph {
  const runs = typeof content === "string" ? [run(content)] : content;
  return { runs, props: { ...NORMAL_PARAGRAPH_PROPS, ...props }, markProps: { ...NORMAL_RUN_PROPS } };
}

export function paraBlock(content: string, props: Partial<TypoParagraphProps> = {}): TypoFlowBlock {
  return { kind: "paragraph", paragraph: para(content, props) };
}

export function repeatBlocks(count: number, text = "行"): TypoFlowBlock[] {
  return Array.from({ length: count }, () => paraBlock(text));
}
