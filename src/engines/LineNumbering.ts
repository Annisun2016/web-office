/**
 * 行号（页面布局 → 行号）。依据见 docs/writer-provenance.json 的 m_LineNumber 条目。
 * 行号只在页面视图与打印预览中显示（按排版结果逐行编号），网页版式不显示。
 */

export type LineNumberRestartMode = "page" | "section" | "continuous";

export interface LineNumberingState {
  isEnabled: boolean;
  startAt: number;
  countBy: number;
  /** 距正文（毫米）；null 表示自动。 */
  distanceMm: number | null;
  restartMode: LineNumberRestartMode;
  isBlankLineSkipped: boolean;
}

/** 参与编号判断的一行。 */
export interface LineNumberCandidate {
  isSuppressed: boolean;
  isBlank: boolean;
  sectionIndex?: number;
}

export const DEFAULT_LINE_NUMBERING: LineNumberingState = {
  isEnabled: false,
  startAt: 1,
  countBy: 1,
  distanceMm: null,
  restartMode: "page",
  isBlankLineSkipped: false
};

export const MIN_LINE_NUMBER_START = 1;
export const MAX_LINE_NUMBER_START = 32767;
export const MIN_LINE_NUMBER_COUNT_BY = 1;
export const MAX_LINE_NUMBER_COUNT_BY = 100;
export const MIN_LINE_NUMBER_DISTANCE_MM = 0;
export const MAX_LINE_NUMBER_DISTANCE_MM = 558;
/** 距正文为“自动”时的距离：0.25 英寸。 */
export const AUTO_LINE_NUMBER_DISTANCE_TW = 360;
const TWIPS_PER_MM = 1440 / 25.4;

/** 距正文换算为 twips。 */
export function resolveLineNumberDistanceTw(state: LineNumberingState): number {
  return state.distanceMm === null ? AUTO_LINE_NUMBER_DISTANCE_TW : Math.round(state.distanceMm * TWIPS_PER_MM);
}

/**
 * 为每页的各行计算显示的行号（不显示时为 null）。
 * 被禁止的段落、以及启用“空行不显示行号”时的空行既不显示也不计数；
 * 只有行号为 countBy 的整数倍时才显示（与起始值无关）。
 */
export function assignLineNumbers(
  pages: ReadonlyArray<ReadonlyArray<LineNumberCandidate>>,
  state: LineNumberingState
): Array<Array<number | null>> {
  if (!state.isEnabled) return pages.map((lines) => lines.map(() => null));
  let counter = state.startAt;
  let lastSectionIndex: number | undefined;
  return pages.map((lines) => {
    if (state.restartMode === "page") counter = state.startAt;
    return lines.map((candidate) => {
      if (state.restartMode === "section" && candidate.sectionIndex !== undefined) {
        if (lastSectionIndex !== undefined && candidate.sectionIndex !== lastSectionIndex) {
          counter = state.startAt;
        }
        lastSectionIndex = candidate.sectionIndex;
      }
      if (candidate.isSuppressed || (state.isBlankLineSkipped && candidate.isBlank)) return null;
      const lineNumber = counter;
      counter += 1;
      return lineNumber % state.countBy === 0 ? lineNumber : null;
    });
  });
}

/** 菜单项对应的状态变更；返回 null 表示不是行号菜单命令。 */
export function applyLineNumberMenuCommand(state: LineNumberingState, normCmd: string): LineNumberingState | null {
  switch (normCmd) {
    case "linenumoff":
      return { ...state, isEnabled: false };
    case "linenumcontinuous":
      return { ...state, isEnabled: true, restartMode: "continuous" };
    case "linenumrestpage":
      return { ...state, isEnabled: true, restartMode: "page" };
    case "linenumresetsection":
      return { ...state, isEnabled: true, restartMode: "section" };
    case "linenumblanklinenolnn":
      return { ...state, isBlankLineSkipped: !state.isBlankLineSkipped };
    default:
      return null;
  }
}
