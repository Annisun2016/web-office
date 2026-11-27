/**
 * AI 合同审查 (B 类功能，docs/08 第 8.4 节)：
 * 将全文内容发送给用户配置的模型进行条款风险、权利义务与缺失要素审查，
 * 审查报告在右侧面板展示，不直接改动文档正文。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { confirmAsyncModal } from "../engines/AsyncModalDialog";
import { t } from "../i18n";
import { isEmbeddedAiAllowedInCurrentSession } from "./ModelBackedControls";
import { ModelGatewayError, chatCompletion, getModelStatus, type ChatMessage } from "./ModelGateway";
import { allParagraphs } from "./SelectWithModel";

const MAX_PARAGRAPHS = 200;
const PANEL_ID = "wo-ai-proofread-panel";

export type FindingSeverity = "高" | "中" | "低";

export interface ContractFinding {
  severity: FindingSeverity;
  clause: string;
  risk: string;
  suggestion: string;
}

export interface ContractReviewReport {
  summary: string;
  findings: ContractFinding[];
}

function normalizeFindingSeverity(rawSeverity: string): FindingSeverity | null {
  const lowered = rawSeverity.trim().toLowerCase();
  if (rawSeverity === "高" || lowered === "high") return "高";
  if (rawSeverity === "中" || lowered === "medium") return "中";
  if (rawSeverity === "低" || lowered === "low") return "低";
  return null;
}

/** 解析并严格校验模型返回的合同审查报告 JSON。 */
export function parseContractReviewResult(rawText: string): ContractReviewReport {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsedData: unknown;
  try {
    parsedData = JSON.parse(cleaned);
  } catch {
    throw new ModelGatewayError("format", t("ai.contract.errNotJson"));
  }
  if (!parsedData || typeof parsedData !== "object") {
    throw new ModelGatewayError("format", t("ai.contract.errInvalidStructure"));
  }
  const rec = parsedData as { summary?: unknown; findings?: unknown };
  const summaryText = typeof rec.summary === "string" ? rec.summary.trim() : "";
  if (!summaryText || !Array.isArray(rec.findings)) {
    throw new ModelGatewayError("format", t("ai.contract.errMissingSummary"));
  }
  const findings: ContractFinding[] = [];
  for (const item of rec.findings) {
    if (!item || typeof item !== "object") {
      throw new ModelGatewayError("format", t("ai.contract.errInvalidFinding"));
    }
    const entry = item as { severity?: unknown; clause?: unknown; risk?: unknown; suggestion?: unknown };
    const normalizedSev = typeof entry.severity === "string" ? normalizeFindingSeverity(entry.severity.trim()) : null;
    const riskText = typeof entry.risk === "string" ? entry.risk.trim() : "";
    if (!normalizedSev || !riskText) {
      throw new ModelGatewayError("format", t("ai.contract.errInvalidSeverity"));
    }
    findings.push({
      severity: normalizedSev,
      clause: typeof entry.clause === "string" ? entry.clause.trim() : "",
      risk: riskText,
      suggestion: typeof entry.suggestion === "string" ? entry.suggestion.trim() : ""
    });
  }
  return { summary: summaryText, findings };
}

function describeReviewError(err: unknown): string {
  if (err instanceof ModelGatewayError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function severityBadgeColor(severity: FindingSeverity): string {
  if (severity === "高") return "#dc2626";
  if (severity === "中") return "#d97706";
  return "#2563eb";
}

function severityBadgeLabel(severity: FindingSeverity): string {
  if (severity === "高") return t("ai.contract.severityHigh");
  if (severity === "中") return t("ai.contract.severityMedium");
  return t("ai.contract.severityLow");
}

function buildFindingCardElement(finding: ContractFinding, indexNum: number): HTMLElement {
  const card = document.createElement("div");
  card.style.cssText = "border-top:1px solid #e5e7eb;padding:8px 0;font-size:12.5px;";
  const headLine = document.createElement("div");
  headLine.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:4px;font-weight:600;";
  const badge = document.createElement("span");
  badge.textContent = severityBadgeLabel(finding.severity);
  badge.style.cssText = `padding:1px 6px;border-radius:4px;color:#fff;font-size:11px;background:${severityBadgeColor(finding.severity)};`;
  const clauseSpan = document.createElement("span");
  clauseSpan.textContent = finding.clause || t("ai.contract.defaultClause", { index: indexNum + 1 });
  headLine.append(badge, clauseSpan);

  const riskRow = document.createElement("div");
  riskRow.style.cssText = "color:var(--text-primary, #1f2329);margin-bottom:3px;white-space:pre-wrap;";
  riskRow.textContent = t("ai.contract.riskLabel", { risk: finding.risk });
  card.append(headLine, riskRow);

  if (finding.suggestion) {
    const sugRow = document.createElement("div");
    sugRow.style.cssText = "color:var(--text-secondary, #475569);white-space:pre-wrap;";
    sugRow.textContent = t("ai.contract.suggestionLabel", { suggestion: finding.suggestion });
    card.appendChild(sugRow);
  }
  return card;
}

function showContractReviewPanel(report: ContractReviewReport): void {
  document.getElementById(PANEL_ID)?.remove();
  const panel = document.createElement("div");
  panel.id = PANEL_ID;
  panel.style.cssText =
    "position:fixed;right:16px;top:96px;width:420px;max-height:74vh;overflow:auto;z-index:10000;" +
    "background:var(--surface-bg, #ffffff);border:1px solid var(--border-color, #cbd5e1);border-radius:6px;box-shadow:0 8px 24px rgba(15,23,42,.18);" +
    "font:13px/1.5 system-ui,sans-serif;color:var(--text-primary, #1f2329);padding:12px;";

  const headerBar = document.createElement("div");
  headerBar.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600;";
  const titleSpan = Object.assign(document.createElement("span"), {
    textContent: t("ai.contract.panelTitle", { count: report.findings.length })
  });
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    textContent: t("ai.common.close")
  });
  closeBtn.addEventListener("click", () => panel.remove());
  headerBar.append(titleSpan, closeBtn);

  const summaryBox = document.createElement("div");
  summaryBox.style.cssText =
    "padding:8px 10px;background:var(--surface-subtle, #f8fafc);border-radius:4px;margin-bottom:8px;white-space:pre-wrap;";
  summaryBox.textContent = report.summary;
  panel.append(headerBar, summaryBox);

  report.findings.forEach((finding, i) => {
    panel.appendChild(buildFindingCardElement(finding, i));
  });
  document.body.appendChild(panel);
}

async function confirmReviewModelSubmission(paragraphCount: number): Promise<boolean> {
  let statusInfo;
  try {
    statusInfo = await getModelStatus();
  } catch (err) {
    showCommandExecutionToast(t("ai.contract.failedToast", { error: describeReviewError(err) }));
    return false;
  }
  if (!statusInfo.configured) {
    showCommandExecutionToast(t("ai.common.notConfiguredToast"));
    return false;
  }
  const hasConsent = await confirmAsyncModal(
    t("ai.contract.confirmSend", {
      count: paragraphCount,
      baseUrl: statusInfo.baseUrl,
      model: statusInfo.model
    })
  );
  if (!hasConsent) {
    showCommandExecutionToast(t("ai.contract.cancelledToast"));
    return false;
  }
  return true;
}

/** 入口：检查模型状态、确认发送全文段落、展示侧边合同审查报告面板。 */
export async function runAiContractReview(article: HTMLElement): Promise<void> {
  if (!isEmbeddedAiAllowedInCurrentSession()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  const paragraphs = allParagraphs(article);
  if (paragraphs.length === 0) {
    showCommandExecutionToast(t("ai.contract.noTextToast"));
    return;
  }
  if (paragraphs.length > MAX_PARAGRAPHS) {
    showCommandExecutionToast(t("ai.contract.tooManyParagraphsToast", { max: MAX_PARAGRAPHS }));
    return;
  }
  if (!(await confirmReviewModelSubmission(paragraphs.length))) return;
  const numberedText = paragraphs
    .map((paraEl, i) => t("ai.contract.numberedParagraphLine", { index: i + 1, text: (paraEl.textContent ?? "").trim() }))
    .join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: t("ai.contract.systemPrompt") },
    { role: "user", content: numberedText }
  ];
  showCommandExecutionToast(t("ai.contract.reviewingToast"));
  let report: ContractReviewReport;
  try {
    report = parseContractReviewResult(await chatCompletion(messages));
  } catch (err) {
    showCommandExecutionToast(t("ai.contract.failedToast", { error: describeReviewError(err) }));
    return;
  }
  showContractReviewPanel(report);
}
