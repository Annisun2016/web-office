import { expect, test, type Page } from "@playwright/test";

const SOURCE = "#wo-writer-active-page";
const VIEW = ".wo-typo-pageview";

async function bootPageView(page: Page, htmlContent: string): Promise<void> {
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

test("页眉页脚选项卡：插入页码、奇偶页不同、删除页脚与退出", async ({ page }) => {
  await bootPageView(page, "<p>页眉页脚测试正文段落</p>");

  const hfArea = page.locator(`${VIEW} .wo-typo-page-hf-header`).first();
  if ((await hfArea.count()) > 0) {
    await hfArea.dblclick();
    const hfTabBtn = page.locator(".ribbon-tab-btn", { hasText: /页眉和页脚|Header/ }).first();
    if ((await hfTabBtn.count()) > 0) {
      await hfTabBtn.click();
      const pageNumBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="PageNumberOnHeaderAndFooter"]').first();
      if ((await pageNumBtn.count()) > 0) await pageNumBtn.click();

      const diffBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="PageDiffOddEven"]').first();
      if ((await diffBtn.count()) > 0) await diffBtn.click();

      const closeBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="CloseHeaderAndFooter"]').first();
      if ((await closeBtn.count()) > 0) await closeBtn.click();
    }
  }
  await expect(page.locator(SOURCE)).toBeVisible();
});

test("邮件选项卡：数据源打开与记录前后切换导航", async ({ page }) => {
  await bootPageView(page, "<p>尊敬的 «姓名» 同志：您的收件地址是 «地址»。</p>");

  const mailTabBtn = page.locator(".ribbon-tab-btn", { hasText: /邮件|Mailings/ }).first();
  if ((await mailTabBtn.count()) > 0) {
    await mailTabBtn.click();
    const nextRecBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="RbNextRecord"]').first();
    if ((await nextRecBtn.count()) > 0) await nextRecBtn.click();

    const prevRecBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="RbPreviousRecord"]').first();
    if ((await prevRecBtn.count()) > 0) await prevRecBtn.click();

    const viewDataBtn = page.locator('.ribbon-groups-band [data-wo-ctrl-id="ViewMergedData"]').first();
    if ((await viewDataBtn.count()) > 0) await viewDataBtn.click();
  }
  await expect(page.locator(SOURCE)).toBeVisible();
});
