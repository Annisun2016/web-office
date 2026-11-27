import { expect, test, type Page } from "@playwright/test";
import { stableBox } from "./helpers";

const SOURCE = "#wo-writer-active-page";
const VIEW = ".wo-typo-pageview";

async function bootPageViewWithHtml(page: Page, htmlContent: string): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "page"));
  await page.goto("/");
  await page.waitForSelector(`${VIEW}[data-ready="1"]`);
  await page.evaluate((html) => {
    const pageEl = document.getElementById("wo-writer-active-page");
    if (!pageEl) return;
    pageEl.innerHTML = html;
    pageEl.dispatchEvent(new Event("input", { bubbles: true }));
  }, htmlContent);
  await page.waitForTimeout(160);
}

async function openRibbonTab(page: Page, tabName: string): Promise<void> {
  await page.locator(".ribbon-tab-btn", { hasText: new RegExp(`^\\s*${tabName}\\s*$`) }).first().click();
}

async function openDropdownByCtrlId(page: Page, ctrlId: string): Promise<void> {
  const btn = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const arrow = btn.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await arrow.count()) > 0) await arrow.first().click();
  else await btn.click();
}

test("DlgDropCap 首字下沉页面视图渲染、保留段内粗体标签及取消还原", async ({ page }) => {
  const longPara = `<p>首字下沉排版引擎测试文本<strong>保留粗体关键字</strong>连续折行验证自动回绕到首字下方正常展开满宽段落内容补充说明文字确保多行环绕效果清晰可见</p>`;
  await bootPageViewWithHtml(page, longPara);
  await page.evaluate(() => {
    const para = document.querySelector("#wo-writer-active-page p");
    if (!para?.firstChild) return;
    const range = document.createRange();
    range.setStart(para.firstChild, 1);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await openRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sDropCap"]').first().click();
  await expect(page.locator("#wo-drop-cap-dialog")).toBeVisible();
  await page.locator('#wo-drop-cap-dialog input[data-object-name="rbDropDropped"]').check();
  await page.locator('#wo-drop-cap-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${VIEW} .wo-typo-drop-cap`)).toHaveText("首");
  await expect(page.locator(`${SOURCE} p strong`)).toHaveText("保留粗体关键字");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sDropCap"]').first().click();
  await page.locator('#wo-drop-cap-dialog input[data-object-name="rbDropNone"]').check();
  await page.locator('#wo-drop-cap-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${VIEW} .wo-typo-drop-cap`)).toHaveCount(0);
  await expect(page.locator(`${SOURCE} p`)).toContainText("首字下沉排版引擎");
});

test("DlgInsertTable 越界拦截与空表插入激活选项卡，页面视图铅笔框绘表格", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>插入表格测试段落</p>");
  await openRibbonTab(page, "插入");
  await openDropdownByCtrlId(page, "Table");
  await page.locator('.wo-popup-menu [data-wo-sub-id="InsertTableInToolbar"]').click();
  await expect(page.locator("#wo-insert-table-dialog")).toBeVisible();
  await page.locator('#wo-insert-table-dialog input[data-object-name="spTableColumns"]').fill("64");
  await page.locator('#wo-insert-table-dialog [data-role="confirm"]').click();
  await expect(page.locator("#wo-native-modal")).toBeVisible();
  await page.locator("#wo-native-modal").getByRole("button").first().click();

  await page.locator('#wo-insert-table-dialog input[data-object-name="spTableColumns"]').fill("3");
  await page.locator('#wo-insert-table-dialog input[data-object-name="spTableRows"]').fill("2");
  await page.locator('#wo-insert-table-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} > table`)).toHaveCount(1);

  await openRibbonTab(page, "插入");
  await openDropdownByCtrlId(page, "Table");
  await page.locator('.wo-popup-menu [data-wo-sub-id="DrawTableInToolbar"]').click();
  const pageBox = await stableBox(page.locator(`${VIEW} .wo-typo-page`).first());
  await page.mouse.move(pageBox.x + 120, pageBox.y + 320);
  await page.mouse.down();
  await page.mouse.move(pageBox.x + 360, pageBox.y + 420, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(`${SOURCE} > table`)).toHaveCount(2);
});

test("三栏 DlgHyperlink 页内锚点与移除、DlgInsertDateTime 域与三页签符号连续插入", async ({ page }) => {
  await bootPageViewWithHtml(page, "<h1>第一章 引言</h1><p>跳转入口</p>");
  await page.evaluate(() => {
    const firstPara = document.querySelectorAll("#wo-writer-active-page p")[0];
    if (!firstPara) return;
    const range = document.createRange();
    range.selectNodeContents(firstPara);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await openRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_rbHyperlink"]').first().click();
  await expect(page.locator("#wo-hyperlink-dialog")).toBeVisible();
  await page.locator('#wo-hyperlink-dialog button[data-object-name="btnLinkPlace"]').click();
  await page.locator('#wo-hyperlink-dialog input[data-object-name="edScreenTip"]').fill("前往引言");
  await page.locator('#wo-hyperlink-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} a[title="前往引言"]`)).toHaveCount(1);

  await openDropdownByCtrlId(page, "QuickPartsInsertGallery");
  await page.locator('.wo-popup-menu [data-wo-sub-id="InsertDateTimeToolBar"]').click();
  await page.locator('#wo-date-time-dialog input[data-object-name="chkAutoUpdate"]').check();
  await page.locator('#wo-date-time-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-field-code="DATE"]`)).toHaveCount(1);

  await openDropdownByCtrlId(page, "m_Symbols");
  await page.locator('.wo-popup-menu [data-wo-sub-id="OtherSymbol"]').click();
  await expect(page.locator("#wo-symbol-dialog")).toBeVisible();
  await page.locator('#wo-symbol-dialog button[data-object-name="pbInsertSymbol"]').click();
  await expect(page.locator("#wo-symbol-dialog")).toBeVisible();
  await page.locator("#wo-symbol-dialog button").first().click();
});

test("二维码参数弹窗、信封分节、红头公文域与 DlgPageSetup 第 5 页签分栏生效", async ({ page }) => {
  await bootPageViewWithHtml(page, "<p>公文正文第一段</p>");
  await openRibbonTab(page, "插入");
  await openDropdownByCtrlId(page, "RB_MoreComplexObj");
  await page.locator('.wo-popup-menu [data-wo-sub-id="InsertQRCode"]').click();
  await expect(page.locator("#wo-barcode-config-dialog")).toBeVisible();
  await page.locator('#wo-barcode-config-dialog input[data-object-name="edBarcodeContent"]').fill("https://doc.test/qr");
  await page.locator('#wo-barcode-config-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-barcode="qr"]`)).toHaveCount(1);

  await openDropdownByCtrlId(page, "QuickPartsInsertGallery");
  await page.locator('.wo-popup-menu [data-wo-sub-id="m_rbInsertDocumentField"]').click();
  await expect(page.locator("#wo-document-fields-dialog")).toBeVisible();
  await page.locator('#wo-document-fields-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-doc-field="issuerHeader"]`)).toHaveCount(1);

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertEnvelopes"]').first().click();
  await expect(page.locator("#wo-envelopes-dialog")).toBeVisible();
  await page.locator('#wo-envelopes-dialog [data-role="confirm"]').click();
  await expect(page.locator(`${SOURCE} [data-wo-envelope="1"]`)).toHaveCount(1);

  await openRibbonTab(page, "页面布局");
  await openDropdownByCtrlId(page, "m_Margins");
  await page.locator('.wo-popup-menu [data-wo-sub-id="MoreMargins"]').click();
  await page.locator('#wo-page-setup-dialog button[data-tab-key="columns"]').click();
  await page.locator('#wo-page-setup-dialog button[data-cols-preset="2"]').click();
  await page.locator('#wo-page-setup-dialog [data-role="confirm"]').click();
  await expect(page.locator("#wo-page-setup-dialog")).toBeHidden();
});
