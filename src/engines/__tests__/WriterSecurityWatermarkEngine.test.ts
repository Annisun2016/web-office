import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  formatWatermarkTemplate,
  calcTileGridCoordinates,
  generateTileTextSvg,
  stringToBitArray,
  bitArrayToString,
  encodeStringToDotMatrix,
  decodeDotMatrixToString,
  generateDotMatrixSvg,
  buildSecurityWatermarkSvg,
  applySecurityWatermarkToDocument,
  removeSecurityWatermarks,
  type SecurityWatermarkOptions
} from "../WriterSecurityWatermarkEngine";

class MockDomNode {
  public tagName: string;
  public attributes: Map<string, string> = new Map();
  public children: MockDomNode[] = [];
  public parentNode: MockDomNode | null = null;
  public style: Record<string, string> = {};
  public clientWidth = 800;
  public clientHeight = 1100;
  private innerHtmlInternal = "";

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return this.getAttribute("class") || "";
  }

  set className(val: string) {
    this.setAttribute("class", val);
  }

  get innerHTML(): string {
    return this.innerHtmlInternal;
  }

  set innerHTML(val: string) {
    this.innerHtmlInternal = val;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), value);
  }

  public appendChild(child: MockDomNode): MockDomNode {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  public querySelectorAll<T = Element>(selector: string): T[] {
    const tokens = selector.split(",").map((s) => s.trim());
    const matched: MockDomNode[] = [];

    const testMatch = (node: MockDomNode): boolean => {
      for (const token of tokens) {
        if (token === ".wo-page" && node.className.split(/\s+/).includes("wo-page")) return true;
        if (token === "[data-wo-security-watermark-layer]" && node.attributes.has("data-wo-security-watermark-layer")) return true;
        if (token === "[data-wo-security-watermark]" && node.attributes.has("data-wo-security-watermark")) return true;
      }
      return false;
    };

    const traverse = (parent: MockDomNode): void => {
      for (const child of parent.children) {
        if (testMatch(child)) matched.push(child);
        traverse(child);
      }
    };

    traverse(this);
    return matched as unknown as T[];
  }

  public querySelector<T = Element>(selector: string): T | null {
    const list = this.querySelectorAll<T>(selector);
    return list.length > 0 ? list[0] : null;
  }
}

describe("WriterSecurityWatermarkEngine - 安全防泄密平铺与点阵盲水印", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => new MockDomNode(tag)
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("formatWatermarkTemplate 应正确格式化自定义模板与默认字段拼接", () => {
    const optsCustom: SecurityWatermarkOptions = {
      mode: "tile_text",
      text: "机密 - {name} ({id}) 于 {date} 访问, IP: {ip}",
      employeeName: "李四",
      employeeId: "E0099",
      timestamp: "2026-11-20",
      clientIp: "10.0.0.1"
    };
    expect(formatWatermarkTemplate(optsCustom)).toBe("机密 - 李四 (E0099) 于 2026-11-20 访问, IP: 10.0.0.1");

    const optsAuto: SecurityWatermarkOptions = {
      mode: "tile_text",
      employeeName: "王五",
      employeeId: "W123",
      department: "技术委员会",
      clientIp: "192.168.1.50"
    };
    expect(formatWatermarkTemplate(optsAuto)).toBe("王五 (W123) 技术委员会 192.168.1.50");

    const optsEmpty: SecurityWatermarkOptions = { mode: "tile_text" };
    expect(formatWatermarkTemplate(optsEmpty)).toBe("机密文档 · 禁止截屏外传");
  });

  it("calcTileGridCoordinates 应按页面尺寸计算网格坐标与错行偏移", () => {
    const coords = calcTileGridCoordinates(500, 500, 150, 100, true);
    expect(coords.length).toBeGreaterThan(15);
    const oddRowCoords = coords.filter((c) => c.y === 0);
    const evenRowCoords = coords.filter((c) => c.y === 100);
    expect(oddRowCoords[0].x).not.toBe(evenRowCoords[0].x);
  });

  it("generateTileTextSvg 应生成包含指定旋转角与文字的 SVG 图元", () => {
    const svg = generateTileTextSvg(600, 800, {
      mode: "tile_text",
      text: "内部审阅 - 张工",
      angleDeg: 45,
      fontSizePx: 16,
      fontColor: "rgba(255,0,0,0.2)"
    });
    expect(svg).toContain('class="wo-wm-tiles"');
    expect(svg).toContain('transform="rotate(45');
    expect(svg).toContain("内部审阅 - 张工");
    expect(svg).toContain('fill="rgba(255,0,0,0.2)"');
  });

  it("encodeStringToDotMatrix 与 decodeDotMatrixToString 应对称无损编解码点阵秘密", () => {
    const originalText = "SEC#998";
    const matrix = encodeStringToDotMatrix(originalText, 16);
    expect(matrix.length).toBe(16);
    expect(matrix[0].length).toBe(16);

    expect(matrix[0][0]).toBe(true);
    expect(matrix[0][15]).toBe(true);
    expect(matrix[15][0]).toBe(true);

    const decoded = decodeDotMatrixToString(matrix, 16);
    expect(decoded.startsWith(originalText)).toBe(true);

    const bits = stringToBitArray("A");
    expect(bits).toEqual([0, 1, 0, 0, 0, 0, 0, 1]);
    expect(bitArrayToString(bits)).toBe("A");

    const dotSvg = generateDotMatrixSvg(400, 400, {
      mode: "dot_matrix",
      dotMatrixSecret: "SEC"
    });
    expect(dotSvg).toContain('class="wo-wm-dots"');
  });

  it("buildSecurityWatermarkSvg 支持复合模式包含平铺文字与点阵盲水印", () => {
    const compositeSvg = buildSecurityWatermarkSvg(800, 1000, {
      mode: "composite",
      employeeName: "安全专员",
      dotMatrixSecret: "TOP_SECRET_CODE"
    });
    expect(compositeSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"');
    expect(compositeSvg).toContain('class="wo-wm-tiles"');
    expect(compositeSvg).toContain('class="wo-wm-dots"');
  });

  it("applySecurityWatermarkToDocument 与 removeSecurityWatermarks 完整挂载与清理", () => {
    const root = new MockDomNode("DIV");
    const page1 = new MockDomNode("DIV");
    page1.className = "wo-page";
    const page2 = new MockDomNode("DIV");
    page2.className = "wo-page";
    root.appendChild(page1);
    root.appendChild(page2);

    applySecurityWatermarkToDocument(root as unknown as HTMLElement, {
      mode: "tile_text",
      employeeId: "EMP-2026"
    });

    const layersBefore = root.querySelectorAll("[data-wo-security-watermark-layer]");
    expect(layersBefore.length).toBe(2);

    removeSecurityWatermarks(root as unknown as HTMLElement);
    const layersAfter = root.querySelectorAll("[data-wo-security-watermark-layer]");
    expect(layersAfter.length).toBe(0);
  });
});
