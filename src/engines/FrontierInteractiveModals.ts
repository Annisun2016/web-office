import { solveLinearProgramSimplex, type LinearConstraint, type SimplexSolveResult } from "./EtFrontierAnalyticsAndSolverEngine";
import { buildOfflineCjkCanvasFeatureIndex, recognizeCjkOfflineOcrFromRgba, recognizeHybridVisionOrOfflineOcr } from "./OfflineCjkOcrModelEngine";
import { recognizeOfflineOcrFromRgba, type OfflineOcrImageInput, type OfflineOcrRecognitionResult } from "./OfflineLocalOcrEngine";

export interface EtLinearSolverModalCallbacks {
  readonly onApplySolution: (result: SimplexSolveResult) => void;
}

export interface PdfOfflineOcrModalCallbacks {
  readonly captureCurrentPageImage: () => OfflineOcrImageInput | null;
  readonly onMountOverlayHtml: (result: OfflineOcrRecognitionResult) => void;
}

function parseNumberList(rawText: string): number[] {
  return rawText
    .split(/[,\s]+/)
    .map((tok) => Number.parseFloat(tok.trim()))
    .filter((num) => Number.isFinite(num));
}

function parseConstraintLines(rawText: string): LinearConstraint[] {
  const constraints: LinearConstraint[] = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("<=");
    if (parts.length !== 2) continue;
    const coeffs = parseNumberList(parts[0]);
    const rhs = Number.parseFloat(parts[1].trim());
    if (coeffs.length > 0 && Number.isFinite(rhs)) constraints.push({ coefficients: coeffs, rhs });
  }
  return constraints;
}

function getModalPalette(): { cardBg: string; subBg: string; border: string; text: string; muted: string } {
  const isDark = typeof document !== "undefined" && document.documentElement.dataset.dsTheme === "dark";
  return isDark
    ? { cardBg: "#1e293b", subBg: "#0f172a", border: "#334155", text: "#f1f5f9", muted: "#94a3b8" }
    : { cardBg: "#ffffff", subBg: "#f8fafc", border: "#cbd5e1", text: "#0f172a", muted: "#475569" };
}

/** U-01: 电子表格线性规划求解器（Simplex）图形化交互弹窗。 */
export function openEtLinearSolverModal(callbacks: EtLinearSolverModalCallbacks): HTMLElement {
  document.getElementById("wo-et-linear-solver-modal")?.remove();
  const pal = getModalPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-et-linear-solver-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:9999;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:18px;width:440px;box-shadow:0 16px 40px rgba(0,0,0,.32);font-size:13px;">` +
    `<h3 style="margin:0 0 12px;font-size:15px;color:${pal.text};">线性规划求解器 (Simplex)</h3>` +
    `<label style="display:block;margin-bottom:8px;color:${pal.text};">最大化目标系数（逗号分隔）：<input id="wo-solver-obj" value="3, 2" style="width:100%;margin-top:4px;padding:6px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;"/></label>` +
    `<label style="display:block;margin-bottom:10px;color:${pal.text};">不等式约束（每行格式 a1, a2 <= rhs）：<textarea id="wo-solver-cons" rows="4" style="width:100%;margin-top:4px;padding:6px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};box-sizing:border-box;">1, 1 <= 4\n2, 1 <= 5</textarea></label>` +
    `<div id="wo-solver-status" style="min-height:20px;color:#60a5fa;margin-bottom:10px;"></div>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-solver-cancel" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">关闭</button><button id="wo-solver-run" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">求解并应用</button></div>` +
    `</div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) overlay.remove(); });
  overlay.querySelector("#wo-solver-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-solver-run")?.addEventListener("click", () => {
    const objInput = overlay.querySelector<HTMLInputElement>("#wo-solver-obj")?.value ?? "";
    const consInput = overlay.querySelector<HTMLTextAreaElement>("#wo-solver-cons")?.value ?? "";
    const statusEl = overlay.querySelector<HTMLElement>("#wo-solver-status");
    const result = solveLinearProgramSimplex(parseNumberList(objInput), parseConstraintLines(consInput));
    if (statusEl) {
      statusEl.textContent = result.status === "optimal"
        ? `最优解 Z = ${result.objectiveValue}，变量 = [${result.variables.join(", ")}]`
        : `求解状态：${result.status}`;
    }
    if (result.status === "optimal") callbacks.onApplySolution(result);
  });
  return overlay;
}

/** U-02: PDF 离线本地 OCR 图形化交互弹窗（零联网识别并一键叠加可检索透明层）。 */
export function openPdfOfflineOcrModal(callbacks: PdfOfflineOcrModalCallbacks): HTMLElement {
  document.getElementById("wo-pdf-offline-ocr-modal")?.remove();
  const pal = getModalPalette();
  const overlay = document.createElement("div");
  overlay.id = "wo-pdf-offline-ocr-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:9999;";
  overlay.innerHTML =
    `<div style="background:${pal.cardBg};color:${pal.text};border:1px solid ${pal.border};border-radius:12px;padding:18px;width:460px;box-shadow:0 16px 40px rgba(0,0,0,.32);font-size:13px;">` +
    `<h3 style="margin:0 0 10px;font-size:15px;color:${pal.text};">PDF 智能 OCR 识别（视觉模型 + 本地离线兜底）</h3>` +
    `<p style="margin:0 0 8px;color:${pal.muted};">支持优先调用已配置视觉模型高精度识别，未配置或离线时自动降级本地离线引擎。</p>` +
    `<label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;color:${pal.text};"><input id="wo-ocr-use-vision" type="checkbox"/>优先使用已配置的视觉模型（离线自动降级）</label>` +
    `<textarea id="wo-ocr-preview" rows="5" readonly style="width:100%;padding:6px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};margin-bottom:8px;box-sizing:border-box;"></textarea>` +
    `<div id="wo-ocr-meta" style="min-height:18px;color:#22c55e;margin-bottom:10px;"></div>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-ocr-close" type="button" style="padding:6px 14px;border:1px solid ${pal.border};border-radius:6px;background:${pal.subBg};color:${pal.text};cursor:pointer;">关闭</button><button id="wo-ocr-run" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">开始识别并叠加</button></div>` +
    `</div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) overlay.remove(); });
  overlay.querySelector("#wo-ocr-close")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-ocr-run")?.addEventListener("click", () => {
    const img = callbacks.captureCurrentPageImage();
    const metaEl = overlay.querySelector<HTMLElement>("#wo-ocr-meta");
    const previewEl = overlay.querySelector<HTMLTextAreaElement>("#wo-ocr-preview");
    const useVision = overlay.querySelector<HTMLInputElement>("#wo-ocr-use-vision")?.checked ?? false;
    if (!img) {
      if (metaEl) metaEl.textContent = "当前页面无可识别像素图像";
      return;
    }
    if (useVision) {
      if (metaEl) metaEl.textContent = "正在通过视觉模型识别（失败将自动降级离线引擎）...";
      void recognizeHybridVisionOrOfflineOcr(img, { preferVisionModel: true }).then((hybridRes) => {
        if (previewEl) previewEl.value = hybridRes.fullText;
        if (metaEl) metaEl.textContent = `识别完成 [${hybridRes.engineUsed}]：共 ${hybridRes.words.length} 行，置信度 ${(hybridRes.averageConfidence * 100).toFixed(1)}%`;
        callbacks.onMountOverlayHtml(hybridRes);
      });
      return;
    }
    const baseResult = recognizeOfflineOcrFromRgba(img);
    const cjkPrototypes = typeof document !== "undefined" ? buildOfflineCjkCanvasFeatureIndex() : [];
    const cjkResult = cjkPrototypes.length > 0 ? recognizeCjkOfflineOcrFromRgba(img, cjkPrototypes) : null;
    const ocrResult = cjkResult && cjkResult.averageConfidence > baseResult.averageConfidence + 0.08
      ? cjkResult
      : baseResult;
    if (previewEl) previewEl.value = ocrResult.fullText;
    if (metaEl) metaEl.textContent = `识别完成：共 ${ocrResult.words.length} 行，平均置信度 ${(ocrResult.averageConfidence * 100).toFixed(1)}%`;
    callbacks.onMountOverlayHtml(ocrResult);
  });
  return overlay;
}
