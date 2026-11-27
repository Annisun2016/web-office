/**
 * 党政机关公文格式规范（GB/T 9704-2012）排版引擎。
 * 覆盖红头标志、发文字号、五角星红色双分割线、22行/28字公文网格与文末版记。
 */

import { isEnglishLocale } from "../i18n";

export interface OfficialDocConfig {
  classification?: string; // 密级和保密期限，如 "机密 ★ 10年"
  urgency?: string; // 紧急程度，如 "特急"
  issuerLogoText: string; // 发文机关标志，如 "中华人民共和国国务院文件"
  documentNumber: string; // 发文字号，如 "国发〔2026〕1号"
  signOffPerson?: string; // 签发人
  title: string; // 公文标题
  primaryRecipient: string; // 主送机关
  bodyParagraphs: string[]; // 正文段落
  attachments?: string[]; // 附件说明
  issuingAuthority: string; // 成文机关署名
  issuingDate: string; // 成文日期，如 "2026年11月20日"
  copyTo?: string[]; // 抄送机关
  printOffice: string; // 印发机关
  printDate: string; // 印发日期
}

export interface OfficialDocMetrics {
  topMarginMm: number;
  bottomMarginMm: number;
  leftMarginMm: number;
  rightMarginMm: number;
  linesPerPage: number;
  charsPerLine: number;
  fontSizePt: number;
}

export const GBT_9704_METRICS: OfficialDocMetrics = {
  topMarginMm: 37,
  bottomMarginMm: 35,
  leftMarginMm: 28,
  rightMarginMm: 26,
  linesPerPage: 22,
  charsPerLine: 28,
  fontSizePt: 16 // 三号字 16pt
};

function buildMetaHeaderHtml(classification?: string, urgency?: string): string {
  if (!classification && !urgency) return "";
  const left = classification ? `<span>${classification}</span>` : "<span></span>";
  const right = urgency ? `<span>${urgency}</span>` : "<span></span>";
  return `<div class="wo-gov-security" style="display:flex;justify-content:space-between;font-family:SimHei,sans-serif;font-size:14pt;margin-bottom:12mm;">${left}${right}</div>`;
}

function buildRedDividerHtml(): string {
  return `<div class="wo-gov-divider" style="margin:4mm 0 8mm;display:flex;align-items:center;justify-content:center;position:relative;">
    <div style="flex:1;border-bottom:2.5pt solid #dc2626;"></div>
    <span style="color:#dc2626;font-size:14pt;padding:0 6px;line-height:1;">★</span>
    <div style="flex:1;border-bottom:2.5pt solid #dc2626;"></div>
  </div>`;
}

function buildBodyHtml(title: string, recipient: string, paragraphs: string[]): string {
  const colon = isEnglishLocale() ? ":" : "：";
  const pTags = paragraphs.map(
    (p) => `<p style="text-indent:2em;margin:0 0 10pt;line-height:1.75;font-size:16pt;font-family:'FangSong_GB2312',FangSong,serif;">${p}</p>`
  ).join("");
  return `<h1 style="text-align:center;font-size:22pt;font-family:'SimHei',sans-serif;font-weight:700;line-height:1.4;margin:6mm 0 8mm;">${title}</h1>
    <p style="font-size:16pt;font-family:'FangSong_GB2312',FangSong,serif;margin:0 0 8pt;font-weight:700;">${recipient}${colon}</p>
    ${pTags}`;
}

function buildSignOffHtml(authority: string, date: string): string {
  return `<div class="wo-gov-signoff" style="text-align:right;margin:12mm 0 16mm;padding-right:24mm;font-family:'FangSong_GB2312',FangSong,serif;font-size:16pt;line-height:1.75;">
    <div>${authority}</div>
    <div>${date}</div>
  </div>`;
}

function buildColophonHtml(copyTo: string[] | undefined, printOffice: string, printDate: string): string {
  const isEn = isEnglishLocale();
  const copyRow = copyTo && copyTo.length > 0
    ? (isEn
        ? `<div style="padding:3mm 0;border-bottom:1px solid #1e293b;">CC: ${copyTo.join(", ")}.</div>`
        : `<div style="padding:3mm 0;border-bottom:1px solid #1e293b;">抄送：${copyTo.join("、")}。</div>`)
    : "";
  const issuedStr = isEn
    ? (/^issued/i.test(printDate) ? printDate : `Issued on ${printDate}`)
    : (printDate.endsWith("印发") ? printDate : `${printDate}印发`);
  return `<div class="wo-gov-colophon" style="border-top:2px solid #1e293b;border-bottom:2px solid #1e293b;font-family:'FangSong_GB2312',FangSong,serif;font-size:14pt;margin-top:16mm;padding:2mm 0;">
    ${copyRow}
    <div style="display:flex;justify-content:space-between;padding:3mm 0;">
      <span>${printOffice}</span>
      <span>${issuedStr}</span>
    </div>
  </div>`;
}

/**
 * 生成严格符合 GB/T 9704-2012 党政机关公文格式规范的完整 HTML 片段。
 */
export function generateOfficialDocumentTemplateHtml(config: OfficialDocConfig): string {
  const metaHtml = buildMetaHeaderHtml(config.classification, config.urgency);
  const logoHtml = `<div class="wo-gov-logo" style="text-align:center;color:#dc2626;font-size:36pt;font-family:'STKaiti','SimSun',serif;font-weight:700;letter-spacing:2px;margin-bottom:6mm;line-height:1.2;">${config.issuerLogoText}</div>`;
  const numHtml = `<div class="wo-gov-docnum" style="text-align:center;font-size:16pt;font-family:'FangSong_GB2312',FangSong,serif;margin-bottom:4mm;">${config.documentNumber}</div>`;
  const dividerHtml = buildRedDividerHtml();
  const bodyHtml = buildBodyHtml(config.title, config.primaryRecipient, config.bodyParagraphs);
  const signHtml = buildSignOffHtml(config.issuingAuthority, config.issuingDate);
  const colophonHtml = buildColophonHtml(config.copyTo, config.printOffice, config.printDate);

  return `<div class="wo-official-document" data-wo-official-doc="1" data-wo-doc-grid-type="linesAndChars" data-wo-doc-grid-line-pitch="312" data-wo-doc-grid-char-space="120" style="padding:37mm 26mm 35mm 28mm;box-sizing:border-box;color:#0f172a;">
    ${metaHtml}
    ${logoHtml}
    ${numHtml}
    ${dividerHtml}
    ${bodyHtml}
    ${signHtml}
    ${colophonHtml}
  </div>`;
}

/**
 * 将目标编辑器页面应用 GB/T 9704-2012 公文版心边距与字符网格。
 */
export function applyOfficialDocumentGridSetup(pageEl: HTMLElement): void {
  pageEl.dataset.woOfficialDoc = "1";
  pageEl.dataset.woDocGridType = "linesAndChars";
  pageEl.dataset.woDocGridLinePitch = "312";
  pageEl.dataset.woDocGridCharSpace = "120";
  pageEl.style.paddingTop = "37mm";
  pageEl.style.paddingBottom = "35mm";
  pageEl.style.paddingLeft = "28mm";
  pageEl.style.paddingRight = "26mm";
}

/**
 * 校验页面是否满足 GB/T 9704-2012 版面硬指标。
 */
export function validateOfficialDocumentMetrics(pageEl: HTMLElement): { isCompliant: boolean; reasons: string[] } {
  const isEn = isEnglishLocale();
  const reasons: string[] = [];
  if (pageEl.dataset.woOfficialDoc !== "1") reasons.push(isEn ? "Missing official document marker" : "未设置公文规范标记");
  if (pageEl.dataset.woDocGridType !== "linesAndChars") reasons.push(isEn ? "22x28 character grid is not enabled" : "未开启每面22行每行28字字符网格");
  if (pageEl.style.paddingTop !== "37mm") reasons.push(isEn ? "Top margin does not match 37mm standard" : "上边距天头不符合37mm标准");
  if (pageEl.style.paddingBottom !== "35mm") reasons.push(isEn ? "Bottom margin does not match 35mm standard" : "下边距地脚不符合35mm标准");
  if (pageEl.style.paddingLeft !== "28mm") reasons.push(isEn ? "Left margin does not match 28mm standard" : "左边距订口不符合28mm标准");
  if (pageEl.style.paddingRight !== "26mm") reasons.push(isEn ? "Right margin does not match 26mm standard" : "右边距切口不符合26mm标准");
  return { isCompliant: reasons.length === 0, reasons };
}
