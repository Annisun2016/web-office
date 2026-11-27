/**
 * 西文字偶间距微调（Kerning / w:kern）引擎：
 * 针对大字号西文特定字符对（如 AV、WA、Ta、Ye 等）进行间隙紧缩，实现视觉排版均衡。
 * 对应 ECMA-376 OpenXML 的 w:kern 规范（单位为半磅 half-points）。
 */

export const DEFAULT_KERNING_PAIRS: ReadonlyMap<string, number> = new Map([
  // A 系列
  ["AV", -0.09], ["Av", -0.07], ["AW", -0.08], ["Aw", -0.06], ["AY", -0.09], ["Ay", -0.07],
  // V / W / Y 系列
  ["VA", -0.09], ["Va", -0.08], ["Ve", -0.06], ["Vo", -0.06],
  ["WA", -0.08], ["Wa", -0.07], ["We", -0.05], ["Wo", -0.06],
  ["YA", -0.09], ["Ya", -0.08], ["Ye", -0.06], ["Yo", -0.07],
  // T 系列
  ["TA", -0.08], ["Ta", -0.09], ["Te", -0.08], ["To", -0.08], ["Tr", -0.07], ["Tu", -0.07], ["Tw", -0.07], ["Ty", -0.08],
  // P / F / L 系列
  ["PA", -0.07], ["Pa", -0.06], ["Po", -0.05],
  ["FA", -0.08], ["Fa", -0.07], ["Fe", -0.05], ["Fo", -0.06],
  ["LT", -0.09], ["LV", -0.08], ["LW", -0.08], ["LY", -0.08],
  // 常用小写字偶
  ["re", -0.04], ["ro", -0.04], ["ve", -0.04], ["vo", -0.04]
]);

/** 查询指定两个西文字符的字偶微调系数（em 比例，负值表示紧缩）。 */
export function getKerningPairTightness(firstChar: string, secondChar: string): number {
  if (!firstChar || !secondChar) return 0;
  const pair = firstChar + secondChar;
  return DEFAULT_KERNING_PAIRS.get(pair) ?? 0;
}

/**
 * 计算两个字符在指定字号下的字偶间距调整量（单位：twips）。
 * 只有当实际字号 actualHalfPt >= 门限 minHalfPt 时才应用微调。
 */
export function calculateKerningAdjustmentTw(
  firstChar: string,
  secondChar: string,
  fontSizeTw: number,
  minHalfPt = 32,
  actualHalfPt = 32
): number {
  if (actualHalfPt < minHalfPt) return 0;
  const ratio = getKerningPairTightness(firstChar, secondChar);
  return Math.round(ratio * fontSizeTw);
}

/**
 * 计算整段文本在给定字号和门限下，字偶间距紧缩所节省的总宽度（单位：twips，正数）。
 */
export function calculateTextKerningSavingsTw(
  text: string,
  fontSizeTw: number,
  minHalfPt = 32,
  actualHalfPt = 32
): number {
  if (actualHalfPt < minHalfPt || text.length < 2) return 0;
  let totalSavingsTw = 0;
  const chars = Array.from(text);
  for (let i = 0; i + 1 < chars.length; i += 1) {
    const adj = calculateKerningAdjustmentTw(chars[i], chars[i + 1], fontSizeTw, minHalfPt, actualHalfPt);
    if (adj < 0) totalSavingsTw += -adj;
  }
  return totalSavingsTw;
}
