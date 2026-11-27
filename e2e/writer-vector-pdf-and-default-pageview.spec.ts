import * as fs from "node:fs";
import { expect, test } from "@playwright/test";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGACCKAgX/p66NAAAAAElFTkSuQmCC";

test("首次打开默认进入物理分页页面视图，支持浮动图文绕排与原生矢量 PDF 导出再导入提取闭环", async ({ page }) => {
  await page.goto("/");
  const pageView = page.locator('.wo-typo-pageview[data-ready="1"]');
  await expect(pageView).toBeVisible();

  await page.evaluate((pngUrl) => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = [
      `<p><img src="${pngUrl}" style="width:120px;height:90px;float:left;" data-wo-wrap="square"/>这是一段围绕左侧浮动图片自动折行排版的中文验收正文内容，前几行自动向右让出浮动图片的宽度与间距，图片高度结束之后自动恢复整栏版心宽度继续排版。</p>`,
      "<p>矢量导出闭环关键字：星河滚烫人间理想 VectorPDF2026</p>"
    ].join("");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, SAMPLE_PNG_DATA_URL);

  const firstPage = page.locator('.wo-typo-page[data-page-index="0"]');
  await expect(firstPage.locator("img.wo-typo-opaque")).toHaveCount(1);

  const downloadPromise = page.waitForEvent("download");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /矢量 PDF/ }).click();
  const download = await downloadPromise;
  const savedPath = await download.path();
  expect(savedPath).toBeTruthy();
  const pdfBuffer = fs.readFileSync(savedPath!);
  expect(pdfBuffer.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");

  await page.locator(".ribbon-file-menu-btn").click();
  const chooserPromise = page.waitForEvent("filechooser");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /打开本地文件/ }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "exported_vector.pdf",
    mimeType: "application/pdf",
    buffer: pdfBuffer
  });

  await expect(page.locator(".shell-doc-tab.active")).toContainText("exported_vector.pdf");
  await expect(page.locator("main")).toContainText("星河滚烫人间理想");
});
