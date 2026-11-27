/**
 * 插入 → 页码 → 页码(N)... 对话框「插入页码」。控件与界面文字依据见 docs/writer-provenance.json 的
 * InsertPageNumInInsertTab 条目；文档目前只有一节，“包含章节号”“本页及之后”“本节”显示为不可用。
 */
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import {
  MAX_PAGE_START_AT,
  MIN_PAGE_START_AT,
  PAGE_NUMBER_POSITIONS,
  PAGE_NUMBER_STYLE_IDS,
  buildPageNumberStyleSample,
  type PageNumberStyleId,
  type PageNumberingState
} from "./PageNumberFormat";
import { applyPageNumberInsertRequest, getHeaderFooterSnapshot } from "./WriterPaginationAndRuler";

const DIALOG_WIDTH_PX = 400;
const CONTROL_CSS = "height:26px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
const ROW_CSS = "display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);margin-bottom:10px;";
const GROUP_TITLE_CSS = "font-size:12px;color:var(--text-primary, #1e293b);font-weight:600;margin:12px 0 8px;";

function buildChapterHeadingOptions(): string[] {
  return [
    t("writer.pageNumber.heading1"),
    ...[2, 3, 4, 5, 6, 7, 8, 9].map((level) => t("writer.pageNumber.headingN", { level }))
  ];
}

function buildChapterSeparatorOptions(): string[] {
  return [
    t("writer.pageNumber.sepHyphen"),
    t("writer.pageNumber.sepPeriod"),
    t("writer.pageNumber.sepColon"),
    t("writer.pageNumber.sepEmDash"),
    t("writer.pageNumber.sepEnDash")
  ];
}

interface InsertPageNumberControls {
  body: HTMLElement;
  styleSelect: HTMLSelectElement;
  positionSelect: HTMLSelectElement;
  showFirstPageCheck: HTMLInputElement;
  continueRadio: HTMLInputElement;
  restartRadio: HTMLInputElement;
  startSpin: HTMLInputElement;
}

function buildSelect(name: string, optionTexts: readonly string[], selectedIndex: number): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = name;
  select.style.cssText = `${CONTROL_CSS}flex:1;`;
  optionTexts.forEach((optionText, idx) => {
    const option = document.createElement("option");
    option.value = String(idx);
    option.textContent = optionText;
    option.selected = idx === selectedIndex;
    select.appendChild(option);
  });
  return select;
}

function buildRow(...children: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = ROW_CSS;
  row.append(...children);
  return row;
}

function buildCaption(text: string, minWidthPx = 0): HTMLElement {
  const caption = document.createElement("span");
  caption.textContent = text;
  if (minWidthPx > 0) caption.style.minWidth = `${minWidthPx}px`;
  return caption;
}

function buildToggle(type: "checkbox" | "radio", name: string, labelText: string, isChecked: boolean, groupName = ""): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:4px;";
  const input = document.createElement("input");
  input.type = type;
  input.dataset.objectName = name;
  input.name = groupName || name;
  input.checked = isChecked;
  label.append(input, document.createTextNode(labelText));
  return { label, input };
}

function disableToggle(toggle: { label: HTMLLabelElement; input: HTMLInputElement }): void {
  toggle.input.disabled = true;
  toggle.label.style.color = "var(--text-secondary, #64748b)";
  toggle.label.style.opacity = "0.65";
}

function buildGroupTitle(text: string): HTMLElement {
  const title = document.createElement("div");
  title.textContent = text;
  title.style.cssText = GROUP_TITLE_CSS;
  return title;
}

function buildChapterSection(isMultiSection: boolean): HTMLElement[] {
  const includeChapter = buildToggle("checkbox", "cbIncludeChapterNum", t("writer.pageNumber.includeChapter"), false);
  const headingSelect = buildSelect("cbxHeading", buildChapterHeadingOptions(), 0);
  const separatorSelect = buildSelect("cbxSep", buildChapterSeparatorOptions(), 0);
  if (!isMultiSection) {
    disableToggle(includeChapter);
    headingSelect.disabled = true;
    separatorSelect.disabled = true;
  }
  const sampleResult = buildCaption("1-1, 1-A");
  sampleResult.dataset.objectName = "lblSampleResult";
  return [
    buildRow(includeChapter.label),
    buildRow(buildCaption(t("writer.pageNumber.chapterStyleLabel"), 96), headingSelect),
    buildRow(buildCaption(t("writer.pageNumber.useSeparatorLabel"), 96), separatorSelect),
    buildRow(buildCaption(t("writer.pageNumber.examplesLabel"), 96), sampleResult)
  ];
}

function buildStartSpin(initialValue: number): HTMLInputElement {
  const spin = document.createElement("input");
  spin.type = "number";
  spin.name = "spinBoxStart";
  spin.min = String(MIN_PAGE_START_AT);
  spin.max = String(MAX_PAGE_START_AT);
  spin.value = String(initialValue);
  spin.style.cssText = `${CONTROL_CSS}width:80px;`;
  return spin;
}

function buildApplyToSection(isMultiSection: boolean): HTMLElement[] {
  const entireDoc = buildToggle("radio", "rbtnEntireDoc", t("writer.pageNumber.applyEntireDoc"), true, "pageNumApplyTo");
  const fromCurPage = buildToggle("radio", "rbtnFromCurPage", t("writer.pageNumber.applyFromCurrentPage"), false, "pageNumApplyTo");
  const curSection = buildToggle("radio", "rbtnCurSection", t("writer.pageNumber.applyCurrentSection"), false, "pageNumApplyTo");
  if (!isMultiSection) {
    disableToggle(fromCurPage);
    disableToggle(curSection);
  }
  return [buildGroupTitle(t("writer.pageNumber.applyToTitle")), buildRow(entireDoc.label, fromCurPage.label, curSection.label)];
}

function buildInsertPageNumberControls(current: PageNumberingState): InsertPageNumberControls {
  const isMultiSection = typeof document !== "undefined" && document.querySelectorAll("#wo-writer-active-page [data-wo-section-break]").length > 0;
  const styleIndex = Math.max(0, PAGE_NUMBER_STYLE_IDS.indexOf(current.styleId));
  const styleSelect = buildSelect("cbxStyle", PAGE_NUMBER_STYLE_IDS.map((styleId) => buildPageNumberStyleSample(styleId)), styleIndex);
  const positionSelect = buildSelect("cbxPosition", PAGE_NUMBER_POSITIONS.map((position) => t(position.labelKey)), 0);
  const showFirst = buildToggle("checkbox", "cbShowFirstPageNum", t("writer.pageNumber.showFirstPage"), current.isFirstPageShown);
  const continueToggle = buildToggle("radio", "rbtnContinue", t("writer.pageNumber.continueFromPrev"), current.startAt === null, "pageNumRestart");
  const restartToggle = buildToggle("radio", "rbtnRestart", t("writer.pageNumber.startAtLabel"), current.startAt !== null, "pageNumRestart");
  const startSpin = buildStartSpin(current.startAt ?? 1);
  const body = document.createElement("div");
  body.append(
    buildRow(buildCaption(t("writer.pageNumber.formatLabel"), 64), styleSelect),
    buildRow(buildCaption(t("writer.pageNumber.positionLabel"), 64), positionSelect),
    buildRow(showFirst.label),
    ...buildChapterSection(isMultiSection),
    buildRow(continueToggle.label),
    buildRow(restartToggle.label, startSpin),
    ...buildApplyToSection(isMultiSection)
  );
  return {
    body, styleSelect, positionSelect, showFirstPageCheck: showFirst.input,
    continueRadio: continueToggle.input, restartRadio: restartToggle.input, startSpin
  };
}

function bindRestartToggles(controls: InsertPageNumberControls): void {
  const syncSpinEnabled = (): void => {
    controls.startSpin.disabled = !controls.restartRadio.checked;
  };
  controls.continueRadio.addEventListener("change", syncSpinEnabled);
  controls.restartRadio.addEventListener("change", syncSpinEnabled);
  controls.startSpin.addEventListener("focus", () => {
    controls.restartRadio.checked = true;
  });
  syncSpinEnabled();
}

/** 读取起始页码；不是整数或超出范围时返回提示文字。 */
function readStartAt(controls: InsertPageNumberControls): number | null | string {
  if (!controls.restartRadio.checked) return null;
  const rawText = controls.startSpin.value.trim();
  const startValue = Number(rawText);
  if (!/^\d+$/.test(rawText) || startValue < MIN_PAGE_START_AT || startValue > MAX_PAGE_START_AT) {
    return t("writer.pageNumber.measurementRange", { "1": MIN_PAGE_START_AT, "2": MAX_PAGE_START_AT });
  }
  return startValue;
}

function confirmInsertPageNumber(controls: InsertPageNumberControls, onApplied: () => void): boolean {
  const startAt = readStartAt(controls);
  if (typeof startAt === "string") {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(startAt)}</p>`);
    controls.startSpin.focus();
    return false;
  }
  const styleId: PageNumberStyleId = PAGE_NUMBER_STYLE_IDS[Number(controls.styleSelect.value)] ?? 0;
  const position = PAGE_NUMBER_POSITIONS[Number(controls.positionSelect.value)] ?? PAGE_NUMBER_POSITIONS[0];
  applyPageNumberInsertRequest({
    position,
    numbering: { styleId, startAt, isFirstPageShown: controls.showFirstPageCheck.checked }
  });
  onApplied();
  return true;
}

export function openInsertPageNumberDialog(onApplied: () => void): void {
  const controls = buildInsertPageNumberControls(getHeaderFooterSnapshot().pageNumbering);
  bindRestartToggles(controls);
  openWriterFormDialog({
    title: t("writer.pageNumber.title"),
    body: controls.body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => confirmInsertPageNumber(controls, onApplied)
  });
  controls.styleSelect.focus();
}
