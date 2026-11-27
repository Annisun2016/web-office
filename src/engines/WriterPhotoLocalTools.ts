/**
 * 本地图片工具箱（图片压缩、全部旋转、文字水印、滤镜、格式转换导出、打印、红框标注）与专注写作/拼写词典语言设置。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { getActivePictureElement } from "./WriterObjectAndTableEngine";

const PHOTO_FILTER_CSS: Readonly<Record<string, string>> = {
  none: "",
  warm: "sepia(28%) saturate(135%) brightness(104%)",
  cool: "hue-rotate(14deg) saturate(115%) contrast(106%)",
  sepia: "sepia(82%) contrast(96%)",
  vintage: "grayscale(100%) contrast(135%)"
};

function renderImageToCanvas(imgEl: HTMLImageElement): HTMLCanvasElement {
  const wPx = Math.max(16, imgEl.naturalWidth || imgEl.width || 200);
  const hPx = Math.max(16, imgEl.naturalHeight || imgEl.height || 140);
  const canvas = Object.assign(document.createElement("canvas"), { width: wPx, height: hPx });
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, wPx, hPx);
    try { ctx.drawImage(imgEl, 0, 0, wPx, hPx); } catch { ctx.fillRect(0, 0, wPx, hPx); }
  }
  return canvas;
}

function compressActiveImage(imgEl: HTMLImageElement): void {
  const canvas = renderImageToCanvas(imgEl);
  imgEl.src = canvas.toDataURL("image/jpeg", 0.75);
  imgEl.dataset.woCompressed = "1";
  showCommandExecutionToast(t("writer.photoTools.compressedToast"));
}

function openPhotoWatermarkDialog(imgEl: HTMLImageElement): void {
  const inp = Object.assign(document.createElement("input"), {
    type: "text",
    name: "watermarkText",
    value: t("writer.photoTools.watermarkDefault"),
    style: "flex:1;height:24px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;"
  });
  const body = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:8px;font-size:12px;" });
  body.dataset.objectName = "PhotoWatermarkDlg";
  body.append(document.createTextNode(t("writer.photoTools.watermarkTextLabel")), inp);
  openWriterFormDialog({
    title: t("writer.photoTools.watermarkTitle"),
    dialogId: "wo-photo-watermark-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const canvas = renderImageToCanvas(imgEl);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.save();
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(-Math.PI / 6);
        ctx.font = `bold ${Math.max(14, Math.round(canvas.width / 10))}px sans-serif`;
        ctx.fillStyle = "rgba(220, 38, 38, 0.36)";
        ctx.textAlign = "center";
        ctx.fillText(inp.value.trim() || "WATERMARK", 0, 0);
        ctx.restore();
      }
      imgEl.src = canvas.toDataURL("image/png");
      imgEl.dataset.woWatermarked = "1";
      showCommandExecutionToast(t("writer.photoTools.watermarkAppliedToast"));
      return true;
    }
  });
}

function openPhotoFilterDialog(imgEl: HTMLImageElement): void {
  const sel = document.createElement("select");
  sel.name = "photoFilterPreset";
  sel.style.cssText = "flex:1;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  const opts: ReadonlyArray<readonly [string, string]> = [
    ["none", "writer.photoTools.filterNone"],
    ["warm", "writer.photoTools.filterWarm"],
    ["cool", "writer.photoTools.filterCool"],
    ["sepia", "writer.photoTools.filterSepia"],
    ["vintage", "writer.photoTools.filterVintage"]
  ];
  for (const [val, key] of opts) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: t(key), selected: val === "warm" }));
  }
  const body = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:8px;font-size:12px;" });
  body.dataset.objectName = "PhotoFilterDlg";
  body.append(document.createTextNode(t("writer.photoTools.filterLabel")), sel);
  openWriterFormDialog({
    title: t("writer.photoTools.filterTitle"),
    dialogId: "wo-photo-filter-dialog",
    body,
    widthPx: 320,
    onConfirm: () => {
      imgEl.style.filter = PHOTO_FILTER_CSS[sel.value] ?? "";
      imgEl.dataset.woFilterPreset = sel.value;
      showCommandExecutionToast(t("writer.photoTools.filterAppliedToast"));
      return true;
    }
  });
}

function openPhotoFormatConvertDialog(imgEl: HTMLImageElement): void {
  const sel = document.createElement("select");
  sel.name = "photoConvertMime";
  sel.style.cssText = "flex:1;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  for (const [mime, ext] of [["image/png", "PNG"], ["image/jpeg", "JPEG"], ["image/webp", "WebP"]] as const) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: `${mime}|${ext}`, textContent: ext }));
  }
  const body = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:8px;font-size:12px;" });
  body.dataset.objectName = "PhotoConvertDlg";
  body.append(document.createTextNode(t("writer.photoTools.convertFormatLabel")), sel);
  openWriterFormDialog({
    title: t("writer.photoTools.convertTitle"),
    dialogId: "wo-photo-convert-dialog",
    body,
    widthPx: 320,
    onConfirm: () => {
      const [mime, ext] = sel.value.split("|");
      const canvas = renderImageToCanvas(imgEl);
      const dataUrl = canvas.toDataURL(mime, 0.92);
      const link = Object.assign(document.createElement("a"), { href: dataUrl, download: `converted-image.${ext.toLowerCase()}` });
      link.click();
      showCommandExecutionToast(t("writer.photoTools.convertExportedToast", { fmt: ext }));
      return true;
    }
  });
}

function openSpellcheckLanguageDialog(pageEl: HTMLElement): void {
  const sel = document.createElement("select");
  sel.name = "spellLangSelect";
  sel.style.cssText = "flex:1;height:26px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  for (const [code, label] of [["zh-CN", "zh-CN (Simplified Chinese)"], ["en-US", "en-US (United States)"], ["en-GB", "en-GB (United Kingdom)"]] as const) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: code, textContent: label, selected: pageEl.lang === code }));
  }
  const body = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:8px;font-size:12px;" });
  body.dataset.objectName = "SpellLanguageDlg";
  body.append(document.createTextNode(t("writer.photoTools.spellLangLabel")), sel);
  openWriterFormDialog({
    title: t("writer.photoTools.spellLangTitle"),
    dialogId: "wo-spell-lang-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      pageEl.lang = sel.value;
      pageEl.spellcheck = true;
      showCommandExecutionToast(t("writer.photoTools.spellLangSavedToast", { lang: sel.value }));
      return true;
    }
  });
}

/** 处理图片本地工具箱与拼写检查语言设置。 */
export function applyPhotoLocalAndMiscCommand(pageEl: HTMLElement, norm: string): boolean {
  if (norm === "setspellchecklanguagecommand") {
    openSpellcheckLanguageDialog(pageEl);
    return true;
  }
  if (norm === "app_photonewbatchapp_picturetools_allrotation") {
    const imgs = Array.from(pageEl.querySelectorAll<HTMLElement>("img"));
    imgs.forEach((img) => {
      const next = ((Number.parseInt(img.dataset.woDeg ?? "0", 10) || 0) + 90) % 360;
      img.dataset.woDeg = String(next);
      img.style.transform = `rotate(${next}deg)`;
    });
    showCommandExecutionToast(t("writer.photoTools.rotatedAllToast", { count: imgs.length }));
    return true;
  }
  const activeImg = getActivePictureElement(pageEl);
  if (!activeImg) return false;
  if (norm === "app_photobatchcompress") { compressActiveImage(activeImg); return true; }
  if (norm === "photowatermarklite_pictool" || norm === "app_photowatermark") { openPhotoWatermarkDialog(activeImg); return true; }
  if (norm === "app_photofilter" || norm === "app_photofilter_intl" || norm === "picturecolor") { openPhotoFilterDialog(activeImg); return true; }
  if (norm === "app_photoconvert_menu" || norm === "app_photoconvert_menu_intl") { openPhotoFormatConvertDialog(activeImg); return true; }
  if (norm === "app_photoeditapp_menu" || norm === "photoeditapplite_menu") {
    activeImg.style.outline = activeImg.style.outline ? "" : "3px solid #dc2626";
    activeImg.style.outlineOffset = "2px";
    showCommandExecutionToast(t("writer.photoTools.annotateAppliedToast"));
    return true;
  }
  if (norm === "app_photoprintapp") { window.print(); return true; }
  return false;
}
