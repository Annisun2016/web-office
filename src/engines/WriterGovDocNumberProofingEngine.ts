export interface DocNumberDiagnosis {
  isValid: boolean;
  originalText: string;
  normalizedText: string;
  errors: string[];
}

export class WriterGovDocNumberProofingEngine {
  private static readonly HEX_OPEN = "\u3014"; // 〔
  private static readonly HEX_CLOSE = "\u3015"; // 〕

  public static proofDocNumber(rawText: string): DocNumberDiagnosis {
    const text = rawText.trim();
    const errors: string[] = [];

    // 匹配: 发文机关代字 + 任意括号 + 年份 + 任意括号 + (第)? + 序号 + 号
    const regex = /^([\u4e00-\u9fa5a-zA-Z0-9]+)[\[\]\(\)【】〔〕\[\]\uFF08\uFF09\u3010\u3011\u3014\u3015]([0-9]{2,4})[\[\]\(\)【】〔〕\[\]\uFF08\uFF09\u3010\u3011\u3014\u3015](?:第)?(0*[1-9][0-9]*)号$/;

    const match = text.match(regex);
    if (!match) {
      return {
        isValid: false,
        originalText: text,
        normalizedText: text,
        errors: ["不符合党政公文发文字号基本结构（发文代字 + 年份 + 序号 + 号）"]
      };
    }

    const orgPrefix = match[1];
    let yearStr = match[2];
    const rawSeqStr = match[3];

    this.checkYearValidity(yearStr, errors);
    if (yearStr.length === 2) {
      yearStr = "20" + yearStr;
    }

    this.checkBracketCompliance(text, errors);
    const cleanSeq = this.checkSequenceCompliance(text, rawSeqStr, errors);

    const normalizedText = `${orgPrefix}${this.HEX_OPEN}${yearStr}${this.HEX_CLOSE}${cleanSeq}号`;
    const isValid = errors.length === 0;

    return { isValid, originalText: text, normalizedText, errors };
  }

  private static checkYearValidity(yearStr: string, errors: string[]): void {
    if (yearStr.length !== 4) {
      errors.push(`年份格式错误：公文年份必须为4位完整年份（当前为${yearStr}）`);
    }
  }

  private static checkBracketCompliance(text: string, errors: string[]): void {
    if (!text.includes(this.HEX_OPEN) || !text.includes(this.HEX_CLOSE)) {
      errors.push("括号违规：公文年份必须使用标准六角括号'〔 〕'，严禁使用中括号、小括号或方头括号");
    }
  }

  private static checkSequenceCompliance(
    fullText: string,
    seqStr: string,
    errors: string[]
  ): string {
    if (fullText.includes("第")) {
      errors.push("序号违规：发文顺序号前严禁加'第'字");
    }
    if (seqStr.startsWith("0")) {
      errors.push("序号违规：发文顺序号不得编虚位（禁止前导零，如01号必须为1号）");
      return parseInt(seqStr, 10).toString();
    }
    return seqStr;
  }
}
