import { expect, test, type Page } from "@playwright/test";

/** 功能区修复：标尺、页面边框、大纲视图、修订空操作提示、占位命令的提示文字。 */

async function openWeb(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await page.waitForTimeout(300);
}

async function clickCtrl(page: Page, id: string): Promise<void> {
  await page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${id}"]`).first().click();
  await page.waitForTimeout(150);
}

async function openTab(page: Page, name: string): Promise<void> {
  const tabs = await page.$$eval(".ribbon-tab-btn", (els) => els.map((tabEl) => tabEl.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(tabs.indexOf(name)).click();
  await page.waitForTimeout(100);
}

test("视图 → 标尺：切换显示，且在标尺重建后保持", async ({ page }) => {
  await openWeb(page);
  await openTab(page, "视图");
  const ruler = page.locator("#wo-writer-ruler");
  await expect(ruler).toBeVisible();
  await clickCtrl(page, "ViewRulerWord");
  await expect(ruler).toBeHidden();
  // 输入文字会触发标尺重建，标尺应保持隐藏。
  await page.locator("#wo-writer-active-page p").first().click();
  await page.keyboard.type("x");
  await expect(page.locator("#wo-writer-ruler")).toBeHidden();
  await openTab(page, "视图");
  await clickCtrl(page, "ViewRulerWord");
  await expect(page.locator("#wo-writer-ruler")).toBeVisible();
});

test("页面布局 → 页面边框：页面出现边框", async ({ page }) => {
  await openWeb(page);
  await openTab(page, "页面布局");
  const sheet = page.locator("#wo-writer-active-page");
  await expect(sheet).toHaveCSS("border-top-style", "none");
  await clickCtrl(page, "m_PageBorder");
  const dialog = page.locator("#wo-borders-shading-dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-object-name="list_line_page"]').selectOption("double");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(sheet).toHaveCSS("border-top-style", "double");
});

test("视图 → 大纲：只显示标题段落", async ({ page }) => {
  await openWeb(page);
  await openTab(page, "视图");
  const bodyParagraph = page.locator("#wo-writer-active-page > p").first();
  await expect(bodyParagraph).toBeVisible();
  await clickCtrl(page, "OutLine");
  await expect(bodyParagraph).toBeHidden();
  await expect(page.locator("#wo-writer-active-page > h1").first()).toBeVisible();
  await clickCtrl(page, "OutLine");
  await expect(bodyParagraph).toBeVisible();
});

test("没有修订时，接受、上一条按钮给出提示而不是静默", async ({ page }) => {
  await openWeb(page);
  await openTab(page, "审阅");
  await clickCtrl(page, "sp_AcceptChange");
  await expect(page.locator(".wo-toast-banner")).toContainText("文档中没有修订");
});

test("不需要的硬件驱动与插件加载项控件已直接移除而非置灰", async ({ page }) => {
  await openWeb(page);
  await openTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_rInsertPicture"] .ribbon-split-arrow-zone').first().click();
  await expect(page.locator('.wo-popup-menu [data-wo-sub-id="InsertPictureFromScanInInsertTab"]')).toHaveCount(0);
  await expect(page.locator('.wo-popup-menu [data-wo-sub-id="ImportFromDevice"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openTab(page, "工具");
  await expect(page.locator('.ribbon-groups-band [data-wo-ctrl-id="RB_TemplateAddIns"]')).toHaveCount(0);
  await expect(page.locator('.ribbon-groups-band [data-wo-ctrl-id="RB_JSAddIns"]')).toHaveCount(0);
  await expect(page.locator(".ribbon-groups-band .is-unavailable")).toHaveCount(0);
});

test("插入 → 文档：打开文件选择框，选择 .docx 文件", async ({ page }) => {
  await openWeb(page);
  await openTab(page, "插入");
  const chooser = page.waitForEvent("filechooser");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertDocument"]').click();
  const fc = await chooser;
  expect(fc.isMultiple()).toBe(false);
  await fc.setFiles([]);
});
