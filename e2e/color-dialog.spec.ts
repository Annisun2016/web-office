import { expect, test, type Page } from "@playwright/test";

/** 通用颜色对话框（docs/writer-provenance.json 的 ColorDialog 条目）。 */

async function openTab(page: Page, label: string): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf(label)).click();
}

async function openColorPopup(page: Page, ctrlId: string): Promise<void> {
  const ctrl = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const caret = ctrl.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await caret.count()) > 0) await caret.first().click();
  else await ctrl.click();
  await expect(page.locator(".wo-popup-menu")).toBeVisible();
}

async function selectFirstParagraph(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<p>颜色对话框测试</p>";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    const range = document.createRange();
    range.selectNodeContents(el.querySelector("p") as HTMLElement);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
}

async function applyHexInDialog(page: Page, hex: string): Promise<void> {
  const dialog = page.locator("#wo-color-dialog");
  await expect(dialog.locator('[data-object-name="KColorDialog"]')).toBeVisible();
  await dialog.getByRole("button", { name: "高级" }).click();
  await dialog.locator('input[name="editHex"]').fill(hex);
  await expect(dialog.locator('[data-role="new-color"]')).toHaveCSS("background-color", /rgb/);
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(dialog).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
});

test("字体颜色 → 其他颜色：在高级页输入十六进制颜色后写回所选文字", async ({ page }) => {
  await selectFirstParagraph(page);
  await openTab(page, "开始");
  await openColorPopup(page, "FontColor");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^其他颜色$/ }).click();
  const dialog = page.locator("#wo-color-dialog");
  await dialog.getByRole("button", { name: "高级" }).click();
  await dialog.locator('select[name="cbColorMode"]').selectOption("hsl");
  await expect(dialog).toContainText("饱和度(S):");
  await applyHexInDialog(page, "1E90FF");
  await expect(page.locator("#wo-writer-active-page p span").first()).toHaveCSS("color", "rgb(30, 144, 255)");
});

test("页面布局 → 背景 → 其他填充颜色：双击色盘颜色直接应用为页面背景", async ({ page }) => {
  await openTab(page, "页面布局");
  await openColorPopup(page, "RbNewBackGroundColor");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^其他填充颜色$/ }).click();
  const dialog = page.locator("#wo-color-dialog");
  const swatch = dialog.locator(".wo-color-dialog-swatch").nth(3);
  const hex = (await swatch.getAttribute("data-color")) ?? "";
  await swatch.dblclick();
  await expect(dialog).toHaveCount(0);
  const expected = await page.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, hex);
  await expect(page.locator("#wo-writer-active-page")).toHaveCSS("background-color", expected);
});

test("字体对话框中选「更多颜色」打开颜色对话框，确定后字体对话框仍保留", async ({ page }) => {
  await selectFirstParagraph(page);
  await openTab(page, "开始");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="DetailedSettingsList_Home"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^字体$/ }).first().click();
  const fontDialog = page.locator("#wo-writer-form-dialog");
  await fontDialog.locator('select[name="fontColorCb"]').selectOption("custom");
  await applyHexInDialog(page, "FF0000");
  await expect(fontDialog).toBeVisible();
  await expect(fontDialog.locator('[data-object-name="fontColorCbSwatch"]')).toHaveCSS("background-color", "rgb(255, 0, 0)");
  await fontDialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page p span").first()).toHaveCSS("color", "rgb(255, 0, 0)");
});

async function pickMoreColor(page: Page, ctrlId: string, itemRegex: RegExp, hex: string): Promise<void> {
  await openColorPopup(page, ctrlId);
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemRegex }).first().click();
  await applyHexInDialog(page, hex);
}

test("表格样式 → 表格边框颜色 → 其他轮廓颜色：所有单元格边框改为所选颜色", async ({ page }) => {
  await page.locator("#wo-writer-active-page td").first().click();
  await openTab(page, "表格样式");
  await pickMoreColor(page, "TableBorderColor", /^其他轮廓颜色$/, "008000");
  await expect(page.locator("#wo-writer-active-page table").first().locator("td").last()).toHaveCSS("border-top-color", "rgb(0, 128, 0)");
});

test("绘图工具 → 文本填充 / 文本轮廓 → 其他颜色：作用于选中形状中的文字", async ({ page }) => {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.insertAdjacentHTML("afterbegin", '<div data-wo-shape="1" style="width:160px;height:70px;border:1px solid #334155;">形状文字</div>');
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const shape = page.locator("#wo-writer-active-page [data-wo-shape]").first();
  await shape.click();
  await openTab(page, "绘图工具");
  await pickMoreColor(page, "TextFill", /^其他字体颜色$/, "800080");
  await expect(shape).toHaveCSS("color", "rgb(128, 0, 128)");
  await shape.click();
  await openTab(page, "绘图工具");
  await pickMoreColor(page, "FontOutLine", /^其他轮廓颜色$/, "FFA500");
  expect(await shape.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-text-stroke-color"))).toBe("rgb(255, 165, 0)");
});

test("画笔 → 颜色 → 其他颜色：设为当前画笔颜色", async ({ page }) => {
  await openTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawEnter"]').first().click();
  await openTab(page, "画笔");
  await pickMoreColor(page, "InkDrawColorGallery", /^其他颜色$/, "123456");
  await expect(page.locator("#wo-writer-active-page [data-wo-ink-tool]").first()).toHaveAttribute("data-wo-ink-tool", /#123456$/);
});

test("字体颜色 → 取色器：屏幕取色后写回所选文字；浏览器不支持时提示", async ({ page }) => {
  await page.addInitScript(() => {
    class FakeEyeDropper {
      open(): Promise<{ sRGBHex: string }> {
        return Promise.resolve({ sRGBHex: "#abcdef" });
      }
    }
    Object.defineProperty(window, "EyeDropper", { value: FakeEyeDropper, configurable: true });
  });
  await page.reload();
  await page.waitForSelector("#wo-writer-active-page");
  await selectFirstParagraph(page);
  await openTab(page, "开始");
  await openColorPopup(page, "FontColor");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^取色器$/ }).click();
  await expect(page.locator("#wo-writer-active-page p span").first()).toHaveCSS("color", "rgb(171, 205, 239)");

  await page.evaluate(() => { Reflect.deleteProperty(window, "EyeDropper"); });
  await openColorPopup(page, "FontColor");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^取色器$/ }).click();
  await expect(page.locator(".wo-toast-banner")).toContainText("当前浏览器不支持屏幕取色器");
});

test("取色器：页面背景、形状填充 / 轮廓 / 文本轮廓与画笔颜色", async ({ page }) => {
  await page.addInitScript(() => {
    class FakeEyeDropper {
      open(): Promise<{ sRGBHex: string }> {
        return Promise.resolve({ sRGBHex: "rgb(18, 52, 86)" });
      }
    }
    Object.defineProperty(window, "EyeDropper", { value: FakeEyeDropper, configurable: true });
  });
  await page.reload();
  await page.waitForSelector("#wo-writer-active-page");
  const pickSnap = async (ctrlId: string): Promise<void> => {
    await openColorPopup(page, ctrlId);
    await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^取色器$/ }).first().click();
  };
  await openTab(page, "页面布局");
  await pickSnap("RbNewBackGroundColor");
  await expect(page.locator("#wo-writer-active-page")).toHaveCSS("background-color", "rgb(18, 52, 86)");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    el?.insertAdjacentHTML("afterbegin", '<div data-wo-shape="1" style="width:160px;height:70px;border:1px solid #334155;">形状文字</div>');
    el?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const shape = page.locator("#wo-writer-active-page [data-wo-shape]").first();
  for (const ctrlId of ["FillColorInDrawingToolTab", "LineColorInDrawingToolTab", "FontOutLine"]) {
    await shape.click();
    await openTab(page, "绘图工具");
    await pickSnap(ctrlId);
  }
  await expect(shape).toHaveCSS("background-color", "rgb(18, 52, 86)");
  await expect(shape).toHaveCSS("border-top-color", "rgb(18, 52, 86)");
  expect(await shape.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-text-stroke-color"))).toBe("rgb(18, 52, 86)");

  await openTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InkDrawEnter"]').first().click();
  await openTab(page, "画笔");
  await pickSnap("InkDrawColorGallery");
  await expect(page.locator("#wo-writer-active-page [data-wo-ink-tool]").first()).toHaveAttribute("data-wo-ink-tool", /#123456$/);
});
