import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPictureBrightnessAndContrast,
  applyPictureCropModes,
  applyPictureQuickStyle,
  applyPictureSizeAndRatio,
  applyPictureTransform,
  applyShapeVisualEffects,
  makeColorTransparentOnCanvas
} from "../WriterDrawingAndPhotoExtras";

class MockDomElement {
  public tagName = "div";
  public style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> = {};
  public width = 100;
  public height = 100;
  public naturalWidth = 100;
  public naturalHeight = 100;
  public src = "data:image/png;base64,mock";
  public alt = "";
}

describe("WriterDrawingAndPhotoExtras 绘图与图片上下文工具测试", () => {
  beforeEach(() => {
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag === "canvas") {
          return {
            width: 100,
            height: 100,
            getContext: () => ({
              drawImage: () => {},
              getImageData: (_x: number, _y: number, _w: number, _h: number) => ({
                data: new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255])
              }),
              putImageData: () => {}
            }),
            toDataURL: () => "data:image/png;base64,transparentMock"
          };
        }
        return new MockDomElement();
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("applyPictureTransform 准确实现旋转与水平垂直翻转", () => {
    const imgEl = new MockDomElement() as unknown as HTMLElement;

    // 顺时针旋转 90 度
    expect(applyPictureTransform(imgEl, "rotateright90")).toBe(true);
    expect(imgEl.dataset.woDeg).toBe("90");
    expect(imgEl.style.transform).toBe("rotate(90deg)");

    // 再顺时针旋转 90 度累计到 180 度
    applyPictureTransform(imgEl, "rotateright90");
    expect(imgEl.dataset.woDeg).toBe("180");
    expect(imgEl.style.transform).toBe("rotate(180deg)");

    // 水平翻转
    applyPictureTransform(imgEl, "fliphorizontal");
    expect(imgEl.dataset.woFlipX).toBe("1");
    expect(imgEl.style.transform).toContain("scale(-1, 1)");

    // 垂直翻转
    applyPictureTransform(imgEl, "flipvertical");
    expect(imgEl.dataset.woFlipY).toBe("1");
    expect(imgEl.style.transform).toContain("scale(-1, -1)");
  });

  it("applyPictureQuickStyle 切换图片相框样式画廊", () => {
    const imgEl = new MockDomElement() as unknown as HTMLElement;

    applyPictureQuickStyle(imgEl, 1);
    expect(imgEl.dataset.woPicStyleIdx).toBe("1");
    expect(imgEl.style.cssText).toContain("border:4px solid #ffffff");

    applyPictureQuickStyle(imgEl, 2);
    expect(imgEl.dataset.woPicStyleIdx).toBe("2");
    expect(imgEl.style.cssText).toContain("border-radius:50%");

    applyPictureQuickStyle(imgEl, 3);
    expect(imgEl.dataset.woPicStyleIdx).toBe("3");
    expect(imgEl.style.cssText).toContain("border-radius:12px");
  });

  it("applyShapeVisualEffects 准确切换发光、阴影与三维效果", () => {
    const shapeEl = new MockDomElement() as unknown as HTMLElement;

    // 发光效果
    expect(applyShapeVisualEffects(shapeEl, "gloweffects")).toBe(true);
    expect(shapeEl.dataset.woGlow).toBe("1");
    expect(shapeEl.style.boxShadow).toContain("0 0 16px");

    // 再次点击取消发光
    applyShapeVisualEffects(shapeEl, "gloweffects");
    expect(shapeEl.dataset.woGlow).toBe("0");
    expect(shapeEl.style.boxShadow).toBe("");

    // 三维旋转效果
    applyShapeVisualEffects(shapeEl, "3drotationeffects");
    expect(shapeEl.dataset.wo3D).toBe("1");
    expect(shapeEl.style.transform).toContain("perspective(500px)");
  });

  it("applyPictureBrightnessAndContrast 与裁剪比例", () => {
    const imgEl = new MockDomElement() as unknown as HTMLElement;

    expect(applyPictureBrightnessAndContrast(imgEl, "picturemorebrightness")).toBe(true);
    expect(imgEl.dataset.woBright).toBe("110");
    expect(imgEl.style.filter).toContain("brightness(110%)");

    expect(applyPictureCropModes(imgEl, "pictureshapecrop")).toBe(true);
    expect(imgEl.dataset.woCropIdx).toBe("1");
    expect(imgEl.style.clipPath).toBe("circle(50% at 50% 50%)");

    expect(applyPictureSizeAndRatio(imgEl, "lockaspectratioinpicturetool")).toBe(true);
    expect(imgEl.dataset.woLockRatio).toBe("1");
    expect(imgEl.style.objectFit).toBe("contain");
  });

  it("makeColorTransparentOnCanvas 消除指定 RGB 色彩", () => {
    const imgEl = new MockDomElement() as unknown as HTMLImageElement;
    const res = makeColorTransparentOnCanvas(imgEl, 255, 255, 255, 10);
    expect(res).toBe("data:image/png;base64,transparentMock");
    expect(imgEl.dataset.woTransparentSet).toBe("1");
  });
});
