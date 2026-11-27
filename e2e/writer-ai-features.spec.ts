import { expect, test, type Page } from "@playwright/test";

/** B 类（用户自配模型）功能区端到端验证：使用模拟端点测试未配置提示、预览面板与确认写回。 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("wo.writer.viewMode", "web"));
});

async function selectRibbonTab(page: Page, tabTitle: string): Promise<void> {
  const titles = await page.$$eval(".ribbon-tab-btn", (els) => els.map((el) => el.textContent?.trim() ?? ""));
  await page.locator(".ribbon-tab-btn").nth(titles.indexOf(tabTitle)).click();
  await page.waitForTimeout(100);
}

async function mockConfiguredModel(page: Page, replyContent: string): Promise<void> {
  await page.route("/api/llm/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ configured: true, model: "mock-model", baseUrl: "https://mock.example/v1" })
    });
  });
  await page.route("/api/llm/chat", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ content: replyContent })
    });
  });
  page.on("dialog", (dialog) => {
    if (dialog.type() === "prompt") {
      void dialog.accept("二次方程求根公式");
      return;
    }
    void dialog.accept();
  });
}

test("未配置模型密钥时：点击 B 类控件给出配置提示且不改动文档", async ({ page }) => {
  await page.route("/api/llm/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ configured: false, model: "", baseUrl: "" })
    });
  });
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await selectRibbonTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="AITableOfContents"]').first().click();
  await expect(page.locator(".wo-toast-banner")).toContainText("未配置模型密钥");
  await expect(page.locator("#wo-ai-proofread-panel")).toHaveCount(0);
});

test("插入 → 表格 → AI 文本转成表格：预览后确认插入表格", async ({ page }) => {
  await mockConfiguredModel(page, '{"headers":["姓名","岗位"],"rows":[["甲","工程师"]]}');
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  const initialTables = await page.locator("#wo-writer-active-page table").count();
  await selectRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="Table"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: "AI 文本转成表格" }).click();
  const panel = page.locator("#wo-ai-proofread-panel");
  await expect(panel).toContainText("AI 文本转表格预览");
  await panel.getByRole("button", { name: "插入表格" }).click();
  await expect(page.locator("#wo-writer-active-page table")).toHaveCount(initialTables + 1);
});

test("插入 → 公式 → AI 写公式：预览后确认插入交互公式节点", async ({ page }) => {
  await mockConfiguredModel(page, "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}");
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  const initialEqs = await page.locator("#wo-writer-active-page [data-wo-equation='1']").count();
  await selectRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="EquationInsert"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: "AI 写公式" }).click();
  const panel = page.locator("#wo-ai-proofread-panel");
  await expect(panel).toContainText("AI 写公式预览");
  await panel.getByRole("button", { name: "插入公式" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-equation='1']")).toHaveCount(initialEqs + 1);
});

test("引用 → 插入 AI 目录 与 审阅 → AI合同审查：预览与写回行为符合规范", async ({ page }) => {
  await mockConfiguredModel(page, '{"entries":[{"level":1,"title":"第一章 总则","paragraphIndex":0}]}');
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await selectRibbonTab(page, "引用");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="AITableOfContents"]').first().click();
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "插入目录" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-toc='1']")).toHaveCount(1);

  await page.unroute("/api/llm/chat");
  await page.route("/api/llm/chat", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        content: '{"summary":"发现一处违约责任缺失","findings":[{"severity":"高","clause":"第一条","risk":"无违约条款","suggestion":"补充违约金"}]}'
      })
    });
  });
  const htmlBeforeReview = await page.locator("#wo-writer-active-page").innerHTML();
  await selectRibbonTab(page, "审阅");
  await page.locator(".ribbon-groups-band [data-wo-ctrl-id$='ContractReviewMenu']").first().click();
  await expect(page.locator("#wo-ai-proofread-panel")).toContainText("高风险");
  expect(await page.locator("#wo-writer-active-page").innerHTML()).toBe(htmlBeforeReview);
});

test("表格工具 → AI 美化表格 与 插入 → 空白页 → AI自动分页：预览后确认生效", async ({ page }) => {
  await mockConfiguredModel(
    page,
    '{"themeName":"深蓝商务","headerBg":"#1e3a8a","headerColor":"#ffffff","stripeBg":"#f1f5f9","borderColor":"#94a3b8","threeLine":false,"numericCols":[]}'
  );
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await page.evaluate(() => {
    const ed = document.getElementById("wo-writer-active-page");
    if (ed) {
      ed.innerHTML =
        "<p>第一章 概述</p><p>第二章 实施计划</p><table><tr><td>科目</td><td>金额</td></tr><tr><td>研发</td><td>100</td></tr></table>";
    }
  });
  await page.locator("#wo-writer-active-page table td").first().click();
  await selectRibbonTab(page, "表格工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="AITableStyleInTool"]').first().click();
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "应用样式" }).click();
  await expect(page.locator("#wo-writer-active-page table tr").first().locator("td").first()).toHaveCSS(
    "background-color",
    "rgb(30, 58, 138)"
  );

  await page.unroute("/api/llm/chat");
  await page.route("/api/llm/chat", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ content: '{"breaks":[{"beforeIndex":1,"reason":"第二章起始"}]}' })
    });
  });
  await selectRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="InsertBlankPage"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: "AI自动分页" }).click();
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "插入分页符" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-page-break='1']")).toHaveCount(1);
});

const MOCK_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("视觉与图像：AI 图片识别公式、AI 生成图片与图片工具 AI 抠图预览写回", async ({ page }) => {
  await mockConfiguredModel(page, "E = mc^2");
  await page.route("/api/llm/vision", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ content: "a^2 + b^2 = c^2" }) });
  });
  await page.route("/api/llm/image", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ imageDataUrl: MOCK_PNG_DATA_URL }) });
  });
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");

  await selectRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="EquationInsert"] .ribbon-split-arrow-zone').first().click();
  const fcPromise = page.waitForEvent("filechooser");
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: "AI 图片识别" }).click();
  const chooser = await fcPromise;
  await chooser.setFiles({ name: "eq.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a", "hex") });
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "插入公式" }).click();
  await expect(page.locator("#wo-writer-active-page [data-wo-equation='1']")).toHaveCount(1);

  await selectRibbonTab(page, "插入");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="m_rInsertPicture"] .ribbon-split-arrow-zone').first().click();
  await page.locator(".wo-popup-menu .wo-popup-item", { hasText: "AI 生成图片" }).click();
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "插入图片" }).click();
  await expect(page.locator("#wo-writer-active-page img")).toHaveCount(1);

  await page.locator("#wo-writer-active-page img").first().dispatchEvent("mousedown", { bubbles: true });
  await selectRibbonTab(page, "图片工具");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_photomattingapp"]').first().click();
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "替换原图" }).click();
  await expect(page.locator("#wo-writer-active-page img").first()).toHaveAttribute("src", MOCK_PNG_DATA_URL);
});

test("工具 → AI听记 与 AI生成标书：音频转写与标书草案预览后写入文档", async ({ page }) => {
  await mockConfiguredModel(
    page,
    '{"title":"智慧平台建设投标方案","sections":[{"heading":"一、项目理解","paragraphs":["构建统一数字底座。"]}]}'
  );
  await page.route("/api/llm/audio", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ content: '{"transcript":"项目定于下周一启动","summary":"启动会结论","todos":["准备环境"]}' })
    });
  });
  await page.goto("/");
  await page.waitForSelector("#wo-writer-active-page");
  await selectRibbonTab(page, "工具");

  const audioFcPromise = page.waitForEvent("filechooser");
  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="KAppCommand"]').first().click();
  const audioChooser = await audioFcPromise;
  await audioChooser.setFiles({ name: "meeting.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF") });
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "插入听记纪要" }).click();
  await expect(page.locator("#wo-writer-active-page")).toContainText("启动会结论");

  await page.locator('.ribbon-groups-band [data-wo-ctrl-id="app_CT_WorkSpace_AK20250819VFFERA_"]').first().click();
  await page.locator("#wo-ai-proofread-panel").getByRole("button", { name: "插入标书草案" }).click();
  await expect(page.locator("#wo-writer-active-page")).toContainText("智慧平台建设投标方案");
});
