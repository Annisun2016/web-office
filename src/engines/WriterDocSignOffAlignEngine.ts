import { isEnglishLocale } from "../i18n";

export interface SignOffPerson {
  name: string;
  title?: string;
}

export interface DocSignOffConfig {
  documentNumber: string;
  signers: SignOffPerson[];
  containerWidthPx?: number;
  lineHeightPx?: number;
}

export interface SignerSlotPosition {
  name: string;
  title: string;
  x: number;
  y: number;
}

export interface DocSignOffLayoutResult {
  docNumPos: { x: number; y: number; text: string };
  signerPositions: SignerSlotPosition[];
  totalHeightPx: number;
  html: string;
}

export class WriterDocSignOffAlignEngine {
  public static layoutSignOff(config: DocSignOffConfig): DocSignOffLayoutResult {
    const w = config.containerWidthPx ?? 590; // 约156mm
    const lineH = config.lineHeightPx ?? 28;
    const signers = config.signers;
    const isSingleLine = signers.length <= 1;

    const docNumPos = {
      x: 16, // 左空约 1 字
      y: 0,
      text: config.documentNumber
    };

    const signerPositions: SignerSlotPosition[] = [];
    const rightMarginX = w - 16; // 右空约 1 字

    for (let i = 0; i < signers.length; i++) {
      const s = signers[i];
      const y = i * lineH;
      // 签发人姓名与前缀宽度预估（约120px）
      const x = rightMarginX - 140;
      signerPositions.push({
        name: s.name,
        title: s.title ?? (isEnglishLocale() ? "Approved by: " : "签发人："),
        x,
        y
      });
    }

    const totalHeightPx = Math.max(lineH, signers.length * lineH);
    const html = WriterDocSignOffAlignEngine.renderHtml(docNumPos, signerPositions, w, totalHeightPx, isSingleLine);

    return { docNumPos, signerPositions, totalHeightPx, html };
  }

  private static renderHtml(
    docNumPos: { x: number; y: number; text: string },
    signers: SignerSlotPosition[],
    width: number,
    height: number,
    isSingleLine: boolean
  ): string {
    const docNumHtml = `<div class="wo-gov-docnum-aligned" style="font-size:16px;font-family:'FangSong_GB2312',FangSong,serif;">${docNumPos.text}</div>`;

    const signersHtml = signers.map((s) => {
      return `<div class="wo-gov-signer-row" style="font-size:16px;font-family:'FangSong_GB2312',FangSong,serif;text-align:right;">
        <span style="color:#0f172a;">${s.title}</span><span style="font-weight:700;margin-left:4px;">${s.name}</span>
      </div>`;
    }).join("");

    return `<div class="wo-gov-header-signoff" style="position:relative;width:${width}px;min-height:${height}px;display:flex;justify-content:space-between;align-items:${isSingleLine ? "center" : "flex-start"};box-sizing:border-box;padding:0 8px;">
      ${docNumHtml}
      <div class="wo-gov-signers-col" style="display:flex;flex-direction:column;gap:4px;">
        ${signersHtml}
      </div>
    </div>`;
  }
}
