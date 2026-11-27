import { expect, test, type Browser, type ChildProcessWithoutNullStreams, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BACKEND_ADDR = "127.0.0.1:18090";
const E2E_PG_SCHEMA = "e2e_stage_d9_it";
const BASE_PG_URL = "postgres://docspace:docspace_dev_secret@127.0.0.1:5432/docspace?sslmode=disable";

let backendProc: ChildProcessWithoutNullStreams | null = null;
let tempBlobDir = "";

async function waitForBackendHealthy(timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://${BACKEND_ADDR}/api/v1/health`);
      if (resp.ok) return;
    } catch (pollErr: unknown) {
      if (pollErr instanceof Error && pollErr.message.length < 0) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("Go docspace-server did not become healthy in time");
}

function resetIsolatedPostgresSchema(): Promise<void> {
  return new Promise((resolve, reject) => {
    const dockerExec = spawn("docker", [
      "exec",
      "weboffice-docspace-pg",
      "psql",
      "-U",
      "docspace",
      "-d",
      "docspace",
      "-c",
      `DROP SCHEMA IF EXISTS ${E2E_PG_SCHEMA} CASCADE; CREATE SCHEMA ${E2E_PG_SCHEMA};`
    ]);
    dockerExec.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`psql reset schema exited with ${code}`));
    });
  });
}

test.describe("Stage D9: Go + PostgreSQL 17 全栈协作空间多角色并发 E2E 验收", () => {
  test.beforeAll(async () => {
    await resetIsolatedPostgresSchema();
    tempBlobDir = fs.mkdtempSync(path.join(os.tmpdir(), "docspace-e2e-blobs-"));
    const serverBin = path.resolve(process.cwd(), "server/bin/docspace-server");
    backendProc = spawn(serverBin, [], {
      env: {
        ...process.env,
        DOCSPACE_HTTP_ADDR: BACKEND_ADDR,
        DOCSPACE_DATABASE_URL: `${BASE_PG_URL}&search_path=${E2E_PG_SCHEMA},public`,
        DOCSPACE_STORAGE_DIR: tempBlobDir,
        DOCSPACE_JWT_SECRET: "e2e-playwright-fullstack-hmac-secret-at-least-32b"
      }
    });
    await waitForBackendHealthy();
  });

  test.afterAll(async () => {
    if (backendProc) {
      backendProc.kill("SIGTERM");
      backendProc = null;
    }
    if (tempBlobDir) {
      fs.rmSync(tempBlobDir, { recursive: true, force: true });
    }
  });

  test("协作空间作为最外层主外壳：访问根路径直接进入系统初始化、打开文档进入内层编辑器（无示例假标签）并关闭返回空间", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator("#ds-setup-submit-btn")).toBeVisible();
    await expect(page.locator('button:has-text("返回编辑器")')).toHaveCount(0);
    await expect(page.locator("#ds-setup-email")).toHaveValue("admin");
    await expect(page.locator("#ds-setup-name")).toHaveValue("系统管理员");
    await page.fill("#ds-setup-portal", "研发中心协作空间");
    await page.fill("#ds-setup-password", "Admin#2026");
    await page.fill("#ds-setup-password-confirm", "Admin#2026");
    await page.click("#ds-setup-submit-btn");

    await expect(page.locator(".ds-workspace-grid")).toBeVisible();
    await expect(page.locator('button:has-text("返回编辑器")')).toHaveCount(0);
    await page.click('[data-ds-section="my"]');
    await page.click('button:has-text("新建文字 (.docx)")');
    await expect(page.locator(".ds-entry-row", { hasText: "未命名文档.docx (v1)" })).toBeVisible();

    await page.click('.ds-entry-row button:has-text("在线协同打开")');
    await expect(page.locator("#ds-editor-collab-bar")).toBeVisible();
    await expect(page.locator(".shell-doc-tab")).toHaveCount(1);
    await expect(page.locator("#wo-writer-active-page")).toBeAttached();

    await page.click('#ds-editor-collab-bar button:has-text("保存并返回空间")');
    await expect(page.locator(".ds-workspace-grid")).toBeVisible();
    await expect(page.locator("#ds-editor-collab-bar")).toHaveCount(0);
    await expect(page.locator(".ds-entry-row", { hasText: "未命名文档.docx (v2)" })).toBeVisible();

    await page.click('.ds-entry-row button:has-text("在线协同打开")');
    await expect(page.locator("#ds-editor-collab-bar")).toBeVisible();
    await page.click('.shell-doc-tab.active .shell-tab-close');
    await expect(page.locator(".ds-workspace-grid")).toBeVisible();
    await expect(page.locator("#ds-editor-collab-bar")).toHaveCount(0);

    await page.click('.ds-entry-row button:has-text("在线协同打开")');
    await expect(page.locator("#ds-editor-close-doc-btn")).toBeVisible();
    await page.click("#ds-editor-close-doc-btn");
    await expect(page.locator(".ds-workspace-grid")).toBeVisible();
    await expect(page.locator("#ds-editor-collab-bar")).toHaveCount(0);
  });

  test("双浏览器上下文并发：VDR 防删改斜向水印自愈 + 多人协同头像与加锁实时 Drop 降为只读", async ({ browser }) => {
    await runMultiContextCollabAndWatermarkFlow(browser);
  });

  test("表单收集房自动汇总 .xlsx 与 JS SDK 子帧嵌入 postMessage 通信闭环", async ({ page }) => {
    await page.goto("/?app=docspace");
    await page.fill("#ds-login-email", "admin");
    await page.fill("#ds-login-password", "Admin#2026");
    await page.click("#ds-login-submit-btn");
    await expect(page.locator(".ds-workspace-grid")).toBeVisible();

    const formCheck = await verifyFormCollectionWorkbookFlow(page);
    expect(formCheck.serialNumber).toBe(1);
    expect(formCheck.hasSummaryWorkbook).toBe(true);

    const sdkUserInfo = await verifyEmbeddedSdkManagerHandshake(page);
    expect(sdkUserInfo.username).toBe("admin");
  });
});

async function runMultiContextCollabAndWatermarkFlow(browser: Browser): Promise<void> {
  const ownerCtx = await browser.newContext();
  const aliceCtx = await browser.newContext();
  try {
    const ownerPage = await ownerCtx.newPage();
    await ownerPage.goto("/?app=docspace");
    await ownerPage.fill("#ds-login-email", "admin");
    await ownerPage.fill("#ds-login-password", "Admin#2026");
    await ownerPage.click("#ds-login-submit-btn");
    await expect(ownerPage.locator(".ds-workspace-grid")).toBeVisible();

    const setupResult = await seedVdrRoomAndCollaborator(ownerPage);

    const alicePage = await aliceCtx.newPage();
    await alicePage.goto("/?app=docspace");
    await alicePage.fill("#ds-login-email", "zhangsan");
    await alicePage.fill("#ds-login-password", "Member#2026");
    await alicePage.click("#ds-login-submit-btn");
    await expect(alicePage.locator(".ds-workspace-grid")).toBeVisible();

    await alicePage.click('[data-ds-section="rooms"]');
    await alicePage.dblclick('.ds-entry-row:has-text("VDR Live Suite")');
    await alicePage.click('.ds-entry-row button:has-text("在线协同打开")');

    await expect(alicePage.locator("#ds-editor-collab-bar")).toBeVisible();
    await expect(alicePage.locator("#ds-editor-collab-bar .ds-avatar-pill")).toHaveCount(1);
    await expect(alicePage.locator("#ds-vdr-watermark-overlay")).toBeAttached();

    await alicePage.evaluate(() => {
      document.getElementById("ds-vdr-watermark-overlay")?.remove();
    });
    await expect(alicePage.locator("#ds-vdr-watermark-overlay")).toBeAttached();

    await ownerPage.evaluate(async ({ fileId, ownerTok }) => {
      await fetch(`/api/v1/files/${fileId}/lock`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerTok}` },
        body: JSON.stringify({ enabled: true })
      });
    }, setupResult);

    await expect(alicePage.locator("#ds-editor-collab-bar")).toHaveAttribute("data-readonly", "true");
    await expect(alicePage.locator("#wo-writer-active-page")).toHaveAttribute("contenteditable", "false");
  } finally {
    await aliceCtx.close().catch(() => undefined);
    await ownerCtx.close().catch(() => undefined);
  }
}

async function seedVdrRoomAndCollaborator(ownerPage: Page): Promise<{ roomId: string; fileId: string; ownerTok: string }> {
  return ownerPage.evaluate(async () => {
    const tok = localStorage.getItem("wo.docspace.accessToken.v1") ?? "";
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${tok}` };
    const aliceResp = await fetch("/api/v1/people", {
      method: "POST",
      headers,
      body: JSON.stringify({ account: "zhangsan", displayName: "张三", password: "Member#2026", portalType: "user" })
    });
    const alice = ((await aliceResp.json()) as { data: { id: string } }).data;
    const roomResp = await fetch("/api/v1/rooms", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "VDR Live Suite", roomType: "virtual_data_room" })
    });
    const room = ((await roomResp.json()) as { data: { id: string } }).data;
    await fetch(`/api/v1/rooms/${room.id}/vdr/watermark`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true, text: "STRICT-VDR", additions: ["userName"] })
    });
    await fetch(`/api/v1/acl/folder/${room.id}/subjects`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ subjectType: "user", subjectId: alice.id, shareRole: "editing" })
    });
    const docResp = await fetch(`/api/v1/folders/${room.id}/documents`, {
      method: "POST",
      headers,
      body: JSON.stringify({ fileName: "CoEditDeal.docx", conflictStrategy: "duplicate" })
    });
    const doc = ((await docResp.json()) as { data: { id: string } }).data;
    return { roomId: room.id, fileId: doc.id, ownerTok: tok };
  });
}

async function verifyFormCollectionWorkbookFlow(page: Page): Promise<{ serialNumber: number; hasSummaryWorkbook: boolean }> {
  return page.evaluate(async () => {
    const tok = localStorage.getItem("wo.docspace.accessToken.v1") ?? "";
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${tok}` };
    const roomResp = await fetch("/api/v1/rooms", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Onboarding Forms", roomType: "filling_forms_room" })
    });
    const room = ((await roomResp.json()) as { data: { id: string } }).data;
    const docResp = await fetch(`/api/v1/folders/${room.id}/documents`, {
      method: "POST",
      headers,
      body: JSON.stringify({ fileName: "Survey.pdf", conflictStrategy: "duplicate" })
    });
    const formDoc = ((await docResp.json()) as { data: { id: string } }).data;
    await fetch(`/api/v1/forms/${formDoc.id}/start-filling`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true })
    });
    const subResp = await fetch(`/api/v1/forms/${formDoc.id}/submit`, {
      method: "POST",
      headers,
      body: JSON.stringify({ fields: { Department: "Platform Engineering", Rating: "5" } })
    });
    const subData = ((await subResp.json()) as { data: { resultNumber: number; summaryXlsxFileId: string } }).data;
    return { serialNumber: subData.resultNumber, hasSummaryWorkbook: Boolean(subData.summaryXlsxFileId) };
  });
}

async function verifyEmbeddedSdkManagerHandshake(page: Page): Promise<{ username: string; email: string }> {
  return page.evaluate(async () => {
    const slot = document.createElement("div");
    slot.id = "e2e-sdk-slot";
    document.body.appendChild(slot);
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/docspace-sdk.js";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("failed to load /docspace-sdk.js"));
      document.head.appendChild(script);
    });
    const sdkGlobal = (window as unknown as {
      DocSpace: {
        SDK: {
          initManager: (cfg: Record<string, unknown>) => {
            getUserInfo: () => Promise<{ username: string; email: string }>;
            destroyFrame: () => void;
          };
        };
      };
    }).DocSpace;
    let readyResolve: (() => void) | null = null;
    const readyPromise = new Promise<void>((res) => {
      readyResolve = res;
    });
    const frame = sdkGlobal.SDK.initManager({
      frameId: "e2e-sdk-slot",
      src: window.location.origin,
      onReady: () => readyResolve?.()
    });
    await readyPromise;
    const user = await frame.getUserInfo();
    frame.destroyFrame();
    slot.remove();
    return user;
  });
}
