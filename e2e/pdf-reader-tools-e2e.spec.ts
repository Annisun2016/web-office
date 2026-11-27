import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

async function openPdfReaderWorkspace(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForSelector(".shell-doc-tab");
  await page.locator(".shell-doc-tab", { hasText: /PDF/i }).first().click();
  await expect(page.locator("[data-pdf-page-idx]").first()).toBeVisible();
}

test("PDF 端到端 1：页面斜向水印设置、原位自由文字填写与批注汇总报告导出", async ({ page }) => {
  await openPdfReaderWorkspace(page);

  await page.locator(".ribbon-tab-btn", { hasText: /^保护$|Protect/i }).click();
  await page.locator('[data-wo-ctrl-id="Protect_Watermark"]').first().click();
  const renewSubItem = page.locator('.wo-popup-menu [data-wo-sub-id="TabProtect_RenewWatermark"]');
  if ((await renewSubItem.count()) > 0 && (await renewSubItem.isVisible())) {
    await renewSubItem.click();
  }
  const wmModal = page.locator("#wo-pdf-watermark-modal");
  await expect(wmModal).toBeVisible();
  await wmModal.locator('[data-pdf-watermark-input="1"]').fill("绝密档案2026");
  await wmModal.locator('[data-pdf-watermark-confirm="1"]').click();
  await expect(page.locator(".wo-pdf-watermark-layer").first()).toContainText("绝密档案2026");

  await page.locator(".ribbon-tab-btn", { hasText: /填写与签名|Fill/i }).click();
  await page.locator('[data-wo-ctrl-id="FillSign_FormFilling"]').first().click();
  const ftModal = page.locator("#wo-pdf-freetext-modal");
  await expect(ftModal).toBeVisible();
  await ftModal.locator('[data-pdf-freetext-input="1"]').fill("审批人：张工");
  await ftModal.locator('[data-pdf-freetext-confirm="1"]').click();

  await page.locator(".ribbon-tab-btn", { hasText: /^批注$|Comment|Annotation/i }).click();
  const mdDownloadPromise = page.waitForEvent("download");
  await page.locator('[data-wo-ctrl-id="Postil_Export"]').first().click();
  const mdDownload = await mdDownloadPromise;
  const mdPath = await mdDownload.path();
  expect(mdPath).toBeTruthy();
  const mdContent = fs.readFileSync(mdPath!, "utf8");
  expect(mdContent).toContain("审批人：张工");
});

test("PDF 端到端 2：导出页面为图片、按页码范围提取独立矢量 PDF 与一键转 Word 新建标签页", async ({ page }) => {
  await openPdfReaderWorkspace(page);
  await page.locator(".ribbon-tab-btn", { hasText: /^转换$|Convert/i }).click();

  const imgPromise = page.waitForEvent("download");
  await page.locator('[data-wo-ctrl-id="Convert_PDFToPhoto"]').first().click();
  const imgDownload = await imgPromise;
  expect(imgDownload.suggestedFilename()).toMatch(/\.(png|svg)$/i);

  await page.locator('[data-wo-ctrl-id="PageExtract_ConvertTab"]').first().click();
  const rangeModal = page.locator("#wo-pdf-page-range-modal");
  await expect(rangeModal).toBeVisible();
  await rangeModal.locator('[data-pdf-range-input="1"]').fill("1");
  const subPdfPromise = page.waitForEvent("download");
  await rangeModal.locator('[data-pdf-range-confirm="1"]').click();
  const subPdfDownload = await subPdfPromise;
  const subPdfPath = await subPdfDownload.path();
  expect(subPdfPath).toBeTruthy();
  const subPdfBytes = fs.readFileSync(subPdfPath!);
  expect(subPdfBytes.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");

  const tabCountBefore = await page.locator(".shell-doc-tab").count();
  await page.locator('[data-wo-ctrl-id="app_kpdf2wordv2_workspace"]').first().click();
  await expect(page.locator(".shell-doc-tab")).toHaveCount(tabCountBefore + 1);
  await expect(page.locator('.wo-typo-pageview[data-ready="1"]')).toBeVisible();
});
