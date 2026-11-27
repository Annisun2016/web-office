import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { probeDocSpaceBackendOnline, renderFatalBootError } from "../../bootstrap";
import { setLocale, t } from "../../i18n";
import { DocSpaceApiClient, DocSpaceApiError } from "../apiClient";
import { clearAuthBrandAndBannerCache, renderAuthGatewayView } from "../authViews";
import { validateBackupRestoreArchive } from "../backupAndStorageViews";
import {
  fetchPublicGovernance,
  getCachedPortalGovernanceFlags,
  resetCachedPortalGovernanceState
} from "../portalGovernanceViews";
import type { BootstrapStatus } from "../types";

interface NodeFsTools {
  existsSync: (targetPath: string) => boolean;
  readFileSync: (targetPath: string, encoding: string) => string;
}

interface NodePathTools {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
}

class SealClassList {
  constructor(private readonly host: SealDomNode) {}
  private parts(): string[] { return this.host.className.split(/\s+/).filter(Boolean); }
  add(...tokens: string[]): void {
    const set = new Set(this.parts());
    for (const tok of tokens) if (tok) set.add(tok);
    this.host.className = [...set].join(" ");
  }
  remove(...tokens: string[]): void {
    const drop = new Set(tokens);
    this.host.className = this.parts().filter((tok) => !drop.has(tok)).join(" ");
  }
  contains(tok: string): boolean { return this.parts().includes(tok); }
}

class SealDomNode {
  tagName: string;
  id = "";
  className = "";
  type = "";
  value = "";
  placeholder = "";
  disabled = false;
  style: Record<string, string> = { cssText: "" };
  dataset: Record<string, string> = {};
  readonly classList = new SealClassList(this);
  parentNode: SealDomNode | null = null;
  readonly children: SealDomNode[] = [];
  private plainText = "";
  private readonly attrs = new Map<string, string>();
  private readonly handlers = new Map<string, Array<(ev: Event) => void>>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get isConnected(): boolean { return Boolean(this.parentNode || this.tagName === "HTML"); }
  get textContent(): string { return this.plainText + this.children.map((ch) => ch.textContent).join(""); }
  set textContent(nextVal: string) { this.plainText = String(nextVal ?? ""); this.children.length = 0; }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
    if (name === "id") this.id = val;
    if (name === "class") this.className = val;
  }
  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    return this.attrs.get(name) ?? null;
  }
  appendChild<TChild extends SealDomNode>(child: TChild): TChild {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...items: Array<SealDomNode | string>): void {
    for (const item of items) {
      if (typeof item === "string") this.plainText += item;
      else this.appendChild(item);
    }
  }
  replaceChildren(...items: SealDomNode[]): void {
    for (const prev of [...this.children]) prev.parentNode = null;
    this.children.length = 0;
    this.plainText = "";
    this.append(...items);
  }
  remove(): void {
    if (!this.parentNode) return;
    const pos = this.parentNode.children.indexOf(this);
    if (pos >= 0) this.parentNode.children.splice(pos, 1);
    this.parentNode = null;
  }
  focus(): void {}
  click(): void { this.dispatchEvent(new Event("click")); }
  addEventListener(evType: string, cb: (ev: Event) => void): void {
    this.handlers.set(evType, [...(this.handlers.get(evType) ?? []), cb]);
  }
  removeEventListener(evType: string, cb: (ev: Event) => void): void {
    this.handlers.set(evType, (this.handlers.get(evType) ?? []).filter((fn) => fn !== cb));
  }
  dispatchEvent(ev: Event): boolean {
    for (const cb of [...(this.handlers.get(ev.type) ?? [])]) cb(ev);
    return !ev.defaultPrevented;
  }
  querySelector(selector: string): SealDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): SealDomNode[] {
    const found: SealDomNode[] = [];
    const matchNode = (cand: SealDomNode): boolean => {
      if (selector.startsWith("#")) return cand.id === selector.slice(1);
      if (selector.startsWith(".")) return cand.classList.contains(selector.slice(1));
      if (selector === "form") return cand.tagName === "FORM";
      if (selector === "button") return cand.tagName === "BUTTON";
      return false;
    };
    const walk = (cur: SealDomNode): void => {
      for (const ch of cur.children) {
        if (matchNode(ch)) found.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return found;
  }
}

function createSealMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (keyName: string) => map.get(keyName) ?? null,
    key: (idx: number) => [...map.keys()][idx] ?? null,
    removeItem: (keyName: string) => { map.delete(keyName); },
    setItem: (keyName: string, val: string) => { map.set(keyName, String(val)); }
  };
}

function installSealDom(reloadSpy = vi.fn()): { rootApp: SealDomNode; reloadSpy: ReturnType<typeof vi.fn> } {
  const htmlEl = new SealDomNode("html");
  const bodyEl = htmlEl.appendChild(new SealDomNode("body"));
  const rootApp = bodyEl.appendChild(new SealDomNode("div"));
  rootApp.id = "wo-app-root";
  const stubDoc = {
    title: "",
    documentElement: htmlEl,
    body: bodyEl,
    createElement: (tag: string) => new SealDomNode(tag),
    createDocumentFragment: () => new SealDomNode("fragment"),
    getElementById: (idVal: string) => htmlEl.querySelector(`#${idVal}`),
    querySelector: (sel: string) => htmlEl.querySelector(sel),
    querySelectorAll: (sel: string) => htmlEl.querySelectorAll(sel)
  };
  const stubWin = {
    location: { search: "", pathname: "/", origin: "https://docspace.local", reload: reloadSpy },
    document: stubDoc,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true
  };
  vi.stubGlobal("document", stubDoc);
  vi.stubGlobal("window", stubWin);
  vi.stubGlobal("HTMLElement", SealDomNode);
  vi.stubGlobal("localStorage", createSealMemoryStorage());
  vi.stubGlobal("sessionStorage", createSealMemoryStorage());
  return { rootApp, reloadSpy };
}

async function loadSealNodeTools(): Promise<{ fsMod: NodeFsTools; pathMod: NodePathTools; rootDir: string }> {
  const fsName = "node:fs";
  const pathName = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsName)) as unknown as NodeFsTools;
  const pathMod = (await import(/* @vite-ignore */ pathName)) as unknown as NodePathTools;
  return { fsMod, pathMod, rootDir: pathMod.resolve(".") };
}

const ALLOWED_SHORT_IDENTIFIERS = new Set(["i", "j", "k", "_"]);

function countNonCommentLines(lines: readonly string[], startLine: number, endLine: number): number {
  let count = 0;
  for (let i = startLine + 1; i < endLine; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) count += 1;
  }
  return count;
}

function auditSourceFileForSeal(relPath: string, sourceText: string): string[] {
  const lines = sourceText.split(/\r?\n/);
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.ES2022, true);
  const issues: string[] = [];
  const walk = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      issues.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} forbidden 'any'`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      issues.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} empty catch`);
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      if (node.name.text.length === 1 && !ALLOWED_SHORT_IDENTIFIERS.has(node.name.text)) {
        issues.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.name.getStart(sf)).line + 1} single-char '${node.name.text}'`);
      }
    }
    const isFunc =
      ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node);
    if (isFunc && node.body && ts.isBlock(node.body)) {
      const startLn = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
      const endLn = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
      const effLines = countNonCommentLines(lines, startLn, endLn);
      if (effLines > 40) issues.push(`${relPath}:${startLn + 1} function has ${effLines} effective lines (> 40)`);
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return issues;
}

async function verifyR2009AndR2014ProbeTimeout503AndSafeFatalDom(): Promise<void> {
  const { rootApp, reloadSpy } = installSealDom();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  expect(await probeDocSpaceBackendOnline(500)).toBe(true);

  vi.stubGlobal("fetch", vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  })));
  expect(await probeDocSpaceBackendOnline(25)).toBe(false);

  renderFatalBootError(new Error("<img src=x onerror=alert(1)>BootFailed"));
  expect(rootApp.textContent).toContain("<img src=x onerror=alert(1)>BootFailed");
  expect(rootApp.querySelectorAll("img")).toHaveLength(0);
  const retryBtn = rootApp.querySelector("button");
  expect(retryBtn).not.toBeNull();
  retryBtn?.click();
  expect(reloadSpy).toHaveBeenCalledTimes(1);
}

async function verifyR2010Wizard409AutoSwitchToLoginCase(): Promise<void> {
  const { rootApp } = installSealDom();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const urlStr = String(input);
    if (urlStr.includes("/api/v1/portal/setup")) {
      return new Response(JSON.stringify({ success: false, error: { code: "CONFLICT", message: "already initialized" } }), { status: 409 });
    }
    if (urlStr.includes("/api/v1/portal/bootstrap")) {
      const boot: BootstrapStatus = { isInitialized: true, portalTitle: "CorpCloud", brandName: "Office", defaultLocale: "zh-CN", tfaMode: "none" };
      return new Response(JSON.stringify({ success: true, data: boot }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  }));

  const api = new DocSpaceApiClient("");
  const uninitBoot: BootstrapStatus = { isInitialized: false, portalTitle: "InitSpace", brandName: "Office", defaultLocale: "zh-CN", tfaMode: "none" };
  renderAuthGatewayView(rootApp as unknown as HTMLElement, api, uninitBoot, "", false, {
    onAuthenticated: () => undefined,
    onExternalLinkUnlocked: () => undefined
  });

  (rootApp.querySelector("#ds-setup-portal") as SealDomNode).value = "My Portal";
  (rootApp.querySelector("#ds-setup-email") as SealDomNode).value = "admin";
  (rootApp.querySelector("#ds-setup-name") as SealDomNode).value = "Admin";
  (rootApp.querySelector("#ds-setup-password") as SealDomNode).value = "StrongPass#2026";
  (rootApp.querySelector("#ds-setup-password-confirm") as SealDomNode).value = "StrongPass#2026";
  rootApp.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));

  await new Promise((resolve) => globalThis.setTimeout(resolve, 40));
  expect(rootApp.querySelector("#ds-login-email")).not.toBeNull();
  expect(rootApp.textContent).toContain(t("docspace.r20.wizardAlreadyInitializedNotice"));
}

async function verifyR2011ToR2013RestoreCleanupValidationAnd503Guard(): Promise<void> {
  installSealDom();
  expect(validateBackupRestoreArchive({ name: "../evil.tar.gz", size: 128 })).toBe(t("docspace.r20.backupInvalidFileNameErr"));
  expect(validateBackupRestoreArchive({ name: "sub\\evil.tar.gz", size: 128 })).toBe(t("docspace.r20.backupInvalidFileNameErr"));
  expect(validateBackupRestoreArchive({ name: "clean_backup.tar.gz", size: 1024 })).toBe("");

  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    success: true,
    data: { aiServicesEnabled: false, timezoneName: "UTC", logoUrl: "", adminMessage: "", limitDevtoolsToAdmins: true, trustedMailDomains: [], auditRetentionDays: 30 }
  }), { status: 200 })));
  await fetchPublicGovernance();
  expect(getCachedPortalGovernanceFlags().aiServicesEnabled).toBe(false);
  resetCachedPortalGovernanceState();
  clearAuthBrandAndBannerCache();
  expect(getCachedPortalGovernanceFlags().aiServicesEnabled).toBe(true);

  const unauthSpy = vi.fn();
  const api = new DocSpaceApiClient("tok-active");
  api.setOnUnauthorized(unauthSpy);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    success: false,
    error: { code: "SERVICE_UNAVAILABLE", message: "portal is restoring from backup" }
  }), { status: 503 })));
  await expect(api.request("GET", "/api/v1/sections/@my")).rejects.toMatchObject({
    statusCode: 503,
    message: t("docspace.r20.portalRestoringMaintenanceErr")
  } as Partial<DocSpaceApiError>);
  expect(unauthSpy).not.toHaveBeenCalled();
}

async function verifyR2017ToR2019DockerAndAstQualityGates(): Promise<void> {
  const { fsMod, pathMod, rootDir } = await loadSealNodeTools();
  const dockerfileText = fsMod.readFileSync(pathMod.join(rootDir, "Dockerfile"), "utf8");
  expect(dockerfileText).toContain("COPY dist/shell_bundle.json ./dist/shell_bundle.json");
  expect(dockerfileText).toContain("COPY reverse/03_rcc_unpacked_resources");
  expect(dockerfileText).toContain("COPY reverse/06_embedded_qrc_in_macho");
  expect(dockerfileText).toContain("USER docspace:docspace");
  expect(dockerfileText).toContain("HEALTHCHECK");

  const ignoreText = fsMod.readFileSync(pathMod.join(rootDir, ".dockerignore"), "utf8");
  expect(ignoreText).toContain(".git/");
  expect(ignoreText).toContain("!reverse/03_rcc_unpacked_resources/");
  expect(ignoreText).toContain("!reverse/06_embedded_qrc_in_macho/");

  const composeText = fsMod.readFileSync(pathMod.join(rootDir, "docker-compose.yml"), "utf8");
  expect(composeText).toContain("POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-docspace_dev_secret}");
  expect(composeText).toContain("healthcheck:");
  expect(fsMod.existsSync(pathMod.join(rootDir, ".env.example"))).toBe(true);

  const guardedPaths = [
    "src/bootstrap.ts",
    "src/docspace/apiClient.ts",
    "src/docspace/authViews.ts",
    "src/docspace/backupAndStorageViews.ts",
    "src/docspace/portalGovernanceViews.ts",
    "src/docspace/__tests__/DocSpaceRound20ProductionSeal.test.ts"
  ];
  const allIssues = guardedPaths.flatMap((rel) =>
    auditSourceFileForSeal(rel, fsMod.readFileSync(pathMod.join(rootDir, rel), "utf8"))
  );
  expect(allIssues).toEqual([]);
}

describe("Round 20 Cold-Start Recovery, Backup Integrity & Production Seal (R20-09 ~ R20-21)", () => {
  beforeEach(() => {
    setLocale("zh-CN");
  });

  afterEach(() => {
    resetCachedPortalGovernanceState();
    clearAuthBrandAndBannerCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R20-09 & R20-14: enforces /api/v1/health timeout, treats 503 as online, and renders safe text-only fatal UI", verifyR2009AndR2014ProbeTimeout503AndSafeFatalDom);
  it("R20-10: auto-switches wizard to password sign-in view upon concurrent 409 Conflict", verifyR2010Wizard409AutoSwitchToLoginCase);
  it("R20-11 ~ R20-13: validates archive path chars, resets governance cache on restore, and keeps session on 503", verifyR2011ToR2013RestoreCleanupValidationAnd503Guard);
  it("R20-17 ~ R20-19 & Quality Gate: validates non-root Dockerfile/Compose/Ignore and AST <= 40 effective lines", verifyR2017ToR2019DockerAndAstQualityGates);
});
