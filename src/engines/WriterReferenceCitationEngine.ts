export class WriterReferenceCitationEngine {
  public static compressCitationIndices(indices: number[]): string {
    if (indices.length === 0) return "";
    const sorted = Array.from(new Set(indices)).sort((a, b) => a - b);
    const ranges: string[] = [];

    let start = sorted[0];
    let prev = sorted[0];

    for (let i = 1; i < sorted.length; i++) {
      const curr = sorted[i];
      if (curr === prev + 1) {
        prev = curr;
      } else {
        ranges.push(this.formatRange(start, prev));
        start = curr;
        prev = curr;
      }
    }
    ranges.push(this.formatRange(start, prev));

    return `[${ranges.join(", ")}]`;
  }

  private static formatRange(start: number, end: number): string {
    if (start === end) return String(start);
    if (end === start + 1) return `${start}, ${end}`;
    return `${start}-${end}`;
  }

  public static compressCitationsInText(text: string): string {
    // 匹配连续相邻的文献引用标签，如 [1][2][3] 或 [1, 2, 3]
    const bracketGroupRegex = /(?:\[\d+\])+/g;

    return text.replace(bracketGroupRegex, (match) => {
      const numbers: number[] = [];
      const numRegex = /\d+/g;
      let numMatch: RegExpExecArray | null;
      while ((numMatch = numRegex.exec(match)) !== null) {
        numbers.push(parseInt(numMatch[0], 10));
      }
      return this.compressCitationIndices(numbers);
    });
  }

  public static renderSuperscriptCitation(citationText: string): string {
    return `<sup class="wo-ref-citation" style="font-size:75%;line-height:0;position:relative;vertical-align:baseline;top:-0.5em;color:#2563eb;font-weight:600;">${citationText}</sup>`;
  }
}
