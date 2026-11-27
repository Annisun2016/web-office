/**
 * 「水印」对话框（waterMarkDlg）：
 * 支持无水印、图片水印（文件选择+缩放+冲蚀）、文字水印（文本/字体/字号/颜色/半透明/斜式或水平）及实时预览。
 */

import { showNativeDialogModal } from "../components/RibbonPopupMenu";
import { escapeHtmlText, openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import type { TypoWatermarkConfig } from "./typo";

const MIN_WM_FONT_PT = 5;
const MAX_WM_FONT_PT = 500;

const WM_TEXT_PRESETS_ZH = ["机密", "保密", "严禁复制", "内部资料", "CONFIDENTIAL", "DO NOT COPY"];
const WM_TEXT_PRESETS_EN = ["CONFIDENTIAL", "SECRET", "DO NOT COPY", "INTERNAL", "DRAFT"];
const WM_FONTS_ZH = ["宋体", "黑体", "微软雅黑", "Arial"];
const WM_FONTS_EN = ["Calibri", "Arial", "Times New Roman", "Georgia"];
const WM_SCALE_PRESETS = [
  { value: "100", label: "100%" },
  { value: "50", label: "50%" },
  { value: "150", label: "150%" },
  { value: "200", label: "200%" },
  { value: "500", label: "500%" }
];

function makeSelect(name: string, opts: ReadonlyArray<{ value: string; label: string }>, value: string): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.dataset.objectName = name;
  sel.style.cssText = "flex:1;height:25px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 4px;";
  for (const item of opts) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: item.value, textContent: item.label }));
  }
  sel.value = value;
  return sel;
}

function makeRow(labelText: string, ctrl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;";
  const label = Object.assign(document.createElement("span"), { textContent: labelText });
  label.style.width = "76px";
  row.append(label, ctrl);
  return row;
}

function makeRadio(groupName: string, objName: string, labelText: string, checked: boolean, onSelect: () => void): HTMLLabelElement {
  const label = document.createElement("label");
  label.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  const input = Object.assign(document.createElement("input"), { type: "radio", name: groupName, checked });
  input.dataset.objectName = objName;
  input.addEventListener("change", () => { if (input.checked) onSelect(); });
  label.append(input, document.createTextNode(labelText));
  return label;
}

function renderWatermarkPreview(box: HTMLElement, cfg: TypoWatermarkConfig): void {
  box.replaceChildren();
  if (cfg.mode === "none") {
    box.textContent = t("writer.watermarkDlg.noneMode");
    box.style.color = "#94a3b8";
    return;
  }
  if (cfg.mode === "image" && cfg.imageDataUrl) {
    const img = Object.assign(document.createElement("img"), { src: cfg.imageDataUrl });
    img.style.cssText = `max-height:70px;opacity:${cfg.washout === false ? 0.9 : 0.35};`;
    box.appendChild(img);
    return;
  }
  const span = document.createElement("span");
  span.textContent = cfg.text || "CONFIDENTIAL";
  const deg = cfg.diagonal ? -28 : 0;
  span.style.cssText = `font-family:${cfg.fontFamily};font-size:${Math.min(28, Math.max(12, cfg.fontSizePt * 0.45))}px;color:${cfg.color};opacity:${cfg.opacity};transform:rotate(${deg}deg);display:inline-block;`;
  box.appendChild(span);
}

interface ImageControls {
  box: HTMLElement;
  scaleSel: HTMLSelectElement;
  washoutChk: HTMLInputElement;
}

function buildImageSection(cfg: TypoWatermarkConfig, onChange: () => void): ImageControls {
  const box = document.createElement("div");
  box.style.cssText = "padding-left:20px;display:flex;flex-direction:column;gap:6px;";
  const pickBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.watermarkDlg.choosePictureBtn")
  });
  pickBtn.dataset.objectName = "btnSelectPicture";
  pickBtn.addEventListener("click", () => {
    const fileInput = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") { cfg.imageDataUrl = reader.result; onChange(); }
      };
      reader.readAsDataURL(file);
    });
    fileInput.click();
  });
  const scaleSel = makeSelect("cbPicZoom", WM_SCALE_PRESETS, String(cfg.zoomPercent ?? 100));
  scaleSel.addEventListener("change", () => { cfg.zoomPercent = Number.parseInt(scaleSel.value, 10) || 100; onChange(); });
  const washoutLabel = document.createElement("label");
  washoutLabel.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;";
  const washoutChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: cfg.washout !== false });
  washoutChk.dataset.objectName = "chkWashout";
  washoutChk.addEventListener("change", () => { cfg.washout = washoutChk.checked; onChange(); });
  washoutLabel.append(washoutChk, document.createTextNode(t("writer.watermarkDlg.washoutLabel")));
  box.append(makeRow(t("writer.watermarkDlg.pictureLabel"), pickBtn), makeRow(t("writer.watermarkDlg.scaleLabel"), scaleSel), washoutLabel);
  return { box, scaleSel, washoutChk };
}

interface TextControls {
  box: HTMLElement;
  textInput: HTMLInputElement;
  sizeInput: HTMLInputElement;
}

function buildWatermarkAppearanceControls(
  cfg: TypoWatermarkConfig,
  onChange: () => void
): { colorInput: HTMLInputElement; layoutSel: HTMLSelectElement; semiLabel: HTMLLabelElement } {
  const colorInput = Object.assign(document.createElement("input"), { type: "color", value: cfg.color.startsWith("#") ? cfg.color : "#c0c0c0" });
  colorInput.dataset.objectName = "btnTextColor";
  colorInput.addEventListener("input", () => { cfg.color = colorInput.value; onChange(); });

  const layoutSel = makeSelect(
    "cbLayout",
    [{ value: "diagonal", label: t("writer.watermarkDlg.diagonal") }, { value: "horizontal", label: t("writer.watermarkDlg.horizontal") }],
    cfg.diagonal ? "diagonal" : "horizontal"
  );
  layoutSel.addEventListener("change", () => { cfg.diagonal = layoutSel.value === "diagonal"; onChange(); });

  const semiChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: cfg.opacity <= 0.6 });
  semiChk.dataset.objectName = "chkSemitransparent";
  semiChk.addEventListener("change", () => { cfg.opacity = semiChk.checked ? 0.45 : 0.9; onChange(); });
  const semiLabel = document.createElement("label");
  semiLabel.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;";
  semiLabel.append(semiChk, document.createTextNode(t("writer.watermarkDlg.semitransparent")));
  return { colorInput, layoutSel, semiLabel };
}

function buildTextSection(cfg: TypoWatermarkConfig, onChange: () => void): TextControls {
  const isEn = isEnglishLocale();
  const presets = isEn ? WM_TEXT_PRESETS_EN : WM_TEXT_PRESETS_ZH;
  const fonts = isEn ? WM_FONTS_EN : WM_FONTS_ZH;
  const box = document.createElement("div");
  box.style.cssText = "padding-left:20px;display:flex;flex-direction:column;gap:6px;";
  const presetSel = makeSelect("cbTextPreset", presets.map((txt) => ({ value: txt, label: txt })), cfg.text || presets[0]);
  const textInput = Object.assign(document.createElement("input"), { type: "text", value: cfg.text || (isEn ? "CONFIDENTIAL" : "机密") });
  textInput.dataset.objectName = "leTextContent";
  textInput.style.cssText = "flex:1;height:25px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;";
  presetSel.addEventListener("change", () => { textInput.value = presetSel.value; cfg.text = presetSel.value; onChange(); });
  textInput.addEventListener("input", () => { cfg.text = textInput.value; onChange(); });

  const fontSel = makeSelect("cbFontName", fonts.map((ft) => ({ value: ft, label: ft })), cfg.fontFamily || (isEn ? "Calibri" : "宋体"));
  fontSel.addEventListener("change", () => { cfg.fontFamily = fontSel.value; onChange(); });
  const sizeInput = Object.assign(document.createElement("input"), { type: "number", value: String(cfg.fontSizePt || 48), min: "5", max: "500" });
  sizeInput.dataset.objectName = "leFontSize";
  sizeInput.style.cssText = "width:90px;height:25px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;padding:0 6px;";
  sizeInput.addEventListener("input", () => { cfg.fontSizePt = Number.parseFloat(sizeInput.value) || 48; onChange(); });

  const { colorInput, layoutSel, semiLabel } = buildWatermarkAppearanceControls(cfg, onChange);
  box.append(
    makeRow(t("writer.watermarkDlg.presetLabel"), presetSel),
    makeRow(t("writer.watermarkDlg.textLabel"), textInput),
    makeRow(t("writer.watermarkDlg.fontLabel"), fontSel),
    makeRow(t("writer.watermarkDlg.sizeLabel"), sizeInput),
    makeRow(t("writer.watermarkDlg.colorLabel"), colorInput),
    makeRow(t("writer.watermarkDlg.layoutLabel"), layoutSel),
    semiLabel
  );
  return { box, textInput, sizeInput };
}

function buildWatermarkDialogBody(cfg: TypoWatermarkConfig): { body: HTMLElement; textSection: TextControls } {
  const preview = document.createElement("div");
  preview.dataset.objectName = "watermarkPreview";
  preview.style.cssText = "height:84px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;display:flex;align-items:center;justify-content:center;overflow:hidden;";
  const refresh = (): void => renderWatermarkPreview(preview, cfg);
  const picSection = buildImageSection(cfg, refresh);
  const textSection = buildTextSection(cfg, refresh);
  const syncVisibility = (): void => {
    picSection.box.style.opacity = cfg.mode === "image" ? "1" : "0.55";
    textSection.box.style.opacity = cfg.mode === "text" ? "1" : "0.55";
    refresh();
  };
  syncVisibility();
  const body = document.createElement("div");
  body.dataset.objectName = "waterMarkDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(
    makeRadio("wmMode", "rdoNone", t("writer.watermarkDlg.noneMode"), cfg.mode === "none", () => { cfg.mode = "none"; syncVisibility(); }),
    makeRadio("wmMode", "rdoPicture", t("writer.watermarkDlg.pictureMode"), cfg.mode === "image", () => { cfg.mode = "image"; syncVisibility(); }),
    picSection.box,
    makeRadio("wmMode", "rdoText", t("writer.watermarkDlg.textMode"), cfg.mode === "text", () => { cfg.mode = "text"; syncVisibility(); }),
    textSection.box,
    preview
  );
  return { body, textSection };
}

function validateWatermarkConfirm(cfg: TypoWatermarkConfig, textSection: TextControls): boolean {
  if (cfg.mode !== "text") return true;
  if (!textSection.textInput.value.trim()) {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(t("writer.watermarkDlg.emptyTextError"))}</p>`);
    return false;
  }
  const pt = Number.parseFloat(textSection.sizeInput.value);
  if (!Number.isFinite(pt) || pt < MIN_WM_FONT_PT || pt > MAX_WM_FONT_PT) {
    showNativeDialogModal(t("writer.common.appTitle"), `<p>${escapeHtmlText(t("writer.watermarkDlg.fontSizeRangeError"))}</p>`);
    return false;
  }
  cfg.text = textSection.textInput.value.trim();
  cfg.fontSizePt = pt;
  return true;
}

/** 验证并打开对照原版的「水印」设置对话框，输出结构化 `TypoWatermarkConfig`。 */
export function openWriterWatermarkDialog(
  initial: TypoWatermarkConfig | undefined,
  onApply: (config: TypoWatermarkConfig) => void
): void {
  const isEn = isEnglishLocale();
  const cfg: TypoWatermarkConfig = {
    mode: initial?.mode ?? "text",
    text: initial?.text ?? (isEn ? "CONFIDENTIAL" : "机密"),
    fontFamily: initial?.fontFamily ?? (isEn ? "Calibri" : "宋体"),
    fontSizePt: initial?.fontSizePt ?? 48,
    color: initial?.color ?? "#c0c0c0",
    diagonal: initial?.diagonal ?? true,
    opacity: initial?.opacity ?? 0.45,
    imageDataUrl: initial?.imageDataUrl,
    zoomPercent: initial?.zoomPercent ?? 100,
    washout: initial?.washout ?? true
  };
  const { body, textSection } = buildWatermarkDialogBody(cfg);
  openWriterFormDialog({
    title: t("writer.watermarkDlg.title"),
    dialogId: "wo-watermark-dialog",
    body,
    widthPx: 410,
    onConfirm: () => {
      if (!validateWatermarkConfirm(cfg, textSection)) return false;
      onApply(cfg);
      return true;
    }
  });
}
