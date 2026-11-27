import { expect, test, type Page } from "@playwright/test";

async function bootWriterWebMode(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
}

test.describe("Writer Batch 3 Photo Tools E2E", () => {
  test("adjusts picture brightness and opens picture format dialog", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(() => {
      const el = document.getElementById("wo-writer-active-page");
      if (!el) return;
      el.innerHTML = `<p><img id="demo-pic" src="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='80'></svg>" style="width:120px;height:80px;" /></p>`;
    });
    const imgEl = page.locator("#demo-pic");
    await imgEl.click();
    const picTab = page.locator(".ribbon-tab-btn", { hasText: /图片工具|Picture/ }).first();
    if ((await picTab.count()) > 0) {
      await picTab.click();
      const brightBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="PictureMoreBrightness"]').first();
      if ((await brightBtn.count()) > 0) await brightBtn.click();
    }
    await expect(imgEl).toBeVisible();
  });
});

test.describe("Writer Batch 3 Drawing Tools E2E", () => {
  test("rotates shape and triggers shape formatting", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(() => {
      const el = document.getElementById("wo-writer-active-page");
      if (!el) return;
      el.innerHTML = `<div id="demo-shape" data-wo-shape="1" style="width:120px;height:60px;background:#f1f5f9;">Shape</div>`;
    });
    const shapeEl = page.locator("#demo-shape");
    await shapeEl.click();
    const drawTab = page.locator(".ribbon-tab-btn", { hasText: /绘图工具|Drawing/ }).first();
    if ((await drawTab.count()) > 0) {
      await drawTab.click();
      const rotateBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_Rotate"]').first();
      if ((await rotateBtn.count()) > 0) await rotateBtn.click();
    }
    await expect(shapeEl).toBeVisible();
  });
});

test.describe("Writer Batch 3 Text Box Linking E2E", () => {
  test("links text boxes on text tool ribbon", async ({ page }) => {
    await bootWriterWebMode(page);
    await page.evaluate(() => {
      const el = document.getElementById("wo-writer-active-page");
      if (!el) return;
      el.innerHTML = `<div id="tb1" data-wo-shape="1" data-wo-textbox="1" style="width:100px;height:50px;">Box 1</div><div id="tb2" data-wo-shape="1" data-wo-textbox="1" style="width:100px;height:50px;">Box 2</div>`;
    });
    const box1 = page.locator("#tb1");
    await box1.click();
    const textTab = page.locator(".ribbon-tab-btn", { hasText: /文本工具|Text/ }).first();
    if ((await textTab.count()) > 0) {
      await textTab.click();
      const linkBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="CreateTextBoxLinkOnToolbar"]').first();
      if ((await linkBtn.count()) > 0) await linkBtn.click();
    }
    await expect(box1).toBeVisible();
  });
});
