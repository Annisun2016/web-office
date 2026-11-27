export interface DuplicateMatch {
  paragraphIndex: number;
  similarity: number;
  highlightedHtml: string;
  matchedSnippets: string[];
  synonymSuggestions: Array<{ original: string; alternatives: string[] }>;
}

export interface DuplicateDetectionOptions {
  ngramSize?: number;
  threshold?: number; // 0.0 ~ 1.0, 默认 0.5
}

export class WriterDuplicateDetectionEngine {
  private static readonly SYNONYM_DICT: Record<string, string[]> = {
    显著: ["明显", "极大", "突出"],
    优化: ["改进", "完善", "提升"],
    开展: ["推进", "实施", "执行"],
    构建: ["搭建", "建立", "健全"],
    分析: ["剖析", "解析", "探讨"]
  };

  public static detectDuplicates(
    candidateParagraphs: string[],
    referenceParagraphs: string[],
    options?: DuplicateDetectionOptions
  ): DuplicateMatch[] {
    const ngramSize = options?.ngramSize ?? 3;
    const threshold = options?.threshold ?? 0.5;

    const refNgrams = new Set<string>();
    for (const ref of referenceParagraphs) {
      for (const gram of this.extractNgrams(ref, ngramSize)) {
        refNgrams.add(gram);
      }
    }

    const matches: DuplicateMatch[] = [];
    for (let i = 0; i < candidateParagraphs.length; i++) {
      const p = candidateParagraphs[i];
      const pGrams = this.extractNgrams(p, ngramSize);
      if (pGrams.length === 0) continue;

      let hitCount = 0;
      const matchedSnippets: string[] = [];
      for (const g of pGrams) {
        if (refNgrams.has(g)) {
          hitCount++;
          matchedSnippets.push(g);
        }
      }

      const similarity = hitCount / pGrams.length;
      if (similarity >= threshold) {
        const highlightedHtml = this.highlightMatches(p, matchedSnippets);
        const synonymSuggestions = this.findSynonymSuggestions(p);
        matches.push({
          paragraphIndex: i,
          similarity: Number(similarity.toFixed(2)),
          highlightedHtml,
          matchedSnippets: Array.from(new Set(matchedSnippets)),
          synonymSuggestions
        });
      }
    }

    return matches;
  }

  private static extractNgrams(text: string, n: number): string[] {
    const cleaned = text.replace(/[\s\p{P}]/gu, "");
    const grams: string[] = [];
    for (let i = 0; i <= cleaned.length - n; i++) {
      grams.push(cleaned.substring(i, i + n));
    }
    return grams;
  }

  private static highlightMatches(text: string, snippets: string[]): string {
    let result = text;
    const unique = Array.from(new Set(snippets)).sort((a, b) => b.length - a.length);
    for (const snip of unique) {
      const regex = new RegExp(snip, "g");
      result = result.replace(regex, `<span class="wo-duplicate-high-risk" style="color:#dc2626;text-decoration:underline wavy #dc2626;">${snip}</span>`);
    }
    return result;
  }

  private static findSynonymSuggestions(
    text: string
  ): Array<{ original: string; alternatives: string[] }> {
    const suggestions: Array<{ original: string; alternatives: string[] }> = [];
    for (const [key, vals] of Object.entries(this.SYNONYM_DICT)) {
      if (text.includes(key)) {
        suggestions.push({ original: key, alternatives: vals });
      }
    }
    return suggestions;
  }
}
