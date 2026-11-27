import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import {
  MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES,
  MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRY_COUNT,
  computeCrc32Checksum,
  decodeZipArchive,
  encodeZipStoreArchive
} from "../ZipArchiveCodec";
import {
  MAX_XML_NESTING_DEPTH,
  parseXmlDocument,
  unescapeXml
} from "../docx/DocxXmlDom";
import {
  MAX_PDF_FLATE_STREAM_UNCOMPRESSED_BYTES,
  extractRealPdfPagesFromBinary,
  tryInflateFlateStream
} from "../WoContentRecognizeAndPdfStream";
import {
  exportEtSheetsToXlsxBytes,
  importXlsxWorkbookFromBytes
} from "../XlsxCodec";
import { exportWriterDocToDocxBytes } from "../DocxCodec";
import {
  DocSpaceCollabSocket,
  type CollabAuthCredentials,
  type CollabSocketMessage
} from "../../docspace/wsClient";
import {
  DocSpaceEditorSessionController,
  resolveCollabExternalCredentials,
  type EditorHostKernelBridge
} from "../../docspace/editorHostBridge";
import {
  closeActiveDocSpaceEditorSession,
  isActiveEditorLoadBlocked,
  launchDocSpaceEditorSession,
  triggerActiveDocSpaceSave,
  type MainShellEditorHooks
} from "../../docspace/editorMainWiring";
import type { DocSpaceApiClient } from "../../docspace/apiClient";
import type { EditorOpenConfig, EditorPermissions, FileEntry } from "../../docspace/types";
import type { PerTabDocumentRecord } from "../DocumentPersistence";
import { createInitialEtState } from "../EtSpreadsheetCanvas";
import type { WoComponentKind } from "../../types/woBundle";

async function compressRawBytes(plainBytes: Uint8Array, format: "deflate" | "deflate-raw"): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate");
  const writer = stream.writable.getWriter();
  const inputCopy = new Uint8Array(plainBytes.byteLength);
  inputCopy.set(plainBytes);
  const writeTask = writer.write(inputCopy).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    totalLen += step.value.byteLength;
  }
  await writeTask;
  const merged = new Uint8Array(totalLen);
  let cursor = 0;
  for (const chunk of chunks) {
    merged.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return format === "deflate-raw" ? merged.subarray(2, merged.byteLength - 4) : merged;
}

function buildCustomDeflateZip(
  fileName: string,
  compressedData: Uint8Array,
  fakeUncompressedSize: number,
  crc32Val: number,
  overrideTotalEntries?: number,
  duplicateOverlappingEntry = false
): Uint8Array {
  const nameBytes = new TextEncoder().encode(fileName);
  const localHeader = new Uint8Array(30 + nameBytes.length);
  const localView = new DataView(localHeader.buffer);
  localView.setUint32(0, 0x04034b50, true);
  localView.setUint16(4, 20, true);
  localView.setUint16(8, 8, true);
  localView.setUint32(14, crc32Val, true);
  localView.setUint32(18, compressedData.length, true);
  localView.setUint32(22, fakeUncompressedSize, true);
  localView.setUint16(26, nameBytes.length, true);
  localHeader.set(nameBytes, 30);

  const makeCentral = (entryNameBytes: Uint8Array, localOffset: number): Uint8Array => {
    const central = new Uint8Array(46 + entryNameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(10, 8, true);
    centralView.setUint32(16, crc32Val, true);
    centralView.setUint32(20, compressedData.length, true);
    centralView.setUint32(24, fakeUncompressedSize, true);
    centralView.setUint16(28, entryNameBytes.length, true);
    centralView.setUint32(42, localOffset, true);
    central.set(entryNameBytes, 46);
    return central;
  };

  const centralOne = makeCentral(nameBytes, 0);
  const secondNameBytes = new TextEncoder().encode(`dup_${fileName}`);
  const centralList = duplicateOverlappingEntry ? [centralOne, makeCentral(secondNameBytes, 0)] : [centralOne];
  const centralTotalLen = centralList.reduce((sum, buf) => sum + buf.length, 0);
  const centralOffset = localHeader.length + compressedData.length;
  const entryCount = overrideTotalEntries ?? centralList.length;

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entryCount, true);
  eocdView.setUint16(10, entryCount, true);
  eocdView.setUint32(12, centralTotalLen, true);
  eocdView.setUint32(16, centralOffset, true);

  const out = new Uint8Array(centralOffset + centralTotalLen + eocd.length);
  let offset = 0;
  for (const part of [localHeader, compressedData, ...centralList, eocd]) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

class FakeR12WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeR12WebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readonly url: string;
  readonly sentFrames: string[] = [];
  readyState = FakeR12WebSocket.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeR12WebSocket.instances.push(this);
  }

  send(rawFrame: string): void {
    this.sentFrames.push(rawFrame);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeR12WebSocket.CLOSED;
    const handler = this.onclose;
    if (handler) {
      handler({ code, reason } as CloseEvent);
    }
  }

  simulateOpen(): void {
    this.readyState = FakeR12WebSocket.OPEN;
    this.onopen?.({} as Event);
  }

  simulateServerJson(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent<string>);
  }
}

class MiniR12Element {
  tagName: string;
  id = "";
  className = "";
  type = "";
  disabled = false;
  hidden = false;
  textContent = "";
  private htmlVal = "";
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> & { cssText: string } = { cssText: "" };
  readonly children: MiniR12Element[] = [];
  parentNode: MiniR12Element | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  readonly classList = {
    add: (...tokens: string[]): void => {
      const merged = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const tok of tokens) if (tok) merged.add(tok);
      this.className = [...merged].join(" ");
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((tok) => tok && !drop.has(tok)).join(" ");
    },
    contains: (tok: string): boolean => this.className.split(/\s+/).includes(tok)
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get innerHTML(): string {
    return this.htmlVal;
  }

  set innerHTML(next: string) {
    this.htmlVal = next;
    if (next === "") {
      this.children.length = 0;
      this.textContent = "";
    }
  }

  setAttribute(attrName: string, attrVal: string): void {
    this.attrs.set(attrName, attrVal);
    if (attrName === "id") this.id = attrVal;
    if (attrName === "class") this.className = attrVal;
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, chr: string) => chr.toUpperCase());
      this.dataset[camel] = attrVal;
    }
  }

  getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    return this.attrs.get(attrName) ?? null;
  }

  removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
    if (attrName.startsWith("data-")) {
      const camel = attrName.slice(5).replace(/-([a-z])/g, (_all, chr: string) => chr.toUpperCase());
      delete this.dataset[camel];
    }
  }

  hasAttribute(attrName: string): boolean {
    return this.attrs.has(attrName);
  }

  appendChild<TNode extends MiniR12Element>(node: TNode): TNode {
    if (node instanceof MiniR12Element) {
      node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
    return node;
  }

  append(...items: Array<MiniR12Element | { textContent?: string }>): void {
    for (const item of items) {
      if (item instanceof MiniR12Element) this.appendChild(item);
      else if (item?.textContent) this.textContent += item.textContent;
    }
  }

  remove(): void {
    if (!this.parentNode) return;
    const pos = this.parentNode.children.indexOf(this);
    if (pos >= 0) this.parentNode.children.splice(pos, 1);
    this.parentNode = null;
  }

  addEventListener(eventName: string, handler: (ev: unknown) => void): void {
    const group = this.listeners.get(eventName) ?? new Set<(ev: unknown) => void>();
    group.add(handler);
    this.listeners.set(eventName, group);
  }

  removeEventListener(eventName: string, handler: (ev: unknown) => void): void {
    this.listeners.get(eventName)?.delete(handler);
  }

  click(): void {
    for (const handler of this.listeners.get("click") ?? []) {
      handler({ type: "click", target: this });
    }
  }

  querySelector(selector: string): MiniR12Element | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MiniR12Element[] {
    const parts = selector.split(",").map((seg) => seg.trim()).filter(Boolean);
    const hits: MiniR12Element[] = [];
    const walk = (cursor: MiniR12Element): void => {
      for (const child of cursor.children) {
        if (parts.some((part) => matchesSimpleSelector(child, part))) hits.push(child);
        walk(child);
      }
    };
    walk(this);
    return hits;
  }
}

function matchesSimpleSelector(el: MiniR12Element, sel: string): boolean {
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith(".")) {
    return sel
      .slice(1)
      .split(".")
      .every((cls) => el.classList.contains(cls));
  }
  if (sel === '[data-editor-modal="true"]') return el.dataset.editorModal === "true";
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function installMiniBrowserEnv(): { restore: () => void; body: MiniR12Element; getElementById: (id: string) => MiniR12Element | null } {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevNav = (globalThis as { navigator?: unknown }).navigator;
  const prevWs = (globalThis as { WebSocket?: unknown }).WebSocket;
  const prevCustomEv = (globalThis as { CustomEvent?: unknown }).CustomEvent;
  const prevFetch = globalThis.fetch;

  class MiniCustomEvent<TDetail = unknown> {
    readonly type: string;
    readonly detail: TDetail | undefined;
    constructor(type: string, init?: { detail?: TDetail }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  FakeR12WebSocket.instances = [];
  const docEl = new MiniR12Element("html");
  const body = new MiniR12Element("body");
  docEl.appendChild(body);
  const findById = (root: MiniR12Element, targetId: string): MiniR12Element | null => {
    if (root.id === targetId) return root;
    for (const child of root.children) {
      const hit = findById(child, targetId);
      if (hit) return hit;
    }
    return null;
  };
  const fakeDoc = {
    title: "",
    documentElement: docEl,
    body,
    activeElement: null,
    createElement: (tag: string) => new MiniR12Element(tag),
    createTextNode: (txt: string) => ({ textContent: txt }),
    getElementById: (id: string) => findById(docEl, id),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  };
  const fakeWin = {
    location: { protocol: "http:", host: "localhost:8080", search: "" },
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    setTimeout: (handler: TimerHandler, timeout?: number) => globalThis.setTimeout(handler, timeout),
    clearTimeout: (timerId?: number) => globalThis.clearTimeout(timerId),
    setInterval: (handler: TimerHandler, timeout?: number) => globalThis.setInterval(handler, timeout),
    clearInterval: (timerId?: number) => globalThis.clearInterval(timerId),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  };

  Object.defineProperty(globalThis, "window", { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "WebSocket", { value: FakeR12WebSocket, configurable: true, writable: true });
  Object.defineProperty(globalThis, "fetch", {
    value: vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })),
    configurable: true,
    writable: true
  });
  if (typeof prevCustomEv === "undefined") {
    Object.defineProperty(globalThis, "CustomEvent", { value: MiniCustomEvent, configurable: true, writable: true });
  }

  return {
    body,
    getElementById: fakeDoc.getElementById,
    restore: (): void => {
      Object.defineProperty(globalThis, "window", { value: prevWin, configurable: true, writable: true });
      Object.defineProperty(globalThis, "document", { value: prevDoc, configurable: true, writable: true });
      Object.defineProperty(globalThis, "navigator", { value: prevNav, configurable: true, writable: true });
      Object.defineProperty(globalThis, "WebSocket", { value: prevWs, configurable: true, writable: true });
      Object.defineProperty(globalThis, "fetch", { value: prevFetch, configurable: true, writable: true });
      if (typeof prevCustomEv === "undefined") {
        Object.defineProperty(globalThis, "CustomEvent", { value: prevCustomEv, configurable: true, writable: true });
      }
    }
  };
}

function makeDefaultPermissions(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
  return {
    edit: true,
    download: true,
    print: true,
    copy: true,
    review: true,
    comment: true,
    fillForms: true,
    modifyFilter: true,
    modifyContentControl: true,
    protect: true,
    ...overrides
  };
}

function makeTestFile(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id: "file-r12-1",
    folderId: "folder-r12",
    rootFolderType: "personal_root",
    ownerId: "user-1",
    title: "季度报告.docx",
    ext: ".docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    sizeBytes: 1024,
    blobSha256: "00000000",
    isFavorite: false,
    isTemplate: false,
    effectiveRole: "editing",
    createdAt: "2026-11-24T12:00:00Z",
    updatedAt: "2026-11-24T12:00:00Z",
    capabilities: {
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
      canManageRoom: false
    },
    ...overrides
  };
}

function makeTestOpenConfig(overrides: Partial<EditorOpenConfig> = {}): EditorOpenConfig {
  return {
    fileId: "file-r12-1",
    title: "季度报告.docx",
    componentKind: "writer",
    currentVersion: 1,
    versionGroup: 1,
    docKey: "dockey-r12-v1",
    mode: "edit",
    isQuotaDegradedReadOnly: false,
    isLockedByOther: false,
    isCustomFilterMode: false,
    permissions: makeDefaultPermissions(),
    ...overrides
  };
}

describe("Round 12 (2B-2): R12-20 ZIP 压缩炸弹与畸形包多重防御", () => {
  it("导出安全硬上限常量，并拦截条目总数超限、声明大小超限及区间重叠的畸形 ZIP", async () => {
    expect(MAX_ZIP_ENTRY_COUNT).toBe(4096);
    expect(MAX_SINGLE_ENTRY_UNCOMPRESSED_BYTES).toBe(64 * 1024 * 1024);
    expect(MAX_TOTAL_ARCHIVE_UNCOMPRESSED_BYTES).toBe(160 * 1024 * 1024);

    const smallRaw = new TextEncoder().encode("hello world normal deflate payload");
    const deflated = await compressRawBytes(smallRaw, "deflate-raw");
    const crc = computeCrc32Checksum(smallRaw);

    const validDeflateZip = buildCustomDeflateZip("normal.txt", deflated, smallRaw.length, crc);
    const decodedValid = await decodeZipArchive(validDeflateZip);
    expect(new TextDecoder().decode(decodedValid.get("normal.txt"))).toBe("hello world normal deflate payload");

    const storeZip = encodeZipStoreArchive([{ fileName: "store.txt", content: smallRaw }]);
    expect((await decodeZipArchive(storeZip)).get("store.txt")).toEqual(smallRaw);

    const tooManyEntriesZip = buildCustomDeflateZip("a.txt", deflated, smallRaw.length, crc, 5000);
    await expect(decodeZipArchive(tooManyEntriesZip)).rejects.toThrow(/ZIP 安全拦截.*条目总数/);

    const hugeDeclaredSingleZip = buildCustomDeflateZip("huge.xml", deflated, 80 * 1024 * 1024, crc);
    await expect(decodeZipArchive(hugeDeclaredSingleZip)).rejects.toThrow(/ZIP 安全拦截.*单文件上限/);

    const overlappingSpansZip = buildCustomDeflateZip("overlap.xml", deflated, smallRaw.length, crc, undefined, true);
    await expect(decodeZipArchive(overlappingSpansZip)).rejects.toThrow(/ZIP 安全拦截.*区间重叠/);
  });

  it("流式 Inflate 实时拦截伪造 uncompressedSize = 0 的高膨胀比 ZIP 压缩炸弹", async () => {
    const zeroPayload = new Uint8Array(256 * 1024);
    const deflatedZeros = await compressRawBytes(zeroPayload, "deflate-raw");
    const crc = computeCrc32Checksum(zeroPayload);
    expect(zeroPayload.byteLength / Math.max(1, deflatedZeros.byteLength)).toBeGreaterThan(200);

    const forgedZeroHeaderBomb = buildCustomDeflateZip("word/document.xml", deflatedZeros, 0, crc);
    await expect(decodeZipArchive(forgedZeroHeaderBomb)).rejects.toThrow(/ZIP 安全拦截.*膨胀比/);
  });
});

describe("Round 12 (2B-2): R12-21 DocxXmlDom 惰性文本/实体防护、PDF 流限额与加载阻断防覆盖", () => {
  it("DocxXmlDom 惰性汇总深层树 textContent、安全回退非法实体码点并拦截超深嵌套", () => {
    expect(unescapeXml("A&#x110000;B&#-15;C&#xD800;D&#xDFFF;E&#0;F&#x1F600;")).toBe(
      "A\uFFFDB\uFFFDC\uFFFDD\uFFFDE\uFFFDF😀"
    );

    const safeDepth = 120;
    const openTags = Array.from({ length: safeDepth }, (_unused, idx) => `<n${idx}>`).join("");
    const closeTags = Array.from({ length: safeDepth }, (_unused, idx) => `</n${safeDepth - 1 - idx}>`).join("");
    const parsedRoot = parseXmlDocument(`<root>${openTags}核心正文片段${closeTags}</root>`);
    const propDesc = Object.getOwnPropertyDescriptor(parsedRoot, "textContent");
    expect(typeof propDesc?.get).toBe("function");
    expect(parsedRoot.textContent).toBe("核心正文片段");
    expect(parsedRoot.textContent).toBe("核心正文片段");

    const excessiveDepth = MAX_XML_NESTING_DEPTH + 10;
    const deepOpen = Array.from({ length: excessiveDepth }, () => "<w:p>").join("");
    const deepClose = Array.from({ length: excessiveDepth }, () => "</w:p>").join("");
    expect(() => parseXmlDocument(`<w:document>${deepOpen}boom${deepClose}</w:document>`)).toThrow(
      /XML 安全拦截.*嵌套深度/
    );
  });

  it("PDF FlateDecode 流解压增设单流上限并在超限时立即流式中止抛错", async () => {
    expect(MAX_PDF_FLATE_STREAM_UNCOMPRESSED_BYTES).toBe(32 * 1024 * 1024);
    const inflatedText = "BT /F1 12 Tf 72 720 Td (Safe Stream) Tj ET ".repeat(400);
    const zlibStream = await compressRawBytes(new TextEncoder().encode(inflatedText), "deflate");

    await expect(tryInflateFlateStream(zlibStream, 1024)).rejects.toThrow(/PDF 安全拦截.*FlateDecode/);
    const normalDecoded = await tryInflateFlateStream(zlibStream, 64 * 1024);
    expect(normalDecoded).toContain("Safe Stream");

    const bigZeros = new Uint8Array(64 * 1024);
    const compressedBomb = await compressRawBytes(bigZeros, "deflate");
    expect(compressedBomb.byteLength).toBeLessThan(1000);
    const latinStream = new TextDecoder("latin1").decode(compressedBomb);
    const pdfLatin = `%PDF-1.4\n1 0 obj\n<< /Length ${latinStream.length} /Filter /FlateDecode >>\nstream\n${latinStream}\nendstream\nendobj\n%%EOF`;
    const pdfBytes = new Uint8Array(pdfLatin.length);
    for (let i = 0; i < pdfLatin.length; i += 1) {
      pdfBytes[i] = pdfLatin.charCodeAt(i) & 0xff;
    }
    const extracted = await extractRealPdfPagesFromBinary(pdfBytes, "normal.pdf");
    expect(extracted.length).toBeGreaterThanOrEqual(1);
  });

  it("XlsxCodec 单次解压导入工作簿，且加载损坏/炸弹文档时进入只读阻断态绝不空白覆盖云端", async () => {
    const env = installMiniBrowserEnv();
    try {
      const validXlsx = exportEtSheetsToXlsxBytes(
        [{ sheetName: "财务表", cells: { A1: "100", A2: "=TaxRate*A1" }, styles: {} }],
        { TaxRate: "=0.13" }
      );
      const wbResult = await importXlsxWorkbookFromBytes(validXlsx);
      expect(wbResult.sheets[0]?.sheetName).toBe("财务表");
      expect(wbResult.definedNames.TaxRate).toBe("=0.13");

      const zeroPayload = new Uint8Array(256 * 1024);
      const deflatedZeros = await compressRawBytes(zeroPayload, "deflate-raw");
      const bombDocx = buildCustomDeflateZip("word/document.xml", deflatedZeros, 0, computeCrc32Checksum(zeroPayload));

      const toasts: string[] = [];
      const callbackSaves: unknown[] = [];
      const tabsMap = new Map<string, { kind: WoComponentKind; record: PerTabDocumentRecord }>();
      const hooks: MainShellEditorHooks = {
        openComponentTab: (kind, _title) => {
          const record: PerTabDocumentRecord = {
            tabId: "tab-bomb",
            writerHtml: "<p><br></p>",
            etState: createInitialEtState()
          };
          tabsMap.set("tab-bomb", { kind, record });
          return { tabId: "tab-bomb", record };
        },
        getTabInfoById: (tabId) => {
          const hit = tabsMap.get(tabId);
          return hit ? { ...hit, isActive: true } : null;
        },
        closeTabSilently: (tabId) => {
          tabsMap.delete(tabId);
        },
        rerenderShell: vi.fn(),
        showToast: (msg) => toasts.push(msg)
      };

      const fakeApi = {
        getAccessToken: () => "tok-valid",
        getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
        downloadFileBytesForEditor: vi.fn(async () => bombDocx),
        request: vi.fn(async (_method: string, urlPath: string, body?: unknown) => {
          if (urlPath.endsWith("/callback")) {
            callbackSaves.push(body);
          }
          return {};
        })
      } as unknown as DocSpaceApiClient;

      await launchDocSpaceEditorSession(hooks, makeTestFile(), makeTestOpenConfig(), fakeApi);

      expect(isActiveEditorLoadBlocked()).toBe(true);
      expect(env.body.getAttribute("data-ds-editor-readonly")).toBe("true");
      expect(toasts.some((msg) => msg.includes("只读保护阻断") && msg.includes("ZIP 安全拦截"))).toBe(true);

      await triggerActiveDocSpaceSave(false);
      await closeActiveDocSpaceEditorSession(true);
      expect(callbackSaves).toHaveLength(0);
    } finally {
      env.restore();
    }
  });
});

describe("Round 12 (2B-2): R12-22 动态凭证重连、分享口令参数区分与连续 1006 失效收敛", () => {
  let env: ReturnType<typeof installMiniBrowserEnv>;

  beforeEach(() => {
    vi.useFakeTimers();
    env = installMiniBrowserEnv();
  });

  afterEach(() => {
    env.restore();
    vi.useRealTimers();
  });

  it("严格区分公开房间 linkPasswordToken 与单文件分享口令 sharePassword，且重连动态获取新凭证", () => {
    const shareFileApi = {
      getAccessToken: () => "",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      getFileShareCredential: () => ({ shareToken: "share-tok-88", password: "plain-share-pwd" })
    } as unknown as DocSpaceApiClient;

    const shareCreds = resolveCollabExternalCredentials(shareFileApi, makeTestFile());
    expect(shareCreds.shareToken).toBe("share-tok-88");
    expect(shareCreds.sharePassword).toBe("plain-share-pwd");
    expect(shareCreds.linkPasswordToken).toBe("");

    let dynamicAccessToken = "jwt-v1";
    let dynamicSharePwd = "pwd-v1";
    const dynamicSocket = new DocSpaceCollabSocket(
      "doc-dyn-1",
      (): CollabAuthCredentials => ({
        accessToken: dynamicAccessToken,
        linkToken: "share-tok-88",
        shareToken: "share-tok-88",
        sharePassword: dynamicSharePwd
      }),
      "",
      "Alice"
    );
    dynamicSocket.connect();
    expect(FakeR12WebSocket.instances).toHaveLength(1);
    const firstUrl = new URL(FakeR12WebSocket.instances[0]!.url);
    expect(firstUrl.searchParams.get("accessToken")).toBe("jwt-v1");
    expect(firstUrl.searchParams.get("sharePassword")).toBe("pwd-v1");
    expect(firstUrl.searchParams.get("linkPasswordToken")).toBeNull();

    FakeR12WebSocket.instances[0]!.simulateOpen();
    FakeR12WebSocket.instances[0]!.simulateServerJson({ type: "collab:roster", collaborators: [] });

    dynamicAccessToken = "jwt-v2-refreshed";
    dynamicSharePwd = "pwd-v2-rotated";
    FakeR12WebSocket.instances[0]!.close(1006);
    vi.advanceTimersByTime(2000);

    expect(FakeR12WebSocket.instances).toHaveLength(2);
    const secondUrl = new URL(FakeR12WebSocket.instances[1]!.url);
    expect(secondUrl.searchParams.get("accessToken")).toBe("jwt-v2-refreshed");
    expect(secondUrl.searchParams.get("sharePassword")).toBe("pwd-v2-rotated");
    dynamicSocket.disconnect();
  });

  it("未收到首帧确认前连续 3 次 1006 异常断开时主动发起存活探测，遇 401/403 立即停止无限重连", async () => {
    let probeCalls = 0;
    const invalidatedReasons: Array<{ code: number; reason: string }> = [];
    const states: string[] = [];

    const sock = new DocSpaceCollabSocket(
      "doc-exp-1",
      () => ({ accessToken: "expired-jwt", linkToken: "" }),
      "",
      "Bob",
      () => undefined,
      "",
      (st) => states.push(st),
      "",
      {
        probeAuthValidity: async () => {
          probeCalls += 1;
          return 403;
        },
        onAuthInvalidated: (code, reason) => {
          invalidatedReasons.push({ code, reason });
        }
      }
    );

    sock.connect();
    expect(FakeR12WebSocket.instances).toHaveLength(1);
    FakeR12WebSocket.instances[0]!.close(1006);
    vi.advanceTimersByTime(2000);

    expect(FakeR12WebSocket.instances).toHaveLength(2);
    FakeR12WebSocket.instances[1]!.close(1006);
    vi.advanceTimersByTime(4000);

    expect(FakeR12WebSocket.instances).toHaveLength(3);
    FakeR12WebSocket.instances[2]!.close(1006);
    await Promise.resolve();
    await Promise.resolve();

    expect(probeCalls).toBe(1);
    expect(invalidatedReasons).toHaveLength(1);
    expect(invalidatedReasons[0]?.code).toBe(403);
    expect(states[states.length - 1]).toBe("offline");

    vi.advanceTimersByTime(60_000);
    expect(FakeR12WebSocket.instances).toHaveLength(3);
    sock.disconnect();
  });
});

describe("Round 12 (2B-2): R12-23 & R12-24 断网重连版本核对防盲冲与远端新版本热追赶/脏标记保护", () => {
  let env: ReturnType<typeof installMiniBrowserEnv>;

  beforeEach(() => {
    env = installMiniBrowserEnv();
  });

  afterEach(() => {
    env.restore();
  });

  it("R12-23: 重连 onopen 严禁盲冲 pendingOutbox，仅在收到同版本 collab:base_version 后附带 clientBaseVersion 冲刷", () => {
    vi.useFakeTimers();
    try {
      const received: CollabSocketMessage[] = [];
      const sock = new DocSpaceCollabSocket(
        "doc-sync-ok",
        () => ({ accessToken: "tok-1", linkToken: "" }),
        "",
        "UserA",
        (msg) => received.push(msg)
      );
      sock.setBaseVersion(4);
      sock.connect();

      const ws1 = FakeR12WebSocket.instances[0]!;
      ws1.simulateOpen();
      ws1.simulateServerJson({ type: "collab:roster", collaborators: [] });
      ws1.close(1006);

      sock.sendOperation("writer.html", { html: "<p>离线编辑草稿</p>" });
      expect(sock.hasPendingOutbox()).toBe(true);

      vi.advanceTimersByTime(2000);
      const ws2 = FakeR12WebSocket.instances[1]!;
      ws2.simulateOpen();

      expect(ws2.sentFrames).toHaveLength(1);
      const syncReq = JSON.parse(ws2.sentFrames[0]!) as CollabSocketMessage;
      expect(syncReq.type).toBe("collab:sync");
      expect(syncReq.clientBaseVersion).toBe(4);
      expect(sock.hasPendingOutbox()).toBe(true);

      ws2.simulateServerJson({ type: "collab:base_version", currentVersion: 4 });
      expect(sock.hasPendingOutbox()).toBe(false);
      expect(ws2.sentFrames).toHaveLength(2);
      const flushedOp = JSON.parse(ws2.sentFrames[1]!) as CollabSocketMessage;
      expect(flushedOp.type).toBe("collab:op");
      expect(flushedOp.opKind).toBe("writer.html");
      expect(flushedOp.clientBaseVersion).toBe(4);
      expect(received.some((item) => item.type === "collab:base_version")).toBe(true);
      sock.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("R12-23 & R12-24: 重连发现远端版本超前时清空过期快照、保留本地草稿与脏状态并弹窗引导，绝不静默覆盖", async () => {
    const initialBytes = exportWriterDocToDocxBytes("<p>v1 初始内容</p>");
    const v2CloudBytes = exportWriterDocToDocxBytes("<p>v2 他人保存内容</p>");
    let downloadCount = 0;
    let reloadedCount = 0;
    let isCanvasDirty = false;
    const toasts: string[] = [];

    const fakeApi = {
      getAccessToken: () => "tok-conflict",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => {
        downloadCount += 1;
        return downloadCount === 1 ? initialBytes : v2CloudBytes;
      }),
      openEditorSession: vi.fn(async () => makeTestOpenConfig({ currentVersion: 2 })),
      request: vi.fn(async () => [])
    } as unknown as DocSpaceApiClient;

    const bridge: EditorHostKernelBridge = {
      openFileBytesInKernel: vi.fn(async () => undefined),
      reloadFileBytesInPlace: vi.fn(async () => {
        reloadedCount += 1;
      }),
      exportActiveDocumentBase64: vi.fn(async () => "AA=="),
      hasMeaningfulChanges: () => isCanvasDirty,
      hasLocalUserEdits: () => isCanvasDirty,
      markBaselineSaved: () => {
        isCanvasDirty = false;
      },
      applyRemoteDeltaToKernel: vi.fn(),
      closeBoundHostTab: vi.fn(),
      showToast: (msg) => toasts.push(msg)
    };

    const openCfg = makeTestOpenConfig({ currentVersion: 1 });
    const session = new DocSpaceEditorSessionController(makeTestFile(), openCfg, fakeApi, bridge);
    await session.start();

    const ws1 = FakeR12WebSocket.instances[0]!;
    ws1.simulateOpen();

    isCanvasDirty = true;
    session.markLocalDocumentEdited();
    ws1.simulateServerJson({ type: "collab:base_version", currentVersion: 1 });
    expect(session.hasUnsavedMeaningfulChanges()).toBe(true);

    vi.useFakeTimers();
    ws1.close(1006);
    session.broadcastLocalEdit("writer.html", { html: "<p>我的离线修改</p>" });
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();

    const ws2 = FakeR12WebSocket.instances[1]!;
    ws2.simulateOpen();
    expect(ws2.sentFrames).toHaveLength(1);
    expect(JSON.parse(ws2.sentFrames[0]!).type).toBe("collab:sync");

    ws2.simulateServerJson({ type: "collab:base_version", currentVersion: 2, versionGroup: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(ws2.sentFrames).toHaveLength(1);
    expect(reloadedCount).toBe(0);
    expect(session.hasUnsavedMeaningfulChanges()).toBe(true);
    expect(toasts.some((msg) => msg.includes("v2") && msg.includes("保留"))).toBe(true);
    expect(env.getElementById("ds-collab-version-conflict-modal")).not.toBeNull();

    await session.forcePullLatestRemoteVersion(2, 1);
    expect(reloadedCount).toBe(1);
    expect(openCfg.currentVersion).toBe(2);
    expect(session.hasUnsavedMeaningfulChanges()).toBe(false);
    session.dispose();
  });

  it("R12-24: 本地无未保存改动 (!isDirty) 时收到远端新版本通知自动异步拉取最新文件热重载画布并更新基准版本", async () => {
    const v1Bytes = exportWriterDocToDocxBytes("<p>版本1</p>");
    const v3Bytes = exportWriterDocToDocxBytes("<p>版本3最新内容</p>");
    let dlStep = 0;
    const reloadedPayloads: Uint8Array[] = [];

    const fakeApi = {
      getAccessToken: () => "tok-clean-catchup",
      getExternalLinkCredentials: () => ({ linkToken: "", linkPasswordToken: "" }),
      downloadFileBytesForEditor: vi.fn(async () => {
        dlStep += 1;
        return dlStep === 1 ? v1Bytes : v3Bytes;
      }),
      openEditorSession: vi.fn(async () => makeTestOpenConfig({ currentVersion: 3 })),
      request: vi.fn(async () => [])
    } as unknown as DocSpaceApiClient;

    const bridge: EditorHostKernelBridge = {
      openFileBytesInKernel: vi.fn(async () => undefined),
      reloadFileBytesInPlace: vi.fn(async (_file, bytes) => {
        reloadedPayloads.push(bytes);
      }),
      exportActiveDocumentBase64: vi.fn(async () => "AA=="),
      hasMeaningfulChanges: () => false,
      hasLocalUserEdits: () => false,
      markBaselineSaved: vi.fn(),
      applyRemoteDeltaToKernel: vi.fn(),
      closeBoundHostTab: vi.fn(),
      showToast: vi.fn()
    };

    const openCfg = makeTestOpenConfig({ currentVersion: 1 });
    const session = new DocSpaceEditorSessionController(makeTestFile(), openCfg, fakeApi, bridge);
    await session.start();

    const ws = FakeR12WebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateServerJson({ type: "collab:base_version", currentVersion: 3, versionGroup: 2 });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reloadedPayloads).toHaveLength(1);
    expect(reloadedPayloads[0]).toEqual(v3Bytes);
    expect(openCfg.currentVersion).toBe(3);
    expect(openCfg.versionGroup).toBe(2);
    session.dispose();
  });
});

describe("Round 12 (2B-2): 目标生产文件 AST 代码质量硬门禁自检", () => {
  it("7 个修改的生产文件全部满足：任意函数/箭头函数有效代码 <= 40 行、零 any、零空 catch、零单字母变量（仅 i,j,k 例外）", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as { readFileSync: (p: string, enc: string) => string };
    const pathMod = (await import(/* @vite-ignore */ pathSpec)) as { resolve: (...segs: string[]) => string };

    const targetFiles = [
      "src/engines/ZipArchiveCodec.ts",
      "src/engines/docx/DocxXmlDom.ts",
      "src/engines/WoContentRecognizeAndPdfStream.ts",
      "src/engines/XlsxCodec.ts",
      "src/docspace/editorMainWiring.ts",
      "src/docspace/editorHostBridge.ts",
      "src/docspace/wsClient.ts"
    ];

    const allowedSingleChar = new Set(["i", "j", "k"]);
    const violations: string[] = [];

    for (const relFile of targetFiles) {
      const absPath = pathMod.resolve(relFile);
      const src = fsMod.readFileSync(absPath, "utf8");
      const lines = src.split(/\r?\n/);
      const sf = ts.createSourceFile(relFile, src, ts.ScriptTarget.ES2022, true);

      const checkBindingName = (nameNode: ts.BindingName): void => {
        if (ts.isIdentifier(nameNode)) {
          const ident = nameNode.text;
          if (ident.length === 1 && !allowedSingleChar.has(ident)) {
            const pos = sf.getLineAndCharacterOfPosition(nameNode.getStart(sf));
            violations.push(`${relFile}:${pos.line + 1} single-letter identifier '${ident}'`);
          }
          return;
        }
        for (const el of nameNode.elements) {
          if (ts.isBindingElement(el)) checkBindingName(el.name);
        }
      };

      const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${relFile}:${pos.line + 1} forbidden 'any'`);
        }
        if (ts.isCatchClause(node) && node.block.statements.length === 0) {
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${relFile}:${pos.line + 1} empty catch`);
        }
        if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
          checkBindingName(node.name);
        }
        if (
          (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isConstructorDeclaration(node) ||
            ts.isArrowFunction(node) ||
            ts.isFunctionExpression(node)) &&
          node.body &&
          ts.isBlock(node.body)
        ) {
          const startLine = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
          const endLine = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
          let eff = 0;
          for (let idx = startLine + 1; idx < endLine; idx += 1) {
            const trimmed = (lines[idx] ?? "").trim();
            if (trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
              eff += 1;
            }
          }
          if (eff > 40) {
            violations.push(`${relFile}:${startLine + 1} function block has ${eff} effective lines (> 40)`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(violations).toEqual([]);
  });
});
