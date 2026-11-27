import { describe, expect, it } from "vitest";
import enRibbon from "../../i18n/locales/en-US/ribbon.json";
import enShell from "../../i18n/locales/en-US/shell.json";
import enWriter from "../../i18n/locales/en-US/writer.json";
import zhRibbon from "../../i18n/locales/zh-CN/ribbon.json";
import zhShell from "../../i18n/locales/zh-CN/shell.json";
import zhWriter from "../../i18n/locales/zh-CN/writer.json";
import {
  buildCombineCharsHtml,
  buildEncloseCharHtml,
  buildPhoneticRubyHtml,
  buildTwoLinesHtml,
  parseAndValidateFitWidthPt,
  validateCombineCharsText,
  validateEncloseText,
  validatePhoneticOffsetPt
} from "../AsianLayoutModel";
import { buildFontCssMap, readFontDialogState } from "../FontDialogSettings";
import {
  DEFAULT_KINSOKU,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  layoutTypoParagraph,
  paginateTypoFlow,
  resolveEnvForOrientation,
  type TypoFlowBlock,
  type TypoLayoutEnvironment,
  type TypoParagraph,
  type TypoTextMeasurer
} from "../typo";

function makeFixedMeasurer(): TypoTextMeasurer {
  return {
    measureAdvanceTw: (text) => text.length * 140,
    measureExtentsTw: () => ({ ascentTw: 200, descentTw: 60 }),
    measureLayoutExtentsTw: () => ({ ascentTw: 200, descentTw: 60, isCjkFont: true })
  };
}

function makeTestEnv(): TypoLayoutEnvironment {
  return {
    section: { ...NORMAL_DOTM_SECTION },
    settings: { ...NORMAL_DOTM_SETTINGS },
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: makeFixedMeasurer(),
    columnWidthTw: NORMAL_DOTM_SECTION.pageWidthTw - NORMAL_DOTM_SECTION.marginLeftTw - NORMAL_DOTM_SECTION.marginRightTw
  };
}

function makeSampleParagraph(text: string, floating?: TypoParagraph["floatingZones"]): TypoParagraph {
  return {
    runs: [{ text, props: { ...NORMAL_RUN_PROPS } }],
    props: { ...NORMAL_PARAGRAPH_PROPS },
    markProps: { ...NORMAL_RUN_PROPS },
    ...(floating ? { floatingZones: floating } : {})
  };
}

function collectJsonKeys(obj: unknown, prefix = ""): string[] {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [prefix];
  return Object.entries(obj as Record<string, unknown>).flatMap(([key, val]) =>
    collectJsonKeys(val, prefix ? `${prefix}.${key}` : key)
  );
}

describe("第 1 批 R5 中文版式与字体缩放纯函数", () => {
  it("带圈字符、拼音指南、合并字符、双行合一与宽度换算及校验精确", () => {
    expect(validateEncloseText("好").isValid).toBe(true);
    expect(validateEncloseText("中华儿女").isValid).toBe(false);
    expect(buildEncloseCharHtml("一", "rhombus", "enlarge")).toContain('data-wo-enclose-shape="rhombus"');

    expect(validatePhoneticOffsetPt(10)).toBe(true);
    expect(validatePhoneticOffsetPt(150)).toBe(false);
    const rubyHtml = buildPhoneticRubyHtml([{ base: "汉", ruby: "hàn" }], "justify", "宋体", 6, 2);
    expect(rubyHtml).toContain("space-between");

    expect(validateCombineCharsText("123456").isValid).toBe(true);
    expect(validateCombineCharsText("1234567").isValid).toBe(false);
    expect(buildCombineCharsHtml("一二三四", "宋体", 10)).toContain("data-wo-combine-chars=\"1\"");
    expect(buildTwoLinesHtml("双行合一", "curly")).toContain("{");

    expect(parseAndValidateFitWidthPt("2", "cm").widthPt).toBeCloseTo(56.7, 1);
    expect(parseAndValidateFitWidthPt("-5", "pt").isValid).toBe(false);
  });

  it("字体状态缩放百分比读写与 CSS 输出一致", () => {
    const state = readFontDialogState({
      fontFamily: "宋体", fontWeight: "400", fontStyle: "normal", fontSizePx: 14, color: "rgb(0, 0, 0)",
      textDecorationLine: "none", textDecorationStyle: "solid", textDecorationColor: "", textDecorationThickness: "auto",
      textEmphasisStyle: "none", verticalAlign: "baseline", fontVariantCaps: "normal", textTransform: "none",
      textShadow: "none", textStroke: "0px", letterSpacing: "normal", fontKerning: "auto", transform: "scaleX(1.5)"
    });
    expect(state.scalePercent).toBe(150);
    const css = buildFontCssMap(state);
    expect(css.transform).toBe("scaleX(1.50)");
  });
});

describe("第 1 批 R6 分节横竖方向混排、层叠环绕与双语字典", () => {
  it("分节符携带横/竖方向时，逐页独立切分 orientationOverride 与物理宽高", () => {
    const blocks: TypoFlowBlock[] = [
      { kind: "paragraph", paragraph: makeSampleParagraph("第一节竖向正文") },
      { kind: "pageBreak", sectionOrientation: "landscape" },
      { kind: "paragraph", paragraph: makeSampleParagraph("横向空白页正文") },
      { kind: "pageBreak", sectionOrientation: "portrait" },
      { kind: "paragraph", paragraph: makeSampleParagraph("第二节恢复竖向") }
    ];
    const baseEnv = makeTestEnv();
    const pages = paginateTypoFlow(blocks, baseEnv);
    expect(pages.length).toBe(3);
    expect(pages[1].orientationOverride).toBe("landscape");
    const landEnv = resolveEnvForOrientation(baseEnv, pages[1].orientationOverride);
    expect(landEnv.section.pageWidthTw).toBeGreaterThan(landEnv.section.pageHeightTw);
  });

  it("层叠环绕对象（behind/inFront）不挤占段落可用行宽", () => {
    const env = makeTestEnv();
    const normalLayout = layoutTypoParagraph(makeSampleParagraph("一段足够用来校验宽度的正文内容测试"), env);
    const behindLayout = layoutTypoParagraph(
      makeSampleParagraph("一段足够用来校验宽度的正文内容测试", [{ side: "both", widthTw: 2400, heightTw: 1800, gapTw: 120, layerMode: "behind" }]),
      env
    );
    expect(behindLayout.lines[0].topTw).toBe(normalLayout.lines[0].topTw);
    expect(behindLayout.lines[0].availableTw).toBe(normalLayout.lines[0].availableTw);
  });

  it("zh-CN 与 en-US 三大语言包键集合完全一致且无英文遗漏", () => {
    expect(collectJsonKeys(zhWriter).sort()).toEqual(collectJsonKeys(enWriter).sort());
    expect(collectJsonKeys(zhShell).sort()).toEqual(collectJsonKeys(enShell).sort());
    expect(collectJsonKeys(zhRibbon).sort()).toEqual(collectJsonKeys(enRibbon).sort());
  });
});
