import "./styles/shell.css";
import {
  CanvasTypoMeasurer,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  DEFAULT_KINSOKU,
  ensureTypoFontsLoaded,
  resolveCssFontFamily,
  getBodyHeightTw,
  getBodyWidthTw,
  getGridLinesPerPage,
  layoutTypoParagraph,
  paintTypoParagraph,
  twipsToCssPx,
  type TypoFontLoadReport,
  type TypoLayoutEnvironment,
  type TypoParagraph,
  type TypoParagraphLayout,
  type TypoParagraphProps,
  type TypoRun
} from "./engines/typo";

/**
 * 排版引擎 排版实验页 (仅开发期：npm run dev 后访问 /typo-lab.html)。
 * 按 zh_CN/Normal.dotm 的 A4 版面绘制单页、44 行文档网格与版心四角裁切线，用于逐像素对照校准。
 */

const S = NORMAL_DOTM_SECTION;

function run(text: string, over: Partial<TypoRun["props"]> = {}): TypoRun {
  return { text, props: { ...NORMAL_RUN_PROPS, ...over } };
}

function para(runs: TypoRun[], over: Partial<TypoParagraphProps> = {}): TypoParagraph {
  return { runs, props: { ...NORMAL_PARAGRAPH_PROPS, ...over }, markProps: { ...NORMAL_RUN_PROPS } };
}

function buildSampleDocument(): TypoParagraph[] {
  const indent = { indFirstLineTw: 420 };
  return [
    para([run("文字 排版引擎 排版基准测试", { fontSizeHalfPt: 44, bold: true })], { jc: "center" }),
    para([run("本页按照简体中文出厂模板 Normal.dotm 排版：A4 纸张 210mm×297mm，上下页边距 2.54cm，左右 3.17cm；正文五号宋体，两端对齐，文档网格每页 44 行。")], indent),
    para([run("避头尾测试：行首不得出现「后置标点」，例如句号、逗号、顿号、右引号与右括号；行尾不得出现「前置标点」，例如左引号与左括号。这一行用来观察“标点溢出边界”是否生效。")], indent),
    para([run("标点挤压测试：他说：“好的。”（见附件《排版规范》。）连续标点「」『』【】中间的空白应当被压缩为半个字宽。")], indent),
    para([run("中西文混排测试：Web Office 1.0 于 2026 年发布，内核包含 Layout、Paint 与 Typeset 三个模块，")], indent),
    para([run("其中 "), run("LayoutEngine", { bold: true }), run(" 负责分时流式排版，"), run("PageDrawer", { italic: true }), run(" 负责页面绘制。The quick brown fox jumps over the lazy dog, and the line should break only between words.")], indent),
    para([run("1.5 倍行距段落：设置多倍行距后，行高等于网格行高乘以倍数，即 15.6 磅 × 1.5 = 23.4 磅。下一行应当仍然按照 23.4 磅的间隔排列。")], { ...indent, lineValue: 360 }),
    para([run("手动换行（Shift+Enter）结束的行不做两端扩展：\n这是换行后的第二行。")], indent),
    para([run("右对齐段落 —— 2026 年 11 月 12 日")], { jc: "right" })
  ];
}

function createEnvironment(): TypoLayoutEnvironment {
  return {
    section: S,
    settings: NORMAL_DOTM_SETTINGS,
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: new CanvasTypoMeasurer(),
    columnWidthTw: getBodyWidthTw(S)
  };
}

function px(tw: number): string {
  return `${twipsToCssPx(tw)}px`;
}

function buildPageShell(): HTMLElement {
  const page = document.createElement("div");
  page.className = "typo-lab-page";
  page.style.cssText = `position:relative;width:${px(S.pageWidthTw)};height:${px(S.pageHeightTw)};background:#fff;box-shadow:0 4px 18px rgba(31,35,41,.12);margin:24px auto;overflow:hidden;`;
  const lines = getGridLinesPerPage(S);
  for (let i = 0; i <= lines; i += 1) {
    const g = document.createElement("div");
    g.style.cssText = `position:absolute;left:${px(S.marginLeftTw)};width:${px(getBodyWidthTw(S))};top:${px(S.marginTopTw + i * S.docGrid.linePitchTw)};border-top:1px solid rgba(54,98,236,.16);`;
    page.appendChild(g);
  }
  appendCropMarks(page);
  return page;
}

function appendCropMarks(page: HTMLElement): void {
  const markTw = 16 * 15;
  const corners: Array<[number, number, string]> = [
    [S.marginLeftTw - markTw, S.marginTopTw - markTw, "border-right:1px solid #b4bcc8;border-bottom:1px solid #b4bcc8;"],
    [S.pageWidthTw - S.marginRightTw, S.marginTopTw - markTw, "border-left:1px solid #b4bcc8;border-bottom:1px solid #b4bcc8;"],
    [S.marginLeftTw - markTw, S.pageHeightTw - S.marginBottomTw, "border-right:1px solid #b4bcc8;border-top:1px solid #b4bcc8;"],
    [S.pageWidthTw - S.marginRightTw, S.pageHeightTw - S.marginBottomTw, "border-left:1px solid #b4bcc8;border-top:1px solid #b4bcc8;"]
  ];
  for (const [l, t, border] of corners) {
    const m = document.createElement("div");
    m.style.cssText = `position:absolute;left:${px(l)};top:${px(t)};width:16px;height:16px;${border}`;
    page.appendChild(m);
  }
}

function paintDocument(page: HTMLElement, paras: TypoParagraph[], env: TypoLayoutEnvironment): TypoParagraphLayout[] {
  const layouts: TypoParagraphLayout[] = [];
  let yTw = S.marginTopTw;
  for (const p of paras) {
    const layout = layoutTypoParagraph(p, env);
    paintTypoParagraph(page, layout, p, { leftPx: twipsToCssPx(S.marginLeftTw), topPx: twipsToCssPx(yTw) }, env.measurer);
    layouts.push(layout);
    yTw += layout.totalHeightTw;
  }
  return layouts;
}

/** 连续五号单行段落从版心顶端堆叠，统计能完整放入版心的行数 (应为 44)。 */
function countFittingGridLines(env: TypoLayoutEnvironment): number {
  const bodyHeight = getBodyHeightTw(S);
  const oneLine = layoutTypoParagraph(para([run("汉字网格行")]), env);
  let used = 0;
  let count = 0;
  while (used + oneLine.totalHeightTw <= bodyHeight) {
    used += oneLine.totalHeightTw;
    count += 1;
  }
  return count;
}

function summarizeLayouts(layouts: TypoParagraphLayout[]): Array<Record<string, unknown>> {
  return layouts.map((l, i) => ({
    paragraph: i,
    lineHeightsTw: l.lines.map((ln) => Math.round(ln.heightTw * 100) / 100),
    lineTexts: l.lines.map((ln) => ln.glyphs.map((g) => g.text).join("")),
    hanging: l.lines.map((ln) => ln.hasHangingPunct),
    rightEdgeTw: l.lines.map((ln) => {
      const last = [...ln.glyphs].reverse().find((g) => g.kind !== "space" && g.kind !== "lineBreak");
      return last ? Math.round((ln.leftTw + last.xTw + last.widthTw) * 100) / 100 : 0;
    })
  }));
}

function probeFace(env: TypoLayoutEnvironment, logical: string, isEastAsian: boolean, samples: string[]): Record<string, unknown> {
  const face = { cssFamily: resolveCssFontFamily(logical, isEastAsian), weight: 400, italic: false };
  const advances: Record<string, number> = {};
  for (const s of samples) advances[s] = Math.round(env.measurer.measureAdvanceTw(s, face, 210) * 1000) / 1000;
  return { logical, layoutExtentsTw: env.measurer.measureLayoutExtentsTw(face, 210), advancesAt5Hao: advances };
}

function writeReport(env: TypoLayoutEnvironment, layouts: TypoParagraphLayout[], fonts: TypoFontLoadReport): void {
  const report = {
    fontLoad: { loaded: fonts.loaded, failed: fonts.failed },
    simsun: probeFace(env, "宋体", true, ["汉", "“", "”", "，", "A", "1"]),
    calibri: probeFace(env, "Calibri", false, ["A", "The quick brown fox"]),
    gridLinesPerPage: getGridLinesPerPage(S),
    fittingFiveHaoLines: countFittingGridLines(env),
    bodyWidthTw: getBodyWidthTw(S),
    paragraphs: summarizeLayouts(layouts)
  };
  const pre = document.createElement("pre");
  pre.id = "typo-report";
  pre.style.cssText = "max-width:794px;margin:0 auto 40px;font-size:11px;white-space:pre-wrap;";
  pre.textContent = JSON.stringify(report, null, 1);
  document.body.appendChild(pre);
}

async function bootstrapTypoLab(): Promise<void> {
  const fonts = await ensureTypoFontsLoaded();
  await document.fonts.ready;
  const env = createEnvironment();
  const page = buildPageShell();
  document.body.style.cssText = "margin:0;background:#e9ebef;overflow:auto;";
  document.body.appendChild(page);
  const layouts = paintDocument(page, buildSampleDocument(), env);
  writeReport(env, layouts, fonts);
  document.body.dataset.typoLabReady = "1";
}

/** ?preview=1：构造与编辑器相同结构的 #wo-writer-active-page，走完整的 提取 → 分页 → 打印预览 链路。 */
function buildEditorLikePage(): HTMLElement {
  const longPara = "这是用于跨页测试的长段落，按照五号宋体两端对齐排版，每行三十九个汉字，段落会在第一页底部拆开并在第二页顶部继续。".repeat(14);
  const editor = document.createElement("article");
  editor.className = "writer-a4-page";
  editor.id = "wo-writer-active-page";
  editor.style.cssText = "width:794px;padding:96px 120px;font-size:10.5pt;position:absolute;left:-10000px;top:0;";
  editor.innerHTML = `
    <h1 style="text-align:center;font-size:22pt;margin-bottom:14px;">打印预览分页测试</h1>
    <p>第一段正文。“引号”与《书名号》测试，中西文 排版引擎 混排。</p>
    <ol class="wo-doc-list" data-wo-list="num-arabic"><li>第一项编号</li><li>第二项编号</li></ol>
    <ul class="wo-doc-list" data-wo-list="bullet-disc"><li>项目符号</li></ul>
    <table style="width:100%;border-collapse:collapse;margin:12px 0;"><tr><td style="border:1px solid #94a3b8;padding:6px;">表格 A1</td><td style="border:1px solid #94a3b8;padding:6px;">表格 B1</td></tr></table>
    ${Array.from({ length: 30 }, (_, i) => `<p>填充段落 ${i + 1}</p>`).join("")}
    <p style="text-indent:2em;">${longPara}</p>
    <div contenteditable="false" data-wo-page-break="1">——— 分页符 (Page Break) ———</div>
    <p>分页符之后的新页面。</p>`;
  document.body.appendChild(editor);
  return editor;
}

async function bootstrapPreviewLab(): Promise<void> {
  const { openWriterTypoPrintPreview } = await import("./engines/WriterTypoPrintPreview");
  const editor = buildEditorLikePage();
  const result = await openWriterTypoPrintPreview(editor, {
    pageSetup: { paperKey: "a4", landscape: false, marginTopTw: 1440, marginBottomTw: 1440, marginLeftTw: 1800, marginRightTw: 1800 },
    decorations: { headerText: "页眉测试", footerTemplate: "第 {PAGE} 页 / 共 {NUMPAGES} 页", headerBottomRule: true }
  });
  const report = {
    pageCount: result.pageCount,
    linesPerPage: result.pages.map((p) => p.items.filter((i) => i.kind === "line").length),
    opaquePerPage: result.pages.map((p) => p.items.filter((i) => i.kind === "opaque").length),
    fontFailed: result.fontReport.failed
  };
  const pre = Object.assign(document.createElement("pre"), { id: "typo-report", textContent: JSON.stringify(report) });
  pre.style.display = "none";
  document.body.appendChild(pre);
  document.body.dataset.typoLabReady = "1";
}

const bootstrap = new URLSearchParams(location.search).has("preview") ? bootstrapPreviewLab : bootstrapTypoLab;
bootstrap().catch((err: unknown) => {
  document.body.textContent = `排版引擎 实验页启动失败: ${err instanceof Error ? err.message : String(err)}`;
});
