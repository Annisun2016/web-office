export class WriterChineseCurrencyEngine {
  private static readonly DIGITS = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
  private static readonly RADICES = ["", "拾", "佰", "仟"];
  private static readonly BIG_RADICES = ["", "万", "亿", "兆"];

  public static convertToChineseCurrency(amount: number | string): string {
    const num = typeof amount === "string" ? parseFloat(amount) : amount;
    if (isNaN(num)) return "零元整";
    if (num === 0) return "零元整";

    const isNegative = num < 0;
    const absVal = Math.abs(num);
    const intPart = Math.floor(absVal);
    const fractionPart = Math.round((absVal - intPart) * 100);

    const intStr = this.convertIntegerPart(intPart);
    const fracStr = this.convertFractionPart(fractionPart);

    let result = (intStr ? intStr + "元" : "") + fracStr;
    if (!intStr && !fracStr) result = "零元整";
    if (isNegative) result = "负" + result;

    return result;
  }

  private static convertIntegerPart(intNum: number): string {
    if (intNum === 0) return "";
    let str = "";
    let num = intNum;
    let sectionIdx = 0;

    while (num > 0) {
      const section = num % 10000;
      if (section > 0) {
        const sectionStr = this.convertSection(section);
        str = sectionStr + this.BIG_RADICES[sectionIdx] + str;
      } else if (str.length > 0 && !str.startsWith("零")) {
        str = "零" + str;
      }
      num = Math.floor(num / 10000);
      sectionIdx++;
    }

    return str.replace(/零+/g, "零").replace(/零+$/, "");
  }

  private static convertSection(section: number): string {
    let result = "";
    let zeroFlag = false;
    let temp = section;

    for (let i = 0; i < 4 && temp > 0; i++) {
      const digit = temp % 10;
      if (digit === 0) {
        if (!zeroFlag && result.length > 0) {
          zeroFlag = true;
          result = this.DIGITS[0] + result;
        }
      } else {
        zeroFlag = false;
        result = this.DIGITS[digit] + this.RADICES[i] + result;
      }
      temp = Math.floor(temp / 10);
    }
    return result;
  }

  private static convertFractionPart(fraction: number): string {
    if (fraction === 0) return "整";
    const jiao = Math.floor(fraction / 10);
    const fen = fraction % 10;
    let res = "";

    if (jiao > 0) res += this.DIGITS[jiao] + "角";
    if (fen > 0) {
      if (jiao === 0) res += "零";
      res += this.DIGITS[fen] + "分";
    }
    return res;
  }
}
