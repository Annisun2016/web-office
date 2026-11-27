import { expect, test, type Page } from "@playwright/test";

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

async function injectMultiPageRepeatingTable(page: Page): Promise<void> {
  await page.evaluate(() => {
    const rows = Array.from(
      { length: 34 },
      (_, idx) => `<tr style="height:36px;"><td>条目 ${idx + 1}</td><td>数值 ${idx + 1}</td></tr>`
    ).join("");
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = [
      "<p>甲 乙</p>",
      `<table data-repeat-header="1" style="width:100%;border-collapse:collapse;"><thead><tr style="height:38px;background:#eff6ff;"><th>跨页表头名称</th><th>跨页表头指标</th></tr></thead><tbody>${rows}</tbody></table>`
    ].join("");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("页面视图：左侧垂直标尺、Tab 制表位键入、编辑标记绘制与长表格跨页重复表头编辑", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await expect(page.locator('.wo-typo-pageview[data-ready="1"]')).toBeVisible();
  await expect(page.locator("#wo-writer-vert-ruler")).toBeVisible();
  await injectMultiPageRepeatingTable(page);

  await expect(page.locator(".wo-typo-page")).toHaveCount(2);
  const page2Table = page.locator('.wo-typo-page[data-page-index="1"] table.wo-typo-opaque');
  await expect(page2Table).toBeVisible();
  expect(await page2Table.locator("thead tr").evaluate((tr) => window.getComputedStyle(tr).display)).not.toBe("none");
  expect(await page2Table.locator("tbody tr").first().evaluate((tr) => window.getComputedStyle(tr).display)).toBe("none");

  await page2Table.locator("tbody tr").last().locator("td").first().click();
  await page.keyboard.type("续页改写");
  const sourceLastRowText = await page.evaluate(
    () => document.querySelector("#wo-writer-active-page table tbody tr:last-child td")?.textContent ?? ""
  );
  expect(sourceLastRowText).toContain("续页改写");

  const firstPageEl = page.locator('.wo-typo-page[data-page-index="0"]');
  const firstGlyph = firstPageEl.locator(".wo-typo-glyph").first();
  await firstGlyph.scrollIntoViewIfNeeded();
  const firstGlyphBox = await firstGlyph.boundingBox();
  expect(firstGlyphBox).toBeTruthy();
  await page.mouse.click(firstGlyphBox!.x + 2, firstGlyphBox!.y + 4);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.querySelector("#wo-writer-active-page p")?.textContent ?? "")).toContain("\t");

  await clickTab(page, "开始");
  const marksBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="ShowHideFormattingMarksInHomeTab"]').first();
  if (await marksBtn.isVisible()) {
    await marksBtn.click();
    await expect(firstPageEl.locator(".wo-typo-formatting-mark").first()).toBeVisible();
    const markSymbols = await firstPageEl.locator(".wo-typo-formatting-mark").allTextContents();
    expect(markSymbols).toContain("→");
    expect(markSymbols).toContain("↵");
  }
});
