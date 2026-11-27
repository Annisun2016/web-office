import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { canActiveEditorPrint } from "../docspace/editorWatermarkAndGuards";
import { isEnglishLocale, t } from "../i18n";

export interface MailMergeRecord {
  isIncluded: boolean;
  values: Record<string, string>;
}

interface MailMergeState {
  columns: string[];
  records: MailMergeRecord[];
  activeIndex: number;
  isPreviewOn: boolean;
  isHighlighted: boolean;
  fieldMapping: Record<string, string>;
}

let mmState: MailMergeState | null = null;

export function escapeMailMergeHtml(rawText: string): string {
  return String(rawText)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function unescapeHtmlAttrText(rawAttr: string): string {
  return rawAttr
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function createDefaultMailMergeState(): MailMergeState {
  const columns = [
    t("writer.mailMerge.defaultColName"),
    t("writer.mailMerge.defaultColTitle"),
    t("writer.mailMerge.defaultColDept"),
    t("writer.mailMerge.defaultColCity")
  ];
  const samples = [t("writer.mailMerge.sampleRec1"), t("writer.mailMerge.sampleRec2"), t("writer.mailMerge.sampleRec3")];
  const records: MailMergeRecord[] = samples.map((line) => {
    const parts = line.split("|");
    const values: Record<string, string> = {};
    columns.forEach((col, idx) => { values[col] = parts[idx] ?? ""; });
    return { isIncluded: true, values };
  });
  return { columns, records, activeIndex: 0, isPreviewOn: false, isHighlighted: false, fieldMapping: {} };
}

function ensureMailState(): MailMergeState {
  if (!mmState) mmState = createDefaultMailMergeState();
  return mmState;
}

function parseRfc4180DelimitedMatrix(rawText: string, delimiter: string): string[][] {
  const cleanText = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;
  let i = 0;
  while (i < cleanText.length) {
    const ch = cleanText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') { currentCell += '"'; i += 2; continue; }
        inQuotes = false;
      } else {
        currentCell += ch;
      }
      i += 1;
      continue;
    }
    if (ch === '"' && currentCell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleanText[i + 1] === "\n") i += 1;
      currentRow.push(currentCell);
      currentCell = "";
      if (currentRow.some((cellVal) => cellVal.trim().length > 0)) rows.push(currentRow);
      currentRow = [];
    } else {
      currentCell += ch;
    }
    i += 1;
  }
  currentRow.push(currentCell);
  if (currentRow.some((cellVal) => cellVal.trim().length > 0)) rows.push(currentRow);
  return rows;
}

export function parseCsvToMailRecords(csvText: string, delimiter = ","): { columns: string[]; records: MailMergeRecord[] } {
  const matrix = parseRfc4180DelimitedMatrix(csvText, delimiter);
  if (matrix.length === 0) return { columns: [], records: [] };
  const columns = matrix[0]!.map((colText) => colText.trim()).filter(Boolean);
  if (columns.length === 0) return { columns: [], records: [] };
  const records: MailMergeRecord[] = matrix.slice(1).map((rowCells) => {
    const values: Record<string, string> = {};
    columns.forEach((col, idx) => {
      values[col] = (rowCells[idx] ?? "").trim();
    });
    return { isIncluded: true, values };
  });
  return { columns, records };
}

function parseJsonArrayToMailRecords(rawJson: string): { columns: string[]; records: MailMergeRecord[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.replace(/^\uFEFF/, ""));
  } catch (jsonErr: unknown) {
    return jsonErr instanceof Error ? { columns: [], records: [] } : { columns: [], records: [] };
  }
  if (!Array.isArray(parsed)) return { columns: [], records: [] };
  const colSet = new Set<string>();
  const records: MailMergeRecord[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const values: Record<string, string> = {};
    for (const [keyName, rawVal] of Object.entries(obj)) {
      const cleanKey = keyName.trim();
      if (!cleanKey) continue;
      colSet.add(cleanKey);
      values[cleanKey] = rawVal === null || rawVal === undefined ? "" : typeof rawVal === "object" ? JSON.stringify(rawVal) : String(rawVal);
    }
    records.push({ isIncluded: true, values });
  }
  return { columns: Array.from(colSet), records };
}

export function parseMailMergeDataSourceText(
  rawText: string,
  fileName = "data.csv"
): { columns: string[]; records: MailMergeRecord[] } {
  const lowName = fileName.trim().toLowerCase();
  const trimmed = rawText.replace(/^\uFEFF/, "").trim();
  if (lowName.endsWith(".json") || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    return parseJsonArrayToMailRecords(rawText);
  }
  if (lowName.endsWith(".tsv") || (!lowName.endsWith(".csv") && trimmed.split(/\r?\n/)[0]?.includes("\t"))) {
    return parseCsvToMailRecords(rawText, "\t");
  }
  return parseCsvToMailRecords(rawText, ",");
}

function resolveSafeFieldValue(
  rawField: string,
  recordValues: Record<string, string> | null,
  mapping: Record<string, string>,
  fallbackWrapped: string
): string {
  if (!recordValues) return "";
  const trimmed = unescapeHtmlAttrText(rawField).trim();
  const mappedColumn = mapping[trimmed] || trimmed;
  const hitVal = recordValues[mappedColumn] ?? recordValues[trimmed];
  if (hitVal !== undefined) return escapeMailMergeHtml(hitVal);
  return escapeMailMergeHtml(fallbackWrapped);
}

export function replaceFieldPlaceholdersInHtml(
  htmlText: string,
  recordValues: Record<string, string>,
  mapping: Record<string, string> = {}
): string {
  let replaced = htmlText.replace(/<span[^>]*data-wo-merge-field="([^"]+)"[^>]*>[\s\S]*?<\/span>/gi, (_all, rawField: string) => {
    const cleanField = unescapeHtmlAttrText(rawField);
    return resolveSafeFieldValue(cleanField, recordValues, mapping, `«${cleanField}»`);
  });
  replaced = replaced.replace(/«([^»<>]+)»/g, (_all, rawField: string) => {
    const trimmed = rawField.trim();
    return resolveSafeFieldValue(trimmed, recordValues, mapping, `«${trimmed}»`);
  });
  return replaced.replace(/(?:<<|&lt;&lt;)([^<>&]+)(?:>>|&gt;&gt;)/g, (_all, rawField: string) => {
    const trimmed = rawField.trim();
    return resolveSafeFieldValue(trimmed, recordValues, mapping, `<<${trimmed}>>`);
  });
}

function expandSingleInstanceWithNextCursor(
  templateHtml: string,
  includedRecords: readonly MailMergeRecord[],
  startIdx: number,
  mapping: Record<string, string>
): { html: string; lastUsedIdx: number } {
  let recIdx = startIdx;
  const tokenRegex =
    /<span[^>]*data-wo-merge-next="1"[^>]*>[\s\S]*?<\/span>|«Next Record»|<span[^>]*data-wo-merge-field="([^"]+)"[^>]*>[\s\S]*?<\/span>|«([^»<>]+)»|(?:<<|&lt;&lt;)([^<>&]+)(?:>>|&gt;&gt;)/gi;
  const html = templateHtml.replace(
    tokenRegex,
    (fullMatch, spanField?: string, guilField?: string, angleField?: string) => {
      if (spanField === undefined && guilField === undefined && angleField === undefined) {
        recIdx += 1;
        return "";
      }
      const activeVals = recIdx < includedRecords.length ? includedRecords[recIdx]!.values : null;
      if (spanField !== undefined) {
        const clean = unescapeHtmlAttrText(spanField);
        return resolveSafeFieldValue(clean, activeVals, mapping, `«${clean}»`);
      }
      if (guilField !== undefined) {
        const trimmed = guilField.trim();
        return resolveSafeFieldValue(trimmed, activeVals, mapping, `«${trimmed}»`);
      }
      const trimmedAngle = (angleField ?? "").trim();
      void fullMatch;
      return resolveSafeFieldValue(trimmedAngle, activeVals, mapping, `<<${trimmedAngle}>>`);
    }
  );
  return { html, lastUsedIdx: recIdx };
}

export function expandTemplateWithMailRecords(
  templateHtml: string,
  records: MailMergeRecord[],
  mapping: Record<string, string> = {}
): string {
  const includedRecords = records.filter((recordItem) => recordItem.isIncluded);
  if (includedRecords.length === 0) return templateHtml;
  const pageBreak = `<div contenteditable="false" data-wo-page-break="1" style="margin:16px 0;padding:4px 0;border-top:2px dashed #94a3b8;text-align:center;font-size:9pt;color:#64748b;">— Page Break —</div>`;
  const pages: string[] = [];
  let recIdx = 0;
  while (recIdx < includedRecords.length) {
    const step = expandSingleInstanceWithNextCursor(templateHtml, includedRecords, recIdx, mapping);
    pages.push(step.html);
    recIdx = Math.max(recIdx + 1, step.lastUsedIdx + 1);
  }
  return pages.join(pageBreak);
}

export function executeBatchMailMerge(
  templateHtml: string,
  dataRecords: ReadonlyArray<Record<string, string>>,
  mapping: Record<string, string> = {}
): string {
  const mailRecords: MailMergeRecord[] = dataRecords.map((valuesItem) => ({
    isIncluded: true,
    values: valuesItem
  }));
  return expandTemplateWithMailRecords(templateHtml, mailRecords, mapping);
}

function refreshMergeFieldsInDom(pageEl: HTMLElement): void {
  const st = ensureMailState();
  let cursorIdx = Math.max(0, Math.min(st.activeIndex, Math.max(0, st.records.length - 1)));
  pageEl.dataset.woMailRecord = String(cursorIdx + 1);
  pageEl.dataset.woMailPreview = st.isPreviewOn ? "1" : "0";
  pageEl.dataset.woMailHighlight = st.isHighlighted ? "1" : "0";
  const allMergeNodes = pageEl.querySelectorAll<HTMLElement>("[data-wo-merge-field], [data-wo-merge-next='1']");
  allMergeNodes.forEach((nodeEl) => {
    if (nodeEl.dataset.woMergeNext === "1") {
      nodeEl.style.display = st.isPreviewOn ? "none" : "";
      if (st.isPreviewOn) cursorIdx += 1;
      return;
    }
    const fieldName = nodeEl.dataset.woMergeField ?? "";
    const mapped = st.fieldMapping[fieldName] || fieldName;
    const activeRec = cursorIdx < st.records.length ? st.records[cursorIdx] : undefined;
    nodeEl.style.backgroundColor = st.isHighlighted ? "#e2e8f0" : "";
    nodeEl.style.padding = st.isHighlighted ? "0 3px" : "";
    nodeEl.style.borderRadius = "2px";
    nodeEl.textContent = st.isPreviewOn
      ? (activeRec ? (activeRec.values[mapped] ?? `«${fieldName}»`) : "")
      : `«${fieldName}»`;
  });
}

function triggerOpenMailDataSource(pageEl: HTMLElement): void {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".csv,.tsv,.txt,.json" });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      const parsed = parseMailMergeDataSourceText(raw, file.name);
      if (parsed.columns.length > 0) {
        const st = ensureMailState();
        st.columns = parsed.columns;
        st.records = parsed.records;
        st.activeIndex = 0;
        refreshMergeFieldsInDom(pageEl);
        showCommandExecutionToast(t("writer.mailMerge.dataLoadedToast", { count: parsed.records.length }));
      }
    };
    reader.readAsText(file);
  });
  input.click();
}

function renderRecipientsTableRows(tbody: HTMLTableSectionElement, st: MailMergeState, draft: MailMergeRecord[]): void {
  tbody.replaceChildren();
  draft.forEach((rec, rowIdx) => {
    const tr = document.createElement("tr");
    const chkTd = document.createElement("td");
    chkTd.style.cssText = "border:1px solid #cbd5e1;padding:4px;text-align:center;";
    const chk = Object.assign(document.createElement("input"), { type: "checkbox", name: `recChk_${rowIdx}`, checked: rec.isIncluded });
    chk.addEventListener("change", () => { rec.isIncluded = chk.checked; });
    chkTd.appendChild(chk);
    tr.appendChild(chkTd);
    st.columns.forEach((col) => {
      const td = document.createElement("td");
      td.style.cssText = "border:1px solid #cbd5e1;padding:3px;";
      const inp = Object.assign(document.createElement("input"), { type: "text", value: rec.values[col] ?? "" });
      inp.style.cssText = "width:100%;box-sizing:border-box;border:1px solid transparent;font-size:12px;";
      inp.addEventListener("input", () => { rec.values[col] = inp.value; });
      td.appendChild(inp);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

export function openMailMergeRecipientsDialog(pageEl: HTMLElement): void {
  const st = ensureMailState();
  const draft: MailMergeRecord[] = st.records.map((recItem) => ({ isIncluded: recItem.isIncluded, values: { ...recItem.values } }));
  const table = document.createElement("table");
  table.dataset.objectName = "tableRecipientsList";
  table.style.cssText = "width:100%;border-collapse:collapse;font-size:12px;";
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  headRow.appendChild(Object.assign(document.createElement("th"), { textContent: "✓", style: "border:1px solid #cbd5e1;background:#f8fafc;width:28px;" }));
  st.columns.forEach((col) => headRow.appendChild(Object.assign(document.createElement("th"), { textContent: col, style: "border:1px solid #cbd5e1;background:#f8fafc;padding:4px;" })));
  thead.appendChild(headRow);
  const tbody = document.createElement("tbody");
  renderRecipientsTableRows(tbody, st, draft);
  table.append(thead, tbody);
  const actions = Object.assign(document.createElement("div"), { style: "display:flex;gap:6px;margin-top:6px;" });
  const btnAll = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.mailMerge.selectAllBtn") });
  const btnClear = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.mailMerge.clearAllBtn") });
  const btnAdd = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.mailMerge.addRowBtn") });
  btnAll.addEventListener("click", () => { draft.forEach((recItem) => { recItem.isIncluded = true; }); renderRecipientsTableRows(tbody, st, draft); });
  btnClear.addEventListener("click", () => { draft.forEach((recItem) => { recItem.isIncluded = false; }); renderRecipientsTableRows(tbody, st, draft); });
  btnAdd.addEventListener("click", () => { draft.push({ isIncluded: true, values: {} }); renderRecipientsTableRows(tbody, st, draft); });
  actions.append(btnAll, btnClear, btnAdd);
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;" });
  body.dataset.objectName = "DlgMailMergeRecipients";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.mailMerge.recipientsExplain") }), table, actions);
  openWriterFormDialog({
    title: t("writer.mailMerge.recipientsTitle"),
    dialogId: "wo-mail-recipients-dialog",
    body,
    widthPx: 440,
    onConfirm: () => {
      st.records = draft;
      refreshMergeFieldsInDom(pageEl);
      showCommandExecutionToast(t("writer.mailMerge.recipientsSavedToast", { count: draft.filter((recItem) => recItem.isIncluded).length }));
      return true;
    }
  });
}

export function openMatchFieldsDialog(pageEl: HTMLElement): void {
  const st = ensureMailState();
  const stdKeys: ReadonlyArray<readonly [string, string]> = [
    ["LastName", "writer.mailMerge.stdLastName"],
    ["FirstName", "writer.mailMerge.stdFirstName"],
    ["Courtesy", "writer.mailMerge.stdCourtesy"],
    ["Company", "writer.mailMerge.stdCompany"],
    ["City", "writer.mailMerge.stdCity"]
  ];
  const selects = new Map<string, HTMLSelectElement>();
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;" });
  body.dataset.objectName = "DlgMatchFields";
  for (const [stdId, labelKey] of stdKeys) {
    const sel = document.createElement("select");
    sel.style.cssText = "width:160px;height:24px;border:1px solid #cbd5e1;border-radius:3px;";
    sel.appendChild(Object.assign(document.createElement("option"), { value: "", textContent: t("writer.mailMerge.notMatchedOption") }));
    for (const col of st.columns) {
      sel.appendChild(Object.assign(document.createElement("option"), { value: col, textContent: col, selected: st.fieldMapping[stdId] === col }));
    }
    selects.set(stdId, sel);
    const row = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;" });
    row.append(document.createTextNode(t(labelKey)), sel);
    body.appendChild(row);
  }
  openWriterFormDialog({
    title: t("writer.mailMerge.matchFieldsTitle"),
    dialogId: "wo-match-fields-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      selects.forEach((sel, key) => {
        if (sel.value) st.fieldMapping[key] = sel.value;
        else delete st.fieldMapping[key];
      });
      refreshMergeFieldsInDom(pageEl);
      showCommandExecutionToast(t("writer.mailMerge.matchSavedToast"));
      return true;
    }
  });
}

export function openInsertMergeFieldDialog(pageEl: HTMLElement, onInsertHtml: (html: string) => void): void {
  const st = ensureMailState();
  const fieldSelect = document.createElement("select");
  fieldSelect.name = "lvFields";
  fieldSelect.size = Math.min(6, Math.max(3, st.columns.length));
  fieldSelect.style.cssText = "width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  st.columns.forEach((col, idx) => {
    fieldSelect.appendChild(Object.assign(document.createElement("option"), { value: col, textContent: col, selected: idx === 0 }));
  });
  const matchBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.mailMerge.matchFieldsBtn") });
  matchBtn.addEventListener("click", () => openMatchFieldsDialog(pageEl));
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;" });
  body.dataset.objectName = "DlgInsertMergeField";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.mailMerge.fieldNameLabel") }), fieldSelect, matchBtn);
  openWriterFormDialog({
    title: t("writer.mailMerge.insertFieldTitle"),
    dialogId: "wo-insert-merge-field-dialog",
    body,
    widthPx: 320,
    onConfirm: () => {
      const chosen = fieldSelect.value || st.columns[0] || "Name";
      const safeChosen = escapeMailMergeHtml(chosen);
      onInsertHtml(`<span contenteditable="false" data-wo-merge-field="${safeChosen}">«${safeChosen}»</span>`);
      refreshMergeFieldsInDom(pageEl);
      showCommandExecutionToast(t("writer.mailMerge.fieldInsertedToast", { field: chosen }));
      return true;
    }
  });
}

function executeConfirmedMailMerge(
  pageEl: HTMLElement,
  isToPrinter: boolean,
  mode: "all" | "current" | "range",
  fromRaw: string,
  toRaw: string
): boolean {
  if (isToPrinter && !canActiveEditorPrint()) {
    const blockedMsg = isEnglishLocale()
      ? "Printing is disabled by current document permissions"
      : "当前文档为只读或禁止打印权限，已拦截打印操作";
    showCommandExecutionToast(blockedMsg);
    return true;
  }
  const st = ensureMailState();
  const targetRecs =
    mode === "current"
      ? [st.records[st.activeIndex]].filter((recItem): recItem is MailMergeRecord => Boolean(recItem))
      : mode === "range"
        ? st.records.slice(Math.max(0, (Number.parseInt(fromRaw, 10) || 1) - 1), Number.parseInt(toRaw, 10) || st.records.length)
        : st.records;
  st.isPreviewOn = false;
  refreshMergeFieldsInDom(pageEl);
  pageEl.innerHTML = expandTemplateWithMailRecords(pageEl.innerHTML, targetRecs, st.fieldMapping);
  if (isToPrinter) window.print();
  showCommandExecutionToast(t("writer.mailMerge.mergedSuccessToast", { count: targetRecs.filter((recItem) => recItem.isIncluded).length }));
  return true;
}

export function openMergeExecutionDialog(pageEl: HTMLElement, isToPrinter: boolean): void {
  const st = ensureMailState();
  let mode: "all" | "current" | "range" = "all";
  const fromInp = Object.assign(document.createElement("input"), { type: "number", min: "1", max: String(st.records.length), value: "1", style: "width:54px;height:22px;padding:0 4px;border:1px solid #cbd5e1;" });
  const toInp = Object.assign(document.createElement("input"), { type: "number", min: "1", max: String(st.records.length), value: String(st.records.length), style: "width:54px;height:22px;padding:0 4px;border:1px solid #cbd5e1;" });
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;" });
  body.dataset.objectName = "DlgMergeToNewDocOrPrinter";
  for (const [val, labelKey] of [["all", "mergeAllRadio"], ["current", "mergeCurrentRadio"], ["range", "mergeRangeRadio"]] as const) {
    const row = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;cursor:pointer;" });
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "mmRangeMode", value: val, checked: val === "all" });
    radio.addEventListener("change", () => { if (radio.checked) mode = val; });
    row.append(radio, document.createTextNode(t(`writer.mailMerge.${labelKey}`)));
    if (val === "range") row.append(fromInp, document.createTextNode(t("writer.mailMerge.mergeRangeToLabel")), toInp);
    body.appendChild(row);
  }
  openWriterFormDialog({
    title: t(isToPrinter ? "writer.mailMerge.mergeToPrinterTitle" : "writer.mailMerge.mergeToDocTitle"),
    dialogId: "wo-merge-execute-dialog",
    body,
    widthPx: 340,
    onConfirm: () => executeConfirmedMailMerge(pageEl, isToPrinter, mode, fromInp.value, toInp.value)
  });
}

function openGotoRecordDialog(pageEl: HTMLElement): void {
  const st = ensureMailState();
  const inp = Object.assign(document.createElement("input"), {
    type: "number",
    name: "gotoRecInput",
    min: "1",
    max: String(Math.max(1, st.records.length)),
    value: String(st.activeIndex + 1),
    style: "width:90px;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;"
  });
  const body = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;" });
  body.append(document.createTextNode(t("writer.mailMerge.gotoRecordLabel", { total: st.records.length })), inp);
  openWriterFormDialog({
    title: t("writer.mailMerge.gotoRecordTitle"),
    dialogId: "wo-goto-record-dialog",
    body,
    widthPx: 300,
    onConfirm: () => {
      st.activeIndex = Math.max(0, Math.min(st.records.length - 1, (Number.parseInt(inp.value, 10) || 1) - 1));
      st.isPreviewOn = true;
      refreshMergeFieldsInDom(pageEl);
      showCommandExecutionToast(t("writer.mailMerge.recordNavToast", { index: st.activeIndex + 1, total: st.records.length }));
      return true;
    }
  });
}

function handleMailNavigationAndToggle(pageEl: HTMLElement, norm: string): boolean {
  const st = ensureMailState();
  if (norm === "highlightmergefields") {
    st.isHighlighted = !st.isHighlighted;
    refreshMergeFieldsInDom(pageEl);
    showCommandExecutionToast(t(st.isHighlighted ? "writer.mailMerge.highlightOnToast" : "writer.mailMerge.highlightOffToast"));
    return true;
  }
  if (norm === "viewmergeddata") {
    st.isPreviewOn = !st.isPreviewOn;
    refreshMergeFieldsInDom(pageEl);
    showCommandExecutionToast(t(st.isPreviewOn ? "writer.mailMerge.previewOnToast" : "writer.mailMerge.previewOffToast", { index: st.activeIndex + 1 }));
    return true;
  }
  if (
    norm === "firstrecord" ||
    norm === "rbpreviousrecord" ||
    norm === "previousrecord" ||
    norm === "rbnextrecord" ||
    norm === "nextrecord" ||
    norm === "lastrecord"
  ) {
    const maxIdx = Math.max(0, st.records.length - 1);
    if (norm === "firstrecord") st.activeIndex = 0;
    else if (norm === "lastrecord") st.activeIndex = maxIdx;
    else if (norm === "rbpreviousrecord" || norm === "previousrecord") st.activeIndex = Math.max(0, st.activeIndex - 1);
    else st.activeIndex = Math.min(maxIdx, st.activeIndex + 1);
    st.isPreviewOn = true;
    refreshMergeFieldsInDom(pageEl);
    showCommandExecutionToast(t("writer.mailMerge.recordNavToast", { index: st.activeIndex + 1, total: st.records.length }));
    return true;
  }
  if (norm === "gotorecord") { openGotoRecordDialog(pageEl); return true; }
  return false;
}

const MERGE_EXEC_COMMANDS = new Set([
  "mergetonewdoc", "mergetodiffnewdoc", "mergetosend", "mergetoemail", "mailconfig", "mergetowechatsend", "mergetoprinter"
]);

export function applyMailMergeCommand(
  pageEl: HTMLElement,
  norm: string,
  onInsertHtml: (html: string) => void,
  setContextualTabs: (tabs: string[]) => void
): boolean {
  if (norm === "showmailingscontext" || norm === "closemailingtab") {
    const isNowOpen = norm === "showmailingscontext" && pageEl.dataset.woMailingsActive !== "1";
    pageEl.dataset.woMailingsActive = isNowOpen ? "1" : "0";
    if (isNowOpen) ensureMailState();
    setContextualTabs(isNowOpen ? ["CT_Mailings"] : []);
    showCommandExecutionToast(t(isNowOpen ? "writer.mailMerge.enteredToast" : "writer.mailMerge.exitedToast"));
    return true;
  }
  if (norm === "sp_opendatasource" || norm === "rbopendatasource") { triggerOpenMailDataSource(pageEl); return true; }
  if (norm === "rbcloseonmailmerge") {
    mmState = createDefaultMailMergeState();
    refreshMergeFieldsInDom(pageEl);
    showCommandExecutionToast(t("writer.mailMerge.dataClosedToast"));
    return true;
  }
  if (norm === "mailmergerecipients") { openMailMergeRecipientsDialog(pageEl); return true; }
  if (norm === "insertmergefieldinmailingtab") { openInsertMergeFieldDialog(pageEl, onInsertHtml); return true; }
  if (norm === "insertnextfieldinmailingtab") {
    onInsertHtml(`<span contenteditable="false" data-wo-merge-next="1" style="padding:0 3px;background:#f1f5f9;border-radius:2px;">«Next Record»</span>`);
    showCommandExecutionToast(t("writer.mailMerge.nextFieldInsertedToast"));
    return true;
  }
  if (norm === "matchfieldinmailingtab") { openMatchFieldsDialog(pageEl); return true; }
  if (handleMailNavigationAndToggle(pageEl, norm)) return true;
  if (MERGE_EXEC_COMMANDS.has(norm)) { openMergeExecutionDialog(pageEl, norm === "mergetoprinter"); return true; }
  return false;
}
