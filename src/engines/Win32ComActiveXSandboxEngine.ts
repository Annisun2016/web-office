import { escapeXml, parseXmlDocument, getAttrByLocal } from "./docx/DocxXmlDom";

export interface VbaDeclareSpec {
  readonly fnName: string;
  readonly dllName: string;
  readonly aliasName: string;
  readonly isSub: boolean;
}

export interface SandboxAuditEvent {
  readonly category: "win32" | "com" | "activex";
  readonly target: string;
  readonly action: "emulated" | "blocked";
  readonly detail: string;
}

export type ActiveXControlKind = "CommandButton" | "CheckBox" | "TextBox" | "ComboBox" | "OptionButton";

export interface ActiveXControlSpec {
  readonly id: string;
  readonly kind: ActiveXControlKind;
  readonly caption: string;
  readonly value: string;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly listItems?: readonly string[];
}

const BLOCKED_WIN32_PROCESS_APIS = new Set([
  "shellexecutea", "shellexecutew", "shellexecute",
  "createprocessa", "createprocessw", "winexec", "system"
]);

/** C-01: 解析 VBA Declare [PtrSafe] Function/Sub ... Lib "..." 声明。 */
export function parseVbaDeclareStatement(line: string): VbaDeclareSpec | null {
  const match = line.match(
    /^(?:(?:Public|Private)\s+)?Declare\s+(?:PtrSafe\s+)?(Function|Sub)\s+([A-Za-z_]\w*)\s+Lib\s+"([^"]+)"(?:\s+Alias\s+"([^"]+)")?/i
  );
  if (!match) return null;
  return {
    isSub: match[1].toLowerCase() === "sub",
    fnName: match[2],
    dllName: match[3],
    aliasName: match[4] ?? match[2]
  };
}

/** C-01: 创建 Win32 API 浏览器安全沙箱垫片运行时（无害 API 语义仿真，进程执行 API 审计拦截）。 */
export function createWin32ApiShimRuntime(auditEvents: SandboxAuditEvent[]) {
  let virtualClipboard = "";
  const invoke = (aliasName: string, args: readonly unknown[]): unknown => {
    const low = aliasName.toLowerCase();
    if (BLOCKED_WIN32_PROCESS_APIS.has(low)) {
      auditEvents.push({ category: "win32", target: aliasName, action: "blocked", detail: "浏览器安全沙箱已拦截外部进程启动调用" });
      return 0;
    }
    auditEvents.push({ category: "win32", target: aliasName, action: "emulated", detail: "已通过沙箱语义垫片执行" });
    if (low === "gettickcount" || low === "gettickcount64") return Date.now() & 0x7fffffff;
    if (low === "sleep") return 0;
    if (low === "getsystemmetrics") return Number(args[0]) === 0 ? 1920 : 1080;
    if (low === "messageboxa" || low === "messageboxw") return 1;
    if (low === "setclipboarddata") { virtualClipboard = String(args[1] ?? args[0] ?? ""); return 1; }
    if (low === "getclipboarddata") return virtualClipboard;
    if (low === "emptyclipboard") { virtualClipboard = ""; return 1; }
    if (low === "openclipboard" || low === "closeclipboard") return 1;
    return 0;
  };
  return {
    resolve: (aliasName: string) => (...args: unknown[]): unknown => invoke(aliasName, args),
    getVirtualClipboard: (): string => virtualClipboard
  };
}

function createScriptingDictionaryCom() {
  const store = new Map<string, unknown>();
  return {
    Add: (key: string, val: unknown): void => {
      const kStr = String(key);
      if (store.has(kStr)) throw new Error(`Dictionary key already exists: ${kStr}`);
      store.set(kStr, val);
    },
    Exists: (key: string): boolean => store.has(String(key)),
    Item: (key: string): unknown => store.get(String(key)),
    SetItem: (key: string, val: unknown): void => { store.set(String(key), val); },
    Remove: (key: string): void => { store.delete(String(key)); },
    RemoveAll: (): void => { store.clear(); },
    Keys: (): string[] => Array.from(store.keys()),
    Items: (): unknown[] => Array.from(store.values()),
    get Count(): number { return store.size; }
  };
}

function createVbScriptRegExpCom() {
  const state = { Pattern: "", Global: false, IgnoreCase: false };
  const buildRegex = (): RegExp => {
    const flags = `${state.Global ? "g" : ""}${state.IgnoreCase ? "i" : ""}`;
    return new RegExp(state.Pattern, flags);
  };
  return {
    get Pattern(): string { return state.Pattern; },
    set Pattern(val: string) { state.Pattern = String(val); },
    get Global(): boolean { return state.Global; },
    set Global(val: boolean) { state.Global = Boolean(val); },
    get IgnoreCase(): boolean { return state.IgnoreCase; },
    set IgnoreCase(val: boolean) { state.IgnoreCase = Boolean(val); },
    Test: (input: string): boolean => buildRegex().test(String(input)),
    Replace: (input: string, replacement: string): string => String(input).replace(buildRegex(), String(replacement)),
    Execute: (input: string): Array<{ Value: string; FirstIndex: number; Length: number }> => {
      const matches: Array<{ Value: string; FirstIndex: number; Length: number }> = [];
      const regex = new RegExp(state.Pattern, `${state.Global ? "g" : ""}${state.IgnoreCase ? "i" : ""}`);
      const str = String(input);
      let m = regex.exec(str);
      while (m) {
        matches.push({ Value: m[0], FirstIndex: m.index, Length: m[0].length });
        if (!state.Global || m[0].length === 0) break;
        m = regex.exec(str);
      }
      return matches;
    }
  };
}

function createVirtualFileSystemCom(virtualFiles: Map<string, string>) {
  return {
    FileExists: (filePath: string): boolean => virtualFiles.has(String(filePath)),
    DeleteFile: (filePath: string): void => { virtualFiles.delete(String(filePath)); },
    GetFileName: (filePath: string): string => String(filePath).split(/[\\/]/).pop() ?? "",
    GetExtensionName: (filePath: string): string => {
      const base = String(filePath).split(/[\\/]/).pop() ?? "";
      const dot = base.lastIndexOf(".");
      return dot >= 0 ? base.slice(dot + 1) : "";
    },
    CreateTextFile: (filePath: string) => {
      const key = String(filePath);
      virtualFiles.set(key, "");
      return {
        Write: (txt: string): void => { virtualFiles.set(key, (virtualFiles.get(key) ?? "") + String(txt)); },
        WriteLine: (txt: string): void => { virtualFiles.set(key, (virtualFiles.get(key) ?? "") + String(txt) + "\n"); },
        Close: (): void => { /* 虚拟内存流无需释放句柄 */ }
      };
    },
    OpenTextFile: (filePath: string) => {
      const key = String(filePath);
      return {
        ReadAll: (): string => virtualFiles.get(key) ?? "",
        Close: (): void => { /* 虚拟内存流无需释放句柄 */ }
      };
    }
  };
}

function createAdodbStreamCom() {
  let content = "";
  return {
    Charset: "utf-8",
    Open: (): void => { content = ""; },
    WriteText: (text: string): void => { content += String(text); },
    ReadText: (): string => content,
    Close: (): void => { /* 内存流关闭 */ }
  };
}

/** C-02: 桌面 COM CreateObject 浏览器安全沙箱工厂。 */
export function createSandboxComObject(
  progId: string,
  virtualFiles: Map<string, string>,
  auditEvents: SandboxAuditEvent[]
): Record<string, unknown> {
  const norm = String(progId).trim().toLowerCase();
  if (norm === "scripting.dictionary") {
    auditEvents.push({ category: "com", target: progId, action: "emulated", detail: "已实例化沙箱字典 COM 对象" });
    return createScriptingDictionaryCom();
  }
  if (norm === "vbscript.regexp") {
    auditEvents.push({ category: "com", target: progId, action: "emulated", detail: "已实例化沙箱正则 COM 对象" });
    return createVbScriptRegExpCom();
  }
  if (norm === "scripting.filesystemobject") {
    auditEvents.push({ category: "com", target: progId, action: "emulated", detail: "已实例化虚拟内存文件系统 COM 对象" });
    return createVirtualFileSystemCom(virtualFiles);
  }
  if (norm === "adodb.stream") {
    auditEvents.push({ category: "com", target: progId, action: "emulated", detail: "已实例化内存数据流 COM 对象" });
    return createAdodbStreamCom();
  }
  auditEvents.push({ category: "com", target: progId, action: "blocked", detail: "高危或未授权桌面 COM 对象已被安全沙箱拦截" });
  throw new Error(`COM 安全沙箱拦截：禁止实例化外部组件 ${progId}`);
}

/** C-04: 解析 OOXML activeX*.xml 表单控件属性。 */
export function parseActiveXControlXml(xmlText: string, fallbackId = "ax-1"): ActiveXControlSpec {
  const root = parseXmlDocument(xmlText);
  const rootEl = root.tagName === "#document" ? root.children[0] : root;
  const tagLow = (rootEl?.tagName ?? "").toLowerCase();
  let kind: ActiveXControlKind = "TextBox";
  if (tagLow.includes("commandbutton")) kind = "CommandButton";
  else if (tagLow.includes("checkbox")) kind = "CheckBox";
  else if (tagLow.includes("combobox")) kind = "ComboBox";
  else if (tagLow.includes("optionbutton")) kind = "OptionButton";
  const caption = getAttrByLocal(rootEl, "caption") ?? "";
  const value = getAttrByLocal(rootEl, "value") ?? "";
  const enabledAttr = getAttrByLocal(rootEl, "enabled");
  const lockedAttr = getAttrByLocal(rootEl, "locked");
  return {
    id: getAttrByLocal(rootEl, "id") ?? fallbackId,
    kind,
    caption,
    value,
    enabled: enabledAttr === null ? true : enabledAttr !== "0" && enabledAttr !== "false",
    locked: lockedAttr === "1" || lockedAttr === "true"
  };
}

/** C-04: 将 ActiveX 控件渲染为可交互 HTML 控件并支持状态回写。 */
export function renderInteractiveActiveXControlHtml(spec: ActiveXControlSpec): string {
  const dis = spec.enabled ? "" : " disabled";
  const ro = spec.locked ? " readonly" : "";
  const baseAttr = `data-wo-activex-id="${escapeXml(spec.id)}" data-wo-activex-kind="${spec.kind}"`;
  if (spec.kind === "CommandButton") {
    return `<button type="button" ${baseAttr}${dis}>${escapeXml(spec.caption || "Button")}</button>`;
  }
  if (spec.kind === "CheckBox" || spec.kind === "OptionButton") {
    const inputType = spec.kind === "CheckBox" ? "checkbox" : "radio";
    const checked = spec.value === "1" || spec.value.toLowerCase() === "true" ? " checked" : "";
    return `<label ${baseAttr}><input type="${inputType}"${checked}${dis}/>${escapeXml(spec.caption)}</label>`;
  }
  if (spec.kind === "ComboBox") {
    const opts = (spec.listItems ?? (spec.value ? [spec.value] : []))
      .map((item) => `<option value="${escapeXml(item)}"${item === spec.value ? " selected" : ""}>${escapeXml(item)}</option>`)
      .join("");
    return `<select ${baseAttr}${dis}>${opts}</select>`;
  }
  return `<input type="text" ${baseAttr} value="${escapeXml(spec.value)}"${dis}${ro}/>`;
}
