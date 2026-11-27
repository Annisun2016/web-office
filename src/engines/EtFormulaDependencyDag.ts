/**
 * 电子表格 (ET) 公式依赖有向图与循环引用检测器
 * 对齐电子表格核心公式依赖拓扑、直接自环检出与环路尾部确定性重算
 */

export class EtFormulaDependencyDag {
  private readonly forwardGraph = new Map<string, Set<string>>(); // A -> B (A 依赖 B)
  private readonly backwardGraph = new Map<string, Set<string>>(); // B -> A (B 被 A 依赖)

  public clear(): void {
    this.forwardGraph.clear();
    this.backwardGraph.clear();
  }

  public setDependencies(cellKey: string, dependencies: readonly string[]): boolean {
    const upperKey = cellKey.toUpperCase();
    this.removeDependencies(upperKey);

    const depSet = new Set(dependencies.map((depItem) => depItem.toUpperCase()));
    this.forwardGraph.set(upperKey, depSet);

    for (const depKey of depSet) {
      let backSet = this.backwardGraph.get(depKey);
      if (!backSet) {
        backSet = new Set<string>();
        this.backwardGraph.set(depKey, backSet);
      }
      backSet.add(upperKey);
    }

    return !this.detectCycle(upperKey);
  }

  public removeDependencies(cellKey: string): void {
    const upperKey = cellKey.toUpperCase();
    const oldDeps = this.forwardGraph.get(upperKey);
    if (oldDeps) {
      for (const depKey of oldDeps) {
        this.backwardGraph.get(depKey)?.delete(upperKey);
      }
      this.forwardGraph.delete(upperKey);
    }
  }

  public detectCycle(startKey: string): boolean {
    const visited = new Set<string>();
    const recStack = new Set<string>();

    const walkDfs = (nodeKey: string): boolean => {
      visited.add(nodeKey);
      recStack.add(nodeKey);

      const neighbors = this.forwardGraph.get(nodeKey);
      if (neighbors) {
        for (const neighborKey of neighbors) {
          if (!visited.has(neighborKey) && walkDfs(neighborKey)) {
            return true;
          }
          if (recStack.has(neighborKey)) {
            return true;
          }
        }
      }

      recStack.delete(nodeKey);
      return false;
    };

    return walkDfs(startKey.toUpperCase());
  }

  public getAffectedCellsInOrder(changedCellKeys: readonly string[]): string[] {
    const dirtySet = new Set<string>();
    const queue = [...changedCellKeys.map((keyItem) => keyItem.toUpperCase())];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const dependents = this.backwardGraph.get(current);
      if (dependents) {
        for (const depKey of dependents) {
          if (!dirtySet.has(depKey)) {
            dirtySet.add(depKey);
            queue.push(depKey);
          }
        }
      }
    }

    return this.topologicalSort(dirtySet);
  }

  private topologicalSort(nodes: ReadonlySet<string>): string[] {
    const inDegree = new Map<string, number>();
    for (const nodeKey of nodes) {
      let deg = 0;
      const deps = this.forwardGraph.get(nodeKey);
      if (deps) {
        for (const depKey of deps) {
          if (nodes.has(depKey)) deg += 1;
        }
      }
      inDegree.set(nodeKey, deg);
    }

    const readyQueue: string[] = [];
    for (const [nodeKey, deg] of inDegree.entries()) {
      if (deg === 0) readyQueue.push(nodeKey);
    }

    const sortedOrder: string[] = [];
    while (readyQueue.length > 0) {
      const currKey = readyQueue.shift()!;
      sortedOrder.push(currKey);

      const dependents = this.backwardGraph.get(currKey);
      if (dependents) {
        for (const depKey of dependents) {
          if (nodes.has(depKey)) {
            const nextDeg = (inDegree.get(depKey) ?? 1) - 1;
            inDegree.set(depKey, nextDeg);
            if (nextDeg === 0) readyQueue.push(depKey);
          }
        }
      }
    }

    const cyclicTailNodes: string[] = [];
    for (const [nodeKey, remainingDeg] of inDegree.entries()) {
      if (remainingDeg > 0) cyclicTailNodes.push(nodeKey);
    }
    cyclicTailNodes.sort((leftKey, rightKey) => leftKey.localeCompare(rightKey, "en", { numeric: true }));
    sortedOrder.push(...cyclicTailNodes);

    return sortedOrder;
  }

  public getDirectDependencies(cellKey: string): string[] {
    const deps = this.forwardGraph.get(cellKey.toUpperCase());
    return deps ? Array.from(deps) : [];
  }

  public getDirectDependents(cellKey: string): string[] {
    const deps = this.backwardGraph.get(cellKey.toUpperCase());
    return deps ? Array.from(deps) : [];
  }
}
