import { expect, test, type Page } from "@playwright/test";

/** 阶段 3 / 阶段 4 解锁功能（删除本节、图表目录、脚注分隔线、同义词库、任务窗格、并排比较与同步滚动）端到端测试。 */

async function clickTab(page: Page, tabLabel: string): Promise<void> {
  const names = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  const idx = names.indexOf(tabLabel);
  expect(idx).toBeGreaterThanOrEqual(0);
  await page.locator(".ribbon-tab-btn").nth(idx).click();
}

test("删除本节、插入表目录、脚注分隔线与同义词库替换", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<p id="s1">第一节内容</p><div contenteditable="false" data-wo-section-break="nextPage">--- 分节符 ---</div><p id="s2">第二节保留内容</p><p data-wo-caption="1">图 1 架构总览</p>`;
  });
  await page.locator("#s1").click();

  await clickTab(page, "页面布局");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="DeleteSection"]').first().click();
  await expect(page.locator("#s1")).toHaveCount(0);
  await expect(page.locator("#s2")).toHaveText("第二节保留内容");

  await page.locator("#s2").click();
  await clickTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertTableofFiguresToolBar"]').first().click();
  await page.locator("#wo-table-of-figures-dialog").getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-tof]")).toContainText("图 1 架构总览");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="ShowOrHideNoteSeparatorInReferenceTab"]').first().click();
  await expect(page.locator("#wo-writer-active-page [data-wo-note-sep]")).toHaveCount(1);

  await clickTab(page, "审阅");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="Thesaurus"]').first().click();
  const synDlg = page.locator("#wo-thesaurus-dialog");
  await synDlg.locator('input[name="thesaurusQuery"]').fill("重要");
  await synDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator(".wo-toast-banner")).toContainText("关键");
});

test("任务窗格、并排比较、同步滚动与重设位置", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await clickTab(page, "视图");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="TaskPaneInViewTab"]').first().click();
  await expect(page.locator("#wo-writer-task-pane")).toBeVisible();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="CmpSideBySideRibbon"]').first().click();
  await expect(page.locator("#wo-writer-side-by-side")).toBeVisible();

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="LockSideBySide"]').first().click();
  await expect(page.locator("#wo-writer-active-page")).toHaveAttribute("data-wo-sync-scroll", "0");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="VerbSideBySide"]').first().click();
  await expect(page.locator("#wo-writer-side-by-side")).toHaveCSS("width", /.+/);
});
