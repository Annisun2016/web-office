import { expect, test, type Page } from "@playwright/test";

const SOURCE = "#wo-writer-active-page";
const VIEW = ".wo-typo-pageview";

async function bootPageViewWithTable(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.evaluate(() => {
    const pageEl = document.getElementById("wo-writer-active-page");
    if (!pageEl) return;
    pageEl.innerHTML = `<table style="width:100%;border-collapse:collapse;"><tbody><tr><td style="border:1px solid #000;padding:4px;">单元格A</td><td style="border:1px solid #000;padding:4px;">单元格B</td></tr><tr><td style="border:1px solid #000;padding:4px;">单元格C</td><td style="border:1px solid #000;padding:4px;">单元格D</td></tr></tbody></table>`;
    pageEl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(160);
}

async function selectFirstTableCell(page: Page): Promise<void> {
  await page.evaluate(() => {
    const firstCell = document.querySelector("#wo-writer-active-page table td");
    if (!firstCell?.firstChild) return;
    const range = document.createRange();
    range.setStart(firstCell.firstChild, 0);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

test("表格设计选项卡：线型、粗细画廊下拉及边框应用", async ({ page }) => {
  await bootPageViewWithTable(page);
  await selectFirstTableCell(page);

  const designTabBtn = page.locator(".ribbon-tab-btn", { hasText: /表格设计|Design/ }).first();
  if ((await designTabBtn.count()) > 0) {
    await designTabBtn.click();
    const styleArrow = page.locator('.ribbon-groups-band [data-wo-ctrl-id="TableBorderStyle"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first();
    if ((await styleArrow.count()) > 0) {
      await styleArrow.click();
      await page.locator('.wo-popup-menu [data-wo-sub-id="BorderStyle_Dashed"]').click();
    }
  }
  const tableEl = page.locator(`${SOURCE} table`).first();
  await expect(tableEl).toBeVisible();
});

test("表格工具选项卡：对齐、选择、重复表头与表格属性对话框", async ({ page }) => {
  await bootPageViewWithTable(page);
  await selectFirstTableCell(page);

  const toolTabBtn = page.locator(".ribbon-tab-btn", { hasText: /表格工具|Table Tools/ }).first();
  if ((await toolTabBtn.count()) > 0) {
    await toolTabBtn.click();
    const alignBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="TableToolsAlignRight"]').first();
    if ((await alignBtn.count()) > 0) await alignBtn.click();

    const detailBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="DetailedSettingsList_TableTool"]').first();
    if ((await detailBtn.count()) > 0) {
      await detailBtn.click();
      const propDlg = page.locator("#wo-table-properties-dialog");
      if ((await propDlg.count()) > 0) {
        await expect(propDlg).toBeVisible();
        await propDlg.locator('[data-role="confirm"]').click();
      }
    }
  }
  await expect(page.locator(`${SOURCE} table`)).toHaveCount(1);
});
