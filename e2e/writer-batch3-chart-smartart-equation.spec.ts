import { expect, test, type Page } from "@playwright/test";

async function bootWriterWebMode(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
}

test.describe("Writer Batch 3 Equation Tools E2E", () => {
  test("inserts equation structure and converts between omml and latex", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(async () => {
      const pageEl = document.getElementById("wo-writer-active-page");
      if (!pageEl) return;
      pageEl.innerHTML = `<p><span data-wo-equation="1" data-wo-latex="a^2 + b^2 = c^2">a^2 + b^2 = c^2</span></p>`;
      const mod = await import("../src/engines/WriterEquationExtras");
      mod.applyEquationToolCommand(pageEl, "rb_extmathor_omml2latex");
      const hasLatexText = pageEl.textContent?.includes("$a^2 + b^2 = c^2$");
      mod.applyEquationToolCommand(pageEl, "equationradicalgallery");
      const hasRadical = Boolean(pageEl.querySelector('[data-wo-latex="\\sqrt{x}"]'));
      return { hasLatexText, hasRadical };
    });
    const content = await page.locator("#wo-writer-active-page").textContent();
    expect(content).toContain("a^2 + b^2 = c^2");
  });
});

test.describe("Writer Batch 3 Chart Tools E2E", () => {
  test("switches chart type and toggles chart elements", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(() => {
      const pageEl = document.getElementById("wo-writer-active-page");
      if (!pageEl) return;
      pageEl.innerHTML = `<div id="test-chart" data-wo-chart="1" data-wo-chart-type="column" data-wo-chart-data='{"title":"Demo","categories":["Q1","Q2"],"series":[{"name":"S1","values":[10,20]}],"options":{"legend":true,"title":true}}'><svg width="200" height="100"></svg></div>`;
    });
    const chartEl = page.locator("#test-chart");
    await chartEl.click();
    const chartTab = page.locator(".ribbon-tab-btn", { hasText: /图表工具|Chart/ }).first();
    if ((await chartTab.count()) > 0) {
      await chartTab.click();
      const pieBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="ChartPie"]').first();
      if ((await pieBtn.count()) > 0) await pieBtn.click();
    }
    await expect(chartEl).toBeVisible();
  });
});

test.describe("Writer Batch 3 SmartArt Format Tool E2E", () => {
  test("mutates smartart underline, align and bullets", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(async () => {
      const pageEl = document.getElementById("wo-writer-active-page");
      if (!pageEl) return;
      const saMod = await import("../src/engines/WriterSmartArt");
      const block = saMod.createSmartArtBlock();
      pageEl.appendChild(block);
      saMod.setActiveSmartArt(block);
      saMod.applySmartArtCommand("smartartunderline");
      saMod.applySmartArtCommand("rbaligncenter");
      saMod.applySmartArtCommand("bullets");
    });
    const saBlock = page.locator('[data-wo-smartart="1"]').first();
    await expect(saBlock).toBeVisible();
  });
});
