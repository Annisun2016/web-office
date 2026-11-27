/**
 * 产品深度打磨旗舰功能套件（8 项高频生产力增强）：
 * 1. 专注沉浸写作模式（Zen Mode）
 * 2. 文档统计与阅读时长分析面板
 * 3. 本地版本快照时光机（保存/列表/一键回滚）
 * 4. Writer 富文本一键转 Markdown 与独立单文件 HTML 导出
 * 5. 电子表格数据质量诊断与公式错误定位（Smart Sheet Profiler）
 * 6. 演示文稿商务配色一键换肤与演讲提词稿导出
 * 7. 快捷日期时间戳格式化生成
 * 8. 本地缓存占用与诊断信息统计
 */

const ZEN_STYLE_ID = "wo-zen-focus-mode-style";
const SNAPSHOT_STORAGE_KEY = "wo_local_doc_snapshots_v1";
const MAX_SNAPSHOTS_PER_DOC = 15;

export function toggleZenFocusMode(forceState?: boolean): boolean {
  if (typeof document === "undefined") return false;
  if (!document.getElementById(ZEN_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = ZEN_STYLE_ID;
    style.textContent = [
      ':root[data-wo-zen="1"] .shell-header, :root[data-wo-zen="1"] .ribbon-ribbon-wrapper, :root[data-wo-zen="1"] .shell-status-bar { display: none !important; }',
      ':root[data-wo-zen="1"] .writer-workspace-shell { padding-top: 24px !important; }'
    ].join("\n");
    document.head.appendChild(style);
  }
  const current = document.documentElement.dataset.woZen === "1";
  const next = forceState !== undefined ? forceState : !current;
  document.documentElement.dataset.woZen = next ? "1" : "0";
  return next;
}

export interface DocumentInsightsReport {
  readonly totalChars: number;
  readonly cjkChars: number;
  readonly latinWords: number;
  readonly paragraphCount: number;
  readonly tableCount: number;
  readonly imageCount: number;
  readonly estimatedReadMinutes: number;
}

export function analyzeDocumentInsights(writerHtml: string): DocumentInsightsReport {
  const paragraphCount = Math.max(1, (writerHtml.match(/<(?:p|h[1-6]|li)\b/gi) ?? []).length);
  const tableCount = (writerHtml.match(/<table\b/gi) ?? []).length;
  const imageCount = (writerHtml.match(/<img\b/gi) ?? []).length;
  const plainText = writerHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const cjkChars = (plainText.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = (plainText.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? []).length;
  const totalChars = plainText.replace(/\s/g, "").length;
  const readingUnits = cjkChars + latinWords;
  const estimatedReadMinutes = Math.max(1, Math.ceil(readingUnits / 350));
  return { totalChars, cjkChars, latinWords, paragraphCount, tableCount, imageCount, estimatedReadMinutes };
}

export function openDocumentInsightsModal(title: string, report: DocumentInsightsReport): HTMLElement {
  document.getElementById("wo-doc-insights-modal")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "wo-doc-insights-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.42);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10050;";
  overlay.innerHTML =
    `<div style="background:#fff;border-radius:12px;padding:20px;width:420px;box-shadow:0 20px 50px rgba(15,23,42,.22);font-size:13px;">` +
    `<h3 style="margin:0 0 12px;font-size:15px;color:#0f172a;">文档统计分析 — ${title}</h3>` +
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">` +
    `<div style="padding:10px;background:#f8fafc;border-radius:8px;"><div style="color:#64748b;font-size:11px;">总字符数</div><div style="font-size:18px;font-weight:700;color:#0f172a;">${report.totalChars}</div></div>` +
    `<div style="padding:10px;background:#f8fafc;border-radius:8px;"><div style="color:#64748b;font-size:11px;">预计阅读</div><div style="font-size:18px;font-weight:700;color:#2563eb;">${report.estimatedReadMinutes} 分钟</div></div>` +
    `<div style="padding:10px;background:#f8fafc;border-radius:8px;"><div style="color:#64748b;font-size:11px;">中文 / 英文词</div><div style="font-weight:600;">${report.cjkChars} / ${report.latinWords}</div></div>` +
    `<div style="padding:10px;background:#f8fafc;border-radius:8px;"><div style="color:#64748b;font-size:11px;">段落 / 表格 / 图</div><div style="font-weight:600;">${report.paragraphCount} / ${report.tableCount} / ${report.imageCount}</div></div></div>` +
    `<div style="display:flex;justify-content:flex-end;"><button id="wo-ins-close" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 16px;border-radius:6px;cursor:pointer;">关闭</button></div></div>`;
  document.body.appendChild(overlay);
  const close = (): void => overlay.remove();
  overlay.querySelector("#wo-ins-close")?.addEventListener("click", close);
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
  return overlay;
}

export interface LocalDocSnapshot {
  readonly id: string;
  readonly docKey: string;
  readonly label: string;
  readonly createdAtIso: string;
  readonly charCount: number;
  readonly html: string;
}

export function listLocalDocSnapshots(docKey: string): LocalDocSnapshot[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SNAPSHOT_STORAGE_KEY) : null;
    const all = raw ? (JSON.parse(raw) as LocalDocSnapshot[]) : [];
    return all.filter((s) => s.docKey === docKey);
  } catch {
    return [];
  }
}

export function saveLocalDocSnapshot(docKey: string, html: string, label?: string): LocalDocSnapshot {
  const plainLen = html.replace(/<[^>]+>/g, "").trim().length;
  const nowIso = new Date().toISOString();
  const snap: LocalDocSnapshot = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    docKey,
    label: label?.trim() || `自动快照 ${nowIso.slice(11, 19)}`,
    createdAtIso: nowIso,
    charCount: plainLen,
    html
  };
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(SNAPSHOT_STORAGE_KEY);
      const all = raw ? (JSON.parse(raw) as LocalDocSnapshot[]) : [];
      const others = all.filter((s) => s.docKey !== docKey);
      const same = [snap, ...all.filter((s) => s.docKey === docKey)].slice(0, MAX_SNAPSHOTS_PER_DOC);
      localStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify([...same, ...others]));
    }
  } catch (err) {
    console.warn("保存本地文档快照失败:", err);
  }
  return snap;
}

export function convertWriterHtmlToMarkdown(writerHtml: string): string {
  return writerHtml
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "# $1\n\n")
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "## $1\n\n")
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "### $1\n\n")
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, "**$1**")
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, "*$1*")
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildStandalonePrintHtmlDocument(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>${title}</title><style>body{max-width:800px;margin:40px auto;padding:0 24px;font-family:"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.75;color:#1e293b;}table{border-collapse:collapse;width:100%;}td,th{border:1px solid #cbd5e1;padding:6px 10px;}</style></head><body>${bodyHtml}</body></html>`;
}

export interface SheetQualityProfile {
  readonly nonEmptyCells: number;
  readonly numericCount: number;
  readonly mean: number;
  readonly duplicateCount: number;
  readonly formulaErrorCoords: readonly string[];
}

const EXCEL_ERR_RE = /^#(?:DIV\/0!|REF!|VALUE!|NAME\?|N\/A|NUM!|NULL!|SPILL!)$/i;

export function profileSpreadsheetQuality(cells: Readonly<Record<string, string>>): SheetQualityProfile {
  const entries = Object.entries(cells).filter(([, v]) => v.trim() !== "");
  const nums: number[] = [];
  const seen = new Set<string>();
  const formulaErrorCoords: string[] = [];
  let duplicateCount = 0;

  for (const [coord, raw] of entries) {
    const val = raw.trim();
    if (EXCEL_ERR_RE.test(val)) formulaErrorCoords.push(coord);
    if (seen.has(val)) duplicateCount += 1;
    else seen.add(val);
    const num = Number(val);
    if (!val.startsWith("=") && Number.isFinite(num)) nums.push(num);
  }
  const mean = nums.length > 0 ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4)) : 0;
  return { nonEmptyCells: entries.length, numericCount: nums.length, mean, duplicateCount, formulaErrorCoords };
}

export interface BusinessSlidePalette {
  readonly id: string;
  readonly name: string;
  readonly bgColor: string;
  readonly titleColor: string;
  readonly textColor: string;
}

export const WPP_BUSINESS_PALETTES: readonly BusinessSlidePalette[] = [
  { id: "tech_blue", name: "科技蓝商务", bgColor: "#f8fafc", titleColor: "#1d4ed8", textColor: "#1e293b" },
  { id: "obsidian", name: "极简墨黑", bgColor: "#0f172a", titleColor: "#38bdf8", textColor: "#e2e8f0" },
  { id: "warm_gold", name: "暖金典雅", bgColor: "#fffbeb", titleColor: "#92400e", textColor: "#451a03" },
  { id: "emerald", name: "翡翠自然", bgColor: "#ecfdf5", titleColor: "#047857", textColor: "#064e3b" }
];

export function exportSlidesToTeleprompterMarkdown(
  slides: ReadonlyArray<{ readonly headline: string; readonly subtitle?: string; readonly bullets?: readonly string[]; readonly speakerNotes?: string }>
): string {
  return slides.map((sl, idx) => {
    const lines: string[] = [`## 第 ${idx + 1} 页：${sl.headline || "无标题"}`];
    if (sl.subtitle) lines.push(`> ${sl.subtitle}`);
    if (sl.bullets && sl.bullets.length > 0) lines.push(...sl.bullets.map((b) => `- ${b}`));
    if (sl.speakerNotes) lines.push(`\n**演讲者备注**：${sl.speakerNotes}`);
    return lines.join("\n");
  }).join("\n\n---\n\n");
}

export function formatCurrentTimestamp(style: "cn" | "iso" = "cn", now = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const y = now.getFullYear();
  const mo = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const h = pad(now.getHours());
  const mi = pad(now.getMinutes());
  return style === "iso" ? `${y}-${mo}-${d} ${h}:${mi}` : `${y}年${mo}月${d}日 ${h}:${mi}`;
}

export function getLocalCacheDiagnostics(): { snapshotCount: number; estimatedStorageBytes: number; isOnline: boolean } {
  let snapshotCount = 0;
  let estimatedStorageBytes = 0;
  try {
    if (typeof localStorage !== "undefined") {
      const rawSnap = localStorage.getItem(SNAPSHOT_STORAGE_KEY);
      if (rawSnap) snapshotCount = (JSON.parse(rawSnap) as unknown[]).length;
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k) estimatedStorageBytes += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2;
      }
    }
  } catch (err) {
    console.warn("统计本地缓存占用失败:", err);
  }
  const isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
  return { snapshotCount, estimatedStorageBytes, isOnline };
}
