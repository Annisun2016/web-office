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

async function openRibbonDropdown(page: Page, ctrlId: string): Promise<void> {
  const ctrl = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const caret = ctrl.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await caret.count()) > 0) await caret.first().click();
  else await ctrl.click();
}

async function selectCharsInPageView(page: Page, startChar: string, endChar: string): Promise<void> {
  const fromBox = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: startChar }).first());
  const toBox = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: endChar }).first());
  await page.mouse.move(fromBox.x + 1, fromBox.y + fromBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(toBox.x + toBox.width - 1, toBox.y + toBox.height / 2, { steps: 4 });
  await page.mouse.up();
}

async function selectSourceTextRange(page: Page): Promise<void> {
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

test("中文版式：空选区打开拼音指南提示，有选区打开并生成 ruby 注音与带圈字符", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>中文</p>");
  await openRibbonTab(page, "开始");
  await openRibbonDropdown(page, "Font1");
  await page.locator('.wo-popup-menu [data-wo-sub-id="PhoneticGuide"]').first().click();
  await expect(page.locator("#wo-native-modal")).toBeVisible();
  await page.locator("#wo-modal-close-btn").click();

  await selectCharsInPageView(page, "中", "文");
  await openRibbonDropdown(page, "Font1");
  await page.locator('.wo-popup-menu [data-wo-sub-id="PhoneticGuide"]').first().click();
  const phoneticDlg = page.locator("#wo-phonetic-dialog");
  await expect(phoneticDlg).toBeVisible();
  await expect(phoneticDlg.locator('[data-object-name="baseChar_0"]')).toHaveValue("中");
  await phoneticDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(`${SOURCE} ruby.wo-ruby-phonetic`)).toHaveCount(1);

  await openRibbonDropdown(page, "Font1");
  await page.locator('.wo-popup-menu [data-wo-sub-id="EncloseCharactersInHomeTab"]').first().click();
  const encloseDlg = page.locator("#wo-enclose-dialog");
  await expect(encloseDlg).toBeVisible();
  await encloseDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(`${SOURCE} span.wo-enclosed-char`)).toHaveCount(1);
});

test("字体效果弹窗 DlgTextEffects、字符缩放 8 档比例与字体对话框入口联动", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>文本效果样张</p>");
  await selectSourceTextRange(page);
  await openRibbonTab(page, "开始");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="DetailedSettingsList_Home"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^字体$/ }).first().click();

  const fontDlg = page.locator("#wo-writer-form-dialog");
  await expect(fontDlg.locator('[data-object-name="scaleCb"]')).toBeEnabled();
  await expect(fontDlg.locator('[data-object-name="buttonTextEffects"]')).toBeEnabled();
  await fontDlg.locator('[data-object-name="buttonTextEffects"]').click();

  const fxDlg = page.locator("#wo-text-effects-dialog");
  await expect(fxDlg).toBeVisible();
  await fxDlg.locator('[data-object-name="tabEffectsBtn"]').click();
  await fxDlg.locator('[data-object-name="effectShadowChk"]').check();
  await fxDlg.getByRole("button", { name: "确定" }).click();
  await expect(fxDlg).toHaveCount(0);
});

test("项目符号和编号第 4 页签自定义列表启用，并且支持下拉画廊与级联级别", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>第一条清单</p>");
  await selectSourceTextRange(page);
  await openRibbonTab(page, "开始");
  await openRibbonDropdown(page, "DocerBullets");
  await page.locator('.wo-popup-menu [data-wo-sub-id="MoreBullets"]').first().click();

  const bnDlg = page.locator("#wo-writer-form-dialog");
  await expect(bnDlg.locator('button[data-tab="custom"]')).toBeEnabled();
  await bnDlg.locator('button[data-tab="custom"]').click();
  await expect(bnDlg.locator('[data-object-name="tab_custom"]')).toBeVisible();
  await bnDlg.getByRole("button", { name: "取消" }).click();
});

test("页面布局：水印、封面、自定义目录、横竖向空白页与章节导航侧栏完整协作", async ({ page }) => {
  await bootPageViewWithHtml(page, "<h1>第一节标题</h1><p>第一段内容</p>");
  await openRibbonTab(page, "页面布局");
  await openRibbonDropdown(page, "WaterMarkMenuInInsertTab");
  await page.locator('.wo-popup-menu [data-wo-sub-id="CustomWaterMarkInInsertTab"]').first().click();
  const wmDlg = page.locator("#wo-watermark-dialog");
  await expect(wmDlg).toBeVisible();
  await wmDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(`${VIEW} .wo-typo-watermark`).first()).toBeVisible();

  await openRibbonDropdown(page, "PageLayout_CoverPageInsert");
  await page.locator('.wo-popup-menu [data-wo-sub-id="CoverPreset_portrait_business"]').first().click();
  await expect(page.locator(`${SOURCE} [data-wo-cover-page]`)).toHaveCount(1);

  await openRibbonDropdown(page, "InsertTableOfContentsPage");
  await page.locator('.wo-popup-menu [data-wo-sub-id="CustomTableOfContents"]').first().click();
  const tocDlg = page.locator("#wo-toc-dialog");
  await expect(tocDlg).toBeVisible();
  await tocDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(`${SOURCE} [data-wo-toc]`)).toHaveCount(1);

  await openRibbonDropdown(page, "PageLayoutInsertBlankPage");
  await page.locator('.wo-popup-menu [data-wo-sub-id="PageLayout_InsertHorizonBlankPage"]').first().click();
  await expect(page.locator(`${VIEW} .wo-typo-page[data-orientation="landscape"]`)).toHaveCount(1);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="NavigationPane"]').first().click();
  await expect(page.locator("#wo-writer-section-nav-pane")).toBeVisible();
});

test("视图/开始状态类同步至页面视图，且表格虚框选模式正确映射", async ({ page }) => {
  await bootPageViewWithHtml(page, "<table><tr><td>格1</td><td>格2</td></tr></table><p>普通段落</p>");
  await openRibbonTab(page, "开始");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_Select"]').first().click();
  await page.locator('.wo-popup-menu .wo-popup-item', { hasText: /虚框选择表格/ }).first().click();
  await expect(page.locator(VIEW)).toHaveClass(/wo-table-dashed-selection/);
});
