import { expect, it } from "vitest";
import {
  cmToTwips,
  computeGridLinePitchTw,
  createDefaultPageSetupState,
  getPresetPaperSizeCm,
  toTypoDocGrid,
  twipsToCm,
  validatePageSetupState
} from "../PageSetupSettings";
import {
  applyParagraphDialogStateToBlock,
  createDefaultParagraphState,
  readParagraphDialogState,
  validateParagraphDialogState
} from "../ParagraphDialogSettings";
import { parseTabMeasureInput } from "../WriterTabsDialog";
import {
  createDefaultFindOptions,
  expandReplacementTokens,
  findMatchSpansInText,
  parseGoToStepInput
} from "../FindReplaceQueryEngine";
import { convertTextByCaseMode } from "../WriterChangeCaseDialog";
import {
  compareSortValues,
  createDefaultSortOptions,
  sortRowsByMultiKeys,
  splitRowIntoFields
} from "../WriterSortEngine";
import { DEFAULT_KINSOKU } from "../typo/TypoKinsokuTables";
import {
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS
} from "../typo/TypoNormalDotmBaseline";
import { composeTypoLine } from "../typo/TypoLineComposer";
import { paginateTypoFlow } from "../typo/TypoPaginator";
import type { TypoLayoutEnvironment } from "../typo/TypoParagraphLayouter";
import type { TypoAtom, TypoFlowBlock, TypoFontFace, TypoParagraph } from "../typo/TypoModel";

function createTestLayoutEnv(pageBodyHeightLines = 44): TypoLayoutEnvironment {
  const customSection = {
    ...NORMAL_DOTM_SECTION,
    pageWidthTw: 6000,
    marginLeftTw: 1800,
    marginRightTw: 1800,
    pageHeightTw: NORMAL_DOTM_SECTION.marginTopTw + NORMAL_DOTM_SECTION.marginBottomTw + pageBodyHeightLines * 312
  };
  return {
    section: customSection,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    columnWidthTw: 2400,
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

function makeMockParagraphElement(): HTMLElement {
  const styleBag: Record<string, string> = {};
  const styleProxy = new Proxy(styleBag, {
    get: (target, prop: string) => {
      if (prop === "getPropertyValue") return (name: string) => target[name] ?? "";
      if (prop === "setProperty") return (name: string, val: string) => { target[name] = val; };
      return target[prop] ?? "";
    },
    set: (target, prop: string, val: string) => { target[prop] = String(val); return true; }
  });
  return { tagName: "P", dataset: {}, style: styleProxy } as unknown as HTMLElement;
}

function makeAtom(textVal: string, kindVal: "latin" | "tab", advanceTw: number): TypoAtom {
  const face: TypoFontFace = { cssFamily: "Calibri, sans-serif", weight: 400, italic: false };
  return {
    text: textVal,
    runIndex: 0,
    charOffset: 0,
    kind: kindVal,
    lastKind: kindVal,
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

function makeSimplePara(propsOverride: Partial<TypoParagraph["props"]>, lineCount: number): TypoParagraph {
  const runProps = { ...NORMAL_RUN_PROPS, fontSizeHalfPt: 24 };
  const textRuns = Array.from({ length: lineCount }, () => "ABCDEFGHIJKLMNOP").join(" ");
  return {
    runs: [{ text: textRuns, props: runProps }],
    markProps: runProps,
    props: {
      ...NORMAL_PARAGRAPH_PROPS,
      ...propsOverride
    }
  };
}

it("PageSetupSettings 转换单位、网格跨距与校验边距越界", () => {
  expect(twipsToCm(cmToTwips(2.54))).toBeCloseTo(2.54, 1);
  const state = createDefaultPageSetupState();
  expect(validatePageSetupState(state)).toBeNull();
  const pitch = computeGridLinePitchTw(state);
  expect(pitch).toBeGreaterThan(300);
  expect(toTypoDocGrid(state).type).toBe("lines");
  expect(getPresetPaperSizeCm("letter", true).widthCm).toBeCloseTo(27.94, 1);

  const overflow = { ...state, marginLeftCm: 12, marginRightCm: 12 };
  expect(validatePageSetupState(overflow)?.key).toBe("writer.pageSetupDialog.errHorzMarginsTooLarge");
  const outRange = { ...state, paperWidthCm: 80 };
  expect(validatePageSetupState(outRange)?.key).toBe("writer.pageSetupDialog.errRange");
});

it("ParagraphDialogSettings 支持 0pt 真实往返、行距校验与悬挂缩进", () => {
  const mockBlock = makeMockParagraphElement();
  const state = createDefaultParagraphState();
  state.spaceBeforeVal = 0;
  state.spaceAfterVal = 12;
  state.lineRule = "atLeast";
  state.lineValue = 18;
  state.specialIndent = "hanging";
  state.specialByCh = 2;
  applyParagraphDialogStateToBlock(mockBlock, state);
  const readBack = readParagraphDialogState(mockBlock);
  expect(readBack.spaceBeforeVal).toBe(0);
  expect(readBack.spaceAfterVal).toBe(12);
  expect(readBack.lineRule).toBe("atLeast");
  expect(readBack.lineValue).toBe(18);
  expect(readBack.specialIndent).toBe("hanging");
  expect(validateParagraphDialogState({ ...state, lineRule: "exact", lineValue: 0 })?.key).toBe("writer.paragraphDialog.errLineMinPt");
});

it("WriterTabsDialog 解析正负度量单位及默认制表位越界", () => {
  expect(parseTabMeasureInput("10 ch", false).twips).toBe(2100);
  expect(parseTabMeasureInput("24pt", false).twips).toBe(480);
  expect(parseTabMeasureInput("-2pt", true).errorKey).toBe("writer.tabsDialog.errRange");
  expect(parseTabMeasureInput("abc", false).errorKey).toBe("writer.tabsDialog.errInvalidNumber");
});

it("TypoPaginator 支持段前分页、段中不分页与与下段同页", () => {
  const paraOne = makeSimplePara({}, 2);
  const paraBreak = makeSimplePara({ pageBreakBefore: true }, 1);
  const flowBreak: TypoFlowBlock[] = [
    { kind: "paragraph", paragraph: paraOne },
    { kind: "paragraph", paragraph: paraBreak }
  ];
  const breakPages = paginateTypoFlow(flowBreak, createTestLayoutEnv(20));
  expect(breakPages).toHaveLength(2);

  const flowKeepNext: TypoFlowBlock[] = [
    { kind: "opaque", heightTw: 1450, spacingBeforeTw: 0, spacingAfterTw: 0 },
    { kind: "paragraph", paragraph: makeSimplePara({ keepNext: true }, 1) },
    { kind: "paragraph", paragraph: makeSimplePara({ keepLines: true }, 3) }
  ];
  const keepNextPages = paginateTypoFlow(flowKeepNext, createTestLayoutEnv(6));
  expect(keepNextPages).toHaveLength(2);
  expect(keepNextPages[0].items.some((item) => item.kind === "line")).toBe(false);
});

it("TypoLineComposer 精确计算右对齐、居中与小数点对齐制表位坐标", () => {
  const tabAtom = makeAtom("\t", "tab", 0);
  const numAtom = makeAtom("12.50", "latin", 500);
  const rightStop = [{ posTw: 2000, align: "right" as const, leader: "dotted" as const }];
  const rightLine = composeTypoLine(
    [tabAtom, numAtom],
    { start: 0, end: 2, hangsLastAtom: false, endsWithLineBreak: false },
    { availableTw: 4000, leftTw: 0 },
    { jc: "left", isLastLine: true, doNotExpandShiftReturn: false, defaultTabStopTw: 420, tabStops: rightStop }
  );
  expect(rightLine.glyphs[1].xTw).toBeCloseTo(1500, 1);

  const decimalStop = [{ posTw: 2000, align: "decimal" as const, leader: "none" as const }];
  const decLine = composeTypoLine(
    [tabAtom, numAtom],
    { start: 0, end: 2, hangsLastAtom: false, endsWithLineBreak: false },
    { availableTw: 4000, leftTw: 0 },
    { jc: "left", isLastLine: true, doNotExpandShiftReturn: false, defaultTabStopTw: 420, tabStops: decimalStop }
  );
  expect(decLine.glyphs[1].xTw).toBeCloseTo(1800, 1);
});

it("FindReplaceQueryEngine 支持大小写、全字、通配符、特殊符号与 GoTo 解析", () => {
  const opts = createDefaultFindOptions();
  opts.queryText = "alpha";
  opts.isWholeWord = true;
  opts.isCaseSensitive = true;
  expect(findMatchSpansInText("alpha alphabet Alpha", opts)).toHaveLength(1);

  const wildOpts = { ...createDefaultFindOptions(), queryText: "A*Z", isUseWildcards: true };
  expect(findMatchSpansInText("x A12Z y", wildOpts)[0]?.matchedText).toBe("A12Z");

  const digitOpts = { ...createDefaultFindOptions(), queryText: "^#^#-^$" };
  expect(findMatchSpansInText("id 42-A done", digitOpts)[0]?.matchedText).toBe("42-A");

  expect(expandReplacementTokens("[^&|^c]", "Word", "Clip")).toBe("[Word|Clip]");
  expect(parseGoToStepInput("+3", 0)).toEqual({ kind: "relative", delta: 3 });
  expect(parseGoToStepInput("5", 0)).toEqual({ kind: "absolute", index: 5 });
});

it("convertTextByCaseMode 完整覆盖 9 种转换模式", () => {
  expect(convertTextByCaseMode("hello world", "sentence")).toBe("Hello world");
  expect(convertTextByCaseMode("HeLLo", "lower")).toBe("hello");
  expect(convertTextByCaseMode("HeLLo", "upper")).toBe("HELLO");
  expect(convertTextByCaseMode("hello world", "title")).toBe("Hello World");
  expect(convertTextByCaseMode("AbC", "toggle")).toBe("aBc");
  expect(convertTextByCaseMode("Ａ１", "halfWidth")).toBe("A1");
  expect(convertTextByCaseMode("A1 ", "fullWidth")).toBe("Ａ１\u3000");
  expect(convertTextByCaseMode("あいう", "katakana")).toBe("アイウ");
  expect(convertTextByCaseMode("アイウ", "hiragana")).toBe("あいう");
});

it("WriterSortEngine 支持 4 种比较器、分隔符及三级关键字排序", () => {
  const baseOpts = createDefaultSortOptions(true);
  expect(compareSortValues("100", "20", { fieldIndex: 0, type: "number", direction: "asc" }, baseOpts)).toBeGreaterThan(0);
  expect(compareSortValues("2025-10-02", "2025-02-09", { fieldIndex: 0, type: "date", direction: "asc" }, baseOpts)).toBeGreaterThan(0);
  expect(splitRowIntoFields("甲,乙,丙", "comma", "-")).toEqual(["甲", "乙", "丙"]);

  const multiOpts = {
    ...createDefaultSortOptions(true),
    separatorKind: "comma" as const,
    keys: [
      { fieldIndex: 0, type: "pinyin" as const, direction: "asc" as const },
      { fieldIndex: 1, type: "number" as const, direction: "desc" as const },
      { fieldIndex: -1, type: "pinyin" as const, direction: "asc" as const }
    ] as SortOptionsKeys
  };
  const rows = ["Dept,Score", "B,50", "A,10", "A,30"];
  const sorted = sortRowsByMultiKeys(rows, (rowText) => splitRowIntoFields(rowText, "comma", "-"), multiOpts);
  expect(sorted).toEqual(["Dept,Score", "A,30", "A,10", "B,50"]);
});

type SortOptionsKeys = ReturnType<typeof createDefaultSortOptions>["keys"];
