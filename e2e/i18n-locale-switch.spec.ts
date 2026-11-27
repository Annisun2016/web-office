import { expect, test } from "@playwright/test";

/** 国际化（i18n）切换测试：顶栏切换 zh-CN / en-US 实时重绘全组件界面且保留用户正文编辑内容。 */

test("顶栏语言切换器支持简体中文与英文实时互切，保留文档内容并覆盖四大组件与对话框", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await expect(page.locator(".ribbon-file-menu-btn")).toHaveText("文件 ▾");
  await expect(page.locator(".ribbon-tab-btn").first()).toHaveText("开始");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (el) {
      el.innerHTML = "<p>用户保留正文内容_12345</p>";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });

  const switcher = page.locator('select[data-wo-lang-switcher="1"]');
  await switcher.selectOption("en-US");

  await expect(page.locator(".ribbon-file-menu-btn")).toHaveText("File ▾");
  await expect(page.locator(".ribbon-tab-btn").first()).toHaveText("Home");
  await expect(page.locator("#wo-writer-active-page")).toContainText("用户保留正文内容_12345");
  await expect(page.locator('.wo-statusbar-view-btn[data-wo-view-mode="page"]')).toHaveText("Print Layout");

  const tabTitles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(tabTitles.indexOf("Insert")).click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_Symbols"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^Number$/i }).first().click();

  const numDlg = page.locator("#wo-writer-form-dialog");
  await expect(numDlg).toBeVisible();
  await expect(numDlg.getByRole("button", { name: "OK" })).toBeVisible();
  await expect(numDlg.getByRole("button", { name: "Cancel" })).toBeVisible();
  await numDlg.getByRole("button", { name: "Cancel" }).click();

  await page.locator(".shell-doc-tab", { hasText: "Spreadsheets" }).click();
  await expect(page.locator(".ribbon-tab-btn").first()).toHaveText("Home");

  await page.locator(".shell-doc-tab", { hasText: "Presentation" }).click();
  await expect(page.locator(".ribbon-tab-btn").first()).toHaveText("Home");

  await page.locator(".shell-doc-tab", { hasText: "PDF" }).click();
  await expect(page.locator(".pdf-reader-toolbar, .wo-workspace-main")).toBeVisible();

  await page.locator('select[data-wo-lang-switcher="1"]').selectOption("zh-CN");
  await expect(page.locator(".ribbon-file-menu-btn")).toHaveText("文件 ▾");
});
