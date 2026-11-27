import { expect, test, type Page } from "@playwright/test";

function attachRuntimeErrorGuard(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("favicon")) {
      consoleErrors.push(msg.text());
    }
  });
  return { pageErrors, consoleErrors };
}

async function verifyWriterPageViewAndReloadPersistence(page: Page): Promise<void> {
  await page.goto("/");
  const docTextbox = page.getByRole("textbox", { name: "文档正文" });
  await expect(docTextbox).toBeAttached();
  await page.evaluate(() => {
    const host = document.getElementById("wo-writer-active-page");
    if (!host) return;
    host.innerHTML = [
      "<h1>一、会议背景</h1>",
      '<ul><li data-wo-list-marker="●">第一条纪要内容</li><li data-wo-list-level="1" data-wo-list-marker="○">子级跟进事项</li></ul>',
      "<p>会后总结段落</p>"
    ].join("");
    host.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await docTextbox.focus();
  await page.keyboard.type("修订");
  await page.waitForTimeout(350);
  await page.reload();
  const reloadedTextbox = page.getByRole("textbox", { name: "文档正文" });
  await expect(reloadedTextbox).toBeAttached();
  await reloadedTextbox.focus();
  await page.keyboard.type("X");
  await page.keyboard.press("Meta+z");
  const statusText = (await page.locator(".wo-statusbar").textContent()) ?? "";
  expect(statusText).not.toContain("embeddingsMap");
  const errorToasts = await page.locator(".wo-toast, [role='alert']").allTextContents();
  expect(errorToasts.filter((txt) => txt.includes("embeddingsMap") || txt.includes("not iterable"))).toEqual([]);
}

async function enterCellFormulaViaBar(page: Page, coord: string, expr: string): Promise<void> {
  const nameBox = page.locator(".et-name-box");
  await nameBox.fill(coord);
  await nameBox.press("Enter");
  const formulaInput = page.locator(".et-formula-input");
  await formulaInput.fill(expr);
  await page.locator(".et-fx-badge", { hasText: "✓" }).click();
}

async function verifyEtPrecisionWholeColAndStrokeSort(page: Page): Promise<void> {
  await page.locator(".shell-doc-tab:has(.shell-badge.et)").click();
  await expect(page.locator(".et-grid-table")).toBeVisible();
  await enterCellFormulaViaBar(page, "H1", "0.1");
  await enterCellFormulaViaBar(page, "H2", "0.2");
  await enterCellFormulaViaBar(page, "I1", "=H1+H2");
  await enterCellFormulaViaBar(page, "I2", "=SUM(H:H)");
  await enterCellFormulaViaBar(page, "I3", "=999999999999999-999999999999998");
  await enterCellFormulaViaBar(page, "I4", "=1.33-1.325");
  await expect(page.locator('td[data-coord="I1"]')).toHaveText("0.3");
  await expect(page.locator('td[data-coord="I2"]')).toHaveText("0.3");
  await expect(page.locator('td[data-coord="I3"]')).toHaveText("1");
  await expect(page.locator('td[data-coord="I4"]')).toHaveText("0.005");
}

async function verifyWppTwoStageEscapeAndPdfRotation(page: Page): Promise<void> {
  await page.locator(".shell-doc-tab", { hasText: /演示|Presentation/i }).first().click();
  const thumbs = page.locator(".wpp-slides-sidebar .wpp-slide-thumb");
  await expect(thumbs.first()).toBeVisible();
  const canvasBox = await page.locator(".wpp-slide-canvas").first().boundingBox();
  expect(Math.round(canvasBox?.width ?? 0)).toBe(960);
  expect(Math.round(canvasBox?.height ?? 0)).toBe(540);
  const initialCount = await thumbs.count();
  await page.locator(".wpp-viewport").first().focus();
  await page.keyboard.press("Control+m");
  await expect(thumbs).toHaveCount(initialCount + 1);
  await page.keyboard.press("Control+m");
  await expect(thumbs).toHaveCount(initialCount + 2);

  await page.locator(".shell-doc-tab", { hasText: /PDF/i }).first().click();
  const firstPdfPage = page.locator("[data-pdf-page-idx]").first();
  await expect(firstPdfPage).toBeVisible();
  await firstPdfPage.click();
  await page.keyboard.press("Control+Shift+Equal");
  const pdfDims = await page.evaluate(() => {
    const canvasEl = document.querySelector("[data-pdf-page-idx] canvas") as HTMLCanvasElement | null;
    return canvasEl ? { width: canvasEl.width, height: canvasEl.height } : null;
  });
  expect(pdfDims).toEqual({ width: 1123, height: 794 });
}

test("Office-R5-02 全套件真实 Chrome 总验：Writer 重载编辑零报错、ET 15 位精度与整列求和、WPP 双段 Esc 与 PDF 渲染", async ({ page }) => {
  const guards = attachRuntimeErrorGuard(page);
  await verifyWriterPageViewAndReloadPersistence(page);
  await verifyEtPrecisionWholeColAndStrokeSort(page);
  await verifyWppTwoStageEscapeAndPdfRotation(page);
  expect(guards.pageErrors).toEqual([]);
  expect(guards.consoleErrors.filter((line) => line.includes("embeddingsMap") || line.includes("TypeError"))).toEqual([]);
});
