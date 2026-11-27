import type { TextDirectionMode } from "../TextDirectionSettings";
import { NORMAL_DOTM_SECTION, type TypoDocGrid, type TypoSectionGeometry } from "./TypoNormalDotmBaseline";
import type { TypoColumnLayout } from "./TypoColumns";
import type { TypoNotesConfig } from "./TypoModel";
import { TWIPS_PER_INCH } from "./TypoUnits";

/**
 * 页面设置 → TypoSectionGeometry。纸张尺寸按毫米精确换算 (A4 210×297mm → 11906×16838 twips，与 Normal.dotm 的 w:pgSz 一致)，
 * 不使用编辑器里取整后的 794×1123px。
 */

const MM_PER_INCH = 25.4;

/** 标准纸型物理尺寸（毫米，纵向 宽×高）。 */
export const WO_PAPER_SIZES_MM: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  a4: [210, 297],
  a3: [297, 420],
  a5: [148, 210],
  b4: [257, 364],
  b5: [176, 250],
  "16k": [184, 260],
  "32k": [130, 184],
  letter: [215.9, 279.4],
  legal: [215.9, 355.6],
  tabloid: [279.4, 431.8],
  executive: [184.15, 266.7]
});

export interface TypoPageSetupInput {
  paperKey: string;
  landscape: boolean;
  marginTopTw: number;
  marginBottomTw: number;
  marginLeftTw: number;
  marginRightTw: number;
  headerTw?: number;
  footerTw?: number;
  gutterTw?: number;
  gutterPosition?: "left" | "top";
  mirrorMargins?: boolean;
  customWidthTw?: number;
  customHeightTw?: number;
  docGrid?: Partial<TypoDocGrid>;
  defaultTabStopTw?: number;
  /** 分栏；缺省为单栏。 */
  columns?: TypoColumnLayout;
  /** 文字方向；缺省为水平。 */
  writingDirection?: TextDirectionMode;
  /** 脚注与尾注编号格式及每页/每节重编配置。 */
  notesConfig?: TypoNotesConfig;
}

export function mmToTwips(mm: number): number {
  return Math.round((mm / MM_PER_INCH) * TWIPS_PER_INCH);
}

export function resolvePaperPortraitTwips(paperKey: string, customWidthTw?: number, customHeightTw?: number): readonly [number, number] {
  if (paperKey === "custom" && customWidthTw && customWidthTw > 0 && customHeightTw && customHeightTw > 0) {
    return [Math.round(customWidthTw), Math.round(customHeightTw)];
  }
  const [widthMm, heightMm] = WO_PAPER_SIZES_MM[paperKey] ?? WO_PAPER_SIZES_MM.a4;
  return [mmToTwips(widthMm), mmToTwips(heightMm)];
}

export function buildTypoSectionFromPageSetup(input: TypoPageSetupInput): TypoSectionGeometry {
  const [portraitW, portraitH] = resolvePaperPortraitTwips(input.paperKey, input.customWidthTw, input.customHeightTw);
  const rawGutter = Math.max(0, Math.round(input.gutterTw ?? 0));
  const isTopGutter = input.gutterPosition === "top";
  return {
    ...NORMAL_DOTM_SECTION,
    pageWidthTw: input.landscape ? portraitH : portraitW,
    pageHeightTw: input.landscape ? portraitW : portraitH,
    marginTopTw: input.marginTopTw + (isTopGutter ? rawGutter : 0),
    marginBottomTw: input.marginBottomTw,
    marginLeftTw: input.marginLeftTw,
    marginRightTw: input.marginRightTw,
    gutterTw: isTopGutter ? 0 : rawGutter,
    mirrorMargins: Boolean(input.mirrorMargins),
    headerTw: input.headerTw ?? NORMAL_DOTM_SECTION.headerTw,
    footerTw: input.footerTw ?? NORMAL_DOTM_SECTION.footerTw,
    docGrid: { ...NORMAL_DOTM_SECTION.docGrid, ...(input.docGrid ?? {}) },
    writingDirection: input.writingDirection ?? "horizontal",
    ...(input.notesConfig ? { notesConfig: input.notesConfig } : {})
  };
}
