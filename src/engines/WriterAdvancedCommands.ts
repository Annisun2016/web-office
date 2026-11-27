import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { isEnglishLocale, t } from "../i18n";
import { toggleBorderlessTableGridlines } from "./WriterViewModesEngine";
import {
  openInsertFieldDialog,
  refreshAllFieldsInPage,
  toggleAllFieldsCodeDisplay
} from "./WriterAutoCorrectAndFields";
import { applyParagraphAndTableBorders } from "./WriterParagraphBorders";
import { applyWriterTrackedEdit } from "./WriterReviewAndOutlineEngine";
import {
  insertHtmlAtActiveCaret,
  mutateSelectedBlocksCss,
  restoreWriterSelection,
  toggleInlineStyleInSelection
} from "./WriterSelectionEngine";

let memoryClipboardHtml = "";
let memoryClipboardText = "";
let currentZoomPercent = 100;
let isDocumentReadOnly = false;

const ZOOM_STEP_PERCENT = 25;
const ZOOM_MAX_PERCENT = 150;
const ZOOM_MIN_RESET_PERCENT = 75;

export function setSharedWriterClipboard(html: string, text: string): void {
  memoryClipboardHtml = html;
  memoryClipboardText = text;
}

export function getSharedWriterClipboard(): { html: string; text: string } {
  return { html: memoryClipboardHtml, text: memoryClipboardText };
}

function executeWriterCopyOrCut(
  pageEl: HTMLElement,
  isCutAction: boolean,
  onContentMutated: () => void = () => {}
): void {
  const activeRange = restoreWriterSelection(pageEl);
  if (activeRange.collapsed) {
    showCommandExecutionToast(t("writer.advanced.selectBeforeCopyCut"));
    return;
  }
  const cloneContainer = document.createElement("div");
  cloneContainer.appendChild(activeRange.cloneContents());
  memoryClipboardHtml = cloneContainer.innerHTML;
  memoryClipboardText = activeRange.toString();
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(memoryClipboardText).catch((clipErr: unknown) => {
      console.warn(t("writer.advanced.clipboardWriteWarn", { detail: String(clipErr) }));
    });
  }
  if (isCutAction) {
    if (!applyWriterTrackedEdit(pageEl, "deleteContentBackward", null, onContentMutated)) {
      activeRange.deleteContents();
    }
    showCommandExecutionToast(t("writer.advanced.cutCharsToast", { count: memoryClipboardText.length }));
  } else {
    showCommandExecutionToast(t("writer.advanced.copiedCharsToast", { count: memoryClipboardText.length }));
  }
}

export function handleWriterCutCopyPaste(
  pageEl: HTMLElement,
  normCmd: string,
  onContentMutated: () => void = () => {}
): boolean {
  if (normCmd === "copy" || normCmd === "cut") {
    executeWriterCopyOrCut(pageEl, normCmd === "cut", onContentMutated);
    return true;
  }
  if (!normCmd.includes("paste")) return false;
  if (normCmd.includes("pastespecial") || normCmd === "m_defaultpaste") {
    openPasteSpecialModal(pageEl, onContentMutated);
    return true;
  }
  const isPlainTextOnly = normCmd.includes("pastetext") || normCmd.includes("matchingformat");
  if (memoryClipboardText || memoryClipboardHtml) {
    const htmlFragment = isPlainTextOnly
      ? memoryClipboardText.replace(/</g, "&lt;").replace(/\n/g, "<br/>")
      : memoryClipboardHtml || memoryClipboardText;
    insertHtmlAtActiveCaret(pageEl, htmlFragment);
    return true;
  }
  if (navigator.clipboard?.readText) {
    void navigator.clipboard.readText().then(
      (systemText) => {
        if (systemText) {
          insertHtmlAtActiveCaret(pageEl, systemText.replace(/</g, "&lt;").replace(/\n/g, "<br/>"));
          onContentMutated();
        }
      },
      (readErr: unknown) => {
        showCommandExecutionToast(t("writer.advanced.clipboardReadRestricted", { detail: String(readErr) }));
      }
    );
  }
  return true;
}

function openPasteSpecialModal(pageEl: HTMLElement, onContentMutated: () => void): void {
  const formEl = document.createElement("div");
  formEl.innerHTML = `<label style="display:flex;flex-direction:column;gap:6px;font-size:12px;"><span>${t("writer.advanced.pasteSpecialFormatLabel")}</span><select id="wo-paste-mode" class="writer-find-input"><option value="html">${t("writer.advanced.pasteSpecialHtmlOpt")}</option><option value="text">${t("writer.advanced.pasteSpecialTextOpt")}</option></select></label>`;
  openInteractiveFormModal(t("writer.advanced.pasteSpecialTitle"), formEl, () => {
    const mode = (formEl.querySelector("#wo-paste-mode") as HTMLSelectElement).value;
    if (memoryClipboardText || memoryClipboardHtml) {
      const content = mode === "text" ? memoryClipboardText.replace(/</g, "&lt;").replace(/\n/g, "<br/>") : memoryClipboardHtml || memoryClipboardText;
      insertHtmlAtActiveCaret(pageEl, content);
      onContentMutated();
      return;
    }
    if (navigator.clipboard?.readText) {
      void navigator.clipboard.readText().then(
        (txt) => {
          if (txt) {
            insertHtmlAtActiveCaret(pageEl, txt.replace(/</g, "&lt;").replace(/\n/g, "<br/>"));
            onContentMutated();
          }
        },
        (err: unknown) => console.warn(String(err))
      );
    }
  });
}

const SIMP_CHARS =
  "国发会业动经进开公产现实际体机东车门书长见观风龙鸟马鱼云电车红绿蓝黄师专传伟优伤价伦体余佣侣侦侧侨侮侯侵便促俄俊俗保信俩俭修俯俱俸俺俾倮俶值倾假偈偌偎偏偕做停健偬偶偷偻偾偿傀傅傈傍傣傥傧储傩儿兑兖党兰关兴兹养兽冁内冈册再冒冕冗写军农冠冢冤冥冬冯冰冲决况冶冷冻冼冽净凄准凇凉凋凌减凑凛凝几凡凤凫凭凯凰凳凶凸凹出击函凿刀刁刃分切刈刊刍刎刑划刖列则刚创初删判刨利别刭刮到制刷券刹刺刻刽刿剀剁剂剃削剌前剐剑剔剖刚剥剧劝办功加务劣动助努劫劬劭励劲劳劾势勃勇勉勋勒动勘务胜劳募勠勤";
const TRAD_CHARS =
  "國發會業動經進開公產現實際體機東車門書長見觀風龍鳥馬魚雲電車紅綠藍黃師專傳偉優傷價倫體餘傭侶偵側僑侮侯侵便促俄俊俗保信倆儉修俯俱俸俺俾倮俶值傾假偈偌偎偏偕做停健偬偶偷僂偾償傀傅傈傍傣儻儐儲儺兒兌兗黨蘭關興茲養獸囅內岡冊再冒冕冗寫軍農冠冢冤冥冬馮冰沖決況冶冷凍冼冽淨淒准凇涼凋凌減湊凜凝幾凡鳳鳧憑凱凰凳凶凸凹出擊函鑿刀刁刃分切刈刊芻刎刑劃刖列則剛創初刪判刨利別剄刮到制刷券剎刺刻劊劌剴剁劑剃削剌前剮劍剔剖剛剝劇勸辦功加務劣動助努劫劬劭勵勁勞劾勢勃勇勉勳勒動勘務勝勞募勠勤";

const SYMBOL_PALETTE = [
  "©", "®", "™", "¥", "€", "£", "§", "¶", "•", "℃", "‰", "±",
  "×", "÷", "≈", "≠", "≤", "≥", "∞", "∑", "∏", "√", "∫", "∆",
  "α", "β", "γ", "π", "Ω", "①", "②", "③", "④", "⑤", "★", "✓"
];

const FORMULA_TEMPLATES: ReadonlyArray<{ labelKey: string; html: string }> = [
  { labelKey: "writer.advanced.formulaQuadratic", html: "<i>x</i> = ( −<i>b</i> ± √(<i>b</i>² − 4<i>ac</i>) ) / 2<i>a</i>" },
  { labelKey: "writer.advanced.formulaGaussian", html: "∫<sub>−∞</sub><sup>+∞</sup> <i>e</i><sup>−<i>x</i>²</sup> d<i>x</i> = √π" },
  { labelKey: "writer.advanced.formulaEuler", html: "<i>e</i><sup><i>i</i>π</sup> + 1 = 0" },
  { labelKey: "writer.advanced.formulaTaylor", html: "<i>f</i>(<i>x</i>) = ∑<sub><i>n</i>=0</sub><sup>∞</sup> [<i>f</i><sup>(<i>n</i>)</sup>(<i>a</i>) / <i>n</i>!] (<i>x</i> − <i>a</i>)<sup><i>n</i></sup>" },
  { labelKey: "writer.advanced.formulaMassEnergy", html: "<i>E</i> = <i>mc</i>²" }
];

function openInteractiveFormModal(
  modalTitle: string,
  bodyEl: HTMLElement,
  onConfirm: () => void
): () => void {
  document.getElementById("wo-native-modal")?.remove();
  const backdropEl = document.createElement("div");
  backdropEl.id = "wo-native-modal";
  backdropEl.className = "wo-modal-backdrop";

  const dialogEl = document.createElement("div");
  dialogEl.className = "wo-modal-dialog";
  const headerEl = document.createElement("div");
  headerEl.className = "wo-modal-header";
  headerEl.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--shell-bg, #f8fafc);border-bottom:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);";
  const titleStrong = document.createElement("strong");
  titleStrong.style.fontSize = "13px";
  titleStrong.textContent = modalTitle;
  headerEl.appendChild(titleStrong);

  const footerEl = document.createElement("div");
  footerEl.className = "wo-modal-footer";
  footerEl.style.cssText =
    "display:flex;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid var(--border-color, #cbd5e1);";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "shell-action-pill";
  cancelBtn.textContent = t("writer.common.cancel");
  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "ribbon-file-menu-btn";
  confirmBtn.textContent = t("writer.common.ok");

  const closeModal = (): void => backdropEl.remove();
  cancelBtn.addEventListener("click", closeModal);
  confirmBtn.addEventListener("click", () => { onConfirm(); closeModal(); });
  backdropEl.addEventListener("click", (ev) => { if (ev.target === backdropEl) closeModal(); });

  bodyEl.classList.add("wo-modal-body");
  bodyEl.style.padding = "14px 16px";
  bodyEl.style.color = "var(--text-primary, #1e293b)";
  footerEl.append(cancelBtn, confirmBtn);
  dialogEl.append(headerEl, bodyEl, footerEl);
  backdropEl.appendChild(dialogEl);
  document.body.appendChild(backdropEl);
  return closeModal;
}

function toggleCharDecorationCommand(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd.includes("charactershading")) {
    toggleInlineStyleInSelection(
      pageEl,
      { "background-color": "#d9d9d9" },
      ["background-color"],
      (el) => el.dataset.woCharShading === "1" || Boolean(el.closest("[data-wo-char-shading='1']")),
      { woCharShading: "1" }
    );
    return true;
  }
  if (normCmd.includes("characterborder")) {
    toggleInlineStyleInSelection(
      pageEl,
      { border: "1px solid #1f2329", padding: "1px 4px" },
      ["border", "padding"],
      (el) => Boolean(el.style.border && el.style.border !== "none" && !el.style.borderRadius)
    );
    return true;
  }
  return false;
}

export function applyChineseTypographyExtras(pageEl: HTMLElement, normCmd: string): boolean {
  if (toggleCharDecorationCommand(pageEl, normCmd)) return true;
  if (normCmd.includes("emphasismark")) {
    toggleInlineStyleInSelection(
      pageEl,
      { "-webkit-text-emphasis-style": "filled dot", "text-emphasis-style": "filled dot", "text-emphasis-position": "under right" },
      ["text-emphasis", "-webkit-text-emphasis", "text-emphasis-style", "-webkit-text-emphasis-style", "text-emphasis-position"],
      (el) => el.dataset.woEmphasis === "1" || Boolean(el.closest("[data-wo-emphasis='1']")) || el.style.getPropertyValue("text-emphasis-style").includes("dot"),
      { woEmphasis: "1" }
    );
    return true;
  }
  return false;
}

function openPaperFormattingDialog(pageEl: HTMLElement): void {
  const isEn = isEnglishLocale();
  const fontOpts = isEn
    ? `<option value="SimSun">SimSun</option><option value="FangSong">FangSong</option>`
    : `<option value="宋体">宋体</option><option value="仿宋">仿宋</option>`;
  const lhOpts = isEn
    ? `<option value="1.5">1.5x</option><option value="1.75">1.75x</option>`
    : `<option value="1.5">1.5 倍</option><option value="1.75">1.75 倍</option>`;
  const formEl = document.createElement("div");
  formEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
    <label style="display:flex;justify-content:space-between;align-items:center;"><span>${t("writer.advanced.paperBodyFontLabel")}</span><select id="wo-paper-font" class="writer-find-input">${fontOpts}</select></label>
    <label style="display:flex;justify-content:space-between;align-items:center;"><span>${t("writer.advanced.paperLineHeightLabel")}</span><select id="wo-paper-lh" class="writer-find-input">${lhOpts}</select></label>
  </div>`;
  openInteractiveFormModal(t("writer.advanced.paperFormatTitle"), formEl, () => {
    const fontName = (formEl.querySelector("#wo-paper-font") as HTMLSelectElement).value;
    const lhVal = (formEl.querySelector("#wo-paper-lh") as HTMLSelectElement).value;
    pageEl.querySelectorAll<HTMLElement>("p").forEach((paraEl) => {
      paraEl.style.fontFamily = `"${fontName}", serif`;
      paraEl.style.textIndent = "2em";
      paraEl.style.lineHeight = lhVal;
    });
    showCommandExecutionToast(t("writer.advanced.paperFormattedToast"));
  });
}

export function applyParagraphAdvancedActions(
  pageEl: HTMLElement,
  normCmd: string,
  payloadValue?: string
): boolean {
  if (normCmd.includes("ltrtextdirection") || normCmd.includes("rtltextdirection")) {
    const textDir = normCmd.includes("rtl") ? "rtl" : "ltr";
    mutateSelectedBlocksCss(pageEl, (blockEl) => { blockEl.style.direction = textDir; });
    return true;
  }
  if (normCmd.includes("showhide") || normCmd.includes("formattingmarks")) {
    const isNowOn = !pageEl.classList.contains("wo-show-formatting-marks");
    pageEl.classList.toggle("wo-show-formatting-marks", isNowOn);
    pageEl.classList.toggle("show-formatting-marks", isNowOn);
    return true;
  }
  if (
    normCmd.startsWith("borderstyle_") ||
    normCmd.startsWith("borderwidth_") ||
    (normCmd.includes("border") && !normCmd.includes("pageborder") && !normCmd.includes("characterborder"))
  ) {
    return applyParagraphAndTableBorders(pageEl, normCmd, payloadValue);
  }
  if (normCmd === "typesetseparateentrypaper") {
    openPaperFormattingDialog(pageEl);
    return true;
  }
  if (normCmd.includes("typeset") || normCmd.includes("wordtools") || normCmd.includes("paratidy")) {
    pageEl.querySelectorAll<HTMLElement>("p").forEach((paraEl) => {
      paraEl.style.textIndent = "2em";
      paraEl.style.lineHeight = "1.75";
      paraEl.style.margin = "8px 0";
    });
    showCommandExecutionToast(t("writer.advanced.smartTypesetToast"));
    return true;
  }
  return false;
}

function escapeSafeAttr(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function sanitizeHyperlinkUrl(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return "#";
  return trimmed || "https://";
}

function openHyperlinkInsertModal(pageEl: HTMLElement): void {
  const activeRange = restoreWriterSelection(pageEl);
  const selectedStr = activeRange.toString().trim();
  const modalBody = document.createElement("div");
  const sampleVal = escapeSafeAttr(selectedStr || t("writer.advanced.hyperlinkDefaultSample"));
  modalBody.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <label style="font-size:12px;">${t("writer.advanced.hyperlinkTextLabel")}<input id="wo-link-text" class="writer-find-input" style="width:100%;margin-top:4px;" value="${sampleVal}" /></label>
      <label style="font-size:12px;">${t("writer.advanced.hyperlinkUrlLabel")}<input id="wo-link-url" class="writer-find-input" style="width:100%;margin-top:4px;" value="https://example.com" /></label>
    </div>
  `;
  openInteractiveFormModal(t("writer.advanced.hyperlinkTitle"), modalBody, () => {
    const rawLabel =
      (modalBody.querySelector("#wo-link-text") as HTMLInputElement).value.trim() ||
      t("writer.advanced.hyperlinkFallbackText");
    const safeLabel = escapeSafeAttr(rawLabel);
    const safeHref = escapeSafeAttr(sanitizeHyperlinkUrl((modalBody.querySelector("#wo-link-url") as HTMLInputElement).value));
    insertHtmlAtActiveCaret(
      pageEl,
      `<a href="${safeHref}" title="${safeHref}" target="_blank" rel="noopener noreferrer" style="color:#3662ec;text-decoration:underline;">${safeLabel}</a>`
    );
    pageEl.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function openSymbolAndEquationModal(pageEl: HTMLElement, isEquationFirst: boolean): void {
  const modalBody = document.createElement("div");
  const symbolGrid = document.createElement("div");
  symbolGrid.style.cssText = "display:grid;grid-template-columns:repeat(9,1fr);gap:4px;margin-bottom:12px;";

  let closeModal = (): void => {};
  for (const symbolChar of SYMBOL_PALETTE) {
    const symBtn = document.createElement("button");
    symBtn.type = "button";
    symBtn.className = "shell-action-pill";
    symBtn.style.padding = "6px 0";
    symBtn.textContent = symbolChar;
    symBtn.addEventListener("click", () => { insertHtmlAtActiveCaret(pageEl, symbolChar); closeModal(); });
    symbolGrid.appendChild(symBtn);
  }

  const equationList = document.createElement("div");
  equationList.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  for (const formulaTpl of FORMULA_TEMPLATES) {
    const eqRow = document.createElement("button");
    eqRow.type = "button";
    eqRow.className = "wo-popup-item";
    eqRow.style.border = "1px solid var(--border-color, #cbd5e1)";
    const colon = isEnglishLocale() ? ": " : "：";
    eqRow.innerHTML = `<span><strong>${t(formulaTpl.labelKey)}${colon}</strong>${formulaTpl.html}</span>`;
    eqRow.addEventListener("click", () => {
      insertHtmlAtActiveCaret(
        pageEl,
        `<span data-wo-equation="1" style="font-family:'Times New Roman',serif;padding:2px 6px;background:#f8fafc;border-radius:4px;">${formulaTpl.html}</span>`
      );
      closeModal();
    });
    equationList.appendChild(eqRow);
  }

  modalBody.append(isEquationFirst ? equationList : symbolGrid, isEquationFirst ? symbolGrid : equationList);
  const dialogTitle = isEquationFirst
    ? t("writer.advanced.insertMathAndSymbolTitle")
    : t("writer.advanced.insertSpecialSymbolTitle");
  closeModal = openInteractiveFormModal(dialogTitle, modalBody, () => { });
}

function escapeHtmlEntities(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function insertMediaIntoWriter(pageEl: HTMLElement, isAudioOnly: boolean): void {
  const filePicker = document.createElement("input");
  filePicker.type = "file";
  filePicker.accept = isAudioOnly ? "audio/*" : "video/*";
  filePicker.addEventListener("change", () => {
    if (!pageEl.isConnected) return;
    const chosenFile = filePicker.files?.[0];
    if (!chosenFile) return;
    const objectUrl = URL.createObjectURL(chosenFile);
    const mediaHtml = isAudioOnly
      ? `<div style="margin:10px 0;"><audio controls src="${objectUrl}"></audio></div>`
      : `<div style="margin:10px 0;"><video controls src="${objectUrl}" style="max-width:90%;border-radius:6px;"></video></div>`;
    insertHtmlAtActiveCaret(pageEl, mediaHtml);
  });
  filePicker.click();
}

export function applyDropCapToFirstParagraph(pageEl: HTMLElement): boolean {
  const activeRange = restoreWriterSelection(pageEl);
  const startEl = activeRange.startContainer.nodeType === Node.ELEMENT_NODE
    ? (activeRange.startContainer as HTMLElement)
    : activeRange.startContainer.parentElement;
  const paraEl = startEl?.closest<HTMLElement>("p") ?? pageEl.querySelector("p");
  if (!paraEl) return false;
  const plainText = paraEl.innerText || paraEl.textContent || "";
  if (plainText.trim().length === 0) return false;
  const chars = Array.from(plainText);
  const firstChar = escapeHtmlEntities(chars[0] ?? "");
  const restText = escapeHtmlEntities(chars.slice(1).join(""));
  paraEl.innerHTML = `<span style="float:left;font-size:3.1em;line-height:0.88;padding:2px 8px 0 0;font-weight:700;color:#3662ec;">${firstChar}</span>${restText}`;
  return true;
}

function applyInsertPartsAndEnvelope(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd.includes("insertfield") || normCmd.includes("quickparts")) {
    openInsertFieldDialog(pageEl, 1);
    return true;
  }
  if (normCmd === "updatefields" || normCmd === "updatefield") {
    const count = refreshAllFieldsInPage(pageEl, 1);
    showCommandExecutionToast(t("writer.deepFeatures.fieldsRefreshedToast", { count }));
    return true;
  }
  if (normCmd === "togglefieldcodes") {
    const res = toggleAllFieldsCodeDisplay(pageEl, 1);
    showCommandExecutionToast(
      t(res.isShowingCode ? "writer.deepFeatures.fieldsToggledCodeToast" : "writer.deepFeatures.fieldsToggledResultToast", { count: res.count })
    );
    return true;
  }
  if (normCmd.includes("datetime")) {
    const localeTag = isEnglishLocale() ? "en-US" : "zh-CN";
    insertHtmlAtActiveCaret(pageEl, `<span data-wo-field-code="DATE">${new Date().toLocaleString(localeTag)}</span>`);
    return true;
  }
  if (normCmd.includes("caption")) {
    const curCount = pageEl.querySelectorAll("[data-wo-caption='1']").length + 1;
    const capText = t("writer.advanced.captionTemplate", { index: curCount });
    insertHtmlAtActiveCaret(pageEl, `<p data-wo-caption="1" style="text-align:center;font-size:10pt;color:#475569;margin:4px 0 12px;">${capText}</p>`);
    return true;
  }
  if (normCmd.includes("envelope")) {
    const recipient = t("writer.advanced.envelopeRecipient");
    const sender = t("writer.advanced.envelopeSender");
    insertHtmlAtActiveCaret(
      pageEl,
      `<div style="border:1.5px solid #64748b;padding:16px 20px;margin:14px 0;border-radius:4px;"><div style="letter-spacing:6px;font-weight:700;color:#dc2626;margin-bottom:10px;">□□□□□□</div><p style="text-align:center;font-size:14pt;margin:12px 0;"><strong>${recipient}</strong></p><div style="text-align:right;font-size:10pt;color:#475569;">${sender}</div></div>`
    );
    return true;
  }
  return false;
}

export function applyInsertRichModalCommands(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd.includes("hyperlink")) {
    openHyperlinkInsertModal(pageEl);
    return true;
  }
  if (normCmd.includes("equation") || normCmd.includes("symbol")) {
    openSymbolAndEquationModal(pageEl, normCmd.includes("equation"));
    return true;
  }
  if (normCmd.includes("dropcap")) {
    applyDropCapToFirstParagraph(pageEl);
    return true;
  }
  if (normCmd.includes("smartart") || normCmd.includes("flow") || normCmd.includes("mind")) {
    const diagramHeading = t("writer.advanced.embeddedDiagramHeading");
    const step1 = t("writer.advanced.diagramStep1");
    const step2 = t("writer.advanced.diagramStep2");
    const step3 = t("writer.advanced.diagramStep3");
    insertHtmlAtActiveCaret(
      pageEl,
      `<div style="margin:14px 0;padding:14px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;"><div style="font-weight:700;color:#1e40af;margin-bottom:8px;">${diagramHeading}</div><svg width="100%" height="110" viewBox="0 0 420 110"><rect x="20" y="30" width="95" height="50" rx="6" fill="#dbeafe" stroke="#3662ec" stroke-width="2"/><text x="67" y="60" text-anchor="middle" font-size="12" fill="#1e3a8a">${step1}</text><line x1="115" y1="55" x2="158" y2="55" stroke="#3662ec" stroke-width="2"/><rect x="160" y="30" width="95" height="50" rx="6" fill="#dcfce7" stroke="#189e59" stroke-width="2"/><text x="207" y="60" text-anchor="middle" font-size="12" fill="#14532d">${step2}</text><line x1="255" y1="55" x2="298" y2="55" stroke="#189e59" stroke-width="2"/><rect x="300" y="30" width="95" height="50" rx="6" fill="#ffedd5" stroke="#ec5b2b" stroke-width="2"/><text x="347" y="60" text-anchor="middle" font-size="12" fill="#7c2d12">${step3}</text></svg></div>`
    );
    return true;
  }
  if (normCmd.includes("sound") || normCmd.includes("movie") || normCmd.includes("video")) {
    insertMediaIntoWriter(pageEl, normCmd.includes("sound"));
    return true;
  }
  return applyInsertPartsAndEnvelope(pageEl, normCmd);
}

function convertChineseScriptText(inputStr: string, shouldConvertToTraditional: boolean): string {
  const sourceDict = shouldConvertToTraditional ? SIMP_CHARS : TRAD_CHARS;
  const targetDict = shouldConvertToTraditional ? TRAD_CHARS : SIMP_CHARS;
  let converted = "";
  for (let i = 0; i < inputStr.length; i += 1) {
    const dictIdx = sourceDict.indexOf(inputStr[i]);
    converted += dictIdx >= 0 ? targetDict[dictIdx] : inputStr[i];
  }
  return converted;
}

function toggleOutlineNavigationPane(pageEl: HTMLElement): void {
  const existingPane = document.getElementById("wo-writer-outline-pane");
  if (existingPane) {
    existingPane.remove();
    return;
  }
  const workspaceEl = pageEl.closest(".wo-workspace-main");
  if (!workspaceEl) return;
  const outlinePane = document.createElement("aside");
  outlinePane.id = "wo-writer-outline-pane";
  outlinePane.className = "writer-outline-pane";
  const headerTitle = document.createElement("div");
  headerTitle.style.cssText = "font-weight:700;padding-bottom:8px;border-bottom:1px solid var(--border-color, #cbd5e1);margin-bottom:8px;color:var(--text-primary, #1e293b);";
  headerTitle.textContent = t("writer.review.outlineNavTitle");
  outlinePane.appendChild(headerTitle);

  const headingNodes = Array.from(pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4"));
  if (headingNodes.length === 0) {
    const emptyHint = document.createElement("div");
    emptyHint.style.color = "var(--text-secondary, #64748b)";
    emptyHint.textContent = t("writer.review.outlineNavEmpty");
    outlinePane.appendChild(emptyHint);
  }
  headingNodes.forEach((headingEl, idx) => {
    const navBtn = document.createElement("button");
    navBtn.type = "button";
    navBtn.className = "wo-popup-item";
    const headingLevel = Number.parseInt(headingEl.tagName.slice(1), 10) || 1;
    navBtn.style.paddingLeft = `${(headingLevel - 1) * 12 + 8}px`;
    navBtn.textContent = `${idx + 1}. ${headingEl.innerText.trim()}`;
    navBtn.addEventListener("click", () => headingEl.scrollIntoView({ block: "center", behavior: "smooth" }));
    outlinePane.appendChild(navBtn);
  });
  workspaceEl.prepend(outlinePane);
}

function applyChineseScriptConversion(pageEl: HTMLElement, shouldUseTraditional: boolean): void {
  const textWalker = document.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT);
  let currentNode = textWalker.nextNode();
  while (currentNode) {
    currentNode.nodeValue = convertChineseScriptText(currentNode.nodeValue ?? "", shouldUseTraditional);
    currentNode = textWalker.nextNode();
  }
  showCommandExecutionToast(
    shouldUseTraditional
      ? t("writer.advanced.convertedToTraditionalToast")
      : t("writer.advanced.convertedToSimplifiedToast")
  );
}

function applyPageViewGridAndLineNumber(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd.includes("tablegridlines")) {
    toggleBorderlessTableGridlines(pageEl);
    return true;
  }
  if (normCmd.includes("snaptogrid")) {
    pageEl.querySelectorAll<HTMLElement>("p, li").forEach((blk) => { blk.style.lineHeight = "28px"; });
    showCommandExecutionToast(t("writer.advanced.snappedToGridToast"));
    return true;
  }
  return false;
}

export function applyReviewAndViewExtras(pageEl: HTMLElement, normCmd: string): boolean {
  if (normCmd.includes("traditionalchinese") || normCmd.includes("simplifiedchinese") || normCmd.includes("chinesetranslation")) {
    const shouldUseTrad = normCmd.includes("traditional") || (!normCmd.includes("simplified") && normCmd.includes("translation"));
    applyChineseScriptConversion(pageEl, shouldUseTrad);
    return true;
  }
  if (normCmd.includes("restrictediting") || normCmd.includes("encryption") || normCmd.includes("finalized")) {
    isDocumentReadOnly = !isDocumentReadOnly;
    pageEl.contentEditable = isDocumentReadOnly ? "false" : "true";
    pageEl.style.outline = isDocumentReadOnly ? "2px dashed #f59e0b" : "none";
    showCommandExecutionToast(
      isDocumentReadOnly
        ? t("writer.advanced.protectionEnabledToast")
        : t("writer.advanced.protectionDisabledToast")
    );
    return true;
  }
  if (normCmd === "outline") {
    toggleOutlineNavigationPane(pageEl);
    return true;
  }
  if (normCmd.includes("weblayout") || normCmd.includes("printlayout")) {
    pageEl.style.width = normCmd.includes("weblayout") ? "92%" : "794px";
    return true;
  }
  if (applyPageViewGridAndLineNumber(pageEl, normCmd)) return true;
  if (normCmd.includes("zoom") || normCmd === "100%") {
    if (normCmd === "100%") currentZoomPercent = 100;
    else if (normCmd.includes("pagewidth")) currentZoomPercent = 125;
    else if (normCmd.includes("onepage")) currentZoomPercent = 80;
    else if (normCmd.includes("twopages")) currentZoomPercent = 70;
    else currentZoomPercent = currentZoomPercent >= ZOOM_MAX_PERCENT ? ZOOM_MIN_RESET_PERCENT : currentZoomPercent + ZOOM_STEP_PERCENT;
    pageEl.style.zoom = `${currentZoomPercent}%`;
    showCommandExecutionToast(t("writer.advanced.zoomPercentToast", { percent: currentZoomPercent }));
    return true;
  }
  return false;
}
