import { expect, test, type Locator, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/**
 * 页面视图中的表格与图片：单元格内点击键入、Tab 切换单元格、方向键进入表格、列宽拖拽、
 * 图片整体选中、角手柄缩放、删除。结果以编辑器 DOM (#wo-writer-active-page) 校验。
 */

const VIEW = ".wo-typo-pageview";
const SOURCE = "#wo-writer-active-page";
const CLONE_TABLE = `${VIEW} table.wo-typo-opaque`;
/** 1×1 灰色 PNG，以 120×80 显示。 */
const GRAY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN8+R8AAtcB6oaHtZcAAAAASUVORK5CYII=";

async function openPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
}

async function clickInside(locator: Locator, dx = 0.5): Promise<void> {
  const box = await stableBox(locator);
  await locator.page().mouse.click(box.x + box.width * dx, box.y + box.height / 2);
}

function sourceCell(page: Page, row: number, col: number): Locator {
  return page.locator(`${SOURCE} table tr`).nth(row).locator("td, th").nth(col);
}

function cloneCellText(page: Page, text: string): Locator {
  return page.locator(`${CLONE_TABLE} td, ${CLONE_TABLE} th`, { hasText: text }).first();
}

test.describe("页面视图：表格", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("点击单元格后键入，文字写入编辑器中的同一单元格；功能区出现表格工具", async ({ page }) => {
    await clickInside(cloneCellText(page, "342"), 0.95);
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "object-text");
    await expect(page.locator(`${VIEW} .wo-typo-caret:not(.is-hidden)`)).toHaveCount(1);
    await page.keyboard.type("5");
    await expect(sourceCell(page, 1, 1)).toHaveText("3425");
    await expect(cloneCellText(page, "3425")).toBeVisible();
    await expect(page.locator(".ribbon-tab-btn.contextual").first()).toBeVisible();
    await page.keyboard.press("Backspace");
    await expect(sourceCell(page, 1, 1)).toHaveText("342");
  });

  test("Tab 选中下一个单元格的内容，键入即替换", async ({ page }) => {
    await clickInside(cloneCellText(page, "342"));
    await page.keyboard.press("Tab");
    await expect(page.locator(`${VIEW} .wo-typo-sel`)).not.toHaveCount(0);
    await page.keyboard.type("500");
    await expect(sourceCell(page, 1, 2)).toHaveText("500");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("1");
    await expect(sourceCell(page, 1, 1)).toHaveText("1");
  });
});

test.describe("页面视图：表格导航与列宽调整", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("方向键从正文进入表格，再从表格回到正文", async ({ page }) => {
    // 列表最后一项「……排版后的纸张。」：页眉页脚里也有“页”，这里用正文末项独有的“纸”。
    const lastItem = page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "纸" }).last();
    await clickInside(lastItem);
    const [itemBlock] = ((await page.locator(VIEW).getAttribute("data-caret")) ?? "").split(":").map(Number);
    expect(itemBlock).toBeGreaterThan(3);
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "object-text");
    await page.keyboard.type("Q");
    await expect(page.locator(`${SOURCE} table tr`).first()).toContainText("Q");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowUp");
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "text");
  });

  test("拖动单元格右边框调整列宽", async ({ page }) => {
    const head = cloneCellText(page, "项目");
    const box = await stableBox(head);
    const edgeX = box.x + box.width - 1;
    await page.mouse.move(edgeX, box.y + box.height / 2);
    await expect(page.locator(VIEW)).toHaveClass(/is-col-resize/);
    await page.mouse.down();
    await page.mouse.move(edgeX + 80, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    const width = await sourceCell(page, 0, 0).evaluate((el) => Number.parseFloat((el as HTMLElement).style.width));
    expect(width).toBeGreaterThan(box.width + 60);
    await expect.poll(async () => (await cloneCellText(page, "项目").boundingBox())?.width ?? 0).toBeGreaterThan(box.width + 60);
  });
});

test.describe("页面视图：图片", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
    await page.evaluate((src) => {
      const article = document.getElementById("wo-writer-active-page");
      const figure = document.createElement("figure");
      figure.style.cssText = "margin:14px 0;text-align:center;";
      figure.innerHTML = `<img src="${src}" style="width:120px;height:80px;" /><figcaption>图：测试</figcaption>`;
      article?.insertBefore(figure, article.querySelector("h3"));
    }, GRAY_PNG);
    await page.waitForSelector(`${VIEW} figure.wo-typo-opaque img`);
  });

  test("点击图片整体选中，显示选框；拖动角手柄缩放；Delete 删除", async ({ page }) => {
    const cloneImg = page.locator(`${VIEW} figure.wo-typo-opaque img`);
    await clickInside(cloneImg);
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "object");
    const frame = page.locator(`${VIEW} .wo-typo-objframe`);
    await expect(frame).toBeVisible();

    const grip = page.locator(`${VIEW} .wo-typo-objgrip.grip-se`);
    const g = await grip.boundingBox();
    if (!g) throw new Error("找不到缩放手柄");
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + 60, g.y + 10, { steps: 4 });
    await page.mouse.up();
    const width = await page.locator(`${SOURCE} figure img`).evaluate((el) => (el as HTMLElement).style.width);
    expect(Number.parseFloat(width)).toBeGreaterThan(160);
    await expect.poll(async () => (await cloneImg.boundingBox())?.width ?? 0).toBeGreaterThan(160);

    await page.keyboard.press("Delete");
    await expect(page.locator(`${SOURCE} figure img`)).toHaveCount(0);
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", /text/);
  });

  test("点击图注文字可直接编辑", async ({ page }) => {
    await clickInside(page.locator(`${VIEW} figure.wo-typo-opaque figcaption`), 0.6);
    await expect(page.locator(VIEW)).toHaveAttribute("data-mode", "object-text");
    await page.keyboard.press("End");
    await page.keyboard.type("一");
    await expect(page.locator(`${SOURCE} figure figcaption`)).toHaveText("图：测试一");
  });
});
