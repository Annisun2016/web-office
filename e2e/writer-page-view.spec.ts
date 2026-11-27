import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/**
 * 页面视图 (排版引擎纸张即编辑界面)：点击定位、键入、输入法组字、删除、回车分段、方向键、拖选、加粗、视图切换。
 * 编辑结果以隐藏的编辑器 DOM (#wo-writer-active-page，文档模型) 为准校验。
 */

const VIEW = ".wo-typo-pageview";
const SOURCE = "#wo-writer-active-page";

async function openPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
}

async function caret(page: Page): Promise<[number, number]> {
  const raw = (await page.locator(VIEW).getAttribute("data-caret")) ?? "";
  const [block, offset] = raw.split(":").map(Number);
  return [block, offset];
}

/** 示例文档第二段 (块 1) 的文字。 */
async function secondParagraphText(page: Page): Promise<string> {
  return page.locator(`${SOURCE} > p`).first().innerText();
}

/** 点在某个字形左边缘稍右处：光标落在该字之前。 */
async function clickBeforeGlyph(page: Page, text: string, nth = 0): Promise<void> {
  const box = await stableBox(page.locator(".wo-typo-glyph", { hasText: text }).nth(nth));
  if (!box) throw new Error(`找不到字形 ${text}`);
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
}

test.describe("页面视图编辑：基础键入与组字", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("引擎纸张替代编辑器显示；编辑器隐藏但仍在排版", async ({ page }) => {
    await expect(page.locator(`${VIEW} .wo-typo-page`).first()).toBeVisible();
    const source = page.locator(SOURCE);
    await expect(source).toHaveClass(/wo-typo-source/);
    await expect(source).toHaveCSS("opacity", "0");
    expect(Number(await page.locator(VIEW).getAttribute("data-page-count"))).toBeGreaterThanOrEqual(1);
  });

  test("点击定位后键入，文字进入编辑器 DOM 并重新排版", async ({ page }) => {
    await clickBeforeGlyph(page, "这");
    const [block, offset] = await caret(page);
    expect(offset).toBe(0);
    await page.keyboard.type("AB测试");
    expect(await secondParagraphText(page)).toMatch(/^AB测试这是一份示例文档/);
    expect(await caret(page)).toEqual([block, 4]);
    await expect(page.locator(".wo-typo-glyph", { hasText: "测" })).toHaveCount(1);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect(await secondParagraphText(page)).toMatch(/^AB这是/);
  });
});

async function verifyImeCompositionFlow(page: Page): Promise<void> {
  await clickBeforeGlyph(page, "这");
  const cdp = await page.context().newCDPSession(page);
  const glyphBox = await stableBox(page.locator(".wo-typo-glyph", { hasText: "这" }).first());
  await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await expect(page.locator(VIEW)).toHaveClass(/is-composing/);
  const centerY = (b: { y: number; height: number } | null): number => (b ? b.y + b.height / 2 : -100);
  const inputBox = await page.locator(".wo-typo-input").boundingBox();
  expect(Math.abs((inputBox?.x ?? 0) - (glyphBox?.x ?? -100))).toBeLessThan(3);
  expect(Math.abs(centerY(inputBox) - centerY(glyphBox))).toBeLessThan(4);
  await page.waitForTimeout(500);
  const composition = page.locator(".wo-typo-composition");
  await expect(composition).toHaveText("zhong");
  const compBox = await composition.boundingBox();
  expect(Math.abs((compBox?.x ?? 0) - (glyphBox?.x ?? -100))).toBeLessThan(3);
  expect(compBox?.width ?? 999).toBeGreaterThan(20);
  expect(compBox?.width ?? 999).toBeLessThan(80);
  expect(await secondParagraphText(page)).toMatch(/^这是/);
  await cdp.send("Input.insertText", { text: "中文" });
  await expect(page.locator(VIEW)).not.toHaveClass(/is-composing/);
  await expect(composition).toBeHidden();
  expect(await secondParagraphText(page)).toMatch(/^中文这是/);
}

test.describe("页面视图编辑：输入法与分段选区", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("输入法组字：组字期间不写入文档，上屏后一次插入", async ({ page }) => {
    await verifyImeCompositionFlow(page);
  });

  test("回车分段、方向键跨行、Shift 选择后删除", async ({ page }) => {
    const paragraphsBefore = await page.locator(`${SOURCE} > p`).count();
    await clickBeforeGlyph(page, "这");
    await page.keyboard.press("Enter");
    expect(await page.locator(`${SOURCE} > p`).count()).toBe(paragraphsBefore + 1);
    const [blockAfterEnter, offsetAfterEnter] = await caret(page);
    expect(offsetAfterEnter).toBe(0);

    await page.keyboard.press("ArrowDown");
    const [blockDown, offsetDown] = await caret(page);
    expect(blockDown).toBe(blockAfterEnter);
    expect(offsetDown).toBeGreaterThan(10);

    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.locator(".wo-typo-sel")).not.toHaveCount(0);
    await page.keyboard.press("Delete");
    const text = await page.locator(`${SOURCE} > p`).nth(1).innerText();
    expect(text.startsWith("一份示例文档")).toBe(true);
  });
});

async function dragSelectAndBoldSampleText(page: Page): Promise<void> {
  const from = await stableBox(page.locator(".wo-typo-glyph", { hasText: "示" }).first());
  const to = await stableBox(page.locator(".wo-typo-glyph", { hasText: "档" }).first());
  if (!from || !to) throw new Error("找不到字形");
  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 1, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".wo-typo-sel")).not.toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+b");
}

test.describe("页面视图编辑：格式撤销与视图切换", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("拖选后 Ctrl/⌘+B 加粗", async ({ page }) => {
    await dragSelectAndBoldSampleText(page);
    const boldText = await page.locator(`${SOURCE} b, ${SOURCE} strong`).first().innerText();
    expect(boldText).toBe("示例文档");
  });

  test("撤销 (整篇重新渲染) 后光标留在原处", async ({ page }) => {
    await clickBeforeGlyph(page, "份");
    const before = await page.locator(VIEW).getAttribute("data-caret");
    await page.keyboard.press("Shift+ArrowRight");
    await page.locator(".ribbon-tab-btn", { hasText: /^\s*开始\s*$/ }).first().click();
    await page.locator('[data-wo-ctrl-id="Bold"]').first().click();
    await expect(page.locator(`${SOURCE} > p`).first().locator("b, strong")).toHaveText("份");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.locator(`${SOURCE} > p`).first().locator("b, strong")).toHaveCount(0);
    await expect(page.locator(`${VIEW}[data-ready="1"]`)).toHaveCount(1);
    const [block, offset] = ((await page.locator(VIEW).getAttribute("data-caret")) ?? "").split(":").map(Number);
    const [b0, o0] = (before ?? "").split(":").map(Number);
    expect(block).toBe(b0);
    expect(offset).toBe(o0 + 1);
    await page.keyboard.type("X");
    await expect(page.locator(`${SOURCE} > p`).first()).toContainText("这是一份X示例");
  });

  test("状态栏切换到 Web 版式：编辑器恢复可见，页面视图移除", async ({ page }) => {
    await page.locator('[data-wo-view-mode="web"]').click();
    await expect(page.locator(VIEW)).toHaveCount(0);
    await expect(page.locator(SOURCE)).not.toHaveClass(/wo-typo-source/);
    await page.locator('[data-wo-view-mode="page"]').click();
    await expect(page.locator(`${VIEW}[data-ready="1"]`)).toHaveCount(1);
  });
});
