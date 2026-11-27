import type { TypoLayoutEnvironment } from "./TypoParagraphLayouter";
import { resolveSectionMarginsForPage } from "./TypoNormalDotmBaseline";

/**
 * 分栏几何：各栏宽度与栏间距（twips）。单栏时 widthsTw 只有一项，等于版心宽度。
 * 栏的左端 = 版心左边界 + 之前各栏宽度与间距之和。
 */
export interface TypoColumnLayout {
  widthsTw: number[];
  /** 第 i 栏与第 i+1 栏之间的间距；长度为栏数 - 1。 */
  spacingsTw: number[];
  hasLineBetween: boolean;
}

export function getColumnCount(env: TypoLayoutEnvironment): number {
  return env.columns ? env.columns.widthsTw.length : 1;
}

export function getColumnWidthTw(env: TypoLayoutEnvironment, columnIndex: number): number {
  return env.columns?.widthsTw[columnIndex] ?? env.columnWidthTw;
}

/** 第 columnIndex 栏左端相对页面左边缘的位置，受装订线与对称页边距动态调谐。 */
export function getColumnLeftTw(env: TypoLayoutEnvironment, columnIndex: number, pageIndex = 0): number {
  const margins = resolveSectionMarginsForPage(env.section, pageIndex);
  let leftTw = margins.leftTw;
  const columns = env.columns;
  if (!columns) return leftTw;
  for (let i = 0; i < columnIndex; i += 1) leftTw += columns.widthsTw[i] + (columns.spacingsTw[i] ?? 0);
  return leftTw;
}

/** 某一栏的排版环境（栏宽不同，段落折行宽度随之变化）。 */
export function envForColumn(env: TypoLayoutEnvironment, columnIndex: number): TypoLayoutEnvironment {
  const widthTw = getColumnWidthTw(env, columnIndex);
  return widthTw === env.columnWidthTw ? env : { ...env, columnWidthTw: widthTw };
}

/**
 * 多栏末页均衡高度估算：将连续流式项目高度按顺序划分到 columnCount 栏中，
 * 使各栏最大高度最小化（对齐桌面办公引擎 连续分节符前的多栏均衡算法）。
 */
export function computeBalancedColumnTargetHeightTw(itemHeightsTw: readonly number[], columnCount: number): number {
  if (itemHeightsTw.length === 0 || columnCount <= 1) {
    return itemHeightsTw.reduce((acc, val) => acc + Math.max(0, val), 0);
  }
  let low = 0;
  let high = 0;
  for (const h of itemHeightsTw) {
    const safeH = Math.max(0, h);
    if (safeH > low) low = safeH;
    high += safeH;
  }
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    let usedCols = 1;
    let curSum = 0;
    for (const h of itemHeightsTw) {
      const safeH = Math.max(0, h);
      if (curSum + safeH > mid) {
        usedCols += 1;
        curSum = safeH;
      } else {
        curSum += safeH;
      }
    }
    if (usedCols <= columnCount) high = mid;
    else low = mid + 1;
  }
  return low;
}
