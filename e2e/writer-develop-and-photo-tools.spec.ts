import { expect, test, type Page } from "@playwright/test";

/** 开发工具（CT_DevelopTools）、图片本地工具箱、二维码/条形码、拼写语言与页面视图切换端到端测试。 */

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

test("开发工具：打开开发工具、插入内容控件与表单控件、设置控件属性、XML 映射与关闭", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await clickTab(page, "工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CT_DevelopCommand"]').first().click();
  await clickTab(page, "开发工具");

  await page.locator("#wo-writer-active-page p").first().click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ContentControlRichText"]').first().click();
  await expect(page.locator('#wo-writer-active-page [data-wo-cc="richText"]')).toHaveCount(1);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ControlProperties"]').first().click();
  const propDlg = page.locator("#wo-cc-properties-dialog");
  await propDlg.locator('input[name="leTitle"]').fill("客户名称");
  await propDlg.locator('input[name="cbContentsLocked"]').check();
  await propDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator('#wo-writer-active-page [data-wo-cc="richText"]')).toHaveAttribute("data-wo-cc-title", "客户名称");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="JDE_CommandButton"]').first().click();
  await expect(page.locator('#wo-writer-active-page [data-wo-jde="button"]')).toHaveCount(1);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ToggleXmlMappingPane"]').first().click();
  await expect(page.locator("#wo-writer-xml-mapping-pane")).toBeVisible();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="IDEExit"]').first().click();
  const tabsAfter = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  expect(tabsAfter).not.toContain("开发工具");
});

async function bootWebModeWithPrintSpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.setItem("wo.writer.viewMode", "web");
    (window as unknown as { __picPrints?: number }).__picPrints = 0;
    window.print = (): void => {
      (window as unknown as { __picPrints: number }).__picPrints += 1;
    };
  });
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
}

test("本地图片工具箱、二维码插入、专注写作与页面视图切换", async ({ page }) => {
  await bootWebModeWithPrintSpy(page);

  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="RB_MoreComplexObj"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^二维码$/ }).first().click();
  await page.locator('#wo-barcode-config-dialog [data-role="confirm"]').click();
  await expect(page.locator("#wo-writer-active-page [data-wo-qrcode]")).toHaveCount(1);

  await page.evaluate(() => {
    const activePage = document.getElementById("wo-writer-active-page");
    if (activePage) activePage.innerHTML = `<p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" style="width:160px;height:100px;"></p>`;
  });
  const img = page.locator("#wo-writer-active-page img").first();
  await img.click();
  await clickTab(page, "图片工具");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_photobatchcompress"]').first().click();
  await expect(img).toHaveAttribute("data-wo-compressed", "1");

  await img.click();
  await clickTab(page, "图片工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_photoeditapp_menu"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^水印$/ }).first().click();
  await page.locator("#wo-photo-watermark-dialog").getByRole("button", { name: "确定" }).click();
  await expect(img).toHaveAttribute("data-wo-watermarked", "1");

  await img.click();
  await clickTab(page, "图片工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_photoconvert_menu"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().evaluate((node) => (node as HTMLElement).click());
  await page.locator('.wo-popup-menu [data-wo-sub-id="app_photo2pdf"]').click();
  await expect(page.locator(".wo-toast-banner")).toContainText("PDF");

  await img.click();
  await clickTab(page, "图片工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_photoprintapp"]').first().click();
  expect(await page.evaluate(() => (window as unknown as { __picPrints: number }).__picPrints)).toBe(1);

  await clickTab(page, "视图");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_kcomposeassist_ctview"]').first().click();
  await expect(page.locator("#wo-writer-active-page")).toHaveClass(/wo-focus-compose-mode/);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="RB_ViewPrintLayoutView"]').first().click();
  await expect(page.locator(".wo-typo-pageview")).toBeVisible();
});
