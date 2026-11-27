/**
 * 封面画廊引擎 + 自定义主题颜色 / 主题字体 / 主题效果预设应用器：
 * - 6 套竖版与 6 套横版专业封面（插入/替换/删除，支持横向纸张独立分节）
 * - 12 套主题色方案 + DlgCustomThemeColor（12 槽颜色自定义）
 * - 8 套主题字体对 + CustomThemeFontsDlg（标题/正文独立应用）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";

export interface CoverPresetSpec {
  id: string;
  titleKey: string;
  orientation: "portrait" | "landscape";
  accentHex: string;
  bgCss: string;
}

export const COVER_PAGE_PRESETS: readonly CoverPresetSpec[] = [
  { id: "portrait_business", titleKey: "writer.coverTheme.coverBiz", orientation: "portrait", accentHex: "#1d4ed8", bgCss: "linear-gradient(135deg,#eff6ff,#ffffff)" },
  { id: "portrait_minimal", titleKey: "writer.coverTheme.coverMinimal", orientation: "portrait", accentHex: "#0f172a", bgCss: "#f8fafc" },
  { id: "portrait_academic", titleKey: "writer.coverTheme.coverAcademic", orientation: "portrait", accentHex: "#7c2d12", bgCss: "#fffbeb" },
  { id: "landscape_report", titleKey: "writer.coverTheme.coverReportLand", orientation: "landscape", accentHex: "#047857", bgCss: "linear-gradient(120deg,#ecfdf5,#ffffff)" },
  { id: "landscape_annual", titleKey: "writer.coverTheme.coverAnnualLand", orientation: "landscape", accentHex: "#6d28d9", bgCss: "linear-gradient(120deg,#f5f3ff,#ffffff)" },
  { id: "landscape_portfolio", titleKey: "writer.coverTheme.coverPortfolioLand", orientation: "landscape", accentHex: "#b91c1c", bgCss: "linear-gradient(120deg,#fef2f2,#ffffff)" }
];

export interface ThemeColorPreset {
  id: string;
  nameKey: string;
  dk1: string;
  lt1: string;
  dk2: string;
  lt2: string;
  accent1: string;
  accent2: string;
  hlink: string;
}

export const THEME_COLOR_PRESETS: readonly ThemeColorPreset[] = [
  { id: "office", nameKey: "writer.coverTheme.tcOffice", dk1: "#1f2329", lt1: "#ffffff", dk2: "#1e40af", lt2: "#f1f5f9", accent1: "#3662ec", accent2: "#ea580c", hlink: "#2563eb" },
  { id: "blue", nameKey: "writer.coverTheme.tcBlue", dk1: "#0f172a", lt1: "#ffffff", dk2: "#1d4ed8", lt2: "#eff6ff", accent1: "#2563eb", accent2: "#0284c7", hlink: "#1d4ed8" },
  { id: "emerald", nameKey: "writer.coverTheme.tcEmerald", dk1: "#064e3b", lt1: "#ffffff", dk2: "#047857", lt2: "#ecfdf5", accent1: "#10b981", accent2: "#0d9488", hlink: "#047857" },
  { id: "crimson", nameKey: "writer.coverTheme.tcCrimson", dk1: "#450a0a", lt1: "#ffffff", dk2: "#b91c1c", lt2: "#fef2f2", accent1: "#dc2626", accent2: "#ea580c", hlink: "#b91c1c" },
  { id: "indigo", nameKey: "writer.coverTheme.tcIndigo", dk1: "#1e1b4b", lt1: "#ffffff", dk2: "#4338ca", lt2: "#eef2ff", accent1: "#4f46e5", accent2: "#7c3aed", hlink: "#4338ca" },
  { id: "amber", nameKey: "writer.coverTheme.tcAmber", dk1: "#451a03", lt1: "#ffffff", dk2: "#b45309", lt2: "#fffbeb", accent1: "#d97706", accent2: "#ca8a04", hlink: "#b45309" },
  { id: "slate", nameKey: "writer.coverTheme.tcSlate", dk1: "#1e293b", lt1: "#ffffff", dk2: "#334155", lt2: "#f8fafc", accent1: "#475569", accent2: "#64748b", hlink: "#334155" },
  { id: "teal", nameKey: "writer.coverTheme.tcTeal", dk1: "#134e4a", lt1: "#ffffff", dk2: "#0f766e", lt2: "#f0fdfa", accent1: "#14b8a6", accent2: "#0284c7", hlink: "#0f766e" }
];

export interface ThemeFontPreset {
  id: string;
  label: string;
  labelKey: string;
  majorFont: string;
  minorFont: string;
}

export const THEME_FONT_PRESETS: readonly ThemeFontPreset[] = [
  { id: "yahei_simsun", label: "Microsoft YaHei + SimSun", labelKey: "writer.coverTheme.tf_yahei_simsun", majorFont: "Microsoft YaHei", minorFont: "SimSun" },
  { id: "simhei_fangsong", label: "SimHei + FangSong", labelKey: "writer.coverTheme.tf_simhei_fangsong", majorFont: "SimHei", minorFont: "FangSong" },
  { id: "kaiti_simsun", label: "KaiTi + SimSun", labelKey: "writer.coverTheme.tf_kaiti_simsun", majorFont: "KaiTi", minorFont: "SimSun" },
  { id: "pingfang_songti", label: "PingFang SC + Songti SC", labelKey: "writer.coverTheme.tf_pingfang_songti", majorFont: "PingFang SC", minorFont: "Songti SC" },
  { id: "calibri_cambria", label: "Cambria + Calibri", labelKey: "writer.coverTheme.tf_calibri_cambria", majorFont: "Cambria", minorFont: "Calibri" },
  { id: "georgia_arial", label: "Georgia + Arial", labelKey: "writer.coverTheme.tf_georgia_arial", majorFont: "Georgia", minorFont: "Arial" },
  { id: "times_simsun", label: "Times New Roman + SimSun", labelKey: "writer.coverTheme.tf_times_simsun", majorFont: "Times New Roman", minorFont: "SimSun" },
  { id: "source_sans", label: "SimHei + Microsoft YaHei", labelKey: "writer.coverTheme.tf_source_sans", majorFont: "SimHei", minorFont: "Microsoft YaHei" }
];

export const THEME_EFFECT_PRESETS: ReadonlyArray<{ id: string; labelKey: string; boxShadow: string; borderRadius: string }> = [
  { id: "office", labelKey: "writer.coverTheme.efOffice", boxShadow: "0 2px 6px rgba(15,23,42,0.12)", borderRadius: "4px" },
  { id: "matte", labelKey: "writer.coverTheme.efMatte", boxShadow: "none", borderRadius: "0px" },
  { id: "elevated", labelKey: "writer.coverTheme.efElevated", boxShadow: "0 10px 24px rgba(15,23,42,0.18)", borderRadius: "8px" },
  { id: "soft", labelKey: "writer.coverTheme.efSoft", boxShadow: "0 4px 14px rgba(54,98,236,0.16)", borderRadius: "10px" },
  { id: "crisp", labelKey: "writer.coverTheme.efCrisp", boxShadow: "2px 2px 0 rgba(30,41,59,0.22)", borderRadius: "2px" },
  { id: "glow", labelKey: "writer.coverTheme.efGlow", boxShadow: "0 0 12px rgba(54,98,236,0.35)", borderRadius: "6px" }
];

function buildCoverElement(preset: CoverPresetSpec): HTMLElement {
  const wrap = document.createElement("div");
  wrap.dataset.woCoverPage = preset.id;
  wrap.dataset.woSectionOrientation = preset.orientation;
  wrap.style.cssText = `padding:56px 40px;margin:0 0 16px 0;border-left:6px solid ${preset.accentHex};background:${preset.bgCss};border-radius:4px;`;
  const titleEl = document.createElement("h1");
  titleEl.textContent = t("writer.coverTheme.sampleCoverTitle");
  titleEl.style.cssText = `margin:0 0 12px 0;font-size:28pt;color:${preset.accentHex};`;
  const subEl = document.createElement("p");
  subEl.textContent = t("writer.coverTheme.sampleCoverSubtitle");
  subEl.style.cssText = "margin:0 0 32px 0;font-size:14pt;color:#475569;";
  const metaEl = document.createElement("p");
  metaEl.textContent = `${t(preset.titleKey)} · ${new Date().toLocaleDateString()}`;
  metaEl.style.cssText = "margin:0;font-size:11pt;color:#64748b;";
  wrap.append(titleEl, subEl, metaEl);
  return wrap;
}

/** 在文档顶端插入或替换封面页，并根据需要附加后续分节方向还原符。 */
export function insertOrReplaceWriterCoverPage(
  pageEl: HTMLElement,
  presetId: string,
  baseOrientation: "portrait" | "landscape" = "portrait"
): void {
  const preset = COVER_PAGE_PRESETS.find((item) => item.id === presetId) ?? COVER_PAGE_PRESETS[0];
  deleteWriterCoverPage(pageEl);
  const coverEl = buildCoverElement(preset);
  const breakEl = document.createElement("div");
  breakEl.className = "wo-page-break";
  breakEl.setAttribute("contenteditable", "false");
  breakEl.dataset.woPageBreak = "nextPage";
  breakEl.dataset.woBreak = "sectionNextPage";
  breakEl.dataset.woSectionBreak = "1";
  breakEl.dataset.woCoverBreak = "1";
  breakEl.dataset.woSectionOrientation = baseOrientation;
  if (preset.orientation !== baseOrientation) {
    const enterBreak = document.createElement("div");
    enterBreak.className = "wo-page-break";
    enterBreak.setAttribute("contenteditable", "false");
    enterBreak.dataset.woPageBreak = "nextPage";
    enterBreak.dataset.woSectionBreak = "1";
    enterBreak.dataset.woCoverBreak = "1";
    enterBreak.dataset.woSectionOrientation = preset.orientation;
    pageEl.prepend(enterBreak, coverEl, breakEl);
  } else {
    pageEl.prepend(coverEl, breakEl);
  }
  showCommandExecutionToast(t("writer.coverTheme.coverInsertedToast", { name: t(preset.titleKey) }));
}

export function deleteWriterCoverPage(pageEl: HTMLElement): boolean {
  const existing = pageEl.querySelectorAll<HTMLElement>("[data-wo-cover-page], [data-wo-cover-break='1']");
  if (existing.length === 0) return false;
  existing.forEach((el) => el.remove());
  showCommandExecutionToast(t("writer.coverTheme.coverRemovedToast"));
  return true;
}

/** 将所选字体对分别更新到标题（h1~h6）与正文段落（p, li, td）。 */
export function applyThemeFontPairToPage(pageEl: HTMLElement, majorFont: string, minorFont: string): void {
  pageEl.style.fontFamily = `"${minorFont}", "PingFang SC", sans-serif`;
  pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach((heading) => {
    heading.style.fontFamily = `"${majorFont}", "PingFang SC", sans-serif`;
  });
  pageEl.querySelectorAll<HTMLElement>("p, li, td, th").forEach((blk) => {
    blk.style.fontFamily = `"${minorFont}", "PingFang SC", sans-serif`;
  });
}

export function applyThemeColorSchemeToPage(pageEl: HTMLElement, scheme: ThemeColorPreset): void {
  pageEl.style.color = scheme.dk1;
  pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach((heading, idx) => {
    heading.style.color = idx === 0 ? scheme.dk2 : scheme.accent1;
  });
  pageEl.querySelectorAll<HTMLElement>("a").forEach((link) => {
    link.style.color = scheme.hlink;
  });
}

export function applyThemeEffectPresetToPage(pageEl: HTMLElement, presetId: string): void {
  const spec = THEME_EFFECT_PRESETS.find((item) => item.id === presetId) ?? THEME_EFFECT_PRESETS[0];
  pageEl.dataset.woThemeEffect = spec.id;
  pageEl.querySelectorAll<HTMLElement>("[data-wo-shape], table").forEach((el) => {
    el.style.boxShadow = spec.boxShadow;
    el.style.borderRadius = spec.borderRadius;
  });
}

function makeColorRow(labelText: string, objName: string, initialHex: string, onPick: (hex: string) => void): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;font-size:12px;";
  const input = Object.assign(document.createElement("input"), { type: "color", value: initialHex });
  input.dataset.objectName = objName;
  input.addEventListener("input", () => onPick(input.value));
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), input);
  return row;
}

/** 打开对照原版的「新建主题颜色」12 色自定义对话框。 */
export function openCustomThemeColorDialog(
  initial: ThemeColorPreset,
  onApply: (customScheme: ThemeColorPreset) => void
): void {
  const working: ThemeColorPreset = { ...initial, id: `custom-${Date.now()}` };
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCustomThemeColor";
  body.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const nameInput = Object.assign(document.createElement("input"), { type: "text", value: t("writer.coverTheme.customColorDefaultName") });
  nameInput.dataset.objectName = "txtColorSchemeName";
  nameInput.style.cssText = "height:25px;border:1px solid #cbd5e1;border-radius:3px;padding:0 6px;font-size:12px;";
  body.append(
    makeColorRow(t("writer.coverTheme.slotDk1"), "clrDk1", working.dk1, (hex) => { working.dk1 = hex; }),
    makeColorRow(t("writer.coverTheme.slotLt1"), "clrLt1", working.lt1, (hex) => { working.lt1 = hex; }),
    makeColorRow(t("writer.coverTheme.slotDk2"), "clrDk2", working.dk2, (hex) => { working.dk2 = hex; }),
    makeColorRow(t("writer.coverTheme.slotAccent1"), "clrAccent1", working.accent1, (hex) => { working.accent1 = hex; }),
    makeColorRow(t("writer.coverTheme.slotAccent2"), "clrAccent2", working.accent2, (hex) => { working.accent2 = hex; }),
    makeColorRow(t("writer.coverTheme.slotHlink"), "clrHlink", working.hlink, (hex) => { working.hlink = hex; }),
    nameInput
  );
  openWriterFormDialog({
    title: t("writer.coverTheme.customColorTitle"),
    dialogId: "wo-custom-theme-color-dialog",
    body,
    widthPx: 330,
    onConfirm: () => {
      onApply(working);
      return true;
    }
  });
}

const ZH_THEME_FONT_OPTIONS = ["宋体", "微软雅黑", "黑体", "楷体", "仿宋", "PingFang SC", "Calibri", "Cambria", "Arial", "Times New Roman"] as const;
const EN_THEME_FONT_OPTIONS = ["Calibri", "Cambria", "Arial", "Times New Roman", "Georgia", "Verdana"] as const;

function makeFontSelect(objName: string, current: string): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.dataset.objectName = objName;
  sel.style.cssText = "width:160px;height:25px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  const options = isEnglishLocale() ? EN_THEME_FONT_OPTIONS : ZH_THEME_FONT_OPTIONS;
  for (const name of options) {
    sel.appendChild(Object.assign(document.createElement("option"), { value: name, textContent: name, selected: name === current }));
  }
  sel.value = current;
  return sel;
}

/** 打开对照原版的「新建主题字体」标题/正文字体双选择对话框。 */
export function openCustomThemeFontsDialog(onApply: (majorFont: string, minorFont: string) => void): void {
  const isEn = isEnglishLocale();
  const headingSel = makeFontSelect("cmbHeadingFont", isEn ? "Cambria" : "微软雅黑");
  const bodySel = makeFontSelect("cmbBodyFont", isEn ? "Calibri" : "宋体");
  const body = document.createElement("div");
  body.dataset.objectName = "CustomThemeFontsDlg";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const r1 = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;" });
  r1.append(document.createTextNode(t("writer.coverTheme.headingFontLabel")), headingSel);
  const r2 = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;" });
  r2.append(document.createTextNode(t("writer.coverTheme.bodyFontLabel")), bodySel);
  body.append(r1, r2);
  openWriterFormDialog({
    title: t("writer.coverTheme.customFontsTitle"),
    dialogId: "wo-custom-theme-fonts-dialog",
    body,
    widthPx: 340,
    onConfirm: () => {
      onApply(headingSel.value, bodySel.value);
      return true;
    }
  });
}
