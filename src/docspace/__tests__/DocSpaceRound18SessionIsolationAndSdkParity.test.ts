import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";
import { installSdkChildFrameReceiver, setSdkCspAllowedOrigins } from "../../sdk/childFrameReceiver";
import { buildIframeEmbedUrl, DocSpaceSdkFrameInstance } from "../../sdk/docspaceSdk";
import { formatAuditActionLabel } from "../adminTypesAndApi";
import { DocSpaceApiClient, DocSpaceApiError } from "../apiClient";
import { openShareFormFourGridModal } from "../editorDialogsAndForms";
import { DocSpaceEditorSessionController, type EditorHostKernelBridge } from "../editorHostBridge";
import { closeActiveMediaPreviewModal, openMediaOrCodePreviewModal } from "../mediaPreviewModal";
import type { EditorOpenConfig, EntryCapabilities, FileEntry, FolderEntry } from "../types";
import { DocSpaceWorkspaceController } from "../workspaceApp";
import { appendFormRoomMenuItems, type CenterStageCallbacks } from "../workspaceCenter";

interface NodeFsModule {
  readFileSync: (filePath: string, encoding: string) => string;
}

interface NodePathModule {
  resolve: (...segments: string[]) => string;
}

class LiteClassList {
  constructor(private readonly owner: LiteElement) {}
  private list(): string[] { return this.owner.className.split(/\s+/).filter(Boolean); }
  add(...tokens: string[]): void {
    const set = new Set(this.list());
    for (const tok of tokens) if (tok) set.add(tok);
    this.owner.className = [...set].join(" ");
  }
  remove(...tokens: string[]): void {
    const drop = new Set(tokens);
    this.owner.className = this.list().filter((tok) => !drop.has(tok)).join(" ");
  }
  contains(tok: string): boolean { return this.list().includes(tok); }
}

function matchCompound(el: LiteElement, rawSel: string): boolean {
  let rest = rawSel.trim();
  const attrRe = /\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g;
  let m = attrRe.exec(rest);
  while (m) {
    const val = el.getAttribute(m[1]!.trim());
    if (val === null || (m[2] !== undefined && val !== m[2])) return false;
    m = attrRe.exec(rest);
  }
  rest = rest.replace(attrRe, "");
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const cls of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(cls[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rest || rest === "*" || el.tagName.toLowerCase() === rest.toLowerCase();
}

class LiteElement {
  tagName: string;
  id = "";
  className = "";
  type = "";
  src = "";
  disabled = false;
  tabIndex = 0;
  style: Record<string, string> = { cssText: "", display: "" };
  dataset: Record<string, string> = {};
  readonly classList = new LiteClassList(this);
  parentNode: LiteElement | null = null;
  readonly children: LiteElement[] = [];
  contentWindow: { postMessage: ReturnType<typeof vi.fn> } | null = null;
  private textVal = "";
  private readonly attrs = new Map<string, string>();
  private readonly handlers = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    if (this.tagName === "IFRAME") this.contentWindow = { postMessage: vi.fn() };
  }
  get childElementCount(): number { return this.children.length; }
  get isConnected(): boolean { return Boolean(this.parentNode); }
  get textContent(): string {
    return this.textVal + this.children.map((ch) => ch.textContent).join("");
  }
  set textContent(val: string) {
    this.textVal = String(val ?? "");
    this.children.length = 0;
  }
  get innerHTML(): string { return this.textContent; }
  set innerHTML(val: string) { this.textContent = val; }
  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attrs.set(name, str);
    if (name === "id") this.id = str;
    if (name === "class") this.className = str;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      this.dataset[key] = str;
    }
  }
  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      if (key in this.dataset) return this.dataset[key]!;
    }
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  appendChild<T extends LiteElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  prepend(...nodes: LiteElement[]): void {
    for (const node of nodes.reverse()) {
      node.parentNode = this;
      this.children.unshift(node);
    }
  }
  append(...nodes: Array<LiteElement | string>): void {
    for (const node of nodes) {
      if (typeof node === "string") this.textVal += node;
      else this.appendChild(node);
    }
  }
  replaceChildren(...nodes: LiteElement[]): void {
    this.children.length = 0;
    this.textVal = "";
    this.append(...nodes);
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  focus(): void {}
  cloneNode(): LiteElement { return new LiteElement(this.tagName); }
  addEventListener(evName: string, fn: (ev: unknown) => void): void {
    const arr = this.handlers.get(evName) ?? [];
    arr.push(fn);
    this.handlers.set(evName, arr);
  }
  removeEventListener(evName: string, fn: (ev: unknown) => void): void {
    this.handlers.set(evName, (this.handlers.get(evName) ?? []).filter((item) => item !== fn));
  }
  querySelector(selector: string): LiteElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): LiteElement[] {
    const parts = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    const results: LiteElement[] = [];
    const visit = (node: LiteElement): void => {
      for (const ch of node.children) {
        if (parts.some((part) => matchCompound(ch, part))) results.push(ch);
        visit(ch);
      }
    };
    visit(this);
    return results;
  }
}

function installLiteDomAndStorage(): { body: LiteElement; sessionBacking: Map<string, string> } {
  const sessionBacking = new Map<string, string>();
  const localBacking = new Map<string, string>();
  const makeStore = (backing: Map<string, string>): Storage => ({
    get length() { return backing.size; },
    clear: () => backing.clear(),
    getItem: (k: string) => backing.get(k) ?? null,
    key: (i: number) => [...backing.keys()][i] ?? null,
    removeItem: (k: string) => { backing.delete(k); },
    setItem: (k: string, v: string) => { backing.set(k, String(v)); }
  });
  const docEl = new LiteElement("html");
  const body = docEl.appendChild(new LiteElement("body"));
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const fakeDoc = {
    body,
    documentElement: docEl,
    activeElement: body,
    title: "",
    referrer: "https://docs.corp.local/page",
    createElement: (tag: string) => new LiteElement(tag),
    createElementNS: (_ns: string, tag: string) => new LiteElement(tag),
    createDocumentFragment: () => new LiteElement("fragment"),
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  const fakeWin = {
    location: { origin: "https://docs.corp.local", href: "https://docs.corp.local/?app=docspace", protocol: "https:", search: "?app=docspace" },
    parent: null as unknown,
    localStorage: makeStore(localBacking),
    sessionStorage: makeStore(sessionBacking),
    addEventListener: (name: string, fn: (ev: unknown) => void) => {
      winListeners.set(name, [...(winListeners.get(name) ?? []), fn]);
    },
    removeEventListener: (name: string, fn: (ev: unknown) => void) => {
      winListeners.set(name, (winListeners.get(name) ?? []).filter((item) => item !== fn));
    },
    dispatchEvent: (ev: unknown) => {
      const evType = (ev as { type?: string })?.type ?? "";
      for (const fn of winListeners.get(evType) ?? []) fn(ev);
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  };
  fakeWin.parent = fakeWin;
  vi.stubGlobal("HTMLElement", LiteElement);
  vi.stubGlobal("document", fakeDoc);
  vi.stubGlobal("window", fakeWin);
  vi.stubGlobal("localStorage", fakeWin.localStorage);
  vi.stubGlobal("sessionStorage", fakeWin.sessionStorage);
  return { body, sessionBacking };
}

const FULL_CAPS: EntryCapabilities = {
  canRead: true,
  canDownload: true,
  canCreateContent: true,
  canEditExisting: true,
  canFillForms: true,
  canReview: true,
  canComment: true,
  canCustomFilter: true,
  canDeleteContent: true,
  canManageAcl: true,
  canManageRoom: true
};

function makeFileFixture(id: string, title: string, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    folderId: "fld-1",
    rootFolderType: "room_root",
    rootRoomId: "rm-1",
    rootRoomType: "filling_forms_room",
    ownerId: "u-1",
    title,
    ext: ".pdf",
    mimeType: "application/pdf",
    componentKind: "pdf",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 128,
    blobSha256: "sha",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    capabilities: { ...FULL_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

function makeFolderFixture(id: string, title: string, overrides: Partial<FolderEntry> = {}): FolderEntry {
  return {
    id,
    parentId: "root-1",
    rootFolderType: "room_root",
    folderType: "virtual_data_room",
    ownerId: "u-1",
    title,
    description: "",
    isFavorite: false,
    filesCount: 1,
    foldersCount: 0,
    usedBytes: 128,
    effectiveRole: "room_manager",
    capabilities: { ...FULL_CAPS },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides
  };
}

async function readWorkspaceFileText(relPath: string): Promise<string> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as NodeFsModule;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as NodePathModule;
  return fsMod.readFileSync(pathMod.resolve(relPath), "utf8");
}

describe("Round 18: 五类角色跨会话清零、JS/TS SDK 对齐与双语/表单/VDR 安全门禁", () => {
  let domState!: { body: LiteElement; sessionBacking: Map<string, string> };

  beforeEach(() => {
    domState = installLiteDomAndStorage();
    setLocale("zh-CN");
  });

  afterEach(() => {
    closeActiveMediaPreviewModal();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R18-01 ~ R18-03: 退登与令牌置空彻底清理单文件共享口令、二级管理侧栏、在途上传及残留模态框", () => {
    const api = new DocSpaceApiClient("tok-admin");
    api.rememberFileShareCredential("file-sec-1", "shr-tok-1", "pwd-123");
    api.setExternalLinkCredentials("ext-link-1", "ext-pwd-tok");
    expect(api.getFileShareCredential("file-sec-1")?.password).toBe("pwd-123");
    expect(domState.sessionBacking.size).toBeGreaterThan(0);

    api.setAccessToken("");
    expect(api.getFileShareCredential("file-sec-1")).toBeUndefined();
    expect(api.getExternalLinkCredentials().linkToken).toBe("");

    verifyWorkspaceSessionResetAndBulkDownloadFilter();
  });

  it("R18-04 ~ R18-06: public/docspace-sdk.js 与 TS SDK 先完成 CSP 预检再挂 iframe、支持空令牌退登并透传 folderId/theme/viewMode", async () => {
    await verifySdkUrlAndPreflightBehavior();
  });

  it("R18-05 & R18-09: 子帧收到空 accessToken 触发 docspace:sdk-oauth-clear 且 RPC 错误透传 statusCode/errorCode", async () => {
    await verifyChildReceiverEmptyTokenAndStructuredError();
  });

  it("R18-07 ~ R18-10: 审计动作双语词条零裸键、已归档表单隐藏收集菜单、无管理权裁剪四宫格及带水印允许下载保留按钮", async () => {
    verifyAuditLabelsAndFormGuards();
    await verifyWatermarkAndVdrTurnUpgradeGuard();
  });
});

function verifyWorkspaceSessionResetAndBulkDownloadFilter(): void {
  const ctrl = new DocSpaceWorkspaceController();
  const internal = ctrl as unknown as {
    secondaryMode: string | null;
    activeSection: string;
    activeRoomDenyDownload: boolean;
    activeRoomWatermarkLabel: string;
    currentListing: { breadcrumbs: never[]; folders: FolderEntry[]; files: FileEntry[] };
    checkedFileIds: Set<string>;
    uploadTasks: Array<{ id: string; fileName: string; progressPercent: number; status: string; onCancel?: () => void }>;
    resetSessionScopedWorkspaceState: () => void;
    resolvePermittedBulkOpIds: (opType: string) => string[];
  };
  let cancelCalled = false;
  internal.secondaryMode = "settings";
  internal.activeSection = "settings";
  internal.activeRoomDenyDownload = true;
  internal.activeRoomWatermarkLabel = "CONFIDENTIAL";
  internal.uploadTasks = [
    { id: "up-1", fileName: "secret.xlsx", progressPercent: 45, status: "uploading", onCancel: () => { cancelCalled = true; } }
  ];
  const orphanBackdrop = new LiteElement("div");
  orphanBackdrop.className = "ds-modal-backdrop";
  document.body.appendChild(orphanBackdrop as unknown as HTMLElement);

  internal.resetSessionScopedWorkspaceState();
  expect(cancelCalled).toBe(true);
  expect(internal.uploadTasks).toHaveLength(0);
  expect(internal.secondaryMode).toBeNull();
  expect(internal.activeSection).toBe("overview");
  expect(internal.activeRoomDenyDownload).toBe(false);
  expect(internal.activeRoomWatermarkLabel).toBe("");
  expect(document.querySelector(".ds-modal-backdrop")).toBeNull();

  const dlOk = makeFileFixture("f-ok", "Ok.pdf");
  const dlNo = makeFileFixture("f-no", "No.pdf", { capabilities: { ...FULL_CAPS, canDownload: false } });
  internal.currentListing = { breadcrumbs: [], folders: [makeFolderFixture("rm-1", "R")], files: [dlOk, dlNo] };
  internal.checkedFileIds.add("f-ok");
  internal.checkedFileIds.add("f-no");
  expect(internal.resolvePermittedBulkOpIds("bulk_download")).toEqual(["f-ok"]);
  ctrl.dispose();
}

async function verifySdkUrlAndPreflightBehavior(): Promise<void> {
  const urlStr = buildIframeEmbedUrl({
    frameId: "f-embed",
    src: "https://docs.corp.local",
    mode: "uploader",
    folderId: "fld-locked-9",
    theme: "dark",
    viewMode: "grid"
  });
  const parsedUrl = new URL(urlStr);
  expect(parsedUrl.searchParams.get("folderId")).toBe("fld-locked-9");
  expect(parsedUrl.searchParams.get("theme")).toBe("dark");
  expect(parsedUrl.searchParams.get("viewMode")).toBe("grid");

  const scriptCode = await readWorkspaceFileText("public/docspace-sdk.js");
  new Function(scriptCode)();
  const slot = new LiteElement("div");
  slot.id = "sdk-slot-r18";
  document.body.appendChild(slot as unknown as HTMLElement);
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    status: 403,
    ok: false,
    json: async () => ({ data: { isAllowed: false } })
  } as Response);
  let capturedMsg = "";
  const sdkObj = (window as unknown as { DocSpace: { SDK: { initFrame: (c: Record<string, unknown>) => void } } }).DocSpace.SDK;
  sdkObj.initFrame({
    frameId: "sdk-slot-r18",
    src: "https://docs.corp.local",
    requestToken: "secret-link-tok",
    onError: (err: Error) => { capturedMsg = err.message; }
  });
  expect(slot.querySelector("iframe")).toBeNull();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  expect(slot.querySelector("iframe")).toBeNull();
  expect(capturedMsg).toContain("CSP frame-ancestors blocked");
}

async function verifyChildReceiverEmptyTokenAndStructuredError(): Promise<void> {
  const posted: Array<Record<string, unknown>> = [];
  (window as unknown as { parent: { postMessage: (msg: Record<string, unknown>) => void } }).parent = {
    postMessage: (msg) => { posted.push(msg); }
  };
  const api = new DocSpaceApiClient("tok-initial");
  vi.spyOn(api, "createRoom").mockRejectedValue(new DocSpaceApiError(409, "CONFLICT", "Duplicate room"));
  setSdkCspAllowedOrigins(["https://docs.corp.local"]);
  let clearedCount = 0;
  window.addEventListener("docspace:sdk-oauth-clear", () => { clearedCount += 1; });
  const disposeReceiver = installSdkChildFrameReceiver(api, "frame-clear-1", ["https://docs.corp.local"]);

  window.dispatchEvent({
    type: "message",
    origin: "https://docs.corp.local",
    source: window.parent,
    data: { type: "docspace:oauth-token", frameId: "frame-clear-1", accessToken: "   " }
  } as unknown as Event);
  window.dispatchEvent({
    type: "message",
    origin: "https://docs.corp.local",
    source: window.parent,
    data: { type: "docspace:rpc", frameId: "frame-clear-1", reqId: "req-409", method: "createRoom", args: { title: "R" } }
  } as unknown as Event);
  await new Promise<void>((resolve) => setTimeout(resolve, 15));
  expect(api.getAccessToken()).toBe("");
  expect(clearedCount).toBe(1);
  const errReply = posted.find((item) => item.reqId === "req-409");
  expect(errReply?.statusCode).toBe(409);
  expect(errReply?.errorCode).toBe("CONFLICT");
  disposeReceiver();

  const frameInst = new DocSpaceSdkFrameInstance({ frameId: "f-none", src: "https://docs.corp.local" });
  frameInst.setAccessToken("tok-live", 120);
  frameInst.setAccessToken("", 120);
  expect((frameInst as unknown as { refreshTimerId: number | null }).refreshTimerId).toBeNull();
  frameInst.destroyFrame();
}

function verifyAuditLabelsAndFormGuards(): void {
  const auditKeys = [
    "backup.delete", "room.change_owner", "room.created", "room.archived",
    "file.deleted", "portal.smtp.update", "external_storage.download",
    "enterprise.auth_provider.test", "enterprise.ldap.sync", "enterprise.ldap.sync_blocked",
    "invitation.preset_group_skipped", "invitation.preset_room_skipped"
  ];
  for (const loc of ["zh-CN", "en-US"] as const) {
    setLocale(loc);
    for (const act of auditKeys) {
      const label = formatAuditActionLabel(act);
      expect(label).not.toBe(act);
      expect(label.startsWith("docspace.")).toBe(false);
    }
    expect(t("docspace.r18.corruptedPdfHeaderErr").startsWith("docspace.")).toBe(false);
  }
  const archivedMenu: Array<{ kind: string; id?: string }> = [];
  const archivedForm = makeFileFixture("f-arch", "Form.pdf", { rootFolderType: "archive_root" });
  appendFormRoomMenuItems(archivedMenu as never, archivedForm, new DocSpaceApiClient(""), { onMutated: () => undefined } as CenterStageCallbacks);
  expect(archivedMenu.map((item) => item.id)).toEqual(["form-submissions"]);

  const creatorOnlyForm = makeFileFixture("f-creator", "DraftForm.pdf", {
    capabilities: { ...FULL_CAPS, canManageRoom: false, canManageAcl: false, canEditExisting: false }
  });
  openShareFormFourGridModal(new DocSpaceApiClient(""), creatorOnlyForm);
  expect(document.querySelector(".ds-overview-cards")).toBeNull();
  expect(document.body.textContent).toContain(t("docspace.r18.formShareNoManagePermHint"));
  document.body.innerHTML = "";
}

async function verifyWatermarkAndVdrTurnUpgradeGuard(): Promise<void> {
  const api = new DocSpaceApiClient("tok-vdr");
  vi.spyOn(api, "openEditorSession").mockResolvedValue({
    fileId: "img-vdr",
    title: "chart.png",
    ext: ".png",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    docKey: "dk-1",
    mode: "view",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    watermarkText: "VDR-TRACE-01",
    permissions: { edit: false, download: true, print: true, copy: true, review: false, comment: false, fillForms: false, modifyFilter: false, modifyContentControl: false, protect: false }
  });
  const pngFile = makeFileFixture("img-vdr", "chart.png", { ext: ".png", mimeType: "image/png", rootRoomType: "virtual_data_room" });
  await openMediaOrCodePreviewModal({ api, file: pngFile, preloadedBytes: new Uint8Array([137, 80, 78, 71]), isRoomDenyDownload: false });
  expect(document.querySelector(".ds-preview-watermark-layer")).not.toBeNull();
  expect(document.querySelector('[data-preview-action="download"]')).not.toBeNull();
  closeActiveMediaPreviewModal();

  const roStates: boolean[] = [];
  const vdrFile = makeFileFixture("vdr-doc", "Sign.pdf", { rootRoomType: "virtual_data_room" });
  const openCfg: EditorOpenConfig = {
    fileId: "vdr-doc",
    title: "Sign.pdf",
    ext: ".pdf",
    componentKind: "pdf",
    currentVersion: 1,
    versionGroup: 1,
    docKey: "dk-vdr",
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    permissions: { edit: true, download: true, print: true, copy: true, review: true, comment: true, fillForms: true, modifyFilter: true, modifyContentControl: true, protect: true }
  };
  const bridge: EditorHostKernelBridge = {
    openFileBytesInKernel: async () => undefined,
    exportActiveDocumentBase64: async () => "",
    applyRemoteDeltaToKernel: () => undefined,
    closeBoundHostTab: () => undefined,
    onEditableModeChanged: (ro) => roStates.push(ro),
    showToast: () => undefined
  };
  const sessionApi = new DocSpaceApiClient("tok-vdr-2");
  vi.spyOn(sessionApi, "openEditorSession").mockResolvedValue(openCfg);
  const session = new DocSpaceEditorSessionController(vdrFile, openCfg, sessionApi, bridge);
  const internal = session as unknown as {
    applyResolvedVdrTurnStates: (uid: string, roles: Array<{ roleName: string; userId: string; state: string }>) => Promise<void>;
    reconcileAuthoritativeSessionOnUpgrade: (msg: { type: string }, prevVer: number, tok: number) => Promise<void>;
    collabTransitionSeq: number;
  };
  await internal.applyResolvedVdrTurnStates("u-me", [{ roleName: "Audit", userId: "u-other", state: "YourTurn" }]);
  expect(roStates).toContain(true);
  await internal.reconcileAuthoritativeSessionOnUpgrade({ type: "collab:upgrade" }, 1, internal.collabTransitionSeq);
  expect(roStates[roStates.length - 1]).toBe(true);
}
