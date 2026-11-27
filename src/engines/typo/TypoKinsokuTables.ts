/**
 * 简体中文避头尾与标点挤压字符表。
 *
 * - NO_LINE_START：不得出现在行首的标点 (后置标点)。
 * - NO_LINE_END：不得出现在行尾的标点 (前置标点)。
 * - ZH_CN_COMPAT_NO_LINE_START / ZH_CN_COMPAT_NO_LINE_END：与常见字处理软件简体中文默认设置一致的兼容表，
 *   用于文档未指定 w:noLineBreaksBefore/After 时。
 * - PUNCT_CLOSE_COMPRESSIBLE：后半为空白、可压缩后半宽的全角收尾标点。
 * - PUNCT_OPEN_COMPRESSIBLE：前半为空白、可压缩前半宽的全角开头标点。
 * - PUNCT_HANGABLE：可悬挂于行尾边界之外的句读标点 (overflowPunct)。
 */
export const NO_LINE_START =
  "!),.:;?]}\u00a8\u00b7\u02c7\u02c9\u2015\u2016\u2019\u201d\u2026\u2236\u3001\u3002\u3003\u3005\u3009\u300b\u300d\u300f\u3011\u3015\u3017\uff01\uff02\uff07\uff09\uff0c\uff0e\uff1a\uff1b\uff1f\uff3d\uff40\uff5c\uff5d\uff5e\uffe0";

export const NO_LINE_END =
  "([{\u00b7\u2018\u201c\u3008\u300a\u300c\u300e\u3010\u3014\u3016\uff08\uff0e\uff3b\uff5b\uffe1\uffe5";

export const ZH_CN_COMPAT_NO_LINE_START =
  "!%),.:;>?]}\u00a2\u00a8\u00b0\u00b7\u02c7\u02c9\u2015\u2016\u2019\u201d\u2026\u2030\u2032\u2033\u203a\u2103\u2236\u3001\u3002\u3003\u3009\u300b\u300d\u300f\u3011\u3015\u3017\u301e\ufe36\ufe3a\ufe3e\ufe40\ufe44\ufe5a\ufe5c\ufe5e\uff01\uff02\uff05\uff07\uff09\uff0c\uff0e\uff1a\uff1b\uff1f\uff3d\uff40\uff5c\uff5d\uff5e\uffe0";

export const ZH_CN_COMPAT_NO_LINE_END =
  "$([{\u00a3\u00a5\u00b7\u2018\u201c\u3008\u300a\u300c\u300e\u3010\u3014\u3016\u301d\ufe59\ufe5b\ufe5d\uff04\uff08\uff0e\uff3b\uff5b\uffe1\uffe5";

export const PUNCT_CLOSE_COMPRESSIBLE =
  "\u00b7\u2019\u201d\u3001\u3002\u3009\u300b\u300d\u300f\u3011\u3015\u3017\uff01\uff07\uff09\uff0c\uff0e\uff1a\uff1b\uff3d\uff5d";

export const PUNCT_OPEN_COMPRESSIBLE =
  "\u2018\u201c\u3008\u300a\u300c\u300e\u3010\u3014\u3016\uff08\uff3b\uff5b";

export const PUNCT_HANGABLE = "\u3001\u3002\uff0c\uff0e\uff1a\uff1b";

export interface TypoKinsokuRuleSet {
  noLineStart: ReadonlySet<string>;
  noLineEnd: ReadonlySet<string>;
}

function toCharSet(chars: string): ReadonlySet<string> {
  return new Set(Array.from(chars));
}

export const DEFAULT_KINSOKU: Readonly<TypoKinsokuRuleSet> = Object.freeze({
  noLineStart: toCharSet(NO_LINE_START),
  noLineEnd: toCharSet(NO_LINE_END)
});

export const ZH_CN_COMPAT_KINSOKU: Readonly<TypoKinsokuRuleSet> = Object.freeze({
  noLineStart: toCharSet(ZH_CN_COMPAT_NO_LINE_START),
  noLineEnd: toCharSet(ZH_CN_COMPAT_NO_LINE_END)
});

const CLOSE_COMPRESSIBLE_SET = toCharSet(PUNCT_CLOSE_COMPRESSIBLE);
const OPEN_COMPRESSIBLE_SET = toCharSet(PUNCT_OPEN_COMPRESSIBLE);
const HANGABLE_SET = toCharSet(PUNCT_HANGABLE);

export function isCloseCompressiblePunct(ch: string): boolean {
  return CLOSE_COMPRESSIBLE_SET.has(ch);
}

export function isOpenCompressiblePunct(ch: string): boolean {
  return OPEN_COMPRESSIBLE_SET.has(ch);
}

export function isHangablePunct(ch: string): boolean {
  return HANGABLE_SET.has(ch);
}
