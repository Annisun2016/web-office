import { expect, test, type Page } from "@playwright/test";

/** 绘图与文本工具（设置对象格式、绘图网格、编辑顶点、文本对齐与字号）、墨迹扩展、插入对象端到端测试。 */

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

test("绘图工具与文本工具：设置对象格式大小、绘图网格、编辑顶点、垂直对齐与字号", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<div data-wo-shape="1" style="width:160px;height:80px;border:1px solid #334155;">形状文字</div>`;
  });
  const shape = page.locator("#wo-writer-active-page [data-wo-shape]").first();
  await shape.click();

  await clickTab(page, "绘图工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="DetailedSettingsList_DrawingTools"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^设置对象格式$/ }).first().click();
  const fmtDlg = page.locator("#wo-format-object-dialog");
  await fmtDlg.getByRole("button", { name: "大小" }).click();
  await fmtDlg.locator('input[name="objWidthPx"]').fill("200");
  await fmtDlg.getByRole("button", { name: "确定" }).click();
  await expect(shape).toHaveCSS("width", "200px");

  await shape.click();
  await clickTab(page, "绘图工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_Align"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^绘图网格$/ }).first().click();
  await expect(page.locator('#wo-drawing-grid-dialog input[name="displayGridLinescheckBox"]')).not.toBeChecked();
  await page.locator('#wo-drawing-grid-dialog input[name="displayGridLinescheckBox"]').check();
  await page.locator("#wo-drawing-grid-dialog").getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page")).toHaveAttribute("data-wo-drawing-grid", "1");

  await shape.click();
  await clickTab(page, "文本工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="TextTool_TextAlign"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^底端对齐$/ }).first().click();
  await expect(shape).toHaveCSS("justify-content", "flex-end");

  const sizeInput = page.locator('.ribbon-groups-band [data-wo-ctrl-id="TextTool_FontSize"] input').first();
  await sizeInput.fill("20");
  await sizeInput.press("Enter");
  await expect(shape).toHaveCSS("font-size", "26.6667px");
});

test("墨迹扩展与插入对象：画笔形状、触摸绘画、直线与点橡皮擦、插入内嵌对象", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await clickTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawEnter"]').first().click();
  await clickTab(page, "画笔");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawPenGallery"]').first().click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawTouchToDraw"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-ink]")).toHaveAttribute("data-wo-ink-tool", /square:touch/);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawSelectMode"]').first().click();
  await page.locator("#wo-writer-active-page [data-wo-ink] svg").first().click({ position: { x: 20, y: 20 } });
  await clickTab(page, "签批工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_Shape"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^直线$/ }).first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-ink]")).toHaveAttribute("data-wo-ink-tool", /:line:/);

  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_InsertObject"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^对象$/ }).first().click();
  await page.locator("#wo-insert-object-dialog").getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-embedded-obj]")).toHaveCount(1);
});
