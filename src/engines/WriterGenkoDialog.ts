/**
 * 「稿纸设置」对话框（DlgGenkoSetting）：
 * 支持启用稿纸、方格/行线/外框式样、20×20 / 20×25 / 10×20 / 20×15 四种网格、颜色、纸张方向、首尾及标点溢出控制。
 */

import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import type { TypoGenkoConfig } from "./typo";

const GENKO_GRID_SPECS: ReadonlyArray<{ id: string; rows: number; cols: number; labelKey: string }> = [
  { id: "20x20", rows: 20, cols: 20, labelKey: "writer.genkoDlg.grid20x20" },
  { id: "20x25", rows: 20, cols: 25, labelKey: "writer.genkoDlg.grid20x25" },
  { id: "10x20", rows: 10, cols: 20, labelKey: "writer.genkoDlg.grid10x20" },
  { id: "20x15", rows: 20, cols: 15, labelKey: "writer.genkoDlg.grid20x15" }
];

export interface GenkoDialogResult extends TypoGenkoConfig {
  orientation: "portrait" | "landscape";
  isKinsokuEnabled: boolean;
  isPunctOverflowAllowed: boolean;
}

function makeSelect(name: string, opts: ReadonlyArray<readonly [string, string]>, value: string): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.dataset.objectName = name;
  sel.style.cssText = "width:170px;height:25px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;";
  for (const [val, label] of opts) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: label }));
  }
  sel.value = value;
  return sel;
}

function makeRow(labelText: string, ctrl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrl);
  return row;
}

function makeCheck(name: string, labelText: string, checked: boolean): { row: HTMLLabelElement; input: HTMLInputElement } {
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  const input = Object.assign(document.createElement("input"), { type: "checkbox", checked });
  input.dataset.objectName = name;
  row.append(input, document.createTextNode(labelText));
  return { row, input };
}

interface GenkoFormHandles {
  body: HTMLElement;
  readResult: () => GenkoDialogResult;
}

function buildGenkoDialogBody(initial: TypoGenkoConfig | undefined, currentOrientation: "portrait" | "landscape"): GenkoFormHandles {
  const curGrid = `${initial?.rows ?? 20}x${initial?.cols ?? 20}`;
  const enableChk = makeCheck("cbEnableGenko", t("writer.genkoDlg.enableLabel"), Boolean(initial?.enabled));
  const styleSel = makeSelect("cmbGenkoStyle", [["square", t("writer.genkoDlg.styleSquare")], ["line", t("writer.genkoDlg.styleLine")], ["border", t("writer.genkoDlg.styleBorder")]], initial?.style ?? "square");
  const specSel = makeSelect("cmbGenkoSpec", GENKO_GRID_SPECS.map((sp) => [sp.id, t(sp.labelKey)]), GENKO_GRID_SPECS.some((sp) => sp.id === curGrid) ? curGrid : "20x20");
  const colorInput = Object.assign(document.createElement("input"), { type: "color", value: initial?.color ?? "#16a34a" });
  colorInput.dataset.objectName = "cmbGenkoColor";
  const orientSel = makeSelect("cmbGenkoOrient", [["portrait", t("writer.genkoDlg.orientPortrait")], ["landscape", t("writer.genkoDlg.orientLandscape")]], currentOrientation);
  const kinsokuChk = makeCheck("cbGenkoKinsoku", t("writer.genkoDlg.kinsokuLabel"), true);
  const overflowChk = makeCheck("cbGenkoPunctOverflow", t("writer.genkoDlg.punctOverflowLabel"), true);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgGenkoSetting";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(enableChk.row, makeRow(t("writer.genkoDlg.styleLabel"), styleSel), makeRow(t("writer.genkoDlg.specLabel"), specSel), makeRow(t("writer.genkoDlg.colorLabel"), colorInput), makeRow(t("writer.genkoDlg.orientLabel"), orientSel), kinsokuChk.row, overflowChk.row);
  return {
    body,
    readResult: () => {
      const picked = GENKO_GRID_SPECS.find((sp) => sp.id === specSel.value) ?? GENKO_GRID_SPECS[0];
      return {
        enabled: enableChk.input.checked, style: styleSel.value as TypoGenkoConfig["style"], rows: picked.rows, cols: picked.cols,
        color: colorInput.value, orientation: orientSel.value as "portrait" | "landscape",
        isKinsokuEnabled: kinsokuChk.input.checked, isPunctOverflowAllowed: overflowChk.input.checked
      };
    }
  };
}

/** 打开对照原版的「稿纸设置」对话框，确认后更新文档 `TypoGenkoConfig`。 */
export function openWriterGenkoSettingDialog(
  initial: TypoGenkoConfig | undefined,
  currentOrientation: "portrait" | "landscape",
  onApply: (result: GenkoDialogResult) => void
): void {
  const handles = buildGenkoDialogBody(initial, currentOrientation);
  openWriterFormDialog({
    title: t("writer.genkoDlg.title"),
    dialogId: "wo-genko-dialog",
    body: handles.body,
    widthPx: 360,
    onConfirm: () => {
      onApply(handles.readResult());
      return true;
    }
  });
}
