interface PdfJsViewportLike {
  readonly width: number;
  readonly height: number;
}

interface PdfJsPageLike {
  getViewport(params: { scale: number; rotation?: number }): PdfJsViewportLike;
  render(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfJsViewportLike;
    canvas?: HTMLCanvasElement;
  }): { promise: Promise<void> };
}

interface PdfJsDocumentLike {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageLike>;
}

interface PdfJsModuleLike {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(params: { data: Uint8Array; useWorkerFetch?: boolean; isEvalSupported?: boolean }): {
    promise: Promise<PdfJsDocumentLike>;
  };
}

let cachedPdfJsModulePromise: Promise<PdfJsModuleLike | null> | null = null;
const cachedPdfDocByBytes = new WeakMap<Uint8Array, Promise<PdfJsDocumentLike>>();

async function loadPdfJsModuleSafely(): Promise<PdfJsModuleLike | null> {
  if (typeof window === "undefined" || typeof Worker === "undefined") return null;
  if (!cachedPdfJsModulePromise) {
    cachedPdfJsModulePromise = (async () => {
      try {
        const mod = (await import("pdfjs-dist")) as unknown as PdfJsModuleLike;
        if (mod?.GlobalWorkerOptions && !mod.GlobalWorkerOptions.workerSrc) {
          mod.GlobalWorkerOptions.workerSrc = new URL(
            "pdfjs-dist/build/pdf.worker.min.mjs",
            import.meta.url
          ).toString();
        }
        return mod;
      } catch (loadErr: unknown) {
        console.warn("[PdfJsRasterRenderer] pdfjs-dist load fallback:", loadErr);
        return null;
      }
    })();
  }
  return cachedPdfJsModulePromise;
}

function getOrLoadPdfJsDocument(
  pdfjsLib: PdfJsModuleLike,
  sourceBytes: Uint8Array
): Promise<PdfJsDocumentLike> {
  const existing = cachedPdfDocByBytes.get(sourceBytes);
  if (existing) return existing;
  const copyBytes = new Uint8Array(sourceBytes.byteLength);
  copyBytes.set(sourceBytes);
  const docPromise = pdfjsLib.getDocument({ data: copyBytes, isEvalSupported: false }).promise;
  cachedPdfDocByBytes.set(sourceBytes, docPromise);
  return docPromise;
}

export async function renderPdfPageBytesToCanvasWithPdfJs(
  sourceBytes: Uint8Array,
  oneBasedPageNum: number,
  canvasEl: HTMLCanvasElement,
  rotationDeg = 0
): Promise<boolean> {
  if (!sourceBytes || sourceBytes.byteLength < 16) return false;
  const pdfjsLib = await loadPdfJsModuleSafely();
  if (!pdfjsLib) return false;
  const ctx = canvasEl.getContext?.("2d");
  if (!ctx) return false;
  try {
    const pdfDoc = await getOrLoadPdfJsDocument(pdfjsLib, sourceBytes);
    const clampedPage = Math.max(1, Math.min(pdfDoc.numPages, oneBasedPageNum));
    const page = await pdfDoc.getPage(clampedPage);
    const baseVp = page.getViewport({ scale: 1, rotation: rotationDeg });
    const scaleX = canvasEl.width / Math.max(1, baseVp.width);
    const scaleY = canvasEl.height / Math.max(1, baseVp.height);
    const fitScale = Math.min(scaleX, scaleY);
    const viewport = page.getViewport({ scale: fitScale, rotation: rotationDeg });
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    await page.render({ canvasContext: ctx, viewport, canvas: canvasEl }).promise;
    canvasEl.dataset.pdfJsRendered = "1";
    return true;
  } catch (renderErr: unknown) {
    console.warn("[PdfJsRasterRenderer] page raster fallback:", renderErr);
    return false;
  }
}
