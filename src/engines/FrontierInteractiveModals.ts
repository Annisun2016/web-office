import { solveLinearProgramSimplex, type LinearConstraint, type SimplexSolveResult } from "./EtFrontierAnalyticsAndSolverEngine";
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

/** U-01: 电子表格线性规划求解器（Simplex）图形化交互弹窗。 */
export function openEtLinearSolverModal(callbacks: EtLinearSolverModalCallbacks): HTMLElement {
  document.getElementById("wo-et-linear-solver-modal")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "wo-et-linear-solver-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:9999;";
  overlay.innerHTML =
    `<div style="background:#fff;border-radius:10px;padding:18px;width:440px;box-shadow:0 12px 32px rgba(0,0,0,.2);font-size:13px;">` +
    `<h3 style="margin:0 0 12px;font-size:15px;">线性规划求解器 (Simplex)</h3>` +
    `<label style="display:block;margin-bottom:8px;">最大化目标系数（逗号分隔）：<input id="wo-solver-obj" value="3, 2" style="width:100%;margin-top:4px;padding:6px;border:1px solid #cbd5e1;border-radius:4px;"/></label>` +
    `<label style="display:block;margin-bottom:10px;">不等式约束（每行格式 a1, a2 <= rhs）：<textarea id="wo-solver-cons" rows="4" style="width:100%;margin-top:4px;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">1, 1 <= 4\n2, 1 <= 5</textarea></label>` +
    `<div id="wo-solver-status" style="min-height:20px;color:#1d4ed8;margin-bottom:10px;"></div>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-solver-cancel" type="button">关闭</button><button id="wo-solver-run" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:4px;">求解并应用</button></div>` +
    `</div>`;
  document.body.appendChild(overlay);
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
  const overlay = document.createElement("div");
  overlay.id = "wo-pdf-offline-ocr-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:9999;";
  overlay.innerHTML =
    `<div style="background:#fff;border-radius:10px;padding:18px;width:460px;box-shadow:0 12px 32px rgba(0,0,0,.2);font-size:13px;">` +
    `<h3 style="margin:0 0 10px;font-size:15px;">PDF 离线本地 OCR 识别</h3>` +
    `<p style="margin:0 0 10px;color:#475569;">纯本地离线识别扫描页像素图像，生成可检索透明文本层与 PDF 双层流。</p>` +
    `<textarea id="wo-ocr-preview" rows="5" readonly style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;margin-bottom:8px;"></textarea>` +
    `<div id="wo-ocr-meta" style="min-height:18px;color:#15803d;margin-bottom:10px;"></div>` +
    `<div style="display:flex;justify-content:flex-end;gap:8px;"><button id="wo-ocr-close" type="button">关闭</button><button id="wo-ocr-run" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:4px;">开始离线识别并叠加</button></div>` +
    `</div>`;
  document.body.appendChild(overlay);
  overlay.querySelector("#wo-ocr-close")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-ocr-run")?.addEventListener("click", () => {
    const img = callbacks.captureCurrentPageImage();
    const metaEl = overlay.querySelector<HTMLElement>("#wo-ocr-meta");
    const previewEl = overlay.querySelector<HTMLTextAreaElement>("#wo-ocr-preview");
    if (!img) {
      if (metaEl) metaEl.textContent = "当前页面无可识别像素图像";
      return;
    }
    const ocrResult = recognizeOfflineOcrFromRgba(img);
    if (previewEl) previewEl.value = ocrResult.fullText;
    if (metaEl) metaEl.textContent = `识别完成：共 ${ocrResult.words.length} 行，平均置信度 ${(ocrResult.averageConfidence * 100).toFixed(1)}%`;
    callbacks.onMountOverlayHtml(ocrResult);
  });
  return overlay;
}
