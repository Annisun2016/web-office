import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  applySortOptionsToPage,
  createDefaultSortOptions,
  inspectSortContext,
  splitRowIntoFields,
  type SortContextInfo,
  type SortDirection,
  type SortDialogOptions,
  type SortKeyType,
  type SortSeparatorKind
} from "./WriterSortEngine";

const SELECT_CSS = "width:100%;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;box-sizing:border-box;font-size:12px;";
const CARD_CSS = "border:1px solid #dfe3ec;border-radius:4px;padding:8px 10px;margin-bottom:8px;font-size:12px;";

function buildSortSeparatorGroup(opts: SortDialogOptions): HTMLElement {
  const sepField = Object.assign(document.createElement("fieldset"), { style: CARD_CSS });
  sepField.dataset.objectName = "gbSep";
  sepField.appendChild(Object.assign(document.createElement("legend"), { textContent: t("writer.sortDialog.sepLegend"), style: "font-weight:600;padding:0 4px;" }));
  const otherInput = Object.assign(document.createElement("input"), { type: "text", maxLength: 3, value: opts.customSeparator, disabled: opts.separatorKind !== "other", style: "width:48px;height:22px;padding:0 4px;border:1px solid #cbd5e1;border-radius:3px;margin-left:6px;" });
  otherInput.dataset.objectName = "leSepChar";
  otherInput.addEventListener("input", () => { opts.customSeparator = otherInput.value; });
  (["tab", "comma", "other"] as SortSeparatorKind[]).forEach((sepVal) => {
    const lbl = Object.assign(document.createElement("label"), { style: "display:inline-flex;align-items:center;gap:4px;margin-right:12px;cursor:pointer;" });
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "woSortSepKind", checked: opts.separatorKind === sepVal });
    radio.addEventListener("change", () => { opts.separatorKind = sepVal; otherInput.disabled = sepVal !== "other"; });
    lbl.append(radio, document.createTextNode(t(`writer.sortDialog.sep_${sepVal}`)));
    if (sepVal === "other") lbl.appendChild(otherInput);
    sepField.appendChild(lbl);
  });
  return sepField;
}

function buildSortOptionsCheckGroup(opts: SortDialogOptions, isTableCtx: boolean): HTMLElement {
  const optField = Object.assign(document.createElement("fieldset"), { style: CARD_CSS });
  optField.dataset.objectName = "gbSortOptions";
  optField.appendChild(Object.assign(document.createElement("legend"), { textContent: t("writer.sortDialog.optLegend"), style: "font-weight:600;padding:0 4px;" }));
  const colChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: opts.isSortColumnOnly, disabled: !isTableCtx });
  colChk.dataset.objectName = "ckbSortColOnly";
  colChk.addEventListener("change", () => { opts.isSortColumnOnly = colChk.checked; });
  const caseChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: opts.isCaseSensitive });
  caseChk.dataset.objectName = "ckbCaseSensitive";
  caseChk.addEventListener("change", () => { opts.isCaseSensitive = caseChk.checked; });
  const colLbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;margin-bottom:4px;cursor:pointer;" });
  colLbl.append(colChk, document.createTextNode(t("writer.sortDialog.sortColOnly")));
  const caseLbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;cursor:pointer;" });
  caseLbl.append(caseChk, document.createTextNode(t("writer.sortDialog.caseSensitive")));
  optField.append(colLbl, caseLbl);
  return optField;
}

function openSortOptionsSubDialog(
  opts: SortDialogOptions,
  isTableCtx: boolean,
  onUpdated: () => void
): void {
  const body = document.createElement("div");
  body.dataset.objectName = "DlgSortOptions";
  const langSel = Object.assign(document.createElement("select"), { style: `${SELECT_CSS}margin-top:4px;` });
  langSel.dataset.objectName = "cbSortLanguage";
  [
    { val: "zh-CN", lbl: t("writer.sortDialog.langZhCn") },
    { val: "en-US", lbl: t("writer.sortDialog.langEnUs") },
    { val: "ja-JP", lbl: t("writer.sortDialog.langJaJp") }
  ].forEach((item) => langSel.appendChild(Object.assign(document.createElement("option"), { value: item.val, textContent: item.lbl })));
  langSel.value = opts.sortLocale;
  langSel.addEventListener("change", () => { opts.sortLocale = langSel.value; });
  const langWrap = Object.assign(document.createElement("label"), { style: "display:flex;flex-direction:column;font-size:12px;" });
  langWrap.append(document.createTextNode(t("writer.sortDialog.sortLanguageLabel")), langSel);
  body.append(buildSortSeparatorGroup(opts), buildSortOptionsCheckGroup(opts, isTableCtx), langWrap);
  openWriterFormDialog({
    title: t("writer.sortDialog.optionsTitle"),
    dialogId: "wo-sort-options-dialog",
    body,
    widthPx: 350,
    onConfirm: () => { onUpdated(); return true; }
  });
}

function buildFieldOptionItems(ctx: SortContextInfo, opts: SortDialogOptions): Array<{ val: string; lbl: string }> {
  const fields = ctx.kind === "table"
    ? ctx.headerSampleFields
    : ctx.blocks[0]
      ? splitRowIntoFields(ctx.blocks[0].textContent ?? "", opts.separatorKind, opts.customSeparator)
      : [];
  const totalCols = Math.max(ctx.fieldCount, fields.length, 1);
  const out: Array<{ val: string; lbl: string }> = [];
  for (let i = 0; i < totalCols; i += 1) {
    const label = opts.hasHeaderRow && fields[i]
      ? fields[i]
      : ctx.kind === "table"
        ? t("writer.sortDialog.columnN", { index: i + 1 })
        : totalCols === 1
          ? t("writer.sortDialog.paragraphs")
          : t("writer.sortDialog.fieldN", { index: i + 1 });
    out.push({ val: String(i), lbl: label });
  }
  return out;
}

function buildSortDirectionRadios(
  keySlot: 0 | 1 | 2,
  currentDir: SortDirection,
  onDir: (dir: SortDirection) => void
): { wrap: HTMLElement; ascRadio: HTMLInputElement; descRadio: HTMLInputElement } {
  const wrap = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:2px;" });
  const makeDirRadio = (dirVal: SortDirection, lblKey: string): HTMLInputElement => {
    const lbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:4px;cursor:pointer;" });
    const radioEl = Object.assign(document.createElement("input"), { type: "radio", name: `woSortDir${keySlot}`, checked: currentDir === dirVal });
    radioEl.addEventListener("change", () => { if (radioEl.checked) onDir(dirVal); });
    lbl.append(radioEl, document.createTextNode(t(lblKey)));
    wrap.appendChild(lbl);
    return radioEl;
  };
  return {
    wrap,
    ascRadio: makeDirRadio("asc", "writer.sortDialog.ascending"),
    descRadio: makeDirRadio("desc", "writer.sortDialog.descending")
  };
}

function buildSingleKeyCard(
  keySlot: 0 | 1 | 2,
  opts: SortDialogOptions,
  titleKey: string,
  onStructureChanged: () => void
): { card: HTMLElement; refreshFields: (fieldOpts: Array<{ val: string; lbl: string }>, isDisabled: boolean) => void } {
  const spec = opts.keys[keySlot];
  const card = Object.assign(document.createElement("fieldset"), { style: CARD_CSS });
  card.appendChild(Object.assign(document.createElement("legend"), { textContent: t(titleKey), style: "font-weight:600;padding:0 4px;" }));
  const row = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1.2fr 1fr auto;gap:8px;align-items:center;" });
  const fieldNames = ["cbPrimaryFieldNumber", "cbSecondFieldNumber", "cbThirdFieldNumber"] as const;
  const typeNames = ["cbPrimaryFieldType", "cbSecondFieldType", "cbThirdFieldType"] as const;
  const fieldSel = Object.assign(document.createElement("select"), { style: SELECT_CSS });
  fieldSel.dataset.objectName = fieldNames[keySlot];
  fieldSel.addEventListener("change", () => { spec.fieldIndex = Number.parseInt(fieldSel.value, 10); onStructureChanged(); });
  const typeSel = Object.assign(document.createElement("select"), { style: SELECT_CSS });
  typeSel.dataset.objectName = typeNames[keySlot];
  (["pinyin", "stroke", "number", "date"] as SortKeyType[]).forEach((typ) => {
    typeSel.appendChild(Object.assign(document.createElement("option"), { value: typ, textContent: t(`writer.sortDialog.type_${typ}`) }));
  });
  typeSel.value = spec.type;
  typeSel.addEventListener("change", () => { spec.type = typeSel.value as SortKeyType; });
  const dirs = buildSortDirectionRadios(keySlot, spec.direction, (dirVal) => { spec.direction = dirVal; });
  row.append(fieldSel, typeSel, dirs.wrap);
  card.appendChild(row);
  const refreshFields = (fieldOpts: Array<{ val: string; lbl: string }>, isDisabled: boolean): void => {
    fieldSel.innerHTML = "";
    if (keySlot > 0) fieldSel.appendChild(Object.assign(document.createElement("option"), { value: "-1", textContent: t("writer.sortDialog.noneField") }));
    fieldOpts.forEach((opt) => fieldSel.appendChild(Object.assign(document.createElement("option"), { value: opt.val, textContent: opt.lbl })));
    fieldSel.value = spec.fieldIndex >= fieldOpts.length ? (keySlot === 0 ? "0" : "-1") : String(spec.fieldIndex);
    spec.fieldIndex = Number.parseInt(fieldSel.value, 10);
    const isBodyDisabled = isDisabled || spec.fieldIndex < 0;
    fieldSel.disabled = isDisabled;
    typeSel.disabled = isBodyDisabled;
    dirs.ascRadio.disabled = isBodyDisabled;
    dirs.descRadio.disabled = isBodyDisabled;
  };
  return { card, refreshFields };
}

function buildHeaderRowSelector(ctx: SortContextInfo, opts: SortDialogOptions, onChanged: () => void): HTMLElement {
  const row = Object.assign(document.createElement("fieldset"), { style: `${CARD_CSS}display:flex;gap:16px;align-items:center;` });
  row.dataset.objectName = "gbTableHas";
  row.appendChild(Object.assign(document.createElement("legend"), { textContent: t("writer.sortDialog.listHasLegend"), style: "font-weight:600;padding:0 4px;" }));
  const makeRadio = (objName: string, hasHeader: boolean, key: string): HTMLLabelElement => {
    const lbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:5px;cursor:pointer;" });
    const radioBtn = Object.assign(document.createElement("input"), { type: "radio", name: "woSortHeaderRow", checked: opts.hasHeaderRow === hasHeader });
    radioBtn.dataset.objectName = objName;
    radioBtn.addEventListener("change", () => { if (radioBtn.checked) { opts.hasHeaderRow = hasHeader; onChanged(); } });
    lbl.append(radioBtn, document.createTextNode(t(key)));
    return lbl;
  };
  void ctx;
  row.append(makeRadio("rbHeaderRow", true, "writer.sortDialog.hasHeaderRow"), makeRadio("rbNotHeaderRow", false, "writer.sortDialog.noHeaderRow"));
  return row;
}

export function openWriterSortDialog(pageEl: HTMLElement, onMutated: () => void): void {
  const ctx = inspectSortContext(pageEl);
  const opts = createDefaultSortOptions(ctx.defaultHasHeader);
  const keyCards = [
    buildSingleKeyCard(0, opts, "writer.sortDialog.primaryKey", () => syncAllKeys()),
    buildSingleKeyCard(1, opts, "writer.sortDialog.secondKey", () => syncAllKeys()),
    buildSingleKeyCard(2, opts, "writer.sortDialog.thirdKey", () => syncAllKeys())
  ];
  const syncAllKeys = (): void => {
    const fieldOpts = buildFieldOptionItems(ctx, opts);
    keyCards[0].refreshFields(fieldOpts, false);
    keyCards[1].refreshFields(fieldOpts, false);
    keyCards[2].refreshFields(fieldOpts, opts.keys[1].fieldIndex < 0);
  };
  syncAllKeys();
  const optBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.sortDialog.optionsBtn") });
  optBtn.dataset.objectName = "btnSortOptions";
  optBtn.addEventListener("click", () => openSortOptionsSubDialog(opts, ctx.kind === "table", syncAllKeys));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgSort";
  body.append(keyCards[0].card, keyCards[1].card, keyCards[2].card, buildHeaderRowSelector(ctx, opts, syncAllKeys), optBtn);
  openWriterFormDialog({
    title: t(ctx.kind === "table" ? "writer.sortDialog.tableTitle" : "writer.sortDialog.textTitle"),
    dialogId: "wo-sort-dialog",
    body,
    widthPx: 460,
    onConfirm: () => {
      if (applySortOptionsToPage(ctx, opts)) onMutated();
      return true;
    }
  });
}
