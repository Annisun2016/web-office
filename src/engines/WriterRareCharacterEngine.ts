export interface RareCharOccurrence {
  char: string;
  codePoint: number;
  index: number;
  isPua: boolean;
  isExtBToG: boolean;
}

export class WriterRareCharacterEngine {
  public static isRareCjkCharacter(codePoint: number): boolean {
    // PUA 私用区 (E000-F8FF, F0000-FFFFD, 100000-10FFFD)
    if (
      (codePoint >= 0xe000 && codePoint <= 0xf8ff) ||
      (codePoint >= 0xf0000 && codePoint <= 0xffffd) ||
      (codePoint >= 0x100000 && codePoint <= 0x10fffd)
    ) {
      return true;
    }

    // CJK 统一表意文字扩展 A ~ I (3400-4DBF, 20000-2A6DF, 2A700-2B73F, 2B740-2B81F, 2B820-2CEAF, 2CEB0-2EBEF, 30000-3134F, 31350-323AF)
    if (
      (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
      (codePoint >= 0x20000 && codePoint <= 0x323af)
    ) {
      return true;
    }

    return false;
  }

  public static scanRareCharacters(text: string): RareCharOccurrence[] {
    const list: RareCharOccurrence[] = [];
    let charIndex = 0;

    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && this.isRareCjkCharacter(cp)) {
        const isPua =
          (cp >= 0xe000 && cp <= 0xf8ff) ||
          (cp >= 0xf0000 && cp <= 0xffffd) ||
          (cp >= 0x100000 && cp <= 0x10fffd);
        const isExtBToG = cp >= 0x20000 && cp <= 0x323af;

        list.push({
          char: ch,
          codePoint: cp,
          index: charIndex,
          isPua,
          isExtBToG
        });
      }
      charIndex += ch.length;
    }

    return list;
  }

  public static wrapRareCharacters(text: string, fontFallback?: string): string {
    const fallback = fontFallback ? `'${fontFallback}',` : "";
    let result = "";

    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && this.isRareCjkCharacter(cp)) {
        result += `<span class="wo-cjk-rare-char" style="display:inline-block;width:1em;height:1em;line-height:1em;vertical-align:-0.05em;text-align:center;font-family:${fallback}'SimSun-ExtB','MingLiU-ExtB','Source Han Serif',serif;">${ch}</span>`;
      } else {
        result += ch;
      }
    }

    return result;
  }
}
