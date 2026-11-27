export type PreprintedMode = "screenNormal" | "preprintedOverlay";

export interface PreprintedEngineOptions {
  hideLogo?: boolean;
  hideDivider?: boolean;
  preservePlaceholderHeight?: boolean;
}

export class WriterPreprintedOverlayEngine {
  public static generatePrintCss(isOverlay: boolean): string {
    if (!isOverlay) {
      return "@media print { .wo-gov-logo, .wo-gov-divider { display: block !important; } }";
    }
    // 隐藏红头与红线，但保留其物理占位高度，确保正文零位移
    return `@media print {
      .wo-gov-logo, .wo-gov-divider, [data-wo-preprinted-hide="true"] {
        visibility: hidden !important;
      }
    }`;
  }

  public static togglePreprintedMode(
    container: HTMLElement,
    mode: PreprintedMode
  ): { isOverlay: boolean; affectedElementsCount: number } {
    const isOverlay = mode === "preprintedOverlay";
    const targets = container.querySelectorAll<HTMLElement>(
      ".wo-gov-logo, .wo-gov-divider, [data-wo-preprinted-hide=\"true\"]"
    );

    let count = 0;
    targets.forEach((el) => {
      if (isOverlay) {
        el.setAttribute("data-wo-prev-visibility", el.style.visibility || "visible");
        el.style.visibility = "hidden";
      } else {
        const prev = el.getAttribute("data-wo-prev-visibility") || "visible";
        el.style.visibility = prev;
        el.removeAttribute("data-wo-prev-visibility");
      }
      count++;
    });

    if (isOverlay) {
      container.classList.add("wo-preprinted-overlay-active");
    } else {
      container.classList.remove("wo-preprinted-overlay-active");
    }

    return { isOverlay, affectedElementsCount: count };
  }
}
