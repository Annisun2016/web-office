import { describe, expect, it } from "vitest";
import { isMoreColorItemId } from "../../components/ColorDialog";
import { setLocale, tRibbonControl, tRibbonSubItem } from "../../i18n";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  exportActivePdfPagesToWppSlides,
  exportAnnotatedPdfBytes,
  getPdfViewLayout,
  restorePdfTabSnapshot
} from "../PdfReaderCanvas";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getWppSlideMasterConfig,
  reorderSlideInDeck,
  selectWppStageLayers,
  setWppSlideMasterConfig
} from "../WppPresentationCanvas";

function verifyWppSortLayoutAlignGroupAndPptx(): Promise<void> {
  const slides = createInitialWppSlides();
  const nextActive = reorderSlideInDeck(slides, 0, 2, 0);
  expect(nextActive).toBe(2);
  expect(slides[2].slideId).toBe("slide-1");

  applyCommandToWppSlides(slides, 0, "SlideLayout", "twoColumn");
  expect(slides[0].layoutType).toBe("twoColumn");

  applyCommandToWppSlides(slides, 0, "InsertTable", "3x5");
  const tblLayer = slides[0].stageLayers?.[slides[0].stageLayers.length - 1];
  expect(tblLayer?.tableMatrix?.length).toBe(3);
  expect(tblLayer?.tableMatrix?.[0]?.length).toBe(5);

  slides[0].stageLayers = [
    { layerId: "l1", layerKind: "shape", leftPx: 20, topPx: 40, widthPx: 60, heightPx: 40 },
    { layerId: "l2", layerKind: "shape", leftPx: 120, topPx: 90, widthPx: 60, heightPx: 40 },
    { layerId: "l3", layerKind: "picture", leftPx: 320, topPx: 140, widthPx: 60, heightPx: 40, imageUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" }
  ];
  selectWppStageLayers(["l1", "l2", "l3"]);
  applyCommandToWppSlides(slides, 0, "AlignTop");
  expect(slides[0].stageLayers[1].topPx).toBe(40);
  expect(slides[0].stageLayers[2].topPx).toBe(40);

  applyCommandToWppSlides(slides, 0, "DistributeHorizontally");
  expect(slides[0].stageLayers[1].leftPx).toBe(170);

  applyCommandToWppSlides(slides, 0, "GroupObjects");
  expect(slides[0].stageLayers[0].groupId).toBeTruthy();
  expect(slides[0].stageLayers[0].groupId).toBe(slides[0].stageLayers[1].groupId);

  selectWppStageLayers(["l3"]);
  applyCommandToWppSlides(slides, 0, "PictureReColor", "#2563eb");
  expect(slides[0].stageLayers[2].recolorHex).toBe("#2563eb");

  setWppSlideMasterConfig({ aspectRatio: "4:3" });
  const pptxBytes = exportWppSlidesToPptxBytes(slides);
  setWppSlideMasterConfig({ aspectRatio: "16:9" });
  return importPptxBytesToWppSlides(pptxBytes).then((restored) => {
    expect(getWppSlideMasterConfig().aspectRatio).toBe("4:3");
    expect(restored[0].layoutType).toBe("twoColumn");
    expect(restored[0].stageLayers?.find((ly) => ly.layerKind === "picture")?.recolorHex).toBe("#2563eb");
    expect(restored[0].stageLayers?.[0]?.groupId).toBeTruthy();
    setWppSlideMasterConfig({ aspectRatio: "16:9" });
  });
}

function verifyBilingualRibbonAndPdfExport(): void {
  expect(isMoreColorItemId("Picture_Color", "PictureReColor")).toBe(true);
  setLocale("en-US");
  try {
    expect(tRibbonControl("RB_ModelSmartTools", "KAppCommand", 0, "AI听记")).toBe("AI Audio Notes");
    expect(tRibbonControl("RB_ModelSmartTools", "app_CT_WorkSpace_AK20250819VFFERA_", 1, "AI生成标书")).toBe("AI Bid Writer");
    expect(tRibbonSubItem("sp_RbBorderAndDrawBorder", "BorderLineColor", 0, "线条颜色")).toBe("Line Color");
    const slidesEn = exportActivePdfPagesToWppSlides();
    expect(slidesEn[0].speakerNotes).toContain("Extracted from PDF Page");
  } finally {
    setLocale("zh-CN");
  }
}

function verifyPdfLayoutsZoomAnnotAndI18n(): void {
  restorePdfTabSnapshot();
  applyCommandToPdfZoom(100, "Start_DoublePageContinuous");
  expect(getPdfViewLayout()).toBe("double");
  applyCommandToPdfZoom(100, "Start_ContinuousRead");
  expect(getPdfViewLayout()).toBe("continuous");

  expect(applyCommandToPdfZoom(100, "Start_Zoom%", "150%", "150%")).toBe(150);
  expect(applyCommandToPdfZoom(100, "FitWidth")).toBeGreaterThan(80);

  applyCommandToPdfZoom(100, "Reviews_UnderlineBorder");
  const snap = capturePdfTabSnapshot();
  expect(snap.toolMode).toBe("underline");
  expect(snap.viewLayout).toBe("continuous");

  restorePdfTabSnapshot({
    ...snap,
    pagesJson: JSON.stringify([{
      pageTitle: "Test PDF", bodyHtml: "<p>Body</p>", plainParagraphs: ["Body"], tableRows: [],
      strokes: [
        { tool: "underline", points: [{ x: 50, y: 100 }, { x: 200, y: 100 }] },
        { tool: "strikeout", points: [{ x: 50, y: 140 }, { x: 200, y: 140 }] },
        { tool: "stamp", points: [{ x: 120, y: 200 }], labelText: "APPROVED" }
      ]
    }])
  });
  const pdfText = new TextDecoder("latin1").decode(exportAnnotatedPdfBytes());
  expect(pdfText).toContain("0.09 0.64 0.29 RG");
  expect(pdfText).toContain("0.86 0.15 0.15 RG");
  verifyBilingualRibbonAndPdfExport();
}

describe("Phase R8 WPP, PDF, Shell & Ribbon Bilingual Final Parity", () => {
  it("supports WPP slide reorder, layouts, multi-select align/distribute/group, recolor, and 4:3 PPTX roundtrip", async () => {
    await verifyWppSortLayoutAlignGroupAndPptx();
  });

  it("supports PDF double/continuous layouts, dynamic zoom/payload, distinct underline/strikeout vector export, and clean en-US keys", () => {
    verifyPdfLayoutsZoomAnnotAndI18n();
  });
});
