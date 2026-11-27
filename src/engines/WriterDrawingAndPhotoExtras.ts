/**
 * 绘图工具、图片工具与文本框扩展功能实现：
 * - 图片增减亮度/增减对比度/重置尺寸/锁定纵横比/形状裁剪/比例裁剪/全屏大图预览/更换图片
 * - 形状预设快速样式/吸管取色/顺时针旋转 90 度
 * - 文本框链接体系（创建链接、跳至上一/下一文本框、断开向前链接）
 * - 文本框文字方向（横排/竖排）与对齐
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";

const BRIGHTNESS_STEP_PCT = 10;
const CONTRAST_STEP_PCT = 10;
const MIN_PERCENT_VAL = 20;
const MAX_PERCENT_VAL = 200;

function updateImageFilter(imgEl: HTMLElement, brightPct: number, contrastPct: number): void {
  imgEl.dataset.woBright = String(brightPct);
  imgEl.dataset.woContrast = String(contrastPct);
  imgEl.style.filter = `brightness(${brightPct}%) contrast(${contrastPct}%)`;
}

export function applyPictureBrightnessAndContrast(imgEl: HTMLElement, normCmd: string): boolean {
  let brightPct = Number.parseInt(imgEl.dataset.woBright ?? "100", 10) || 100;
  let contrastPct = Number.parseInt(imgEl.dataset.woContrast ?? "100", 10) || 100;
  if (normCmd === "picturemorebrightness" || normCmd === "picturelessbrightness") {
    const delta = normCmd === "picturemorebrightness" ? BRIGHTNESS_STEP_PCT : -BRIGHTNESS_STEP_PCT;
    brightPct = Math.max(MIN_PERCENT_VAL, Math.min(MAX_PERCENT_VAL, brightPct + delta));
    updateImageFilter(imgEl, brightPct, contrastPct);
    return true;
  }
  if (normCmd === "picturemorecontrast" || normCmd === "picturelesscontrast") {
    const delta = normCmd === "picturemorecontrast" ? CONTRAST_STEP_PCT : -CONTRAST_STEP_PCT;
    contrastPct = Math.max(MIN_PERCENT_VAL, Math.min(MAX_PERCENT_VAL, contrastPct + delta));
    updateImageFilter(imgEl, brightPct, contrastPct);
    return true;
  }
  return false;
}

export function applyPictureSizeAndRatio(imgEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "resetsizeinpicturetool") {
    imgEl.style.width = "";
    imgEl.style.height = "";
    imgEl.style.maxWidth = "100%";
    imgEl.style.maxHeight = "";
    imgEl.style.transform = "";
    return true;
  }
  if (normCmd === "lockaspectratioinpicturetool") {
    const isLocked = imgEl.dataset.woLockRatio === "1";
    imgEl.dataset.woLockRatio = isLocked ? "0" : "1";
    imgEl.style.objectFit = isLocked ? "fill" : "contain";
    return true;
  }
  return false;
}

const SHAPE_CROP_LIST = [
  "none",
  "circle(50% at 50% 50%)",
  "polygon(50% 0%, 100% 38%, 82% 100%, 18% 100%, 0% 38%)",
  "inset(5% round 12px)"
];

export function applyPictureCropModes(imgEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "pictureshapecrop") {
    const curIdx = Number.parseInt(imgEl.dataset.woCropIdx ?? "0", 10) || 0;
    const nextIdx = (curIdx + 1) % SHAPE_CROP_LIST.length;
    imgEl.dataset.woCropIdx = String(nextIdx);
    imgEl.style.clipPath = SHAPE_CROP_LIST[nextIdx] === "none" ? "" : SHAPE_CROP_LIST[nextIdx];
    return true;
  }
  if (normCmd === "picturescalecrop") {
    const curAspect = imgEl.dataset.woAspectCrop ?? "auto";
    const nextAspect = curAspect === "1/1" ? "4/3" : curAspect === "4/3" ? "16/9" : curAspect === "16/9" ? "auto" : "1/1";
    imgEl.dataset.woAspectCrop = nextAspect;
    imgEl.style.aspectRatio = nextAspect;
    imgEl.style.objectFit = "cover";
    return true;
  }
  return false;
}

export function openImagePreviewModal(imgEl: HTMLImageElement): void {
  const overlay = document.createElement("div");
  overlay.id = "wo-image-preview-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,0.82);display:flex;align-items:center;justify-content:center;z-index:99999;cursor:zoom-out;";
  const previewImg = document.createElement("img");
  previewImg.src = imgEl.src;
  previewImg.alt = imgEl.alt || "preview";
  previewImg.style.cssText = "max-width:90vw;max-height:90vh;border-radius:6px;box-shadow:0 12px 36px rgba(0,0,0,0.45);cursor:default;";
  overlay.appendChild(previewImg);
  const closeModal = (): void => { overlay.remove(); };
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) closeModal(); });
  window.addEventListener("keydown", function escHandler(ev) {
    if (ev.key === "Escape") { closeModal(); window.removeEventListener("keydown", escHandler); }
  });
  document.body.appendChild(overlay);
}

export function triggerReplacePicture(imgEl: HTMLImageElement, onDone: () => void): void {
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.style.display = "none";
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result;
      if (typeof dataUrl === "string") {
        imgEl.src = dataUrl;
        onDone();
      }
    };
    reader.readAsDataURL(file);
    fileInput.remove();
  });
  document.body.appendChild(fileInput);
  fileInput.click();
}

export function applyShapeStylesAndPresets(shapeEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "shapestylesindrawingtooltab") {
    const curStyle = shapeEl.dataset.woPresetStyle ?? "0";
    const nextStyle = curStyle === "1" ? "2" : curStyle === "2" ? "0" : "1";
    shapeEl.dataset.woPresetStyle = nextStyle;
    shapeEl.style.backgroundColor = nextStyle === "1" ? "#2563eb" : nextStyle === "2" ? "#0f172a" : "#f1f5f9";
    shapeEl.style.color = nextStyle === "0" ? "#0f172a" : "#ffffff";
    shapeEl.style.border = nextStyle === "0" ? "1.5px solid #cbd5e1" : "none";
    return true;
  }
  if (normCmd === "shapesgallery" || normCmd === "changeshapesgallery" || normCmd === "editshapesindrawingtoolstab") {
    const curShape = shapeEl.dataset.woGeom ?? "rect";
    const nextShape = curShape === "rect" ? "round" : curShape === "round" ? "pill" : curShape === "pill" ? "circle" : "rect";
    shapeEl.dataset.woGeom = nextShape;
    shapeEl.style.borderRadius = nextShape === "circle" ? "50%" : nextShape === "pill" ? "9999px" : nextShape === "round" ? "12px" : "0px";
    return true;
  }
  if (normCmd === "graphicsnapperfill") {
    shapeEl.style.backgroundColor = "#3b82f6";
    return true;
  }
  if (normCmd === "graphicsnapperlines") {
    shapeEl.style.border = "2px solid #3b82f6";
    return true;
  }
  return false;
}

function findTextBoxesInContainer(pageEl: HTMLElement): HTMLElement[] {
  return Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-shape='1'], [data-wo-textbox='1'], .wo-textbox"));
}

export function applyTextBoxLinkingSystem(pageEl: HTMLElement, curBox: HTMLElement, normCmd: string): boolean {
  if (!curBox.dataset.woTbId) curBox.dataset.woTbId = `tb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const curId = curBox.dataset.woTbId;
  const allBoxes = findTextBoxesInContainer(pageEl);
  if (normCmd === "createtextboxlinkontoolbar" || normCmd === "createtextboxlinkontoolbarlist") {
    const nextAvailable = allBoxes.find((boxEl) => boxEl !== curBox && !boxEl.dataset.woTbPrev);
    if (nextAvailable) {
      if (!nextAvailable.dataset.woTbId) nextAvailable.dataset.woTbId = `tb_${Date.now()}`;
      curBox.dataset.woTbNext = nextAvailable.dataset.woTbId;
      nextAvailable.dataset.woTbPrev = curId;
      showCommandExecutionToast(t("writer.drawingAndExtras.linkedToast"));
    }
    return true;
  }
  if (normCmd === "breakforwardlinkontoolbar") {
    const nextId = curBox.dataset.woTbNext;
    delete curBox.dataset.woTbNext;
    const targetNext = allBoxes.find((boxEl) => boxEl.dataset.woTbId === nextId);
    if (targetNext) delete targetNext.dataset.woTbPrev;
    showCommandExecutionToast(t("writer.drawingAndExtras.linkBrokenToast"));
    return true;
  }
  if (normCmd === "nexttextboxontoolbar" || normCmd === "previoustextboxontoolbar") {
    const targetId = normCmd === "nexttextboxontoolbar" ? curBox.dataset.woTbNext : curBox.dataset.woTbPrev;
    const target = allBoxes.find((boxEl) => boxEl.dataset.woTbId === targetId);
    if (target) target.focus();
    return true;
  }
  return false;
}

export function applyTextBoxLayoutDirection(targetEl: HTMLElement, normCmd: string, payloadValue?: string): boolean {
  if (normCmd === "changetextdirection") {
    const isVertical = targetEl.style.writingMode === "vertical-rl";
    targetEl.style.writingMode = isVertical ? "horizontal-tb" : "vertical-rl";
    return true;
  }
  if (normCmd === "texttool_textalign") {
    const nextAlign = payloadValue || (targetEl.style.textAlign === "center" ? "right" : targetEl.style.textAlign === "right" ? "justify" : targetEl.style.textAlign === "justify" ? "left" : "center");
    targetEl.style.textAlign = nextAlign;
    return true;
  }
  if (normCmd === "fontnameintexttooltab" && payloadValue) {
    targetEl.style.fontFamily = payloadValue;
    return true;
  }
  if (normCmd === "fontgloweffects") {
    targetEl.style.textShadow = targetEl.style.textShadow.includes("rgba(37, 99, 235") ? "" : "0 0 10px rgba(37, 99, 235, 0.75)";
    return true;
  }
  if (normCmd === "fontshadoweffects" || normCmd === "toolfonteffects") {
    targetEl.style.textShadow = targetEl.style.textShadow.includes("rgba(0, 0, 0") ? "" : "2px 2px 4px rgba(0, 0, 0, 0.4)";
    return true;
  }
  return false;
}

export function applyPictureTransform(imgEl: HTMLElement, normCmd: string): boolean {
  let deg = Number.parseInt(imgEl.dataset.woDeg ?? "0", 10) || 0;
  let flipX = imgEl.dataset.woFlipX === "1" ? -1 : 1;
  let flipY = imgEl.dataset.woFlipY === "1" ? -1 : 1;
  let modified = false;

  if (normCmd === "rotateright90" || normCmd === "rotateright") {
    deg = (deg + 90) % 360;
    modified = true;
  } else if (normCmd === "rotateleft90" || normCmd === "rotateleft") {
    deg = (deg - 90 + 360) % 360;
    modified = true;
  } else if (normCmd === "fliphorizontal") {
    flipX = flipX === 1 ? -1 : 1;
    modified = true;
  } else if (normCmd === "flipvertical") {
    flipY = flipY === 1 ? -1 : 1;
    modified = true;
  }

  if (modified) {
    imgEl.dataset.woDeg = String(deg);
    imgEl.dataset.woFlipX = flipX === -1 ? "1" : "0";
    imgEl.dataset.woFlipY = flipY === -1 ? "1" : "0";
    const transforms: string[] = [];
    if (deg !== 0) transforms.push(`rotate(${deg}deg)`);
    if (flipX !== 1 || flipY !== 1) transforms.push(`scale(${flipX}, ${flipY})`);
    imgEl.style.transform = transforms.join(" ");
    return true;
  }
  return false;
}

const PICTURE_PRESET_STYLES: ReadonlyArray<string> = [
  "",
  "border:4px solid #ffffff;box-shadow:0 4px 12px rgba(0,0,0,0.15);",
  "border-radius:50%;box-shadow:0 8px 24px rgba(0,0,0,0.2);",
  "border-radius:12px;box-shadow:0 10px 25px -5px rgba(0,0,0,0.2);",
  "border:6px solid #1e293b;padding:2px;",
  "transform:perspective(600px) rotateY(-12deg);box-shadow:-8px 8px 16px rgba(0,0,0,0.25);"
];

export function applyPictureQuickStyle(imgEl: HTMLElement, normCmdOrIdx: string | number): boolean {
  let styleIdx = typeof normCmdOrIdx === "number" ? normCmdOrIdx : -1;
  if (styleIdx < 0) {
    const curIdx = Number.parseInt(imgEl.dataset.woPicStyleIdx ?? "0", 10) || 0;
    styleIdx = (curIdx + 1) % PICTURE_PRESET_STYLES.length;
  }
  imgEl.dataset.woPicStyleIdx = String(styleIdx);
  const styleCss = PICTURE_PRESET_STYLES[styleIdx] ?? "";
  imgEl.style.cssText = `${imgEl.style.cssText};${styleCss}`;
  return true;
}

export function makeColorTransparentOnCanvas(
  imgEl: HTMLImageElement,
  targetR: number,
  targetG: number,
  targetB: number,
  tolerance = 15
): string {
  const w = Math.max(16, imgEl.naturalWidth || imgEl.width || 100);
  const h = Math.max(16, imgEl.naturalHeight || imgEl.height || 100);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return imgEl.src;
  ctx.drawImage(imgEl, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (
      Math.abs(r - targetR) <= tolerance &&
      Math.abs(g - targetG) <= tolerance &&
      Math.abs(b - targetB) <= tolerance
    ) {
      data[i + 3] = 0;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  const resultUrl = canvas.toDataURL("image/png");
  imgEl.src = resultUrl;
  imgEl.dataset.woTransparentSet = "1";
  return resultUrl;
}

export function applyShapeVisualEffects(shapeEl: HTMLElement, normCmd: string): boolean {
  if (normCmd === "shadoweffects" || normCmd === "shapes_shadow") {
    const hasShadow = shapeEl.dataset.woShadow === "1";
    shapeEl.dataset.woShadow = hasShadow ? "0" : "1";
    shapeEl.style.boxShadow = hasShadow ? "" : "4px 6px 12px rgba(0,0,0,0.35)";
    return true;
  }
  if (normCmd === "gloweffects" || normCmd === "shapes_glow") {
    const hasGlow = shapeEl.dataset.woGlow === "1";
    shapeEl.dataset.woGlow = hasGlow ? "0" : "1";
    shapeEl.style.boxShadow = hasGlow ? "" : "0 0 16px rgba(59,130,246,0.85)";
    return true;
  }
  if (normCmd === "3drotationeffects" || normCmd === "shapes_3d") {
    const has3D = shapeEl.dataset.wo3D === "1";
    shapeEl.dataset.wo3D = has3D ? "0" : "1";
    shapeEl.style.transform = has3D ? "" : "perspective(500px) rotateX(15deg) rotateY(-20deg)";
    return true;
  }
  if (normCmd === "reflectioneffects" || normCmd === "shapes_reflection") {
    const hasRef = shapeEl.dataset.woReflect === "1";
    shapeEl.dataset.woReflect = hasRef ? "0" : "1";
    shapeEl.style.filter = hasRef ? "" : "drop-shadow(0 15px 10px rgba(0,0,0,0.25))";
    return true;
  }
  return false;
}
