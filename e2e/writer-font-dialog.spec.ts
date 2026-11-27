import { expect, test, type Page } from "@playwright/test";

/** 开始 → 设置 → 字体 对话框（docs/writer-provenance.json 的 Font 条目）。 */

async function openFontDialog(page: Page, tabLabel: string, itemRegex: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf(tabLabel)).click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="DetailedSettingsList_Home"]').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemRegex }).first().click();
}

async function selectFirstParagraph(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<p>字体对话框测试 Font</p><p>第二段</p>";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    const para = el.querySelector("p");
    if (!para) return;
    const range = document.createRange();
    range.selectNodeContents(para);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
}

test("字体对话框：设置字体、字形、字号、下划线、效果与字符间距并写回所选文字", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await selectFirstParagraph(page);
  await openFontDialog(page, "开始", /^字体$/);

  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('[data-object-name="fontTab"]')).toBeVisible();
  await expect(dialog.locator('input[name="fontSizeCb"]')).toHaveValue("10.5");
  await dialog.locator('input[name="firstFontCb"]').fill("黑体");
  await dialog.locator('input[name="firstFontCb"]').dispatchEvent("change");
  await dialog.locator('select[name="fontStyleCb"]').selectOption("bold");
  await dialog.locator('input[name="fontSizeCb"]').fill("小四");
  await dialog.locator('input[name="fontSizeCb"]').dispatchEvent("change");
  await dialog.locator('[data-object-name="underlineCb"]').click();
  await dialog.locator('[data-underline-kind="double"]').click();
  await dialog.locator('[data-object-name="strikeChk"]').check();
  await dialog.locator('[data-object-name="dbStrikeChk"]').check();
  await expect(dialog.locator('[data-object-name="strikeChk"]')).not.toBeChecked();
  await dialog.locator('[data-object-name="smallCapChk"]').check();

  await dialog.locator('[data-object-name="mainTabWidget"] button').nth(1).click();
  await expect(dialog.locator('[data-object-name="spacingTab"]')).toBeVisible();
  await dialog.locator('select[name="spacingCb"]').selectOption("expanded");
  await dialog.locator('input[name="spacingValueSpin"]').fill("2");
  await dialog.locator('input[name="spacingValueSpin"]').dispatchEvent("change");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(dialog).toHaveCount(0);

  const styled = page.locator("#wo-writer-active-page p").first().locator("span").first();
  await expect(styled).toHaveCSS("font-weight", "700");
  await expect(styled).toHaveCSS("font-size", "16px");
  await expect(styled).toHaveCSS("text-decoration-line", "underline line-through");
  await expect(styled).toHaveCSS("text-decoration-style", "double");
  await expect(styled).toHaveCSS("font-variant-caps", "small-caps");
  await expect(styled).toHaveCSS("letter-spacing", "2.66667px");
  expect(await styled.evaluate((el) => getComputedStyle(el).fontFamily)).toContain("黑体");
  await expect(page.locator("#wo-writer-active-page p").nth(1).locator("span")).toHaveCount(0);

  await openFontDialog(page, "开始", /^字体$/);
  await expect(dialog.locator('input[name="fontSizeCb"]')).toHaveValue("12");
  await expect(dialog.locator('select[name="fontStyleCb"]')).toHaveValue("bold");
  await expect(dialog.locator('[data-object-name="underlineCb"]')).toHaveAttribute("data-value", "double");
  await dialog.getByRole("button", { name: "取消" }).click();
});

test("字体对话框：度量值超出范围时提示并保留对话框，英文界面词条切换", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await selectFirstParagraph(page);
  await openFontDialog(page, "开始", /^字体$/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await dialog.locator('[data-object-name="mainTabWidget"] button').nth(1).click();
  await dialog.locator('select[name="positionCb"]').selectOption("raised");
  await dialog.locator('input[name="positionValueSpin"]').fill("2000");
  await dialog.locator('input[name="positionValueSpin"]').dispatchEvent("change");
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-native-modal")).toContainText("度量值必须介于 0 磅 和 1584 磅 之间");
  await page.locator("#wo-native-modal").getByRole("button").first().click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "取消" }).click();

  await page.locator('select[data-wo-lang-switcher="1"]').selectOption("en-US");
  await selectFirstParagraph(page);
  await openFontDialog(page, "Home", /^Font$/);
  await expect(dialog).toContainText("Asian text font:");
  await expect(dialog).toContainText("Double strikethrough");
  await expect(dialog.locator('input[name="secondFontCb"]')).not.toHaveValue("");
  await dialog.getByRole("button", { name: "Cancel" }).click();
});
