import type { TypoFontFace, TypoRunProps } from "./TypoModel";
import { cssPxToTwips, halfPtToTwips, twipsToCssPx } from "./TypoUnits";

/**
 * 逐字度量 (对标 排版引擎 `TypoCharGlyph` 的 advance 缓存)。
 * 浏览器端使用 Canvas 2D `measureText`；度量接口可替换为固定度量，便于在无 DOM 环境中做确定性校验。
 */

export interface TypoFontExtents {
  ascentTw: number;
  descentTw: number;
}

export interface TypoLayoutExtents extends TypoFontExtents {
  /** 字体本身是否为 CJK 字体 (决定是否套用东亚 1.3 倍行高)；未知字体为 null，由字符类别决定。 */
  isCjkFont: boolean | null;
}

export interface TypoTextMeasurer {
  measureAdvanceTw(text: string, face: TypoFontFace, fontSizeTw: number): number;
  /** 浏览器实际绘制所用的 ascent/descent (Chrome 取 hhea)，用于把字形基线放到正确位置。 */
  measureExtentsTw(face: TypoFontFace, fontSizeTw: number): TypoFontExtents;
  /** 排版行高所用的 ascent/descent (OS/2 usWinAscent/usWinDescent，与主流字处理软件一致)。 */
  measureLayoutExtentsTw(face: TypoFontFace, fontSizeTw: number): TypoLayoutExtents;
}

interface TypoVerticalMetrics {
  winAscentEm: number;
  winDescentEm: number;
  isCjkFont: boolean;
}

/**
 * OS/2 usWinAscent / usWinDescent ÷ unitsPerEm，逐个读自字体文件：
 * - Windows 字体 (项目根目录 Fonts/)：simsun.ttc 5.16 / simhei 5.03 / simfang 5.01 / simkai 5.01 (均为 220/36 @256)、
 *   msyh.ttc 6.25 (2167/536 @2048)、Deng.ttf 1.17 (1659/475 @2048)、calibri*.ttf 6.23 (1950/550 @2048)、cambria 6.98/6.99 (1946/455 @2048)；
 * - macOS：Songti.ttc (各子字体 860/140 @1000)、STHeiti Light.ttc (860/140 @1000)、Times New Roman.ttf (1825/443 @2048)、Helvetica.ttc (1946/461 @2048)；
 * - reverse/08_engine_data_themes_fonts_dicts/fonts/*.ttf 与 public/fonts/carlito (1950/550 @2048，与 Calibri 相同)。
 * Caladea 自身 win 度量为 1050/250，但它是 Cambria 的替身，排版按 Cambria 的度量计算。
 * 注意 Songti SC 的 hhea 为 1060/−340，与 win 度量不同；Canvas fontBoundingBox 返回的是 hhea。
 */
const FONT_VERTICAL_METRICS: Record<string, TypoVerticalMetrics> = {
  SimSun: { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  NSimSun: { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  SimHei: { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  FangSong: { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  KaiTi: { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  "Microsoft YaHei": { winAscentEm: 2167 / 2048, winDescentEm: 536 / 2048, isCjkFont: true },
  DengXian: { winAscentEm: 1659 / 2048, winDescentEm: 475 / 2048, isCjkFont: true },
  Calibri: { winAscentEm: 1950 / 2048, winDescentEm: 550 / 2048, isCjkFont: false },
  "Calibri Light": { winAscentEm: 1950 / 2048, winDescentEm: 550 / 2048, isCjkFont: false },
  Carlito: { winAscentEm: 1950 / 2048, winDescentEm: 550 / 2048, isCjkFont: false },
  Cambria: { winAscentEm: 1946 / 2048, winDescentEm: 455 / 2048, isCjkFont: false },
  Caladea: { winAscentEm: 1946 / 2048, winDescentEm: 455 / 2048, isCjkFont: false },
  "Songti SC": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  STSong: { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  "Heiti SC": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  STHeiti: { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  "方正书宋 (ShuS-SC)": { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  "方正仿宋 (FangS-SC)": { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  "汉仪楷体 (HYKaiTiJ)": { winAscentEm: 815 / 1024, winDescentEm: 202 / 1024, isCjkFont: true },
  "汉仪旗黑 (HYQiHei-55J)": { winAscentEm: 0.916, winDescentEm: 0.301, isCjkFont: true },
  "汉仪中简黑 (HYZhongJianHeiJ)": { winAscentEm: 1.043, winDescentEm: 0.266, isCjkFont: true },
  "方正小标宋简体": { winAscentEm: 220 / 256, winDescentEm: 36 / 256, isCjkFont: true },
  "华文宋体": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  "华文中宋": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  "华文仿宋": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  "华文楷体": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  "华文黑体": { winAscentEm: 0.86, winDescentEm: 0.14, isCjkFont: true },
  Arial: { winAscentEm: 1854 / 2048, winDescentEm: 434 / 2048, isCjkFont: false },
  Georgia: { winAscentEm: 1878 / 2048, winDescentEm: 449 / 2048, isCjkFont: false },
  "Courier New": { winAscentEm: 1705 / 2048, winDescentEm: 615 / 2048, isCjkFont: false },
  Consolas: { winAscentEm: 1521 / 2048, winDescentEm: 527 / 2048, isCjkFont: false },
  "Times New Roman": { winAscentEm: 1825 / 2048, winDescentEm: 443 / 2048, isCjkFont: false },
  Helvetica: { winAscentEm: 1946 / 2048, winDescentEm: 461 / 2048, isCjkFont: false }
};

/**
 * 未安装 SimSun / Calibri 时的回退：macOS 上与 SimSun/Calibri 对应的系统字体为
 * "Songti SC" / "STSong" / "Heiti SC" / "PingFang SC"，据此把宋体回退到 Songti SC，再以随包分发的方正书宋兜底；
 * Calibri 回退到字宽兼容的 Carlito。
 */
const SONG_CHAIN = 'SimSun, "Songti SC", STSong, "方正书宋 (ShuS-SC)", serif';
const HEI_CHAIN = 'SimHei, "Heiti SC", STHeiti, "汉仪旗黑 (HYQiHei-55J)", sans-serif';
const FANGSONG_CHAIN = 'FangSong, "方正仿宋 (FangS-SC)", STFangsong, serif';
const KAITI_CHAIN = 'KaiTi, "汉仪楷体 (HYKaiTiJ)", STKaiti, serif';
const YAHEI_CHAIN = '"Microsoft YaHei", "PingFang SC", sans-serif';
const DENGXIAN_CHAIN = 'DengXian, "Microsoft YaHei", "PingFang SC", sans-serif';
const CALIBRI_CHAIN = "Calibri, Carlito, Helvetica, Arial, sans-serif";

/** 逻辑字体名 → CSS 字体链：本机已安装或授权的字体优先 (见 TypoFontRegistry)，其次 macOS 同类字体与开源度量兼容字体。 */
const LOGICAL_FONT_FAMILIES: Record<string, string> = {
  宋体: SONG_CHAIN,
  SimSun: SONG_CHAIN,
  新宋体: `NSimSun, ${SONG_CHAIN}`,
  NSimSun: `NSimSun, ${SONG_CHAIN}`,
  黑体: HEI_CHAIN,
  SimHei: HEI_CHAIN,
  仿宋: FANGSONG_CHAIN,
  仿宋_GB2312: FANGSONG_CHAIN,
  FangSong: FANGSONG_CHAIN,
  楷体: KAITI_CHAIN,
  楷体_GB2312: KAITI_CHAIN,
  KaiTi: KAITI_CHAIN,
  微软雅黑: YAHEI_CHAIN,
  "Microsoft YaHei": YAHEI_CHAIN,
  等线: DENGXIAN_CHAIN,
  DengXian: DENGXIAN_CHAIN,
  Calibri: CALIBRI_CHAIN,
  "Calibri Light": `"Calibri Light", ${CALIBRI_CHAIN}`,
  Cambria: 'Cambria, Caladea, "Times New Roman", serif',
  "Times New Roman": '"Times New Roman", Times, serif',
  方正小标宋简体: SONG_CHAIN,
  方正书宋简体: SONG_CHAIN,
  华文宋体: SONG_CHAIN,
  华文中宋: SONG_CHAIN,
  华文仿宋: FANGSONG_CHAIN,
  方正仿宋简体: FANGSONG_CHAIN,
  华文楷体: KAITI_CHAIN,
  方正楷体简体: KAITI_CHAIN,
  华文黑体: HEI_CHAIN,
  方正黑体简体: HEI_CHAIN,
  Arial: 'Arial, Helvetica, "Liberation Sans", sans-serif',
  Georgia: 'Georgia, "Times New Roman", serif',
  "Courier New": '"Courier New", Courier, monospace',
  Consolas: 'Consolas, Menlo, "Courier New", monospace'
};

const GENERIC_CSS_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"]);

function unquoteFamily(name: string): string {
  return name.trim().replace(/^["']|["']$/g, "").trim();
}

/** 接受逻辑字体名 ("宋体") 或 CSS 字体族列表 ("'宋体',sans-serif")，首个具名字体按逻辑名映射。 */
export function resolveCssFontFamily(logicalOrCss: string, isEastAsian: boolean): string {
  const families = logicalOrCss.split(",").map(unquoteFamily).filter((familyItem) => familyItem.length > 0);
  const primary = families.find((familyItem) => !GENERIC_CSS_FAMILIES.has(familyItem));
  if (!primary) return isEastAsian ? LOGICAL_FONT_FAMILIES["宋体"] : LOGICAL_FONT_FAMILIES.Calibri;
  const mapped = LOGICAL_FONT_FAMILIES[primary];
  if (mapped) return mapped;
  return families.map((familyItem) => (GENERIC_CSS_FAMILIES.has(familyItem) ? familyItem : `"${familyItem}"`)).join(", ");
}

export function resolveTypoFontFace(props: TypoRunProps, isEastAsian: boolean): TypoFontFace {
  return {
    cssFamily: resolveCssFontFamily(isEastAsian ? props.eastAsiaFont : props.asciiFont, isEastAsian),
    weight: props.bold ? 700 : 400,
    italic: props.italic
  };
}

export function runFontSizeTw(props: TypoRunProps): number {
  return halfPtToTwips(props.fontSizeHalfPt);
}

/** 以固定参考字号度量后线性缩放：Chrome 在 macOS 上使用无 hinting 的小数 advance，字宽与字号成正比。 */
const REFERENCE_FONT_PX = 100;
export const MAX_TYPO_ADVANCE_CACHE_ENTRIES = 16384;
const MAX_TYPO_AUX_FONT_CACHE_ENTRIES = 512;

function buildCanvasFont(face: TypoFontFace): string {
  return `${face.italic ? "italic " : ""}${face.weight} ${REFERENCE_FONT_PX}px ${face.cssFamily}`;
}

const SQUARE_CJK_FAMILIES = new Set([
  "SimSun", "NSimSun", "SimHei", "FangSong", "KaiTi", "Microsoft YaHei", "DengXian",
  "Songti SC", "STSong", "Heiti SC", "STHeiti", "方正书宋 (ShuS-SC)", "方正仿宋 (FangS-SC)"
]);

/** T-01: 判断文本是否为单个全角 CJK 汉字或全角标点（桌面办公标准中文字体下严格为 1.0 em）。 */
export function isFullwidthSquareCjkGlyph(text: string): boolean {
  if (text.length !== 1) return false;
  const code = text.charCodeAt(0);
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff01 && code <= 0xff60);
}

/** T-01: 判断字体链主字体是否属于标准全角等宽中文字体。 */
export function isSquareCjkMetricFamily(cssFamily: string): boolean {
  const first = cssFamily.split(",").map(unquoteFamily).find((item) => item.length > 0 && !GENERIC_CSS_FAMILIES.has(item));
  return Boolean(first && SQUARE_CJK_FAMILIES.has(first));
}

/**
 * T-02: 行级亚像素小数 twips 误差扩散量化器。
 * 消除逐字 Math.round 造成的行尾 1~2px 累计漂移，保证整行任意前缀累计误差严格 <= 0.5 twips。
 */
export function quantizeLineAdvancesWithErrorDiffusion(rawAdvancesTw: readonly number[]): number[] {
  const quantized: number[] = [];
  let residual = 0;
  for (const rawVal of rawAdvancesTw) {
    const adjusted = rawVal + residual;
    const rounded = Math.round(adjusted);
    residual = adjusted - rounded;
    quantized.push(rounded);
  }
  return quantized;
}

export class CanvasTypoMeasurer implements TypoTextMeasurer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly advanceCache = new Map<string, number>();
  /** 参考字号下的 ascent/descent (CSS px)。 */
  private readonly extentsCache = new Map<string, { ascentPx: number; descentPx: number }>();
  private readonly familyCache = new Map<string, string | null>();

  constructor() {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("排版引擎 初始化失败：浏览器不支持 Canvas 2D 文本度量");
    this.ctx = ctx;
  }

  getAdvanceCacheSize(): number {
    return this.advanceCache.size;
  }

  measureAdvanceTw(text: string, face: TypoFontFace, fontSizeTw: number): number {
    if (isFullwidthSquareCjkGlyph(text) && isSquareCjkMetricFamily(face.cssFamily)) {
      return fontSizeTw;
    }
    const font = buildCanvasFont(face);
    const key = `${font}\u0000${text}`;
    let refPx = this.advanceCache.get(key);
    if (refPx === undefined) {
      this.ctx.font = font;
      refPx = this.ctx.measureText(text).width;
      if (this.advanceCache.size >= MAX_TYPO_ADVANCE_CACHE_ENTRIES) {
        const oldestKey = this.advanceCache.keys().next().value;
        if (oldestKey !== undefined) {
          this.advanceCache.delete(oldestKey);
        }
      }
      this.advanceCache.set(key, refPx);
    }
    return cssPxToTwips(refPx * (twipsToCssPx(fontSizeTw) / REFERENCE_FONT_PX));
  }

  measureExtentsTw(face: TypoFontFace, fontSizeTw: number): TypoFontExtents {
    const font = buildCanvasFont(face);
    let ref = this.extentsCache.get(font);
    if (!ref) {
      this.ctx.font = font;
      const metrics = this.ctx.measureText("\u6c49Hg");
      ref = { ascentPx: metrics.fontBoundingBoxAscent, descentPx: metrics.fontBoundingBoxDescent };
      if (this.extentsCache.size >= MAX_TYPO_AUX_FONT_CACHE_ENTRIES) {
        const oldestKey = this.extentsCache.keys().next().value;
        if (oldestKey !== undefined) this.extentsCache.delete(oldestKey);
      }
      this.extentsCache.set(font, ref);
    }
    const scale = twipsToCssPx(fontSizeTw) / REFERENCE_FONT_PX;
    return { ascentTw: cssPxToTwips(ref.ascentPx * scale), descentTw: cssPxToTwips(ref.descentPx * scale) };
  }

  measureLayoutExtentsTw(face: TypoFontFace, fontSizeTw: number): TypoLayoutExtents {
    const family = this.findFirstAvailableKnownFamily(face.cssFamily);
    if (!family) return { ...this.measureExtentsTw(face, fontSizeTw), isCjkFont: null };
    const vm = FONT_VERTICAL_METRICS[family];
    return { ascentTw: vm.winAscentEm * fontSizeTw, descentTw: vm.winDescentEm * fontSizeTw, isCjkFont: vm.isCjkFont };
  }

  /** CSS 字体列表中浏览器实际会选用的第一个字体，若它在度量表中则返回其名称。 */
  private findFirstAvailableKnownFamily(cssFamily: string): string | null {
    const cached = this.familyCache.get(cssFamily);
    if (cached !== undefined) return cached;
    let result: string | null = null;
    for (const name of cssFamily.split(",").map(unquoteFamily)) {
      if (GENERIC_CSS_FAMILIES.has(name)) break;
      if (this.isFamilyAvailable(name)) {
        result = FONT_VERTICAL_METRICS[name] ? name : null;
        break;
      }
    }
    this.familyCache.set(cssFamily, result);
    return result;
  }

  /** document.fonts.check 对未安装的系统字体也返回 true，只能用“与回退字体的宽度是否不同”来探测。 */
  private isFamilyAvailable(name: string): boolean {
    const probe = "\u6c49\u5b57mmmmWWiil10";
    return ["monospace", "serif"].some((fallback) => {
      this.ctx.font = `${REFERENCE_FONT_PX}px ${fallback}`;
      const base = this.ctx.measureText(probe).width;
      this.ctx.font = `${REFERENCE_FONT_PX}px "${name}", ${fallback}`;
      return Math.abs(this.ctx.measureText(probe).width - base) > 0.01;
    });
  }

  /** 字体文件异步加载完成后必须清空缓存，否则会沿用回退字体的度量。 */
  clearCache(): void {
    this.advanceCache.clear();
    this.extentsCache.clear();
    this.familyCache.clear();
  }
}
