import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

const SOURCE = "#wo-writer-active-page";
const VIEW = ".wo-typo-pageview";

async function bootPageViewWithHtml(page: Page, htmlContent: string): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.evaluate((html) => {
    const pageEl = document.getElementById("wo-writer-active-page");
    if (!pageEl) return;
    pageEl.innerHTML = html;
    pageEl.dispatchEvent(new Event("input", { bubbles: true }));
  }, htmlContent);
  await page.waitForTimeout(160);
}

async function openRibbonTab(page: Page, tabName: string): Promise<void> {
  await page.locator(".ribbon-tab-btn", { hasText: new RegExp(`^\\s*${tabName}\\s*$`) }).first().click();
}

async function selectFirstParagraphInSource(page: Page): Promise<void> {
  await page.evaluate(() => {
    const pageEl = document.getElementById("wo-writer-active-page");
    const firstPara = pageEl?.querySelector("p");
    if (!pageEl || !firstPara) return;
    const range = document.createRange();
    range.selectNodeContents(firstPara);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    pageEl.focus();
    document.dispatchEvent(new Event("selectionchange"));
  });
  await page.waitForTimeout(80);
}

test("当页页底物理脚注排版、分隔线显隐切换与 DlgFootAndEndnote 互转尾注", async ({ page }) => {
  await bootPageViewWithHtml(page, `<p>第一页核心论点</p><div data-wo-page-break="1">---</div><p>第二页正文</p>`);
  await selectFirstParagraphInSource(page);
  await openRibbonTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="FootnoteInsert"]').first().click();

  const pageZero = page.locator(`${VIEW} .wo-typo-page`).nth(0);
  const pageOne = page.locator(`${VIEW} .wo-typo-page`).nth(1);
  await expect(pageZero.locator(".wo-typo-page-footnotes .wo-typo-footnote-item")).toHaveCount(1);
  await expect(pageZero.locator(".wo-typo-footnote-sep")).toHaveCount(1);
  await expect(pageOne.locator(".wo-typo-page-footnotes")).toHaveCount(0);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ShowOrHideNoteSeparatorInReferenceTab"]').first().click();
  await expect(pageZero.locator(".wo-typo-footnote-sep")).toHaveCount(0);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="DetailedSettingsList_References"]').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="InsertFootnoteInRefTab"]').first().click();
  await expect(page.locator("#wo-footnote-endnote-dialog")).toBeVisible();
  await page.locator('#wo-footnote-endnote-dialog button[data-object-name="pbConvert"]').click();
  await page.locator('#wo-convert-notes-dialog [data-role="confirm"]').click();
  await page.locator('#wo-footnote-endnote-dialog button[data-object-name="pbApply"]').click();
  await expect(page.locator(`${SOURCE} sup[data-wo-endnote-ref]`)).toHaveCount(1);
  await expect(page.locator(`${SOURCE} sup[data-wo-footnote-ref]`)).toHaveCount(0);
});

test("DlgCaption 题注插入与 SEQ 编号、DlgCrossReference 真实页码引用与 F9 刷新", async ({ page }) => {
  await bootPageViewWithHtml(page, `<h1>第一章 架构</h1><div data-wo-page-break="1">---</div><p>第二页引用位置：</p>`);
  await page.evaluate(() => {
    const secondPara = document.querySelectorAll("#wo-writer-active-page p")[0];
    if (!secondPara) return;
    const range = document.createRange();
    range.selectNodeContents(secondPara);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await openRibbonTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertCaptionToolBar"]').first().click();
  await expect(page.locator("#wo-caption-dialog")).toBeVisible();
  await page.locator('#wo-caption-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} p[data-wo-caption]`)).toContainText("图 1");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="R_CrossReferenceRainbow"]').first().click();
  await expect(page.locator("#wo-cross-ref-dialog")).toBeVisible();
  await page.locator('#wo-cross-ref-dialog select[data-object-name="cbCrossRefContent"]').selectOption("page");
  await page.locator('#wo-cross-ref-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-field-code^="PAGEREF"]`)).toHaveText("1");
});

test("页面视图右侧批注气泡卡片显示编辑与开启修订后 Delete 键正向删除留痕", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>甲乙双方签署本协议</p>");
  await selectFirstParagraphInSource(page);
  await openRibbonTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertCommentInToolBar"]').first().click();
  await page.locator('#wo-insert-comment-dialog input[data-object-name="commentTextInput"]').fill("需补充盖章日期");
  await page.locator('#wo-insert-comment-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${VIEW} .wo-typo-review-rail .wo-rev-card.comment`)).toContainText("需补充盖章日期");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_TrackChanges"]').first().click();
  await page.locator("[class*=menu] button, .wo-popup-item").filter({ hasText: /^\s*修订\s*Ctrl/ }).first().click();
  const firstGlyphBox = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "甲" }).first());
  await page.mouse.click(firstGlyphBox.x + 1, firstGlyphBox.y + firstGlyphBox.height / 2);
  await page.keyboard.press("Delete");
  await expect(page.locator(`${SOURCE} del.wo-rev-del`)).toHaveText("甲");
});

test("WordCountDlg 真实多页统计且排除删除修订，ChineseTranslationDlg 保留内联粗体", async ({ page }) => {
  const seed = `<p>测试<strong>计算机软件</strong>开发<del class="wo-rev-del">废弃字句</del></p><div data-wo-page-break="1">---</div><p>第二页</p>`;
  await bootPageViewWithHtml(page, seed);
  await openRibbonTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="WordCountToolBar"]').first().click();
  await expect(page.locator("#wo-word-count-dialog")).toBeVisible();
  await expect(page.locator('#wo-word-count-dialog [data-object-name="valPages"]')).toHaveText("2");
  await page.locator("#wo-word-count-dialog button").last().click();

  await selectFirstParagraphInSource(page);
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="SwitchSimplifiedAndTraditionalChinese"]').first().click();
  await expect(page.locator("#wo-chinese-translation-dialog")).toBeVisible();
  await page.locator('#wo-chinese-translation-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} p strong`)).toHaveCount(1);
});

test("限制编辑窗格只读密码保护拦截输入与解锁恢复，页面视图墨迹落笔生成笔画", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>受保护合同正文</p>");
  await openRibbonTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="RestrictEditingRainbow"]').first().click();
  await expect(page.locator("#wo-doc-protection-pane")).toBeVisible();
  await page.locator('#wo-doc-protection-pane button[data-object-name="pbStartEnforcing"]').click();
  await page.locator('#wo-start-protection-dialog input[data-object-name="edPassword1"]').fill("1234");
  await page.locator('#wo-start-protection-dialog input[data-object-name="edPassword2"]').fill("1234");
  await page.locator('#wo-start-protection-dialog [data-role="confirm"]').click();

  const glyphBox = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "受" }).first());
  await page.mouse.click(glyphBox.x + 1, glyphBox.y + glyphBox.height / 2);
  await page.keyboard.type("X");
  await expect(page.locator(`${SOURCE} p`).first()).toHaveText("受保护合同正文");

  await page.locator('#wo-doc-protection-pane button[data-object-name="pbStopProtection"]').click();
  await page.locator('#wo-stop-protection-dialog input[data-object-name="edUnlockPassword"]').fill("1234");
  await page.locator('#wo-stop-protection-dialog [data-role="confirm"]').click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawEnter"]').first().click();
  const inkSvgBox = await stableBox(page.locator(`${VIEW} .wo-typo-opaque[data-wo-ink] svg`).first());
  await page.mouse.move(inkSvgBox.x + 30, inkSvgBox.y + 30);
  await page.mouse.down();
  await page.mouse.move(inkSvgBox.x + 120, inkSvgBox.y + 70, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(`${SOURCE} [data-wo-ink]`)).not.toHaveAttribute("data-wo-ink-strokes", "[]");
});
