import { expect, test, type Page } from "@playwright/test";

/** 插入 → 页码：「插入页码」对话框与删除页码（docs/writer-provenance.json 的 InsertPageNumInInsertTab 条目）。 */

async function openPageNumberMenu(page: Page): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("插入")).click();
  const menuButton = page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_InsertPageNumbers"]').first();
  const arrowZone = menuButton.locator(".ribbon-split-arrow-zone");
  if ((await arrowZone.count()) > 0) await arrowZone.first().click();
  else await menuButton.click();
}

async function openInsertPageNumberDialog(page: Page, isPageView = false): Promise<void> {
  if (isPageView) await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(isPageView ? '.wo-typo-pageview[data-ready="1"]' : "#wo-writer-active-page");
  await openPageNumberMenu(page);
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^(插入页码|页码)/ }).first().click();
  await expect(page.locator("#wo-writer-form-dialog")).toContainText("插入页码");
}

async function firstPageText(page: Page): Promise<string> {
  return (await page.locator(".wo-typo-pageview .wo-typo-page").first().textContent()) ?? "";
}

test("插入页码：17 种样式、10 个位置，起始页码按所选样式显示", async ({ page }) => {
  await openInsertPageNumberDialog(page);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('select[name="cbxStyle"] option')).toHaveCount(17);
  await expect(dialog.locator('select[name="cbxPosition"] option')).toHaveCount(10);
  await expect(dialog.locator('[data-object-name="rbtnFromCurPage"]')).toBeDisabled();
  await dialog.locator('select[name="cbxStyle"]').selectOption({ label: "一,二,三..." });
  await dialog.locator('select[name="cbxPosition"]').selectOption({ label: "右下对齐" });
  await dialog.locator('[data-object-name="rbtnRestart"]').check();
  await dialog.locator('input[name="spinBoxStart"]').fill("12");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(dialog).toHaveCount(0);
  const frame = page.locator(".wo-hf-page-number").first();
  await expect(frame).toHaveText("十二");
  await expect(frame).toHaveCSS("text-align", "right");
  await expect(page.locator("#wo-seek-footer-band")).toHaveText("");
});

test("插入页码（页面视图）：起始页码超出范围时提示并保留对话框；删除页码后页码消失", async ({ page }) => {
  await openInsertPageNumberDialog(page, true);
  const dialog = page.locator("#wo-writer-form-dialog");
  await dialog.locator('[data-object-name="rbtnRestart"]').check();
  await dialog.locator('input[name="spinBoxStart"]').fill("40000");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-native-modal")).toContainText("度量值必须介于 0 和 32767 之间。");
  await expect(dialog).toBeVisible();
  await page.locator("#wo-native-modal").getByRole("button").first().click();
  await dialog.locator('select[name="cbxStyle"]').selectOption({ label: "-1-,-2-,-3-..." });
  await dialog.locator('input[name="spinBoxStart"]').fill("7");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect.poll(() => firstPageText(page)).toContain("-7-");
  await openPageNumberMenu(page);
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^删除页码/ }).first().click();
  await expect.poll(() => firstPageText(page)).not.toContain("-7-");
});
