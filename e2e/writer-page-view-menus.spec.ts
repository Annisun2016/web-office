import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 页面视图中的右键菜单、格式刷，以及含行内对象的段落 (按不透明块绘制，内容不丢)。 */

const VIEW = ".wo-typo-pageview";
const SOURCE = "#wo-writer-active-page";
const MENU = ".wo-popup-menu";

async function openPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
}

async function glyphBox(page: Page, text: string): Promise<{ x: number; y: number; width: number; height: number }> {
  return stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: text }).first());
}

test.describe("页面视图：右键菜单", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("正文右键显示文字菜单，并把光标移到右键处", async ({ page }) => {
    const g = await glyphBox(page, "份");
    await page.mouse.click(g.x + 1, g.y + g.height / 2, { button: "right" });
    const menu = page.locator(MENU);
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("段落...");
    const [, offset] = ((await page.locator(VIEW).getAttribute("data-caret")) ?? "").split(":").map(Number);
    expect(offset).toBe(3);
  });

  test("表格单元格右键显示表格菜单，光标进入该单元格", async ({ page }) => {
    const cell = page.locator(`${VIEW} table.wo-typo-opaque td`, { hasText: "342" }).first();
    await stableBox(cell);
    await cell.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
    const box = await stableBox(cell);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await expect(page.locator(MENU)).toContainText("合并单元格");
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "object-text");
  });
});

test.describe("页面视图：格式刷", () => {
  test("在加粗文字处取样，拖选目标文字后涂抹为加粗", async ({ page }) => {
    await openPageView(page);
    // 首个列表项的“表格工具：”是加粗的。
    const sample = await glyphBox(page, "具");
    await page.mouse.click(sample.x + 1, sample.y + sample.height / 2);
    await page.locator(".ribbon-tab-btn", { hasText: /^\s*开始\s*$/ }).first().click();
    await page.locator("[data-wo-ctrl-id*='FormatPainter']").first().click();
    const from = await glyphBox(page, "示");
    const to = await glyphBox(page, "档");
    await page.mouse.move(from.x + 1, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width - 1, to.y + to.height / 2, { steps: 4 });
    await page.mouse.up();
    const painted = page.locator(`${SOURCE} > p`).first().locator("span", { hasText: "示例文档" });
    await expect(painted).toHaveCount(1);
    await expect(painted).toHaveCSS("font-weight", "700");
  });
});

test.describe("页面视图：含行内对象的段落", () => {
  test("段落中有注音 (ruby) 时整段原生逐字加拼音绘制，不丢正文与 rt 内容", async ({ page }) => {
    await openPageView(page);
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.innerHTML = "注音示例：<ruby>汉字<rt>hàn zì</rt></ruby>结束";
      document.getElementById("wo-writer-active-page")?.insertBefore(p, document.querySelector("#wo-writer-active-page > hr"));
    });
    await expect(page.locator(`${VIEW} rt.wo-typo-ruby-rt`)).toHaveText("hàn zì");
    await expect(page.locator(VIEW)).toContainText("汉字");
    await expect(page.locator(VIEW)).toContainText("结束");
  });
});
