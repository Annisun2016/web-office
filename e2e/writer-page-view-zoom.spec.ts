import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 页面视图的显示比例：纸张整体缩放，点击定位与表格编辑在缩放后仍然准确；编辑器 DOM 不缩放。 */

const VIEW = ".wo-typo-pageview";
const SOURCE = "#wo-writer-active-page";

/** 视图 → 页宽 (125%)。 */
async function openPageViewAtPageWidth(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.locator(".ribbon-tab-btn", { hasText: /^\s*视图\s*$/ }).first().click();
  await page.locator('[data-wo-ctrl-id="ZoomPageWidth"]').click();
  await expect(page.locator(VIEW)).toHaveAttribute("data-zoom", "1.25");
}

test("放大后点击仍落在被点的字前；编辑器本身不缩放", async ({ page }) => {
  await openPageViewAtPageWidth(page);
  const zoom = 1.25;
  await expect(page.locator(SOURCE)).not.toHaveAttribute("style", /zoom/);
  const glyph = page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "份" }).first();
  const box = await stableBox(glyph);
  // 屏幕上的字宽随比例放大 (五号字 14px)。
  expect(box.width).toBeGreaterThan(14 * zoom - 1);
  // 纸张占位随比例放大，滚动区域足够。
  const frame = await page.locator(".wo-typo-pageview-frame").boundingBox();
  expect(frame?.width ?? 0).toBeGreaterThan(794 * zoom - 2);
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
  await page.keyboard.type("Z");
  await expect(page.locator(`${SOURCE} > p`).first()).toContainText("这是一Z份");
  const caret = await page.locator(`${VIEW} .wo-typo-caret`).boundingBox();
  const zGlyph = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "Z" }).first());
  if (!caret) throw new Error("找不到光标");
  expect(Math.abs(caret.x - (zGlyph.x + zGlyph.width))).toBeLessThan(4 * zoom);
});

test("放大后在表格单元格中点击键入", async ({ page }) => {
  await openPageViewAtPageWidth(page);
  const cell = page.locator(`${VIEW} table.wo-typo-opaque td`, { hasText: "289" }).first();
  await cell.scrollIntoViewIfNeeded();
  const box = await stableBox(cell);
  // 右对齐的数字：点在文字末尾右侧、单元格内边距之内 (离边框 4px 以内是列宽拖拽区)。
  const digits = page.locator(`${VIEW} table.wo-typo-opaque td`, { hasText: "289" }).first();
  const pad = 10 * 1.25;
  await page.mouse.click(box.x + box.width - pad - 2, box.y + box.height / 2);
  await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "object-text");
  expect(await digits.count()).toBe(1);
  await page.keyboard.type("0");
  await expect(page.locator(`${SOURCE} table tr`).nth(2).locator("td").nth(1)).toHaveText("2890");
});
