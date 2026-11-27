import { describe, expect, it } from "vitest";
import {
  parseWrapPolygon,
  serializeWrapPolygon,
  computePolygonShapeOutside,
  buildWrapPolygonXml,
  parseWrapPolygonXml,
  applyWrapPolygonToElement,
  type WrapPoint
} from "../WriterWrapPolygonEngine";

describe("WriterWrapPolygonEngine", () => {
  it("parses and serializes wrap polygon points with clamping", () => {
    const raw = "0,0 50,10 100,0 90,80 10,95";
    const points = parseWrapPolygon(raw);
    expect(points.length).toBe(5);
    expect(points[0]).toEqual({ x: 0, y: 0 });
    expect(points[1]).toEqual({ x: 50, y: 10 });
    expect(points[2]).toEqual({ x: 100, y: 0 });

    const serialized = serializeWrapPolygon(points);
    expect(serialized).toBe("0.0,0.0 50.0,10.0 100.0,0.0 90.0,80.0 10.0,95.0");
  });

  it("computes CSS shape-outside polygon value for text wrapping", () => {
    const points: WrapPoint[] = [
      { x: 0, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 100 }
    ];
    const css = computePolygonShapeOutside(points);
    expect(css).toBe("polygon(0.0% 0.0%, 100.0% 50.0%, 0.0% 100.0%)");
  });

  it("roundtrips wrap polygon into DOCX wp:wrapPolygon XML", () => {
    const points: WrapPoint[] = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 }
    ];
    const xml = buildWrapPolygonXml(points);
    expect(xml).toContain('<wp:wrapPolygon edited="1">');
    expect(xml).toContain('<wp:start x="0" y="0"/>');
    expect(xml).toContain('<wp:lineTo x="10800" y="0"/>');
    expect(xml).toContain('<wp:lineTo x="21600" y="21600"/>');

    const parsed = parseWrapPolygonXml(xml);
    expect(parsed.length).toBe(4);
    expect(parsed[0].x).toBeCloseTo(0);
    expect(parsed[1].x).toBeCloseTo(50);
    expect(parsed[2].x).toBeCloseTo(100);
    expect(parsed[2].y).toBeCloseTo(100);
  });

  it("applies wrap polygon to target element attributes and style", () => {
    const mockEl = {
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>
    } as unknown as HTMLElement;
    const points: WrapPoint[] = [
      { x: 10, y: 10 },
      { x: 90, y: 20 },
      { x: 50, y: 90 }
    ];
    applyWrapPolygonToElement(mockEl, points);
    expect(mockEl.dataset.woWrapPolygon).toBe("10.0,10.0 90.0,20.0 50.0,90.0");
    expect(mockEl.style.shapeOutside).toBe("polygon(10.0% 10.0%, 90.0% 20.0%, 50.0% 90.0%)");
  });
});
