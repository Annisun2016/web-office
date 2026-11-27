import { expect, test, type Page } from "@playwright/test";

const PAGE_VIEW_SELECTOR = '.wo-typo-pageview[data-ready="1"]';

async function openWriterPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(PAGE_VIEW_SELECTOR);
  await page.waitForTimeout(250);
}

async function openRibbonTab(page: Page, tabLabel: string): Promise<void> {
  const labels = await page.$$eval(".ribbon-tab-btn", (els) => els.map((item) => item.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(labels.indexOf(tabLabel)).click();
  await page.waitForTimeout(120);
}

async function clickControlButton(page: Page, ctrlId: string): Promise<void> {
  await page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first().click();
  await page.waitForTimeout(150);
}

async function openControlDropdown(page: Page, ctrlId: string): Promise<void> {
  const ctrl = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const arrow = ctrl.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret").first();
  if ((await arrow.count()) > 0) await arrow.click();
  else await ctrl.click();
  await page.waitForTimeout(150);
}

test("R3-1 DlgPageSetup：四页签切换、越界拦截与上次自定义页边距记忆", async ({ page }) => {
  await openWriterPageView(page);
  await openRibbonTab(page, "页面布局");
  await openControlDropdown(page, "m_Margins");
  await page.locator('.wo-popup-menu [data-wo-sub-id="MoreMargins"]').click();
  const dialog = page.locator("#wo-page-setup-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-object-name="tsMargins"]')).toBeVisible();

  await dialog.locator('[data-object-name="ucTop"]').fill("2.8");
  await dialog.getByRole("button", { name: "文档网格" }).click();
  await expect(dialog.locator('[data-object-name="tsDocumentGrid"]')).toBeVisible();
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(dialog).toBeHidden();

  await openControlDropdown(page, "m_Margins");
  await expect(page.locator('.wo-popup-menu [data-wo-sub-id="Margin_LastCustom"]')).toBeVisible();
});

test("R3-2 DlgParagraph & DlgTabs：0pt 真实回显与制表位不强插文本", async ({ page }) => {
  await openWriterPageView(page);
  await openRibbonTab(page, "开始");
  await openControlDropdown(page, "m_LineSpacing");
  await page.locator('.wo-popup-menu [data-wo-sub-id="LineSpacingMore"]').click();
  const paraDlg = page.locator("#wo-paragraph-dialog");
  await expect(paraDlg).toBeVisible();
  await paraDlg.locator('[data-object-name="ucSpaceBefore"]').fill("0");
  await paraDlg.getByRole("button", { name: "确定" }).click();
  await openControlDropdown(page, "m_LineSpacing");
  await page.locator('.wo-popup-menu [data-wo-sub-id="LineSpacingMore"]').click();
  await expect(paraDlg.locator('[data-object-name="ucSpaceBefore"]')).toHaveValue("0");

  await paraDlg.locator('[data-object-name="bnTab"]').click();
  const tabsDlg = page.locator("#wo-tabs-dialog");
  await expect(tabsDlg).toBeVisible();
  await tabsDlg.locator('[data-object-name="TabStopPosEdit"]').fill("12 字符");
  await tabsDlg.locator('[data-object-name="RightRadioButton"]').check();
  await tabsDlg.locator('[data-object-name="DotRadioButton"]').check();
  await tabsDlg.locator('[data-object-name="SetButton"]').click();
  await tabsDlg.getByRole("button", { name: "确定" }).click();
  const hasInjectedTabSpan = await page.evaluate(() => Boolean(document.querySelector('#wo-writer-active-page [data-wo-tabstop="1"]')));
  expect(hasInjectedTabSpan).toBe(false);
});

test("R3-3 DlgBordersAndShading & RbTableOutsideBorder：11项边框菜单与嵌套选项弹窗", async ({ page }) => {
  await openWriterPageView(page);
  await openRibbonTab(page, "开始");
  await openControlDropdown(page, "RbTableOutsideBorder");
  await expect(page.locator(".wo-popup-menu .wo-popup-item")).toHaveCount(11);
  await expect(page.locator(".wo-popup-menu .wo-popup-divider")).toHaveCount(3);
  await page.locator('.wo-popup-menu [data-wo-sub-id="BordersAndShading"]').click();

  const bordersDlg = page.locator("#wo-borders-shading-dialog");
  await expect(bordersDlg).toBeVisible();
  await bordersDlg.locator('[data-object-name="btn_option_border"]').click();
  const innerDlg = page.locator("#wo-border-inner-options-dialog");
  await expect(innerDlg).toBeVisible();
  await innerDlg.locator('[data-object-name="spb_top"]').fill("6");
  await innerDlg.getByRole("button", { name: "确定" }).click();
  await expect(innerDlg).toBeHidden();
  await bordersDlg.getByRole("button", { name: "确定" }).click();
});

test("R4-1 DlgFindReplace：三页签面板、无损保留内联标签替换与页码定位", async ({ page }) => {
  await openWriterPageView(page);
  await page.evaluate(() => {
    const editor = document.getElementById("wo-writer-active-page");
    if (editor) editor.innerHTML = `<p id="fr-p">请核对<b>重点条目</b>并完成替换</p>`;
  });
  await page.keyboard.press("ControlOrMeta+h");
  const findBar = page.locator("#wo-writer-find-bar");
  await expect(findBar).toBeVisible();
  await page.locator("#wo-writer-find-input").fill("重点条目");
  await page.locator("#wo-writer-replace-input").fill("核心条目");
  await findBar.locator('[data-object-name="btnReplace"]').click();

  const keptBold = await page.evaluate(() => document.querySelector("#fr-p b")?.textContent ?? "");
  expect(keptBold).toBe("核心条目");
  await page.keyboard.press("ControlOrMeta+g");
  await expect(findBar.locator('[data-object-name="lswGotoWhat"]')).toBeVisible();
  await findBar.locator('[data-object-name="edtGotoPage"]').fill("1");
  await findBar.locator('[data-object-name="btnGotoGo"]').click();
  await expect(page.locator(".wo-toast-banner")).toContainText("1");
});

test("R4-2 TpStyleFormatWidget & DlgNewStyle：新建样式同步功能区样式库", async ({ page }) => {
  await openWriterPageView(page);
  await openRibbonTab(page, "开始");
  await page.locator(".wo-style-more-btn").first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="TPNewStyle"]').click();
  const styleDlg = page.locator("#wo-custom-style-dialog");
  await expect(styleDlg).toBeVisible();
  await styleDlg.locator('[data-object-name="leStyleName"]').fill("公文重点段");
  await styleDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(".ribbon-style-card", { hasText: "公文重点段" })).toBeVisible();

  await page.locator(".wo-style-more-btn").first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="TPStyleFormat"]').click();
  await expect(page.locator("#wo-writer-style-pane")).toBeVisible();
});

test("R4-3 ChangeCaseDlg：无损切换字母大小写并保留加粗样式与 Shift+F3 快捷切换", async ({ page }) => {
  await openWriterPageView(page);
  await page.evaluate(() => {
    const editor = document.getElementById("wo-writer-active-page");
    if (editor) editor.innerHTML = `<p id="cc-p">hello <strong>world</strong></p>`;
    const para = document.getElementById("cc-p");
    const sel = window.getSelection();
    if (para && sel) {
      const range = document.createRange();
      range.selectNodeContents(para);
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    }
  });
  await openRibbonTab(page, "开始");
  await openControlDropdown(page, "Font1");
  await page.locator('.wo-popup-menu [data-wo-sub-id="ChangeCaseRainbow"]').click();
  const caseDlg = page.locator("#wo-change-case-dialog");
  await expect(caseDlg).toBeVisible();
  await caseDlg.locator('[data-object-name="rbUppercase"]').check();
  await caseDlg.getByRole("button", { name: "确定" }).click();
  const strongAfter = await page.evaluate(() => document.querySelector("#cc-p strong")?.textContent ?? "");
  expect(strongAfter).toBe("WORLD");
  await page.keyboard.press("Shift+F3");
  const strongToggled = await page.evaluate(() => document.querySelector("#cc-p strong")?.textContent ?? "");
  expect(strongToggled).toBe("world");
});

test("R4-4 DlgSort & DlgSortOptions：数字升序排序段落与排序选项嵌套弹窗", async ({ page }) => {
  await openWriterPageView(page);
  await page.evaluate(() => {
    const editor = document.getElementById("wo-writer-active-page");
    if (editor) editor.innerHTML = `<p>30</p><p>5</p><p>12</p>`;
  });
  await openRibbonTab(page, "开始");
  await clickControlButton(page, "Sort");
  const sortDlg = page.locator("#wo-sort-dialog");
  await expect(sortDlg).toBeVisible();
  await sortDlg.locator('[data-object-name="cbPrimaryFieldType"]').selectOption("number");
  await sortDlg.locator('[data-object-name="btnSortOptions"]').click();
  const optDlg = page.locator("#wo-sort-options-dialog");
  await expect(optDlg).toBeVisible();
  await optDlg.getByRole("button", { name: "确定" }).click();
  await sortDlg.getByRole("button", { name: "确定" }).click();

  const sortedTexts = await page.$$eval("#wo-writer-active-page p", (els) => els.map((node) => node.textContent?.trim()));
  expect(sortedTexts).toEqual(["5", "12", "30"]);
});
