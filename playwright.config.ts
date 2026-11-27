import { defineConfig } from "@playwright/test";

/**
 * 浏览器端测试：真实字体下的 Canvas 度量、字体加载、编辑器 DOM 提取、纸张绘制与打印预览入口。
 * 默认使用本机安装的 Google Chrome (channel "chrome")，无需下载 Playwright 自带浏览器；
 * 没有 Chrome 的环境可设 PW_BROWSER_CHANNEL=chromium 并先执行 `npx playwright install chromium`。
 */
const E2E_PORT = 5199;
const E2E_BACKEND_ADDR = "http://127.0.0.1:18090";
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
const channel = process.env.PW_BROWSER_CHANNEL ?? "chrome";

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/.results",
  snapshotPathTemplate: "e2e/__screenshots__/{testFilePath}/{arg}{ext}",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    channel: channel === "chromium" ? undefined : channel,
    viewport: { width: 1400, height: 1000 },
    deviceScaleFactor: 1,
    locale: "zh-CN"
  },
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.001, animations: "disabled" }
  },
  webServer: {
    command: `DOCSPACE_BACKEND_URL=${E2E_BACKEND_ADDR} node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${E2E_PORT} --strictPort`,
    url: `${BASE_URL}/typo-lab.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000
  }
});
