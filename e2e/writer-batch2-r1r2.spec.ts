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

test("新建批注不删除选中正文，显隐批注不伪造插入，支持删除当前批注", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>关键合同条款原文保留</p><p>第二段参考文本</p>");
  await selectFirstParagraphInSource(page);
  await openRibbonTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertCommentInToolBar"]').first().click();
  await expect(page.locator("#wo-insert-comment-dialog")).toBeVisible();
  await page.locator('#wo-insert-comment-dialog input[data-object-name="commentTextInput"]').fill("法务核验通过");
  await page.locator('#wo-insert-comment-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} p`).first()).toContainText("关键合同条款原文保留");
  await expect(page.locator(`${SOURCE} [data-wo-comment]`)).toHaveCount(1);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_ShowReviewer"]').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="ShowComments"]').first().click();
  await expect(page.locator(SOURCE)).toHaveClass(/wo-hide-comments/);
  await expect(page.locator(`${SOURCE} [data-wo-comment]`)).toHaveCount(1);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_DeleteComment"] .ribbon-ctrl-icon').first().click();
  await expect(page.locator(`${SOURCE} [data-wo-comment]`)).toHaveCount(0);
});

test("书签独立弹窗、标记与插入索引不串台插目录", async ({ page }) => {
  await bootPageViewWithHtml(page, "<h1>第一章 总则</h1><p>核心术语测试段落</p>");
  await selectFirstParagraphInSource(page);
  await openRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_rbInsertBookmark"]').first().click();
  await expect(page.locator("#wo-bookmark-dialog")).toBeVisible();
  await page.locator('#wo-bookmark-dialog input[data-object-name="bookmarkNameInput"]').fill("sectionIntro");
  await page.locator('#wo-bookmark-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} #sectionIntro`)).toHaveCount(1);

  await openRibbonTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="IndexMarkEntry"]').first().click();
  await expect(page.locator("#wo-mark-index-dialog")).toBeVisible();
  await page.locator('#wo-mark-index-dialog input[data-object-name="xeMainInput"]').fill("排他性条款");
  await page.locator('#wo-mark-index-dialog [data-role="confirm"]').click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertIndex"]').first().click();
  await expect(page.locator("#wo-insert-index-dialog")).toBeVisible();
  await page.locator('#wo-insert-index-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-index="1"]`)).toContainText("排他性条款");
  await expect(page.locator(`${SOURCE} [data-wo-toc]`)).toHaveCount(0);
});

test("DlgZoom 越界校验与比例应用、双页视图左右并排渲染", async ({ page }) => {
  const twoPageHtml = `<p>第一页内容</p><div data-wo-page-break="1">---</div><p>第二页内容</p>`;
  await bootPageViewWithHtml(page, twoPageHtml);
  await openRibbonTab(page, "视图");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ZoomToolBar"]').first().click();
  await expect(page.locator("#wo-zoom-dialog")).toBeVisible();
  const pctInput = page.locator('#wo-zoom-dialog input[data-object-name="spedPercent"]');
  await pctInput.fill("600");
  await page.locator('#wo-zoom-dialog [data-role="confirm"]').click();
  await expect(page.locator("#wo-native-modal")).toBeVisible();
  await page.locator("#wo-native-modal").getByRole("button").first().click();

  await pctInput.fill("150");
  await page.locator('#wo-zoom-dialog [data-role="confirm"]').click();
  await expect(page.locator(VIEW)).toHaveAttribute("data-zoom", "1.5");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ZoomTwoPages"]').first().click();
  await expect(page.locator(VIEW)).toHaveAttribute("data-grid-cols", "2");
  const pageZeroBox = await stableBox(page.locator(`${VIEW} .wo-typo-page`).nth(0));
  const pageOneBox = await stableBox(page.locator(`${VIEW} .wo-typo-page`).nth(1));
  expect(pageOneBox.x).toBeGreaterThan(pageZeroBox.x + pageZeroBox.width * 0.8);
  expect(Math.abs(pageOneBox.y - pageZeroBox.y)).toBeLessThan(4);
});

test("全屏阅读模式与沉浸写作模式进出闭环且不污染源文档纸张宽度", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>沉浸阅读与写作视图切换测试</p>");
  await openRibbonTab(page, "视图");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="RB_FullScreenModeOnMenu"]').first().click();
  await expect(page.locator("#wo-fullscreen-exit-btn")).toBeVisible();
  await page.locator("#wo-fullscreen-exit-btn").click();
  await expect(page.locator("#wo-fullscreen-exit-btn")).toHaveCount(0);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_kcomposeassist_ctview"]').first().click();
  await expect(page.locator("#wo-compose-assist-bar")).toBeVisible();
  await page.locator("#wo-compose-assist-bar button").last().click();
  await expect(page.locator("#wo-compose-assist-bar")).toHaveCount(0);
  const inlineMaxWidth = await page.locator(SOURCE).evaluate((el) => el.style.maxWidth);
  expect(inlineMaxWidth).not.toBe("680px");
});

test("段内插入表格切分至顶层块级节点，屏幕截图按钮可用", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>前半段文字后半段文字</p>");
  await page.evaluate(() => {
    const para = document.querySelector("#wo-writer-active-page p");
    const textNode = para?.firstChild;
    if (!textNode) return;
    const range = document.createRange();
    range.setStart(textNode, 5);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await openRibbonTab(page, "插入");
  const screenGrabBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertScreenGrab_MAC"]').first();
  if ((await screenGrabBtn.count()) > 0) {
    await expect(screenGrabBtn).toBeEnabled();
  }
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="Table"]').first().click();
  await page.locator(".wo-table-grid-cell").nth(12).click();
  await expect(page.locator(`${SOURCE} > table`)).toHaveCount(1);
  await expect(page.locator(`${SOURCE} p table`)).toHaveCount(0);
});
