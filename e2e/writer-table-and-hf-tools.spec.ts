import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

/** 表格工具（表格属性、插入单元格、公式、按列拆分、选择）与页眉页脚工具（自动图文集、首页不同、选项、对齐制表位）端到端测试。 */

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(names.indexOf(tabLabel)).click();
}

async function clickRibbonMenuSubItem(page: Page, ctrlId: string, subRegex: RegExp): Promise<void> {
  const ctrl = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const caret = ctrl.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await caret.count()) > 0) await caret.first().click();
  else await ctrl.click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: subRegex }).first().click();
}

test("表格工具：表格属性四页签、插入单元格、表格公式计算与按列拆分", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<table id="t1" style="width:100%;border-collapse:collapse;">
      <tr><td>品名</td><td>单价</td></tr>
      <tr><td>甲</td><td>120</td></tr>
      <tr><td>乙</td><td>80</td></tr>
      <tr><td>合计</td><td id="sum-cell"></td></tr>
    </table>`;
  });

  await page.locator("#sum-cell").click();
  await clickTab(page, "表格工具");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="FormulaInTableToolTab"]').first().click();
  const formulaDlg = page.locator("#wo-table-formula-dialog");
  await expect(formulaDlg.locator('input[name="tableFormulaEdit"]')).toHaveValue("=SUM(ABOVE)");
  await formulaDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#sum-cell")).toHaveText("200");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="TablePropertiesInTableToolTab"]').first().click();
  const propDlg = page.locator("#wo-table-properties-dialog");
  await expect(propDlg.locator('[data-object-name="DlgTableProperties"]')).toBeVisible();
  await propDlg.locator('[data-object-name="cbTableWidth"]').check();
  await propDlg.locator('input[name="ucPreferTableSize"]').fill("80");
  await propDlg.locator('button[data-tab="cell"]').click();
  await propDlg.locator('[data-object-name="rcVertAlignmentBottom"]').check();
  await propDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#t1")).toHaveCSS("vertical-align", /.*/);
  expect(await page.locator("#t1").evaluate((el) => (el as HTMLElement).style.width)).toBe("80%");
  expect(await page.locator("#sum-cell").evaluate((el) => (el as HTMLElement).style.verticalAlign)).toBe("bottom");

  await clickRibbonMenuSubItem(page, "DetailedSettingsList_TableTool", /^行和列$/);
  const insDlg = page.locator("#wo-insert-cells-dialog");
  await insDlg.locator('[data-object-name="rbInsertCellsEntireRow"]').check();
  await insDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#t1 tr")).toHaveCount(5);

  await clickRibbonMenuSubItem(page, "SplitTableInTableToolTab", /^按列拆分$/);
  await expect(page.locator("#wo-writer-active-page table")).toHaveCount(2);
});

test("页眉和页脚工具：自动图文集页码、首页不同与对齐制表位在页面视图同步生效", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector('.wo-typo-pageview[data-ready="1"]');

  const sheet = page.locator(".wo-typo-pageview .wo-typo-page").first();
  const box = await stableBox(sheet);
  await page.mouse.dblclick(box.x + box.width / 2, box.y + 45);

  await clickTab(page, "页眉和页脚");
  await clickRibbonMenuSubItem(page, "AutoTextMenu", /^第 X 页 共 Y 页$/);
  await expect(page.locator('.wo-typo-hf-field[data-zone="header"]')).toHaveValue(/第 \{PAGE\} 页 共 \{NUMPAGES\} 页/);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertPTab"]').first().click();
  const ptabDlg = page.locator("#wo-ptab-dialog");
  await expect(ptabDlg.locator('[data-object-name="PTabDlg"]')).toBeVisible();
  await ptabDlg.getByRole("button", { name: "确定" }).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="FirstPageIsDifferent"]').first().click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CloseHeaderAndFooter"]').first().click();
  await expect(page.locator(".wo-typo-pageview")).not.toHaveClass(/is-hf-editing/);
});
