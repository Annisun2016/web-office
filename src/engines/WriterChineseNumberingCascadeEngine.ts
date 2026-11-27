export type ChineseNumberingLevel = 1 | 2 | 3 | 4 | 5;

export interface ParsedNumberingInfo {
  level: ChineseNumberingLevel;
  numberValue: number;
  prefix: string;
  contentText: string;
}

const CHINESE_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
const CIRCLED_NUMBERS = ["", "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳"];

export class WriterChineseNumberingCascadeEngine {
  public static numberToChinese(num: number): string {
    if (num <= 0) return "零";
    if (num <= 10) return CHINESE_DIGITS[num];
    if (num < 20) return `十${CHINESE_DIGITS[num % 10] === "零" ? "" : CHINESE_DIGITS[num % 10]}`;
    if (num < 100) {
      const ten = Math.floor(num / 10);
      const rest = num % 10;
      return `${CHINESE_DIGITS[ten]}十${rest > 0 ? CHINESE_DIGITS[rest] : ""}`;
    }
    return String(num);
  }

  public static chineseToNumber(chinese: string): number {
    const trimmed = chinese.trim();
    const idx = CHINESE_DIGITS.indexOf(trimmed);
    if (idx > 0) return idx;
    if (trimmed.startsWith("十")) {
      const second = trimmed.slice(1);
      return 10 + (second ? CHINESE_DIGITS.indexOf(second) : 0);
    }
    if (trimmed.includes("十")) {
      const [tenPart, restPart] = trimmed.split("十");
      const tenVal = CHINESE_DIGITS.indexOf(tenPart);
      const restVal = restPart ? CHINESE_DIGITS.indexOf(restPart) : 0;
      return (tenVal > 0 ? tenVal : 1) * 10 + (restVal > 0 ? restVal : 0);
    }
    return parseInt(trimmed, 10) || 1;
  }

  public static parseNumbering(line: string): ParsedNumberingInfo | null {
    const l1 = line.match(/^([一二三四五六七八九十百]+)[、.．]\s*(.*)$/);
    if (l1) return { level: 1, numberValue: WriterChineseNumberingCascadeEngine.chineseToNumber(l1[1]), prefix: `${l1[1]}、`, contentText: l1[2] };
    const l2 = line.match(/^[（(]([一二三四五六七八九十百]+)[）)]\s*(.*)$/);
    if (l2) return { level: 2, numberValue: WriterChineseNumberingCascadeEngine.chineseToNumber(l2[1]), prefix: `（${l2[1]}）`, contentText: l2[2] };
    const l3 = line.match(/^(\d+)[.．、]\s*(.*)$/);
    if (l3) return { level: 3, numberValue: parseInt(l3[1], 10), prefix: `${l3[1]}.`, contentText: l3[2] };
    const l4 = line.match(/^[（(](\d+)[）)]\s*(.*)$/);
    if (l4) return { level: 4, numberValue: parseInt(l4[1], 10), prefix: `（${l4[1]}）`, contentText: l4[2] };
    const l5 = line.match(/^([①②③④⑤⑥⑦⑧⑨⑩])\s*(.*)$/);
    if (l5) {
      const idx = CIRCLED_NUMBERS.indexOf(l5[1]);
      return { level: 5, numberValue: idx > 0 ? idx : 1, prefix: l5[1], contentText: l5[2] };
    }
    return null;
  }

  public static formatPrefix(level: ChineseNumberingLevel, value: number): string {
    if (level === 1) {
      return `${WriterChineseNumberingCascadeEngine.numberToChinese(value)}、`;
    }
    if (level === 2) {
      return `（${WriterChineseNumberingCascadeEngine.numberToChinese(value)}）`;
    }
    if (level === 3) {
      return `${value}.`;
    }
    if (level === 4) {
      return `（${value}）`;
    }
    const idx = Math.min(Math.max(1, value), CIRCLED_NUMBERS.length - 1);
    return CIRCLED_NUMBERS[idx];
  }

  public static handleEnterKey(line: string): { insertPrefix: string; shouldClear: boolean } {
    const parsed = WriterChineseNumberingCascadeEngine.parseNumbering(line);
    if (!parsed) {
      return { insertPrefix: "", shouldClear: false };
    }
    if (parsed.contentText.trim() === "") {
      return { insertPrefix: "", shouldClear: true };
    }
    const nextPrefix = WriterChineseNumberingCascadeEngine.formatPrefix(
      parsed.level,
      parsed.numberValue + 1
    );
    return { insertPrefix: `${nextPrefix} `, shouldClear: false };
  }

  public static adjustLevel(
    currentLevel: ChineseNumberingLevel,
    delta: number
  ): ChineseNumberingLevel {
    const newLvl = currentLevel + delta;
    if (newLvl < 1) return 1;
    if (newLvl > 5) return 5;
    return newLvl as ChineseNumberingLevel;
  }
}
