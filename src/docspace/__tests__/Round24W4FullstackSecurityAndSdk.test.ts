import * as ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { installR24HostDomStub } from "./r24DomTestHarness";
import {
  applyWorkspaceTheme,
  getResolvedWorkspaceTheme,
  isSessionThemeExplicitlyLocked,
  lockExplicitSessionTheme,
  normalizeThemeMode,
  syncThemeFromServerPreferences
} from "../aiAgentAndThemeExt";
import { DocSpaceApiClient } from "../apiClient";
import {
  DocSpaceEditorSessionController,
  type EditorHostKernelBridge
} from "../editorHostBridge";
import * as editorGuards from "../editorWatermarkAndGuards";
import {
  formatAsyncOpStatusLabel,
  formatAsyncOpTypeLabel,
  renderFloatingProgressTray
} from "../floatingProgress";
import type { AsyncOperationRecord, EditorOpenConfig, FileEntry } from "../types";
import {
  installSdkChildFrameReceiver,
  setSdkCspAllowedOrigins
} from "../../sdk/childFrameReceiver";
import { DocSpaceSDK, OAUTH_TOKEN_REFRESH_LEAD_SEC } from "../../sdk/docspaceSdk";
import * as docPersistence from "../../engines/DocumentPersistence";
import {
  openIsolatedDocSpaceCloudTab,
  type AppRuntimeState
} from "../../main";
import type { ShellBundle } from "../../types/woBundle";

const OWNED_R24_W4_FRONTEND_FILES: ReadonlyArray<string> = [
  "src/docspace/editorHostBridge.ts",
  "src/docspace/editorWatermarkAndGuards.ts",
  "src/docspace/floatingProgress.ts",
  "src/docspace/workspaceApp.ts",
  "src/docspace/aiAgentAndThemeExt.ts",
  "src/docspace/wsClient.ts",
  "src/docspace/types.ts",
  "src/sdk/docspaceSdk.ts",
  "src/sdk/childFrameReceiver.ts",
  "public/docspace-sdk.js",
  "src/engines/DocumentPersistence.ts",
  "src/main.ts",
  "src/docspace/__tests__/r24DomTestHarness.ts",
  "src/docspace/__tests__/Round24W4FullstackSecurityAndSdk.test.ts"
];

async function readRepoSourceText(relPath: string): Promise<string> {
  const fsSpecifier = "node:fs";
  const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFileSync: (fileUrl: URL, encoding: string) => string;
  };
  return fsMod.readFileSync(new URL(`../../../${relPath}`, import.meta.url), "utf8");
}

function countFunctionEffectiveLines(sourceFile: ts.SourceFile, bodyNode: ts.Block): number {
  const fullText = sourceFile.getFullText();
  const startLine = sourceFile.getLineAndCharacterOfPosition(bodyNode.getStart(sourceFile)).line;
  const endLine = sourceFile.getLineAndCharacterOfPosition(bodyNode.getEnd()).line;
  const lines = fullText.split(/\r?\n/).slice(startLine, endLine + 1);
  if (lines.length <= 2) return 0;
  let count = 0;
  let inBlockComment = false;
  for (const rawLine of lines.slice(1, -1)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith("//")) continue;
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlockComment = true;
      continue;
    }
    count += 1;
  }
  return count;
}

function isBlockFunctionDeclaration(node: ts.Node): node is ts.FunctionLikeDeclarationBase & { body: ts.Block } {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isConstructorDeclaration(node)) &&
    Boolean(node.body && ts.isBlock(node.body))
  );
}

async function scanStrictAstIssues(relPath: string): Promise<string[]> {
  const sourceText = await readRepoSourceText(relPath);
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true);
  const issues: string[] = [];
  const visitNode = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      issues.push(`${relPath}:${lineNum} unexpected 'any'`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      issues.push(`${relPath}:${lineNum} empty catch block`);
    }
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    ) {
      const identName = node.name.text;
      if (identName.length === 1 && identName !== "i" && identName !== "j" && identName !== "k") {
        const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        issues.push(`${relPath}:${lineNum} forbidden single-letter identifier '${identName}'`);
      }
    }
    if (isBlockFunctionDeclaration(node)) {
      const effLines = countFunctionEffectiveLines(sf, node.body);
      if (effLines > 40) {
        const lineNum = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        issues.push(`${relPath}:${lineNum} function exceeds 40 effective lines (${effLines})`);
      }
    }
    ts.forEachChild(node, visitNode);
  };
  visitNode(sf);
  return issues;
}

class MockLiveCollabWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockLiveCollabWebSocket[] = [];

  public readyState = MockLiveCollabWebSocket.CONNECTING;
  public sentPayloads: string[] = [];
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;
  public onerror: (() => void) | null = null;

  constructor(public readonly url: string) {
    MockLiveCollabWebSocket.instances.push(this);
  }

  send(raw: string): void {
    this.sentPayloads.push(raw);
  }

  close(): void {
    this.readyState = MockLiveCollabWebSocket.CLOSED;
  }

  emitOpen(): void {
    this.readyState = MockLiveCollabWebSocket.OPEN;
    this.onopen?.();
  }

  emitJson(payload: Record<string, unknown>): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(payload) }));
  }
}

function buildTestFileEntry(): FileEntry {
  return {
    id: "file-r24-w4",
    folderId: "folder-r24-w4",
    rootFolderType: "room_folder",
    rootRoomId: "room-r24-w4",
    rootRoomType: "custom_room",
    ownerId: "user-owner",
    title: "ConfidentialSpec.docx",
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    sizeBytes: 1024,
    blobSha256: "abc123",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: {
      canRead: true,
      canDownload: true,
      canCreateContent: true,
      canEditExisting: true,
      canFillForms: true,
      canReview: true,
      canComment: true,
      canCustomFilter: true,
      canDeleteContent: false,
      canManageAcl: false,
      canManageRoom: false
    },
    createdAt: "2026-11-26T00:00:00Z",
    updatedAt: "2026-11-26T00:00:00Z"
  };
}

function buildTestOpenConfig(file: FileEntry): EditorOpenConfig {
  return {
    fileId: file.id,
    folderId: file.folderId,
    title: file.title,
    ext: file.ext,
    mimeType: file.mimeType,
    componentKind: "writer",
    currentVersion: 2,
    versionGroup: 1,
    docKey: "dockey-r24",
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    watermarkText: "",
    permissions: {
      edit: true,
      download: true,
      print: true,
      copy: true,
      review: true,
      comment: true,
      fillForms: true,
      modifyFilter: true,
      modifyContentControl: true,
      protect: false
    }
  };
}

function buildMinimalHostBridge(toasts: string[]): EditorHostKernelBridge {
  return {
    openFileBytesInKernel: vi.fn(async () => undefined),
    reloadFileBytesInPlace: vi.fn(async () => undefined),
    exportActiveDocumentBase64: vi.fn(async () => btoa("docx-binary")),
    applyRemoteDeltaToKernel: vi.fn(),
    closeBoundHostTab: vi.fn(),
    showToast: (msg: string) => {
      toasts.push(msg);
    }
  };
}

function mountWriterWorkspaceDom(): HTMLElement {
  const appRoot = document.createElement("div");
  appRoot.id = "wo-app-root";
  const wsMain = document.createElement("div");
  wsMain.className = "wo-workspace-main";
  const writerPage = document.createElement("div");
  writerPage.id = "wo-writer-active-page";
  writerPage.setAttribute("contenteditable", "true");
  wsMain.appendChild(writerPage);
  appRoot.appendChild(wsMain);
  document.body.appendChild(appRoot);
  return writerPage;
}

function installQuotaThenSuccessIdbMock(state: {
  closeCalls: number;
  attempts: number;
  putPayloads: docPersistence.PersistedWorkspacePayload[];
}): void {
  const fakeIndexedDb = {
    open: vi.fn(() => {
      const openReq: Record<string, unknown> = { result: null, onsuccess: null };
      queueMicrotask(() => {
        openReq.result = {
          objectStoreNames: { contains: () => true },
          close: () => {
            state.closeCalls += 1;
          },
          transaction: () => {
            state.attempts += 1;
            const currentAttempt = state.attempts;
            const txObj = {
              error: null as DOMException | null,
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
              onabort: null as (() => void) | null,
              objectStore: () => ({
                put: (val: docPersistence.PersistedWorkspacePayload) => {
                  state.putPayloads.push(val);
                  queueMicrotask(() => {
                    if (currentAttempt === 1) {
                      txObj.error = new DOMException("Storage quota exceeded", "QuotaExceededError");
                      txObj.onabort?.();
                    } else {
                      txObj.oncomplete?.();
                    }
                  });
                }
              })
            };
            return txObj;
          }
        };
        (openReq.onsuccess as (() => void) | null)?.();
      });
      return openReq;
    })
  };
  vi.stubGlobal("indexedDB", fakeIndexedDb);
}

function installAlwaysAbortIdbMock(onClosed: () => void): void {
  const failingDb = {
    open: vi.fn(() => {
      const reqObj: Record<string, unknown> = { result: null, onsuccess: null };
      queueMicrotask(() => {
        reqObj.result = {
          objectStoreNames: { contains: () => true },
          close: onClosed,
          transaction: () => {
            const txAbort = {
              error: new DOMException("Disk full", "QuotaExceededError"),
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
              onabort: null as (() => void) | null,
              objectStore: () => ({
                put: () => {
                  queueMicrotask(() => txAbort.onabort?.());
                }
              })
            };
            return txAbort;
          }
        };
        (reqObj.onsuccess as (() => void) | null)?.();
      });
      return reqObj;
    })
  };
  vi.stubGlobal("indexedDB", failingDb);
}

function createDirtyLocalRuntimeState(): AppRuntimeState {
  const emptyShell = { tabs: [], quickAccessCommands: [], statusIndicators: [] };
  return {
    bundle: {
      writerShell: emptyShell,
      etShell: emptyShell,
      wppShell: emptyShell,
      pdfShell: emptyShell
    } as unknown as ShellBundle,
    docTabs: [{ tabId: "tab-dirty", title: "Local.xlsx", kind: "et", isModified: true }],
    activeDocTabId: "tab-dirty",
    activeRibbonTabByKind: { writer: "CT_Home", et: "CT_Home", wpp: "CT_Home", pdf: "CT_Home" },
    contextualTabsByKind: {},
    recordsByTabId: { "tab-dirty": { tabId: "tab-dirty" } },
    isMacroDrawerOpen: false,
    macroScript: "",
    macroOutput: "",
    lastCommandStatus: ""
  };
}

function makeSampleAsyncOp(id: string, opType: string, status: AsyncOperationRecord["status"]): AsyncOperationRecord {
  return {
    id,
    opType,
    status,
    progress: status === "completed" ? 100 : 0,
    resultUrl: "",
    errorText: "",
    isConsumed: false,
    createdAt: "2026-11-26T00:00:00Z",
    updatedAt: "2026-11-26T00:00:00Z"
  };
}

function verifyAsyncOpTrayLabelsAndPendingState(): void {
  setLocale("zh-CN");
  expect(formatAsyncOpTypeLabel("room_template")).toBe("创建房间模板");
  expect(formatAsyncOpTypeLabel("duplicate")).toBe("创建副本");
  expect(formatAsyncOpTypeLabel("mark_as_read")).toBe("标为已读");
  expect(formatAsyncOpTypeLabel("reassign_data")).toBe("离职数据交接");
  expect(formatAsyncOpTypeLabel("remove_user_data")).toBe("清理成员数据");
  expect(formatAsyncOpStatusLabel("pending")).toBe("排队中");

  const tray = document.createElement("div");
  document.body.appendChild(tray);
  const cancelledOpIds: string[] = [];
  const ops = [
    makeSampleAsyncOp("op-pending-1", "reassign_data", "pending"),
    makeSampleAsyncOp("op-done-2", "room_template", "completed")
  ];
  renderFloatingProgressTray(tray, [], ops, (opId) => cancelledOpIds.push(opId));
  const pendingNode = tray.querySelector<HTMLElement>('[data-async-op-id="op-pending-1"]');
  expect(pendingNode?.dataset.opTerminal).toBeUndefined();
  const cancelBtn = pendingNode?.querySelector<HTMLButtonElement>("button");
  expect(cancelBtn?.textContent).toBe("取消任务");
  cancelBtn?.click();
  expect(cancelledOpIds).toEqual(["op-pending-1"]);
  tray.querySelector<HTMLButtonElement>('[data-tray-action="clear-finished-ops"]')?.click();
  expect(tray.querySelector('[data-async-op-id="op-pending-1"]')).not.toBeNull();
  expect(tray.querySelector('[data-async-op-id="op-done-2"]')).toBeNull();
}

function assertDynamicVersionConflictLocaleSwitch(
  controller: DocSpaceEditorSessionController,
  wsInst: MockLiveCollabWebSocket
): void {
  controller.markLocalDocumentEdited();
  wsInst.emitJson({ type: "collab:reload_version", currentVersion: 5, versionGroup: 2 });
  const conflictModal = document.getElementById("ds-collab-version-conflict-modal");
  expect(conflictModal?.querySelector("h3")?.textContent).toContain("检测到云端新版本 v5");
  setLocale("en-US");
  expect(conflictModal?.querySelector("h3")?.textContent).toContain("New Cloud Version v5 Available");
}

async function verifyCollabPolicyHotUpdateAndDynamicConflictLocale(): Promise<void> {
  vi.stubGlobal("WebSocket", MockLiveCollabWebSocket);
  const writerPage = mountWriterWorkspaceDom();
  let trackChangesForcedCount = 0;
  editorGuards.registerForceTrackChangesHook(() => {
    trackChangesForcedCount += 1;
  });
  const file = buildTestFileEntry();
  const api = new DocSpaceApiClient("");
  api.setAccessToken("tok-r24");
  vi.spyOn(api, "downloadFileBytesForEditor").mockResolvedValue(new Uint8Array([80, 75, 3, 4]));
  vi.spyOn(api, "request").mockResolvedValue([] as never);

  const controller = new DocSpaceEditorSessionController(file, buildTestOpenConfig(file), api, buildMinimalHostBridge([]));
  await controller.start();
  const wsInst = MockLiveCollabWebSocket.instances[0]!;
  wsInst.emitOpen();
  wsInst.emitJson({
    type: "collab:policy_update",
    mode: "edit",
    watermarkText: "CONFIDENTIAL · 张三",
    isCustomFilterMode: false,
    permissions: {
      edit: false, review: true, fillForms: false, comment: true,
      download: false, print: false, copy: false,
      modifyFilter: false, modifyContentControl: false, protect: false
    }
  });

  expect(editorGuards.getActiveEditorGranularRole()).toBe("review_only");
  expect(trackChangesForcedCount).toBeGreaterThan(0);
  expect(editorGuards.canActiveEditorDownload()).toBe(false);
  expect(editorGuards.canActiveEditorPrint()).toBe(false);
  expect(editorGuards.getActiveEditorWatermarkText()).toBe("CONFIDENTIAL · 张三");
  expect(editorGuards.checkActiveEditorCommandAllowed("writer", "ExportPdf", false).allowed).toBe(false);
  const printEv = new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true, cancelable: true });
  writerPage.dispatchEvent(printEv);
  expect(printEv.defaultPrevented).toBe(true);
  assertDynamicVersionConflictLocaleSwitch(controller, wsInst);
  controller.dispose();
  editorGuards.registerForceTrackChangesHook(null);
}

async function verifyIndexedDbAbortAndQuotaSlimFallback(): Promise<void> {
  const idbTrack = { closeCalls: 0, attempts: 0, putPayloads: [] as docPersistence.PersistedWorkspacePayload[] };
  installQuotaThenSuccessIdbMock(idbTrack);
  const heavySetup = {
    html: "<p>Important User Draft Text</p>",
    embeddings: new Map([["word/embeddings/ole1.bin", new Uint8Array(8192)]])
  } as unknown as docPersistence.PerTabDocumentRecord["writerSetup"];
  const heavyPayload: docPersistence.PersistedWorkspacePayload = {
    savedAtIso: "2026-11-26T00:00:00Z",
    activeDocTabId: "tab-local-1",
    docTabs: [{ tabId: "tab-local-1", title: "Draft.docx", kind: "writer", isModified: true }],
    recordsByTabId: {
      "tab-local-1": {
        tabId: "tab-local-1",
        writerHtml: "<p>Important User Draft Text</p>",
        rawPdfBytes: new Uint8Array(4096),
        writerSetup: heavySetup
      }
    }
  };
  await docPersistence.saveWorkspaceToIndexedDb(heavyPayload);
  expect(idbTrack.closeCalls).toBe(1);
  expect(idbTrack.putPayloads.length).toBe(2);
  expect(idbTrack.putPayloads[1]?.recordsByTabId["tab-local-1"]?.rawPdfBytes).toBeUndefined();
  expect(idbTrack.putPayloads[1]?.recordsByTabId["tab-local-1"]?.writerSetup?.embeddings).toBeUndefined();
  expect(idbTrack.putPayloads[1]?.recordsByTabId["tab-local-1"]?.writerHtml).toBe("<p>Important User Draft Text</p>");

  installAlwaysAbortIdbMock(() => {
    idbTrack.closeCalls += 1;
  });
  const runtimeState = createDirtyLocalRuntimeState();
  openIsolatedDocSpaceCloudTab(runtimeState, "writer", "CloudDoc.docx");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(idbTrack.closeCalls).toBe(2);
  expect(runtimeState.lastCommandStatus).not.toBe("已连接协作空间实时协同");
}

function stubDelayedFirstCspFetch(): { resolveFirst: () => void } {
  const slowFirstCsp: { resolve?: (resp: Response) => void } = {};
  let callIdx = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise<Response>((resolve) => {
          slowFirstCsp.resolve = resolve;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ data: { isAllowed: true } }), { status: 200 }));
    })
  );
  return {
    resolveFirst: () => {
      slowFirstCsp.resolve?.(new Response(JSON.stringify({ data: { isAllowed: true } }), { status: 200 }));
    }
  };
}

async function verifySdkSlotPreClaimAndTokenTtlSync(): Promise<void> {
  vi.useFakeTimers();
  const slot = document.createElement("div");
  slot.id = "sdk-race-slot";
  document.body.appendChild(slot);
  const cspStub = stubDelayedFirstCspFetch();

  const mountPromise1 = DocSpaceSDK.initEditor({
    frameId: "sdk-race-slot", src: "https://space.corp.example", id: "doc-old-1", parentOrigin: "https://host.corp.example"
  });
  const onRefresh2 = vi.fn(async () => ({ accessToken: "refreshed-tok", expiresInSec: 600 }));
  const inst2 = await DocSpaceSDK.initEditor({
    frameId: "sdk-race-slot", src: "https://space.corp.example", id: "doc-new-2", parentOrigin: "https://host.corp.example",
    accessToken: "initial-tok", tokenExpiresInSec: 3600, onTokenRefreshRequired: onRefresh2
  });
  cspStub.resolveFirst();
  await mountPromise1;
  const mountedIframe = slot.querySelector("iframe");
  expect(mountedIframe?.src).toContain("fileId=doc-new-2");

  inst2.setAccessToken("short-lived-tok", 120);
  const postSpy = vi.fn();
  const fakeChildWin = { postMessage: postSpy } as unknown as Window;
  Object.defineProperty(mountedIframe!, "contentWindow", { value: fakeChildWin, configurable: true });
  window.dispatchEvent(new MessageEvent("message", {
    origin: "https://space.corp.example", source: fakeChildWin, data: { type: "docspace:ready", frameId: "sdk-race-slot" }
  }));
  expect(postSpy).toHaveBeenCalledWith(
    expect.objectContaining({ type: "docspace:oauth-token", accessToken: "short-lived-tok", expiresInSec: 120 }),
    "https://space.corp.example"
  );
  await vi.advanceTimersByTimeAsync((120 - OAUTH_TOKEN_REFRESH_LEAD_SEC) * 1000 + 50);
  expect(onRefresh2).toHaveBeenCalledTimes(1);
  inst2.destroyFrame();
}

function setupDeferredBootstrapApi(): { api: DocSpaceApiClient; resolveBootstrap: (val: unknown) => void } {
  const bootstrapGate: { resolve?: (val: unknown) => void } = {};
  const api = new DocSpaceApiClient("");
  vi.spyOn(api, "request").mockImplementation(<TResp>(method: string, urlPath: string): Promise<TResp> => {
    if (method === "GET" && urlPath === "/api/v1/portal/bootstrap") {
      return new Promise<TResp>((resolve) => {
        bootstrapGate.resolve = resolve as (val: unknown) => void;
      });
    }
    if (method === "GET" && urlPath === "/api/v1/auth/preferences") {
      return Promise.resolve({ themeMode: "light", notifyPrefs: {} } as unknown as TResp);
    }
    return Promise.resolve({} as unknown as TResp);
  });
  return {
    api,
    resolveBootstrap: (val: unknown) => {
      bootstrapGate.resolve?.(val);
    }
  };
}

async function verifyEarlyChildMessagesAndExplicitThemeLock(): Promise<void> {
  const parentPostSpy = vi.fn();
  const fakeParent = { postMessage: parentPostSpy } as unknown as Window;
  Object.defineProperty(window, "parent", { value: fakeParent, configurable: true, writable: true });
  window.history.replaceState({}, "", "/?app=docspace&sdkMode=manager&frameId=child-f1&parentOrigin=https%3A%2F%2Fportal.partner.example");

  const { api, resolveBootstrap } = setupDeferredBootstrapApi();
  const disposeReceiver = installSdkChildFrameReceiver(api, "child-f1");
  window.dispatchEvent(new MessageEvent("message", {
    origin: "https://portal.partner.example", source: fakeParent,
    data: { type: "docspace:oauth-token", frameId: "child-f1", accessToken: "early-token-xyz" }
  }));
  window.dispatchEvent(new MessageEvent("message", {
    origin: "https://portal.partner.example", source: fakeParent,
    data: { type: "docspace:rpc", frameId: "child-f1", reqId: "req-early-1", method: "setConfig", args: { patch: { theme: "high-contrast" } } }
  }));

  expect(api.getAccessToken()).toBe("");
  resolveBootstrap({ cspAllowedOrigins: ["https://portal.partner.example"] });
  await new Promise((resolve) => setTimeout(resolve, 25));

  expect(api.getAccessToken()).toBe("early-token-xyz");
  expect(normalizeThemeMode("high-contrast")).toBe("high-contrast");
  expect(getResolvedWorkspaceTheme()).toBe("high-contrast");
  expect(isSessionThemeExplicitlyLocked()).toBe(true);
  await syncThemeFromServerPreferences(api);
  expect(getResolvedWorkspaceTheme()).toBe("high-contrast");

  applyWorkspaceTheme("dark", { lockForSession: true });
  await syncThemeFromServerPreferences(api);
  expect(getResolvedWorkspaceTheme()).toBe("dark");
  disposeReceiver();
  verifyAsyncOpTrayLabelsAndPendingState();
}

function resetR24W4TestEnvironment(): void {
  vi.restoreAllMocks();
  vi.useRealTimers();
  MockLiveCollabWebSocket.instances = [];
  lockExplicitSessionTheme(false);
  setSdkCspAllowedOrigins([]);
  setLocale("zh-CN");
  vi.unstubAllGlobals();
}

describe("Round 24 W4: 全栈安全、DLP 实时热更新、IndexedDB 降级、SDK 防反杀与主题托盘国际化验收", () => {
  beforeEach(() => {
    installR24HostDomStub();
  });

  afterEach(() => {
    resetR24W4TestEnvironment();
  });

  it("AST 严格门禁：所有新增与修改前端源码单函数有效行数 <= 40、零 any、零空 catch、零违规单字母变量", async () => {
    const allIssues: string[] = [];
    for (const relFile of OWNED_R24_W4_FRONTEND_FILES) {
      const fileIssues = await scanStrictAstIssues(relFile);
      allIssues.push(...fileIssues);
    }
    expect(allIssues).toEqual([]);
  });

  it("R24-W4-04 & 08: collab:policy_update 热激活 review 修订锁、DLP 拦截与水印，版本冲突弹窗支持动态中英文切换", async () => {
    await verifyCollabPolicyHotUpdateAndDynamicConflictLocale();
  });

  it("R24-W4-07: IndexedDB tx.onabort 闭合连接且 QuotaExceededError 自动瘦身重试，云端标签降级仍失败时明确告警", async () => {
    await verifyIndexedDbAbortAndQuotaSlimFallback();
  });

  it("R24-W4-08a: SDK mount() 在 CSP 预检前占位防止旧慢请求反杀新实例，且 setAccessToken 同步更新 tokenExpiresInSec", async () => {
    await verifySdkSlotPreClaimAndTokenTtlSync();
  });

  it("R24-W4-08b/c/d: 子窗口早到消息有界重放、显式主题锁与 high-contrast、托盘全部操作类型及 pending 活跃态", async () => {
    await verifyEarlyChildMessagesAndExplicitThemeLock();
  });
});
