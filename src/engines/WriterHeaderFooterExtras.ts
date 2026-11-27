/**
 * 页眉和页脚工具扩展命令：自动图文集页码模板、删除页眉/页脚、首页不同、奇偶页不同、
 * 页眉页脚切换/前后项、同前节、页眉上边距/页脚下边距与选项对话框、插入对齐制表位。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  deleteHeaderOrFooterZone,
  getHeaderFooterSnapshot,
  resolveSectionHeaderFooterText,
  setHeaderFooterSeekMode,
  setHeaderFooterText,
  toggleSectionLinkToPrevious,
  updateHeaderFooterOptions,
  type HeaderFooterVariant
} from "./WriterPaginationAndRuler";
import type { HeaderFooterZone, WriterTypoPageView } from "./WriterTypoPageView";

const TWIPS_PER_CM = 567;

function findActiveHfControlElement(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const rawActive = document.activeElement as HTMLElement | null;
  const focusedEl =
    typeof HTMLElement !== "undefined"
      ? rawActive instanceof HTMLElement
        ? rawActive
        : null
      : rawActive && rawActive.classList
        ? rawActive
        : null;
  if (focusedEl && (focusedEl.classList.contains("wo-typo-hf-field") || focusedEl.classList.contains("wo-hf-band"))) {
    return focusedEl;
  }
  return (
    document.querySelector<HTMLElement>(".wo-typo-hf-field:focus, .wo-hf-band:focus") ??
    document.querySelector<HTMLElement>(".wo-typo-hf-field") ??
    document.querySelector<HTMLElement>(".wo-hf-band.seek-active")
  );
}

function resolveActiveHfZone(): HeaderFooterZone {
  const ctrl = findActiveHfControlElement();
  const rawZone = ctrl?.dataset.zone ?? ctrl?.dataset.woHfZone;
  if (rawZone === "footer") return "footer";
  if (rawZone === "header") return "header";
  if (typeof document !== "undefined" && document.activeElement?.id === "wo-seek-footer-band") return "footer";
  return "header";
}

function syncPageViewHfInputField(
  zone: HeaderFooterZone,
  nextValue: string,
  sectionIdx?: number,
  variant?: HeaderFooterVariant
): void {
  if (typeof document === "undefined") return;
  const field = document.querySelector<HTMLInputElement>(`.wo-typo-hf-field[data-zone="${zone}"]`);
  if (field) field.value = nextValue;
  const bands = document.querySelectorAll<HTMLElement>(`.wo-hf-band[data-wo-hf-zone="${zone}"]`);
  bands.forEach((band) => {
    const bandSec = Number.parseInt(band.dataset.sectionIndex ?? "0", 10) || 0;
    const rawVar = band.dataset.hfVariant;
    const bandVar: HeaderFooterVariant = rawVar === "first" || rawVar === "even" ? rawVar : "default";
    if ((sectionIdx === undefined || bandSec === sectionIdx) && (variant === undefined || bandVar === variant)) {
      band.textContent = nextValue;
    }
  });
}

function resolveActiveHfSectionIndex(pageEl?: HTMLElement): number {
  const activeCtrl = findActiveHfControlElement();
  if (activeCtrl?.dataset.sectionIndex !== undefined) {
    return Number.parseInt(activeCtrl.dataset.sectionIndex, 10) || 0;
  }
  return pageEl ? pageEl.querySelectorAll("[data-wo-section-break]").length : 0;
}

function resolveActiveHfVariantFromDom(): HeaderFooterVariant {
  const activeCtrl = findActiveHfControlElement();
  const rawVar = activeCtrl?.dataset.hfVariant;
  return rawVar === "first" || rawVar === "even" ? rawVar : "default";
}

function insertAutoTextPageToken(tokenTemplate: string): void {
  const zone = resolveActiveHfZone();
  const secIdx = resolveActiveHfSectionIndex();
  const variant = resolveActiveHfVariantFromDom();
  const current = resolveSectionHeaderFooterText(zone, secIdx, variant);
  const nextVal = current.trim() ? `${current.trim()} · ${tokenTemplate}` : tokenTemplate;
  setHeaderFooterText(zone, nextVal, variant, secIdx);
  syncPageViewHfInputField(zone, nextVal, secIdx, variant);
}

function buildOptionsNumberRow(labelText: string, name: string, initialCm: number, onEdit: (cm: number) => void): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:8px;";
  const input = Object.assign(document.createElement("input"), {
    type: "number",
    name,
    step: "0.1",
    min: "0.3",
    max: "5.0",
    value: initialCm.toFixed(2)
  });
  input.style.cssText = "width:90px;height:24px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 4px;";
  input.addEventListener("input", () => onEdit(Number(input.value) || 0));
  row.append(document.createTextNode(labelText), input);
  return row;
}

function buildOptionsCheckRow(labelText: string, name: string, initial: boolean, onToggle: (checked: boolean) => void): HTMLLabelElement {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:6px;cursor:pointer;";
  const chk = Object.assign(document.createElement("input"), { type: "checkbox", name, checked: initial });
  chk.addEventListener("change", () => onToggle(chk.checked));
  row.append(chk, document.createTextNode(labelText));
  return row;
}

export function openHeaderFooterOptionsDialog(focusField: "header" | "footer" | null, onCommitted: () => void): void {
  const snap = getHeaderFooterSnapshot();
  let headerCm = Math.round((snap.headerDistanceTw / TWIPS_PER_CM) * 100) / 100;
  let footerCm = Math.round((snap.footerDistanceTw / TWIPS_PER_CM) * 100) / 100;
  let showRule = snap.hasHeaderBottomRule;
  let firstDiff = snap.isFirstPageDifferent;
  let oddEvenDiff = snap.isOddEvenDifferent;
  const body = document.createElement("div");
  body.dataset.objectName = "HeaderFooterOptionsDlg";
  const hdrRow = buildOptionsNumberRow(t("writer.headerFooterTools.headerDistanceLabel"), "headerDistanceCm", headerCm, (cmVal) => { headerCm = cmVal; });
  const ftrRow = buildOptionsNumberRow(t("writer.headerFooterTools.footerDistanceLabel"), "footerDistanceCm", footerCm, (cmVal) => { footerCm = cmVal; });
  body.append(
    hdrRow,
    ftrRow,
    buildOptionsCheckRow(t("writer.headerFooterTools.showHeaderRuleLabel"), "showHeaderRule", showRule, (checkedVal) => { showRule = checkedVal; }),
    buildOptionsCheckRow(t("writer.headerFooterTools.firstPageDiffLabel"), "firstPageDiff", firstDiff, (checkedVal) => { firstDiff = checkedVal; }),
    buildOptionsCheckRow(t("writer.headerFooterTools.oddEvenDiffLabel"), "oddEvenDiff", oddEvenDiff, (checkedVal) => { oddEvenDiff = checkedVal; })
  );
  openWriterFormDialog({
    title: t("writer.headerFooterTools.optionsTitle"),
    dialogId: "wo-hf-options-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      updateHeaderFooterOptions({
        headerDistanceTw: Math.round(Math.max(0.3, Math.min(5, headerCm)) * TWIPS_PER_CM),
        footerDistanceTw: Math.round(Math.max(0.3, Math.min(5, footerCm)) * TWIPS_PER_CM),
        hasHeaderBottomRule: showRule,
        isFirstPageDifferent: firstDiff,
        isOddEvenDifferent: oddEvenDiff
      });
      onCommitted();
      showCommandExecutionToast(t("writer.headerFooterTools.optionsAppliedToast"));
      return true;
    }
  });
  if (focusField === "header") hdrRow.querySelector("input")?.focus();
  if (focusField === "footer") ftrRow.querySelector("input")?.focus();
}

function buildPTabRadioGroup<T extends string>(
  name: string,
  layoutCss: string,
  items: ReadonlyArray<readonly [T, string]>,
  initial: T,
  onPick: (val: T) => void
): HTMLElement {
  const group = document.createElement("div");
  group.style.cssText = layoutCss;
  for (const [val, key] of items) {
    const lbl = document.createElement("label");
    const radioInput = Object.assign(document.createElement("input"), { type: "radio", name, checked: val === initial });
    radioInput.addEventListener("change", () => { if (radioInput.checked) onPick(val); });
    lbl.append(radioInput, " ", t(key));
    group.appendChild(lbl);
  }
  return group;
}

function commitPTabInsertion(
  align: "left" | "center" | "right",
  leader: "none" | "dots" | "hyphens" | "line",
  onCommitted: () => void
): boolean {
  const zone = resolveActiveHfZone();
  const secIdx = resolveActiveHfSectionIndex();
  const variant = resolveActiveHfVariantFromDom();
  const base = resolveSectionHeaderFooterText(zone, secIdx, variant);
  const fill = leader === "dots" ? " …… " : leader === "hyphens" ? " ---- " : leader === "line" ? " ____ " : "\u2003\u2003";
  const next = align === "left" ? `${fill}${base}` : `${base}${fill}`;
  setHeaderFooterText(zone, next, variant, secIdx);
  syncPageViewHfInputField(zone, next, secIdx, variant);
  onCommitted();
  showCommandExecutionToast(t("writer.headerFooterTools.ptabInsertedToast"));
  return true;
}

export function openAlignmentPTabDialog(onCommitted: () => void): void {
  let align: "left" | "center" | "right" = "right";
  let leader: "none" | "dots" | "hyphens" | "line" = "none";
  const body = document.createElement("div");
  body.dataset.objectName = "PTabDlg";
  body.style.cssText = "font-size:12px;display:flex;flex-direction:column;gap:8px;";
  const posGroup = buildPTabRadioGroup(
    "ptabPos",
    "display:flex;gap:12px;",
    [["left", "writer.headerFooterTools.ptabLeft"], ["center", "writer.headerFooterTools.ptabCenter"], ["right", "writer.headerFooterTools.ptabRight"]],
    align,
    (pickedPos) => { align = pickedPos; }
  );
  const ldrGroup = buildPTabRadioGroup(
    "ptabLdr",
    "display:grid;grid-template-columns:1fr 1fr;gap:6px;",
    [["none", "writer.headerFooterTools.ptabLeaderNone"], ["dots", "writer.headerFooterTools.ptabLeaderDots"], ["hyphens", "writer.headerFooterTools.ptabLeaderHyphens"], ["line", "writer.headerFooterTools.ptabLeaderLine"]],
    leader,
    (pickedLdr) => { leader = pickedLdr; }
  );
  body.append(
    Object.assign(document.createElement("strong"), { textContent: t("writer.headerFooterTools.ptabPositionGroup") }),
    posGroup,
    Object.assign(document.createElement("strong"), { textContent: t("writer.headerFooterTools.ptabLeaderGroup") }),
    ldrGroup
  );
  openWriterFormDialog({
    title: t("writer.headerFooterTools.ptabTitle"),
    dialogId: "wo-ptab-dialog",
    body,
    widthPx: 340,
    onConfirm: () => commitPTabInsertion(align, leader, onCommitted)
  });
}

function switchActiveHfZone(
  pageEl: HTMLElement,
  pageView: WriterTypoPageView | null,
  singlePageHeightPx: number,
  onContextSwitch: (isActive: boolean) => void
): void {
  const curZone = resolveActiveHfZone();
  const nextZone: HeaderFooterZone = curZone === "header" ? "footer" : "header";
  if (pageView) {
    pageView.editHeaderFooter(nextZone);
  } else {
    setHeaderFooterSeekMode(pageEl, true, singlePageHeightPx, onContextSwitch);
    document.getElementById(nextZone === "footer" ? "wo-seek-footer-band" : "wo-seek-header-band")?.focus();
  }
  const zoneLabel = t(nextZone === "header" ? "writer.headerFooterTools.zoneHeader" : "writer.headerFooterTools.zoneFooter");
  showCommandExecutionToast(t("writer.headerFooterTools.switchedZoneToast", { zone: zoneLabel }));
}

function handleHfToggleAndLinkCommands(pageEl: HTMLElement, normCmd: string): boolean {
  const snap = getHeaderFooterSnapshot();
  if (normCmd === "firstpageisdifferent") {
    const next = !snap.isFirstPageDifferent;
    updateHeaderFooterOptions({ isFirstPageDifferent: next });
    showCommandExecutionToast(t(next ? "writer.headerFooterTools.firstPageDiffOn" : "writer.headerFooterTools.firstPageDiffOff"));
    return true;
  }
  if (normCmd === "pagediffoddeven") {
    const next = !snap.isOddEvenDifferent;
    updateHeaderFooterOptions({ isOddEvenDifferent: next });
    showCommandExecutionToast(t(next ? "writer.headerFooterTools.oddEvenDiffOn" : "writer.headerFooterTools.oddEvenDiffOff"));
    return true;
  }
  if (normCmd === "linktopreviousheader" || normCmd === "headerlinktoprevious" || normCmd === "footerlinktoprevious") {
    const zone: HeaderFooterZone = normCmd.includes("footer") ? "footer" : resolveActiveHfZone();
    const targetSec = Math.max(1, resolveActiveHfSectionIndex(pageEl));
    const isNowLinked = toggleSectionLinkToPrevious(zone, targetSec);
    pageEl.dataset.woHfLinkPrev = isNowLinked ? "1" : "0";
    showCommandExecutionToast(t(isNowLinked ? "writer.headerFooterTools.linkToPrevOn" : "writer.headerFooterTools.linkToPrevOff"));
    return true;
  }
  if (normCmd === "headerbottomborder" || normCmd === "headerlinecolorinheaderfootertab") {
    const next = !snap.hasHeaderBottomRule;
    updateHeaderFooterOptions({ hasHeaderBottomRule: next });
    showCommandExecutionToast(t(next ? "writer.headerFooterTools.headerRuleOn" : "writer.headerFooterTools.headerRuleOff"));
    return true;
  }
  if (normCmd === "deleteheaderbottomborder") {
    updateHeaderFooterOptions({ hasHeaderBottomRule: false });
    showCommandExecutionToast(t("writer.headerFooterTools.headerRuleOff"));
    return true;
  }
  return false;
}

function handleHfAutoTextAndDelete(normCmd: string): boolean {
  if (normCmd === "pagenumerofonheaderandfooter") {
    insertAutoTextPageToken(t("writer.headerFooterTools.pageXTemplate"));
    return true;
  }
  if (normCmd === "pagecountonheaderandfooter") {
    insertAutoTextPageToken(t("writer.headerFooterTools.totalYTemplate"));
    return true;
  }
  if (normCmd === "pageofcountonheaderandfooter") {
    insertAutoTextPageToken(t("writer.headerFooterTools.pageXOfYTemplate"));
    return true;
  }
  if (normCmd === "pagenumberonheaderandfooter" || normCmd === "headerfooataer_insertpagenumbers") {
    insertAutoTextPageToken("{PAGE}");
    return true;
  }
  if (normCmd === "deleteheadermenu" || normCmd === "deletefootermenu") {
    const targetZone: HeaderFooterZone = normCmd === "deleteheadermenu" ? "header" : "footer";
    const secIdx = resolveActiveHfSectionIndex();
    const variant = resolveActiveHfVariantFromDom();
    if (secIdx > 0 || variant !== "default") {
      setHeaderFooterText(targetZone, "", variant, secIdx);
    } else {
      deleteHeaderOrFooterZone(targetZone);
    }
    syncPageViewHfInputField(targetZone, "", secIdx, variant);
    showCommandExecutionToast(
      t(targetZone === "header" ? "writer.headerFooterTools.headerDeletedToast" : "writer.headerFooterTools.footerDeletedToast")
    );
    return true;
  }
  return false;
}

/** 分发 CT_HeaderFooter 扩展命令（同时覆盖网页版式与页面视图）。 */
export function applyExtendedHeaderFooterCommand(
  pageEl: HTMLElement,
  normCmd: string,
  pageView: WriterTypoPageView | null,
  singlePageHeightPx: number,
  onContextSwitch: (isActive: boolean) => void,
  onRelayout: () => void
): boolean {
  if (normCmd === "closeheaderandfooter") {
    pageView?.editHeaderFooter(null);
    setHeaderFooterSeekMode(pageEl, false, singlePageHeightPx, onContextSwitch);
    return true;
  }
  if (normCmd === "editheadertab") { pageView?.editHeaderFooter("header"); return true; }
  if (normCmd === "editfootertab") { pageView?.editHeaderFooter("footer"); return true; }
  if (handleHfAutoTextAndDelete(normCmd)) return true;
  if (normCmd === "switchbetweenheaderandfooter" || normCmd === "previousheader" || normCmd === "nextheader") {
    switchActiveHfZone(pageEl, pageView, singlePageHeightPx, onContextSwitch);
    return true;
  }
  if (handleHfToggleAndLinkCommands(pageEl, normCmd)) return true;
  if (
    normCmd === "headerfooteroptions" ||
    normCmd === "headerdistance" ||
    normCmd === "footerdistance" ||
    normCmd === "detailedsettingslist_hftools"
  ) {
    const focus = normCmd === "headerdistance" ? "header" : normCmd === "footerdistance" ? "footer" : null;
    openHeaderFooterOptionsDialog(focus, onRelayout);
    return true;
  }
  if (normCmd === "insertptab") {
    openAlignmentPTabDialog(onRelayout);
    return true;
  }
  return false;
}
