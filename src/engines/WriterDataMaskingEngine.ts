export type MaskingStrategy = "mask" | "redact";

export interface DataMaskingOptions {
  maskIdCard?: boolean;
  maskPhone?: boolean;
  maskBankCard?: boolean;
  strategy?: MaskingStrategy;
}

export interface MaskingResult {
  maskedText: string;
  idCardCount: number;
  phoneCount: number;
  bankCardCount: number;
}

export class WriterDataMaskingEngine {
  private static readonly ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  private static readonly ID_CHECK_CODES = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"];

  public static maskDocumentText(text: string, options?: DataMaskingOptions): MaskingResult {
    const opts = {
      maskIdCard: true,
      maskPhone: true,
      maskBankCard: true,
      strategy: "mask" as MaskingStrategy,
      ...options
    };

    let processed = text;
    let idCardCount = 0;
    let phoneCount = 0;
    let bankCardCount = 0;

    if (opts.maskIdCard) {
      const res = this.processIdCards(processed, opts.strategy);
      processed = res.text;
      idCardCount = res.count;
    }
    if (opts.maskPhone) {
      const res = this.processPhones(processed, opts.strategy);
      processed = res.text;
      phoneCount = res.count;
    }
    if (opts.maskBankCard) {
      const res = this.processBankCards(processed, opts.strategy);
      processed = res.text;
      bankCardCount = res.count;
    }

    return { maskedText: processed, idCardCount, phoneCount, bankCardCount };
  }

  private static processIdCards(text: string, strategy: MaskingStrategy): { text: string; count: number } {
    let count = 0;
    const regex = /\b([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])\b/g;
    const replaced = text.replace(regex, (match) => {
      if (this.isValidIdCardChecksum(match)) {
        count++;
        return strategy === "redact"
          ? "[已脱敏身份证]"
          : match.substring(0, 4) + "**********" + match.substring(14);
      }
      return match;
    });
    return { text: replaced, count };
  }

  private static processPhones(text: string, strategy: MaskingStrategy): { text: string; count: number } {
    let count = 0;
    const regex = /(?<!\d)(1[3-9]\d{9})(?!\d)/g;
    const replaced = text.replace(regex, (match) => {
      count++;
      return strategy === "redact"
        ? "[已脱敏手机号]"
        : match.substring(0, 3) + "****" + match.substring(7);
    });
    return { text: replaced, count };
  }

  private static processBankCards(text: string, strategy: MaskingStrategy): { text: string; count: number } {
    let count = 0;
    const regex = /(?<!\d)([1-9]\d{15,18})(?!\d)/g;
    const replaced = text.replace(regex, (match) => {
      if (this.isValidLuhn(match)) {
        count++;
        return strategy === "redact"
          ? "[已脱敏银行卡]"
          : match.substring(0, 4) + "********" + match.substring(match.length - 4);
      }
      return match;
    });
    return { text: replaced, count };
  }

  public static isValidIdCardChecksum(id: string): boolean {
    if (id.length !== 18) return false;
    let sum = 0;
    for (let i = 0; i < 17; i++) {
      sum += parseInt(id.charAt(i), 10) * this.ID_WEIGHTS[i];
    }
    const checkIndex = sum % 11;
    const expected = this.ID_CHECK_CODES[checkIndex];
    return id.charAt(17).toUpperCase() === expected;
  }

  public static isValidLuhn(cardNumber: string): boolean {
    let sum = 0;
    let shouldDouble = false;
    for (let i = cardNumber.length - 1; i >= 0; i--) {
      let digit = parseInt(cardNumber.charAt(i), 10);
      if (shouldDouble) {
        digit *= 2;
        if (digit > 9) digit -= 9;
      }
      sum += digit;
      shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
  }
}
