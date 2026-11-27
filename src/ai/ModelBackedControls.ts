/**
 * 已实现的 B 类 (用户自配模型) 控件与企业门户 AI 治理策略联动守卫。
 * 功能区的 AI 标签过滤会隐藏普通 AI 项，这里列出的例外在允许 AI 的会话中显示出来；
 * 当处于云端协作会话且门户禁用 AI 或为匿名/受限访客时，统一隐藏并拦截。
 */
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { TOKEN_STORAGE_KEY } from "../docspace/apiClient";
import { hasActiveDocSpaceEditorSession } from "../docspace/editorMainWiring";
import {
  getActiveEditorGranularRole,
  isActiveEditorReadOnly
} from "../docspace/editorWatermarkAndGuards";
import { getCachedPortalGovernanceFlags } from "../docspace/portalGovernanceViews";
import { t } from "../i18n";

export {
  MODEL_BACKED_CTRL_IDS,
  MODEL_BACKED_CTRL_SUFFIX_PATTERN,
  MODEL_BACKED_SUBITEM_SUFFIX_PATTERN,
  isEmbeddedAiCommandId,
  isModelBackedControlId,
  isModelBackedSubItemId,
  isMutatingEmbeddedAiCommandId
} from "./ModelBackedControlIds";

export interface AiEditorWriteHooks {
  canMutate?: () => boolean;
  beforeWrite?: () => void;
  afterWrite?: () => void;
}

let activeAiWriteHooks: AiEditorWriteHooks | null = null;
let guestSessionRestrictionOverride: boolean | null = null;

export function setEmbeddedAiGuestSessionOverride(restricted: boolean | null): void {
  guestSessionRestrictionOverride = restricted;
}

export function registerAiEditorWriteHooks(hooks: AiEditorWriteHooks | null): void {
  activeAiWriteHooks = hooks;
}

function hasStoredPortalAccessToken(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return Boolean((localStorage.getItem(TOKEN_STORAGE_KEY) ?? "").trim());
  } catch (errObj: unknown) {
    void errObj;
    return false;
  }
}

function isAnonymousOrGuestCloudVisitor(): boolean {
  if (guestSessionRestrictionOverride !== null) {
    return guestSessionRestrictionOverride;
  }
  if (typeof document !== "undefined") {
    if (document.documentElement?.dataset?.woGuestSession === "1") {
      return true;
    }
    const inlineBar = document.querySelector?.(".ds-editor-inline-bar");
    if (inlineBar && !inlineBar.querySelector?.('[data-action="editor-ask-ai"]')) {
      return true;
    }
  }
  if (typeof window !== "undefined" && window.location?.search) {
    const params = new URLSearchParams(window.location.search);
    if ((params.has("linkToken") || params.has("shareToken")) && !hasStoredPortalAccessToken()) {
      return true;
    }
  }
  return false;
}

export function isEmbeddedAiAllowedInCurrentSession(): boolean {
  if (!hasActiveDocSpaceEditorSession()) {
    return true;
  }
  if (getCachedPortalGovernanceFlags().aiServicesEnabled === false) {
    return false;
  }
  if (isAnonymousOrGuestCloudVisitor()) {
    return false;
  }
  return true;
}

export function canMutateDocumentWithEmbeddedAi(): boolean {
  if (!isEmbeddedAiAllowedInCurrentSession()) {
    return false;
  }
  if (isActiveEditorReadOnly() || getActiveEditorGranularRole() !== "full_edit") {
    return false;
  }
  if (activeAiWriteHooks?.canMutate && !activeAiWriteHooks.canMutate()) {
    return false;
  }
  return true;
}

export function guardAndPrepareAiDomWrite(): boolean {
  if (!isEmbeddedAiAllowedInCurrentSession()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  if (!canMutateDocumentWithEmbeddedAi()) {
    showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return false;
  }
  activeAiWriteHooks?.beforeWrite?.();
  return true;
}

export function notifyAfterAiDomWrite(): void {
  activeAiWriteHooks?.afterWrite?.();
}
