/**
 * 文字组件运行态深水区派发子模块：文档安全、查重、协同鉴权、区域锁定与表单保护
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale } from "../i18n";
import { DeepParityDispatchHost } from "./WriterDeepParityDispatch";
import {
  inspectCommentsAndRevisions,
  inspectHiddenText,
  inspectPersonalInfo
} from "./WriterDocumentInspectorEngine";
import { WriterDuplicateDetectionEngine } from "./WriterDuplicateDetectionEngine";
import { WriterFormFieldProtectionEngine } from "./WriterFormFieldProtectionEngine";
import {
  executeRealCollaborationQrAuth,
  executeRealDotMatrixWatermark,
  executeRealRegionProtection
} from "./WriterProofingAndMacroCommands";

export function dispatchSecurityAndInspectionCommands(host: DeepParityDispatchHost): boolean {
  if (dispatchInspectionAndDuplicate(host)) return true;
  if (dispatchProtectionAndWatermark(host)) return true;
  return false;
}

function dispatchInspectionAndDuplicate(host: DeepParityDispatchHost): boolean {
  const { page, norm } = host;
  const isEn = isEnglishLocale();
  if (norm === "documentinspector") {
    const comments = inspectCommentsAndRevisions(page);
    const hidden = inspectHiddenText(page);
    const personal = inspectPersonalInfo(page);
    const total = comments.itemCount + hidden.itemCount + personal.itemCount;
    showCommandExecutionToast(
      isEn
        ? `Document inspection completed: ${total} potential metadata issues found`
        : `文档敏感元数据检查完成：发现 ${total} 处潜在风险项`
    );
    return true;
  }
  if (norm === "duplicatedetection") {
    const paras = (page.innerText || "").split("\n").filter((lineText) => lineText.trim().length > 0);
    const matches = WriterDuplicateDetectionEngine.detectDuplicates(paras, paras, { threshold: 0.6 });
    showCommandExecutionToast(
      isEn
        ? `Duplicate detection completed: ${matches.length} similar paragraph groups identified`
        : `学术段落重复度检测完成：识别 ${matches.length} 组高相似段落`
    );
    return true;
  }
  return false;
}

function applyFormFieldProtectionAction(page: HTMLElement, isUnprotect: boolean, isEn: boolean, payloadValue?: string): void {
  if (isUnprotect) {
    const outcome = WriterFormFieldProtectionEngine.disableFormProtection(page, payloadValue);
    const msg = isEn ? (outcome.unlocked ? "Structured form protection disabled" : "Incorrect form protection password") : outcome.message;
    showCommandExecutionToast(msg);
    return;
  }
  const state = WriterFormFieldProtectionEngine.enableFormProtection(page, payloadValue);
  showCommandExecutionToast(
    isEn
      ? `Form protection enabled (${state.editableFieldIds.length} editable fields unlocked)`
      : `结构化表单保护已启用（开放 ${state.editableFieldIds.length} 个受控字段输入）`
  );
}

function dispatchProtectionAndWatermark(host: DeepParityDispatchHost): boolean {
  const { page, norm, payloadValue, onCommitMutation } = host;
  const isEn = isEnglishLocale();
  if (norm === "collaborationqrauth") {
    executeRealCollaborationQrAuth(page, onCommitMutation);
    return true;
  }
  if (norm === "regionprotection") {
    executeRealRegionProtection(page, payloadValue, onCommitMutation);
    return true;
  }
  if (norm === "dotmatrixwatermark") {
    executeRealDotMatrixWatermark(page, payloadValue, onCommitMutation);
    return true;
  }
  if (norm === "formfieldprotection" || norm === "formfieldunprotect") {
    applyFormFieldProtectionAction(page, norm === "formfieldunprotect", isEn, payloadValue);
    onCommitMutation();
    return true;
  }
  return false;
}
