import { expect, test, type Page } from "@playwright/test";

/** 开始 → 选择 / 排列 与上下文下标测试（见 docs/writer-provenance.json 的 HomeObjectSelect、Home_Arrange 条目）。 */

async function clickHomeMenuItem(page: Page, ctrlId: string, itemRegex: RegExp): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf("开始")).click();
  const ctrl = page.locator(`.ribbon-groups-band [data-wo-ctrl-id="${ctrlId}"]`).first();
  const caret = ctrl.locator(".ribbon-split-arrow-zone, .ribbon-compact-caret");
  if ((await caret.count()) > 0) await caret.first().click();
  else await ctrl.click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: itemRegex }).first().click();
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
});

test("选择窗格：列出页面对象、全部隐藏与全部显示、双击重命名及叠放次序调整", async ({ page }) => {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<div data-wo-shape="1" id="sh-a">形状甲</div><div data-wo-shape="1" id="sh-b">形状乙</div>`;
  });
  await clickHomeMenuItem(page, "m_Select", /^选择窗格$/);
  const pane = page.locator('#wo-writer-selection-pane[data-object-name="TpSelectShape"]');
  await expect(pane).toBeVisible();
  await expect(pane.locator(".wo-selection-pane-item")).toHaveCount(2);

  await pane.locator('[data-object-name="hideAllButton"]').click();
  await expect(page.locator("#sh-a")).toBeHidden();
  await expect(page.locator("#sh-b")).toBeHidden();

  await pane.locator('[data-object-name="showAllButton"]').click();
  await expect(page.locator("#sh-a")).toBeVisible();

  await pane.locator(".wo-selection-pane-item span").first().dblclick();
  const renameInput = pane.locator('[data-object-name="ShapesPanel_textEdit"]');
  await renameInput.fill("流程图框");
  await renameInput.press("Enter");
  await expect(pane.locator(".wo-selection-pane-item span").first()).toHaveText("流程图框");

  await pane.locator(".wo-selection-pane-item span").first().click();
  await pane.locator('[data-object-name="upButton"]').click();
  await expect(page.locator("#sh-a")).toHaveAttribute("data-wo-z", "2");
});

test("选择菜单：选择对象模式、虚框选择表格与选择格式相似的文本", async ({ page }) => {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `
      <p style="font-size:16pt;color:#dc2626;">红字首段</p>
      <p style="font-size:12pt;color:#1f2329;">普通中段</p>
      <p style="font-size:16pt;color:#dc2626;">红字末段</p>
      <table><tr><td>单元格</td></tr></table>
      <div data-wo-shape="1">示例形状</div>
    `;
    const first = el.querySelector("p");
    if (!first) return;
    const range = document.createRange();
    range.selectNodeContents(first);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });

  await clickHomeMenuItem(page, "m_Select", /^选择格式相似的文本$/);
  await expect(page.locator('#wo-writer-active-page p[data-wo-similar-selected="1"]')).toHaveCount(2);

  await clickHomeMenuItem(page, "m_Select", /^虚框选择表格$/);
  await expect(page.locator("#wo-writer-active-page")).toHaveClass(/wo-table-dashed-selection/);

  await clickHomeMenuItem(page, "m_Select", /^选择对象$/);
  await expect(page.locator("#wo-writer-active-page")).toHaveClass(/wo-select-objects-mode/);
  await expect(page.locator("#wo-doc-object-frame")).toBeVisible();
});

test("开始 → 排列：自动换行、对齐、旋转、上移下移、组合与取消组合", async ({ page }) => {
  await page.evaluate(() => {
    const el = document.getElementById("wo-writer-active-page");
    if (!el) return;
    el.innerHTML = `<div data-wo-shape="1" id="arr-1">甲</div><div data-wo-shape="1" id="arr-2">乙</div>`;
  });
  await page.locator("#arr-1").click();

  await clickHomeMenuItem(page, "Home_Arrange", /^自动换行$/);
  const wrapDlg = page.locator("#wo-arrange-wrap-dialog");
  await wrapDlg.locator('input[value="topBottom"]').check();
  await wrapDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#arr-1")).toHaveAttribute("data-wo-wrap-mode", "topBottom");

  await clickHomeMenuItem(page, "Home_Arrange", /^对齐$/);
  const alignDlg = page.locator("#wo-arrange-align-dialog");
  await alignDlg.locator('input[value="right"]').check();
  await alignDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#arr-1")).toHaveAttribute("data-wo-align-mode", "right");

  await clickHomeMenuItem(page, "Home_Arrange", /^旋转$/);
  const rotDlg = page.locator("#wo-arrange-rotate-dialog");
  await rotDlg.locator('input[name="rotateAngleDeg"]').fill("45");
  await rotDlg.getByRole("button", { name: "确定" }).click();
  await expect(page.locator("#arr-1")).toHaveAttribute("data-wo-deg", "45");

  await clickHomeMenuItem(page, "Home_Arrange", /^上移$/);
  await expect(page.locator("#arr-1")).toHaveAttribute("data-wo-z", "2");
  await clickHomeMenuItem(page, "Home_Arrange", /^下移$/);
  await expect(page.locator("#arr-1")).toHaveAttribute("data-wo-z", "1");

  await clickHomeMenuItem(page, "Home_Arrange", /^组合$/);
  await expect(page.locator("#wo-writer-active-page [data-wo-group]")).toHaveCount(1);

  await clickHomeMenuItem(page, "Home_Arrange", /^取消组合$/);
  await expect(page.locator("#wo-writer-active-page [data-wo-group]")).toHaveCount(0);
  await expect(page.locator("#wo-writer-active-page [data-wo-shape]")).toHaveCount(2);
});
