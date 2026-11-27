/**
 * 电子表格 (ET) 单元格多维原子属性仓储 (AtomVariety)
 * 对齐电子表格核心 KAtomVariety2 架构
 * 批注、迷你图、富文本切片、超链接等稀疏附加属性解耦管理
 */

export interface IEtCommentAtom {
  author: string;
  text: string;
  createdAt: number;
  resolved?: boolean;
}

export interface IEtSparklineAtom {
  type: "line" | "column" | "win_loss";
  sourceRange: string;
  highlightFirst?: boolean;
  highlightLast?: boolean;
  highlightNegative?: boolean;
}

export interface IEtHyperlinkAtom {
  target: string;
  tooltip?: string;
  isInternalSheet?: boolean;
}

export interface IEtRichTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  fontColor?: string;
  fontSizePt?: number;
}

export interface IEtCellVarietyProps {
  comment?: IEtCommentAtom;
  sparkline?: IEtSparklineAtom;
  hyperlink?: IEtHyperlinkAtom;
  richTextRuns?: readonly IEtRichTextRun[];
  customMeta?: Record<string, string | number | boolean>;
}

export class EtCellAtomVariety {
  private readonly store = new Map<string, IEtCellVarietyProps>();

  private makeKey(row: number, col: number): string {
    return `${row}:${col}`;
  }

  public setComment(row: number, col: number, comment: IEtCommentAtom): void {
    const key = this.makeKey(row, col);
    const existing = this.store.get(key) ?? {};
    this.store.set(key, { ...existing, comment });
  }

  public getComment(row: number, col: number): Readonly<IEtCommentAtom> | undefined {
    return this.store.get(this.makeKey(row, col))?.comment;
  }

  public deleteComment(row: number, col: number): boolean {
    const key = this.makeKey(row, col);
    const existing = this.store.get(key);
    if (!existing || !existing.comment) return false;
    delete existing.comment;
    return true;
  }

  public setSparkline(row: number, col: number, sparkline: IEtSparklineAtom): void {
    const key = this.makeKey(row, col);
    const existing = this.store.get(key) ?? {};
    this.store.set(key, { ...existing, sparkline });
  }

  public getSparkline(row: number, col: number): Readonly<IEtSparklineAtom> | undefined {
    return this.store.get(this.makeKey(row, col))?.sparkline;
  }

  public setHyperlink(row: number, col: number, hyperlink: IEtHyperlinkAtom): void {
    const key = this.makeKey(row, col);
    const existing = this.store.get(key) ?? {};
    this.store.set(key, { ...existing, hyperlink });
  }

  public getHyperlink(row: number, col: number): Readonly<IEtHyperlinkAtom> | undefined {
    return this.store.get(this.makeKey(row, col))?.hyperlink;
  }

  public setRichTextRuns(row: number, col: number, runs: readonly IEtRichTextRun[]): void {
    const key = this.makeKey(row, col);
    const existing = this.store.get(key) ?? {};
    this.store.set(key, { ...existing, richTextRuns: [...runs] });
  }

  public getRichTextRuns(row: number, col: number): readonly IEtRichTextRun[] | undefined {
    return this.store.get(this.makeKey(row, col))?.richTextRuns;
  }

  public clearCellVariety(row: number, col: number): boolean {
    return this.store.delete(this.makeKey(row, col));
  }

  public hasVariety(row: number, col: number): boolean {
    return this.store.has(this.makeKey(row, col));
  }

  public clear(): void {
    this.store.clear();
  }

  public size(): number {
    return this.store.size;
  }
}
