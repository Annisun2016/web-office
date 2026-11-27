import {
  isCloseCompressiblePunct,
  isOpenCompressiblePunct
} from "./TypoKinsokuTables";
import type { TypoAtom } from "./TypoModel";

export interface PunctuationCompressionResult {
  compressLeadRatio: number;
  compressTrailRatio: number;
}

/**
 * 判断字符是否为全角可压缩标点（前置或后置标点）。
 */
export function isPunctuationCompressible(ch: string): boolean {
  if (!ch) return false;
  return isCloseCompressiblePunct(ch) || isOpenCompressiblePunct(ch);
}

/**
 * 计算两个相邻标点或首尾标点的挤压比例（通常为半角 0.5）。
 */
export function calculateCharCompression(
  curChar: string,
  nextChar?: string,
  isLineStart = false,
  isLineEnd = false
): PunctuationCompressionResult {
  let lead = 0;
  let trail = 0;

  if (isLineStart && isOpenCompressiblePunct(curChar)) {
    lead = 0.5;
  }
  if (isLineEnd && isCloseCompressiblePunct(curChar)) {
    trail = 0.5;
  }
  if (nextChar) {
    if (isCloseCompressiblePunct(curChar) && (isCloseCompressiblePunct(nextChar) || isOpenCompressiblePunct(nextChar))) {
      trail = 0.5;
    } else if (isOpenCompressiblePunct(curChar) && isOpenCompressiblePunct(nextChar)) {
      lead = 0.5;
    }
  }

  return { compressLeadRatio: lead, compressTrailRatio: trail };
}

/**
 * 遍历全段原子数组，执行全角标点挤压计算（compressPunctuation 规则）：
 * 1. 行首/段首前置标点挤压前半留白；
 * 2. 连续后置标点挤压前标点后半留白；
 * 3. 连续前置标点挤压后标点前半留白；
 * 4. 行尾/段尾后置标点挤压后半留白。
 */
export function applyPunctuationCompression(
  atoms: TypoAtom[],
  options?: { readonly topLinePunct?: boolean }
): void {
  if (atoms.length === 0) return;

  if (options?.topLinePunct !== false && isOpenCompressiblePunct(atoms[0].text)) {
    atoms[0].compressLeadTw = Math.round(atoms[0].advanceTw / 2);
  }

  for (let i = 0; i + 1 < atoms.length; i += 1) {
    const cur = atoms[i];
    const next = atoms[i + 1];
    if (isCloseCompressiblePunct(cur.text) && (isCloseCompressiblePunct(next.text) || isOpenCompressiblePunct(next.text))) {
      cur.compressTrailTw = Math.round(cur.advanceTw / 2);
    } else if (isOpenCompressiblePunct(cur.text) && isOpenCompressiblePunct(next.text)) {
      next.compressLeadTw = Math.round(next.advanceTw / 2);
    }
  }

  const last = atoms[atoms.length - 1];
  if (isCloseCompressiblePunct(last.text)) {
    last.compressTrailTw = Math.round(last.advanceTw / 2);
  }
}
