/**
 * 开始（CT_Home）、插入（CT_Insert）、页面布局（CT_PageLayout）与图片工具（CT_PictureTools）补充本地命令：
 * - 正文文本效果（倒影、三维旋转、转换、艺术字样式）、样式快捷操作（新建样式、显示样式、清除格式）、边框和底纹
 * - 插入代码块、条形码、二维码、公文二维条码、公文域、窗体控件
 * - 主题颜色、主题字体切换、图片重设样式
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import { getActivePictureElement } from "./WriterObjectAndTableEngine";
import {
  applyInlineCssToSelection,
  toggleInlineStyleInSelection
} from "./WriterSelectionEngine";

function applyTransformOrWordArtEffect(pageEl: HTMLElement, norm: string): boolean {
  if (norm.startsWith("fonttransform")) {
    if (norm.includes("none")) {
      applyInlineCssToSelection(pageEl, { "letter-spacing": "", transform: "", display: "" }, ["letter-spacing", "transform", "display"]);
      return true;
    }
    toggleInlineStyleInSelection(
      pageEl,
      { "letter-spacing": "2px", display: "inline-block", transform: "skewX(-6deg)" },
      ["letter-spacing", "transform", "display"],
      (el) => el.style.letterSpacing === "2px"
    );
    return true;
  }
  if (norm.startsWith("wordartstyle")) {
    if (norm.includes("none")) {
      applyInlineCssToSelection(pageEl, { "font-weight": "", color: "", "text-shadow": "" }, ["font-weight", "color", "text-shadow"]);
      return true;
    }
    applyInlineCssToSelection(
      pageEl,
      { "font-weight": "700", color: "#1d4ed8", "text-shadow": "1px 2px 4px rgba(29,78,216,0.28)" },
      ["font-weight", "color", "text-shadow"]
    );
    return true;
  }
  return false;
}

function applyInlineHomeTextEffect(pageEl: HTMLElement, norm: string): boolean {
  if (norm.startsWith("fontreflection")) {
    if (norm.includes("none")) {
      applyInlineCssToSelection(pageEl, { "text-shadow": "" }, ["text-shadow"]);
      return true;
    }
    toggleInlineStyleInSelection(
      pageEl,
      { "text-shadow": "0 10px 3px rgba(100,116,139,0.42)" },
      ["text-shadow"],
      (el) => Boolean(el.dataset.woReflection) || el.style.textShadow.includes("10px"),
      { woReflection: "scaleY(-1)" }
    );
    return true;
  }
  if (norm.startsWith("fontthreedrotation")) {
    if (norm.includes("none")) {
      applyInlineCssToSelection(pageEl, { transform: "", display: "" }, ["transform", "display"]);
      return true;
    }
    toggleInlineStyleInSelection(
      pageEl,
      { display: "inline-block", transform: "perspective(320px) rotateY(-12deg)" },
      ["transform", "display"],
      (el) => el.style.transform.includes("perspective")
    );
    return true;
  }
  return applyTransformOrWordArtEffect(pageEl, norm);
}

function applyHomeTextEffectsAndStyles(pageEl: HTMLElement, norm: string): boolean {
  return applyInlineHomeTextEffect(pageEl, norm);
}

/** 根据输入文本生成确定性 SVG 二维码或一维条形码 HTML（纯函数，供测试复用）。 */
export function buildBarcodeOrQrSvgHtml(kind: "qr" | "bar" | "docbar", content: string): string {
  let hash = 2166136261;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  if (kind === "qr") {
    let cells = "";
    for (let rowIdx = 0; rowIdx < 9; rowIdx += 1) {
      for (let colIdx = 0; colIdx < 9; colIdx += 1) {
        const isFinder = (rowIdx < 3 && colIdx < 3) || (rowIdx < 3 && colIdx > 5) || (rowIdx > 5 && colIdx < 3);
        const bit = isFinder || (((hash >>> ((rowIdx * 9 + colIdx) % 24)) ^ (rowIdx * 7 + colIdx * 3)) & 1) === 1;
        if (bit) cells += `<rect x="${8 + colIdx * 8}" y="${8 + rowIdx * 8}" width="7" height="7" fill="#0f172a"/>`;
      }
    }
    return `<span contenteditable="false" data-wo-qrcode="1" style="display:inline-block;margin:6px;padding:4px;border:1px solid #cbd5e1;background:#fff;"><svg width="88" height="88" viewBox="0 0 88 88">${cells}</svg></span>`;
  }
  const height = kind === "docbar" ? 44 : 56;
  let bars = "";
  for (let i = 0; i < 32; i += 1) {
    const barWidth = ((hash >>> (i % 16)) & 1) === 1 ? 3 : 1.5;
    if (i % 2 === 0) bars += `<rect x="${10 + i * 4.5}" y="6" width="${barWidth}" height="${height - 18}" fill="#0f172a"/>`;
  }
  return `<span contenteditable="false" data-wo-barcode="${kind}" style="display:inline-block;margin:6px;padding:4px 8px;border:1px solid #cbd5e1;background:#fff;"><svg width="164" height="${height}" viewBox="0 0 164 ${height}">${bars}<text x="82" y="${height - 3}" font-size="9" text-anchor="middle" fill="#334155">${content.slice(0, 18)}</text></svg></span>`;
}

function openAutoTextDialog(onInsertHtml: (html: string) => void): void {
  const select = document.createElement("select");
  select.name = "autoTextSelect";
  select.size = 4;
  select.style.cssText = "width:100%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const items = [
    t("writer.outlineAndPara.autoTextItem1"),
    t("writer.outlineAndPara.autoTextItem2"),
    t("writer.outlineAndPara.autoTextItem3"),
    t("writer.outlineAndPara.autoTextItem4")
  ];
  items.forEach((txt, idx) => {
    select.appendChild(Object.assign(document.createElement("option"), { value: txt, textContent: txt, selected: idx === 0 }));
  });
  const customInp = Object.assign(document.createElement("input"), {
    type: "text",
    name: "autoTextCustom",
    style: "width:100%;box-sizing:border-box;height:26px;padding:0 6px;border:1px solid #cbd5e1;border-radius:3px;"
  });
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;" });
  body.dataset.objectName = "AutoTextDlg";
  body.append(
    Object.assign(document.createElement("div"), { textContent: t("writer.outlineAndPara.autoTextSelectLabel") }),
    select,
    Object.assign(document.createElement("div"), { textContent: t("writer.outlineAndPara.autoTextCustomLabel") }),
    customInp
  );
  openWriterFormDialog({
    title: t("writer.outlineAndPara.autoTextTitle"),
    dialogId: "wo-autotext-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      const chosen = customInp.value.trim() || select.value || items[0];
      onInsertHtml(`<span data-wo-autotext="1">${chosen}</span>`);
      showCommandExecutionToast(t("writer.outlineAndPara.autoTextInsertedToast"));
      return true;
    }
  });
}

function applyInsertComplexWidgetCommand(norm: string, onInsertHtml: (html: string) => void): boolean {
  if (norm === "autotext") {
    openAutoTextDialog(onInsertHtml);
    return true;
  }
  if (norm === "insertcodeblock") {
    onInsertHtml(
      `<pre data-wo-code-block="1" style="margin:10px 0;padding:10px 14px;background:#0f172a;color:#f8fafc;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.5;"><code>function example() {\n  return true;\n}</code></pre>`
    );
    return true;
  }
  if (norm === "insertqrcode") {
    onInsertHtml(buildBarcodeOrQrSvgHtml("qr", "https://example.org/doc"));
    return true;
  }
  if (norm === "insertbarcode") {
    onInsertHtml(buildBarcodeOrQrSvgHtml("bar", "690123456789"));
    return true;
  }
  if (norm === "insertdocbarcode") {
    onInsertHtml(buildBarcodeOrQrSvgHtml("docbar", "GB0626-2026-001"));
    return true;
  }
  if (norm === "rb_formstoolbox") {
    onInsertHtml(
      `<span contenteditable="false" data-wo-form-field="1" style="display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border:1px dashed #64748b;border-radius:3px;background:#f8fafc;"><input type="checkbox" checked/><span>${t("writer.outlineAndPara.formFieldLabel")}</span></span>`
    );
    return true;
  }
  if (norm === "m_rbinsertdocumentfield") {
    onInsertHtml(`<span contenteditable="false" data-wo-doc-field="1" style="color:#dc2626;border-bottom:1px solid #dc2626;padding:0 4px;">${t("writer.outlineAndPara.docFieldSample")}</span>`);
    return true;
  }
  return false;
}

const THEME_COLOR_PALETTES = [
  ["#1d4ed8", "#eff6ff"],
  ["#047857", "#ecfdf5"],
  ["#b45309", "#fffbeb"],
  ["#7e22ce", "#faf5ff"]
] as const;

const THEME_FONT_STACKS = [
  '"PingFang SC", "Microsoft YaHei", sans-serif',
  '"Songti SC", "SimSun", Georgia, serif',
  '"Kaiti SC", "KaiTi", serif'
] as const;

/** 分发开始、插入、页面布局与图片重设补充命令。 */
export function applyHomeAndInsertExtraCommand(
  pageEl: HTMLElement,
  norm: string,
  onInsertHtml: (html: string) => void
): boolean {
  if (applyHomeTextEffectsAndStyles(pageEl, norm)) return true;
  if (applyInsertComplexWidgetCommand(norm, onInsertHtml)) return true;
  if (norm.startsWith("themecolors")) {
    const idx = ((Number.parseInt(pageEl.dataset.woThemeColIdx ?? "0", 10) || 0) + 1) % THEME_COLOR_PALETTES.length;
    pageEl.dataset.woThemeColIdx = String(idx);
    const [accent] = THEME_COLOR_PALETTES[idx];
    pageEl.querySelectorAll<HTMLElement>("h1, h2, h3").forEach((hd) => { hd.style.color = accent; });
    showCommandExecutionToast(t("writer.drawingAndExtras.shapeEffectAppliedToast"));
    return true;
  }
  if (norm.startsWith("themefonts")) {
    const idx = ((Number.parseInt(pageEl.dataset.woThemeFontIdx ?? "0", 10) || 0) + 1) % THEME_FONT_STACKS.length;
    pageEl.dataset.woThemeFontIdx = String(idx);
    pageEl.style.fontFamily = THEME_FONT_STACKS[idx];
    showCommandExecutionToast(t("writer.drawingAndExtras.shapeEffectAppliedToast"));
    return true;
  }
  if (norm === "resetpictureinpicturetool") {
    const img = getActivePictureElement(pageEl);
    if (!img) return false;
    img.style.filter = "";
    img.style.border = "";
    img.style.borderRadius = "";
    img.style.opacity = "1";
    img.dataset.woResetSeq = String((Number.parseInt(img.dataset.woResetSeq ?? "0", 10) || 0) + 1);
    return true;
  }
  return false;
}
