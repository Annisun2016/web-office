/**
 * 编辑器极致交互体验套件：
 * 1. 全窗口文件拖放打开蒙层与格式白名单校验
 * 2. 编辑器快捷键速查帮助面板（支持 Esc 与点击遮罩关闭）
 * 3. 全局非阻塞运行时异常兜底保护（含防刷屏节流）
 */

import { isEnglishLocale } from "../i18n";

const SUPPORTED_DROP_EXTS = new Set([
  ".docx", ".docm", ".doc",
  ".xlsx", ".xlsm", ".xls",
  ".pptx", ".pptm", ".ppt",
  ".pdf", ".ofd", ".rtf",
  ".odt", ".ods", ".odp",
  ".csv", ".tsv", ".html", ".htm", ".txt", ".md"
]);

export function isSupportedDroppedOfficeFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx < 0) return false;
  return SUPPORTED_DROP_EXTS.has(lower.slice(dotIdx));
}

function ensureDropOverlayElement(): HTMLElement {
  const existing = document.getElementById("wo-global-file-drop-overlay");
  if (existing) return existing;
  const isDark = document.documentElement.dataset.dsTheme === "dark";
  const isEn = isEnglishLocale();
  const cardBg = isDark ? "#1e293b" : "#ffffff";
  const titleClr = isDark ? "#f1f5f9" : "#0f172a";
  const subClr = isDark ? "#94a3b8" : "#64748b";
  const dropTitle = isEn ? "Drop files to open Office documents" : "松开鼠标即可打开办公文档";
  const dropSub = isEn
    ? "Supports DOCX / DOC / XLSX / XLS / PPTX / PPT / PDF / OFD / RTF / ODF / CSV / MD"
    : "支持 DOCX / DOC / XLSX / XLS / PPTX / PPT / PDF / OFD / RTF / ODF / CSV / MD";
  const overlay = document.createElement("div");
  overlay.id = "wo-global-file-drop-overlay";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:10060;background:rgba(15,23,42,.42);backdrop-filter:blur(3px);" +
    "display:flex;align-items:center;justify-content:center;pointer-events:none;";
  overlay.innerHTML =
    `<div style="background:${cardBg};border:2px dashed #3b82f6;border-radius:16px;padding:32px 48px;text-align:center;box-shadow:0 20px 50px rgba(15,23,42,.32);">` +
    `<div style="font-size:18px;font-weight:600;color:${titleClr};margin-bottom:6px;">${dropTitle}</div>` +
    `<div style="font-size:12px;color:${subClr};">${dropSub}</div></div>`;
  document.body.appendChild(overlay);
  return overlay;
}

export function bindGlobalFileDragDropOpener(
  onDropFiles: (files: File[]) => void,
  shouldIgnore: (target: EventTarget | null) => boolean
): () => void {
  let dragDepth = 0;
  const hideOverlay = (): void => { document.getElementById("wo-global-file-drop-overlay")?.remove(); };
  const hasFiles = (ev: DragEvent): boolean => Boolean(ev.dataTransfer?.types && Array.from(ev.dataTransfer.types).includes("Files"));

  const onDragEnter = (ev: DragEvent): void => {
    if (shouldIgnore(ev.target) || !hasFiles(ev)) return;
    ev.preventDefault();
    dragDepth += 1;
    ensureDropOverlayElement();
  };
  const onDragOver = (ev: DragEvent): void => {
    if (shouldIgnore(ev.target) || !hasFiles(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hideOverlay();
  };
  const onDrop = (ev: DragEvent): void => {
    dragDepth = 0;
    hideOverlay();
    if (shouldIgnore(ev.target) || !ev.dataTransfer?.files?.length) return;
    const picked = Array.from(ev.dataTransfer.files).filter((fileItem) => isSupportedDroppedOfficeFileName(fileItem.name));
    if (picked.length === 0) return;
    ev.preventDefault();
    onDropFiles(picked);
  };
  window.addEventListener("dragenter", onDragEnter);
  window.addEventListener("dragover", onDragOver);
  window.addEventListener("dragleave", onDragLeave);
  window.addEventListener("drop", onDrop);
  return () => {
    window.removeEventListener("dragenter", onDragEnter);
    window.removeEventListener("dragover", onDragOver);
    window.removeEventListener("dragleave", onDragLeave);
    window.removeEventListener("drop", onDrop);
    hideOverlay();
  };
}

export interface ShortcutCheatsheetGroup {
  readonly title: string;
  readonly items: ReadonlyArray<readonly [string, string]>;
}

export const OFFICE_SHORTCUT_CHEATSHEET_GROUPS: readonly ShortcutCheatsheetGroup[] = [
  {
    title: "通用全局",
    items: [
      ["⌘/Ctrl + Shift + P", "打开全局快捷命令面板"],
      ["⌘/Ctrl + S", "快速保存 / 另存为"],
      ["⌘/Ctrl + Z / Y", "撤销 / 重做"],
      ["⌘/Ctrl + F / H", "查找与替换"],
      ["Ctrl + Tab / ⌘/Ctrl + W", "切换 / 关闭文档标签页"],
      ["F1", "打开快捷键速查面板"]
    ]
  },
  {
    title: "文字 / 表格 / 演示 / PDF",
    items: [
      ["⌘/Ctrl + B / I / U / K", "加粗 / 斜体 / 下划线 / 超链接"],
      ["F4 / F9（表格）", "切换绝对引用 / 刷新易失公式"],
      ["F5 / Shift+F5（演示）", "从头 / 当前页开始放映"],
      ["⌘/Ctrl + G（PDF）", "跳转到指定页码"],
      ["Esc", "关闭当前弹窗或退出演示放映"]
    ]
  }
];

const OFFICE_SHORTCUT_CHEATSHEET_GROUPS_EN: readonly ShortcutCheatsheetGroup[] = [
  {
    title: "General",
    items: [
      ["⌘/Ctrl + Shift + P", "Open Global Command Palette"],
      ["⌘/Ctrl + S", "Quick Save / Save As"],
      ["⌘/Ctrl + Z / Y", "Undo / Redo"],
      ["⌘/Ctrl + F / H", "Find & Replace"],
      ["Ctrl + Tab / ⌘/Ctrl + W", "Cycle / Close Document Tab"],
      ["F1", "Open Keyboard Shortcuts"]
    ]
  },
  {
    title: "Writer / Spreadsheets / Presentation / PDF",
    items: [
      ["⌘/Ctrl + B / I / U / K", "Bold / Italic / Underline / Hyperlink"],
      ["F4 / F9 (Sheet)", "Toggle Reference / Recalculate Volatile Formulas"],
      ["F5 / Shift+F5 (Slide)", "Start Slideshow from Start / Current"],
      ["⌘/Ctrl + G (PDF)", "Go to Page Number"],
      ["Esc", "Dismiss Active Modal or Exit Slideshow"]
    ]
  }
];

function buildShortcutsCheatsheetCardHtml(isDark: boolean, isEn: boolean): string {
  const cardBg = isDark ? "#1e293b" : "#ffffff";
  const borderClr = isDark ? "#334155" : "#f1f5f9";
  const textClr = isDark ? "#f1f5f9" : "#0f172a";
  const descClr = isDark ? "#cbd5e1" : "#334155";
  const kbdBg = isDark ? "#0f172a" : "#f8fafc";
  const kbdBorder = isDark ? "#475569" : "#cbd5e1";
  const accentClr = isDark ? "#60a5fa" : "#1d4ed8";
  const groups = isEn ? OFFICE_SHORTCUT_CHEATSHEET_GROUPS_EN : OFFICE_SHORTCUT_CHEATSHEET_GROUPS;
  const heading = isEn ? "Keyboard Shortcuts" : "办公快捷键速查";
  const groupsHtml = groups.map((grp) => {
    const rows = grp.items.map(([keyCombo, desc]) =>
      `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid ${borderClr};">` +
      `<span style="color:${descClr};">${desc}</span>` +
      `<kbd style="background:${kbdBg};border:1px solid ${kbdBorder};border-radius:5px;padding:2px 7px;font-size:11px;color:${textClr};">${keyCombo}</kbd></div>`
    ).join("");
    return `<div style="margin-bottom:12px;"><div style="font-weight:600;color:${accentClr};margin-bottom:6px;font-size:12px;">${grp.title}</div>${rows}</div>`;
  }).join("");
  return `<div style="background:${cardBg};border:1px solid ${kbdBorder};border-radius:12px;padding:20px;width:460px;max-width:92vw;box-shadow:0 20px 50px rgba(15,23,42,.36);font-size:13px;color:${textClr};">` +
    `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">` +
    `<h3 style="margin:0;font-size:15px;color:${textClr};">${heading}</h3>` +
    `<button id="wo-sc-close" type="button" style="border:none;background:transparent;color:#94a3b8;cursor:pointer;font-size:16px;">×</button></div>` +
    `${groupsHtml}</div>`;
}

export function openOfficeShortcutsCheatsheetModal(): HTMLElement {
  document.getElementById("wo-shortcuts-cheatsheet-modal")?.remove();
  const isDark = document.documentElement.dataset.dsTheme === "dark";
  const overlay = document.createElement("div");
  overlay.id = "wo-shortcuts-cheatsheet-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText =
    "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);" +
    "display:flex;align-items:center;justify-content:center;z-index:10050;";
  overlay.innerHTML = buildShortcutsCheatsheetCardHtml(isDark, isEnglishLocale());
  document.body.appendChild(overlay);
  const close = (): void => { overlay.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (ev: KeyboardEvent): void => { if (ev.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
  overlay.querySelector("#wo-sc-close")?.addEventListener("click", close);
  return overlay;
}

export function bindGlobalRuntimeErrorBoundary(onNotifyError: (message: string) => void): () => void {
  let lastNotifiedAt = 0;
  const emit = (rawMsg: string): void => {
    const now = Date.now();
    if (now - lastNotifiedAt < 2000) return;
    lastNotifiedAt = now;
    const clean = rawMsg.trim() || "发生未预期的运行异常，已自动保护当前编辑状态";
    onNotifyError(clean.length > 120 ? `${clean.slice(0, 120)}...` : clean);
  };
  const onErr = (ev: ErrorEvent): void => {
    if (ev.message) emit(`操作异常：${ev.message}`);
  };
  const onRej = (ev: PromiseRejectionEvent): void => {
    const reason = ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? "");
    if (reason) emit(`异步任务提示：${reason}`);
  };
  window.addEventListener("error", onErr);
  window.addEventListener("unhandledrejection", onRej);
  return () => {
    window.removeEventListener("error", onErr);
    window.removeEventListener("unhandledrejection", onRej);
  };
}

export type EditorAppearanceTheme = "light" | "eyecare" | "dark";

const APPEARANCE_STORAGE_KEY = "wo_editor_appearance_theme_v1";
const APPEARANCE_STYLE_ID = "wo-editor-appearance-theme-style";

function ensureAppearanceThemeStyleInjected(): void {
  if (typeof document === "undefined" || document.getElementById(APPEARANCE_STYLE_ID)) return;
  const styleEl = document.createElement("style");
  styleEl.id = APPEARANCE_STYLE_ID;
  styleEl.textContent = [
    ':root[data-wo-appearance="eyecare"] .writer-workspace-shell, :root[data-wo-appearance="eyecare"] .writer-page-sheet { background-color: #e8f5e9 !important; }',
    ':root[data-wo-appearance="dark"] body { background-color: #0f172a !important; color: #e2e8f0 !important; }',
    ':root[data-wo-appearance="dark"] .ribbon-ribbon-wrapper, :root[data-wo-appearance="dark"] .shell-header, :root[data-wo-appearance="dark"] .shell-status-bar { background-color: #1e293b !important; color: #e2e8f0 !important; border-color: #334155 !important; }',
    ':root[data-wo-appearance="dark"] .writer-workspace-shell { background-color: #0f172a !important; }'
  ].join("\n");
  document.head.appendChild(styleEl);
}

export function loadSavedEditorAppearanceTheme(): EditorAppearanceTheme {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(APPEARANCE_STORAGE_KEY) : null;
    if (saved === "light" || saved === "eyecare" || saved === "dark") return saved;
  } catch (err) {
    console.warn("读取外观主题配置失败:", err);
  }
  return "light";
}

export function applyEditorAppearanceTheme(theme: EditorAppearanceTheme): EditorAppearanceTheme {
  if (typeof document !== "undefined") {
    ensureAppearanceThemeStyleInjected();
    document.documentElement.dataset.woAppearance = theme;
  }
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(APPEARANCE_STORAGE_KEY, theme);
  } catch (err) {
    console.warn("保存外观主题配置失败:", err);
  }
  return theme;
}

export function bindOnlineOfflineStatusNotice(onNotify: (message: string, isOnline: boolean) => void): () => void {
  const onOffline = (): void => {
    onNotify("当前已切换至纯本地离线模式，所有编辑将自动安全保存至本地", false);
  };
  const onOnline = (): void => {
    onNotify("网络连接已恢复", true);
  };
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  return () => {
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
  };
}
