import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 页面视图中的查找高亮 (正文与表格内) 与页眉页脚编辑。 */

const VIEW = ".wo-typo-pageview";

async function openPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
}

async function search(page: Page, text: string): Promise<void> {
  await page.keyboard.press("ControlOrMeta+f");
  const input = page.locator("#wo-writer-find-input");
  await expect(input).toBeVisible();
  await input.fill(text);
}

/** 两个矩形是否相交 (高亮框盖在字形上)。 */
function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe("页面视图：查找高亮", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("正文中的匹配画在对应字形上，当前匹配加深", async ({ page }) => {
    await search(page, "排版");
    const marks = page.locator(`${VIEW} .wo-typo-find`);
    await expect.poll(() => marks.count()).toBeGreaterThanOrEqual(2);
    await expect(page.locator(`${VIEW} .wo-typo-find.is-active`)).toHaveCount(1);
    const active = await page.locator(`${VIEW} .wo-typo-find.is-active`).boundingBox();
    const glyph = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "排" }).first());
    if (!active || !glyph) throw new Error("找不到高亮或字形");
    expect(overlaps(active, glyph)).toBe(true);
  });

  test("表格单元格中的匹配也高亮；关闭查找后高亮消失", async ({ page }) => {
    await search(page, "418");
    const mark = page.locator(`${VIEW} .wo-typo-find`);
    await expect(mark).toHaveCount(1);
    const cell = await page.locator(`${VIEW} table.wo-typo-opaque td`, { hasText: "418" }).boundingBox();
    const box = await mark.boundingBox();
    if (!cell || !box) throw new Error("找不到单元格或高亮");
    expect(overlaps(cell, box)).toBe(true);
    await page.locator("#wo-writer-find-input").fill("");
    await expect(mark).toHaveCount(0);
  });
});

async function dblclickPageHfZone(page: Page, zone: "header" | "footer"): Promise<void> {
  const sheet = page.locator(`${VIEW} .wo-typo-page`).first();
  await sheet.evaluate((el, end) => el.scrollIntoView({ block: end }), zone === "header" ? "start" : "end");
  const box = await stableBox(sheet);
  const y = zone === "header" ? box.y + 60 : box.y + box.height - 60;
  await page.mouse.dblclick(box.x + box.width / 2, y);
}

test.describe("页面视图：页眉页脚", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("双击页眉区编辑页眉，纸张上的页眉随之更新；Esc 退出", async ({ page }) => {
    await dblclickPageHfZone(page, "header");
    const field = page.locator(`${VIEW} .wo-typo-hf-field[data-zone="header"]`);
    await expect(field).toBeFocused();
    await expect(page.locator(VIEW)).toHaveClass(/is-hf-editing/);
    await field.fill("项目周报");
    await expect(page.locator(`${VIEW} .wo-typo-page`).first().locator(".wo-typo-glyph", { hasText: "周" })).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(page.locator(VIEW)).not.toHaveClass(/is-hf-editing/);
  });

  test("双击页脚区编辑页脚模板，{PAGE} 按页码替换", async ({ page }) => {
    await dblclickPageHfZone(page, "footer");
    const field = page.locator(`${VIEW} .wo-typo-hf-field[data-zone="footer"]`);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(/\{PAGE\}/);
    await field.fill("页码 {PAGE}");
    const footerGlyphs = page.locator(`${VIEW} .wo-typo-page`).first().locator(".wo-typo-glyph", { hasText: "码" });
    await expect(footerGlyphs).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
  });

  test("页眉页脚编辑中单击正文不移动光标，双击正文退出", async ({ page }) => {
    await dblclickPageHfZone(page, "header");
    const caretBefore = await page.locator(VIEW).getAttribute("data-caret");
    const glyph = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "份" }).first());
    if (!glyph) throw new Error("找不到字形");
    await page.mouse.click(glyph.x + 1, glyph.y + glyph.height / 2);
    await expect(page.locator(VIEW)).toHaveAttribute("data-caret", caretBefore ?? "");
    await page.mouse.dblclick(glyph.x + 1, glyph.y + glyph.height / 2);
    await expect(page.locator(VIEW)).not.toHaveClass(/is-hf-editing/);
  });
});
