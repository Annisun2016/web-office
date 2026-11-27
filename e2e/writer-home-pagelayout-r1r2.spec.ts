import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

const VIEW = ".wo-typo-pageview";
const SOURCE = "#wo-writer-active-page";

async function openPageViewWithSeed(page: Page, bodyHtml: string): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.evaluate((html) => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = html;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, bodyHtml);
  await page.waitForTimeout(120);
}

async function selectCharsInPageView(page: Page, startChar: string, endChar: string): Promise<void> {
  const from = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: startChar }).first());
  const to = await stableBox(page.locator(`${VIEW} .wo-typo-glyph`, { hasText: endChar }).first());
  await page.mouse.move(from.x + 1, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 1, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
}

async function clickTabByName(page: Page, tabName: string): Promise<void> {
  await page.locator(".ribbon-tab-btn", { hasText: new RegExp(`^\\s*${tabName}\\s*$`) }).first().click();
}

test("护眼模式、自定义纸张背景、网格线与稿纸分层互不覆盖", async ({ page }) => {
  await openPageViewWithSeed(page, "<p>页面表面测试文字</p>");
  await clickTabByName(page, "页面布局");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="RbNewBackGroundColor"]').first().click();
  await page.locator('.wo-popup-menu .wo-color-swatch[data-color="#d9e1f2"]').click();
  await expect(page.locator(SOURCE)).toHaveCSS("background-color", "rgb(217, 225, 242)");

  await clickTabByName(page, "视图");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ProtectEyes"]').first().click();
  await expect(page.locator(SOURCE)).toHaveCSS("background-color", "rgb(199, 237, 204)");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ProtectEyes"]').first().click();
  await expect(page.locator(SOURCE)).toHaveCSS("background-color", "rgb(217, 225, 242)");

  await clickTabByName(page, "页面布局");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_Genko_Setting"]').first().click();
  const genkoDlg = page.locator("#wo-genko-dialog");
  await expect(genkoDlg).toBeVisible();
  await genkoDlg.locator('[data-object-name="cbEnableGenko"]').check();
  await genkoDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(`${VIEW} .wo-typo-genko-grid`).first()).toBeVisible();
});

test("无水印点删除水印与无目录点删除目录均静默无反插副作用", async ({ page }) => {
  await openPageViewWithSeed(page, "<h1>标题一</h1><p>正文段落</p>");
  await clickTabByName(page, "页面布局");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="WaterMarkMenuInInsertTab"]').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="DeleteWaterMarkInInsertTab"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-watermark]`)).toHaveCount(0);
  await expect(page.locator(`${VIEW} .wo-typo-watermark`)).toHaveCount(0);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertTableOfContentsPage"]').first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="RemoveTableOfContents"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-toc]`)).toHaveCount(0);
});

test("拆分按钮最近色记忆、15色高亮盘与字符底纹切换", async ({ page }) => {
  await openPageViewWithSeed(page, "<p>第一段苹果 第二段香蕉</p>");
  await clickTabByName(page, "开始");
  await selectCharsInPageView(page, "苹", "果");

  const fontColorCtrl = page.locator('.ribbon-groups-band [data-wo-ctrl-id="FontColor"]').first();
  await fontColorCtrl.locator(".ribbon-compact-caret, .ribbon-split-arrow-zone").first().click();
  await page.locator('.wo-popup-menu .wo-color-swatch[data-color="#4472c4"]').click();
  await expect(page.locator(`${SOURCE} span`, { hasText: "苹果" }).first()).toHaveCSS("color", "rgb(68, 114, 196)");

  await selectCharsInPageView(page, "香", "蕉");
  await fontColorCtrl.click();
  await expect(page.locator(`${SOURCE} span`, { hasText: "香蕉" }).first()).toHaveCSS("color", "rgb(68, 114, 196)");

  const hlCtrl = page.locator('.ribbon-groups-band [data-wo-ctrl-id="HighlightColor"]').first();
  await hlCtrl.locator(".ribbon-compact-caret, .ribbon-split-arrow-zone").first().click();
  await expect(page.locator(".wo-popup-menu .wo-color-swatch")).toHaveCount(15);
  await page.locator('.wo-popup-menu .wo-color-swatch[data-color="#00ff00"]').click();

  await selectCharsInPageView(page, "第", "段");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CharacterShadingRainbow"]').first().click();
  await expect(page.locator(".wo-popup-menu")).toHaveCount(0);
  await expect(page.locator(`${SOURCE} [data-wo-char-shading="1"]`)).toHaveCount(1);
});

test("字体框宽高与非法字号回滚、FontEffects 修正及快捷键联动", async ({ page }) => {
  await openPageViewWithSeed(page, "<p>示例文本 Hello   World</p>");
  await clickTabByName(page, "开始");
  const fontBox = page.locator('.ribbon-groups-band [data-wo-ctrl-id="FontNameInHomeTab"]').first();
  expect((await stableBox(fontBox)).width).toBeGreaterThanOrEqual(130);
  await expect(fontBox.locator("input")).toHaveValue("宋体");

  const sizeInput = page.locator('.ribbon-groups-band [data-wo-ctrl-id="FontSize"] input').first();
  await sizeInput.fill("五号");
  await sizeInput.press("Enter");
  await sizeInput.fill("9999");
  await sizeInput.press("Enter");
  await page.locator("#wo-native-modal button").first().click();
  await expect(sizeInput).toHaveValue("五号");

  await selectCharsInPageView(page, "示", "本");
  const modKey = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.press(`${modKey}+e`);
  await expect(page.locator(`${SOURCE} p`).first()).toHaveCSS("text-align", "center");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id*="FormatPainter"]').first().click();
  await expect(page.locator(SOURCE)).toHaveClass(/format-painter-active/);
  await page.keyboard.press("Escape");
  await expect(page.locator(SOURCE)).not.toHaveClass(/format-painter-active/);
});

test("段落布局内联行距框、1~9级目录与表格全选保留首尾表格", async ({ page }) => {
  await openPageViewWithSeed(page, "<table><tr><td>头</td></tr></table><p>正文测试</p><table><tr><td>尾</td></tr></table>");
  await clickTabByName(page, "开始");
  await selectCharsInPageView(page, "正", "试");
  const modKey = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.press(`${modKey}+a`);
  await expect(page.locator(`${VIEW} .wo-typo-sel`)).toHaveCount(3);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_ShowHideEditMark"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /段落布局/ }).first().click();
  await clickTabByName(page, "段落布局");

  const tocSelect = page.locator('.ribbon-groups-band [data-wo-ctrl-id="TOCLevelCbx"] select[data-wo-combo="toc-level"]').first();
  await expect(tocSelect).toBeVisible();
  await tocSelect.selectOption("7");
  await expect(page.locator(`${SOURCE} p[data-wo-outline-level="7"]`)).toHaveCount(1);

  const lsInput = page.locator('.ribbon-groups-band [data-wo-ctrl-id="ChangeLineSpacing"] input[data-wo-combo="line-spacing"]').first();
  await lsInput.fill("1.75");
  await lsInput.press("Enter");
  await expect(page.locator(`${SOURCE} p[data-wo-outline-level="7"]`)).toHaveCSS("line-height", /1\.75|24\.5px/);
});
