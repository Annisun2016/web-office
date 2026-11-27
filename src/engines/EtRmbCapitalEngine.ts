/**
 * 电子表格 (ET) 中文财务大写金额转换引擎
 * 严谨对齐中国人民银行《支付结算办法》与财务大写规范
 * 支持正负金额、零至万亿级、角分整规范
 */

export class EtRmbCapitalEngine {
  private static readonly DIGITS = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
  private static readonly UNITS = ["", "拾", "佰", "仟"];
  private static readonly BIG_UNITS = ["", "万", "亿", "兆"];

  public static convertToCapital(amount: number): string {
    if (isNaN(amount)) return "#VALUE!";
    if (amount === 0) return "零元整";

    const isNegative = amount < 0;
    const absVal = Math.abs(amount);
    if (absVal >= 1e16) return "#NUM!";

    const rounded = Math.round(absVal * 100) / 100;
    const integerPart = Math.floor(rounded);
    const fractionalPart = Math.round((rounded - integerPart) * 100);

    let result = isNegative ? "负" : "";
    if (integerPart > 0) {
      result += this.convertIntegerPart(integerPart) + "元";
    }

    result += this.convertFractionalPart(fractionalPart, integerPart === 0);
    return result;
  }

  private static convertIntegerPart(num: number): string {
    let n = num;
    let unitIdx = 0;
    let res = "";

    while (n > 0) {
      const section = n % 10000;
      if (section > 0) {
        const sStr = this.convertSection(section);
        res = sStr + this.BIG_UNITS[unitIdx] + res;
      } else if (res.length > 0 && !res.startsWith("零")) {
        res = "零" + res;
      }
      n = Math.floor(n / 10000);
      unitIdx += 1;
    }
    return res.replace(/零+/g, "零").replace(/^零+/, "").replace(/零$/, "");
  }

  private static convertSection(section: number): string {
    let s = "";
    let zero = false;
    let n = section;

    for (let i = 0; i < 4; i += 1) {
      const d = n % 10;
      if (d === 0) {
        if (!zero && s.length > 0) {
          zero = true;
          s = "零" + s;
        }
      } else {
        zero = false;
        s = this.DIGITS[d] + this.UNITS[i] + s;
      }
      n = Math.floor(n / 10);
    }
    return s.replace(/^零+/, "");
  }

  private static convertFractionalPart(fraction: number, isIntegerZero: boolean): string {
    if (fraction === 0) {
      return "整";
    }
    const jiao = Math.floor(fraction / 10);
    const fen = fraction % 10;
    let res = "";

    if (jiao > 0) {
      res += this.DIGITS[jiao] + "角";
    } else if (!isIntegerZero && fen > 0) {
      res += "零";
    }

    if (fen > 0) {
      res += this.DIGITS[fen] + "分";
    } else {
      res += "整";
    }
    return res;
  }
}
