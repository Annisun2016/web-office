import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

async function verifyFieldRefreshAndToggle(page: Page): Promise<void> {
  await page.keyboard.press("F9");
  const refreshedValues = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#wo-writer-active-page [data-wo-field-code]")).map((el) => el.textContent)
  );
  expect(refreshedValues).toEqual(["v3.0正式版", "1"]);

  await page.keyboard.press("Alt+F9");
  const codeValues = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#wo-writer-active-page [data-wo-field-code]")).map((el) => el.textContent)
  );
  expect(codeValues).toEqual(["{ REF bm_ver }", "{ SEQ Fig }"]);

  await page.keyboard.press("Alt+F9");
  const restoredValues = await page.evaluate(() =>
    Array.from(document.querySelectorAll("#wo-writer-active-page [data-wo-field-code]")).map((el) => el.textContent)
  );
  expect(restoredValues).toEqual(["v3.0正式版", "1"]);
}

test("页面视图：SmartArt 双击切换棱锥布局与增改节点、键入自动更正及 Alt+F9 / F9 域引擎", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('.wo-typo-pageview[data-ready="1"]')).toBeVisible();

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = [
      "<p>起止</p>",
      '<p>引用：<span id="bm_ver" data-wo-bookmark="bm_ver">v3.0正式版</span>，交叉结果：<span data-wo-field-code="REF bm_ver">过期值</span>，图号：<span data-wo-field-code="SEQ Fig">0</span></p>'
    ].join("");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const firstPage = page.locator('.wo-typo-page[data-page-index="0"]');
  await expect(firstPage.locator(".wo-typo-glyph", { hasText: "止" })).toHaveCount(1);
  const glyphBox = await stableBox(firstPage.locator(".wo-typo-glyph", { hasText: "止" }).first());
  expect(glyphBox).toBeTruthy();
  await page.mouse.click(glyphBox!.x + glyphBox!.width + 2, glyphBox!.y + glyphBox!.height / 2);
  await page.keyboard.type("--");
  expect(await page.evaluate(() => document.querySelector("#wo-writer-active-page p")?.textContent ?? "")).toContain("——");

  await verifyFieldRefreshAndToggle(page);

  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertOrgSmartArt"]').first().click();
  const saClone = page.locator(".wo-typo-page [data-wo-smartart='1']").first();
  await expect(saClone).toBeVisible();
  await saClone.dblclick();

  const dialog = page.locator("#wo-smartart-editor-dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator('select[name="saLayoutSelect"]').selectOption("pyramid");
  await dialog.locator('button[data-sa-action="addSibling"]').click();
  await dialog.locator("input[data-sa-node-input]").last().fill("顶层战略目标");
  await dialog.getByRole("button", { name: "确定" }).click();

  await expect(page.locator(".wo-typo-page [data-wo-smartart='1'] polygon")).toHaveCount(5);
  await expect(page.locator(".wo-typo-page [data-wo-smartart='1']")).toContainText("顶层战略目标");
});
