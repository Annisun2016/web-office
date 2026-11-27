export type ChineseNumberingType =
  | "heavenly-stems" // 甲、乙、丙、丁...
  | "earthly-branches" // 子、丑、寅、卯...
  | "chinese-formal" // 壹、贰、叁、肆...
  | "chinese-chapter" // 第一章、第二章...
  | "chinese-parenthesis"; // （一）、（二）...

export class WriterChineseListNumberingEngine {
  private static readonly TIANGAN = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
  private static readonly DIZHI = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
  private static readonly FORMAL_DIGITS = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖", "拾"];
  private static readonly SIMP_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

  public static formatNumber(index: number, type: ChineseNumberingType): string {
    const idx = Math.max(1, index);

    switch (type) {
      case "heavenly-stems":
        return this.getCycleItem(this.TIANGAN, idx);
      case "earthly-branches":
        return this.getCycleItem(this.DIZHI, idx);
      case "chinese-formal":
        return this.formatFormalDigit(idx);
      case "chinese-chapter":
        return `第${this.formatSimpleDigit(idx)}章`;
      case "chinese-parenthesis":
        return `（${this.formatSimpleDigit(idx)}）`;
      default:
        return String(idx);
    }
  }

  private static getCycleItem(list: string[], idx: number): string {
    const pos = (idx - 1) % list.length;
    return list[pos];
  }

  private static formatFormalDigit(idx: number): string {
    if (idx <= 10) return this.FORMAL_DIGITS[idx];
    if (idx < 20) return `拾${this.FORMAL_DIGITS[idx - 10]}`;
    const tens = Math.floor(idx / 10);
    const ones = idx % 10;
    return `${this.FORMAL_DIGITS[tens]}拾${ones > 0 ? this.FORMAL_DIGITS[ones] : ""}`;
  }

  private static formatSimpleDigit(idx: number): string {
    if (idx <= 10) return this.SIMP_DIGITS[idx];
    if (idx < 20) return `十${this.SIMP_DIGITS[idx - 10]}`;
    const tens = Math.floor(idx / 10);
    const ones = idx % 10;
    return `${this.SIMP_DIGITS[tens]}十${ones > 0 ? this.SIMP_DIGITS[ones] : ""}`;
  }
}
