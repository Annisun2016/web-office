import { IEtGridRange } from "./EtSparseMatrixEngine";

/**
 * 电子表格 (ET) 三层离屏渲染缓冲与脏矩形管理引擎
 * 对齐电子表格核心 griddrawer.framework 与 KxEtView::GetLayerBuffer / CommitLayerBuffer
 * 分层：Layer 0 (内容底图), Layer 1 (数据可视化条/迷你图/批注), Layer 2 (选区/填充柄/交互)
 */

export type GridLayerIndex = 0 | 1 | 2;

export interface IDirtyRegion {
  range: IEtGridRange;
  layer: GridLayerIndex;
}

export interface IRenderCellPayload {
  row: number;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fillColor?: string;
  hasDataBar?: boolean;
  dataBarPercent?: number;
  hasComment?: boolean;
  hasSparkline?: boolean;
}

export interface ISelectionHighlight {
  rect: { x: number; y: number; width: number; height: number };
  activeCellRect: { x: number; y: number; width: number; height: number };
  hasFillHandle: boolean;
  isMarchingAnts?: boolean;
}

export class EtGridLayerRenderer {
  private readonly dirtyQueue: IDirtyRegion[] = [];

  public markDirty(layer: GridLayerIndex, range: IEtGridRange): void {
    this.dirtyQueue.push({ layer, range });
  }

  public getDirtyRegions(): readonly IDirtyRegion[] {
    return this.dirtyQueue;
  }

  public clearDirtyRegions(): void {
    this.dirtyQueue.length = 0;
  }

  public renderLayer0Content(
    ctx: CanvasRenderingContext2D,
    cells: readonly IRenderCellPayload[],
    gridLineColor = "#E1E1E1"
  ): void {
    for (const cell of cells) {
      if (cell.fillColor) {
        ctx.fillStyle = cell.fillColor;
        ctx.fillRect(cell.x, cell.y, cell.width, cell.height);
      }
      ctx.strokeStyle = gridLineColor;
      ctx.strokeRect(cell.x, cell.y, cell.width, cell.height);

      if (cell.text) {
        ctx.fillStyle = "#333333";
        ctx.font = "12px sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(cell.text, cell.x + 6, cell.y + cell.height / 2);
      }
    }
  }

  public renderLayer1VisualOverlays(
    ctx: CanvasRenderingContext2D,
    cells: readonly IRenderCellPayload[]
  ): void {
    for (const cell of cells) {
      if (cell.hasDataBar && typeof cell.dataBarPercent === "number") {
        const barW = Math.max(0, (cell.width - 4) * (cell.dataBarPercent / 100));
        ctx.fillStyle = "rgba(99, 142, 198, 0.4)";
        ctx.fillRect(cell.x + 2, cell.y + 2, barW, cell.height - 4);
      }
      if (cell.hasComment) {
        ctx.fillStyle = "#FF0000";
        ctx.beginPath();
        ctx.moveTo(cell.x + cell.width - 6, cell.y);
        ctx.lineTo(cell.x + cell.width, cell.y);
        ctx.lineTo(cell.x + cell.width, cell.y + 6);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  public renderLayer2Interactions(
    ctx: CanvasRenderingContext2D,
    selection: ISelectionHighlight,
    accentColor = "#107C41"
  ): void {
    // 选区半透明高亮
    ctx.fillStyle = "rgba(16, 124, 65, 0.1)";
    ctx.fillRect(selection.rect.x, selection.rect.y, selection.rect.width, selection.rect.height);

    // 活动单元格粗边框
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 2;
    if (selection.isMarchingAnts) {
      ctx.setLineDash([4, 4]);
    } else {
      ctx.setLineDash([]);
    }
    ctx.strokeRect(selection.rect.x, selection.rect.y, selection.rect.width, selection.rect.height);
    ctx.setLineDash([]);

    // 填充柄 (Fill Handle)
    if (selection.hasFillHandle) {
      const handleSize = 6;
      const hx = selection.rect.x + selection.rect.width - handleSize / 2;
      const hy = selection.rect.y + selection.rect.height - handleSize / 2;
      ctx.fillStyle = accentColor;
      ctx.fillRect(hx, hy, handleSize, handleSize);
    }
  }
}
