import { expect, test, type Page } from "@playwright/test";

/** 审阅 → 比较：「文档比对」对话框与「显示源文档」（依据见 docs/writer-provenance.json）。 */

async function openCompareDropdown(page: Page): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("审阅")).click();
  const btn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="CompareMenu"]').first();
  const arrow = btn.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await arrow.count()) > 0) await arrow.first().click();
  else await btn.click();
}

async function setActiveWriterParagraphHtml(page: Page, html: string): Promise<void> {
  await page.evaluate((markup) => {
    const el = document.getElementById("wo-writer-active-page");
    if (el) {
      el.innerHTML = markup;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }, html);
}

async function verifyShowBothSourceDocsPane(page: Page): Promise<void> {
  await openCompareDropdown(page);
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^显示源文档$/ }).first().click();
  const srcDlg = page.locator("#wo-writer-form-dialog");
  await expect(srcDlg).toContainText("显示源文档");
  await srcDlg.locator('[data-object-name="ShowSourceDocumentsBoth"]').check();
  await srcDlg.getByRole("button", { name: "确定" }).click();

  const srcPane = page.locator("#wo-writer-source-docs-pane");
  await expect(srcPane).toBeVisible();
  await expect(srcPane).toContainText("交付期限为三十日");
  await expect(srcPane).toContainText("交付期限为六十日");
}

test("文档比对：相同文档提示无差别；不同文档生成带修订标记的新标签页并支持显示源文档", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await setActiveWriterParagraphHtml(page, "<p>第一条 交付期限为三十日。</p>");

  await openCompareDropdown(page);
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^比较$/ }).first().click();
  const sameDlg = page.locator("#wo-writer-form-dialog");
  await expect(sameDlg).toContainText("文档比对");
  await expect(sameDlg.locator('[data-object-name="cbxInsertDelete"]')).toBeChecked();
  await expect(sameDlg.locator('[data-object-name="radioLocateNewDoc"]')).toBeChecked();
  await sameDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-native-modal")).toContainText("未发现这两个文档有何差别。");
  await page.locator("#wo-native-modal").getByRole("button").first().click();

  await page.locator(".ribbon-file-menu-btn").click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /新建空白文字文档/ }).click();
  await setActiveWriterParagraphHtml(page, "<p>第一条 交付期限为六十日。</p>");

  await openCompareDropdown(page);
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^比较$/ }).first().click();
  const diffDlg = page.locator("#wo-writer-form-dialog");
  await diffDlg.locator('input[name="lineEditOriginalReviser"]').fill("甲方");
  await diffDlg.locator('input[name="lineEditReviseReviser"]').fill("乙方");
  await diffDlg.getByRole("button", { name: "确定" }).click();

  await expect(page.locator(".shell-doc-tab.active")).toContainText("比较结果");
  await expect(page.locator("#wo-writer-active-page del.wo-rev-del")).toHaveText("三");
  await expect(page.locator("#wo-writer-active-page del.wo-rev-del")).toHaveAttribute("data-rev-author", "甲方");
  await expect(page.locator("#wo-writer-active-page ins.wo-rev-ins")).toHaveText("六");
  await expect(page.locator("#wo-writer-active-page ins.wo-rev-ins")).toHaveAttribute("data-rev-author", "乙方");
  await verifyShowBothSourceDocsPane(page);
});

test("审阅：更改用户名、修订选项与审阅窗格统计", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("审阅")).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_TrackChanges"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /更改用户名/ }).click();
  const userDlg = page.locator("#wo-writer-form-dialog");
  await expect(userDlg).toContainText("用户信息");
  await userDlg.locator('input[name="edUserName"]').fill("张审阅");
  await userDlg.getByRole("button", { name: "确定" }).click();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_TrackChanges"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /修订选项/ }).click();
  const optDlg = page.locator("#wo-writer-form-dialog");
  await expect(optDlg).toContainText("插入内容(I):");
  await optDlg.locator('select[name="cbxInsertions"]').selectOption("doubleUnderline");
  await optDlg.getByRole("button", { name: "确定" }).click();

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (el) {
      el.innerHTML = '<p><ins class="wo-rev-ins" data-rev-author="张审阅">新增条款</ins></p>';
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="sp_ReviewPane"] :is(.ribbon-split-arrow-zone, .ribbon-compact-caret)').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: /^审阅窗格$/ }).click();
  const revPane = page.locator("#wo-writer-reviewing-pane");
  await expect(revPane).toBeVisible();
  await expect(revPane).toContainText("修订： 共 1 处（插入：1 处");
  await expect(revPane).toContainText("张审阅：新增条款");
});
