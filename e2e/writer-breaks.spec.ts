import { expect, test, type Page } from "@playwright/test";

/** 插入 → 分页 / 页面布局 → 分隔符（docs/writer-provenance.json 的 InsertBreaks 条目）。 */

const VIEW = ".wo-typo-pageview";

async function openWithParagraph(page: Page, viewMode: "page" | "web"): Promise<void> {
  await page.addInitScript((mode) => window.localStorage.setItem("wo.writer.viewMode", mode), viewMode);
  await page.goto("/");
  await page.waitForSelector(viewMode === "page" ? `${VIEW}[data-ready="1"]` : "#wo-writer-active-page");
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<p>前半段后半段</p>";
    const textNode = el.querySelector("p")?.firstChild;
    if (!textNode) return;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pickBreak(page: Page, itemText: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("插入")).click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertBreaks"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemText }).first().click();
}

test("分节符(奇数页)：在光标处拆分段落并插入标记，页面视图换到第 3 页", async ({ page }) => {
  await openWithParagraph(page, "web");
  await pickBreak(page, /^奇数页分节符$/);
  const editor = page.locator("#wo-writer-active-page");
  await expect(editor.locator("p")).toHaveText(["前半段", "后半段"]);
  await expect(editor.locator('[data-wo-section-break="oddPage"]')).toHaveText("分节符(奇数页)");
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("视图")).click();
  await page.locator('.wo-statusbar-view-btn[data-wo-view-mode="page"]').click();
  await expect(page.locator(`${VIEW} .wo-typo-page`)).toHaveCount(3);
});

test("连续分节符不换页，换行符在段内换行", async ({ page }) => {
  await openWithParagraph(page, "web");
  await pickBreak(page, /^连续分节符$/);
  const editor = page.locator("#wo-writer-active-page");
  await expect(editor.locator('[data-wo-section-break="continuous"]')).toHaveText("分节符(连续)");
  await expect(editor.locator("[data-wo-page-break]")).toHaveCount(0);
  await page.evaluate(() => {
    const target = document.querySelectorAll("#wo-writer-active-page p")[1]?.firstChild;
    if (!target) return;
    const range = document.createRange();
    range.setStart(target, 1);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await pickBreak(page, /^换行符$/);
  await expect(editor.locator("p").nth(1).locator("br")).toHaveCount(1);
  await expect(editor.locator("p")).toHaveCount(2);
});
