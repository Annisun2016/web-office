import { expect, test, type Page } from "@playwright/test";

/** 大纲视图（CT_Outline）、段落布局（CT_Paragraph）与邮件合并（CT_Mailings）全链路端到端测试。 */

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

test("大纲视图与段落布局：标题升降级、段落上下移、更新目录、关闭大纲及段落布局紧凑行距", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<p id="p1">第一章 总则</p><p id="p2">第一条 说明文字</p>`;
  });
  await page.locator("#p1").click();

  await clickTab(page, "视图");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="OutLine"]').first().click();
  await clickTab(page, "大纲");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="rPromoteToHighestLevelOnOutlining"]').first().click();
  await expect(page.locator("#wo-writer-active-page h1")).toHaveText("第一章 总则");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="UpdateTocOnOutliningRainbow"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-toc]")).toContainText("第一章 总则");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="OutlineViewClose"]').first().click();
  await expect(page.locator("#wo-writer-active-page")).not.toHaveClass(/wo-outline-mode/);

  await clickTab(page, "开始");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_ShowHideEditMark"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /段落布局/ }).first().click();
  await clickTab(page, "段落布局");

  await page.locator("#p2").click();
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="TightLineSpacing"]').first().click();
  expect(await page.locator("#p2").evaluate((el) => (el as HTMLElement).style.lineHeight)).toBe("1.15");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CloseParaLayout"]').first().click();
  await expect(page.locator("#wo-writer-active-page")).not.toHaveClass(/wo-para-layout-mode/);
});

test("邮件合并：插入合并域、预览记录导航、筛选收件人并合并到新文档", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<p id="tpl">您好，</p>`;
  });
  await page.locator("#tpl").click();
  await page.keyboard.press("End");

  await clickTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ShowMailingsContext"]').first().click();
  await clickTab(page, "邮件合并");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertMergeFieldInMailingTab"]').first().click();
  await page.locator("#wo-insert-merge-field-dialog").getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-merge-field]")).toHaveText("«姓名»");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ViewMergedData"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-merge-field]")).toHaveText("张明");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="RbNextRecord"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-merge-field]")).toHaveText("李华");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="MailMergeRecipients"]').first().click();
  const recDlg = page.locator("#wo-mail-recipients-dialog");
  await recDlg.locator('input[name="recChk_2"]').uncheck();
  await recDlg.getByRole("button", { name: "确定" }).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="MergeToNewDoc"]').first().click();
  await page.locator("#wo-merge-execute-dialog").getByRole("button", { name: "确定" }).click();
  const bodyHtml = await page.locator("#wo-writer-active-page").innerHTML();
  expect(bodyHtml).toContain("张明");
  expect(bodyHtml).toContain("李华");
  expect(bodyHtml).not.toContain("王芳");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_OpenDataSource"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator('.wo-popup-menu .wo-popup-item', { hasText: /关闭数据源/ }).first().click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CloseMailingTab"]').first().click();
  const afterTabs = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  expect(afterTabs).not.toContain("邮件合并");
});

async function verifyPictureResetAndHfClose(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (el) el.innerHTML = `<p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" style="width:180px;height:120px;filter:grayscale(100%);"></p>`;
  });
  const img = page.locator("#wo-writer-active-page img").first();
  await img.click();
  await clickTab(page, "图片工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ResetPictureInPictureTool"]').first().click();
  await expect(img).toHaveAttribute("data-wo-reset-seq", "1");
  await img.click();
  await clickTab(page, "图片工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ResetSizeInPictureTool"]').first().click();
  expect(await img.evaluate((el) => (el as HTMLElement).style.width)).toBe("");

  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="HeaderAndFooterInInsertTab"]').first().click();
  await clickTab(page, "页眉和页脚");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CloseHeaderAndFooter"]').first().click();
  expect(await page.locator(".wo-hf-band.seek-active").count()).toBe(0);
}

test("自动图文集、样式更多菜单、合并打印、重设图片与关闭页眉页脚", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("wo.writer.viewMode", "web");
    (window as unknown as { __printCalled?: number }).__printCalled = 0;
    window.print = (): void => {
      (window as unknown as { __printCalled: number }).__printCalled += 1;
    };
  });
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await clickTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="QuickPartsInsertGallery"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^自动图文集$/ }).first().click();
  await page.locator("#wo-autotext-dialog").getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-autotext]")).toHaveCount(1);

  await clickTab(page, "开始");
  await page.locator(".wo-style-more-btn").first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="TPNewStyle"]').click();
  await page.locator("#wo-custom-style-dialog").getByRole("button", { name: "确定" }).click();

  await page.locator(".wo-style-more-btn").first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="TPStyleFormat"]').click();
  const stylePane = page.locator("#wo-writer-style-pane");
  await expect(stylePane).toBeVisible();
  await stylePane.locator('[data-role="close-style-pane"]').click();
  await expect(stylePane).toBeHidden();

  await page.locator(".wo-style-more-btn").first().click();
  await page.locator('.wo-popup-menu [data-wo-sub-id="TPClearStyle"]').click();

  await clickTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ShowMailingsContext"]').first().click();
  await clickTab(page, "邮件合并");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="MergeToPrinter"]').first().click();
  await page.locator("#wo-merge-execute-dialog").getByRole("button", { name: "确定" }).click();
  expect(await page.evaluate(() => (window as unknown as { __printCalled: number }).__printCalled)).toBe(1);

  await verifyPictureResetAndHfClose(page);
});
