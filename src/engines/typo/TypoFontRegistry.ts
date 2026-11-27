/**
 * 排版引擎 排版字体注册表。
 *
 * - 微软/中易授权字体 (SimSun、Calibri 等)：先用 local() 匹配系统已安装字体；
 *   开发期再追加 /local-fonts/ (由 vite.config.ts 从项目根目录 Fonts/ 提供，不进入构建产物)。
 * - 开源度量兼容字体 (Carlito ≈ Calibri、Caladea ≈ Cambria，SIL OFL)：随 public/fonts/ 发布，作为生产环境兜底。
 *
 * TTC 字体集合经 url() 加载时浏览器只取第 0 个字体：simsun.ttc → SimSun，msyh.ttc → Microsoft YaHei，cambria.ttc → Cambria。
 */

interface TypoFontSource {
  family: string;
  file: string;
  weight: number;
  italic: boolean;
  /** local() 匹配名：完整字体名与 PostScript 名。 */
  localNames: string[];
  isOpenSource: boolean;
}

const LICENSED_FONT_URL_BASE = "/local-fonts/";
const OPEN_SOURCE_FONT_URL_BASE = "/fonts/";

function licensed(family: string, file: string, weight: number, italic: boolean, localNames: string[]): TypoFontSource {
  return { family, file, weight, italic, localNames, isOpenSource: false };
}

function openSource(family: string, file: string, weight: number, italic: boolean): TypoFontSource {
  return { family, file, weight, italic, localNames: [], isOpenSource: true };
}

const TYPO_FONT_SOURCES: TypoFontSource[] = [
  licensed("SimSun", "simsun.ttc", 400, false, ["SimSun", "宋体"]),
  licensed("SimHei", "simhei.ttf", 400, false, ["SimHei", "黑体"]),
  licensed("FangSong", "simfang.ttf", 400, false, ["FangSong", "仿宋"]),
  licensed("KaiTi", "simkai.ttf", 400, false, ["KaiTi", "楷体"]),
  licensed("Microsoft YaHei", "msyh.ttc", 400, false, ["Microsoft YaHei", "MicrosoftYaHei"]),
  licensed("Microsoft YaHei", "msyhbd.ttc", 700, false, ["Microsoft YaHei Bold", "MicrosoftYaHei-Bold"]),
  licensed("DengXian", "Deng.ttf", 400, false, ["DengXian Regular", "DengXian-Regular"]),
  licensed("DengXian", "Dengb.ttf", 700, false, ["DengXian Bold", "DengXian-Bold"]),
  licensed("Calibri", "calibri.ttf", 400, false, ["Calibri"]),
  licensed("Calibri", "calibrib.ttf", 700, false, ["Calibri Bold", "Calibri-Bold"]),
  licensed("Calibri", "calibrii.ttf", 400, true, ["Calibri Italic", "Calibri-Italic"]),
  licensed("Calibri", "calibriz.ttf", 700, true, ["Calibri Bold Italic", "Calibri-BoldItalic"]),
  licensed("Calibri Light", "calibril.ttf", 400, false, ["Calibri Light", "Calibri-Light"]),
  licensed("Calibri Light", "calibrili.ttf", 400, true, ["Calibri Light Italic", "Calibri-LightItalic"]),
  licensed("Cambria", "cambria.ttc", 400, false, ["Cambria"]),
  licensed("Cambria", "cambriab.ttf", 700, false, ["Cambria Bold", "Cambria-Bold"]),
  licensed("Cambria", "cambriai.ttf", 400, true, ["Cambria Italic", "Cambria-Italic"]),
  licensed("Cambria", "cambriaz.ttf", 700, true, ["Cambria Bold Italic", "Cambria-BoldItalic"]),
  openSource("Carlito", "carlito/Carlito-Regular.ttf", 400, false),
  openSource("Carlito", "carlito/Carlito-Bold.ttf", 700, false),
  openSource("Carlito", "carlito/Carlito-Italic.ttf", 400, true),
  openSource("Carlito", "carlito/Carlito-BoldItalic.ttf", 700, true),
  openSource("Caladea", "caladea/Caladea-Regular.ttf", 400, false),
  openSource("Caladea", "caladea/Caladea-Bold.ttf", 700, false),
  openSource("Caladea", "caladea/Caladea-Italic.ttf", 400, true),
  openSource("Caladea", "caladea/Caladea-BoldItalic.ttf", 700, true)
];

export interface TypoFontLoadReport {
  loaded: string[];
  failed: string[];
}

function buildFontSrc(source: TypoFontSource): string {
  const parts = source.localNames.map((name) => `local("${name}")`);
  if (source.isOpenSource) parts.push(`url("${OPEN_SOURCE_FONT_URL_BASE}${source.file}")`);
  else if (import.meta.env.DEV) parts.push(`url("${LICENSED_FONT_URL_BASE}${source.file}")`);
  return parts.join(", ");
}

function describeSource(source: TypoFontSource): string {
  return `${source.family} ${source.weight}${source.italic ? " italic" : ""} (${source.file})`;
}

/** 桌面办公常见中文公文/系统字体到已注册标准度量的回退映射表。 */
const CHINESE_FONT_FALLBACK_MAP: Readonly<Record<string, string>> = {
  "宋体": "SimSun",
  "新宋体": "SimSun",
  "华文宋体": "SimSun",
  "华文中宋": "SimSun",
  "方正小标宋简体": "SimSun",
  "方正书宋简体": "SimSun",
  "黑体": "SimHei",
  "华文黑体": "SimHei",
  "方正黑体简体": "SimHei",
  "仿宋": "FangSong",
  "仿宋_gb2312": "FangSong",
  "华文仿宋": "FangSong",
  "方正仿宋简体": "FangSong",
  "楷体": "KaiTi",
  "楷体_gb2312": "KaiTi",
  "华文楷体": "KaiTi",
  "方正楷体简体": "KaiTi",
  "微软雅黑": "Microsoft YaHei",
  "等线": "DengXian",
  "calibri": "Calibri",
  "cambria": "Cambria"
};

export function resolveChineseFontFallback(rawFamily: string): string {
  const cleaned = rawFamily.replace(/^["'\s]+|["'\s]+$/g, "");
  if (!cleaned) return "SimSun";
  const hit = CHINESE_FONT_FALLBACK_MAP[cleaned.toLowerCase()];
  return hit ?? cleaned;
}

/** Normal.dotm 默认排版所需字体：正文宋体 + 西文 Calibri (及其开源替身 Carlito)。 */
export const NORMAL_DOTM_FONT_FAMILIES: readonly string[] = ["SimSun", "Calibri", "Carlito"];

interface RegisteredFace {
  source: TypoFontSource;
  face: FontFace;
  loading: Promise<boolean> | null;
}

let registeredFaces: RegisteredFace[] | null = null;

/** 把全部字体登记到 document.fonts (未加载状态)；DOM 中实际用到时浏览器会按需下载。 */
export function registerTypoFontFaces(): void {
  if (registeredFaces) return;
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) return;
  registeredFaces = TYPO_FONT_SOURCES.map((source) => {
    const face = new FontFace(source.family, buildFontSrc(source), {
      weight: String(source.weight),
      style: source.italic ? "italic" : "normal"
    });
    document.fonts.add(face);
    return { source, face, loading: null };
  });
}

function loadRegisteredFace(entry: RegisteredFace): Promise<boolean> {
  if (!entry.loading) {
    entry.loading = entry.face.load().then(
      () => true,
      () => false
    );
  }
  return entry.loading;
}

/**
 * 加载指定字体族的全部字重/字形 (Canvas 度量不会触发 webfont 下载，排版前必须显式加载)。
 * 未取得的字体记入 failed，排版自动回退到字体链中的下一个候选字体。
 */
export async function ensureTypoFontsLoaded(families: readonly string[] = NORMAL_DOTM_FONT_FAMILIES): Promise<TypoFontLoadReport> {
  registerTypoFontFaces();
  const wanted = new Set(families);
  const entries = (registeredFaces ?? []).filter((faceEntry) => wanted.has(faceEntry.source.family));
  const results = await Promise.all(entries.map(loadRegisteredFace));
  const report: TypoFontLoadReport = { loaded: [], failed: [] };
  entries.forEach((faceEntry, i) => (results[i] ? report.loaded : report.failed).push(describeSource(faceEntry.source)));
  return report;
}
