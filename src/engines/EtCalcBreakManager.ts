/**
 * 电子表格 (ET) 可中断分时重算调度管理器
 * 对齐电子表格核心 KCalcBreakManager / ICalcService
 * 支持大批量公式重算时间片（如 16ms）切片，高优先级响应用户键盘/鼠标交互挂起计算
 */

export interface IEtCalcTask {
  cellKey: string;
  calculate: () => void;
}

export class EtCalcBreakManager {
  private isInterrupted = false;
  private readonly queue: IEtCalcTask[] = [];

  public requestBreak(): void {
    this.isInterrupted = true;
  }

  public resetBreak(): void {
    this.isInterrupted = false;
  }

  public hasBreakRequested(): boolean {
    return this.isInterrupted;
  }

  public enqueueTasks(tasks: readonly IEtCalcTask[]): void {
    for (const t of tasks) {
      this.queue.push(t);
    }
  }

  public getPendingTaskCount(): number {
    return this.queue.length;
  }

  public clearQueue(): void {
    this.queue.length = 0;
    this.isInterrupted = false;
  }

  public executeTimeSlice(maxDurationMs = 16): {
    completed: number;
    hasRemaining: boolean;
    yieldedForBreak: boolean;
  } {
    const startTime = performance.now();
    let completed = 0;

    while (this.queue.length > 0) {
      if (this.isInterrupted) {
        return { completed, hasRemaining: this.queue.length > 0, yieldedForBreak: true };
      }

      const task = this.queue.shift();
      if (task) {
        task.calculate();
        completed += 1;
      }

      if (performance.now() - startTime >= maxDurationMs) {
        return { completed, hasRemaining: this.queue.length > 0, yieldedForBreak: false };
      }
    }

    return { completed, hasRemaining: false, yieldedForBreak: false };
  }
}
