/**
 * 全局快捷命令面板（Cmd/Ctrl+K）：支持四大组件全部常用与高阶功能的模糊检索、方向键导航与回车一键直达。
 */
import type { WoComponentKind } from "../types/woBundle";

export interface OfficeQuickCommandItem {
  readonly id: string;
  readonly label: string;
  readonly keywords: string;
  readonly scope: WoComponentKind | "all";
  readonly payload?: string;
}

export const BUILTIN_QUICK_COMMANDS: readonly OfficeQuickCommandItem[] = [
  { id: "FileSaveAs", label: "另存为 / 导出 (.docx/.doc/.xlsx/.xls/.pptx/.ppt/.pdf)", keywords: "save export download 导出 另存为 doc ppt pdf", scope: "all" },
  { id: "templategallery", label: "精选办公模板中心（会议纪要/公文/预算表/汇报）", keywords: "template gallery new 模板 新建 会议纪要 公文", scope: "all" },
  { id: "snapshottimeline", label: "打开本地版本快照时光机（查看/一键回滚）", keywords: "snapshot history timeline restore 快照 时光机 回滚", scope: "writer" },
  { id: "redactsensitive", label: "隐私敏感信息一键脱敏（手机/身份证/邮箱）", keywords: "redact mask privacy sensitive 脱敏 隐私 打码", scope: "writer" },
  { id: "officialformat", label: "中文公文与会议纪要一键规范排版", keywords: "format official clean indent 公文 排版 规整 缩进", scope: "writer" },
  { id: "showshortcutcheatsheet", label: "打开快捷键速查面板 (F1)", keywords: "shortcut hotkey help f1 快捷键 帮助", scope: "all" },
  { id: "theme_light", label: "外观主题：切换为浅色标准模式", keywords: "theme light appearance 浅色 亮色 主题", scope: "all" },
  { id: "theme_eyecare", label: "外观主题：切换为护眼豆沙绿模式", keywords: "theme eyecare green 护眼 主题", scope: "all" },
  { id: "theme_dark", label: "外观主题：切换为深色夜间模式", keywords: "theme dark night 深色 暗黑 夜间 主题", scope: "all" },
  { id: "zenfocusmode", label: "切换专注沉浸写作模式 (Zen Mode)", keywords: "zen focus fullscreen 专注 沉浸 全屏", scope: "all" },
  { id: "docinsights", label: "文档统计与阅读时长分析", keywords: "stats word count insights 字数 统计 阅读时长", scope: "writer" },
  { id: "localsnapshotsave", label: "保存本地版本快照 (时光机)", keywords: "snapshot version backup 快照 历史版本", scope: "writer" },
  { id: "exportmarkdown", label: "一键导出纯净 Markdown (.md)", keywords: "markdown md export 导出", scope: "writer" },
  { id: "exportstandalonehtml", label: "一键导出打印级单文件 HTML (.html)", keywords: "html export 导出 网页", scope: "writer" },
  { id: "inserttimestamp", label: "快捷插入当前日期时间戳", keywords: "date time timestamp 日期 时间戳", scope: "writer" },
  { id: "sheetprofiler", label: "电子表格数据质量与错误公式诊断", keywords: "profile quality error audit 诊断 异常 错误", scope: "et" },
  { id: "wppcyclepalette", label: "演示文稿一键切换商务配色主题", keywords: "palette theme skin color 配色 换肤", scope: "wpp" },
  { id: "wppteleprompter", label: "导出全套幻灯片演讲提词稿 (.md)", keywords: "teleprompter notes script 提词 演讲稿 备注", scope: "wpp" },
  { id: "cachediagnostics", label: "查看本地离线缓存与快照诊断", keywords: "cache storage diagnostics 缓存 诊断", scope: "all" },
  { id: "docslimbatch", label: "文档瘦身与批量处理工具箱", keywords: "slim compress batch 压缩 瘦身 批量", scope: "writer" },
  { id: "macrorecorderpanel", label: "打开可视化宏录制器", keywords: "macro record vba 宏 录制", scope: "writer" },
  { id: "mailmergemapping", label: "邮件合并字段映射向导", keywords: "mail merge 邮件合并 映射", scope: "writer" },
  { id: "slicerfloatingcard", label: "插入可视化切片器卡片", keywords: "slicer filter 切片器 筛选", scope: "et" },
  { id: "pivotcalculatedfield", label: "插入数据透视表计算字段", keywords: "pivot calc field 透视表 计算字段", scope: "et" },
  { id: "whatif", label: "线性规划求解器 (Simplex)", keywords: "solver simplex 规划求解", scope: "et", payload: "solver" },
  { id: "powerquery", label: "Power Query 数据清洗去重", keywords: "power query etl 数据清洗 去重", scope: "et" },
  { id: "asyncrecalc", label: "大规模公式分片异步重算", keywords: "async recalc formula 异步 重算", scope: "et" },
  { id: "smartarttoolbar", label: "SmartArt 节点与布局工具栏", keywords: "smartart diagram 布局 节点", scope: "wpp" },
  { id: "animpathmedia", label: "动作路径与音视频裁剪", keywords: "animation motion path media trim 动画 路径 裁剪", scope: "wpp" },
  { id: "animtimeline", label: "可视化动画时间轴轨道编辑", keywords: "timeline track 动画 时间轴 轨道", scope: "wpp" },
  { id: "presenterdualscreen", label: "演讲者双屏备注同步视图", keywords: "presenter dual screen notes 双屏 演讲者 备注", scope: "wpp" },
  { id: "pdfocr", label: "PDF 智能 OCR 识别（视觉模型 + 离线兜底）", keywords: "ocr scan text 识别 扫描", scope: "pdf" },
  { id: "pdfreflow", label: "PDF 段落图文重排编辑", keywords: "reflow edit paragraph 段落 重排", scope: "pdf" }
];

const MRU_STORAGE_KEY = "wo_cmd_palette_mru_v1";

function loadRecentCommandIds(): string[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(MRU_STORAGE_KEY) : null;
    return raw ? (JSON.parse(raw) as string[]).slice(0, 3) : [];
  } catch {
    return [];
  }
}

export function recordRecentPaletteCommand(cmdId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    const prev = loadRecentCommandIds().filter((id) => id !== cmdId);
    localStorage.setItem(MRU_STORAGE_KEY, JSON.stringify([cmdId, ...prev].slice(0, 3)));
  } catch (err) {
    console.warn("记录最近命令失败:", err);
  }
}

export function filterQuickCommands(
  query: string,
  activeKind: WoComponentKind,
  catalog: readonly OfficeQuickCommandItem[] = BUILTIN_QUICK_COMMANDS
): OfficeQuickCommandItem[] {
  const q = query.trim().toLowerCase();
  const scoped = catalog.filter((item) => item.scope === "all" || item.scope === activeKind);
  if (!q) {
    const mru = loadRecentCommandIds();
    if (mru.length === 0) return scoped;
    return [...scoped].sort((a, b) => {
      const ia = mru.indexOf(a.id);
      const ib = mru.indexOf(b.id);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
  }
  return scoped.filter((item) =>
    item.label.toLowerCase().includes(q) ||
    item.keywords.toLowerCase().includes(q) ||
    item.id.toLowerCase().includes(q)
  );
}

export function openOfficeCommandPaletteModal(
  activeKind: WoComponentKind,
  onSelectCommand: (item: OfficeQuickCommandItem) => void
): HTMLElement {
  document.getElementById("wo-command-palette-modal")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "wo-command-palette-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.38);backdrop-filter:blur(2px);display:flex;align-items:flex-start;justify-content:center;padding-top:11vh;z-index:10050;";
  const isDark = document.documentElement.dataset.dsTheme === "dark";
  const cardBg = isDark ? "#1e293b" : "#ffffff";
  const borderClr = isDark ? "#334155" : "#e2e8f0";
  const textClr = isDark ? "#f1f5f9" : "#0f172a";
  const itemTextClr = isDark ? "#e2e8f0" : "#1e293b";
  const activeBg = isDark ? "rgba(59,130,246,0.22)" : "#eff6ff";
  const activeClr = isDark ? "#93c5fd" : "#1d4ed8";
  overlay.innerHTML =
    `<div style="background:${cardBg};border:1px solid ${borderClr};border-radius:12px;width:520px;max-width:92vw;box-shadow:0 20px 50px rgba(15,23,42,.36);overflow:hidden;font-size:13px;">` +
    `<div style="padding:12px 14px;border-bottom:1px solid ${borderClr};display:flex;align-items:center;gap:8px;">` +
    `<span style="color:#64748b;font-weight:600;">⌘K</span>` +
    `<input id="wo-cmd-palette-input" type="text" placeholder="搜索功能命令（如：OCR、瘦身、规划求解、时间轴、另存为）..." style="flex:1;border:none;outline:none;font-size:14px;background:transparent;color:${textClr};"/></div>` +
    `<div id="wo-cmd-palette-list" style="max-height:320px;overflow-y:auto;padding:6px;"></div></div>`;
  document.body.appendChild(overlay);

  const input = overlay.querySelector<HTMLInputElement>("#wo-cmd-palette-input")!;
  const listEl = overlay.querySelector<HTMLElement>("#wo-cmd-palette-list")!;
  let activeIndex = 0;
  let currentItems = filterQuickCommands("", activeKind);

  const renderList = (): void => {
    listEl.innerHTML = "";
    if (currentItems.length === 0) {
      listEl.innerHTML = `<div style="padding:16px;text-align:center;color:#94a3b8;">未找到匹配命令</div>`;
      return;
    }
    currentItems.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-cmd-id", item.id);
      btn.style.cssText = `display:flex;justify-content:space-between;align-items:center;width:100%;text-align:left;padding:9px 12px;border:none;border-radius:7px;cursor:pointer;font-size:13px;background:${idx === activeIndex ? activeBg : "transparent"};color:${idx === activeIndex ? activeClr : itemTextClr};`;
      btn.innerHTML = `<span>${item.label}</span><span style="font-size:11px;color:#94a3b8;">${item.id}</span>`;
      btn.addEventListener("click", () => { recordRecentPaletteCommand(item.id); overlay.remove(); onSelectCommand(item); });
      listEl.appendChild(btn);
    });
  };

  input.addEventListener("input", () => {
    currentItems = filterQuickCommands(input.value, activeKind);
    activeIndex = 0;
    renderList();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { overlay.remove(); return; }
    if (ev.key === "ArrowDown" && currentItems.length > 0) { ev.preventDefault(); activeIndex = (activeIndex + 1) % currentItems.length; renderList(); }
    else if (ev.key === "ArrowUp" && currentItems.length > 0) { ev.preventDefault(); activeIndex = (activeIndex - 1 + currentItems.length) % currentItems.length; renderList(); }
    else if (ev.key === "Enter" && currentItems[activeIndex]) { ev.preventDefault(); const hit = currentItems[activeIndex]!; recordRecentPaletteCommand(hit.id); overlay.remove(); onSelectCommand(hit); }
  });
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) overlay.remove(); });
  renderList();
  input.focus();
  return overlay;
}
