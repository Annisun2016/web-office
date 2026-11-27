/**
 * 「填充效果」4 页签对话框（FillEffectsDlg）：
 * 渐变（单/双色与方向）、纹理（内置质感预设）、图案（双色 SVG 网格）、图片（本地上传 DataURL），
 * 输出完整 CSS background 字符串作用于页面背景。
 */

import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";

type FillTabKind = "gradient" | "texture" | "pattern" | "picture";

interface FillEffectsState {
  tab: FillTabKind;
  colorStart: string;
  colorEnd: string;
  direction: string;
  textureCss: string;
  patternCss: string;
  pictureDataUrl: string;
}

const TEXTURE_PRESETS: ReadonlyArray<{ id: string; labelKey: string; css: string }> = [
  { id: "linen", labelKey: "writer.fillEffectsDlg.texLinen", css: "repeating-linear-gradient(45deg, #f8fafc 0 6px, #f1f5f9 6px 12px)" },
  { id: "parchment", labelKey: "writer.fillEffectsDlg.texParchment", css: "linear-gradient(180deg, #fefce8 0%, #fef9c3 100%)" },
  { id: "marble", labelKey: "writer.fillEffectsDlg.texMarble", css: "radial-gradient(circle at 20% 30%, #f1f5f9, #e2e8f0)" },
  { id: "mint", labelKey: "writer.fillEffectsDlg.texMint", css: "linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)" }
];

function buildPatternCss(fg: string, bg: string, kind: "dots" | "grid" | "stripe"): string {
  const safeFg = encodeURIComponent(fg);
  const safeBg = encodeURIComponent(bg);
  if (kind === "dots") {
    return `url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12'><rect width='12' height='12' fill='${safeBg}'/><circle cx='6' cy='6' r='2' fill='${safeFg}'/></svg>") repeat`;
  }
  if (kind === "stripe") {
    return `repeating-linear-gradient(45deg, ${bg} 0 8px, ${fg}26 8px 12px)`;
  }
  return `linear-gradient(${fg}26 1px, transparent 1px) 0 0 / 16px 16px, linear-gradient(90deg, ${fg}26 1px, ${bg} 1px) 0 0 / 16px 16px`;
}

function resolveFillCssOutput(state: FillEffectsState): string {
  if (state.tab === "gradient") return `linear-gradient(${state.direction}, ${state.colorStart}, ${state.colorEnd})`;
  if (state.tab === "texture") return state.textureCss;
  if (state.tab === "pattern") return state.patternCss;
  return state.pictureDataUrl ? `url("${state.pictureDataUrl}") center / cover no-repeat` : "#ffffff";
}

function buildGradientTab(state: FillEffectsState, onRefresh: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tabGradient";
  panel.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  const c1 = Object.assign(document.createElement("input"), { type: "color", value: state.colorStart });
  const c2 = Object.assign(document.createElement("input"), { type: "color", value: state.colorEnd });
  c1.dataset.objectName = "gradColorStart";
  c2.dataset.objectName = "gradColorEnd";
  const dirSel = document.createElement("select");
  dirSel.dataset.objectName = "gradDirection";
  for (const [val, key] of [["180deg", "dirDown"], ["90deg", "dirRight"], ["135deg", "dirDiagonal"]] as const) {
    dirSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: t(`writer.fillEffectsDlg.${key}`) }));
  }
  c1.addEventListener("input", () => { state.colorStart = c1.value; onRefresh(); });
  c2.addEventListener("input", () => { state.colorEnd = c2.value; onRefresh(); });
  dirSel.addEventListener("change", () => { state.direction = dirSel.value; onRefresh(); });
  panel.append(
    buildRow(t("writer.fillEffectsDlg.color1Label"), c1),
    buildRow(t("writer.fillEffectsDlg.color2Label"), c2),
    buildRow(t("writer.fillEffectsDlg.directionLabel"), dirSel)
  );
  return panel;
}

function buildTextureTab(state: FillEffectsState, onRefresh: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tabTexture";
  panel.style.cssText = "display:none;grid-template-columns:repeat(2,1fr);gap:8px;";
  for (const tex of TEXTURE_PRESETS) {
    const btn = Object.assign(document.createElement("button"), { type: "button", textContent: t(tex.labelKey) });
    btn.style.cssText = `height:44px;border:1px solid #cbd5e1;border-radius:4px;cursor:pointer;background:${tex.css};font-size:12px;`;
    btn.addEventListener("click", () => { state.textureCss = tex.css; onRefresh(); });
    panel.appendChild(btn);
  }
  return panel;
}

function buildPatternTab(state: FillEffectsState, onRefresh: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tabPattern";
  panel.style.cssText = "display:none;flex-direction:column;gap:8px;";
  const fg = Object.assign(document.createElement("input"), { type: "color", value: "#94a3b8" });
  const bg = Object.assign(document.createElement("input"), { type: "color", value: "#ffffff" });
  const kindSel = document.createElement("select");
  for (const [val, key] of [["dots", "patDots"], ["grid", "patGrid"], ["stripe", "patStripe"]] as const) {
    kindSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: t(`writer.fillEffectsDlg.${key}`) }));
  }
  const update = (): void => {
    state.patternCss = buildPatternCss(fg.value, bg.value, kindSel.value as "dots" | "grid" | "stripe");
    onRefresh();
  };
  fg.addEventListener("input", update);
  bg.addEventListener("input", update);
  kindSel.addEventListener("change", update);
  panel.append(
    buildRow(t("writer.fillEffectsDlg.fgColorLabel"), fg),
    buildRow(t("writer.fillEffectsDlg.bgColorLabel"), bg),
    buildRow(t("writer.fillEffectsDlg.patternTypeLabel"), kindSel)
  );
  return panel;
}

function buildPictureTab(state: FillEffectsState, onRefresh: () => void): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.objectName = "tabPicture";
  panel.style.cssText = "display:none;flex-direction:column;gap:8px;";
  const pickBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: t("writer.fillEffectsDlg.choosePictureBtn")
  });
  pickBtn.dataset.objectName = "btnPickBgPic";
  pickBtn.addEventListener("click", () => {
    const fileInput = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") { state.pictureDataUrl = reader.result; onRefresh(); }
      };
      reader.readAsDataURL(file);
    });
    fileInput.click();
  });
  panel.appendChild(pickBtn);
  return panel;
}

function buildRow(labelText: string, ctrl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrl);
  return row;
}

function buildFillEffectsBody(state: FillEffectsState): HTMLElement {
  const preview = document.createElement("div");
  preview.dataset.objectName = "fillEffectsPreview";
  preview.style.cssText = "height:56px;border:1px solid #cbd5e1;border-radius:4px;margin-top:8px;";
  const refresh = (): void => { preview.style.background = resolveFillCssOutput(state); };
  const panels = new Map<FillTabKind, HTMLElement>([
    ["gradient", buildGradientTab(state, refresh)],
    ["texture", buildTextureTab(state, refresh)],
    ["pattern", buildPatternTab(state, refresh)],
    ["picture", buildPictureTab(state, refresh)]
  ]);
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;gap:6px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:8px;";
  const activate = (kind: FillTabKind): void => {
    state.tab = kind;
    for (const [panelKind, panelEl] of panels) {
      panelEl.style.display = panelKind === kind ? (panelKind === "texture" ? "grid" : "flex") : "none";
    }
    refresh();
  };
  for (const kind of ["gradient", "texture", "pattern", "picture"] as const) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t(`writer.fillEffectsDlg.tab_${kind}`) });
    btn.dataset.objectName = `tabBtn_${kind}`;
    btn.addEventListener("click", () => activate(kind));
    strip.appendChild(btn);
  }
  activate("gradient");
  const body = document.createElement("div");
  body.dataset.objectName = "FillEffectsDlg";
  body.append(strip, ...panels.values(), preview);
  return body;
}

/** 打开对照原版的「填充效果」4 页签对话框，确认返回可应用于页面背景的 CSS `background`。 */
export function openWriterFillEffectsDialog(onApplyBackgroundCss: (bgCss: string) => void): void {
  const state: FillEffectsState = {
    tab: "gradient",
    colorStart: "#ffffff",
    colorEnd: "#e0f2fe",
    direction: "180deg",
    textureCss: TEXTURE_PRESETS[0].css,
    patternCss: buildPatternCss("#94a3b8", "#ffffff", "dots"),
    pictureDataUrl: ""
  };
  openWriterFormDialog({
    title: t("writer.fillEffectsDlg.title"),
    dialogId: "wo-fill-effects-dialog",
    body: buildFillEffectsBody(state),
    widthPx: 380,
    onConfirm: () => {
      onApplyBackgroundCss(resolveFillCssOutput(state));
      return true;
    }
  });
}
