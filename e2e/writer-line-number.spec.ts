import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 页面布局 → 行号（docs/writer-provenance.json 的 m_LineNumber、SetLineNumbering 条目）。 */

const VIEW = ".wo-typo-pageview";

async function openPageViewWithText(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<p>第一段</p><p>第二段</p><p></p><p>第四段</p><p>第五段</p>";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pickLineNumberItem(page: Page, itemText: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("页面布局")).click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_LineNumber"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemText }).first().click();
}

async function visibleLineNumbers(page: Page): Promise<string[]> {
  return page.$$eval(`${VIEW} .wo-typo-page .wo-typo-line-number`, (els) => els.map((el) => el.textContent ?? ""));
}

test("行号：连续编号在页面视图逐行显示，选择“无”后消失", async ({ page }) => {
  await openPageViewWithText(page);
  await pickLineNumberItem(page, /^连续$/);
  await expect.poll(() => visibleLineNumbers(page)).toEqual(["1", "2", "3", "4", "5"]);
  await pickLineNumberItem(page, /^空行不显示行号$/);
  await expect.poll(() => visibleLineNumbers(page)).toEqual(["1", "2", "3", "4"]);
  await pickLineNumberItem(page, /^无$/);
  await expect.poll(() => visibleLineNumbers(page)).toEqual([]);
});

test("行号：禁止用于当前段落后该段不编号也不计数", async ({ page }) => {
  await openPageViewWithText(page);
  await pickLineNumberItem(page, /^连续$/);
  await expect.poll(() => visibleLineNumbers(page)).toEqual(["1", "2", "3", "4", "5"]);
  const glyphBox = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "二" }));
  await page.mouse.click(glyphBox.x + 1, glyphBox.y + glyphBox.height / 2);
  await pickLineNumberItem(page, /^禁止用于当前段落$/);
  await expect(page.locator("#wo-writer-active-page p").nth(1)).toHaveAttribute("data-wo-line-num-suppress", "1");
  await expect.poll(() => visibleLineNumbers(page)).toEqual(["1", "2", "3", "4"]);
});

test("行编号选项：起始编号与行号间隔，超出范围时提示", async ({ page }) => {
  await openPageViewWithText(page);
  await pickLineNumberItem(page, /^行编号选项/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog).toContainText("添加行号(L)");
  await dialog.locator('[data-object-name="checkBox_setLineNum"]').check();
  await dialog.locator('input[name="spinBox_step"]').fill("200");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-native-modal")).toContainText("数字必须介于1和100之间。");
  await page.locator("#wo-native-modal").getByRole("button").first().click();
  await dialog.locator('input[name="spinBox_start"]').fill("10");
  await dialog.locator('input[name="spinBox_step"]').fill("2");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect.poll(() => visibleLineNumbers(page)).toEqual(["10", "12", "14"]);
});
