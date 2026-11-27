export interface PhoneticWordEntry {
  word: string;
  pinyins: string[];
}

export interface PhoneticRubySegment {
  char: string;
  pinyin: string;
}

export interface PolyphoneEngineOptions {
  alignment?: "center" | "left" | "right" | "distribute";
  fontSizePt?: number;
}

const COMMON_POLYPHONE_WORDS: readonly PhoneticWordEntry[] = Object.freeze([
  { word: "重要", pinyins: ["zhòng", "yào"] },
  { word: "重量", pinyins: ["zhòng", "liàng"] },
  { word: "重复", pinyins: ["chóng", "fù"] },
  { word: "重新", pinyins: ["chóng", "xīn"] },
  { word: "重阳", pinyins: ["chóng", "yáng"] },
  { word: "银行", pinyins: ["yín", "háng"] },
  { word: "行业", pinyins: ["háng", "yè"] },
  { word: "行走", pinyins: ["xíng", "zǒu"] },
  { word: "行动", pinyins: ["xíng", "dòng"] },
  { word: "音乐", pinyins: ["yīn", "yuè"] },
  { word: "乐曲", pinyins: ["yuè", "qǔ"] },
  { word: "快乐", pinyins: ["kuài", "lè"] },
  { word: "乐观", pinyins: ["lè", "guān"] },
  { word: "慢慢地", pinyins: ["màn", "màn", "de"] },
  { word: "土地", pinyins: ["tǔ", "dì"] },
  { word: "参差", pinyins: ["cēn", "cī"] },
  { word: "参加", pinyins: ["cān", "jiā"] },
  { word: "便宜", pinyins: ["pián", "yi"] },
  { word: "方便", pinyins: ["fāng", "biàn"] }
]);

const SINGLE_CHAR_FALLBACKS: Record<string, string> = {
  重: "zhòng",
  行: "xíng",
  乐: "lè",
  地: "dì",
  参: "cān",
  差: "chà",
  便: "biàn"
};

export class WriterPhoneticPolyphoneEngine {
  private static wordMap: Map<string, string[]> = new Map(
    COMMON_POLYPHONE_WORDS.map((e) => [e.word, e.pinyins])
  );

  private static maxWordLen = 4;

  public static disambiguatePolyphones(text: string): PhoneticRubySegment[] {
    const results: PhoneticRubySegment[] = [];
    let i = 0;

    while (i < text.length) {
      let matched = false;
      const curMax = Math.min(WriterPhoneticPolyphoneEngine.maxWordLen, text.length - i);

      for (let len = curMax; len >= 2; len--) {
        const sub = text.substring(i, i + len);
        const pinyins = WriterPhoneticPolyphoneEngine.wordMap.get(sub);
        if (pinyins && pinyins.length === len) {
          for (let k = 0; k < len; k++) {
            results.push({ char: sub[k], pinyin: pinyins[k] });
          }
          i += len;
          matched = true;
          break;
        }
      }

      if (!matched) {
        const char = text[i];
        const pinyin = SINGLE_CHAR_FALLBACKS[char] || "";
        results.push({ char, pinyin });
        i++;
      }
    }
    return results;
  }

  public static generateRubyHtml(
    text: string,
    options: PolyphoneEngineOptions = {}
  ): string {
    const segments = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(text);
    const align = options.alignment ?? "center";

    const rubySpans = segments.map((seg) => {
      if (!seg.pinyin) return seg.char;
      return `<ruby style="ruby-align:${align};">${seg.char}<rp>(</rp><rt style="font-size:0.6em;color:#475569;">${seg.pinyin}</rt><rp>)</rp></ruby>`;
    }).join("");

    return `<span class="wo-phonetic-guide" data-wo-phonetic="1">${rubySpans}</span>`;
  }

  public static generateOpenXmlRuby(
    text: string,
    options: PolyphoneEngineOptions = {}
  ): string {
    const segments = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(text);
    const align = options.alignment === "distribute" ? "distributeLetter" : "center";

    return segments.map((seg) => {
      if (!seg.pinyin) {
        return `<w:r><w:t>${seg.char}</w:t></w:r>`;
      }
      return `<w:ruby>
        <w:rubyPr>
          <w:rubyAlign w:val="${align}"/>
          <w:hps w:val="10"/>
          <w:hpsRaise w:val="18"/>
          <w:hpsBaseText w:val="20"/>
        </w:rubyPr>
        <w:rt><w:r><w:t>${seg.pinyin}</w:t></w:r></w:rt>
        <w:rubyBase><w:r><w:t>${seg.char}</w:t></w:r></w:rubyBase>
      </w:ruby>`;
    }).join("");
  }
}
