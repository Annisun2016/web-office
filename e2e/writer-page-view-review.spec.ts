import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 页面视图中的修订追踪、修订栏，以及下划线 / 删除线 / 突出显示的绘制。 */

const VIEW = ".wo-typo-pageview";
const SOURCE = "#wo-writer-active-page";

async function openPageView(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
}

async function clickBeforeGlyph(page: Page, text: string): Promise<void> {
  const box = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: text }).first());
  await page.mouse.click(box.x + 1, box.y + box.height / 2);
}

/** 审阅 → 修订 (下拉按钮) → 菜单项「修订」。 */
async function toggleTrackChanges(page: Page): Promise<void> {
  await page.locator(".ribbon-tab-btn", { hasText: /^\s*审阅\s*$/ }).first().click();
  await page.locator('[data-wo-ctrl-id="sp_TrackChanges"]').click();
  await page.locator("[class*=menu] button, [class*=menu-item]").filter({ hasText: /^\s*修订\s*Ctrl/ }).first().click();
  await expect(page.locator("#wo-track-changes-badge")).toBeVisible();
}

test.describe("页面视图：修订", () => {
  test.beforeEach(async ({ page }) => {
    await openPageView(page);
  });

  test("开启修订后键入记为插入修订，纸张右侧出现修订卡片；接受后修订标记消失", async ({ page }) => {
    await toggleTrackChanges(page);
    await clickBeforeGlyph(page, "份");
    await page.keyboard.type("新增");
    await expect(page.locator(`${SOURCE} ins.wo-rev-ins`)).toHaveText("新增");
    const card = page.locator(`${VIEW} .wo-typo-review-rail .wo-rev-card`);
    await expect(card).toHaveCount(1);
    // 卡片与修订所在行大致同高 (字体加载完成后的重排可能稍晚，轮询到稳定)。
    const cardOffset = async (): Promise<number> => {
      const glyph = await page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "新" }).first().boundingBox();
      const cardBox = await card.boundingBox();
      return Math.abs((cardBox?.y ?? 0) - (glyph?.y ?? 999));
    };
    await expect.poll(cardOffset).toBeLessThan(30);
    // 插入修订绘制为下划线。
    await expect(page.locator(`${VIEW} .wo-typo-underline`)).not.toHaveCount(0);

    await card.locator(".wo-rev-mini-btn.accept").click();
    await expect(page.locator(`${SOURCE} ins.wo-rev-ins`)).toHaveCount(0);
    await expect(page.locator(`${SOURCE} > p`).first()).toContainText("这是一新增份");
    await expect(page.locator(`${VIEW} .wo-typo-review-rail`)).toHaveCount(0);
  });

  test("开启修订后退格记为删除修订 (删除线)，文字保留", async ({ page }) => {
    await toggleTrackChanges(page);
    await clickBeforeGlyph(page, "份");
    await page.keyboard.press("Backspace");
    await expect(page.locator(`${SOURCE} del.wo-rev-del`)).toHaveText("一");
    await expect(page.locator(`${VIEW} .wo-typo-strike`)).not.toHaveCount(0);
  });
});

test.describe("页面视图：文字装饰", () => {
  test("下划线、删除线、突出显示画在对应文字处", async ({ page }) => {
    await openPageView(page);
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.innerHTML = '<u>下划线</u>普通<s>删除线</s>普通<span style="background-color: rgb(255, 255, 0);">高亮文字</span>';
      document.getElementById("wo-writer-active-page")?.insertBefore(p, document.querySelector("#wo-writer-active-page > hr"));
    });
    const underline = page.locator(`${VIEW} .wo-typo-underline`);
    await expect(underline).toHaveCount(1);
    await expect(page.locator(`${VIEW} .wo-typo-strike`)).toHaveCount(1);
    const highlight = page.locator(`${VIEW} .wo-typo-highlight`);
    await expect(highlight).toHaveCount(1);
    await expect(highlight).toHaveCSS("background-color", "rgb(255, 255, 0)");
    // 下划线宽度 = 三个字；位于“下”字的下方。
    const u = await stableBox(underline);
    const g = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: "划" }).first());
    expect(u.width).toBeGreaterThan(g.width * 2.5);
    expect(u.y).toBeGreaterThan(g.y + g.height * 0.5);
  });
});
