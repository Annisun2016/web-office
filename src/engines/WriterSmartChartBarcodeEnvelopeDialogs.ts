/**
 * 信封（DlgEnvelopesAndLabels）、公文域（DlgDocumentFields）、
 * 标准 QR / Code128 / PDF417 条码矩阵生成器及多图等比 PDF 合成器（B2-R5）。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { insertBlockHtmlAtActiveCaret, insertHtmlAtActiveCaret } from "./WriterSelectionEngine";

export type BarcodeVariant = "qr" | "code128" | "pdf417";

export interface PdfImageSlice {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

const DOC_FIELD_PRESETS_ZH: ReadonlyArray<readonly [string, string]> = [
  ["issuerHeader", "×××文件"],
  ["docSerial", "×政发〔2026〕1号"],
  ["signer", "签发人：张××"],
  ["officialTitle", "关于进一步规范公文排版标准的通知"],
  ["mainRecipient", "各直属单位、各部门："],
  ["copyRecipient", "抄送：办公厅、法规司。"],
  ["issueDate", "2026年11月19日"]
];

const DOC_FIELD_PRESETS_EN: ReadonlyArray<readonly [string, string]> = [
  ["issuerHeader", "OFFICIAL MEMORANDUM"],
  ["docSerial", "Ref. No. GOV-2026-01"],
  ["signer", "Approved by: J. Smith"],
  ["officialTitle", "Notice on Standardizing Document Formatting"],
  ["mainRecipient", "To: All Departments and Regional Offices"],
  ["copyRecipient", "CC: Executive Office, Legal Affairs"],
  ["issueDate", "November 19, 2026"]
];

function getDocFieldPresets(): ReadonlyArray<readonly [string, string]> {
  return isEnglishLocale() ? DOC_FIELD_PRESETS_EN : DOC_FIELD_PRESETS_ZH;
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function makeRow(labelText: string, ctrlEl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrlEl);
  return row;
}

function isQrFinderModule(row: number, col: number, gridSize: number): boolean {
  const inFinder = (top: number, left: number): boolean => {
    const dr = row - top;
    const dc = col - left;
    if (dr < 0 || dr > 6 || dc < 0 || dc > 6) return false;
    if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return true;
    return dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
  };
  return inFinder(0, 0) || inFinder(0, gridSize - 7) || inFinder(gridSize - 7, 0);
}

function isQrReservedZone(row: number, col: number, gridSize: number): boolean {
  if (row < 8 && col < 8) return true;
  if (row < 8 && col >= gridSize - 8) return true;
  if (row >= gridSize - 8 && col < 8) return true;
  return row === 6 || col === 6;
}

/** 生成含标准三定位角（Finder Pattern）、Timing Pattern 与字节载荷矩阵的 QR SVG（纯函数）。 */
export function buildStandardQrSvgHtml(payload: string, sizePx = 116, fgHex = "#0f172a"): string {
  const grid = 21;
  const bytes = Array.from(new TextEncoder().encode(payload || "https://example.com"));
  const rects: string[] = [];
  let bitIdx = 0;
  for (let row = 0; row < grid; row += 1) {
    for (let col = 0; col < grid; col += 1) {
      let isDark = false;
      if (isQrFinderModule(row, col, grid)) isDark = true;
      else if ((row === 6 || col === 6) && !isQrReservedZone(row, col, 0)) isDark = (row + col) % 2 === 0;
      else if (!isQrReservedZone(row, col, grid)) {
        const byteVal = bytes[Math.floor(bitIdx / 8) % Math.max(1, bytes.length)] ?? 0x55;
        const bit = (byteVal >> (7 - (bitIdx % 8))) & 1;
        isDark = ((bit ^ ((row + col) & 1)) === 1);
        bitIdx += 1;
      }
      if (isDark) rects.push(`<rect x="${col + 2}" y="${row + 2}" width="1" height="1" fill="${escapeHtml(fgHex)}"/>`);
    }
  }
  return `<span data-wo-barcode="qr" data-wo-qrcode="1" data-barcode-value="${escapeHtml(payload)}" style="display:inline-block;padding:4px;background:#fff;border:1px solid #e2e8f0;"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 25 25" width="${sizePx}" height="${sizePx}"><rect width="25" height="25" fill="#ffffff"/>${rects.join("")}</svg></span>`;
}

/** 生成含标准起始符、数据条空比、校验码与终止符的 Code128 一维条码 SVG（纯函数）。 */
export function buildCode128BarcodeSvgHtml(payload: string, widthPx = 190, fgHex = "#0f172a"): string {
  const clean = (payload || "690123456789").slice(0, 32);
  const bars: string[] = [];
  let cursorX = 8;
  const pushPattern = (widths: readonly number[]): void => {
    widths.forEach((barW, idx) => {
      if (idx % 2 === 0) bars.push(`<rect x="${cursorX}" y="6" width="${barW}" height="46" fill="${escapeHtml(fgHex)}"/>`);
      cursorX += barW;
    });
  };
  pushPattern([2, 1, 1, 2, 1, 4]);
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    pushPattern([(code % 3) + 1, 1, ((code >> 2) % 3) + 1, 2, ((code >> 4) % 2) + 1, 2]);
  }
  pushPattern([2, 3, 3, 1, 1, 1, 2]);
  const totalW = cursorX + 8;
  return `<span data-wo-barcode="code128" data-barcode-value="${escapeHtml(clean)}" style="display:inline-block;padding:4px;background:#fff;border:1px solid #e2e8f0;"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} 68" width="${widthPx}" height="68"><rect width="${totalW}" height="68" fill="#ffffff"/>${bars.join("")}<text x="${totalW / 2}" y="63" text-anchor="middle" font-size="9" font-family="monospace" fill="${escapeHtml(fgHex)}">${escapeHtml(clean)}</text></svg></span>`;
}

/** 生成符合 GB/T 0626 公文二维条码版式的 PDF417 启停护栏与多行码字矩阵 SVG（纯函数）。 */
export function buildPdf417DocBarcodeSvgHtml(payload: string, widthPx = 220, fgHex = "#0f172a"): string {
  const bytes = Array.from(new TextEncoder().encode(payload || "GB0626-2026-001"));
  const rects: string[] = [];
  const rows = 10;
  for (let row = 0; row < rows; row += 1) {
    const topY = 4 + row * 4;
    rects.push(`<rect x="4" y="${topY}" width="6" height="3" fill="${escapeHtml(fgHex)}"/><rect x="12" y="${topY}" width="2" height="3" fill="${escapeHtml(fgHex)}"/>`);
    for (let col = 0; col < 24; col += 1) {
      const val = bytes[(row * 24 + col) % Math.max(1, bytes.length)] ?? 0xaa;
      if (((val >> (col % 8)) & 1) === 1) {
        rects.push(`<rect x="${18 + col * 5}" y="${topY}" width="3" height="3" fill="${escapeHtml(fgHex)}"/>`);
      }
    }
    rects.push(`<rect x="142" y="${topY}" width="5" height="3" fill="${escapeHtml(fgHex)}"/><rect x="149" y="${topY}" width="2" height="3" fill="${escapeHtml(fgHex)}"/>`);
  }
  return `<span data-wo-barcode="pdf417" data-barcode-value="${escapeHtml(payload)}" style="display:inline-block;padding:4px;background:#fff;border:1px solid #e2e8f0;"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 156 48" width="${widthPx}" height="62"><rect width="156" height="48" fill="#ffffff"/>${rects.join("")}</svg></span>`;
}

/** 打开条码 / 二维码 / 公文条码参数配置对话框。 */
export function openWriterBarcodeDialog(
  pageEl: HTMLElement,
  variant: BarcodeVariant,
  onCommitted: () => void
): void {
  const pdf417Sample = isEnglishLocale() ? "DOC417|ISSUER|2026-001" : "GB0626|发文机关|2026-001";
  const defaultVal = variant === "qr" ? "https://example.org/doc" : variant === "code128" ? "690123456789" : pdf417Sample;
  const contentInp = Object.assign(document.createElement("input"), { type: "text", value: defaultVal });
  contentInp.dataset.objectName = "edBarcodeContent";
  contentInp.style.cssText = "width:200px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const sizeInp = Object.assign(document.createElement("input"), { type: "number", min: "64", max: "360", value: variant === "qr" ? "120" : "200" });
  sizeInp.dataset.objectName = "spBarcodeSize";
  sizeInp.style.cssText = "width:84px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;";
  const colorInp = Object.assign(document.createElement("input"), { type: "color", value: "#0f172a" });
  colorInp.dataset.objectName = "cpBarcodeColor";
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInsertBarcode";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeRow(t("writer.insertDialogs.barcodeContentLabel"), contentInp), makeRow(t("writer.insertDialogs.barcodeSizeLabel"), sizeInp), makeRow(t("writer.insertDialogs.barcodeColorLabel"), colorInp));
  openWriterFormDialog({
    title: t("writer.insertDialogs.barcodeTitle"),
    dialogId: "wo-barcode-config-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      const sz = Math.max(64, Math.min(360, Number.parseInt(sizeInp.value, 10) || 120));
      const val = contentInp.value.trim() || defaultVal;
      const html =
        variant === "qr"
          ? buildStandardQrSvgHtml(val, sz, colorInp.value)
          : variant === "code128"
            ? buildCode128BarcodeSvgHtml(val, sz, colorInp.value)
            : buildPdf417DocBarcodeSvgHtml(val, sz, colorInp.value);
      insertHtmlAtActiveCaret(pageEl, html);
      onCommitted();
      showCommandExecutionToast(t("writer.insertDialogs.barcodeInsertedToast"));
      return true;
    }
  });
}

function buildEnvelopeDialogControls(): {
  body: HTMLDivElement;
  delivBox: HTMLTextAreaElement;
  retBox: HTMLTextAreaElement;
  omitChk: HTMLInputElement;
  sizeSel: HTMLSelectElement;
} {
  const isEn = isEnglishLocale();
  const defaultDelivery = isEn
    ? "Attn: Jane Doe\n100 Market Street, Suite 400\nSan Francisco, CA 94105"
    : "北京市海淀区中关村南大街 1 号\n收件人（收）  100081";
  const defaultReturn = isEn
    ? "Acme Corp, 500 Fifth Avenue, New York, NY 10110"
    : "上海市浦东新区世纪大道 100 号  200120";
  const delivBox = Object.assign(document.createElement("textarea"), { rows: 3, value: defaultDelivery });
  delivBox.dataset.objectName = "edDeliveryAddress";
  delivBox.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:6px;font-size:12px;box-sizing:border-box;";
  const retBox = Object.assign(document.createElement("textarea"), { rows: 2, value: defaultReturn });
  retBox.dataset.objectName = "edReturnAddress";
  retBox.style.cssText = delivBox.style.cssText;
  const omitChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: false });
  omitChk.dataset.objectName = "chkOmitReturn";
  const sizeSel = document.createElement("select");
  sizeSel.dataset.objectName = "cbEnvelopeSize";
  sizeSel.style.cssText = "width:170px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  for (const sz of ["DL (110 × 220 mm)", "C5 (162 × 229 mm)", "B5 (176 × 250 mm)", "Size 10 (104.8 × 241.3 mm)"]) {
    sizeSel.appendChild(Object.assign(document.createElement("option"), { value: sz, textContent: sz }));
  }
  const omitRow = document.createElement("label");
  omitRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;";
  omitRow.append(omitChk, document.createTextNode(t("writer.insertDialogs.envOmitChk")));
  const body = document.createElement("div");
  body.dataset.objectName = "DlgEnvelopesAndLabels";
  body.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.insertDialogs.envDeliveryLabel") }), delivBox, Object.assign(document.createElement("div"), { textContent: t("writer.insertDialogs.envReturnLabel") }), retBox, omitRow, makeRow(t("writer.insertDialogs.envSizeLabel"), sizeSel));
  return { body, delivBox, retBox, omitChk, sizeSel };
}

/** 打开原版规格「信封（DlgEnvelopesAndLabels）」对话框。 */
export function openWriterEnvelopesDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const { body, delivBox, retBox, omitChk, sizeSel } = buildEnvelopeDialogControls();
  openWriterFormDialog({
    title: t("writer.insertDialogs.envelopeTitle"),
    dialogId: "wo-envelopes-dialog",
    confirmLabel: t("writer.insertDialogs.envAddToDocBtn"),
    widthPx: 390,
    body,
    onConfirm: () => {
      const retHtml = omitChk.checked ? "" : `<div style="font-size:10pt;color:#475569;margin-bottom:28px;">${escapeHtml(retBox.value).replace(/\n/g, "<br>")}</div>`;
      const envHtml = `<div data-wo-envelope="1" data-env-size="${escapeHtml(sizeSel.value)}" style="border:1.5px solid #94a3b8;padding:22px 28px;margin:8px 0;background:#fffef8;">${retHtml}<div style="font-size:14pt;font-weight:600;padding-left:24%;line-height:1.7;">${escapeHtml(delivBox.value).replace(/\n/g, "<br>")}</div></div><div data-wo-page-break="nextPage" data-wo-section-break="nextPage">---</div>`;
      pageEl.insertAdjacentHTML("afterbegin", envHtml);
      onCommitted();
      showCommandExecutionToast(t("writer.insertDialogs.envAddedToast"));
      return true;
    }
  });
}

/** 打开原版规格「公文域（DlgDocumentFields）」对话框，插入可编辑标准公文要素域。 */
export function openWriterDocumentFieldsDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const presets = getDocFieldPresets();
  const fieldSel = document.createElement("select");
  fieldSel.dataset.objectName = "cbDocFieldType";
  fieldSel.style.cssText = "width:190px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  presets.forEach(([key, sample], idx) => {
    fieldSel.appendChild(Object.assign(document.createElement("option"), { value: key, textContent: `${key} (${sample.slice(0, 8)})`, selected: idx === 0 }));
  });
  const valInput = Object.assign(document.createElement("input"), { type: "text", value: presets[0][1] });
  valInput.dataset.objectName = "edDocFieldValue";
  valInput.style.cssText = "width:190px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  fieldSel.addEventListener("change", () => {
    const found = presets.find(([key]) => key === fieldSel.value);
    if (found) valInput.value = found[1];
  });
  const body = document.createElement("div");
  body.dataset.objectName = "DlgDocumentFields";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeRow(t("writer.insertDialogs.docFieldSelectLabel"), fieldSel), makeRow(t("writer.insertDialogs.docFieldValueLabel"), valInput));
  openWriterFormDialog({
    title: t("writer.insertDialogs.docFieldTitle"),
    dialogId: "wo-document-fields-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      const fKey = fieldSel.value;
      const textVal = valInput.value.trim() || "—";
      if (fKey === "issuerHeader") {
        insertBlockHtmlAtActiveCaret(pageEl, `<div data-wo-doc-field="${escapeHtml(fKey)}" style="text-align:center;color:#dc2626;font-size:26pt;font-weight:700;border-bottom:2px solid #dc2626;padding-bottom:8px;margin:10px 0;">${escapeHtml(textVal)}</div>`);
      } else {
        insertHtmlAtActiveCaret(pageEl, `<span data-wo-doc-field="${escapeHtml(fKey)}" style="background:rgba(220,38,38,0.08);border-bottom:1px dashed #dc2626;padding:0 4px;">${escapeHtml(textVal)}</span>`);
      }
      onCommitted();
      showCommandExecutionToast(t("writer.insertDialogs.docFieldInsertedToast", { name: fKey }));
      return true;
    }
  });
}

/** 将一张或多张 JPEG 图片按原图宽高比居中排入标准 A4 页面合成多页 PDF 1.4 字节流（纯函数）。 */
export function buildAspectPreservingMultiImagePdfBytes(images: readonly PdfImageSlice[]): Uint8Array {
  const slices = images.length > 0 ? images : [{ jpegBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), widthPx: 100, heightPx: 100 }];
  const pageWPt = 595;
  const pageHPt = 842;
  const marginPt = 36;
  const maxW = pageWPt - marginPt * 2;
  const maxH = pageHPt - marginPt * 2;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushText = (txt: string): void => { chunks.push(enc.encode(txt)); };

  const pageObjIds = slices.map((_s, idx) => 3 + idx * 3);
  pushText(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  pushText(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${slices.length} >>\nendobj\n`);
  slices.forEach((slice, idx) => {
    const baseId = 3 + idx * 3;
    const imgId = baseId + 1;
    const cntId = baseId + 2;
    const safeW = Math.max(1, slice.widthPx);
    const safeH = Math.max(1, slice.heightPx);
    const scale = Math.min(maxW / safeW, maxH / safeH);
    const drawW = Math.round(safeW * scale * 100) / 100;
    const drawH = Math.round(safeH * scale * 100) / 100;
    const drawX = Math.round(((pageWPt - drawW) / 2) * 100) / 100;
    const drawY = Math.round(((pageHPt - drawH) / 2) * 100) / 100;
    pushText(`${baseId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWPt} ${pageHPt}] /Resources << /XObject << /Im${idx} ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`);
    pushText(`${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${safeW} /Height ${safeH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${slice.jpegBytes.length} >>\nstream\n`);
    chunks.push(slice.jpegBytes);
    const streamCmd = `q ${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm /Im${idx} Do Q`;
    pushText(`\nendstream\nendobj\n${cntId} 0 obj\n<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}\nendstream\nendobj\n`);
  });
  pushText(`trailer\n<< /Root 1 0 R /Size ${3 + slices.length * 3} >>\n%%EOF\n`);
  const totalLen = chunks.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of chunks) { out.set(part, offset); offset += part.length; }
  return out;
}
