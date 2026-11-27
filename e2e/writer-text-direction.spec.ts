import { expect, test, type Page } from "@playwright/test";

/** 文字方向主按钮与「文字方向选项」对话框测试（docs/writer-provenance.json 的 TextDirectionOptions 条目）。 */

async function clickTab(page: Page, label: string): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf(label)).click();
}

async function openTextDirectionOptions(page: Page, tabLabel: string, ctrlId: string, itemRegex: RegExp): Promise<void> {
  await clickTab(page, tabLabel);
  await page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemRegex }).first().click();
}

test("页面布局 → 文字方向选项：6 种方向、页面视图原生竖排渲染并双击恢复水平", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector('.wo-typo-pageview[data-ready="1"]');

  await openTextDirectionOptions(page, "页面布局", "m_TextDirection", /^文字方向选项$/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('[data-object-name="TextDirectionDlg"]')).toBeVisible();
  for (const objName of ["rcHorizontal", "rcVerticalRight", "rcVerticalLeft", "rcRight", "rcLeft", "rcHorizontalRotated"]) {
    await expect(dialog.locator(`[data-object-name="${objName}"]`)).toBeVisible();
  }
  await expect(dialog.locator('[data-object-name="igPreview"]')).toBeVisible();

  await dialog.locator('[data-object-name="rcVerticalRight"]').click();
  await expect(dialog.locator('[data-object-name="igPreview"] > div')).toHaveCSS("writing-mode", "vertical-rl");
  await dialog.getByRole("button", { name: "确定" }).click();

  await expect(page.locator(".wo-typo-pageview")).toHaveCount(1);
  await expect(page.locator('.wo-typo-page[data-writing-direction="verticalRl"]')).toBeVisible();
  await expect(page.locator(".wo-typo-glyph.is-vertical").first()).toBeVisible();

  await openTextDirectionOptions(page, "页面布局", "m_TextDirection", /^文字方向选项$/);
  await dialog.locator('[data-object-name="rcHorizontal"]').dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".wo-typo-glyph.is-vertical")).toHaveCount(0);
});

test("表格工具 → 文字方向选项：仅修改选中单元格方向，及英文界面切换", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  const firstCell = page.locator("#wo-writer-active-page td").first();
  await firstCell.click();
  await openTextDirectionOptions(page, "表格工具", "m_TableTextDirection", /^文字方向选项$/);

  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('select[name="cbxRange"]')).toHaveValue("selectedCells");
  await dialog.locator('[data-object-name="rcRight"]').click();
  await dialog.getByRole("button", { name: "确定" }).click();

  await expect(firstCell).toHaveCSS("writing-mode", "vertical-rl");
  await expect(firstCell).toHaveCSS("text-orientation", "sideways");
  await expect(page.locator("#wo-writer-active-page")).toHaveCSS("writing-mode", "horizontal-tb");

  await page.locator('select[data-wo-lang-switcher="1"]').selectOption("en-US");
  await firstCell.click();
  await openTextDirectionOptions(page, "Table Tools", "m_TableTextDirection", /Text Direction Options/i);
  await expect(dialog).toContainText("Orientation");
  await expect(dialog).toContainText("Rotate All Text 90°");
  await expect(dialog.locator('select[name="cbxRange"] option', { hasText: "Selected cells" })).toHaveCount(1);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});
