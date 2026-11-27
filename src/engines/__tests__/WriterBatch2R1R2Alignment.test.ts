import { describe, expect, it } from "vitest";
import { isModelBackedControlId, isModelBackedSubItemId } from "../../ai/ModelBackedControls";
import enRibbon from "../../i18n/locales/en-US/ribbon.json";
import zhRibbon from "../../i18n/locales/zh-CN/ribbon.json";
import { getUnavailableReason, isExcludedHardwareOrPluginId } from "../WriterCommandStatus";
import { computePageMetrics } from "../WriterTypoViewExtras";
import {
  clampZoomPercent,
  computeAdaptiveZoomPercent,
  isValidZoomPercentInput
} from "../WriterZoomDialog";
import {
  DEFAULT_KINSOKU,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  buildTypoViewIndex,
  twipsToCssPx,
  type TypoLayoutEnvironment,
  type TypoPage,
  type TypoTextMeasurer
} from "../typo";

function buildMockMeasurer(): TypoTextMeasurer {
  return {
    measureAdvanceTw: (text) => text.length * 140,
    measureExtentsTw: () => ({ ascentTw: 200, descentTw: 60 }),
    measureLayoutExtentsTw: () => ({ ascentTw: 200, descentTw: 60, isCjkFont: true })
  };
}

function buildMockEnv(): TypoLayoutEnvironment {
  return {
    section: { ...NORMAL_DOTM_SECTION },
    settings: { ...NORMAL_DOTM_SETTINGS },
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: buildMockMeasurer(),
    columnWidthTw:
      NORMAL_DOTM_SECTION.pageWidthTw -
      NORMAL_DOTM_SECTION.marginLeftTw -
      NORMAL_DOTM_SECTION.marginRightTw
  };
}

describe("Writer Batch-2 DlgZoom Validation", () => {
  it("validates 10% to 500% zoom bounds in DlgZoom", () => {
    expect(isValidZoomPercentInput("9")).toEqual({ isValid: false, percent: 100 });
    expect(isValidZoomPercentInput("10%")).toEqual({ isValid: true, percent: 10 });
    expect(isValidZoomPercentInput("125")).toEqual({ isValid: true, percent: 125 });
    expect(isValidZoomPercentInput("500")).toEqual({ isValid: true, percent: 500 });
    expect(isValidZoomPercentInput("501")).toEqual({ isValid: false, percent: 100 });
    expect(isValidZoomPercentInput("abc")).toEqual({ isValid: false, percent: 100 });
    expect(clampZoomPercent(3)).toBe(10);
    expect(clampZoomPercent(620)).toBe(500);
  });
});

describe("Writer Batch-2 Adaptive Zoom Calculator", () => {
  it("computes pageWidth and manyPages adaptive zoom ratios", () => {
    const baseInput = {
      customPercent: 100, viewportWidthPx: 1400, viewportHeightPx: 900,
      pageWidthPx: 794, pageHeightPx: 1123, contentWidthPx: 554, gridCols: 1, gapPx: 20
    };
    const portraitWidthResult = computeAdaptiveZoomPercent({ ...baseInput, mode: "pageWidth" });
    expect(portraitWidthResult).toEqual({ percent: 125, columns: 1, mode: "pageWidth" });

    const narrowWidthResult = computeAdaptiveZoomPercent({ ...baseInput, mode: "pageWidth", viewportWidthPx: 680 });
    expect(narrowWidthResult.percent).toBeLessThan(100);
    expect(narrowWidthResult.columns).toBe(1);

    const twoPageResult = computeAdaptiveZoomPercent({
      ...baseInput, mode: "manyPages", viewportWidthPx: 1360, viewportHeightPx: 860, gridCols: 2
    });
    expect(twoPageResult.columns).toBe(2);
    expect(twoPageResult.percent).toBeGreaterThanOrEqual(60);
    expect(twoPageResult.percent).toBeLessThanOrEqual(85);
  });
});

describe("Writer Batch-2 Multi-Page Grid Coordinates", () => {
  it("lays out side-by-side page coordinates when gridColumns >= 2", () => {
    const baseEnv = buildMockEnv();
    const emptyPage: TypoPage = { index: 0, items: [], usedHeightTw: 1000 };
    const pages: TypoPage[] = [emptyPage, { ...emptyPage, index: 1 }, { ...emptyPage, index: 2 }];
    const viewIndex = buildTypoViewIndex(pages, baseEnv);
    const gapPx = 20;
    const expectedWidth = twipsToCssPx(baseEnv.section.pageWidthTw);
    const expectedHeight = twipsToCssPx(baseEnv.section.pageHeightTw);
    const twoColMetrics = computePageMetrics(viewIndex, gapPx, 2);
    expect(twoColMetrics.boxes).toHaveLength(3);
    expect(twoColMetrics.boxes[0]).toEqual({ leftPx: 0, topPx: 0, widthPx: expectedWidth, heightPx: expectedHeight });
    expect(twoColMetrics.boxes[1]?.leftPx).toBeCloseTo(expectedWidth + gapPx, 2);
    expect(twoColMetrics.boxes[1]?.topPx).toBe(0);
    expect(twoColMetrics.boxes[2]?.leftPx).toBe(0);
    expect(twoColMetrics.boxes[2]?.topPx).toBeCloseTo(expectedHeight + gapPx, 2);
  });
});

describe("Writer Batch-2 R1/R2 Registry & Bilingual Label Fixes", () => {
  it("registers CheckSpellingToolBar_refine as AI-backed, unlocks Web screen/window commands, and removes unsupported sandbox items", () => {
    expect(isModelBackedControlId("CheckSpellingToolBar_refine")).toBe(true);
    expect(isModelBackedSubItemId("CheckSpellingToolBar_refine")).toBe(true);
    expect(getUnavailableReason("InsertScreenGrab_MAC")).toBe("");
    expect(getUnavailableReason("ScreenGrab")).toBe("");
    expect(getUnavailableReason("ScreenGrabWindow")).toBe("");
    expect(getUnavailableReason("WindowsArrangeAll")).toBe("");
    expect(getUnavailableReason("ScreenGrabHide")).toBe("");
    expect(getUnavailableReason("InsertPictureFromScanInInsertTab")).toBe("");
    expect(isExcludedHardwareOrPluginId("ScreenGrabHide")).toBe(true);
    expect(isExcludedHardwareOrPluginId("InsertPictureFromScanInInsertTab")).toBe(true);
    expect(isExcludedHardwareOrPluginId("RB_TemplateAddIns")).toBe(true);
    expect(isExcludedHardwareOrPluginId("RB_JSAddIns")).toBe(true);
    expect(isExcludedHardwareOrPluginId("InsertScreenGrab")).toBe(false);
  });

  it("keeps ribbon labels accurate for TTS, screen grab, dynamic chart and reviewer filter", () => {
    const zhLabels = zhRibbon.controls as Record<string, string>;
    const enLabels = enRibbon.controls as Record<string, string>;
    expect(zhLabels.ExtTTSTool).toBe("朗读");
    expect(enLabels.ExtTTSTool).toBe("Speak");
    expect(zhLabels.InsertScreenGrab).toBe("屏幕截图");
    expect(enLabels.InsertScreenGrab).toBe("Screen Grab");
    expect(zhLabels.InsertDynamicChart).toBe("动态图表");
    expect(enLabels.InsertDynamicChart).toBe("Dynamic Chart");
    expect(zhLabels.m_ShowReviewer).toBe("显示标记");
    expect(enLabels.m_ShowReviewer).toBe("Show Markup");
  });
});
