import { expect, it } from "vitest";
import enAi from "../../i18n/locales/en-US/ai.json";
import enRibbon from "../../i18n/locales/en-US/ribbon.json";
import enShell from "../../i18n/locales/en-US/shell.json";
import enWriter from "../../i18n/locales/en-US/writer.json";
import zhAi from "../../i18n/locales/zh-CN/ai.json";
import zhRibbon from "../../i18n/locales/zh-CN/ribbon.json";
import zhShell from "../../i18n/locales/zh-CN/shell.json";
import zhWriter from "../../i18n/locales/zh-CN/writer.json";
import {
  STANDARD_NUMERIC_PT_STEPS,
  computeSteppedFontSizePt,
  validateAndParseFontSizeInput
} from "../FontSizeScale";
import { buildFontCssMap, readFontDialogState } from "../FontDialogSettings";
import { getSharedWriterClipboard, setSharedWriterClipboard } from "../WriterAdvancedCommands";
import { handleWriterExtendedShortcut } from "../WriterShortcuts";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import {
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_RUN_PROPS,
  getBodyWidthTw
} from "../typo/TypoNormalDotmBaseline";
import { composeTypoLine } from "../typo/TypoLineComposer";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import { buildTypoViewIndex, selectionRects } from "../typo/TypoViewIndex";
import type { TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";
import type { TypoAtom, TypoFlowBlock, TypoFontFace } from "../typo/TypoModel";

function createTestLayoutEnv(): TypoLayoutEnvironment {
  return {
    section: NORMAL_DOTM_SECTION,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    columnWidthTw: getBodyWidthTw(NORMAL_DOTM_SECTION),
    measurer: {
      measureAdvanceTw: (text: string, _face: TypoFontFace, fontSizeTw: number) =>
        text.length * Math.round(fontSizeTw * 0.5),
      measureExtentsTw: (_face: TypoFontFace, fontSizeTw: number) => ({
        ascentTw: Math.round(fontSizeTw * 0.85),
        descentTw: Math.round(fontSizeTw * 0.2)
      }),
      measureLayoutExtentsTw: (_face: TypoFontFace, fontSizeTw: number) => ({
        ascentTw: Math.round(fontSizeTw * 0.85),
        descentTw: Math.round(fontSizeTw * 0.2),
        isCjkFont: false
      })
    }
  };
}

function createSingleWordAtom(wordText: string, advanceTw: number): TypoAtom {
  const face: TypoFontFace = { cssFamily: "Calibri, sans-serif", weight: 400, italic: false };
  return {
    text: wordText,
    runIndex: 0,
    charOffset: 0,
    kind: "latin",
    lastKind: "latin",
    isEastAsian: false,
    fontSizeTw: 240,
    face,
    advanceTw,
    compressLeadTw: 0,
    compressTrailTw: 0,
    autoSpaceBeforeTw: 0,
    glueToNext: false,
    noLineStart: false,
    noLineEnd: false,
    hangable: false
  };
}

function createMockKeyboardEvent(
  key: string,
  opts: { code?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}
): KeyboardEvent {
  return {
    key,
    code: opts.code ?? `Key${key.toUpperCase()}`,
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: opts.metaKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
    target: null,
    preventDefault: () => {},
    stopPropagation: () => {}
  } as unknown as KeyboardEvent;
}

it("西文单词在分散对齐 (distribute) 下按字符拉平扩展至整行宽度", () => {
  const atom = createSingleWordAtom("Hello", 600);
  const composed = composeTypoLine(
    [atom],
    { start: 0, end: 1, hangsLastAtom: false, endsWithLineBreak: false },
    { availableTw: 1800, leftTw: 0 },
    { jc: "distribute", isLastLine: true, doNotExpandShiftReturn: false, defaultTabStopTw: 420 }
  );
  expect(composed.glyphs).toHaveLength(5);
  expect(composed.glyphs[0].xTw).toBe(0);
  const lastGlyph = composed.glyphs[4];
  expect(lastGlyph.xTw + lastGlyph.widthTw).toBeCloseTo(1800, 1);
});

it("分页器为分页符与分节符页面打上正确的 endedByBreakKind 标记", () => {
  const flowBlocks: TypoFlowBlock[] = [
    { kind: "opaque", heightTw: 600, spacingBeforeTw: 0, spacingAfterTw: 0 },
    { kind: "pageBreak" },
    { kind: "opaque", heightTw: 600, spacingBeforeTw: 0, spacingAfterTw: 0 },
    { kind: "pageBreak", parity: "odd" },
    { kind: "opaque", heightTw: 600, spacingBeforeTw: 0, spacingAfterTw: 0 }
  ];
  const pages = paginateTypoFlow(flowBlocks, createTestLayoutEnv());
  expect(pages.length).toBeGreaterThanOrEqual(3);
  expect(pages[0].endedByBreakKind).toBe("page");
  expect(pages[1].endedByBreakKind).toBe("section");
  expect(pages[pages.length - 1].endedByBreakKind).toBeUndefined();
});

it("TypoViewIndex.selectionRects 通过 opaqueSpan 涵盖首尾不透明块高亮", () => {
  const flowBlocks: TypoFlowBlock[] = [
    { kind: "opaque", heightTw: 500, spacingBeforeTw: 0, spacingAfterTw: 0 },
    { kind: "opaque", heightTw: 500, spacingBeforeTw: 0, spacingAfterTw: 0 }
  ];
  const env = createTestLayoutEnv();
  const pages = paginateTypoFlow(flowBlocks, env);
  const viewIndex = buildTypoViewIndex(pages, env);
  const rects = selectionRects(
    viewIndex,
    { block: 0, offset: 0 },
    { block: 0, offset: 0 },
    { minBlock: 0, maxBlock: 1 }
  );
  expect(rects).toHaveLength(2);
  expect(rects[0].heightTw).toBe(500);
  expect(rects[1].heightTw).toBe(500);
});

it("字号阶梯包含 56 磅并校验中文字号与非法输入", () => {
  expect(STANDARD_NUMERIC_PT_STEPS).toContain(56);
  expect(computeSteppedFontSizePt(48, true)).toBe(56);
  expect(computeSteppedFontSizePt(72, false)).toBe(56);
  const validZh = validateAndParseFontSizeInput("初号");
  expect(validZh.isValid).toBe(true);
  expect(validZh.ptValue).toBe(42);
  expect(validateAndParseFontSizeInput("无效字号").isValid).toBe(false);
});

it("着重号与上下标在 FontDialogSettings 中双向读写兼容", () => {
  const state = readFontDialogState({
    fontFamily: '"宋体", sans-serif',
    fontWeight: "400",
    fontStyle: "normal",
    fontSizePx: 14,
    color: "rgb(0, 0, 0)",
    textDecorationLine: "none",
    textDecorationStyle: "solid",
    textDecorationColor: "rgb(0, 0, 0)",
    textDecorationThickness: "auto",
    textEmphasisStyle: "filled circle",
    verticalAlign: "super",
    fontVariantCaps: "normal",
    textTransform: "none",
    textShadow: "none",
    textStroke: "",
    letterSpacing: "normal",
    fontKerning: "normal"
  });
  expect(state.emphasis).toBe("dot");
  expect(state.effects.isSuperscript).toBe(true);
  const cssMap = buildFontCssMap(state);
  expect(cssMap["-webkit-text-emphasis-style"]).toBe("filled dot");
  expect(cssMap["vertical-align"]).toBe("super");
  expect(NORMAL_RUN_PROPS.fontSizeHalfPt).toBe(21);
});

it("共享剪贴板双向状态读写一致", () => {
  setSharedWriterClipboard("<b>加粗示例</b>", "加粗示例");
  expect(getSharedWriterClipboard()).toEqual({ html: "<b>加粗示例</b>", text: "加粗示例" });
  setSharedWriterClipboard("", "");
});

it("文字组件扩展快捷键精准路由至对应命令与格式刷粘贴", () => {
  const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
  const modFlags = isMac ? { metaKey: true } : { ctrlKey: true };
  const fired: string[] = [];
  let hasPainted = false;
  const dispatch = {
    triggerCommand: (cmdId: string) => {
      fired.push(cmdId);
      return true;
    },
    applyBrushPaste: () => {
      hasPainted = true;
      return true;
    }
  };
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("e", modFlags), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("j", { ...modFlags, shiftKey: true }), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("x", { ...modFlags, shiftKey: true }), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("v", { ...modFlags, shiftKey: true }), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("=", modFlags), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("=", { ...modFlags, shiftKey: true }), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("ArrowLeft", { shiftKey: true, altKey: true, code: "ArrowLeft" }), dispatch)).toBe(true);
  expect(handleWriterExtendedShortcut(createMockKeyboardEvent("m", { ctrlKey: true, altKey: true, code: "KeyM" }), dispatch)).toBe(true);
  expect(hasPainted).toBe(true);
  expect(fired).toEqual([
    "FormatAlignCenter",
    "FormatAlignDistributed",
    "Strikethought",
    "Subscript",
    "Superscript",
    "PromoteOnParagraph",
    "Paragraph"
  ]);
});

it("双语词条索引与 FontEffects 0..6 结构完整且英文无中文残留", () => {
  expect(zhRibbon.subItemOverrides["FontEffects.0"]).toBe("预设文本效果样式");
  expect(zhRibbon.subItemOverrides["FontEffects.6"]).toBe("更多文本效果");
  expect(enRibbon.subItemOverrides["FontEffects.0"]).toBe("Preset Text Effects");
  expect(enRibbon.subItemOverrides["FontEffects.6"]).toBe("More Text Effects");
  expect(zhAi.proofread.refineTitle).toBeTruthy();
  expect(enAi.proofread.refineTitle).toBeTruthy();
  expect(zhWriter.advanced.pasteSpecialTitle).toBeTruthy();
  expect(enWriter.advanced.pasteSpecialTitle).toBeTruthy();
  expect(zhShell.palette.themeColors).toBeTruthy();
  expect(enShell.palette.themeColors).toBeTruthy();
  for (const bundle of [enAi, enRibbon, enShell, enWriter]) {
    expect(/[\u4e00-\u9fff]/.test(JSON.stringify(bundle))).toBe(false);
  }
});
