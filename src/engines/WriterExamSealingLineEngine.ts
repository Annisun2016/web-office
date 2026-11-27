import { isEnglishLocale } from "../i18n";

export type ExamSealingLinePosition = "left" | "top";

export interface ExamFieldSlot {
  label: string;
  lineLengthPx?: number;
}

export interface ExamSealingLineConfig {
  position: ExamSealingLinePosition;
  pageWidthPx: number;
  pageHeightPx: number;
  gutterWidthPx?: number;
  warningText?: string;
  fields?: ExamFieldSlot[];
  showHoles?: boolean;
}

export const DEFAULT_EXAM_FIELDS: readonly ExamFieldSlot[] = Object.freeze([
  { label: "姓名", lineLengthPx: 80 },
  { label: "准考证号", lineLengthPx: 100 },
  { label: "班级", lineLengthPx: 70 },
  { label: "考场", lineLengthPx: 60 },
  { label: "座位号", lineLengthPx: 50 }
]);

const DEFAULT_EXAM_FIELDS_EN: readonly ExamFieldSlot[] = Object.freeze([
  { label: "Name", lineLengthPx: 80 },
  { label: "Candidate ID", lineLengthPx: 100 },
  { label: "Class", lineLengthPx: 70 },
  { label: "Room", lineLengthPx: 60 },
  { label: "Seat No.", lineLengthPx: 50 }
]);

export const DEFAULT_WARNING_TEXT = "密封线内不要答题";
const DEFAULT_WARNING_TEXT_EN = "DO NOT WRITE INSIDE SEALING LINE";

export class WriterExamSealingLineEngine {
  private static renderFieldsHtml(fields: readonly ExamFieldSlot[], isVertical: boolean): string {
    const isEn = isEnglishLocale();
    const colon = isEn ? ": " : "：";
    const directionStyle = isVertical
      ? "writing-mode:vertical-rl;text-orientation:upright;letter-spacing:4px;"
      : "display:flex;gap:16px;";

    return fields.map((f) => {
      const len = f.lineLengthPx ?? 70;
      const underlineStyle = isVertical
        ? `height:${len}px;border-left:1px solid #0f172a;margin-top:4px;display:inline-block;`
        : `width:${len}px;border-bottom:1px solid #0f172a;margin-left:4px;display:inline-block;`;

      return `<div class="wo-exam-field" style="margin:8px 0;font-size:12px;font-family:SimSun,serif;${directionStyle}">
        <span>${f.label}${colon}</span><span style="${underlineStyle}"></span>
      </div>`;
    }).join("");
  }

  private static renderWarningHtml(text: string, isVertical: boolean): string {
    const hasCjk = /[\u4e00-\u9fa5]/.test(text);
    const spaced = hasCjk ? Array.from(text.replace(/\s+/g, "")).join(" ") : text.trim();
    const style = isVertical
      ? `writing-mode:vertical-rl;letter-spacing:${hasCjk ? "10px" : "2px"};text-align:center;font-weight:700;font-size:13px;`
      : `letter-spacing:${hasCjk ? "8px" : "2px"};text-align:center;font-weight:700;font-size:13px;`;
    return `<div class="wo-exam-warning" style="${style}">====== ${spaced} ======</div>`;
  }

  public static generateSealingLineHtml(config: ExamSealingLineConfig): string {
    const isEn = isEnglishLocale();
    const isVertical = config.position === "left";
    const gutterW = config.gutterWidthPx ?? (isVertical ? 90 : 60);
    const fields = config.fields ?? (isEn ? DEFAULT_EXAM_FIELDS_EN : DEFAULT_EXAM_FIELDS);
    const warning = config.warningText ?? (isEn ? DEFAULT_WARNING_TEXT_EN : DEFAULT_WARNING_TEXT);

    const fieldsHtml = WriterExamSealingLineEngine.renderFieldsHtml(fields, isVertical);
    const warningHtml = WriterExamSealingLineEngine.renderWarningHtml(warning, isVertical);

    const holeDots = config.showHoles
      ? `<div style="position:absolute;left:50%;top:20%;transform:translate(-50%,-50%);width:10px;height:10px;border-radius:50%;border:1px dashed #64748b;"></div>
         <div style="position:absolute;left:50%;top:80%;transform:translate(-50%,-50%);width:10px;height:10px;border-radius:50%;border:1px dashed #64748b;"></div>`
      : "";

    const borderStyle = isVertical
      ? "border-right:1px dashed #0f172a;height:100%;width:" + gutterW + "px;left:0;top:0;position:absolute;"
      : "border-bottom:1px dashed #0f172a;width:100%;height:" + gutterW + "px;left:0;top:0;position:absolute;";

    return `<aside class="wo-exam-sealing-line" style="${borderStyle}box-sizing:border-box;display:flex;align-items:center;justify-content:space-around;padding:12px 6px;color:#0f172a;background:#fafafa;user-select:none;">
      ${holeDots}
      <div class="wo-exam-fields-box" style="display:flex;${isVertical ? 'flex-direction:column;' : 'flex-direction:row;'}align-items:center;">
        ${fieldsHtml}
      </div>
      ${warningHtml}
    </aside>`;
  }
}
