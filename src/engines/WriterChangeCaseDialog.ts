import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { getSelectedBlockElements, peekWriterRange, restoreWriterSelection, setSavedWriterRange } from "./WriterSelectionEngine";

export type ChangeCaseMode =
  | "sentence"
  | "lower"
  | "upper"
  | "title"
  | "toggle"
  | "halfWidth"
  | "fullWidth"
  | "katakana"
  | "hiragana";

const HALF_TO_FULL_KATAKANA: Readonly<Record<string, string>> = {
  "｡": "。", "｢": "「", "｣": "」", "､": "、", "･": "・", "ｦ": "ヲ", "ｧ": "ァ", "ｨ": "ィ",
  "ｩ": "ゥ", "ｪ": "ェ", "ｫ": "ォ", "ｬ": "ャ", "ｭ": "ュ", "ｮ": "ョ", "ｯ": "ッ", "ｰ": "ー",
  "ｱ": "ア", "ｲ": "イ", "ｳ": "ウ", "ｴ": "エ", "ｵ": "オ", "ｶ": "カ", "ｷ": "キ", "ｸ": "ク",
  "ｹ": "ケ", "ｺ": "コ", "ｻ": "サ", "ｼ": "シ", "ｽ": "ス", "ｾ": "セ", "ｿ": "ソ", "ﾀ": "タ",
  "ﾁ": "チ", "ﾂ": "ツ", "ﾃ": "テ", "ﾄ": "ト", "ﾅ": "ナ", "ﾆ": "ニ", "ﾇ": "ヌ", "ﾈ": "ネ",
  "ﾉ": "ノ", "ﾊ": "ハ", "ﾋ": "ヒ", "ﾌ": "フ", "ﾍ": "ヘ", "ﾎ": "ホ", "ﾏ": "マ", "ﾐ": "ミ",
  "ﾑ": "ム", "ﾒ": "メ", "ﾓ": "モ", "ﾔ": "ヤ", "ﾕ": "ユ", "ﾖ": "ヨ", "ﾗ": "ラ", "ﾘ": "リ",
  "ﾙ": "ル", "ﾚ": "レ", "ﾛ": "ロ", "ﾜ": "ワ", "ﾝ": "ン"
};

const FULL_TO_HALF_KATAKANA: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(HALF_TO_FULL_KATAKANA).map(([half, full]) => [full, half])
);

const CASE_CYCLE_ORDER: readonly ChangeCaseMode[] = ["upper", "lower", "title"];
let cycleStepIndex = 0;

function toHalfWidthText(rawText: string): string {
  let out = "";
  for (const ch of rawText) {
    if (ch === "\u3000") out += " ";
    else if (ch.charCodeAt(0) >= 0xff01 && ch.charCodeAt(0) <= 0xff5e) out += String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
    else if (FULL_TO_HALF_KATAKANA[ch]) out += FULL_TO_HALF_KATAKANA[ch];
    else out += ch;
  }
  return out;
}

function toFullWidthText(rawText: string): string {
  let out = "";
  for (const ch of rawText) {
    if (ch === " ") out += "\u3000";
    else if (ch.charCodeAt(0) >= 0x0021 && ch.charCodeAt(0) <= 0x007e) out += String.fromCharCode(ch.charCodeAt(0) + 0xfee0);
    else if (HALF_TO_FULL_KATAKANA[ch]) out += HALF_TO_FULL_KATAKANA[ch];
    else out += ch;
  }
  return out;
}

function toKatakanaText(rawText: string): string {
  let out = "";
  for (const ch of rawText) {
    const code = ch.charCodeAt(0);
    if (code >= 0x3041 && code <= 0x3096) out += String.fromCharCode(code + 0x60);
    else if (HALF_TO_FULL_KATAKANA[ch]) out += HALF_TO_FULL_KATAKANA[ch];
    else out += ch;
  }
  return out;
}

function toHiraganaText(rawText: string): string {
  let out = "";
  for (const rawCh of rawText) {
    const ch = HALF_TO_FULL_KATAKANA[rawCh] ?? rawCh;
    const code = ch.charCodeAt(0);
    if (code >= 0x30a1 && code <= 0x30f6) out += String.fromCharCode(code - 0x60);
    else out += ch;
  }
  return out;
}

export function convertTextByCaseMode(rawText: string, mode: ChangeCaseMode): string {
  if (mode === "lower") return rawText.toLowerCase();
  if (mode === "upper") return rawText.toUpperCase();
  if (mode === "sentence") {
    return rawText.toLowerCase().replace(/(^|[.!?。！？]\s+)([a-z])/g, (_full, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`);
  }
  if (mode === "title") {
    return rawText.toLowerCase().replace(/\b([a-z])/g, (letter) => letter.toUpperCase());
  }
  if (mode === "toggle") {
    return Array.from(rawText).map((ch) => (ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? ch.toLowerCase() : ch.toUpperCase())).join("");
  }
  if (mode === "halfWidth") return toHalfWidthText(rawText);
  if (mode === "fullWidth") return toFullWidthText(rawText);
  if (mode === "katakana") return toKatakanaText(rawText);
  return toHiraganaText(rawText);
}

function resolveCaseTargetRange(pageEl: HTMLElement): Range | null {
  const cur = peekWriterRange(pageEl) ?? restoreWriterSelection(pageEl);
  if (!cur.collapsed) return cur;
  const blk = getSelectedBlockElements(pageEl)[0];
  if (!blk) return null;
  const range = document.createRange();
  range.selectNodeContents(blk);
  return range;
}

interface CaseTextSlice {
  node: Text;
  startOff: number;
  endOff: number;
  text: string;
}

function replaceTextSlicesAndBuildRange(
  slices: readonly CaseTextSlice[],
  combined: string,
  converted: string
): Range {
  const rebuilt = document.createRange();
  if (converted.length === combined.length) {
    let cursor = 0;
    for (const slice of slices) {
      const piece = converted.slice(cursor, cursor + slice.text.length);
      slice.node.replaceData(slice.startOff, slice.endOff - slice.startOff, piece);
      cursor += slice.text.length;
    }
    const lastSlice = slices[slices.length - 1];
    rebuilt.setStart(slices[0].node, slices[0].startOff);
    rebuilt.setEnd(lastSlice.node, lastSlice.startOff + lastSlice.text.length);
    return rebuilt;
  }
  slices[0].node.replaceData(slices[0].startOff, slices[0].endOff - slices[0].startOff, converted);
  for (let i = 1; i < slices.length; i += 1) slices[i].node.replaceData(slices[i].startOff, slices[i].endOff - slices[i].startOff, "");
  rebuilt.setStart(slices[0].node, slices[0].startOff);
  rebuilt.setEnd(slices[0].node, slices[0].startOff + converted.length);
  return rebuilt;
}

export function applyCaseModeToSelection(pageEl: HTMLElement, mode: ChangeCaseMode): boolean {
  const targetRange = resolveCaseTargetRange(pageEl);
  if (!targetRange) return false;
  const root = targetRange.commonAncestorContainer;
  const textNodes: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) {
    textNodes.push(root as Text);
  } else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (targetRange.intersectsNode(node)) textNodes.push(node);
    }
  }
  const slices = textNodes.map((node) => {
    const startOff = node === targetRange.startContainer ? targetRange.startOffset : 0;
    const endOff = node === targetRange.endContainer ? targetRange.endOffset : node.data.length;
    return { node, startOff, endOff, text: node.data.slice(startOff, endOff) };
  }).filter((slice) => slice.endOff > slice.startOff);
  if (slices.length === 0) return false;

  const combined = slices.map((slice) => slice.text).join("");
  const converted = convertTextByCaseMode(combined, mode);
  const rebuiltRange = replaceTextSlicesAndBuildRange(slices, combined, converted);
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && pageEl.contains(sel.anchorNode)) {
    sel.removeAllRanges();
    sel.addRange(rebuiltRange);
  }
  setSavedWriterRange(rebuiltRange);
  return true;
}

export function cycleSelectionCaseByShortcut(pageEl: HTMLElement): boolean {
  const sample = resolveCaseTargetRange(pageEl)?.toString() ?? "";
  let pickedIdx = cycleStepIndex % CASE_CYCLE_ORDER.length;
  for (let i = 0; i < CASE_CYCLE_ORDER.length; i += 1) {
    const candidateIdx = (cycleStepIndex + i) % CASE_CYCLE_ORDER.length;
    if (!sample || convertTextByCaseMode(sample, CASE_CYCLE_ORDER[candidateIdx]) !== sample) {
      pickedIdx = candidateIdx;
      break;
    }
  }
  const mode = CASE_CYCLE_ORDER[pickedIdx];
  cycleStepIndex = (pickedIdx + 1) % CASE_CYCLE_ORDER.length;
  const isApplied = applyCaseModeToSelection(pageEl, mode);
  if (isApplied) showCommandExecutionToast(t("writer.changeCaseDialog.appliedToast"));
  return isApplied;
}

export function openWriterChangeCaseDialog(pageEl: HTMLElement, onMutated: () => void): void {
  let selectedMode: ChangeCaseMode = "sentence";
  const body = document.createElement("div");
  body.dataset.objectName = "ChangeCaseDlg";
  const grid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;font-size:12px;" });
  const options: ReadonlyArray<{ obj: string; mode: ChangeCaseMode; key: string }> = [
    { obj: "rbSentencecase", mode: "sentence", key: "writer.changeCaseDialog.sentence" },
    { obj: "rbHalfWidth", mode: "halfWidth", key: "writer.changeCaseDialog.halfWidth" },
    { obj: "rbLowercase", mode: "lower", key: "writer.changeCaseDialog.lower" },
    { obj: "rbFullWidth", mode: "fullWidth", key: "writer.changeCaseDialog.fullWidth" },
    { obj: "rbUppercase", mode: "upper", key: "writer.changeCaseDialog.upper" },
    { obj: "rbKatakana", mode: "katakana", key: "writer.changeCaseDialog.katakana" },
    { obj: "rbTitleCase", mode: "title", key: "writer.changeCaseDialog.titleCase" },
    { obj: "rbHiragana", mode: "hiragana", key: "writer.changeCaseDialog.hiragana" },
    { obj: "rbToggleCase", mode: "toggle", key: "writer.changeCaseDialog.toggle" }
  ];
  options.forEach((opt) => {
    const lbl = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;cursor:pointer;" });
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "woChangeCaseMode", value: opt.mode, checked: opt.mode === selectedMode });
    radio.dataset.objectName = opt.obj;
    radio.addEventListener("change", () => { if (radio.checked) selectedMode = opt.mode; });
    lbl.append(radio, document.createTextNode(t(opt.key)));
    grid.appendChild(lbl);
  });
  body.appendChild(grid);
  openWriterFormDialog({
    title: t("writer.changeCaseDialog.title"),
    dialogId: "wo-change-case-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      if (applyCaseModeToSelection(pageEl, selectedMode)) {
        onMutated();
        showCommandExecutionToast(t("writer.changeCaseDialog.appliedToast"));
      }
      return true;
    }
  });
}
