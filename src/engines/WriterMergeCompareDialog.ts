/**
 * 审阅 → 比较：「文档比对」对话框与「显示源文档」对话框。
 * 控件对象名、界面文字与无差异提示依据见 docs/writer-provenance.json 的 MergeCompare 与 ShowSourceDocuments 条目。
 */

import { escapeHtmlText, openWriterFormDialog, pickLocalFile } from "../components/WriterFormDialog";
import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { importDocxBytesToHtml } from "./DocxCodec";
import { compareWriterHtmlDocuments, type DocumentCompareSettings } from "./DocumentComparer";
import { sanitizeImportedHtml } from "./HtmlSanitizer";
import {
  deliverComparedDocument,
  getSourceDocDisplayMode,
  listAvailableWriterDocs,
  recordComparedSourcePair,
  setSourceDocDisplayMode,
  syncWriterSourceDocumentsPane,
  type OpenWriterDocSnapshot,
  type SourceDocDisplayMode
} from "./WriterDocumentHost";

const COMPARE_DIALOG_WIDTH_PX = 540;
const SOURCE_DIALOG_WIDTH_PX = 340;
const FILE_ACCEPT_EXTS = ".docx,.html,.htm,.txt,.md";
const INPUT_CSS = "height:26px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";

interface DocCandidateItem {
  key: string;
  tabId: string | null;
  title: string;
  html: string;
}

interface DocPickerColumn {
  root: HTMLElement;
  selectEl: HTMLSelectElement;
  reviserInput: HTMLInputElement;
}

interface CompareCheckGroup {
  insertDelete: HTMLInputElement;
  table: HTMLInputElement;
  comment: HTMLInputElement;
  footEndNote: HTMLInputElement;
  textBox: HTMLInputElement;
  caseChange: HTMLInputElement;
  field: HTMLInputElement;
  blank: HTMLInputElement;
}

interface MergeCompareControls {
  body: HTMLElement;
  candidates: DocCandidateItem[];
  originalCol: DocPickerColumn;
  revisedCol: DocPickerColumn;
  checks: CompareCheckGroup;
  charRadio: HTMLInputElement;
  wordRadio: HTMLInputElement;
  locateOriginalRadio: HTMLInputElement;
  locateRevisedRadio: HTMLInputElement;
  locateNewRadio: HTMLInputElement;
}

async function readPickedDocumentHtml(file: File): Promise<string> {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".docx")) {
    return importDocxBytesToHtml(new Uint8Array(await file.arrayBuffer()));
  }
  const rawText = await file.text();
  if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) {
    return sanitizeImportedHtml(rawText);
  }
  const lines = rawText.split(/\r?\n/).map((line) => `<p>${escapeHtmlText(line)}</p>`);
  return lines.join("") || "<p></p>";
}

function refreshSelectOptions(selectEl: HTMLSelectElement, candidates: readonly DocCandidateItem[], selectedKey: string): void {
  selectEl.innerHTML = "";
  for (const item of candidates) {
    const opt = document.createElement("option");
    opt.value = item.key;
    opt.textContent = item.title;
    opt.selected = item.key === selectedKey;
    selectEl.appendChild(opt);
  }
}

function buildDocColumn(
  docCaption: string,
  comboName: string,
  browseBtnName: string,
  reviserCaption: string,
  reviserName: string,
  onBrowse: () => void
): DocPickerColumn {
  const root = document.createElement("div");
  root.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text-primary, #1e293b);";
  const titleEl = document.createElement("div");
  titleEl.textContent = docCaption;
  const pickRow = document.createElement("div");
  pickRow.style.cssText = "display:flex;gap:6px;align-items:center;";
  const selectEl = document.createElement("select");
  selectEl.name = comboName;
  selectEl.style.cssText = `${INPUT_CSS}flex:1;min-width:0;`;
  const browseBtn = document.createElement("button");
  browseBtn.type = "button";
  browseBtn.dataset.objectName = browseBtnName;
  browseBtn.className = "shell-action-pill";
  browseBtn.textContent = t("writer.compare.browse");
  browseBtn.addEventListener("click", onBrowse);
  pickRow.append(selectEl, browseBtn);
  const revRow = document.createElement("label");
  revRow.style.cssText = "display:flex;align-items:center;gap:6px;";
  const revSpan = document.createElement("span");
  revSpan.textContent = reviserCaption;
  const reviserInput = document.createElement("input");
  reviserInput.type = "text";
  reviserInput.name = reviserName;
  reviserInput.value = t("writer.common.defaultReviewer");
  reviserInput.style.cssText = `${INPUT_CSS}flex:1;min-width:0;`;
  revRow.append(revSpan, reviserInput);
  root.append(titleEl, pickRow, revRow);
  return { root, selectEl, reviserInput };
}

function buildCheckOption(objectName: string, labelText: string, isChecked = true): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--text-primary, #1e293b);";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.objectName = objectName;
  input.checked = isChecked;
  label.append(input, document.createTextNode(labelText));
  return { label, input };
}

function buildRadioOption(objectName: string, groupName: string, labelText: string, isChecked: boolean): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--text-primary, #1e293b);";
  const input = document.createElement("input");
  input.type = "radio";
  input.name = groupName;
  input.dataset.objectName = objectName;
  input.checked = isChecked;
  label.append(input, document.createTextNode(labelText));
  return { label, input };
}

function buildComparisonChecksSection(): { sectionEl: HTMLElement; checks: CompareCheckGroup } {
  const sectionEl = document.createElement("div");
  sectionEl.style.cssText = "margin-bottom:10px;";
  const heading = document.createElement("div");
  heading.style.cssText = "font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);margin-bottom:6px;";
  heading.textContent = t("writer.compare.settingsHeading");
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:repeat(2, minmax(0, 1fr));gap:6px 12px;";
  const insDel = buildCheckOption("cbxInsertDelete", t("writer.compare.insertDelete"));
  const tbl = buildCheckOption("cbxTable", t("writer.compare.tables"));
  const cmt = buildCheckOption("cbxComment", t("writer.compare.comments"));
  const note = buildCheckOption("cbxFootEndNote", t("writer.compare.footEndNotes"));
  const box = buildCheckOption("cbxTextBox", t("writer.compare.textBoxes"));
  const cs = buildCheckOption("cbxCase", t("writer.compare.caseChanges"));
  const fld = buildCheckOption("cbxField", t("writer.compare.fields"));
  const blk = buildCheckOption("cbxBlank", t("writer.compare.whiteSpace"));
  grid.append(insDel.label, tbl.label, cmt.label, note.label, box.label, cs.label, fld.label, blk.label);
  sectionEl.append(heading, grid);
  return {
    sectionEl,
    checks: {
      insertDelete: insDel.input, table: tbl.input, comment: cmt.input, footEndNote: note.input,
      textBox: box.input, caseChange: cs.input, field: fld.input, blank: blk.input
    }
  };
}

function buildShowChangesSection(): {
  sectionEl: HTMLElement;
  charRadio: HTMLInputElement;
  wordRadio: HTMLInputElement;
  locateOriginalRadio: HTMLInputElement;
  locateRevisedRadio: HTMLInputElement;
  locateNewRadio: HTMLInputElement;
} {
  const sectionEl = document.createElement("div");
  sectionEl.style.cssText = "display:grid;grid-template-columns:repeat(2, minmax(0, 1fr));gap:12px;";
  const levelCol = document.createElement("div");
  const levelTitle = document.createElement("div");
  levelTitle.style.cssText = "font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);margin-bottom:6px;";
  levelTitle.textContent = t("writer.compare.levelHeading");
  const charOpt = buildRadioOption("radioChar", "cmpRevLevel", t("writer.compare.charLevel"), true);
  const wordOpt = buildRadioOption("radioWord", "cmpRevLevel", t("writer.compare.wordLevel"), false);
  const levelStack = document.createElement("div");
  levelStack.style.cssText = "display:flex;flex-direction:column;gap:4px;";
  levelStack.append(charOpt.label, wordOpt.label);
  levelCol.append(levelTitle, levelStack);

  const locCol = document.createElement("div");
  const locTitle = document.createElement("div");
  locTitle.style.cssText = "font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);margin-bottom:6px;";
  locTitle.textContent = t("writer.compare.locationHeading");
  const origOpt = buildRadioOption("radioLocateOriginalDoc", "cmpLocate", t("writer.compare.locateOriginal"), false);
  const revOpt = buildRadioOption("radioLocateReviseDoc", "cmpLocate", t("writer.compare.locateRevised"), false);
  const newOpt = buildRadioOption("radioLocateNewDoc", "cmpLocate", t("writer.compare.locateNew"), true);
  const locStack = document.createElement("div");
  locStack.style.cssText = "display:flex;flex-direction:column;gap:4px;";
  locStack.append(origOpt.label, revOpt.label, newOpt.label);
  locCol.append(locTitle, locStack);

  sectionEl.append(levelCol, locCol);
  return {
    sectionEl, charRadio: charOpt.input, wordRadio: wordOpt.input,
    locateOriginalRadio: origOpt.input, locateRevisedRadio: revOpt.input, locateNewRadio: newOpt.input
  };
}

function attachLocalBrowseHandler(
  candidates: DocCandidateItem[],
  targetSelect: HTMLSelectElement,
  peerSelect: HTMLSelectElement
): void {
  pickLocalFile(FILE_ACCEPT_EXTS, (file) => {
    readPickedDocumentHtml(file)
      .then((html) => {
        const key = `file-${Date.now()}-${candidates.length}`;
        candidates.push({ key, tabId: null, title: file.name, html });
        refreshSelectOptions(targetSelect, candidates, key);
        refreshSelectOptions(peerSelect, candidates, peerSelect.value);
      })
      .catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : String(err);
        const msg = t("writer.compare.readDocFailed", { name: file.name, reason });
        showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(msg)}</p>`);
      });
  });
}

function createInitialCandidates(openDocs: readonly OpenWriterDocSnapshot[]): DocCandidateItem[] {
  return openDocs.map((doc, idx) => ({
    key: `tab-${idx}-${doc.tabId}`,
    tabId: doc.tabId,
    title: doc.title,
    html: doc.html
  }));
}

function buildTopDocsRow(
  candidates: DocCandidateItem[],
  originalCol: DocPickerColumn,
  revisedCol: DocPickerColumn
): HTMLElement {
  const topRow = document.createElement("div");
  topRow.style.cssText = "display:flex;align-items:center;gap:10px;margin-bottom:10px;";
  const exchangeBtn = document.createElement("button");
  exchangeBtn.type = "button";
  exchangeBtn.dataset.objectName = "btnExchangeDoc";
  exchangeBtn.title = t("writer.compare.swapDocs");
  exchangeBtn.className = "shell-action-pill";
  exchangeBtn.textContent = "⇄";
  exchangeBtn.addEventListener("click", () => {
    const prevOrigVal = originalCol.selectEl.value;
    originalCol.selectEl.value = revisedCol.selectEl.value;
    revisedCol.selectEl.value = prevOrigVal;
    const prevOrigRev = originalCol.reviserInput.value;
    originalCol.reviserInput.value = revisedCol.reviserInput.value;
    revisedCol.reviserInput.value = prevOrigRev;
  });
  refreshSelectOptions(originalCol.selectEl, candidates, candidates[0]?.key ?? "");
  refreshSelectOptions(revisedCol.selectEl, candidates, candidates[Math.min(1, candidates.length - 1)]?.key ?? "");
  topRow.append(originalCol.root, exchangeBtn, revisedCol.root);
  return topRow;
}

function createCompareDetailToggle(detailWrap: HTMLElement): HTMLButtonElement {
  const toggleBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.compare.less")
  });
  toggleBtn.dataset.objectName = "btnLessMore";
  let isDetailExpanded = true;
  toggleBtn.addEventListener("click", () => {
    isDetailExpanded = !isDetailExpanded;
    detailWrap.style.display = isDetailExpanded ? "block" : "none";
    toggleBtn.textContent = isDetailExpanded ? t("writer.compare.less") : t("writer.compare.more");
  });
  return toggleBtn;
}

function buildMergeCompareControls(openDocs: readonly OpenWriterDocSnapshot[]): MergeCompareControls {
  const candidates = createInitialCandidates(openDocs);
  let originalCol!: DocPickerColumn;
  let revisedCol!: DocPickerColumn;
  originalCol = buildDocColumn(
    t("writer.compare.originalDoc"), "comboOriginalPath", "btnOriginalDoc",
    t("writer.compare.labelChangesOriginal"), "lineEditOriginalReviser",
    () => attachLocalBrowseHandler(candidates, originalCol.selectEl, revisedCol.selectEl)
  );
  revisedCol = buildDocColumn(
    t("writer.compare.revisedDoc"), "comboRevisePath", "btnReviseDoc",
    t("writer.compare.labelChangesRevised"), "lineEditReviseReviser",
    () => attachLocalBrowseHandler(candidates, revisedCol.selectEl, originalCol.selectEl)
  );
  const topRow = buildTopDocsRow(candidates, originalCol, revisedCol);
  const detailWrap = document.createElement("div");
  detailWrap.dataset.objectName = "winDetial";
  detailWrap.style.cssText = "margin-top:10px;padding-top:10px;border-top:1px solid var(--border-color, #cbd5e1);";
  const { sectionEl: checksEl, checks } = buildComparisonChecksSection();
  const showChanges = buildShowChangesSection();
  detailWrap.append(checksEl, showChanges.sectionEl);
  const body = document.createElement("div");
  body.append(topRow, createCompareDetailToggle(detailWrap), detailWrap);
  return {
    body, candidates, originalCol, revisedCol, checks,
    charRadio: showChanges.charRadio, wordRadio: showChanges.wordRadio,
    locateOriginalRadio: showChanges.locateOriginalRadio,
    locateRevisedRadio: showChanges.locateRevisedRadio,
    locateNewRadio: showChanges.locateNewRadio
  };
}

function collectCompareSettings(controls: MergeCompareControls): DocumentCompareSettings {
  return {
    originalAuthor: controls.originalCol.reviserInput.value,
    revisedAuthor: controls.revisedCol.reviserInput.value,
    granularity: controls.wordRadio.checked ? "word" : "char",
    shouldIncludeInsertDelete: controls.checks.insertDelete.checked,
    shouldIncludeTable: controls.checks.table.checked,
    shouldIncludeComment: controls.checks.comment.checked,
    shouldIncludeFootEndNote: controls.checks.footEndNote.checked,
    shouldIncludeTextBox: controls.checks.textBox.checked,
    shouldCompareCase: controls.checks.caseChange.checked,
    shouldIncludeField: controls.checks.field.checked,
    shouldCompareBlank: controls.checks.blank.checked
  };
}

function executeMergeCompare(pageEl: HTMLElement, controls: MergeCompareControls, onApplied: () => void): boolean {
  const origDoc = controls.candidates.find((item) => item.key === controls.originalCol.selectEl.value);
  const revDoc = controls.candidates.find((item) => item.key === controls.revisedCol.selectEl.value);
  if (!origDoc || !revDoc) return false;
  const settings = collectCompareSettings(controls);
  const outcome = compareWriterHtmlDocuments(origDoc.html, revDoc.html, settings);
  recordComparedSourcePair({
    originalTitle: origDoc.title,
    originalHtml: origDoc.html,
    revisedTitle: revDoc.title,
    revisedHtml: revDoc.html
  });
  if (!outcome.hasDifference) {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(t("writer.compare.noDifference"))}</p>`);
    return true;
  }
  const location = controls.locateOriginalRadio.checked
    ? "original"
    : controls.locateRevisedRadio.checked
      ? "revised"
      : "new";
  const targetTabId = location === "original" ? origDoc.tabId : location === "revised" ? revDoc.tabId : null;
  deliverComparedDocument(
    location,
    targetTabId,
    t("writer.compare.resultTabTitle", { title: origDoc.title }),
    outcome.mergedHtml,
    pageEl
  );
  const activePage = document.getElementById("wo-writer-active-page") ?? pageEl;
  syncWriterSourceDocumentsPane(activePage);
  onApplied();
  return true;
}

export function openMergeCompareDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const openDocs = listAvailableWriterDocs(pageEl);
  const controls = buildMergeCompareControls(openDocs);
  openWriterFormDialog({
    title: t("writer.compare.title"),
    body: controls.body,
    widthPx: COMPARE_DIALOG_WIDTH_PX,
    onConfirm: () => executeMergeCompare(pageEl, controls, onApplied)
  });
}

const SOURCE_MODE_OPTIONS: ReadonlyArray<{ mode: SourceDocDisplayMode; objectName: string; labelKey: string }> = [
  { mode: "none", objectName: "ShowSourceDocumentsNone", labelKey: "writer.sourceDocs.hide" },
  { mode: "original", objectName: "ShowSourceDocumentsOriginal", labelKey: "writer.sourceDocs.showOriginal" },
  { mode: "revised", objectName: "ShowSourceDocumentsRevised", labelKey: "writer.sourceDocs.showRevised" },
  { mode: "both", objectName: "ShowSourceDocumentsBoth", labelKey: "writer.sourceDocs.showBoth" }
];

function openShowSourceDocumentsDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const currentMode = getSourceDocDisplayMode();
  const body = document.createElement("div");
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  let selectedMode: SourceDocDisplayMode = currentMode;
  for (const item of SOURCE_MODE_OPTIONS) {
    const opt = buildRadioOption(item.objectName, "sourceDocMode", t(item.labelKey), item.mode === currentMode);
    opt.input.addEventListener("change", () => {
      if (opt.input.checked) selectedMode = item.mode;
    });
    body.appendChild(opt.label);
  }
  openWriterFormDialog({
    title: t("writer.sourceDocs.dialogTitle"),
    body,
    widthPx: SOURCE_DIALOG_WIDTH_PX,
    onConfirm: () => {
      setSourceDocDisplayMode(selectedMode);
      syncWriterSourceDocumentsPane(pageEl);
      onApplied();
      return true;
    }
  });
}

/** 分发审阅 → 比较下的「比较」与「显示源文档」系列命令。 */
export function dispatchCompareAndSourceCommand(
  pageEl: HTMLElement,
  normCmd: string,
  onApplied: () => void
): boolean {
  if (normCmd === "mergecompare" || normCmd === "comparedoc") {
    openMergeCompareDialog(pageEl, onApplied);
    return true;
  }
  if (normCmd === "showsourcedocuments") {
    openShowSourceDocumentsDialog(pageEl, onApplied);
    return true;
  }
  const directMap: Readonly<Record<string, SourceDocDisplayMode>> = {
    showsourcedocumentsnone: "none",
    showsourcedocumentsoriginal: "original",
    showsourcedocumentsrevised: "revised",
    showsourcedocumentsboth: "both"
  };
  const matchedMode = directMap[normCmd];
  if (matchedMode) {
    setSourceDocDisplayMode(matchedMode);
    syncWriterSourceDocumentsPane(pageEl);
    onApplied();
    return true;
  }
  return false;
}
