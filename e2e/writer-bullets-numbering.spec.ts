import { expect, test, type Page } from "@playwright/test";

/** 开始 → 项目符号 / 编号 → 自定义项目符号 / 其他编号（docs/writer-provenance.json 的 MoreBullets 条目）。 */

async function openHomeDropdownItem(page: Page, ctrlId: string, itemRegex: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("开始")).click();
  const ctrl = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const caret = ctrl.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await caret.count()) > 0) await caret.first().click();
  else await ctrl.click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemRegex }).first().click();
}

async function seedParagraphs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<p>第一项</p><p>第二项</p><p>段后正文</p>";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    const paras = el.querySelectorAll("p");
    const range = document.createRange();
    range.setStart(paras[0], 0);
    range.setEnd(paras[1], 1);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await seedParagraphs(page);
});

test("自定义项目符号：项目符号页为原版 7 个符号，选择后按原版缩进（左 420 缇、悬挂 420 缇）应用", async ({ page }) => {
  await openHomeDropdownItem(page, "DocerBullets", /^自定义项目符号$/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('[data-object-name="tab_bul"]')).toBeVisible();
  await expect(dialog.locator('[data-object-name="grid_bul"] .wo-list-preset-cell')).toHaveCount(8);
  await dialog.locator('[data-object-name="grid_bul"] [data-preset-key="bullet-custom:❖"]').click();
  await dialog.getByRole("button", { name: "确定" }).click();
  const list = page.locator("#wo-writer-active-page ul");
  await expect(list).toHaveAttribute("data-wo-list", "bullet-custom");
  expect(await list.evaluate((el) => el.style.listStyleType)).toContain("❖");
  await expect(list).toHaveCSS("padding-left", "27.9685px");
  await expect(list).toHaveCSS("list-style-position", "outside");
  await expect(list.locator("li")).toHaveCount(2);
  await expect(page.locator("#wo-writer-active-page > p")).toHaveText("段后正文");
});

test("自定义项目符号列表：选择符号、修改文字缩进位置并应用", async ({ page }) => {
  await openHomeDropdownItem(page, "DocerBullets", /^自定义项目符号$/);
  await page.locator('#wo-writer-form-dialog [data-object-name="btn_custom_bul"]').click();
  const custom = page.locator("#wo-customize-bullet-dialog");
  await custom.locator('[data-object-name="radioControl_6"]').click();
  await custom.locator('[data-object-name="btnCharacter"]').click();
  await custom.locator('input[name="bulletCharacterInput"]').fill("◎");
  await custom.locator('input[name="ucTextPosition"]').fill("1.5");
  await custom.locator('input[name="ucTextPosition"]').dispatchEvent("change");
  await custom.getByRole("button", { name: "确定" }).click();
  await expect(custom).toHaveCount(0);
  await expect(page.locator("#wo-writer-form-dialog")).toHaveCount(0);
  const list = page.locator("#wo-writer-active-page ul");
  await expect(list).toHaveAttribute("data-wo-list", "bullet-custom");
  expect(await list.evaluate((el) => el.style.listStyleType)).toContain("◎");
  await expect(list).toHaveCSS("padding-left", "56.6929px");
});

test("其他编号：在编号页选择样式，继续前一列表时合并编号", async ({ page }) => {
  await openHomeDropdownItem(page, "Numbering", /^其他编号$/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await expect(dialog.locator('[data-object-name="tab_numb"]')).toBeVisible();
  await expect(dialog.locator('[data-object-name="grid_numb"] .wo-list-preset-cell')).toHaveCount(10);
  await dialog.locator('[data-object-name="grid_numb"] [data-style-code="num-cn-fullparen"]').click();
  await dialog.getByRole("button", { name: "确定" }).click();
  const firstList = page.locator("#wo-writer-active-page ol");
  await expect(firstList).toHaveAttribute("data-wo-list", "num-cn-fullparen");
  await expect(firstList).toHaveCSS("list-style-position", "inside");
  await expect(firstList.locator("li").first()).toHaveCSS("list-style-type", "wo-num-chinese-fullparen");

  await page.evaluate(() => {
    const para = document.querySelector("#wo-writer-active-page > p");
    if (!para) return;
    const range = document.createRange();
    range.selectNodeContents(para);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await openHomeDropdownItem(page, "Numbering", /^其他编号$/);
  await dialog.locator('[data-object-name="grid_numb"] [data-style-code="num-cn-fullparen"]').click();
  await dialog.locator('[data-object-name="rdbtn_continue_numb"]').check();
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page ol")).toHaveCount(1);
  await expect(page.locator("#wo-writer-active-page ol li")).toHaveCount(3);
});

test("自定义编号列表：切换编号样式、修改编号格式与起始编号并应用", async ({ page }) => {
  await openHomeDropdownItem(page, "Numbering", /^其他编号$/);
  await page.locator('#wo-writer-form-dialog [data-object-name="btn_custom_numb"]').click();
  const custom = page.locator("#wo-customize-numbered-dialog");
  await expect(custom.locator('[data-object-name="CustomizeNumberedList"]')).toBeVisible();
  await custom.locator('select[name="numberStyleComboBox"]').selectOption("0");
  await custom.locator('input[name="numberFormatEdit"]').fill("[%1]");
  await custom.locator('input[name="startAtSpinBox"]').fill("5");
  await custom.getByRole("button", { name: "确定" }).click();
  await expect(custom).toHaveCount(0);
  await expect(page.locator("#wo-writer-form-dialog")).toHaveCount(0);
  const items = page.locator("#wo-writer-active-page ol li");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAttribute("data-wo-outline-marker", "[5] ");
  await expect(items.nth(1)).toHaveAttribute("data-wo-outline-marker", "[6] ");
});

test("多级编号：原版 10 套预设，应用后通过增加缩进切换列表级别并重算编号", async ({ page }) => {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<p>总论</p><p>分项</p><p>结论</p>";
    const paras = el.querySelectorAll("p");
    const range = document.createRange();
    range.setStart(paras[0], 0);
    range.setEnd(paras[2], 1);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await openHomeDropdownItem(page, "Numbering", /^其他编号$/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await dialog.locator('button[data-tab="outline"]').click();
  await expect(dialog.locator('[data-object-name="tab_out"]')).toBeVisible();
  await expect(dialog.locator('[data-object-name="grid_out"] .wo-list-preset-cell')).toHaveCount(11);
  await dialog.locator('[data-object-name="grid_out"] [data-preset-key="outline-5"]').click();
  await dialog.getByRole("button", { name: "确定" }).click();

  const items = page.locator('#wo-writer-active-page ol[data-wo-list="outline"] li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAttribute("data-wo-outline-marker", "1.  ");
  await expect(items.nth(1)).toHaveAttribute("data-wo-outline-marker", "2.  ");

  await page.evaluate(() => {
    const secondLi = document.querySelectorAll('#wo-writer-active-page ol[data-wo-list="outline"] li')[1];
    if (!secondLi) return;
    const range = document.createRange();
    range.selectNodeContents(secondLi);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="IncreaseIndent"]').first().click();
  await expect(items.nth(0)).toHaveAttribute("data-wo-outline-marker", "1.  ");
  await expect(items.nth(1)).toHaveAttribute("data-wo-outline-marker", "1.1.  ");
  await expect(items.nth(2)).toHaveAttribute("data-wo-outline-marker", "2.  ");
});

test("多级编号链接标题样式、自定义多级编号起始值及页面视图同步渲染", async ({ page }) => {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = "<h1>绪论</h1><h2>研究背景</h2><h1>方法</h1>";
    const first = el.querySelector("h1");
    if (!first) return;
    const range = document.createRange();
    range.selectNodeContents(first);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await openHomeDropdownItem(page, "Numbering", /^其他编号$/);
  const dialog = page.locator("#wo-writer-form-dialog");
  await dialog.locator('button[data-tab="outline"]').click();
  await dialog.locator('[data-object-name="grid_out"] [data-preset-key="outline-10"]').click();
  await dialog.getByRole("button", { name: "确定" }).click();

  const h1List = page.locator("#wo-writer-active-page h1");
  const h2 = page.locator("#wo-writer-active-page h2");
  await expect(h1List.nth(0)).toHaveAttribute("data-wo-heading-marker", "第一章 ");
  await expect(h2).toHaveAttribute("data-wo-heading-marker", "1.1. ");
  await expect(h1List.nth(1)).toHaveAttribute("data-wo-heading-marker", "第二章 ");

  await openHomeDropdownItem(page, "Numbering", /^其他编号$/);
  await expect(dialog.locator('[data-object-name="tab_out"]')).toBeVisible();
  await dialog.locator('[data-object-name="btn_custom_out"]').click();
  const outlineDlg = page.locator("#wo-customize-outline-dialog");
  await expect(outlineDlg.locator('[data-object-name="DlgOutlineNumber"]')).toBeVisible();
  await outlineDlg.locator('input[name="sbStartAt"]').fill("3");
  await outlineDlg.getByRole("button", { name: "确定" }).click();
  await expect(h1List.nth(0)).toHaveAttribute("data-wo-heading-marker", "第三章 ");
  await expect(h2).toHaveAttribute("data-wo-heading-marker", "3.1. ");
  await expect(h1List.nth(1)).toHaveAttribute("data-wo-heading-marker", "第四章 ");
});
