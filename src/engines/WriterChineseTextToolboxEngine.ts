export interface FormatStats {
  removedEmptyParagraphsCount: number;
  indentedParagraphsCount: number;
  convertedPunctuationCount: number;
  normalizedSpacesCount: number;
}

export interface FormatResult {
  paragraphs: string[];
  stats: FormatStats;
}

const HALF_TO_FULL_PUNCT: Record<string, string> = {
  ",": "，",
  "?": "？",
  "!": "！",
  ":": "：",
  ";": "；",
  "(": "（",
  ")": "）"
};

const FULL_TO_HALF_PUNCT: Record<string, string> = {
  "，": ",",
  "？": "?",
  "！": "!",
  "：": ":",
  "；": ";",
  "（": "(",
  "）": ")"
};

export class WriterChineseTextToolboxEngine {
  public static removeEmptyParagraphs(paragraphs: readonly string[]): {
    cleaned: string[];
    removedCount: number;
  } {
    const cleaned: string[] = [];
    let removedCount = 0;

    for (const p of paragraphs) {
      const trimmed = p.replace(/[\s\u3000\u00A0]+/g, "");
      if (trimmed.length === 0) {
        removedCount++;
      } else {
        cleaned.push(p);
      }
    }
    return { cleaned, removedCount };
  }

  public static applyFirstLineIndent(
    paragraphs: readonly string[],
    indentChars = 2
  ): { cleaned: string[]; modifiedCount: number } {
    const indentPrefix = "\u3000".repeat(indentChars);
    const cleaned: string[] = [];
    let modifiedCount = 0;

    for (const p of paragraphs) {
      const stripped = p.replace(/^[\s\u3000\u00A0]+/, "");
      if (stripped.length === 0) {
        cleaned.push(p);
        continue;
      }
      if (!p.startsWith(indentPrefix)) {
        cleaned.push(`${indentPrefix}${stripped}`);
        modifiedCount++;
      } else {
        cleaned.push(p);
      }
    }
    return { cleaned, modifiedCount };
  }

  public static convertPunctuation(text: string, toFullWidth: boolean): { result: string; count: number } {
    let count = 0;
    if (toFullWidth) {
      // 英文句号非数字间转中文句号
      let current = text.replace(/(\D)\.(\D|$)/g, (_m, p1, p2) => {
        count++;
        return `${p1}。${p2}`;
      });
      current = current.replace(/[,?!:;()]/g, (char) => {
        const full = HALF_TO_FULL_PUNCT[char];
        if (full) {
          count++;
          return full;
        }
        return char;
      });
      return { result: current, count };
    }

    const current = text.replace(/[，。？！：；（）]/g, (char) => {
      count++;
      if (char === "。") return ".";
      return FULL_TO_HALF_PUNCT[char] || char;
    });
    return { result: current, count };
  }

  public static normalizeSpacesAndSoftReturns(text: string): { result: string; count: number } {
    let count = 0;
    // 软回车 \v \u000B 替换为标准硬回车 \n
    let current = text.replace(/[\v\u000B]/g, () => {
      count++;
      return "\n";
    });
    // 多个连续空格合并为单个半角或全角空格
    current = current.replace(/ {2,}/g, () => {
      count++;
      return " ";
    });
    return { result: current, count };
  }

  public static oneClickFormatChineseDocument(paragraphs: readonly string[]): FormatResult {
    const { cleaned: noEmptyParas, removedCount } = WriterChineseTextToolboxEngine.removeEmptyParagraphs(paragraphs);
    const { cleaned: indentedParas, modifiedCount: indentCount } = WriterChineseTextToolboxEngine.applyFirstLineIndent(noEmptyParas, 2);

    let totalPunctCount = 0;
    let totalNormCount = 0;

    const finalParas = indentedParas.map((p) => {
      const { result: normText, count: normCount } = WriterChineseTextToolboxEngine.normalizeSpacesAndSoftReturns(p);
      totalNormCount += normCount;
      const { result: punctText, count: punctCount } = WriterChineseTextToolboxEngine.convertPunctuation(normText, true);
      totalPunctCount += punctCount;
      return punctText;
    });

    return {
      paragraphs: finalParas,
      stats: {
        removedEmptyParagraphsCount: removedCount,
        indentedParagraphsCount: indentCount,
        convertedPunctuationCount: totalPunctCount,
        normalizedSpacesCount: totalNormCount
      }
    };
  }
}
