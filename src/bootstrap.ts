/**
 * 轻量首屏引导入口（Bootstrap）：
 * - 当命中 standalone=1 或 mode=editor 时，直接加载完整办公套件内核（src/main.ts）；
 * - 当命中显式 DocSpace 参数或后端 /api/v1/health 可达时，首屏仅动态加载协作空间工作台，
 *   完全跳过 /shell_bundle.json 与四大办公引擎下载，待用户首次打开/新建文档时单飞按需加载；
 * - 离线无后端环境下平滑回退至本地办公套件。
 */

import { t } from "./i18n/core";
import type { DocSpaceApiClient } from "./docspace/apiClient";
import type { EditorOpenConfig, FileEntry } from "./docspace/types";

const BACKEND_PROBE_TIMEOUT_MS = 3500;
const HTTP_STATUS_SERVICE_UNAVAILABLE = 503;

let officeKernelLoadPromise: Promise<void> | null = null;

export function ensureOfficeSuiteKernelLoaded(): Promise<void> {
  if (!officeKernelLoadPromise) {
    officeKernelLoadPromise = import("./main")
      .then((mainMod) => mainMod.bootstrapWoApplication({ skipAutoMountDocSpace: true }))
      .catch((bootErr: unknown) => {
        officeKernelLoadPromise = null;
        throw bootErr;
      });
  }
  return officeKernelLoadPromise;
}

function isExplicitEditorMode(query: URLSearchParams): boolean {
  return query.get("standalone") === "1" || query.get("mode") === "editor";
}

function isExplicitDocSpaceMode(query: URLSearchParams): boolean {
  return (
    query.get("app") === "docspace" ||
    query.has("invite") ||
    query.has("linkToken") ||
    Boolean(query.get("sdkMode"))
  );
}

export async function probeDocSpaceBackendOnline(timeoutMs = BACKEND_PROBE_TIMEOUT_MS): Promise<boolean> {
  if (typeof fetch !== "function") return false;
  const abortCtrl = typeof AbortController === "function" ? new AbortController() : null;
  const timerId =
    abortCtrl && typeof globalThis.setTimeout === "function"
      ? globalThis.setTimeout(() => abortCtrl.abort(), timeoutMs)
      : null;
  try {
    const resp = await fetch("/api/v1/health", abortCtrl ? { signal: abortCtrl.signal } : undefined);
    return resp.ok || resp.status === HTTP_STATUS_SERVICE_UNAVAILABLE;
  } catch (probeErr: unknown) {
    return probeErr instanceof Error ? false : false;
  } finally {
    if (timerId !== null && typeof globalThis.clearTimeout === "function") {
      globalThis.clearTimeout(timerId);
    }
  }
}

async function attachDocSpaceSdkReceiverIfActive(
  query: URLSearchParams,
  ctrl: ReturnType<typeof import("./docspace/workspaceApp")["openDocSpaceWorkspace"]>
): Promise<void> {
  if (!query.get("sdkMode")) return;
  const sdkMod = await import("./sdk/childFrameReceiver");
  const sdkWin = window as unknown as {
    __DOCSPACE_SDK_HOST_HOOKS__?: {
      openFile?: (fileId: string, mode?: string) => Promise<void>;
      setConfig?: (patch: Record<string, unknown>) => Promise<void>;
    };
  };
  sdkWin.__DOCSPACE_SDK_HOST_HOOKS__ = {
    openFile: (fileId: string, mode?: string) => ctrl.openFileByIdFromSdk(fileId, mode),
    setConfig: (patch: Record<string, unknown>) => ctrl.applySdkConfigPatch(patch)
  };
  sdkMod.installSdkChildFrameReceiver(ctrl.getApiClient(), query.get("frameId") ?? "");
}

async function mountLazyDocSpaceEntry(query: URLSearchParams): Promise<void> {
  const [wsMod, adminMod, bridgeMod] = await Promise.all([
    import("./docspace/workspaceApp"),
    import("./docspace/adminSettingsAndDevTools"),
    import("./docspace/editorHostBridge")
  ]);
  adminMod.installDocSpaceManagementViews();

  const lazyOpenHandler = async (
    file: FileEntry,
    openCfg: EditorOpenConfig,
    apiClient: DocSpaceApiClient
  ): Promise<void> => {
    await ensureOfficeSuiteKernelLoaded();
    const realHandler = wsMod.getRegisteredHostEditorOpenHandler();
    if (realHandler && realHandler !== lazyOpenHandler) {
      await realHandler(file, openCfg, apiClient);
    }
  };
  wsMod.registerHostEditorOpenHandler(lazyOpenHandler);

  const lazyHistoryPreviewHandler = async (
    apiClient: DocSpaceApiClient,
    file: FileEntry,
    versionNumber: number
  ): Promise<void> => {
    await ensureOfficeSuiteKernelLoaded();
    await bridgeMod.openHistoricalVersionPreview(apiClient, file, versionNumber);
  };
  bridgeMod.registerHistoricalPreviewLauncher(lazyHistoryPreviewHandler);

  const ctrl = wsMod.openDocSpaceWorkspace();
  await attachDocSpaceSdkReceiverIfActive(query, ctrl);
}

export async function bootstrapEntryApplication(): Promise<void> {
  const query = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  if (isExplicitEditorMode(query)) {
    const mainMod = await import("./main");
    await mainMod.bootstrapWoApplication();
    return;
  }
  if (isExplicitDocSpaceMode(query) || (await probeDocSpaceBackendOnline())) {
    await mountLazyDocSpaceEntry(query);
    return;
  }
  const mainMod = await import("./main");
  await mainMod.bootstrapWoApplication();
}

export function renderFatalBootError(bootErr: unknown): void {
  const root = document.getElementById("wo-app-root");
  if (!root) return;
  const rawMsg = bootErr instanceof Error ? bootErr.message : String(bootErr);
  const box = document.createElement("div");
  box.className = "ds-boot-fatal-box";
  box.style.cssText = "padding:24px;display:flex;flex-direction:column;gap:12px;align-items:flex-start;";
  const msgNode = document.createElement("div");
  msgNode.style.cssText = "color:#d93026;font-weight:600;";
  msgNode.textContent = t("shell.status.bootError", { msg: rawMsg });
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "ds-btn ds-btn-secondary";
  const retryLabel = t("docspace.r20.bootRetryBtn");
  retryBtn.textContent = retryLabel !== "docspace.r20.bootRetryBtn" ? retryLabel : "Reload";
  retryBtn.addEventListener("click", () => {
    if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
      window.location.reload();
    }
  });
  box.append(msgNode, retryBtn);
  root.replaceChildren(box);
}

if (typeof document !== "undefined" && document.getElementById("wo-app-root")) {
  bootstrapEntryApplication().catch(renderFatalBootError);
}
