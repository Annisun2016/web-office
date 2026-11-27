import { isEnglishLocale } from "../i18n";

export interface GovDocSignetBoardConfig {
  containerWidthPx?: number; // 版心宽，默认 590px
  recipients?: string[]; // 抄送机关
  issuingDepartment: string; // 印发机关（如：国务院办公厅秘书一局）
  issueDate: string; // 印发日期（如：2026年3月25日印发）
}

export class WriterGovDocSignetBoardEngine {
  public static renderSignetBoard(config: GovDocSignetBoardConfig): string {
    const width = config.containerWidthPx ?? 590;
    const hasRecipients = config.recipients && config.recipients.length > 0;
    const isEn = isEnglishLocale();
    const fontFamilyCss = isEn ? "'Times New Roman', Georgia, serif" : "'FangSong_GB2312',FangSong,serif";

    let recipientsHtml = "";
    if (hasRecipients && config.recipients) {
      const recipientText = isEn
        ? `CC: ${config.recipients.join(", ")}.`
        : `抄送：${config.recipients.join("，")}。`;
      // GB/T 9704-2012: 抄送机关回行顶格，右空 1 字
      recipientsHtml = `
        <div class="wo-gov-recipients-block" style="font-size:16px;font-family:${fontFamilyCss};line-height:28px;text-align:justify;padding:4px 16px 4px 0;text-indent:0;">
          ${recipientText}
        </div>
        <div class="wo-gov-board-divider" style="width:100%;height:1px;background-color:#0f172a;margin:2px 0;"></div>
      `.trim();
    }

    const printBlockHtml = `
      <div class="wo-gov-print-info" style="display:flex;justify-content:space-between;align-items:center;font-size:16px;font-family:${fontFamilyCss};line-height:28px;padding:4px 16px 4px 0;">
        <span>${config.issuingDepartment}</span>
        <span>${config.issueDate}</span>
      </div>
    `.trim();

    return `
      <div class="wo-gov-signet-board" style="width:${width}px;box-sizing:border-box;margin-top:24px;border-top:1px solid #0f172a;border-bottom:1px solid #0f172a;">
        ${recipientsHtml}
        ${printBlockHtml}
      </div>
    `.trim();
  }
}
