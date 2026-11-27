import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { buildAuditCsvWithUtf8Bom } from "../adminSettingsAndDevTools";
import {
  convertLocalDateInputToEndOfDayIso,
  escapeHtmlAttributeValue,
  exportAuditRowsToCsvText,
  formatExpiresAtToLocalDateInput,
  generateDocSpaceSdkSnippet,
  isExternalLinkExpired,
  sanitizeCsvFormulaCell,
  serializeSafeJsonForInlineScript,
  validateInviteExpiryAndMaxUses
} from "../adminTypesAndApi";
import { validateMcpServerDraft } from "../aiAndMcpSettingsView";
import { isSafeMarkdownImageUrl, renderMarkdownToFragment } from "../aiMarkdownRenderer";
import { copyTextWithFallback } from "../clipboardFallback";
import { escapeCsvCell, validateMetadataTemplateDraft } from "../enterpriseExtViews";
import { buildSafeShareEmbedIframeSnippet } from "../inspectorShareSection";
import {
  formatRoomQuotaBytesToGbInput,
  parseRoomQuotaGbInputToBytes,
  validateVdrLifetimeDays,
  validateVdrWatermarkConfig
} from "../roomDialogs";

interface MiniDomNode {
  tagName: string;
  nodeType: number;
  textContent: string;
  className: string;
  value: string;
  readOnly: boolean;
  tabIndex: number;
  src: string;
  href: string;
  alt: string;
  loading: string;
  decoding: string;
  target: string;
  rel: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  attributes: Map<string, string>;
  children: MiniDomNode[];
  parentNode: MiniDomNode | null;
  isConnected: boolean;
  appendChild: (child: MiniDomNode) => MiniDomNode;
  append: (...nodes: MiniDomNode[]) => void;
  remove: () => void;
  setAttribute: (name: string, val: string) => void;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  removeAttribute: (name: string) => void;
  focus: () => void;
  select: () => void;
  setSelectionRange: (start: number, end: number) => void;
  querySelectorAll: (tagOrClass: string) => MiniDomNode[];
  querySelector: (tagOrClass: string) => MiniDomNode | null;
}

interface MiniDomRuntime {
  activeEl: MiniDomNode | null;
  selectedInputs: MiniDomNode[];
}

function matchesMiniSelector(node: MiniDomNode, selector: string): boolean {
  const clean = selector.trim();
  if (clean.startsWith(".")) {
    return node.className.split(/\s+/).includes(clean.slice(1));
  }
  if (clean === "[data-ai-copy-code='1']" || clean === '[data-ai-copy-code="1"]') {
    return node.dataset.aiCopyCode === "1";
  }
  return node.tagName.toLowerCase() === clean.toLowerCase();
}

function queryMiniSubtree(root: MiniDomNode, selector: string): MiniDomNode[] {
  const found: MiniDomNode[] = [];
  const walk = (cur: MiniDomNode): void => {
    for (const child of cur.children) {
      if (child.nodeType === 1 && matchesMiniSelector(child, selector)) {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return found;
}

function createMiniNode(tagName: string, nodeType: number, rt: MiniDomRuntime): MiniDomNode {
  const node: MiniDomNode = {
    tagName: tagName.toUpperCase(),
    nodeType,
    textContent: "",
    className: "",
    value: "",
    readOnly: false,
    tabIndex: 0,
    src: "",
    href: "",
    alt: "",
    loading: "",
    decoding: "",
    target: "",
    rel: "",
    style: { cssText: "" },
    dataset: {},
    attributes: new Map<string, string>(),
    children: [],
    parentNode: null,
    isConnected: false,
    appendChild: (child: MiniDomNode) => appendMiniChild(node, child),
    append: (...items: MiniDomNode[]) => items.forEach((item) => node.appendChild(item)),
    remove: () => detachMiniNode(node),
    setAttribute: (attrName: string, attrVal: string) => node.attributes.set(attrName, attrVal),
    getAttribute: (attrName: string) => node.attributes.get(attrName) ?? null,
    hasAttribute: (attrName: string) => node.attributes.has(attrName),
    removeAttribute: (attrName: string) => { node.attributes.delete(attrName); },
    focus: () => { rt.activeEl = node; },
    select: () => { rt.selectedInputs.push(node); },
    setSelectionRange: () => undefined,
    querySelectorAll: (selector: string) => queryMiniSubtree(node, selector),
    querySelector: (selector: string) => queryMiniSubtree(node, selector)[0] ?? null
  };
  return node;
}

function appendMiniChild(parent: MiniDomNode, child: MiniDomNode): MiniDomNode {
  if (child.tagName === "#FRAGMENT") {
    for (const sub of [...child.children]) parent.appendChild(sub);
    child.children.length = 0;
    return child;
  }
  child.parentNode = parent;
  child.isConnected = parent.isConnected;
  parent.children.push(child);
  return child;
}

function detachMiniNode(node: MiniDomNode): void {
  if (node.parentNode) {
    node.parentNode.children = node.parentNode.children.filter((item) => item !== node);
    node.parentNode = null;
  }
  node.isConnected = false;
}

function createMiniDomEnv(execCopyReturn: boolean | "throw"): {
  execCalls: string[];
  getActiveElement: () => MiniDomNode | null;
  makeElement: (tag: string) => MiniDomNode;
  selectedInputs: MiniDomNode[];
  selectedRangeTargets: MiniDomNode[];
} {
  const execCalls: string[] = [];
  const selectedRangeTargets: MiniDomNode[] = [];
  const rt: MiniDomRuntime = { activeEl: null, selectedInputs: [] };
  const body = createMiniNode("body", 1, rt);
  body.isConnected = true;

  vi.stubGlobal("document", {
    body,
    get activeElement() {
      return rt.activeEl;
    },
    createElement: (tag: string) => createMiniNode(tag, 1, rt),
    createDocumentFragment: () => createMiniNode("#fragment", 11, rt),
    createTextNode: (txt: string) => Object.assign(createMiniNode("#text", 3, rt), { textContent: txt }),
    execCommand: (cmd: string) => {
      execCalls.push(cmd);
      if (execCopyReturn === "throw") throw new Error("execCommand blocked");
      return execCopyReturn;
    },
    createRange: () => ({ selectNodeContents: (el: MiniDomNode) => selectedRangeTargets.push(el) })
  });
  vi.stubGlobal("window", {
    getSelection: () => ({ removeAllRanges: () => undefined, addRange: () => undefined })
  });

  return {
    execCalls,
    getActiveElement: () => rt.activeEl,
    makeElement: (tag: string) => {
      const el = createMiniNode(tag, 1, rt);
      body.appendChild(el);
      return el;
    },
    selectedInputs: rt.selectedInputs,
    selectedRangeTargets
  };
}

describe("Round 12A: 内网 HTTP 剪贴板安全回退机制", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("zh-CN");
  });

  it("R12-01: copyTextWithFallback 优先使用 Clipboard API，非安全 HTTP 回退 execCommand 并恢复原焦点", async () => {
    const env = createMiniDomEnv(true);
    const triggerBtn = env.makeElement("button");
    triggerBtn.focus();

    const writeTextOk = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: writeTextOk } });
    expect(await copyTextWithFallback("sk-live-secret")).toBe(true);
    expect(writeTextOk).toHaveBeenCalledWith("sk-live-secret");
    expect(env.execCalls).toEqual([]);

    vi.stubGlobal("navigator", {});
    expect(await copyTextWithFallback("TOTP-BACKUP-CODE")).toBe(true);
    expect(env.execCalls).toEqual(["copy"]);
    expect(env.getActiveElement()).toBe(triggerBtn);
  });

  it("R12-01: 当 Clipboard API 与 execCommand 均失败时返回 false 并自动选中回退展示元素", async () => {
    const env = createMiniDomEnv(false);
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn(async () => { throw new Error("NotAllowedError"); }) }
    });
    const fallbackInput = env.makeElement("input");
    fallbackInput.value = "sk-once-api-key";
    expect(await copyTextWithFallback("sk-once-api-key", fallbackInput as unknown as HTMLInputElement)).toBe(false);
    expect(env.selectedInputs).toContain(fallbackInput);

    const fallbackPre = env.makeElement("pre");
    fallbackPre.textContent = "CODE-1\nCODE-2";
    expect(await copyTextWithFallback("CODE-1\nCODE-2", fallbackPre as unknown as HTMLElement)).toBe(false);
    expect(env.selectedRangeTargets).toContain(fallbackPre);
  });
});

describe("Round 12B: 外链本地时区转换、邀请参数、元数据模板与房间策略校验", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("zh-CN");
  });

  it("R12-02 & R12-04: 外链到期日期按本地时区日末转换与本地回显，识别过期链接并校验邀请次数", () => {
    const iso = convertLocalDateInputToEndOfDayIso("2026-11-25");
    expect(iso).toBe(new Date(2026, 10, 25, 23, 59, 59, 999).toISOString());
    expect(convertLocalDateInputToEndOfDayIso("2026-02-31")).toBeUndefined();

    const earlyMorningLocal = new Date(2026, 10, 26, 0, 30, 0, 0).toISOString();
    expect(formatExpiresAtToLocalDateInput(earlyMorningLocal)).toBe("2026-11-26");

    const nowMs = Date.parse("2026-11-25T12:00:00.000Z");
    expect(isExternalLinkExpired("2026-11-25T11:59:59.000Z", nowMs)).toBe(true);
    expect(isExternalLinkExpired("2026-11-25T12:00:01.000Z", nowMs)).toBe(false);

    expect(validateInviteExpiryAndMaxUses("", false, "", false, "2026-11-25", nowMs).errorText).toBeUndefined();
    expect(validateInviteExpiryAndMaxUses("", false, "0", false, "2026-11-25", nowMs).errorText).toBeTruthy();
    expect(validateInviteExpiryAndMaxUses("", false, "-5", false, "2026-11-25", nowMs).errorText).toBeTruthy();
    expect(validateInviteExpiryAndMaxUses("", false, "2.5", false, "2026-11-25", nowMs).errorText).toBeTruthy();
    expect(validateInviteExpiryAndMaxUses("", false, "", true, "2026-11-25", nowMs).errorText).toBeTruthy();
    expect(validateInviteExpiryAndMaxUses("2026-11-24", false, "10", false, "2026-11-25", nowMs).errorText).toBeTruthy();
    const validInvite = validateInviteExpiryAndMaxUses("2026-11-27", false, "25", false, "2026-11-25", nowMs);
    expect(validInvite.maxUseCount).toBe(25);
    expect(validInvite.expiresAt).toBe(new Date(2026, 10, 27, 23, 59, 59, 999).toISOString());
  });
});

describe("Round 12B2: 元数据模板、房间 0 字节禁写配额与 VDR 策略校验", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("zh-CN");
  });

  it("R12-06 ~ R12-08: 元数据模板校验半填行与重复项，房间保留 0 字节禁写配额，VDR 拦截非法保留期与空水印", () => {
    expect(validateMetadataTemplateDraft("台账", [{ rawName: "金额", fieldType: "number", rawOptionsText: "" }, { rawName: " ", fieldType: "string", rawOptionsText: "" }]).errorText).toBeTruthy();
    expect(validateMetadataTemplateDraft("台账", [{ rawName: "Dept", fieldType: "string", rawOptionsText: "" }, { rawName: "dept", fieldType: "string", rawOptionsText: "" }]).errorText).toBeTruthy();
    expect(validateMetadataTemplateDraft("台账", [{ rawName: "密级", fieldType: "single_choice", rawOptionsText: "公开, , 绝密" }]).errorText).toBeTruthy();
    expect(validateMetadataTemplateDraft("台账", [{ rawName: "密级", fieldType: "single_choice", rawOptionsText: "绝密, 绝密" }]).errorText).toBeTruthy();
    expect(validateMetadataTemplateDraft("台账", [{ rawName: "密级", fieldType: "single_choice", rawOptionsText: "公开, 内部, 绝密" }]).fields?.[0]?.options?.length).toBe(3);

    expect(formatRoomQuotaBytesToGbInput(0)).toBe("0");
    expect(formatRoomQuotaBytesToGbInput(-2)).toBe("");
    expect(parseRoomQuotaGbInputToBytes("0")).toEqual({ quotaBytes: 0 });
    expect(parseRoomQuotaGbInputToBytes("")).toEqual({ quotaBytes: -2 });
    expect(parseRoomQuotaGbInputToBytes("-1").errorText).toBeTruthy();

    expect(validateVdrLifetimeDays("-7").errorText).toBeTruthy();
    expect(validateVdrLifetimeDays("0").errorText).toBeTruthy();
    expect(validateVdrLifetimeDays("30")).toEqual({ periodDays: 30 });
    expect(validateVdrWatermarkConfig(true, "   ", new Set())).toBeTruthy();
    expect(validateVdrWatermarkConfig(true, "", new Set(["username"]))).toBe("");
  });
});

describe("Round 12C: SDK 代码防闭合逃逸与 AI Markdown 安全渲染", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("zh-CN");
  });

  it("R12-10: SDK 代码生成器与外链 iframe 嵌入代码严格转义 </script> 闭合逃逸与属性引号", () => {
    const snippet = generateDocSpaceSdkSnippet({
      baseOrigin: 'https://docs.corp.local" onload="alert(1)',
      frameId: 'slot"><script>alert(1)</script>',
      mode: "editor",
      targetId: "file-1",
      linkToken: '</script><script>alert("xss")</script>&foo=1',
      locale: "zh-CN",
      width: "100%",
      height: "640px"
    });
    expect(snippet).not.toContain("</script><script>");
    expect(snippet).not.toContain('<div id="slot"><script>');
    expect(snippet).toContain("\\u003c/script\\u003e");
    expect(snippet).toContain("\\u0026foo=1");

    const jsonMatch = /initFrame\((\{[\s\S]*?\})\);/.exec(snippet);
    const parsedPayload = JSON.parse(jsonMatch![1]) as { requestToken: string; frameId: string };
    expect(parsedPayload.requestToken).toBe('</script><script>alert("xss")</script>&foo=1');

    const safeIframe = buildSafeShareEmbedIframeSnippet(
      'https://docs.corp.local/?a=1&b="><script>alert(1)</script>',
      `Quarterly "Report" <2026> & 'Draft'`
    );
    expect(safeIframe).not.toContain("<script>");
    expect(safeIframe).toContain("&quot;&gt;&lt;script&gt;");
    expect(escapeHtmlAttributeValue(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
    expect(serializeSafeJsonForInlineScript({ tag: "</script>&" })).toContain("\\u003c/script\\u003e\\u0026");
  });
});

describe("Round 12D: AI Markdown 代码块复制栏与图片白名单", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("zh-CN");
  });

  it("R12-11: AI Markdown 渲染代码块复制按钮与安全白名单图片，阻断 javascript/data 协议图片", () => {
    createMiniDomEnv(true);
    expect(isSafeMarkdownImageUrl("https://cdn.example.com/chart.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("http://192.168.1.10:8080/api/img.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("/api/v1/files/123/preview.png")).toBe(true);
    expect(isSafeMarkdownImageUrl("//evil.example.com/steal.png")).toBe(false);
    expect(isSafeMarkdownImageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMarkdownImageUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);

    const frag = renderMarkdownToFragment([
      "```ts",
      "const answer = 42;",
      "```",
      "",
      "![架构图](/api/v1/files/arch.png)",
      "![恶意图](javascript:alert(1))"
    ].join("\n")) as unknown as MiniDomNode;

    const imgs = frag.querySelectorAll("img");
    expect(imgs.length).toBe(1);
    expect(imgs[0].src).toBe("/api/v1/files/arch.png");
    expect(imgs[0].getAttribute("loading")).toBe("lazy");
    expect(frag.querySelectorAll("[data-ai-copy-code='1']").length).toBe(1);
    expect(frag.querySelectorAll("code").some((node) => node.textContent === "const answer = 42;")).toBe(true);
  });
});

describe("Round 12E: 审计 CSV 防公式注入与 MCP 表单校验", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLocale("zh-CN");
  });

  it("R12-12: 审计与登录日志 CSV 防公式注入并补齐 UTF-8 BOM，MCP 服务地址严格校验 HTTP/HTTPS", () => {
    expect(sanitizeCsvFormulaCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeCsvFormulaCell('  "=SUM(A1:A2)')).toBe(`'  "=SUM(A1:A2)`);
    expect(sanitizeCsvFormulaCell("\t+1+2")).toBe("'\t+1+2");
    expect(sanitizeCsvFormulaCell("\r@evil")).toBe("'\r@evil");
    expect(escapeCsvCell("-2+3")).toBe("'-2+3");

    const csvWithBom = buildAuditCsvWithUtf8Bom(
      [{ id: 1, actorName: "+Admin", action: "file.create", entryType: "file", clientIp: "10.0.0.1", createdAt: "2026-11-25T00:00:00Z" }],
      [{ id: 2, emailAttempted: '=HYPERLINK("http://evil")', action: "auth.login.fail", isSuccess: false, clientIp: "10.0.0.9", createdAt: "2026-11-25T00:01:00Z" }]
    );
    expect(csvWithBom.startsWith("\uFEFF")).toBe(true);
    const rawCsv = exportAuditRowsToCsvText(
      [],
      [{ id: 9, emailAttempted: '  @IMPORTXML("http://evil")', action: "auth.login", isSuccess: false, clientIp: "127.0.0.1", createdAt: "2026-11-25T00:00:00Z" }]
    );
    expect(rawCsv).toContain(`"'  @IMPORTXML(""http://evil"")"`);

    expect(validateMcpServerDraft("", "https://mcp.example.com")).toBeTruthy();
    expect(validateMcpServerDraft("docs", "javascript:alert(1)")).toBeTruthy();
    expect(validateMcpServerDraft("docs", "https://mcp.example.com/sse")).toBe("");
    expect(validateMcpServerDraft("intranet-mcp", "http://192.168.1.20:3001/mcp")).toBe("");
  });
});
