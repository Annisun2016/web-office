/**
 * 提取文本时同步记录“模型偏移 → DOM 偏移”映射 (见 TypoRunSource)。
 * 规则与浏览器 white-space: normal 一致：去掉零宽空格，连续空白折叠为一个空格，
 * 前一段文字以空格结尾时丢弃开头空格。
 */

export interface TypoMappedText {
  text: string;
  /** 长度 text.length + 1；offsets[i] 为第 i 个位置在原始文本中的偏移。 */
  offsets: number[];
}

const ZWSP = "\u200b";
const COLLAPSIBLE = /[ \n\r\f]/;

/** white-space: pre*：只去掉零宽空格。 */
export function mapPreservedText(raw: string): TypoMappedText {
  let text = "";
  const offsets: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === ZWSP) continue;
    offsets.push(i);
    text += raw[i];
  }
  offsets.push(raw.length);
  return { text, offsets };
}

export function mapCollapsedText(raw: string, prevEndsWithSpace: boolean): TypoMappedText {
  let text = "";
  const offsets: number[] = [];
  let lastWasSpace = prevEndsWithSpace;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === ZWSP) continue;
    if (COLLAPSIBLE.test(ch)) {
      if (lastWasSpace) continue;
      lastWasSpace = true;
      offsets.push(i);
      text += " ";
      continue;
    }
    lastWasSpace = false;
    offsets.push(i);
    text += ch;
  }
  // 末位置取原始文本末尾 (末尾被折叠的空白与之视觉上是同一位置)。
  offsets.push(raw.length);
  return { text, offsets };
}

/** 截断到前 length 个字符 (行尾空格、末尾换行被去掉时使用)。 */
export function truncateMappedOffsets(offsets: number[], length: number): number[] {
  return offsets.slice(0, length + 1);
}

/** DOM 偏移 → 模型偏移：取映射值不超过 rawOffset 的最大位置。 */
export function rawOffsetToModelOffset(offsets: number[], rawOffset: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  if (rawOffset <= offsets[0]) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= rawOffset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
