/**
 * Writer 页面主题、封面水印与章节导航功能区命令分发器：
 * 章节导航侧栏、页眉页脚显式开关、横/竖向分节空白页、页码快捷位置画廊、
 * 封面画廊、主题颜色/字体/效果预设与自定义弹窗、水印/稿纸/填充效果/目录对话框。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import { PAGE_NUMBER_POSITIONS } from "./PageNumberFormat";
import { applyPageNumberInsertRequest, getHeaderFooterSnapshot } from "./WriterPaginationAndRuler";
import { insertDirectionalBlankPage } from "./WriterBreaks";
import {
  applyThemeColorSchemeToPage,
  applyThemeEffectPresetToPage,
  applyThemeFontPairToPage,
  deleteWriterCoverPage,
  insertOrReplaceWriterCoverPage,
  openCustomThemeColorDialog,
  openCustomThemeFontsDialog,
  THEME_COLOR_PRESETS,
  THEME_FONT_PRESETS
} from "./WriterCoverAndThemeDialogs";
import { openWriterFillEffectsDialog } from "./WriterFillEffectsDialog";
import { openWriterGenkoSettingDialog, type GenkoDialogResult } from "./WriterGenkoDialog";
import { toggleWriterSectionNavigationPane } from "./WriterSectionNavigationPane";
import { buildFormattedTocBlockHtml, openWriterTocDialog } from "./WriterTocDialog";
import { openWriterWatermarkDialog } from "./WriterWatermarkDialog";
import type { TypoGenkoConfig, TypoWatermarkConfig } from "./typo";

export interface ThemeAndNavigationDispatchHost {
  page: HTMLElement;
  norm: string;
  payloadValue: string;
  isLandscapeDoc: boolean;
  watermarkConfig: TypoWatermarkConfig | undefined;
  genkoConfig: TypoGenkoConfig | undefined;
  onSetWatermark: (cfg: TypoWatermarkConfig | undefined) => void;
  onSetGenko: (res: GenkoDialogResult) => void;
  onSetBackgroundCss: (bgCss: string) => void;
  onToggleHeaderFooter: () => void;
  onInsertHtml: (html: string) => void;
  onNavigateSourceNode: (node: HTMLElement) => void;
  onCommitMutation: () => void;
}

function handleNavigationAndBlankPages(host: ThemeAndNavigationDispatchHost): boolean {
  const { page, norm, isLandscapeDoc } = host;
  if (norm === "navigationpane") {
    toggleWriterSectionNavigationPane(page, host.onNavigateSourceNode, host.onCommitMutation);
    return true;
  }
  if (norm === "m_headerandfooter") {
    host.onToggleHeaderFooter();
    return true;
  }
  const baseOri = isLandscapeDoc ? "landscape" : "portrait";
  if (norm === "pagelayout_inserthorizonblankpage" || norm === "inserthorizonblankpage") {
    insertDirectionalBlankPage(page, "landscape", baseOri);
    host.onCommitMutation();
    return true;
  }
  if (norm === "pagelayout_insertverticalblankpage" || norm === "insertverticalblankpage") {
    insertDirectionalBlankPage(page, "portrait", baseOri);
    host.onCommitMutation();
    return true;
  }
  return false;
}

function handlePageNumberAndCover(host: ThemeAndNavigationDispatchHost): boolean {
  const { page, norm, payloadValue, isLandscapeDoc } = host;
  if (norm.startsWith("quickpagenumpos_")) {
    const idx = Number.parseInt(payloadValue || norm.replace("quickpagenumpos_", ""), 10) || 0;
    const posSpec = PAGE_NUMBER_POSITIONS[idx] ?? PAGE_NUMBER_POSITIONS[0];
    const currentNumbering = getHeaderFooterSnapshot().pageNumbering;
    applyPageNumberInsertRequest({ position: posSpec, numbering: currentNumbering });
    host.onCommitMutation();
    showCommandExecutionToast(t("writer.galleries.quickPageNumAppliedToast", { pos: t(posSpec.labelKey) }));
    return true;
  }
  if (norm.startsWith("coverpreset_")) {
    const presetId = payloadValue || norm.replace("coverpreset_", "");
    insertOrReplaceWriterCoverPage(page, presetId, isLandscapeDoc ? "landscape" : "portrait");
    host.onCommitMutation();
    return true;
  }
  if (norm === "deletecoverpage") {
    deleteWriterCoverPage(page);
    host.onCommitMutation();
    return true;
  }
  return false;
}

function applyThemeColorOrFontPreset(host: ThemeAndNavigationDispatchHost): boolean {
  const { page, norm, payloadValue } = host;
  if (norm.startsWith("themecolorpreset_")) {
    const id = payloadValue || norm.replace("themecolorpreset_", "");
    const scheme = THEME_COLOR_PRESETS.find((item) => item.id === id) ?? THEME_COLOR_PRESETS[0];
    applyThemeColorSchemeToPage(page, scheme);
    host.onCommitMutation();
    showCommandExecutionToast(t("writer.coverTheme.themeAppliedToast", { name: t(scheme.nameKey) }));
    return true;
  }
  if (norm.startsWith("themefontpreset_")) {
    const id = payloadValue || norm.replace("themefontpreset_", "");
    const preset = THEME_FONT_PRESETS.find((item) => item.id === id) ?? THEME_FONT_PRESETS[0];
    applyThemeFontPairToPage(page, preset.majorFont, preset.minorFont);
    host.onCommitMutation();
    showCommandExecutionToast(t("writer.coverTheme.themeAppliedToast", { name: preset.label }));
    return true;
  }
  if (norm.startsWith("themeeffectpreset_")) {
    const id = payloadValue || norm.replace("themeeffectpreset_", "");
    applyThemeEffectPresetToPage(page, id);
    host.onCommitMutation();
    return true;
  }
  return false;
}

function handleThemePresetsAndDialogs(host: ThemeAndNavigationDispatchHost): boolean {
  if (applyThemeColorOrFontPreset(host)) return true;
  if (host.norm === "custhemecolors" || host.norm === "customthemecolor") {
    openCustomThemeColorDialog(THEME_COLOR_PRESETS[0], (scheme) => {
      applyThemeColorSchemeToPage(host.page, scheme);
      host.onCommitMutation();
    });
    return true;
  }
  if (host.norm === "custhemefonts" || host.norm === "customthemefonts") {
    openCustomThemeFontsDialog((majorFont, minorFont) => {
      applyThemeFontPairToPage(host.page, majorFont, minorFont);
      host.onCommitMutation();
    });
    return true;
  }
  return false;
}

function handleWatermarkCommands(host: ThemeAndNavigationDispatchHost): boolean {
  const { page, norm, payloadValue } = host;
  if (norm.includes("customwatermark")) {
    openWriterWatermarkDialog(host.watermarkConfig, (nextCfg) => {
      host.onSetWatermark(nextCfg.mode === "none" ? undefined : nextCfg);
      host.onCommitMutation();
    });
    return true;
  }
  if (norm.startsWith("watermarkpreset_")) {
    host.onSetWatermark({
      mode: "text",
      text: payloadValue || t("writer.galleries.wmConfidential"),
      fontFamily: isEnglishLocale() ? "Calibri" : "宋体",
      fontSizePt: 48,
      color: "#c0c0c0",
      diagonal: true,
      opacity: 0.45
    });
    host.onCommitMutation();
    return true;
  }
  if (norm === "deletewatermarkininserttab" || norm.includes("deletewatermark") || norm.includes("removewatermark") || norm.includes("nowatermark")) {
    page.querySelectorAll("[data-wo-watermark]").forEach((node) => node.remove());
    host.onSetWatermark(undefined);
    host.onCommitMutation();
    return true;
  }
  return false;
}

function handleGenkoFillAndTocCommands(host: ThemeAndNavigationDispatchHost): boolean {
  const { page, norm, payloadValue, isLandscapeDoc } = host;
  if (norm.includes("genko")) {
    openWriterGenkoSettingDialog(host.genkoConfig, isLandscapeDoc ? "landscape" : "portrait", (result) => {
      host.onSetGenko(result);
      host.onCommitMutation();
    });
    return true;
  }
  if (norm === "filleffectspagebg" || norm === "otherbackgroundinpagelayouttab") {
    openWriterFillEffectsDialog((bgCss) => {
      host.onSetBackgroundCss(bgCss);
      host.onCommitMutation();
    });
    return true;
  }
  if (norm === "customtableofcontents") {
    openWriterTocDialog(page, norm.includes("pagelayout"), (html) => {
      host.onInsertHtml(html);
      host.onCommitMutation();
    });
    return true;
  }
  if (norm.startsWith("tocpreset_")) {
    const presetId = (payloadValue || "classic").replace("TocPreset_", "") as "classic" | "modern" | "simple";
    const built = buildFormattedTocBlockHtml(page, {
      presetId, showPageNumbers: true, rightAlignPageNumbers: true, tabLeader: ".", maxLevel: 3, shouldPageBreakAfter: false,
      tagLevelOverrides: { h1: 1, h2: 2, h3: 3 }
    });
    const existing = page.querySelector<HTMLElement>("[data-wo-toc='1']");
    if (existing) existing.outerHTML = built.html;
    else host.onInsertHtml(built.html);
    host.onCommitMutation();
    return true;
  }
  return false;
}

/** 分发 R5/R6 新增页面布局、画廊、章节导航与五大专业弹窗命令。 */
export function dispatchThemeAndNavigationCommands(host: ThemeAndNavigationDispatchHost): boolean {
  return (
    handleNavigationAndBlankPages(host) ||
    handlePageNumberAndCover(host) ||
    handleThemePresetsAndDialogs(host) ||
    handleWatermarkCommands(host) ||
    handleGenkoFillAndTocCommands(host)
  );
}
