/**
 * 文字方向模式定义、CSS 映射与读写逻辑。
 * 6 种方向模式对应原版 TextDirectionDlg 的 6 个单选控件，依据见 docs/writer-provenance.json。
 */

export type TextDirectionMode =
  | "horizontal"
  | "verticalRl"
  | "verticalLr"
  | "rotate90"
  | "rotate270"
  | "asianRotate270";

export type TextDirectionScope = "whole" | "selectedText" | "selectedCells";

export interface TextDirectionSpec {
  mode: TextDirectionMode;
  objectName: string;
  labelKey: string;
  writingModeCss: string;
  textOrientationCss: string;
  isVerticalFlow: boolean;
}

export interface TextDirectionElementLike {
  dataset: { textDirection?: string };
  style: {
    writingMode: string;
    textOrientation: string;
  };
}

export const TEXT_DIRECTION_SPECS: ReadonlyArray<TextDirectionSpec> = [
  {
    mode: "horizontal",
    objectName: "rcHorizontal",
    labelKey: "writer.textDirection.modeHorizontal",
    writingModeCss: "horizontal-tb",
    textOrientationCss: "",
    isVerticalFlow: false
  },
  {
    mode: "verticalRl",
    objectName: "rcVerticalRight",
    labelKey: "writer.textDirection.modeVerticalRl",
    writingModeCss: "vertical-rl",
    textOrientationCss: "upright",
    isVerticalFlow: true
  },
  {
    mode: "verticalLr",
    objectName: "rcVerticalLeft",
    labelKey: "writer.textDirection.modeVerticalLr",
    writingModeCss: "vertical-lr",
    textOrientationCss: "upright",
    isVerticalFlow: true
  },
  {
    mode: "rotate90",
    objectName: "rcRight",
    labelKey: "writer.textDirection.modeRotate90",
    writingModeCss: "vertical-rl",
    textOrientationCss: "sideways",
    isVerticalFlow: true
  },
  {
    mode: "rotate270",
    objectName: "rcLeft",
    labelKey: "writer.textDirection.modeRotate270",
    writingModeCss: "sideways-lr",
    textOrientationCss: "sideways",
    isVerticalFlow: true
  },
  {
    mode: "asianRotate270",
    objectName: "rcHorizontalRotated",
    labelKey: "writer.textDirection.modeAsianRotate270",
    writingModeCss: "vertical-lr",
    textOrientationCss: "mixed",
    isVerticalFlow: true
  }
];

const SPEC_BY_MODE: ReadonlyMap<TextDirectionMode, TextDirectionSpec> = new Map(
  TEXT_DIRECTION_SPECS.map((spec) => [spec.mode, spec])
);

export function getTextDirectionSpec(mode: TextDirectionMode): TextDirectionSpec {
  return SPEC_BY_MODE.get(mode) ?? TEXT_DIRECTION_SPECS[0];
}

export function applyTextDirectionCss(targetEl: TextDirectionElementLike, mode: TextDirectionMode): void {
  const spec = getTextDirectionSpec(mode);
  if (spec.mode === "horizontal") {
    delete targetEl.dataset.textDirection;
    targetEl.style.writingMode = spec.writingModeCss;
    targetEl.style.textOrientation = "";
    return;
  }
  targetEl.dataset.textDirection = spec.mode;
  targetEl.style.writingMode = spec.writingModeCss;
  targetEl.style.textOrientation = spec.textOrientationCss;
}

export function readElementTextDirection(targetEl: TextDirectionElementLike | null): TextDirectionMode {
  if (!targetEl) return "horizontal";
  const savedMode = targetEl.dataset.textDirection as TextDirectionMode | undefined;
  if (savedMode && SPEC_BY_MODE.has(savedMode)) return savedMode;
  const writingMode = targetEl.style.writingMode;
  const orientation = targetEl.style.textOrientation;
  if (writingMode === "vertical-rl") return orientation === "sideways" ? "rotate90" : "verticalRl";
  if (writingMode === "vertical-lr") return orientation === "upright" ? "verticalLr" : "asianRotate270";
  if (writingMode === "sideways-lr") return "rotate270";
  return "horizontal";
}
