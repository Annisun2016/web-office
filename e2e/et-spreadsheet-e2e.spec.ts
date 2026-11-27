import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

async function openSpreadsheetWorkspace(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForSelector(".shell-doc-tab");
  await page.locator(".shell-doc-tab:has(.shell-badge.et)").click();
  await expect(page.locator(".et-grid-table")).toBeVisible();
}

test("ET 端到端 1：QAT、导航窗格、状态栏实时聚合、公式重算、快捷键与拖拽填充", async ({ page }) => {
  await openSpreadsheetWorkspace(page);
  await expect(page.locator(".shell-qat-bar .shell-qat-btn")).toHaveCount(6);

  await page.locator('button[data-et-status-action="nav-pane"]').click();
  await expect(page.locator(".et-navigation-pane")).toBeVisible();

  const nameBox = page.locator(".et-name-box");
  await nameBox.fill("B2:B5");
  await nameBox.press("Enter");
  await expect(page.locator(".wo-statusbar")).toContainText("56426");
  await expect(page.locator(".wo-statusbar")).toContainText("14106.5");

  await nameBox.fill("F2");
  await nameBox.press("Enter");
  const formulaInput = page.locator(".et-formula-input");
  await formulaInput.fill("=ROUND(B2/100,0)");
  await page.locator(".et-fx-badge", { hasText: "✓" }).click();
  await expect(page.locator('td[data-coord="F2"]')).toHaveText("140");

  await nameBox.fill("F2:F4");
  await nameBox.press("Enter");
  await page.locator(".et-grid-scroll").focus();
  await page.keyboard.press("Control+d");
  await expect(page.locator('td[data-coord="F3"]')).toHaveText("138");
  await expect(page.locator('td[data-coord="F4"]')).toHaveText("124");

  await nameBox.fill("G2");
  await nameBox.press("Enter");
  await formulaInput.fill("Q1");
  await page.locator(".et-fx-badge", { hasText: "✓" }).click();
  await page.locator('td[data-coord="G2"] .et-fill-handle-dot').hover();
  await page.mouse.down();
  await page.locator('td[data-coord="G4"]').hover();
  await page.mouse.up();
  await expect(page.locator('td[data-coord="G3"]')).toHaveText("Q2");
  await expect(page.locator('td[data-coord="G4"]')).toHaveText("Q3");
});

async function verifyEtXlsxExportAndReimport(page: Page, expectedTotal: string): Promise<void> {
  const downloadPromise = page.waitForEvent("download");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-item", { hasText: /导出.*xlsx|Export.*xlsx/i }).click();
  const download = await downloadPromise;
  const savedPath = await download.path();
  expect(savedPath).toBeTruthy();

  const fileChooserPromise = page.waitForEvent("filechooser");
  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-item", { hasText: /打开本地|Open Local/i }).click();
  const chooser = await fileChooserPromise;
  await chooser.setFiles({
    name: download.suggestedFilename(),
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: fs.readFileSync(savedPath!)
  });
  await expect(page.locator('td[data-coord="B6"]')).toHaveText(expectedTotal);
}

test("ET 端到端 2：条件格式数据条、自动筛选、冻结窗格、透视表交互与 XLSX 无损往返", async ({ page }) => {
  await openSpreadsheetWorkspace(page);
  const nameBox = page.locator(".et-name-box");
  await nameBox.fill("B2:B5");
  await nameBox.press("Enter");

  await page.locator('[data-wo-ctrl-id="CFConditionalFormatting"]').first().click();
  const dataBarMenuItem = page.locator(".wo-popup-menu .wo-popup-item", { hasText: /数据条|Data Bar/i });
  if ((await dataBarMenuItem.count()) > 0) {
    await dataBarMenuItem.first().click();
  }
  const cfModal = page.locator("#et-core-interactive-modal");
  if ((await cfModal.count()) > 0) {
    await cfModal.locator("#et-cf-mode").selectOption("dataBar");
    await cfModal.getByRole("button", { name: "添加并应用" }).click();
  }
  await expect(page.locator('td[data-coord="B5"] .et-cond-databar')).toBeAttached();

  await page.locator(".et-grid-scroll").focus();
  await page.keyboard.press("Control+Shift+L");
  await expect(page.locator('td[data-coord="A1"] .et-autofilter-btn')).toBeVisible();

  await page.locator(".ribbon-tab-btn", { hasText: /视图|View/ }).click();
  await page.locator('[data-wo-ctrl-id="rFreezeOptionsInView"]').first().click();
  const freezeRowItem = page.locator(".wo-popup-menu .wo-popup-item", { hasText: /冻结行|Freeze/i });
  if ((await freezeRowItem.count()) > 0) await freezeRowItem.first().click();
  await expect(page.locator('td[data-coord="A1"]')).toHaveClass(/et-frozen/);

  await page.locator(".ribbon-tab-btn", { hasText: /插入|Insert/ }).click();
  await page.locator('[data-wo-ctrl-id*="PivotTable" i]').first().click();
  const ptPopup = page.locator(".wo-popup-menu .wo-popup-item");
  if ((await ptPopup.count()) > 0) await ptPopup.first().click();
  await expect(page.locator(".et-pivot-taskpane")).toBeVisible();
  await expect(page.locator('td[data-coord="B6"]')).toHaveText("56426");

  await verifyEtXlsxExportAndReimport(page, "56426");
});

async function clickFirstPopupItemIfVisible(page: Page): Promise<void> {
  const popupItem = page.locator(".wo-popup-menu .wo-popup-item").first();
  if ((await popupItem.count()) > 0 && (await popupItem.isVisible())) {
    await popupItem.click();
  }
}

test("ET 端到端 3：打印区域、顶端重复标题行、多页打印预览横纵向切换与原生矢量 PDF 导出", async ({ page }) => {
  await openSpreadsheetWorkspace(page);
  const nameBox = page.locator(".et-name-box");
  await nameBox.fill("A1:D5");
  await nameBox.press("Enter");

  await page.locator(".ribbon-tab-btn", { hasText: /页面布局|Page Layout/i }).click();
  await page.locator('[data-wo-ctrl-id="m_SetPrintArea"]').first().click();
  await clickFirstPopupItemIfVisible(page);

  await page.locator('[data-wo-ctrl-id="PrintTitle"]').first().click();
  const titleModal = page.locator("#et-print-titles-modal");
  if ((await titleModal.count()) > 0) {
    await titleModal.locator("#et-print-title-rows-input").fill("$1:$1");
    await titleModal.locator("#et-print-title-ok-btn").click();
  }

  await page.locator('[data-wo-ctrl-id="PrintPreview"]').first().click();
  const previewModal = page.locator("#et-print-preview-modal");
  await expect(previewModal).toBeVisible();
  const paperCard = previewModal.locator(".et-pp-paper-card");
  await expect(paperCard).toHaveAttribute("data-orientation", "portrait");
  await previewModal.locator("#et-pp-orientation-btn").click();
  await expect(paperCard).toHaveAttribute("data-orientation", "landscape");

  const pdfDownloadPromise = page.waitForEvent("download");
  await previewModal.locator("#et-pp-export-pdf-btn").click();
  const pdfDownload = await pdfDownloadPromise;
  const pdfPath = await pdfDownload.path();
  expect(pdfPath).toBeTruthy();
  const pdfBytes = fs.readFileSync(pdfPath!);
  expect(pdfBytes.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
});

test("ET 端到端 4：文件菜单、顶部快捷工具栏与快捷键统一触发电子表格原生多页打印预览", async ({ page }) => {
  await openSpreadsheetWorkspace(page);
  const previewModal = page.locator("#et-print-preview-modal");

  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", {
    hasText: /打印预览|Print Preview/i
  }).first().click();
  await expect(previewModal).toBeVisible();
  await previewModal.locator(".shell-action-pill", { hasText: /关闭|Close/i }).first().click();
  await expect(previewModal).toHaveCount(0);

  await page.locator('.shell-qat-btn[data-wo-qat-id="Print"]').click();
  await expect(previewModal).toBeVisible();
  await previewModal.locator(".shell-action-pill", { hasText: /关闭|Close/i }).first().click();
  await expect(previewModal).toHaveCount(0);

  await page.keyboard.press("Control+Alt+KeyP");
  await expect(previewModal).toBeVisible();
});
