import { describe, expect, it } from "vitest";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  getSelectedWppLayerIds,
  selectWppStageLayers
} from "../WppPresentationCanvas";
import {
  applyCommandToPdfZoom,
  capturePdfTabSnapshot,
  getPdfPageStatusSnapshot,
  restorePdfTabSnapshot
} from "../PdfReaderCanvas";

describe("Phase R11 Final Zero-Gap Parity: WPP Layer Clipboard & Reset/Backdrop", () => {
  it("R11-1: 选中自由图层执行 Cut/Copy/Paste 仅操作图层绝不误删整张幻灯片", () => {
    const slides = createInitialWppSlides();
    const initialSlideCount = slides.length;
    const firstLayerId = slides[0].stageLayers?.[0]?.layerId ?? "";
    expect(firstLayerId).not.toBe("");

    selectWppStageLayers([firstLayerId]);
    const nextIdxAfterCut = applyCommandToWppSlides(slides, 0, "Cut");
    expect(nextIdxAfterCut).toBe(0);
    expect(slides.length).toBe(initialSlideCount);
    expect(slides[0].stageLayers?.some((ly) => ly.layerId === firstLayerId)).toBe(false);
    expect(getSelectedWppLayerIds()).toEqual([]);

    const nextIdxAfterPaste = applyCommandToWppSlides(slides, 0, "PasteInHomeTab");
    expect(nextIdxAfterPaste).toBe(0);
    expect(slides.length).toBe(initialSlideCount);
    expect((slides[0].stageLayers ?? []).length).toBeGreaterThanOrEqual(1);

    selectWppStageLayers([]);
    const idxAfterSlideCut = applyCommandToWppSlides(slides, 0, "Cut");
    expect(idxAfterSlideCut).toBe(0);
    expect(slides.length).toBe(initialSlideCount - 1);
  });

  it("R11-2: ResetSlidePopup 完整重置属性、DeleteBackgroundPicture 清空背景、ContextMenu_BackDrop 切换背景", () => {
    const slides = createInitialWppSlides();
    selectWppStageLayers([]);
    applyCommandToWppSlides(slides, 0, "ContextMenu_BackDrop");
    expect(slides[0].themeBgColor).toBeDefined();

    slides[0].isBold = true;
    slides[0].textAlign = "center";
    applyCommandToWppSlides(slides, 0, "ResetSlidePopup");
    expect(slides[0].themeBgColor).toBeUndefined();
    expect(slides[0].isBold).toBeUndefined();
    expect(slides[0].textAlign).toBeUndefined();

    applyCommandToWppSlides(slides, 0, "CT_Design_BackDrop");
    expect(slides[0].themeBgColor).toBeDefined();
    applyCommandToWppSlides(slides, 0, "DeleteBackgroundPicture");
    expect(slides[0].themeBgColor).toBeUndefined();
  });
});

describe("Phase R11 Final Zero-Gap Parity: PDF Page Copy/Paste", () => {
  it("R11-3: PageCopy_OPMenu 与 PagePaste_OPMenu 深拷贝并插入当前 PDF 页面", () => {
    restorePdfTabSnapshot(undefined);
    const beforeSnap = getPdfPageStatusSnapshot();
    expect(beforeSnap.totalPages).toBeGreaterThanOrEqual(1);

    applyCommandToPdfZoom(100, "PageCopy_OPMenu");
    applyCommandToPdfZoom(100, "PagePaste_OPMenu");
    const afterSnap = getPdfPageStatusSnapshot();
    expect(afterSnap.totalPages).toBe(beforeSnap.totalPages + 1);
    expect(afterSnap.currentPage).toBe(beforeSnap.currentPage + 1);

    const saved = capturePdfTabSnapshot();
    restorePdfTabSnapshot(saved);
    expect(getPdfPageStatusSnapshot().totalPages).toBe(beforeSnap.totalPages + 1);
  });
});
