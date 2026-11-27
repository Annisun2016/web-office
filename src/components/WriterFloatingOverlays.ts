import {
  checkActiveEditorCommandAllowed,
  isWriterBodyEditLockedByPolicy,
  registerWriterOverlayCleanupHook
} from "../docspace/editorWatermarkAndGuards";
import { t } from "../i18n";
import { showCommandExecutionToast } from "./RibbonPopupMenu";
import { syncRibbonTypographyState } from "./WoEditableComboBox";
import {
  closeOfficialUiFloatingMenus,
  showOfficialUiContextMenu,
  showOfficialUiFloatBar,
  type OfficialUiMenuKey
} from "../engines/UiEntriesContextMenuEngine";
import { openOmathInteractiveEditorModal } from "../engines/WoOmathEquationEngine";
import { suggestEnglishCorrections } from "../engines/WoTcscAndSpellEngine";
import {
  applyInlineCssToSelection,
  inspectActiveTypography,
  peekWriterRange
} from "../engines/WriterSelectionEngine";

interface FormatBrushStyleSnapshot {
  fontFamily: string;
  fontSizePt: number;
  fontWeight: string;
  fontStyle: string;
  textDecoration: string;
  textDecorationStyle?: string;
  textDecorationColor?: string;
  color: string;
  backgroundColor: string;
  isSuperscript: boolean;
  isSubscript: boolean;
  isEmphasis: boolean;
  paraAlign?: string;
  paraMarginLeft?: string;
  paraTextIndent?: string;
  paraLineHeight?: string;
}

let activeFormatBrush: FormatBrushStyleSnapshot | null = null;
let isFormatBrushLocked = false;

export function closeWriterFloatingOverlays(): void {
  closeOfficialUiFloatingMenus();
}

export function clearFormatPainterState(): void {
  activeFormatBrush = null;
  isFormatBrushLocked = false;
  const pageEl = document.getElementById("wo-writer-active-page");
  pageEl?.classList.remove("format-painter-active");
  document
    .querySelectorAll<HTMLElement>("[data-wo-ctrl-id*='FormatPainter']")
    .forEach((btn) => btn.classList.remove("active"));
}

if (typeof registerWriterOverlayCleanupHook === "function") {
  registerWriterOverlayCleanupHook(() => {
    clearFormatPainterState();
    closeWriterFloatingOverlays();
  });
}

function resolveSampleHostElement(pageEl: HTMLElement): HTMLElement {
  const activeRange = peekWriterRange(pageEl);
  const anchorNode = activeRange?.startContainer ?? null;
  if (anchorNode && pageEl.contains(anchorNode)) {
    return anchorNode.nodeType === Node.ELEMENT_NODE
      ? (anchorNode as HTMLElement)
      : anchorNode.parentElement ?? pageEl;
  }
  return pageEl.querySelector<HTMLElement>("p, h1, h2, h3") ?? pageEl;
}

function sampleFormatBrushSnapshot(pageEl: HTMLElement): FormatBrushStyleSnapshot {
  const targetEl = resolveSampleHostElement(pageEl);
  const computed = window.getComputedStyle(targetEl);
  const typo = inspectActiveTypography(pageEl);
  const isBlockLevel = targetEl === pageEl || /^(P|H[1-6]|LI|DIV|TD|TH)$/i.test(targetEl.tagName);
  const inlineBg = isBlockLevel ? "" : computed.backgroundColor;
  const normalizedBg = !inlineBg || inlineBg === "rgba(0, 0, 0, 0)" || inlineBg === "transparent" ? "transparent" : inlineBg;
  const decoLines: string[] = [];
  if (typo.isUnderline) decoLines.push("underline");
  if (typo.isStrike) decoLines.push("line-through");
  const paraHost = targetEl.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, li, blockquote");
  const paraComputed = paraHost ? window.getComputedStyle(paraHost) : null;
  return {
    fontFamily: typo.fontFamily,
    fontSizePt: typo.fontSizePt,
    fontWeight: typo.isBold ? "700" : "400",
    fontStyle: typo.isItalic ? "italic" : "normal",
    textDecoration: decoLines.join(" ") || "none",
    textDecorationStyle: typo.isUnderline ? computed.textDecorationStyle : undefined,
    textDecorationColor: typo.isUnderline ? computed.textDecorationColor : undefined,
    color: computed.color,
    backgroundColor: normalizedBg,
    isSuperscript: Boolean(typo.isSuperscript),
    isSubscript: Boolean(typo.isSubscript),
    isEmphasis: Boolean(typo.isEmphasis),
    paraAlign: paraHost?.style.textAlign || paraComputed?.textAlign,
    paraMarginLeft: paraHost?.style.marginLeft || undefined,
    paraTextIndent: paraHost?.style.textIndent || undefined,
    paraLineHeight: paraHost?.style.lineHeight || undefined
  };
}

export function activateWriterFormatPainter(pageEl: HTMLElement, shouldLock = false): void {
  const brushGate = checkActiveEditorCommandAllowed("writer", "FormatPainter", false);
  if (!brushGate.allowed || isWriterBodyEditLockedByPolicy(false)) {
    clearFormatPainterState();
    if (brushGate.toastMessage) showCommandExecutionToast(brushGate.toastMessage);
    else showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
    return;
  }
  if (activeFormatBrush && !shouldLock) {
    clearFormatPainterState();
    return;
  }
  activeFormatBrush = sampleFormatBrushSnapshot(pageEl);
  isFormatBrushLocked = shouldLock;
  pageEl.classList.add("format-painter-active");
  document.querySelectorAll<HTMLElement>("[data-wo-ctrl-id*='FormatPainter']").forEach((btn) => btn.classList.add("active"));
  showCommandExecutionToast(shouldLock ? t("shell.overlays.formatPainterLocked") : t("shell.overlays.formatPainterSampled"));
}

function buildBrushCssMap(brush: FormatBrushStyleSnapshot): { cssMap: Record<string, string>; stripProps: string[] } {
  const cssMap: Record<string, string> = {
    "font-family": `"${brush.fontFamily}", sans-serif`,
    "font-size": `${brush.fontSizePt}pt`,
    "font-weight": brush.fontWeight,
    "font-style": brush.fontStyle,
    "text-decoration": brush.textDecoration,
    color: brush.color
  };
  const stripProps = Object.keys(cssMap);
  if (brush.textDecorationStyle) cssMap["text-decoration-style"] = brush.textDecorationStyle;
  if (brush.textDecorationColor) cssMap["text-decoration-color"] = brush.textDecorationColor;
  if (brush.backgroundColor !== "transparent") cssMap["background-color"] = brush.backgroundColor;
  else stripProps.push("background-color");
  if (brush.isSuperscript) cssMap["vertical-align"] = "super";
  else if (brush.isSubscript) cssMap["vertical-align"] = "sub";
  else stripProps.push("vertical-align");
  if (brush.isEmphasis) {
    cssMap["text-emphasis-style"] = "filled dot";
    cssMap["-webkit-text-emphasis-style"] = "filled dot";
    cssMap["text-emphasis-position"] = "under right";
  } else {
    stripProps.push("text-emphasis", "text-emphasis-style", "-webkit-text-emphasis", "-webkit-text-emphasis-style");
  }
  return { cssMap, stripProps };
}

function expandCollapsedRangeToWordOrBlock(pageEl: HTMLElement, sel: Selection, rng: Range): HTMLElement | null {
  const anchorEl = rng.startContainer.nodeType === Node.ELEMENT_NODE
    ? (rng.startContainer as HTMLElement)
    : rng.startContainer.parentElement;
  const blockEl = anchorEl?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, li, blockquote") ?? null;
  if (rng.startContainer.nodeType === Node.TEXT_NODE) {
    const txt = rng.startContainer.nodeValue ?? "";
    let wStart = rng.startOffset;
    let wEnd = rng.startOffset;
    while (wStart > 0 && !/\s/.test(txt[wStart - 1])) wStart -= 1;
    while (wEnd < txt.length && !/\s/.test(txt[wEnd])) wEnd += 1;
    if (wEnd > wStart) {
      const wordRange = document.createRange();
      wordRange.setStart(rng.startContainer, wStart);
      wordRange.setEnd(rng.startContainer, wEnd);
      sel.removeAllRanges();
      sel.addRange(wordRange);
    }
  } else if (blockEl && pageEl.contains(blockEl)) {
    const blkRange = document.createRange();
    blkRange.selectNodeContents(blockEl);
    sel.removeAllRanges();
    sel.addRange(blkRange);
  }
  return blockEl;
}

function tryApplyActiveFormatBrush(
  pageEl: HTMLElement,
  onMutated: () => void
): boolean {
  if (!activeFormatBrush) return false;
  const brushGate = checkActiveEditorCommandAllowed("writer", "FormatPainter", false);
  if (!brushGate.allowed || isWriterBodyEditLockedByPolicy(false)) {
    clearFormatPainterState();
    if (brushGate.toastMessage) showCommandExecutionToast(brushGate.toastMessage);
    return false;
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const rawRange = sel.getRangeAt(0);
  if (!pageEl.contains(rawRange.startContainer)) return false;
  const clickedBlock = rawRange.collapsed ? expandCollapsedRangeToWordOrBlock(pageEl, sel, rawRange) : null;
  if (clickedBlock) {
    if (activeFormatBrush.paraAlign) clickedBlock.style.textAlign = activeFormatBrush.paraAlign;
    if (activeFormatBrush.paraMarginLeft !== undefined) clickedBlock.style.marginLeft = activeFormatBrush.paraMarginLeft;
    if (activeFormatBrush.paraTextIndent !== undefined) clickedBlock.style.textIndent = activeFormatBrush.paraTextIndent;
    if (activeFormatBrush.paraLineHeight !== undefined) clickedBlock.style.lineHeight = activeFormatBrush.paraLineHeight;
  }
  if (!sel.getRangeAt(0).collapsed) {
    const { cssMap, stripProps } = buildBrushCssMap(activeFormatBrush);
    applyInlineCssToSelection(pageEl, cssMap, stripProps);
  }
  syncRibbonTypographyState(inspectActiveTypography(pageEl));
  onMutated();
  if (!isFormatBrushLocked) clearFormatPainterState();
  return true;
}

/**
 * 页面视图：拖选结束时若格式刷已取样，按编辑器中当前 DOM 选区涂抹 (页面视图会先把选区写入编辑器)。
 * 返回 true 表示已涂抹。
 */
export function applyWriterFormatPainterIfActive(pageEl: HTMLElement, onMutated: () => void): boolean {
  return tryApplyActiveFormatBrush(pageEl, onMutated);
}

export function isWriterFormatPainterActive(): boolean {
  return activeFormatBrush !== null;
}

function resolveWriterUiMenuKey(targetNode: HTMLElement | null): OfficialUiMenuKey {
  if (!targetNode) return "wo_text";
  if (targetNode.closest("img, [data-wo-shape], svg")) return "wo_picture";
  if (targetNode.closest("td, th, table")) return "wo_table_cells";
  return "wo_text";
}

function buildContextExtraItems(
  targetNode: HTMLElement | null
): {
  misspelledSpan: HTMLElement | null;
  equationSpan: HTMLElement | null;
  extras: Array<{ cmdId: string; label: string; badge?: string }>;
} {
  const misspelledSpan = targetNode?.closest<HTMLElement>("span.wo-en-misspelled") ?? null;
  const equationSpan = targetNode?.closest<HTMLElement>("[data-wo-equation='1']") ?? null;
  const extras: Array<{ cmdId: string; label: string; badge?: string }> = [];
  if (targetNode?.closest("[data-wo-shape], [data-wo-textbox]")) {
    extras.push({ cmdId: "FormatObject", label: t("shell.overlays.formatObjectItem") }, { cmdId: "AddText", label: t("shell.overlays.editTextItem") });
  }
  if (targetNode?.closest("a[href]")) {
    extras.push({ cmdId: "m_rbHyperlink", label: t("shell.overlays.editHyperlinkItem") }, { cmdId: "RemoveHyperlink", label: t("shell.overlays.removeHyperlinkItem") });
  }
  if (targetNode?.closest("[data-wo-comment]")) {
    extras.push({ cmdId: "InsertComment", label: t("shell.overlays.editCommentItem") }, { cmdId: "DeleteComment", label: t("shell.overlays.deleteCommentItem") });
  }
  if (targetNode?.closest("[data-wo-footnote-ref], [data-wo-endnote-ref]")) {
    extras.push({ cmdId: "FootAndEndNote", label: t("shell.overlays.footnoteOptionsItem") });
  }

  if (misspelledSpan) {
    const rawWord = misspelledSpan.dataset.misspelled ?? misspelledSpan.textContent ?? "";
    for (const cand of suggestEnglishCorrections(rawWord)) {
      extras.push({
        cmdId: `SpellFix:${cand}`,
        label: t("shell.overlays.spellFixItem", { word: cand }),
        badge: "en_US.dic"
      });
    }
  }
  if (equationSpan) {
    extras.push({ cmdId: "EditOmathEquation", label: t("shell.overlays.editEquationItem"), badge: "omath" });
    extras.push({ cmdId: "EquationTransfer", label: t("shell.overlays.toggleEquationFormat"), badge: "" });
  }
  extras.push({
    cmdId: "SwitchSimplifiedAndTraditionalChinese",
    label: t("shell.overlays.tcscItem"),
    badge: t("shell.overlays.tcscBadge")
  });
  return { misspelledSpan, equationSpan, extras };
}

function isDirectBodyMutatingContextCmd(normCmd: string): boolean {
  return (
    normCmd.startsWith("spellfix:") ||
    normCmd === "editomathequation" ||
    normCmd === "equationtransfer" ||
    normCmd === "switchsimplifiedandtraditionalchinese" ||
    normCmd === "formatpainter" ||
    normCmd === "formatpainterpopup"
  );
}

export function handleWriterContextCommand(
  cmdId: string,
  label: string,
  misspelledSpan: HTMLElement | null,
  equationSpan: HTMLElement | null,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onContentMutated: () => void
): void {
  const normCmd = cmdId.toLowerCase();
  const isPureCopy = normCmd === "copy" || normCmd === "rcopy";
  const cmdGate = checkActiveEditorCommandAllowed("writer", cmdId, isPureCopy);
  if (!cmdGate.allowed || (isDirectBodyMutatingContextCmd(normCmd) && isWriterBodyEditLockedByPolicy(false))) {
    showCommandExecutionToast(cmdGate.toastMessage || t("docspace.editor.readOnlyBadge"));
    return;
  }
  if (cmdId.startsWith("SpellFix:") && misspelledSpan) {
    const replacement = cmdId.slice("SpellFix:".length);
    misspelledSpan.replaceWith(document.createTextNode(replacement));
    onContentMutated();
    showCommandExecutionToast(t("shell.overlays.spellFixedToast", { word: replacement }));
    return;
  }
  if (cmdId === "EditOmathEquation" && equationSpan) {
    openOmathInteractiveEditorModal(equationSpan, () => onContentMutated());
    return;
  }
  onTriggerCmd(cmdId, undefined, label);
}

export function handleWriterMouseUpFloatBar(
  pageEl: HTMLElement,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onContentMutated: () => void
): void {
  if (tryApplyActiveFormatBrush(pageEl, onContentMutated)) return;
  if (isWriterBodyEditLockedByPolicy(false) || !checkActiveEditorCommandAllowed("writer", "Bold", false).allowed) {
    closeWriterFloatingOverlays();
    return;
  }
  if (pageEl.classList.contains("wo-typo-source")) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.getRangeAt(0).collapsed) {
    closeWriterFloatingOverlays();
    return;
  }
  const range = sel.getRangeAt(0);
  if (pageEl.contains(range.commonAncestorContainer)) {
    const snap = inspectActiveTypography(pageEl);
    showOfficialUiFloatBar(range.getBoundingClientRect(), snap.fontSizeDisplay, (cmd, val, lbl) => {
      if (cmd === "FormatPainterPopup") {
        activateWriterFormatPainter(pageEl, false);
        return;
      }
      const itemGate = checkActiveEditorCommandAllowed("writer", cmd, false);
      if (!itemGate.allowed || isWriterBodyEditLockedByPolicy(false)) {
        showCommandExecutionToast(itemGate.toastMessage || t("docspace.editor.readOnlyBadge"));
        return;
      }
      onTriggerCmd(cmd, val, lbl);
    });
  }
}

export function bindWriterInteractiveOverlays(
  pageEl: HTMLElement,
  onTriggerCmd: (cmdId: string, payload?: string, label?: string) => void,
  onContentMutated: () => void
): void {
  pageEl.addEventListener("mouseup", () => {
    window.setTimeout(() => handleWriterMouseUpFloatBar(pageEl, onTriggerCmd, onContentMutated), 15);
  });

  pageEl.addEventListener("dblclick", (dblEv) => {
    const eqNode = (dblEv.target as HTMLElement | null)?.closest<HTMLElement>("[data-wo-equation='1']");
    if (eqNode && pageEl.contains(eqNode)) {
      dblEv.preventDefault();
      const eqGate = checkActiveEditorCommandAllowed("writer", "EditOmathEquation", false);
      if (!eqGate.allowed || isWriterBodyEditLockedByPolicy(false)) {
        showCommandExecutionToast(eqGate.toastMessage || t("docspace.editor.readOnlyBadge"));
        return;
      }
      openOmathInteractiveEditorModal(eqNode, () => onContentMutated());
    }
  });

  pageEl.addEventListener("contextmenu", (ctxEv) => {
    ctxEv.preventDefault();
    const targetNode = ctxEv.target as HTMLElement | null;
    const menuKey = resolveWriterUiMenuKey(targetNode);
    const { misspelledSpan, equationSpan, extras } = buildContextExtraItems(targetNode);
    showOfficialUiContextMenu(
      menuKey,
      ctxEv.clientX,
      ctxEv.clientY,
      (cmdId, lbl) =>
        handleWriterContextCommand(cmdId, lbl, misspelledSpan, equationSpan, onTriggerCmd, onContentMutated),
      extras
    );
  });

  pageEl.addEventListener("keydown", (keyEv) => {
    if (keyEv.key === "Escape") {
      clearFormatPainterState();
      closeWriterFloatingOverlays();
    }
  });
}
