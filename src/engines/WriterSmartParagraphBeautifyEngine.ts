export interface SmartBeautifyOptions {
  removeEmptyLines?: boolean;
  mergeBrokenLines?: boolean;
  trimManualSpaces?: boolean;
  indentTwoCharacters?: boolean;
}

export class WriterSmartParagraphBeautifyEngine {
  private static readonly END_PUNCTS = new Set(["。", "！", "？", "…", "；", "”", "’", "）", "】", "："]);

  public static beautifyText(rawText: string, options?: SmartBeautifyOptions): string {
    const opts = {
      removeEmptyLines: true,
      mergeBrokenLines: true,
      trimManualSpaces: true,
      indentTwoCharacters: true,
      ...options
    };

    let lines = rawText.split(/\r?\n/);

    if (opts.trimManualSpaces) {
      lines = lines.map((l) => l.replace(/^[\s\u3000\t]+/, "").replace(/[\s\u3000\t]+$/, ""));
    }

    if (opts.mergeBrokenLines) {
      lines = this.mergePseudoParagraphs(lines);
    }

    if (opts.removeEmptyLines) {
      lines = lines.filter((l) => l.trim().length > 0);
    }

    if (opts.indentTwoCharacters) {
      lines = lines.map((l) => (l.length > 0 ? "\u3000\u3000" + l : l));
    }

    return lines.join("\n");
  }

  private static mergePseudoParagraphs(lines: string[]): string[] {
    const merged: string[] = [];
    let buffer = "";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim().length === 0) {
        if (buffer) {
          merged.push(buffer);
          buffer = "";
        }
        merged.push("");
        continue;
      }

      if (buffer.length === 0) {
        buffer = line;
      } else {
        const lastChar = buffer.charAt(buffer.length - 1);
        // 如果上一行结尾不是终止标点，合并当前行（PDF 复制假换行）
        if (!this.END_PUNCTS.has(lastChar)) {
          buffer += line;
        } else {
          merged.push(buffer);
          buffer = line;
        }
      }
    }

    if (buffer) {
      merged.push(buffer);
    }

    return merged;
  }
}
