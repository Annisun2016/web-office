import type { PdfEncryptDictionaryInfo } from "./PdfFrontierSecurityColorOcrEngine";
import type { SmartArtLayoutKind } from "./WppFrontierAnimationAndMediaEngine";
import { runBatchDocumentJobs, slimOfficeZipDocumentImages } from "./DocumentSlimAndBatchToolsEngine";

export interface PivotCalculatedFieldSpec {
  readonly name: string;
  readonly formula: string;
}

export interface WppPathAndMediaConfig {
  readonly motionPath: string;
  readonly triggerShapeId: string;
  readonly trimStartMs: number;
  readonly trimEndMs: number;
}

interface FrontierUiPalette {
  readonly cardBg: string;
  readonly subBg: string;
  readonly border: string;
  readonly text: string;
  readonly muted: string;
  readonly activeBg: string;
}

function getFrontierPalette(): FrontierUiPalette {
  const isDark = typeof document !== "undefined" && document.documentElement.dataset.dsTheme === "dark";
  return isDark
    ? { cardBg: "#1e293b", subBg: "#0f172a", border: "#334155", text: "#f1f5f9", muted: "#94a3b8", activeBg: "rgba(59,130,246,0.25)" }
    : { cardBg: "#ffffff", subBg: "#f8fafc", border: "#cbd5e1", text: "#0f172a", muted: "#475569", activeBg: "#dbeafe" };
}

/** U2-01: 打开加密 PDF 时的交互式密码输入解锁弹窗。 */
export function openPdfPasswordUnlockModal(
  encryptInfo: PdfEncryptDictionaryInfo,
  onSubmitPassword: (password: string) => void
): HTMLElement {
  document.getElementById("wo-pdf-password-modal")?.remove();
  const pal = getFrontierPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-pdf-password-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.5);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10000;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:18px;width:400px;box-shadow:0 16px 40px rgba(0,0,0,.32);font-size:13px;">` +
    `<h3 style="margin:0 0 8px;font-size:15px;color:${pal.text};">受密码保护的 PDF 文档 (${encryptInfo.algorithm})</h3>` +
    `<p style="margin:0 0 10px;color:${pal.muted};">检测到加密密钥长度 ${encryptInfo.keyLengthBits} 位，请输入打开口令解锁内容：</p>` +
    `<input id="wo-pdf-pwd-input" type="password" placeholder="请输入文档密码" style="width:100%;padding:7px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};margin-bottom:12px;box-sizing:border-box;"/>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-pdf-pwd-cancel" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">取消</button>` +
    `<button id="wo-pdf-pwd-ok" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">解锁</button></div></div>`;
  document.body.appendChild(overlay);
  attachModalDismissGuards(overlay);
  overlay.querySelector("#wo-pdf-pwd-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-pdf-pwd-ok")?.addEventListener("click", () => {
    const pwd = overlay.querySelector<HTMLInputElement>("#wo-pdf-pwd-input")?.value ?? "";
    onSubmitPassword(pwd);
    overlay.remove();
  });
  return overlay;
}

/** U2-01: PDF 编辑模式段落级图文重排与原位字体替换面板。 */
export function openPdfParagraphReflowEditorModal(
  initialText: string,
  onCommit: (payload: { text: string; fontFamily: string; fontSizePt: number }) => void
): HTMLElement {
  document.getElementById("wo-pdf-reflow-modal")?.remove();
  const pal = getFrontierPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-pdf-reflow-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10000;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:18px;width:460px;box-shadow:0 16px 40px rgba(0,0,0,.32);font-size:13px;">` +
    `<h3 style="margin:0 0 10px;font-size:15px;color:${pal.text};">PDF 段落图文重排编辑</h3>` +
    `<div style="display:flex;gap:8px;margin-bottom:8px;">` +
    `<select id="wo-pdf-reflow-font" style="flex:1;padding:5px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};"><option value="SimSun">宋体 (SimSun)</option><option value="Microsoft YaHei">微软雅黑</option><option value="SimHei">黑体</option></select>` +
    `<input id="wo-pdf-reflow-size" type="number" value="11" min="6" max="72" style="width:76px;padding:5px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};"/></div>` +
    `<textarea id="wo-pdf-reflow-text" rows="5" style="width:100%;padding:6px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};margin-bottom:10px;box-sizing:border-box;"></textarea>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-pdf-reflow-cancel" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">取消</button>` +
    `<button id="wo-pdf-reflow-ok" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">应用重排</button></div></div>`;
  document.body.appendChild(overlay);
  attachModalDismissGuards(overlay);
  const textArea = overlay.querySelector<HTMLTextAreaElement>("#wo-pdf-reflow-text");
  if (textArea) textArea.value = initialText;
  overlay.querySelector("#wo-pdf-reflow-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-pdf-reflow-ok")?.addEventListener("click", () => {
    const fontFamily = overlay.querySelector<HTMLSelectElement>("#wo-pdf-reflow-font")?.value ?? "SimSun";
    const fontSizePt = Number.parseFloat(overlay.querySelector<HTMLInputElement>("#wo-pdf-reflow-size")?.value ?? "11") || 11;
    onCommit({ text: textArea?.value ?? "", fontFamily, fontSizePt });
    overlay.remove();
  });
  return overlay;
}

/** U2-02: 电子表格画布可视化多选切片器筛选卡片。 */
export function mountEtSlicerFloatingCard(
  container: HTMLElement,
  fieldName: string,
  options: readonly string[],
  onSelectionChange: (selectedValues: string[]) => void
): HTMLElement {
  const card = document.createElement("div");
  card.setAttribute("data-wo-slicer-card", fieldName);
  card.style.cssText = "border:1px solid #cbd5e1;border-radius:8px;background:#fff;padding:10px;width:200px;box-shadow:0 4px 12px rgba(0,0,0,.08);font-size:12px;";
  const titleEl = document.createElement("div");
  titleEl.style.cssText = "font-weight:600;margin-bottom:8px;color:#0f172a;";
  titleEl.textContent = `切片器：${fieldName}`;
  card.appendChild(titleEl);
  const selected = new Set<string>();
  for (const opt of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-wo-slicer-opt", opt);
    btn.textContent = opt;
    btn.style.cssText = "display:block;width:100%;text-align:left;padding:5px 8px;margin-bottom:4px;border:1px solid #e2e8f0;border-radius:4px;background:#f8fafc;cursor:pointer;";
    btn.addEventListener("click", () => {
      if (selected.has(opt)) { selected.delete(opt); btn.style.background = "#f8fafc"; }
      else { selected.add(opt); btn.style.background = "#dbeafe"; }
      onSelectionChange(Array.from(selected));
    });
    card.appendChild(btn);
  }
  container.appendChild(card);
  return card;
}

/** U2-02: 数据透视表自定义计算字段求值（支持基本四则表达式，如 "=利润/营收"）。 */
export function evaluatePivotCalculatedField(
  record: Readonly<Record<string, number>>,
  formula: string
): number {
  const clean = formula.trim().replace(/^=/, "");
  const replaced = clean.replace(/[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*/g, (token) => {
    const val = record[token];
    return Number.isFinite(val) ? String(val) : "0";
  });
  if (!/^[\d.+\-*/()\s]+$/.test(replaced)) return Number.NaN;
  const computed = Number(new Function(`"use strict"; return (${replaced});`)());
  return Number.isFinite(computed) ? computed : Number.NaN;
}

/** U2-02: 数据透视表自定义计算字段弹窗。 */
export function openEtPivotCalculatedFieldModal(onCreateField: (spec: PivotCalculatedFieldSpec) => void): HTMLElement {
  document.getElementById("wo-pivot-calc-field-modal")?.remove();
  const pal = getFrontierPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-pivot-calc-field-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10000;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:18px;width:400px;box-shadow:0 16px 40px rgba(0,0,0,.32);font-size:13px;">` +
    `<h3 style="margin:0 0 10px;font-size:15px;color:${pal.text};">插入数据透视表计算字段</h3>` +
    `<input id="wo-pcf-name" value="利润率" style="width:100%;padding:6px;margin-bottom:8px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/>` +
    `<input id="wo-pcf-formula" value="=利润/营收" style="width:100%;padding:6px;margin-bottom:12px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-pcf-cancel" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">取消</button>` +
    `<button id="wo-pcf-ok" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">确定</button></div></div>`;
  document.body.appendChild(overlay);
  attachModalDismissGuards(overlay);
  overlay.querySelector("#wo-pcf-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-pcf-ok")?.addEventListener("click", () => {
    const name = overlay.querySelector<HTMLInputElement>("#wo-pcf-name")?.value.trim() ?? "";
    const formula = overlay.querySelector<HTMLInputElement>("#wo-pcf-formula")?.value.trim() ?? "";
    if (name && formula) onCreateField({ name, formula });
    overlay.remove();
  });
  return overlay;
}

function attachModalDismissGuards(overlay: HTMLElement): void {
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") {
      overlay.remove();
      document.removeEventListener("keydown", onKeyDown);
    }
  };
  document.addEventListener("keydown", onKeyDown);
  overlay.addEventListener("click", (ev) => {
    if (ev.target === overlay) {
      overlay.remove();
      document.removeEventListener("keydown", onKeyDown);
    }
  });
}

/** U2-03: 演示文稿 SmartArt 画布节点增删与布局切换悬浮工具栏。 */
export function mountWppSmartArtFloatingToolbar(
  container: HTMLElement,
  initialItems: readonly string[],
  initialKind: SmartArtLayoutKind,
  onMutate: (nextItems: string[], nextKind: SmartArtLayoutKind) => void
): HTMLElement {
  container.querySelector('[data-wo-smartart-toolbar="1"]')?.remove();
  const items = [...initialItems];
  let kind: SmartArtLayoutKind = initialKind;
  const pal = getFrontierPalette();
  const bar = document.createElement("div");
  bar.setAttribute("data-wo-smartart-toolbar", "1");
  bar.style.cssText = `position:fixed;right:24px;bottom:52px;z-index:9990;display:flex;align-items:center;gap:8px;padding:8px 12px;background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.24);font-size:12px;`;
  bar.innerHTML =
    `<span style="font-weight:600;color:${pal.text};">SmartArt</span>` +
    `<button data-sa-act="add" type="button" style="padding:4px 9px;border:1px solid ${pal.border};border-radius:5px;background:${pal.subBg};color:${pal.text};cursor:pointer;">+ 添加节点</button>` +
    `<button data-sa-act="remove" type="button" style="padding:4px 9px;border:1px solid ${pal.border};border-radius:5px;background:${pal.subBg};color:${pal.text};cursor:pointer;">- 删除末节点</button>` +
    `<select data-sa-layout="1" style="padding:4px 8px;border:1px solid ${pal.border};border-radius:5px;background:${pal.subBg};color:${pal.text};"><option value="list">列表</option><option value="process">流程</option><option value="cycle">循环</option><option value="hierarchy">层次</option><option value="matrix">矩阵</option><option value="pyramid">金字塔</option><option value="funnel">漏斗</option><option value="timeline">时间轴</option><option value="radial">放射</option></select>` +
    `<button data-sa-act="close" type="button" aria-label="关闭" style="border:none;background:transparent;color:${pal.muted};cursor:pointer;font-size:14px;padding:0 4px;">×</button>`;
  const layoutSel = bar.querySelector<HTMLSelectElement>("[data-sa-layout]");
  if (layoutSel) layoutSel.value = kind;
  bar.querySelector('[data-sa-act="add"]')?.addEventListener("click", () => { items.push(`节点${items.length + 1}`); onMutate([...items], kind); });
  bar.querySelector('[data-sa-act="remove"]')?.addEventListener("click", () => { if (items.length > 1) { items.pop(); onMutate([...items], kind); } });
  bar.querySelector('[data-sa-act="close"]')?.addEventListener("click", () => bar.remove());
  layoutSel?.addEventListener("change", () => { kind = layoutSel.value as SmartArtLayoutKind; onMutate([...items], kind); });
  container.appendChild(bar);
  return bar;
}

/** U2-03: 演示文稿动作路径、触发器与音视频裁剪时间轴面板。 */
export function openWppAnimationPathAndMediaModal(onApply: (cfg: WppPathAndMediaConfig) => void): HTMLElement {
  document.getElementById("wo-wpp-anim-media-modal")?.remove();
  const pal = getFrontierPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-wpp-anim-media-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10000;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:20px;width:440px;box-shadow:0 16px 40px rgba(15,23,42,.36);font-size:13px;">` +
    `<h3 style="margin:0 0 12px;font-size:15px;color:${pal.text};">动作路径与音视频裁剪</h3>` +
    `<label style="display:block;margin-bottom:8px;color:${pal.muted};">动作路径 (OOXML Path)<input id="wo-anim-path" value="M 0 0 C 0.3 0.6 0.7 0.6 1 0 E" style="width:100%;margin-top:4px;padding:7px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/></label>` +
    `<label style="display:block;margin-bottom:8px;color:${pal.muted};">交互触发器形状 ID<input id="wo-anim-trigger" value="shape-btn-1" style="width:100%;margin-top:4px;padding:7px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/></label>` +
    `<div style="display:flex;gap:10px;margin-bottom:14px;">` +
    `<label style="flex:1;color:${pal.muted};">起始裁剪 (ms)<input id="wo-media-start" type="number" value="500" style="width:100%;margin-top:4px;padding:7px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/></label>` +
    `<label style="flex:1;color:${pal.muted};">结束裁剪 (ms)<input id="wo-media-end" type="number" value="5000" style="width:100%;margin-top:4px;padding:7px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/></label></div>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-anim-cancel" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">取消</button>` +
    `<button id="wo-anim-apply" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 16px;border-radius:6px;cursor:pointer;">应用</button></div></div>`;
  document.body.appendChild(overlay);
  attachModalDismissGuards(overlay);
  overlay.querySelector("#wo-anim-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-anim-apply")?.addEventListener("click", () => {
    onApply({
      motionPath: overlay.querySelector<HTMLInputElement>("#wo-anim-path")?.value ?? "M 0 0 L 1 0 E",
      triggerShapeId: overlay.querySelector<HTMLInputElement>("#wo-anim-trigger")?.value ?? "",
      trimStartMs: Number(overlay.querySelector<HTMLInputElement>("#wo-media-start")?.value ?? "0") || 0,
      trimEndMs: Number(overlay.querySelector<HTMLInputElement>("#wo-media-end")?.value ?? "0") || 0
    });
    overlay.remove();
  });
  return overlay;
}

/** U2-04: 文字可视化宏录制器面板（记录操作并生成可执行 JS 宏代码）。 */
export function createWriterMacroRecorderPanel(
  container: HTMLElement,
  onGenerateCode: (generatedJsCode: string) => void
): { element: HTMLElement; recordAction: (jsLine: string) => void } {
  container.querySelector('[data-wo-macro-recorder="1"]')?.remove();
  let isRecording = false;
  const recorded: string[] = [];
  const pal = getFrontierPalette();
  const panel = document.createElement("div");
  panel.setAttribute("data-wo-macro-recorder", "1");
  panel.style.cssText = `position:fixed;right:24px;bottom:52px;z-index:9990;display:flex;align-items:center;gap:8px;padding:8px 12px;background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.24);font-size:12px;`;
  panel.innerHTML =
    `<span data-rec-badge="1" style="font-weight:600;color:${pal.text};">宏录制器</span>` +
    `<button data-rec="start" type="button" style="padding:4px 10px;border:none;border-radius:5px;background:#dc2626;color:#fff;cursor:pointer;">开始录制</button>` +
    `<button data-rec="stop" type="button" style="padding:4px 10px;border:1px solid ${pal.border};border-radius:5px;background:${pal.subBg};color:${pal.text};cursor:pointer;">停止并生成</button>` +
    `<button data-rec="close" type="button" aria-label="关闭" style="border:none;background:transparent;color:${pal.muted};cursor:pointer;font-size:14px;padding:0 4px;">×</button>`;
  const badge = panel.querySelector<HTMLElement>('[data-rec-badge="1"]');
  panel.querySelector('[data-rec="start"]')?.addEventListener("click", () => {
    isRecording = true;
    recorded.length = 0;
    if (badge) { badge.textContent = "● 录制中"; badge.style.color = "#dc2626"; }
  });
  panel.querySelector('[data-rec="stop"]')?.addEventListener("click", () => {
    isRecording = false;
    if (badge) { badge.textContent = "宏录制器"; badge.style.color = "#0f172a"; }
    onGenerateCode(recorded.join("\n"));
  });
  panel.querySelector('[data-rec="close"]')?.addEventListener("click", () => panel.remove());
  container.appendChild(panel);
  return {
    element: panel,
    recordAction: (jsLine: string): void => { if (isRecording && jsLine.trim()) recorded.push(jsLine.trim()); }
  };
}

/** U2-04: 邮件合并外部数据源字段图形化映射向导。 */
export function openWriterMailMergeMappingModal(
  sourceHeaders: readonly string[],
  templatePlaceholders: readonly string[],
  onApplyMapping: (mapping: Record<string, string>) => void
): HTMLElement {
  document.getElementById("wo-mailmerge-map-modal")?.remove();
  const pal = getFrontierPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-mailmerge-map-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10000;";
  const rowsHtml = templatePlaceholders.map((ph) => {
    const opts = sourceHeaders.map((hdr) => `<option value="${hdr}"${hdr === ph ? " selected" : ""}>${hdr}</option>`).join("");
    return `<label style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px;color:${pal.text};"><span>${ph}</span><select data-mm-field="${ph}" style="flex:1;max-width:220px;padding:6px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};">${opts}</select></label>`;
  }).join("");
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:20px;width:420px;box-shadow:0 16px 40px rgba(15,23,42,.36);font-size:13px;">` +
    `<h3 style="margin:0 0 12px;font-size:15px;color:${pal.text};">邮件合并字段映射向导</h3>${rowsHtml}` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;"><button id="wo-mm-cancel" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">取消</button>` +
    `<button id="wo-mm-ok" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 16px;border-radius:6px;cursor:pointer;">应用映射</button></div></div>`;
  document.body.appendChild(overlay);
  attachModalDismissGuards(overlay);
  overlay.querySelector("#wo-mm-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-mm-ok")?.addEventListener("click", () => {
    const mapping: Record<string, string> = {};
    overlay.querySelectorAll<HTMLSelectElement>("select[data-mm-field]").forEach((sel) => {
      const key = sel.getAttribute("data-mm-field") ?? "";
      if (key) mapping[key] = sel.value;
    });
    onApplyMapping(mapping);
    overlay.remove();
  });
  return overlay;
}

/** 极致优化: 文档瘦身与批量处理可视化交互弹窗。 */
export function openDocumentSlimAndBatchModal(
  onDownloadSlimmed?: (fileName: string, bytes: Uint8Array) => void
): HTMLElement {
  document.getElementById("wo-doc-slim-batch-modal")?.remove();
  const pal = getFrontierPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-doc-slim-batch-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10000;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:20px;width:460px;box-shadow:0 16px 40px rgba(0,0,0,.36);font-size:13px;">` +
    `<h3 style="margin:0 0 8px;font-size:15px;color:${pal.text};">文档瘦身与批量处理工具箱</h3>` +
    `<p style="margin:0 0 10px;color:${pal.muted};">支持对多份 .docx / .xlsx / .pptx 执行内嵌媒体压缩瘦身与批量导出。</p>` +
    `<input id="wo-slim-files" type="file" multiple accept=".docx,.xlsx,.pptx" style="width:100%;margin-bottom:10px;color:${pal.text};"/>` +
    `<div id="wo-slim-status" style="min-height:22px;color:#22c55e;margin-bottom:12px;">请选择待处理文档</div>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-slim-close" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">关闭</button>` +
    `<button id="wo-slim-run" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">开始批量瘦身</button></div></div>`;
  document.body.appendChild(overlay);
  attachModalDismissGuards(overlay);
  overlay.querySelector("#wo-slim-close")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-slim-run")?.addEventListener("click", () => {
    const fileInput = overlay.querySelector<HTMLInputElement>("#wo-slim-files");
    const statusEl = overlay.querySelector<HTMLElement>("#wo-slim-status");
    const files = Array.from(fileInput?.files ?? []);
    if (files.length === 0) {
      if (statusEl) statusEl.textContent = "请先选择至少一个文档文件";
      return;
    }
    void Promise.all(files.map(async (f, i) => ({ id: String(i), fileName: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })))
      .then((inputs) => runBatchDocumentJobs(
        inputs,
        async (item) => (await slimOfficeZipDocumentImages(item.bytes)).outputBytes,
        (done, total) => { if (statusEl) statusEl.textContent = `正在处理 (${done}/${total})...`; }
      ))
      .then((results) => {
        const okItems = results.filter((r) => r.ok && r.outputBytes);
        for (const ok of okItems) onDownloadSlimmed?.(ok.fileName, ok.outputBytes!);
        if (statusEl) statusEl.textContent = `批量瘦身完成：成功 ${okItems.length}/${results.length} 个文件`;
      });
  });
  return overlay;
}
