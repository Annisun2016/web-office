import { expect, test, type Page } from "@playwright/test";

/** 图表工具（编辑数据、更改类型、组合图/股价图、图表样式）、组织结构图格式与公式助手端到端测试。 */

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

test("图表工具：编辑图表数据、切换组合图与股价图、应用图表样式并重置", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertChartRainbow"]').first().click();
  await page.locator("#wo-writer-active-page [data-wo-chart]").first().click();

  await clickTab(page, "图表工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="EditDataSource"]').first().click();
  const dataDlg = page.locator("#wo-chart-data-dialog");
  await dataDlg.locator('input[name="chartTitleInput"]').fill("年度销售趋势");
  await dataDlg.locator('input[name="chartVal_0"]').fill("88");
  await dataDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-chart] figcaption")).toHaveText("年度销售趋势");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ChartCombination"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-chart]")).toHaveAttribute("data-wo-chart-type", "combination");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ChartStyles"]').first().click();
  const styleDlg = page.locator("#wo-chart-styles-dialog");
  await styleDlg.locator('input[value="dark"]').check();
  await styleDlg.getByRole("button", { name: "确定" }).click();
  expect(await page.locator("#wo-writer-active-page [data-wo-chart]").getAttribute("data-wo-chart-data")).toContain('"stylePreset":"dark"');

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ResetToFitStyle"]').first().click();
  expect(await page.locator("#wo-writer-active-page [data-wo-chart]").getAttribute("data-wo-chart-data")).toContain('"stylePreset":"classic"');
});

async function exerciseSmartArtAndGraphicColors(page: Page): Promise<void> {
  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertOrgSmartArt"]').first().click();
  await clickTab(page, "格式");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="SmartArtUnderline"]').first().click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ShapeStyles"]').first().click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="SmartArtTextFontColor"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="SmartArtMoreFontColor"]').click();
  await page.locator("#wo-color-dialog").getByRole("button", { name: "确定" }).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="SmartArtTextFontColor"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="SmartArtSnapFontColor"]').click();

  await clickTab(page, "图形工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="GraphicFillColor"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="GraphicMoreFillColors"]').click();
  await page.locator("#wo-color-dialog").getByRole("button", { name: "确定" }).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="GraphicFillColor"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="GraphicSnapperFill"]').click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="GraphicLineColor"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="GraphicMoreLineColors"]').click();
  await page.locator("#wo-color-dialog").getByRole("button", { name: "确定" }).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="GraphicLineColor"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="GraphicSnapperLines"]').click();
}

test("组织结构图与公式助手：下划线、其他颜色与取色器、公式编号与 LaTeX 专业格式互转", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("wo.writer.viewMode", "web");
    class FakeEyeDropper {
      open(): Promise<{ sRGBHex: string }> {
        return Promise.resolve({ sRGBHex: "#13579b" });
      }
    }
    Object.defineProperty(window, "EyeDropper", { value: FakeEyeDropper, configurable: true });
  });
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await exerciseSmartArtAndGraphicColors(page);
  const saData = await page.locator("#wo-writer-active-page [data-wo-smartart]").getAttribute("data-wo-smartart-data");
  expect(saData).toContain('"underline":true');
  expect(saData).toContain("#13579b");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (el) el.innerHTML = `<p><span data-wo-equation="1" data-wo-latex="E = mc^2" contenteditable="false">E = mc²</span></p>`;
  });
  await page.locator("#wo-writer-active-page [data-wo-equation]").click();
  await clickTab(page, "公式助手");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="EquationFormat"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^公式编号$/ }).first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-eq-num]")).toHaveText("(1)");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="EquationTransfer"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /LaTeX/ }).first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-equation]")).toHaveAttribute("data-wo-omath-mode", "linear");
});
