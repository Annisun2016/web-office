import { describe, it, expect, beforeEach } from "vitest";
import {
  WriterPreprintedOverlayEngine
} from "../WriterPreprintedOverlayEngine";

interface MockElement {
  className: string;
  classList: {
    add: (cls: string) => void;
    remove: (cls: string) => void;
    contains: (cls: string) => boolean;
  };
  style: Record<string, string>;
  attributes: Record<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, val: string) => void;
  removeAttribute: (name: string) => void;
  querySelectorAll: <T>(selector: string) => T[];
}

describe("WriterPreprintedOverlayEngine - 预印红头公文套打模式引擎", () => {
  let mockContainer: MockElement;
  let mockLogo: MockElement;
  let mockDivider: MockElement;

  beforeEach(() => {
    const createMockEl = (cls: string): MockElement => {
      const classSet = new Set<string>(cls.split(" ").filter(Boolean));
      const styles: Record<string, string> = {};
      const attrs: Record<string, string> = {};

      return {
        className: cls,
        classList: {
          add: (c: string) => classSet.add(c),
          remove: (c: string) => classSet.delete(c),
          contains: (c: string) => classSet.has(c)
        },
        style: styles,
        attributes: attrs,
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
        querySelectorAll: () => []
      };
    };

    mockLogo = createMockEl("wo-gov-logo");
    mockDivider = createMockEl("wo-gov-divider");
    mockContainer = createMockEl("wo-official-doc");
    mockContainer.querySelectorAll = <T>(_sel: string) => [mockLogo, mockDivider] as unknown as T[];
  });

  it("generatePrintCss 输出包含 visibility: hidden 的套打打印样式规则", () => {
    const overlayCss = WriterPreprintedOverlayEngine.generatePrintCss(true);
    expect(overlayCss).toContain("@media print");
    expect(overlayCss).toContain(".wo-gov-logo");
    expect(overlayCss).toContain("visibility: hidden !important;");

    const normalCss = WriterPreprintedOverlayEngine.generatePrintCss(false);
    expect(normalCss).toContain("display: block !important;");
  });

  it("togglePreprintedMode 切换至套打模式时隐藏红头与红线并保留物理占位", () => {
    const outcome = WriterPreprintedOverlayEngine.togglePreprintedMode(
      mockContainer as unknown as HTMLElement,
      "preprintedOverlay"
    );
    expect(outcome.isOverlay).toBe(true);
    expect(outcome.affectedElementsCount).toBe(2);

    expect(mockLogo.style.visibility).toBe("hidden");
    expect(mockDivider.style.visibility).toBe("hidden");
    expect(mockContainer.classList.contains("wo-preprinted-overlay-active")).toBe(true);

    // 再次切回正常模式
    WriterPreprintedOverlayEngine.togglePreprintedMode(
      mockContainer as unknown as HTMLElement,
      "screenNormal"
    );
    expect(mockLogo.style.visibility).toBe("visible");
    expect(mockDivider.style.visibility).toBe("visible");
    expect(mockContainer.classList.contains("wo-preprinted-overlay-active")).toBe(false);
  });
});
