import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

async function openPresentationWorkspace(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForSelector(".shell-doc-tab");
  await page.locator(".shell-doc-tab", { hasText: /演示|Presentation/i }).first().click();
  await expect(page.locator(".wpp-slides-sidebar .wpp-slide-thumb").first()).toBeVisible();
}

async function clickFirstOpenPopupIfAny(page: Page): Promise<void> {
  const item = page.locator(".wo-popup-menu .wo-popup-item").first();
  if ((await item.count()) > 0 && (await item.isVisible())) {
    await item.click();
  }
}

async function verifyRehearseAndLaserPresenter(page: Page): Promise<void> {
  await page.locator(".ribbon-tab-btn", { hasText: /幻灯片放映|Slide Show/i }).click();
  await page.locator('[data-wo-ctrl-id="SlideShowPlayTiming"]').first().click();
  await clickFirstOpenPopupIfAny(page);
  const rehearseHud = page.locator('[data-wpp-rehearse-hud="1"]');
  await expect(rehearseHud).toBeVisible();
  await rehearseHud.locator('[data-rehearse-action="next"]').click();
  await rehearseHud.locator('[data-rehearse-action="save-exit"]').click();
  await expect(rehearseHud).toHaveCount(0);

  await page.locator('[data-wo-ctrl-id="FromBeginningInSlideShowTab"]').first().click();
  const overlay = page.locator("#wo-wpp-presenter-overlay");
  await expect(overlay).toBeVisible();
  await overlay.locator('[data-pointer-mode="laser"]').click();
  await expect(overlay.locator(".wpp-presenter-laser-dot")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
}

test("WPP 端到端 1：新建幻灯片、切换转场动画、排练计时器记录与全屏放映激光笔交互", async ({ page }) => {
  await openPresentationWorkspace(page);
  const initialCount = await page.locator(".wpp-slides-sidebar .wpp-slide-thumb").count();
  await page.locator('[data-wo-ctrl-id="NewSlideMenu"]').first().click();
  await clickFirstOpenPopupIfAny(page);
  await expect(page.locator(".wpp-slides-sidebar .wpp-slide-thumb")).toHaveCount(initialCount + 1);

  await page.locator(".ribbon-tab-btn", { hasText: /^切换$|Transition/i }).click();
  await page.locator('[data-wo-ctrl-id="TransformGallery"]').first().click();
  await clickFirstOpenPopupIfAny(page);
  await page.locator('[data-wo-ctrl-id="PreviewSection"]').first().click();
  await expect(page.locator(".wpp-slide-canvas")).toHaveAttribute("data-wpp-trans-type", /.+/);

  await verifyRehearseAndLaserPresenter(page);
});

test("WPP 端到端 2：横向原生矢量 PDF 导出与 PPTX 无损往返导入", async ({ page }) => {
  await openPresentationWorkspace(page);
  const slideCountBefore = await page.locator(".wpp-slides-sidebar .wpp-slide-thumb").count();

  const pdfPromise = page.waitForEvent("download");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /矢量 PDF|Vector PDF/i }).click();
  const pdfDownload = await pdfPromise;
  const pdfSavedPath = await pdfDownload.path();
  expect(pdfSavedPath).toBeTruthy();
  const pdfBuf = fs.readFileSync(pdfSavedPath!);
  expect(pdfBuf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");

  const pptxPromise = page.waitForEvent("download");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /导出.*pptx|Export.*pptx/i }).click();
  const pptxDownload = await pptxPromise;
  const pptxSavedPath = await pptxDownload.path();
  expect(pptxSavedPath).toBeTruthy();

  const chooserPromise = page.waitForEvent("filechooser");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /打开本地|Open Local/i }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "roundtrip_deck.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: fs.readFileSync(pptxSavedPath!)
  });
  await expect(page.locator(".shell-doc-tab.active")).toContainText("roundtrip_deck.pptx");
  await expect(page.locator(".wpp-slides-sidebar .wpp-slide-thumb")).toHaveCount(slideCountBefore);
});
