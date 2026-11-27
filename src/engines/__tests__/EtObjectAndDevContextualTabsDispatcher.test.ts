import { describe, it, expect } from "vitest";
import { EtDrawingAndGraphicTabDispatcher, IEtDrawingAndGraphicContext } from "../EtDrawingAndGraphicTabDispatcher";
import { EtTextToolTabDispatcher, IEtTextToolContext } from "../EtTextToolTabDispatcher";
import { EtPictureToolTabDispatcher, IEtPictureToolContext } from "../EtPictureToolTabDispatcher";
import { EtEquationToolsTabDispatcher, IEtEquationToolsContext } from "../EtEquationToolsTabDispatcher";
import { EtDevelopAndPremiumTabDispatcher, IEtDevelopAndPremiumContext } from "../EtDevelopAndPremiumTabDispatcher";

describe("ET 对象绘制、图文公式与开发增值上下文选项卡派发器 (13.6 ~ 13.10)", () => {
  it("13.6 正确覆盖 CT_DrawingTools 与 CT_GraphicTool (33 控件)", () => {
    const ctx: IEtDrawingAndGraphicContext = {
      formatPainterActive: false,
      insertedShapes: [],
      editingPoints: false,
      styleName: "Default",
      fillColor: "#FFFFFF",
      lineColor: "#000000",
      effectName: "none",
      rotationDeg: 0,
      zIndex: 1,
      isGrouped: false,
      isCropping: false,
      heightPx: 100,
      widthPx: 160
    };

    EtDrawingAndGraphicTabDispatcher.dispatch(ctx, "ShapesInDrawingToolTab", "arrow");
    EtDrawingAndGraphicTabDispatcher.dispatch(ctx, "GraphicFillColor", "#10B981");
    EtDrawingAndGraphicTabDispatcher.dispatch(ctx, "drawing_m_RotateInGraphicTool", "45");
    EtDrawingAndGraphicTabDispatcher.dispatch(ctx, "ShapeHeight", "220");

    expect(ctx.insertedShapes).toContain("arrow");
    expect(ctx.fillColor).toBe("#10B981");
    expect(ctx.rotationDeg).toBe(45);
    expect(ctx.heightPx).toBe(220);
  });

  it("13.7 正确覆盖 CT_TextTool 文本工具 (28 控件)", () => {
    const ctx: IEtTextToolContext = {
      formatPainterActive: false,
      fontName: "SimSun",
      fontSizePt: 12,
      bold: false,
      italic: false,
      underline: false,
      strikeThrough: false,
      fontColor: "#000000",
      alignH: "left",
      alignV: "top",
      indentLevel: 0,
      wordArtStyle: "none",
      textFill: "#000000",
      textOutline: "none",
      textEffect: "none",
      shapeStyle: "none",
      shapeFill: "#FFFFFF",
      shapeLine: "#000000",
      shapeEffect: "none"
    };

    EtTextToolTabDispatcher.dispatch(ctx, "Bold");
    EtTextToolTabDispatcher.dispatch(ctx, "GrowFont");
    EtTextToolTabDispatcher.dispatch(ctx, "rAlignCenter");
    EtTextToolTabDispatcher.dispatch(ctx, "VAlignCenter");
    EtTextToolTabDispatcher.dispatch(ctx, "FontStylesInTextToolTab", "GradientGold");

    expect(ctx.bold).toBe(true);
    expect(ctx.fontSizePt).toBe(14);
    expect(ctx.alignH).toBe("center");
    expect(ctx.alignV).toBe("center");
    expect(ctx.wordArtStyle).toBe("GradientGold");
  });

  it("13.8 正确覆盖 CT_PictureTool 图片工具 (32 控件)", () => {
    const ctx: IEtPictureToolContext = {
      imageSrc: "origin.png",
      isCropping: false,
      heightPx: 200,
      widthPx: 300,
      originalHeightPx: 400,
      originalWidthPx: 600,
      lockAspectRatio: true,
      backgroundRemoved: false,
      contrastPercent: 100,
      brightnessPercent: 100,
      borderColor: "none",
      effectName: "none",
      rotationDeg: 0,
      zIndex: 1,
      isGrouped: false,
      isCompressed: false
    };

    EtPictureToolTabDispatcher.dispatch(ctx, "DigOutPictureBackground");
    EtPictureToolTabDispatcher.dispatch(ctx, "PictureMoreContrast");
    EtPictureToolTabDispatcher.dispatch(ctx, "Pictures_Compress_Tool");
    EtPictureToolTabDispatcher.dispatch(ctx, "Picture_OCR_Tool", "表头提取结果");
    EtPictureToolTabDispatcher.dispatch(ctx, "ResetSizeInPictureTool");

    expect(ctx.backgroundRemoved).toBe(true);
    expect(ctx.contrastPercent).toBe(110);
    expect(ctx.isCompressed).toBe(true);
    expect(ctx.ocrExtractedText).toBe("表头提取结果");
    expect(ctx.heightPx).toBe(400);
  });

  it("13.9 正确覆盖 CT_EquationTools 公式工具 (16 控件)", () => {
    const ctx: IEtEquationToolsContext = {
      formatMode: "professional",
      latexExpression: "",
      insertedStructures: []
    };

    EtEquationToolsTabDispatcher.dispatch(ctx, "EquationFractionGallery");
    EtEquationToolsTabDispatcher.dispatch(ctx, "EquationMatrixGallery");
    EtEquationToolsTabDispatcher.dispatch(ctx, "EquationLinearFormat");

    expect(ctx.insertedStructures).toHaveLength(2);
    expect(ctx.latexExpression).toContain("\\frac{a}{b}");
    expect(ctx.latexExpression).toContain("\\begin{bmatrix}");
    expect(ctx.formatMode).toBe("linear");
  });

  it("13.10 正确覆盖 CT_DevelopTools 与 CT_PremiumServices (26 控件)", () => {
    const ctx: IEtDevelopAndPremiumContext = {
      isRecordingMacro: false,
      useRelativeReferences: false,
      macroSecurityLevel: "medium",
      designMode: false,
      codeViewerOpen: false,
      formControls: [],
      loadedAddIns: [],
      isTabOpen: true,
      slimmingSavedBytes: 0,
      premiumTasks: []
    };

    EtDevelopAndPremiumTabDispatcher.dispatch(ctx, "MacroRecordInDevelopToolsTab");
    EtDevelopAndPremiumTabDispatcher.dispatch(ctx, "DesignMode");
    EtDevelopAndPremiumTabDispatcher.dispatch(ctx, "JDE_Button");
    EtDevelopAndPremiumTabDispatcher.dispatch(ctx, "JDE_ComboBox");
    EtDevelopAndPremiumTabDispatcher.dispatch(ctx, "DocumentSlimmingTab", "204800");
    EtDevelopAndPremiumTabDispatcher.dispatch(ctx, "convert_printtopdf");

    expect(ctx.isRecordingMacro).toBe(true);
    expect(ctx.designMode).toBe(true);
    expect(ctx.formControls.map((c) => c.kind)).toEqual(["button", "combobox"]);
    expect(ctx.slimmingSavedBytes).toBe(204800);
    expect(ctx.premiumTasks).toContain("convert_printtopdf");
  });
});
