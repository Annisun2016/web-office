import { describe, expect, it } from "vitest";
import { resolveImageEditAction } from "../ImageGenerateAndEditWithModel";

describe("ImageGenerateAndEditWithModel", () => {
  it("准确映射各类图片工具 AI 控件指令", () => {
    expect(resolveImageEditAction("DigOutPictureBackground")?.title).toBe("AI 抠图");
    expect(resolveImageEditAction("photomattinglite_pictool")?.title).toBe("AI 抠图");
    expect(resolveImageEditAction("app_photorepairapp_enlarge")?.title).toBe("2倍放大");
    expect(resolveImageEditAction("photorepairlite_portraitbeauty")?.title).toBe("人像美颜");
    expect(resolveImageEditAction("app_photorepairapp_enhance")?.title).toBe("文本修复");
    expect(resolveImageEditAction("photorepairlite_clarity")?.title).toBe("AI 变清晰");
    expect(resolveImageEditAction("app_photoerasepen2_removewatermark")?.title).toBe("去水印");
    expect(resolveImageEditAction("photoerasepenlite_removehandwriting")?.title).toBe("去字迹");
    expect(resolveImageEditAction("app_photoerasepen2_removeshadow")?.title).toBe("去阴影");
    expect(resolveImageEditAction("photoerasepenlite_removenoise")?.title).toBe("去屏纹");
    expect(resolveImageEditAction("photoeditlite_magicmodify")?.needsUserPrompt).toBe(true);
    expect(resolveImageEditAction("app_photoenchantapp")?.needsUserPrompt).toBe(true);
    expect(resolveImageEditAction("app_photoexpandapp")?.title).toBe("AI 扩图");
    expect(resolveImageEditAction("app_photoportraitapp")?.title).toBe("AI 形象照");
    expect(resolveImageEditAction("app_photoaiproductimage")?.title).toBe("AI 商品图");
    expect(resolveImageEditAction("app_photoaiposterimage")?.title).toBe("AI 海报图");
  });

  it("非图像编辑命令返回 null", () => {
    expect(resolveImageEditAction("Bold")).toBeNull();
  });
});
