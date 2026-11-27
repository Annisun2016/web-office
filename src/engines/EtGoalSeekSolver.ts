/**
 * 电子表格 (ET) 单变量求解逆向倒推器 (Goal Seek)
 * 对齐电子表格核心 单变量求解与割线法/二分法迭代收敛算法
 * 给定目标公式 f(x) 与目标值 target，自动逆推输入单元格变量的最优数值
 */

export interface IGoalSeekOptions {
  targetValue: number;
  initialGuess?: number;
  maxIterations?: number;
  tolerance?: number;
}

export interface IGoalSeekResult {
  converged: boolean;
  solution: number;
  iterations: number;
  finalDifference: number;
}

export class EtGoalSeekSolver {
  public static solve(
    evaluator: (x: number) => number,
    options: IGoalSeekOptions
  ): IGoalSeekResult {
    const target = options.targetValue;
    const maxIter = options.maxIterations ?? 100;
    const tol = options.tolerance ?? 1e-6;

    let x0 = options.initialGuess ?? 0;
    let y0 = evaluator(x0) - target;
    if (Math.abs(y0) <= tol) {
      return { converged: true, solution: x0, iterations: 0, finalDifference: y0 };
    }

    let x1 = x0 + (Math.abs(x0) < 1 ? 1 : Math.abs(x0) * 0.1);
    let y1 = evaluator(x1) - target;

    for (let iter = 1; iter <= maxIter; iter += 1) {
      if (Math.abs(y1) <= tol) {
        return { converged: true, solution: x1, iterations: iter, finalDifference: y1 };
      }

      const diff = y1 - y0;
      if (Math.abs(diff) < 1e-14) {
        // 斜率平坦，扰动自救
        x1 += 0.01;
        y1 = evaluator(x1) - target;
        continue;
      }

      const xNext = x1 - (y1 * (x1 - x0)) / diff;
      x0 = x1;
      y0 = y1;
      x1 = xNext;
      y1 = evaluator(x1) - target;
    }

    return {
      converged: Math.abs(y1) <= tol,
      solution: x1,
      iterations: maxIter,
      finalDifference: y1
    };
  }
}
