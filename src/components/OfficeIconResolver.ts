const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_ICON_SIZE_PX = 16;
const LARGE_ICON_THRESHOLD_PX = 20;

export type OfficeIconCategory =
  | "save"
  | "undo"
  | "redo"
  | "cut"
  | "copy"
  | "paste"
  | "painter"
  | "bold"
  | "italic"
  | "underline"
  | "font"
  | "color"
  | "align"
  | "list"
  | "table"
  | "image"
  | "shape"
  | "chart"
  | "comment"
  | "equation"
  | "find"
  | "page"
  | "slide"
  | "zoom"
  | "pdf"
  | "stamp"
  | "sign"
  | "lock"
  | "play"
  | "generic";

export interface OfficeIconResolveOptions {
  iconUrl?: string;
  commandId?: string;
  iconName?: string;
  label?: string;
  sizePx?: number;
  widthPx?: number;
  heightPx?: number;
  className?: string;
}

const CATEGORY_MATCH_RULES: ReadonlyArray<readonly [OfficeIconCategory, RegExp]> = [
  ["pdf", /pdf/i],
  ["save", /save|export|download|backup|保存|另存|导出/i],
  ["undo", /undo|撤销/i],
  ["redo", /redo|重做|恢复操作/i],
  ["painter", /painter|brush|格式刷/i],
  ["paste", /paste|clipboard|粘贴/i],
  ["cut", /(?:^|[_.\s-])cut|\bcut\b|scissors|剪切/i],
  ["copy", /copy|duplicate|clone|复制|副本/i],
  ["bold", /bold|加粗/i],
  ["italic", /italic|倾斜|斜体/i],
  ["underline", /underline|strike|下划线|删除线/i],
  ["color", /color|shading|highlight|fill|palette|颜色|底纹|突出显示|填充/i],
  ["equation", /equation|omath|math|symbol|frac|radical|integral|matrix|公式|符号|分式|根式|积分|矩阵/i],
  ["font", /font|script|phonetic|wordart|enclose|tcsc|simplified|traditional|字号|字体|拼音|艺术字|繁|简/i],
  ["align", /align|indent|spacing|margin|orientation|wrap|center|justify|对齐|缩进|行距|边距|纸张方向|环绕/i],
  ["list", /bullet|numbering|list|toc|outline|sort|项目符号|编号|列表|目录|大纲|排序/i],
  ["table", /table|cell|row|col|border|merge|freeze|sheet|grid|表格|单元格|框线|合并|冻结/i],
  ["chart", /chart|pivot|sparkline|autosum|fastcalc|sum|average|图表|透视|迷你图|求和/i],
  ["image", /picture|photo|image|ocr|camera|album|图片|相册|抠图|扩图/i],
  ["shape", /shape|draw|graffiti|ink|rect|arrow|rotate|flip|group|图形|形状|涂鸦|墨迹|旋转|翻转/i],
  ["comment", /comment|postil|note|review|revision|accept|reject|批注|修订|审阅|便签/i],
  ["find", /find|replace|search|query|goto|查找|替换|定位/i],
  ["stamp", /stamp|watermark|印章|图章|水印/i],
  ["sign", /sign|signature|cert|签名|签批|签章/i],
  ["lock", /lock|protect|encrypt|permission|security|锁定|保护|加密|权限/i],
  ["play", /play|slideshow|frombeginning|fromcurrent|presenter|放映|播放|演示/i],
  ["zoom", /zoom|enlarge|shrink|narrow|fitpage|fitwidth|100%|缩放|放大|缩小/i],
  ["slide", /slide|wpp|layout|theme|animation|transition|幻灯片|版式|主题|动画|切换/i],
  ["page", /page|file|new|open|print|blank|cover|header|footer|section|bookmark|页面|新建|打开|打印|封面|页眉|页脚|书签/i]
];

const SVG_PATHS_PART_A: Readonly<Record<string, readonly string[]>> = {
  save: ["M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4z", "M8 4v5h7V4", "M8 19v-6h8v6"],
  undo: ["M9 7L4 12l5 5", "M4 12h11a5 5 0 0 1 0 10h-2"],
  redo: ["M15 7l5 5-5 5", "M20 12H9a5 5 0 0 0 0 10h2"],
  cut: ["M6 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "M6 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "M20 5L8.5 15.5", "M14.5 12L20 19"],
  copy: ["M9 9h10v11H9z", "M5 15H4V4h11v1"],
  paste: ["M9 4h6v3H9z", "M7 6H5v14h14V6h-2", "M9 12h6", "M9 16h6"],
  painter: ["M4 6h12v4H4z", "M16 8h3v4h-7v3", "M11 15h2v5h-2z"],
  bold: ["M7 5h6a3.5 3.5 0 0 1 0 7H7V5z", "M7 12h7a3.5 3.5 0 0 1 0 7H7v-7z"],
  italic: ["M10 5h6", "M8 19h6", "M14 5l-4 14"],
  underline: ["M7 5v6a5 5 0 0 0 10 0V5", "M5 19h14"],
  font: ["M5 19l7-14 7 14", "M7.5 14h9"],
  color: ["M6 17l6-12 6 12", "M8.5 13h7", "M4 20h16"],
  align: ["M4 6h16", "M4 10h11", "M4 14h16", "M4 18h11"],
  list: ["M9 6h11", "M9 12h11", "M9 18h11", "M4.5 6h1", "M4.5 12h1", "M4.5 18h1"],
  table: ["M4 5h16v14H4z", "M4 10h16", "M4 14.5h16", "M9.5 5v14", "M14.5 5v14"]
};

const SVG_PATHS_PART_B: Readonly<Record<string, readonly string[]>> = {
  image: ["M4 5h16v14H4z", "M8.5 9.5a1.5 1.5 0 1 0 0 .01", "M4 16l4.5-4.5 3.5 3.5 3-3 5 4"],
  shape: ["M5 5h9v9H5z", "M15 10a5 5 0 1 1-5 5"],
  chart: ["M4 19h16", "M7 19v-6h2.5v6", "M11.5 19V8H14v11", "M16 19v-9h2.5v9"],
  comment: ["M4 5h16v11H9l-5 4V5z", "M8 9h8", "M8 12.5h5"],
  equation: ["M18 5H7l6 7-6 7h11", "M16 9.5l3 3", "M19 9.5l-3 3"],
  find: ["M10.5 5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z", "M14.5 14.5L20 20"],
  page: ["M6 3.5h8.5L19 8v12.5H6z", "M14 3.5V8h4.5", "M9 12h6", "M9 15.5h6"],
  slide: ["M3.5 5h17v11h-17z", "M12 16v4", "M8 20h8", "M8 9.5l5 2.5-5 2.5z"],
  zoom: ["M10.5 5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z", "M10.5 8v5", "M8 10.5h5", "M14.5 14.5L20 20"],
  pdf: ["M6 3.5h8.5L19 8v12.5H6z", "M14 3.5V8h4.5", "M8.5 15.5c2-4 5-5 7-1-3 0-5.5 1-7 1z"],
  stamp: ["M9 6a3 3 0 1 1 6 0c0 2-1.5 2.5-1.5 4.5h-3C10.5 8.5 9 8 9 6z", "M5 13h14v3H5z", "M6 19h12"],
  sign: ["M4 19h16", "M6 15.5l9.5-9.5 2.5 2.5-9.5 9.5H6v-2.5z"],
  lock: ["M6 11h12v9H6z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3", "M12 14.5v2.5"],
  play: ["M7 5l12 7-12 7V5z"],
  generic: ["M6 4h8.5L19 8.5V20H6z", "M14 4v4.5h4.5", "M9 13h6", "M9 16.5h4"]
};

function extractFileStemFromUrl(iconUrl?: string): string {
  if (!iconUrl || iconUrl.startsWith("data:")) return "";
  const cleanPath = iconUrl.split("?")[0]?.split("#")[0] ?? "";
  const lastSlash = cleanPath.lastIndexOf("/");
  const fileName = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : cleanPath;
  return fileName.replace(/\.[a-z0-9]+$/i, "");
}

export function resolveOfficeIconCategory(rawHint: string): OfficeIconCategory {
  const normalized = rawHint.trim();
  if (!normalized) return "generic";
  for (const [category, pattern] of CATEGORY_MATCH_RULES) {
    if (pattern.test(normalized)) {
      return category;
    }
  }
  return "generic";
}

function buildCombinedHintText(options: OfficeIconResolveOptions): string {
  const urlStem = extractFileStemFromUrl(options.iconUrl);
  return [options.commandId ?? "", options.iconName ?? "", urlStem, options.label ?? ""]
    .filter((part) => part.trim().length > 0)
    .join(" ");
}

function lookupCategoryPaths(category: OfficeIconCategory): readonly string[] {
  return SVG_PATHS_PART_A[category] ?? SVG_PATHS_PART_B[category] ?? SVG_PATHS_PART_B.generic!;
}

function createCompatSvgElement(tagName: string): SVGElement {
  if (typeof document.createElementNS === "function") {
    return document.createElementNS(SVG_NS, tagName);
  }
  return document.createElement(tagName) as unknown as SVGElement;
}

export function createInlineOfficeSvgIcon(options: OfficeIconResolveOptions): SVGSVGElement {
  const baseSize = options.sizePx ?? DEFAULT_ICON_SIZE_PX;
  const finalWidth = options.widthPx ?? baseSize;
  const finalHeight = options.heightPx ?? baseSize;
  const category = resolveOfficeIconCategory(buildCombinedHintText(options));
  const strokeWidth = Math.min(finalWidth, finalHeight) >= LARGE_ICON_THRESHOLD_PX ? "1.8" : "2";

  const svgEl = createCompatSvgElement("svg") as SVGSVGElement;
  const clsList = ["wo-inline-svg-icon", options.className ?? ""].filter(Boolean).join(" ");
  svgEl.setAttribute("class", clsList);
  svgEl.setAttribute("width", String(finalWidth));
  svgEl.setAttribute("height", String(finalHeight));
  svgEl.setAttribute("viewBox", "0 0 24 24");
  svgEl.setAttribute("fill", "none");
  svgEl.setAttribute("stroke", "currentColor");
  svgEl.setAttribute("stroke-width", strokeWidth);
  svgEl.setAttribute("stroke-linecap", "round");
  svgEl.setAttribute("stroke-linejoin", "round");
  svgEl.setAttribute("aria-hidden", "true");
  if (svgEl.dataset) {
    svgEl.dataset.woSvgIcon = category;
    svgEl.dataset.woIconSize = Math.min(finalWidth, finalHeight) >= LARGE_ICON_THRESHOLD_PX ? "24" : "16";
  }
  if (svgEl.style) {
    svgEl.style.width = `${finalWidth}px`;
    svgEl.style.height = `${finalHeight}px`;
  }

  for (const pathData of lookupCategoryPaths(category)) {
    const pathEl = createCompatSvgElement("path");
    pathEl.setAttribute("d", pathData);
    svgEl.appendChild(pathEl);
  }
  return svgEl;
}

export function attachBrokenImageSvgFallback(
  imgEl: HTMLImageElement,
  options: OfficeIconResolveOptions
): HTMLImageElement {
  let hasReplaced = false;
  imgEl.addEventListener(
    "error",
    () => {
      if (hasReplaced) return;
      hasReplaced = true;
      const fallbackSvg = createInlineOfficeSvgIcon(options);
      imgEl.replaceWith(fallbackSvg);
    },
    { once: true }
  );
  return imgEl;
}

export function createOfficeIconNode(options: OfficeIconResolveOptions): HTMLElement | SVGSVGElement {
  const cleanUrl = (options.iconUrl ?? "").trim();
  if (!cleanUrl) {
    return createInlineOfficeSvgIcon(options);
  }
  const baseSize = options.sizePx ?? DEFAULT_ICON_SIZE_PX;
  const finalWidth = options.widthPx ?? baseSize;
  const finalHeight = options.heightPx ?? baseSize;
  const imgEl = document.createElement("img");
  if (options.className) {
    imgEl.className = options.className;
  }
  imgEl.src = cleanUrl;
  imgEl.alt = options.label ?? "";
  imgEl.style.width = `${finalWidth}px`;
  imgEl.style.height = `${finalHeight}px`;
  imgEl.style.objectFit = "contain";
  return attachBrokenImageSvgFallback(imgEl, options);
}
