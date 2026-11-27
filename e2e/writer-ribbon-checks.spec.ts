import { expect, test, type Page } from "@playwright/test";

/** 功能区：校对类命令的可观察结果。 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
});

async function openTab(page: Page, name: string): Promise<void> {
  const tabs = await page.$$eval(".ribbon-tab-btn", (els) => els.map((e) => e.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(tabs.indexOf(name)).click();
  await page.waitForTimeout(100);
}

test("插入 → 图表：插入本地图表，选中后出现图表工具选项卡", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await openTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertChartRainbow"]').first().click();
  const chart = page.locator("#wo-writer-active-page [data-wo-chart='1']");
  await expect(chart).toHaveCount(1);
  await expect(chart.locator("rect").first()).toBeVisible();
  await chart.locator("svg").click();
  await expect(page.locator(".ribbon-tab-btn.contextual", { hasText: "图表工具" })).toHaveCount(1);
});

test("图表工具 → 条形图：图表元素的类型真的改变", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await openTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertChartRainbow"]').first().click();
  await page.locator("#wo-writer-active-page [data-wo-chart='1'] svg").click();
  await openTab(page, "图表工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ChartBar"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-chart='1']")).toHaveAttribute("data-wo-chart-type", "bar");
  // 条形图不应被插入到图注里 (旧的错误行为)。
  await expect(page.locator("#wo-writer-active-page figcaption").first()).toHaveText("图表标题");
});

test("审阅 → 格式纠错：运行校对并给出结果提示", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await openTab(page, "审阅");
  // 按后缀匹配控件 id，避免在仓库中写入厂商前缀；同时排除以 Command 结尾的同名控件。
  await page.locator(".ribbon-groups-band [data-wo-ctrl-id$='FormatProofCmd']").first().click();
  await expect(page.locator(".wo-toast-banner")).toContainText("校对完成");
});
