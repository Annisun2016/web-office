import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 页面布局 → 分栏（docs/writer-provenance.json 的 m_ColumnsPalette、ColumnsMore 条目）。 */

const VIEW = ".wo-typo-pageview";

async function openPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = '<p>左栏第一段</p><div contenteditable="false" data-wo-page-break="column">分栏符</div><p>右栏第一段</p>';
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pickColumnsItem(page: Page, itemText: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("页面布局")).click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_ColumnsPalette"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemText }).first().click();
}

async function glyphLeft(page: Page, text: string): Promise<number> {
  const box = await page.locator(`${VIEW} .wo-typo-page .wo-typo-glyph`, { hasText: text }).first().boundingBox();
  return box ? box.x : -1;
}

test("两栏：分栏符把后文换到右栏，仍在第 1 页", async ({ page }) => {
  await openPageView(page);
  await expect(page.locator(`${VIEW} .wo-typo-page`)).toHaveCount(2);
  await pickColumnsItem(page, /^两栏$/);
  await expect(page.locator(`${VIEW} .wo-typo-page`)).toHaveCount(1);
  await expect.poll(async () => (await glyphLeft(page, "右")) - (await glyphLeft(page, "左"))).toBeGreaterThan(200);
  const box = await stableBox(page.locator(`${VIEW} .wo-typo-page .wo-typo-glyph`, { hasText: "右" }));
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
  await page.keyboard.type("甲");
  await expect(page.locator("#wo-writer-active-page p").nth(1)).toHaveText("甲右栏第一段");  await pickColumnsItem(page, /^一栏$/);
  await expect(page.locator(`${VIEW} .wo-typo-page`)).toHaveCount(2);
});

test("更多分栏：偏左并加分隔线，栏过窄时提示", async ({ page }) => {
  await openPageView(page);
  await pickColumnsItem(page, /^更多分栏/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog).toContainText("栏数(N):");
  await dialog.locator('[data-object-name="rcLeft"]').click();
  await dialog.locator('[data-object-name="cbLinebetween"]').check();
  await expect(dialog.locator('[data-object-name="cbEqualwidth"]')).not.toBeChecked();
  await dialog.locator('input[name="colWidth0"]').fill("1");
  await dialog.locator('input[name="colWidth0"]').dispatchEvent("change");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-native-modal")).toContainText("栏宽不能小于 2 字符。");
  await page.locator("#wo-native-modal").getByRole("button").first().click();
  await dialog.locator('[data-object-name="rcLeft"]').click();
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(`${VIEW} .wo-typo-column-separator`)).toHaveCount(1);
  const leftGap = (await glyphLeft(page, "右")) - (await glyphLeft(page, "左"));
  expect(leftGap).toBeGreaterThan(100);
});
