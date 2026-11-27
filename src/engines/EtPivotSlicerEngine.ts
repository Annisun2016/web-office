import { EtPivotCache, PivotScalarValue } from "./EtPivotCache";

/**
 * 电子表格 (ET) 数据透视表切片器引擎 (Pivot Slicer)
 * 支持多维切片联动筛选与受影响数据行索引快速提取
 */

export class EtPivotSlicerEngine {
  private readonly cache: EtPivotCache;
  private readonly selectedFilters = new Map<string, Set<PivotScalarValue>>();

  constructor(cache: EtPivotCache) {
    this.cache = cache;
  }

  public setFilter(field: string, selectedValues: readonly PivotScalarValue[]): void {
    if (selectedValues.length === 0) {
      this.selectedFilters.delete(field);
    } else {
      this.selectedFilters.set(field, new Set(selectedValues));
    }
  }

  public clearFilter(field: string): void {
    this.selectedFilters.delete(field);
  }

  public clearAllFilters(): void {
    this.selectedFilters.clear();
  }

  public getFilteredRecordIndices(): Set<number> {
    const totalRecords = this.cache.getRecordCount();
    const matched = new Set<number>();

    for (let i = 0; i < totalRecords; i += 1) {
      if (this.isRecordMatched(i)) {
        matched.add(i);
      }
    }
    return matched;
  }

  private isRecordMatched(recordIndex: number): boolean {
    for (const [field, allowedSet] of this.selectedFilters.entries()) {
      const val = this.cache.getValueAt(recordIndex, field);
      if (!allowedSet.has(val)) {
        return false;
      }
    }
    return true;
  }
}
