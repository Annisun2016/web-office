import { describe, expect, it } from "vitest";
import { exportWppSlidesToPptxBytes, importPptxBytesToWppSlides } from "../PptxCodec";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getWppSlideMasterConfig,
  setWppSlideMasterConfig
} from "../WppPresentationCanvas";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  exportAnnotatedPdfBytes,
  getPdfWatermarkText,
  loadExtractedPdfPagesIntoStore,
  restorePdfTabSnapshot,
  setPdfWatermarkText
} from "../PdfReaderCanvas";
import { extractRealPdfPagesFromBinary } from "../WoContentRecognizeAndPdfStream";
import { decodeZipArchive } from "../ZipArchiveCodec";

describe("Stage P15-P17 Deep Roundtrip: PPTX Full Fidelity & PDF Watermark/Rotation Stream", () => {
  it("[P15-1] preserves WPP slide comments, typography, optical filters, actions, animations, and master placeholders across PPTX roundtrip", async () => {
    setWppSlideMasterConfig({
      aspectRatio: "4:3",
      fontFamily: "SimHei",
      showFooterPh: true,
      showSlideNumberPh: true,
      showDatePh: true,
      footerText: "Office Confidential"
    });
    const slides = createInitialWppSlides();
    applyCommandToWppSlides(slides, 0, "InsertCommentInReviewTab", "关键评审意见2026");
    applyCommandToWppSlides(slides, 0, "IncreaseSpace");
    applyCommandToWppSlides(slides, 0, "R2LTextDirection");
    applyCommandToWppSlides(slides, 0, "Distributed");
    applyCommandToWppSlides(slides, 0, "PictureMoreBrightness");
    applyCommandToWppSlides(slides, 0, "PictureSetTransparency", "75");
    applyCommandToWppSlides(slides, 0, "ActionSetting", "https://office.local/next");
    applyCommandToWppSlides(slides, 0, "AnimationDelayTime", "0.5");

    const origLineSpacing = slides[0].lineSpacingRatio;
    const origBrightness = slides[0].stageLayers?.[0]?.brightnessPct;
    const pptxBytes = exportWppSlidesToPptxBytes(slides);

    const zipMap = await decodeZipArchive(pptxBytes);
    expect(zipMap.has("ppt/comments/comment1.xml")).toBe(true);

    setWppSlideMasterConfig({ aspectRatio: "16:9" });
    const reimported = await importPptxBytesToWppSlides(pptxBytes);

    expect(getWppSlideMasterConfig().aspectRatio).toBe("4:3");
    expect(getWppSlideMasterConfig().showFooterPh).toBe(true);
    expect(getWppSlideMasterConfig().footerText).toBe("Office Confidential");
    expect(reimported[0].comments).toHaveLength(1);
    expect(reimported[0].comments?.[0]?.text).toBe("关键评审意见2026");
    expect(reimported[0].lineSpacingRatio).toBe(origLineSpacing);
    expect(reimported[0].textDirection).toBe("rtl");
    expect(reimported[0].justifyMode).toBe("distribute");
    expect(reimported[0].stageLayers?.[0]?.brightnessPct).toBe(origBrightness);
    expect(reimported[0].stageLayers?.[0]?.actionTarget).toBe("https://office.local/next");
    expect(reimported[0].stageLayers?.[0]?.animationDelaySec).toBe(0.5);
  });

  it("[P15-2] parses standard OOXML <a:lum>, <a:alphaModFix>, <a:spcPct>, and ppt/comments/*.xml even without custom extLst", async () => {
    const TINY_PNG =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const slides = createInitialWppSlides();
    slides[0].lineSpacingRatio = 1.5;
    slides[0].comments = [{ id: "c1", author: "QA", text: "Pure OOXML Comment", createdAt: "2026-11-22" }];
    slides[0].stageLayers = [
      {
        layerId: "pic-1",
        layerKind: "picture",
        leftPx: 100,
        topPx: 120,
        widthPx: 200,
        heightPx: 150,
        imageUrl: TINY_PNG,
        brightnessPct: 120,
        contrastPct: 85,
        opacityPct: 70
      }
    ];
    const bytes = exportWppSlidesToPptxBytes(slides);
    const reimp = await importPptxBytesToWppSlides(bytes);
    expect(reimp[0].comments?.[0]?.text).toBe("Pure OOXML Comment");
    expect(reimp[0].lineSpacingRatio).toBe(1.5);
    const picLayer = reimp[0].stageLayers?.find((l) => l.layerKind === "picture");
    expect(picLayer?.brightnessPct).toBe(120);
    expect(picLayer?.contrastPct).toBe(85);
    expect(picLayer?.opacityPct).toBe(70);
  });

  it("[P16-1] preserves PDF diagonal watermark and /Rotate 90 across vector %PDF-1.4 export & re-import without polluting paragraphs", async () => {
    restorePdfTabSnapshot(undefined);
    setPdfWatermarkText("绝密水印2026");
    applyCommandToPdfZoom(100, "Start_Clockwise");

    const pdfBytes = exportAnnotatedPdfBytes();
    const extracted = await extractRealPdfPagesFromBinary(pdfBytes, "watermarked.pdf");
    expect(extracted.length).toBeGreaterThanOrEqual(1);
    expect(extracted[0].watermarkText).toBe("绝密水印2026");
    expect(extracted[0].rotationDeg).toBe(90);
    expect(extracted[0].paragraphs.join(" ")).not.toContain("绝密水印2026");

    restorePdfTabSnapshot(undefined);
    expect(getPdfWatermarkText()).toBe("");
    loadExtractedPdfPagesIntoStore(extracted);
    expect(getPdfWatermarkText()).toBe("绝密水印2026");
    expect(capturePdfTabSnapshot().rotationDeg).toBe(90);
  });
});
