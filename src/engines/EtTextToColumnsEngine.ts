/**
 * 电子表格 (ET) 结构化数据物理分列引擎 (Text to Columns)
 * 对齐电子表格核心 分列向导：支持定界符模式与固定宽度切分
 */

export interface IDelimitedOptions {
  mode: "DELIMITED";
  delimiters: {
    comma?: boolean;
    tab?: boolean;
    semicolon?: boolean;
    space?: boolean;
    customChar?: string;
  };
  treatConsecutiveAsOne?: boolean;
}

export interface IFixedWidthOptions {
  mode: "FIXED_WIDTH";
  cutOffsets: readonly number[]; // 例如 [5, 12, 20]
}

export type TextToColumnsOptions = IDelimitedOptions | IFixedWidthOptions;

export class EtTextToColumnsEngine {
  public static splitLines(
    rawLines: readonly string[],
    options: TextToColumnsOptions
  ): string[][] {
    if (options.mode === "FIXED_WIDTH") {
      return this.splitByFixedWidth(rawLines, options.cutOffsets);
    }
    return this.splitByDelimiters(rawLines, options);
  }

  private static splitByFixedWidth(
    rawLines: readonly string[],
    cutOffsets: readonly number[]
  ): string[][] {
    const sortedOffsets = [...cutOffsets].sort((a, b) => a - b);
    const result: string[][] = [];

    for (const line of rawLines) {
      const row: string[] = [];
      let lastPos = 0;
      for (const off of sortedOffsets) {
        if (off > lastPos) {
          row.push(line.substring(lastPos, off).trim());
          lastPos = off;
        }
      }
      if (lastPos < line.length) {
        row.push(line.substring(lastPos).trim());
      }
      result.push(row);
    }
    return result;
  }

  private static splitByDelimiters(
    rawLines: readonly string[],
    options: IDelimitedOptions
  ): string[][] {
    const regexPattern = this.buildDelimiterRegex(options);
    const result: string[][] = [];

    for (const line of rawLines) {
      const parts = line.split(regexPattern);
      const row = options.treatConsecutiveAsOne ? parts.filter((p) => p.length > 0) : parts;
      result.push(row.map((p) => p.trim()));
    }
    return result;
  }

  private static buildDelimiterRegex(options: IDelimitedOptions): RegExp {
    const chars: string[] = [];
    if (options.delimiters.comma) chars.push(",");
    if (options.delimiters.tab) chars.push("\t");
    if (options.delimiters.semicolon) chars.push(";");
    if (options.delimiters.space) chars.push(" ");
    if (options.delimiters.customChar) {
      chars.push(options.delimiters.customChar.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, "\\$&"));
    }

    if (chars.length === 0) {
      chars.push(",");
    }

    const setStr = `[${chars.join("")}]`;
    return new RegExp(options.treatConsecutiveAsOne ? `${setStr}+` : setStr);
  }
}
