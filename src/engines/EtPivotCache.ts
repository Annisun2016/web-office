/**
 * 电子表格 (ET) 数据透视表列式缓存管理器 (PivotCache)
 * 对齐电子表格核心 CPivotCaches 与 pivot_core 规范
 * 源数据采用列式存储与字典编码（Dictionary Encoding），极大缩减内存
 */

export type PivotScalarValue = string | number | boolean | null;

export class EtPivotCache {
  private readonly columnNames: string[] = [];
  private readonly columns = new Map<string, PivotScalarValue[]>();
  private readonly dictionaries = new Map<string, Map<PivotScalarValue, number>>();
  private readonly encodedColumns = new Map<string, number[]>();
  private recordCount = 0;

  constructor(records: readonly Record<string, PivotScalarValue>[]) {
    this.buildCache(records);
  }

  private buildCache(records: readonly Record<string, PivotScalarValue>[]): void {
    if (records.length === 0) return;
    this.recordCount = records.length;
    const first = records[0];

    for (const key of Object.keys(first)) {
      this.columnNames.push(key);
      this.columns.set(key, []);
      this.dictionaries.set(key, new Map());
      this.encodedColumns.set(key, []);
    }

    for (const record of records) {
      for (const col of this.columnNames) {
        const val = record[col] ?? null;
        this.columns.get(col)!.push(val);

        const dict = this.dictionaries.get(col)!;
        let code = dict.get(val);
        if (code === undefined) {
          code = dict.size;
          dict.set(val, code);
        }
        this.encodedColumns.get(col)!.push(code);
      }
    }
  }

  public getColumnNames(): readonly string[] {
    return this.columnNames;
  }

  public getRecordCount(): number {
    return this.recordCount;
  }

  public getColumnValues(colName: string): readonly PivotScalarValue[] {
    return this.columns.get(colName) ?? [];
  }

  public getUniqueValues(colName: string): PivotScalarValue[] {
    const dict = this.dictionaries.get(colName);
    return dict ? Array.from(dict.keys()) : [];
  }

  public getValueAt(rowIdx: number, colName: string): PivotScalarValue {
    const colList = this.columns.get(colName);
    if (!colList || rowIdx < 0 || rowIdx >= colList.length) return null;
    return colList[rowIdx];
  }
}
