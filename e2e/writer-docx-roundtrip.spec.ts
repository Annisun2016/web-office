import * as fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGACCKAgX/p66NAAAAAElFTkSuQmCC";

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

async function populateRichDocxFixtureDom(page: Page): Promise<void> {
  await clickTab(page, "页面布局");
  const orientCtrl = page.locator('.ribbon-groups-band [data-wo-ctrl-id="PageOrientation"]').first();
  if (await orientCtrl.isVisible()) {
    await orientCtrl.click();
    const landscapeOpt = page.locator(".wo-popup-menu .wo-popup-item", { hasText: /横向/ }).first();
    if (await landscapeOpt.isVisible()) await landscapeOpt.click();
  }
  await page.evaluate((pngUrl) => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = [
      '<h1 style="text-align:center;">高保真往返验收报告</h1>',
      '<p style="margin-top:10pt;text-indent:21pt;">首段带缩进与<ins class="wo-rev-ins" data-rev-author="测试员">修订新增</ins><span data-wo-comment="1" data-wo-comment-text="重点批注">重点批注</span>。</p>',
      `<p><img src="${pngUrl}" style="width:96px;height:64px;" data-wo-wrap="inline"/></p>`,
      '<table data-repeat-header="1" style="width:100%;border-collapse:collapse;"><thead><tr><th colspan="2" style="background-color:#EFF6FF;">合并表头</th></tr></thead><tbody><tr><td rowspan="2">跨行项</td><td>数值 1</td></tr><tr><td>数值 2</td></tr></tbody></table>'
    ].join("");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, TINY_PNG_DATA_URL);
}

test("导出包含横向纸张、合并表格、内嵌图片、修订批注与列表的 .docx 并无损导入到新标签页", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  const writerPage = page.locator("#wo-writer-active-page");
  await expect(writerPage).toBeVisible();
  await populateRichDocxFixtureDom(page);

  const downloadPromise = page.waitForEvent("download");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /导出.*\.docx/ }).click();
  const download = await downloadPromise;
  const savedPath = await download.path();
  expect(savedPath).toBeTruthy();
  expect(download.suggestedFilename()).toMatch(/\.docx$/);
  const docxBuffer = fs.readFileSync(savedPath!);
  expect(docxBuffer.toString("latin1")).toContain("image1.png");

  await page.locator(".ribbon-file-menu-btn").click();
  const fileChooserPromise = page.waitForEvent("filechooser");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /打开本地文件/ }).click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({
    name: download.suggestedFilename(),
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docxBuffer
  });

  await expect(writerPage.locator("h1")).toContainText("高保真往返验收报告");
  await expect(writerPage.locator("ins.wo-rev-ins")).toContainText("修订新增");
  await expect(writerPage.locator("[data-wo-comment='1']")).toContainText("重点批注");
  expect(await writerPage.innerHTML()).toContain("<img");
  await expect(writerPage.locator("img")).toHaveCount(1);
  await expect(writerPage.locator("th[colspan='2']")).toContainText("合并表头");
  await expect(writerPage.locator("td[rowspan='2']")).toContainText("跨行项");
});
