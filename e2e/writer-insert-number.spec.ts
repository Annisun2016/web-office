import { expect, test, type Page } from "@playwright/test";

/** 插入 → 符号 → 数字：对话框按依据复刻（docs/writer-provenance.json 的 InsertNumber 条目）。 */

async function openInsertNumberDialog(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("插入")).click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_Symbols"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^数字$/ }).click();
  await expect(page.locator("#wo-writer-form-dialog")).toContainText("数字类型(T):");
}

test("插入数字：中文大写数字2写为“壹”类，结果带域代码", async ({ page }) => {
  await openInsertNumberDialog(page);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('select[name="lwNumType"] option')).toHaveCount(14);
  await dialog.locator('input[name="edtNum"]').fill("123");
  await dialog.locator('select[name="lwNumType"]').selectOption("CHINESENUM3");
  await dialog.getByRole("button", { name: "确定" }).click();
  const inserted = page.locator("#wo-writer-active-page [data-wo-field-code]");
  await expect(inserted).toHaveText("壹佰贰拾叁");
  await expect(inserted).toHaveAttribute("data-wo-field-code", "= 123 \\* CHINESENUM3");
});

test("插入数字：超出范围时提示并保留对话框", async ({ page }) => {
  await openInsertNumberDialog(page);
  const dialog = page.locator("#wo-writer-form-dialog");
  await dialog.locator('input[name="edtNum"]').fill("11");
  await dialog.locator('select[name="lwNumType"]').selectOption("GB3");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-native-modal")).toContainText("数字必须介于1和10之间。");
  await expect(dialog).toBeVisible();
});
