import { IEtGridRange } from "./EtSparseMatrixEngine";

/**
 * 电子表格 (ET) 超大工作表双模式依赖切换器
 * 对齐电子表格核心 FmlaRegionLocal::FMLA_REGION_SHEET_NORMAL 与 FMLA_REGION_SHEET_HUGE
 * 当公式与脏单元格规模超出阈值时，自动由逐单元格跟踪切换为分块范围粗粒度跟踪
 */

export const HUGE_MODE_CELL_THRESHOLD = 5000;
export const HUGE_BLOCK_SIZE = 128; // 每块 128x128 单元格

export type FmlaRegionMode = "NORMAL" | "HUGE";

export class EtHugeSheetDependencyMode {
  private currentMode: FmlaRegionMode = "NORMAL";
  private readonly dirtyBlocks = new Set<string>();

  private makeBlockKey(blockRow: number, blockCol: number): string {
    return `${blockRow}:${blockCol}`;
  }

  public evaluateMode(nonEmptyCount: number, formulaCount: number): FmlaRegionMode {
    if (nonEmptyCount >= HUGE_MODE_CELL_THRESHOLD || formulaCount >= HUGE_MODE_CELL_THRESHOLD) {
      this.currentMode = "HUGE";
    } else {
      this.currentMode = "NORMAL";
    }
    return this.currentMode;
  }

  public getMode(): FmlaRegionMode {
    return this.currentMode;
  }

  public markRangeDirty(range: IEtGridRange): void {
    if (this.currentMode === "NORMAL") {
      return;
    }
    const startBlockR = Math.floor(range.startRow / HUGE_BLOCK_SIZE);
    const endBlockR = Math.floor(range.endRow / HUGE_BLOCK_SIZE);
    const startBlockC = Math.floor(range.startCol / HUGE_BLOCK_SIZE);
    const endBlockC = Math.floor(range.endCol / HUGE_BLOCK_SIZE);

    for (let br = startBlockR; br <= endBlockR; br += 1) {
      for (let bc = startBlockC; bc <= endBlockC; bc += 1) {
        this.dirtyBlocks.add(this.makeBlockKey(br, bc));
      }
    }
  }

  public isBlockDirty(row: number, col: number): boolean {
    if (this.currentMode === "NORMAL") {
      return true; // 普通模式下由精确 DAG 判定
    }
    const br = Math.floor(row / HUGE_BLOCK_SIZE);
    const bc = Math.floor(col / HUGE_BLOCK_SIZE);
    return this.dirtyBlocks.has(this.makeBlockKey(br, bc));
  }

  public clearDirtyBlocks(): void {
    this.dirtyBlocks.clear();
  }
}
