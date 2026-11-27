import { describe, expect, it } from "vitest";
import { ensureWorksheetRuntimeObjects } from "../EtContextualTabActivator";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  getActiveWorksheet,
  getEtViewRuntimeSnapshot,
  setFocusedEtFloatingObjectKind
} from "../EtSpreadsheetCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import { normalizeWriterCommandSuffix } from "../WoWriterCanvas";
import { applyCommandToWppSlides, createInitialWppSlides } from "../WppPresentationCanvas";

describe("P2 阶段全链路静默空转清零、后缀归一化与富 PPTX 无损往返验证", () => {
  it("P2-1: ET 视图显隐/缩放、迷你图类型切换、透视表 PTRefreshData 重算与浮动对象填充防污染", () => {
    const state = createInitialEtState();
    const sheet = getActiveWorksheet(state);
    const runtime = ensureWorksheetRuntimeObjects(sheet);
    runtime.sparklines.F2 = { kind: "line", sourceRange: "B2:D2", color: "#2563eb" };
    state.selectedCoord = "F2";
    state.selectionEndCoord = "F2";

    applyCommandToEtSpreadsheet(state, "ConvertToColumn");
    expect(runtime.sparklines.F2.kind).toBe("column");
    applyCommandToEtSpreadsheet(state, "ConvertToWinLoss");
    expect(runtime.sparklines.F2.kind).toBe("win_loss");

    applyCommandToEtSpreadsheet(state, "ViewFormulaBar");
    applyCommandToEtSpreadsheet(state, "ZoomIn");
    const snap = getEtViewRuntimeSnapshot();
    expect(snap.showFormulaBar).toBe(false);
    expect(snap.zoomPercent).toBe(110);
    // 恢复默认视图状态以免影响后续用例
    applyCommandToEtSpreadsheet(state, "ViewFormulaBar");
    applyCommandToEtSpreadsheet(state, "ZoomFixed100");

    // 浮动图形焦点开启时 ShapeFillColor 仅更新浮动图形，不污染底下单元格底色
    runtime.floatingObjects.push({
      id: "shp-1",
      kind: "shape",
      title: "矩形",
      anchorCoord: "F2",
      payload: "#3b82f6"
    });
    setFocusedEtFloatingObjectKind("shape");
    applyCommandToEtSpreadsheet(state, "ShapeFillColor", "#f97316");
    expect(runtime.floatingObjects[0].fillColor).toBe("#f97316");
    expect(sheet.styles.F2?.bgColor).toBeUndefined();
    setFocusedEtFloatingObjectKind(null);

    // 新建透视表并修改源表数值后执行 PTRefreshData 实时重算
    applyCommandToEtSpreadsheet(state, "PivotTable");
    const pivotSheet = getActiveWorksheet(state);
    const beforeRefreshVal = pivotSheet.cells.B2;
    state.sheets[0].cells.B2 = "99999";
    applyCommandToEtSpreadsheet(state, "PTRefreshData");
    expect(pivotSheet.cells.B2).not.toBe(beforeRefreshVal);
    expect(pivotSheet.cells.B2).toBe("99999");
  });

  it("P2-2: Writer 命令后缀归一化自动剥离 Popup / InTableCellMenu / Rainbow / RightMenu 复合变体", () => {
    expect(normalizeWriterCommandSuffix("insertrowsaboveintablecellmenu")).toBe("insertrowsabove");
    expect(normalizeWriterCommandSuffix("fontcolorpopup")).toBe("fontcolor");
    expect(normalizeWriterCommandSuffix("shadingcolor_rightmenu")).toBe("shadingcolor");
    expect(normalizeWriterCommandSuffix("boldinhometab")).toBe("bold");
    expect(normalizeWriterCommandSuffix("texteffectrainbow")).toBe("texteffect");
  });

  it("P2-3: WPP 插入表格后选中图层执行文字颜色/字号仅作用于该图层，PPTX 往返保留自由图层、表格、图片、背景色与演讲者备注", async () => {
    const slides = createInitialWppSlides();
    slides[0].themeBgColor = "#f0f4ff";
    slides[0].isBold = true;
    slides[0].textColor = "#1e40af";
    slides[0].speakerNotes = "第一页核心汇报备注：重点关注 Q4 增长率";
    slides[0].stageLayers = [
      {
        layerId: "ly-text-1",
        layerKind: "textbox",
        leftPx: 120,
        topPx: 260,
        widthPx: 300,
        heightPx: 72,
        textContent: "独立自由文本框内容",
        textColor: "#dc2626",
        fontSizePt: 18,
        isBold: true
      },
      {
        layerId: "ly-tbl-1",
        layerKind: "table",
        leftPx: 80,
        topPx: 350,
        widthPx: 360,
        heightPx: 110,
        tableMatrix: [
          ["指标", "达成率"],
          ["营收", "118%"]
        ]
      },
      {
        layerId: "ly-pic-1",
        layerKind: "picture",
        leftPx: 460,
        topPx: 260,
        widthPx: 180,
        heightPx: 120,
        imageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
      }
    ];

    const pptxBytes = exportWppSlidesToPptxBytes(slides);
    const restored = await importPptxBytesToWppSlides(pptxBytes);

    expect(restored.length).toBe(3);
    expect(restored[0].themeBgColor).toBe("#f0f4ff");
    expect(restored[0].isBold).toBe(true);
    expect(restored[0].textColor).toBe("#1e40af");
    expect(restored[0].speakerNotes).toBe("第一页核心汇报备注：重点关注 Q4 增长率");
    expect(restored[0].stageLayers?.length).toBe(3);
    expect(restored[0].stageLayers?.[0].textContent).toBe("独立自由文本框内容");
    expect(restored[0].stageLayers?.[0].leftPx).toBe(120);
    expect(restored[0].stageLayers?.[0].textColor).toBe("#dc2626");
    expect(restored[0].stageLayers?.[1].tableMatrix).toEqual([
      ["指标", "达成率"],
      ["营收", "118%"]
    ]);
    expect(restored[0].stageLayers?.[2].layerKind).toBe("picture");
    expect(restored[0].stageLayers?.[2].imageUrl).toContain("data:image/png;base64,");

    // 验证选中新插入图层时字体颜色命令作用于选中图层而非污染整张幻灯片
    applyCommandToWppSlides(restored, 0, "InsertTextBox");
    applyCommandToWppSlides(restored, 0, "FontColor", "#16a34a");
    const lastLayer = restored[0].stageLayers?.[restored[0].stageLayers.length - 1];
    expect(lastLayer?.textColor).toBe("#16a34a");
    expect(restored[0].textColor).toBe("#1e40af");
  });
});
