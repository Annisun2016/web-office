import { expect, test, type Page } from "@playwright/test";

async function bootWriterWebMode(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
}

test.describe("Writer Batch 3 Develop Tools E2E", () => {
  test("triggers macro tools and inserts content controls", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(async () => {
      const pageEl = document.getElementById("wo-writer-active-page");
      if (!pageEl) return;
      const mod = await import("../src/engines/WriterDevelopToolsEngine");
      mod.applyDevelopToolsCommand(pageEl, "developeditorindeveloptoolstab", () => {});
      mod.applyDevelopToolsCommand(pageEl, "designmode", () => {});
      mod.applyDevelopToolsCommand(pageEl, "contentcontroltext", (html) => {
        pageEl.insertAdjacentHTML("beforeend", html);
      });
    });
    const ccEl = page.locator('[data-wo-cc="plainText"]').first();
    await expect(ccEl).toBeVisible();
  });
});

test.describe("Writer Batch 3 Ink Drawing Tools E2E", () => {
  test("switches ink pens, shapes and line styles", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(async () => {
      const pageEl = document.getElementById("wo-writer-active-page");
      if (!pageEl) return;
      const mod = await import("../src/engines/WriterInk");
      const block = mod.createInkBlock();
      pageEl.appendChild(block);
      mod.setActiveInk(block);
      mod.applyInkCommand("inkdrawballpen", () => {});
      mod.applyInkCommand("inkdrawcoloritemred", () => {});
      mod.applyInkCommand("sp_shape", () => {});
      mod.applyInkCommand("inklinestyle", () => {});
    });
    const inkBlock = page.locator('[data-wo-ink="1"]');
    await expect(inkBlock).toBeVisible();
  });
});
