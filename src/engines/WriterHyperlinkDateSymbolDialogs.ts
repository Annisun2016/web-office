/**
 * 「插入」超链接、日期时间与三页签符号对话框集（B2-R5）：
 * - DlgHyperlink（网页 / 本文档标题与书签树 / 邮件、屏幕提示、编辑回显、删除链接与防注入转义）
 * - DlgInsertDateTime（中英多格式列表、全角字符转换、自动更新 DATE 域）
 * - DlgInsertSymbol（符号 / 特殊字符 / 自定义符号三页签、子集筛选、近期符号、字符代码双向定位与连续插入）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale, t } from "../i18n";
import { insertHtmlAtActiveCaret, peekWriterRange } from "./WriterSelectionEngine";

export type HyperlinkKind = "webpage" | "placeInDoc" | "email";

const CN_DIGIT_CHARS = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const CN_WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"] as const;
const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

const SYMBOL_SUBSETS: Readonly<Record<string, readonly string[]>> = {
  punct: ["—", "–", "…", "·", "※", "‰", "′", "″", "「", "」", "『", "』", "【", "】", "〖", "〗"],
  math: ["±", "×", "÷", "≠", "≈", "≤", "≥", "∞", "∑", "∏", "√", "∫", "∂", "∆", "∈", "∉"],
  arrows: ["←", "↑", "→", "↓", "↔", "↕", "⇐", "⇑", "⇒", "⇓", "⇔", "↗", "↘", "↙", "↖", "➜"],
  greek: ["α", "β", "γ", "δ", "ε", "ζ", "η", "θ", "λ", "μ", "π", "ρ", "σ", "τ", "φ", "ω", "Δ", "Ω", "Σ", "Π"],
  currency: ["¥", "$", "€", "£", "¢", "₩", "₽", "₹", "฿", "₫", "₴", "₦"],
  circled: ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫", "ⓐ", "ⓑ", "ⓒ", "ⓓ"]
};

const SPECIAL_CHARS: ReadonlyArray<readonly [string, string]> = [
  ["—", "writer.insertDialogs.symEmDash"],
  ["–", "writer.insertDialogs.symEnDash"],
  ["©", "writer.insertDialogs.symCopyright"],
  ["®", "writer.insertDialogs.symRegistered"],
  ["™", "writer.insertDialogs.symTrademark"],
  ["§", "writer.insertDialogs.symSection"],
  ["…", "writer.insertDialogs.symEllipsis"]
];

const recentSymbols: string[] = ["±", "×", "÷", "√", "≠", "≤", "≥", "①", "②", "★", "✓", "→"];
const customSymbolSlots: string[] = ["【】", "〔〕", "★", "✦", "◆", "✓", "✗", "※"];

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function makeFieldRow(labelText: string, ctrlEl: HTMLElement): HTMLDivElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;";
  row.append(Object.assign(document.createElement("span"), { textContent: labelText }), ctrlEl);
  return row;
}

/** 安全清洗超链接目标 URL，拦截 javascript:/data: 等危险协议（纯函数）。 */
export function sanitizeSafeHyperlinkHref(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "https://example.com";
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return "https://example.com";
  if (trimmed.startsWith("#") || /^(https?:|mailto:|tel:|\/)/i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function toHalfToFullWidth(input: string): string {
  return Array.from(input)
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code === 32) return "\u3000";
      if (code >= 33 && code <= 126) return String.fromCharCode(code + 0xfee0);
      return ch;
    })
    .join("");
}

function toChineseNumberYear(year: number): string {
  return Array.from(String(year)).map((digit) => CN_DIGIT_CHARS[Number(digit)] ?? digit).join("");
}

function toChineseSmallNum(num: number): string {
  if (num <= 10) return num === 10 ? "十" : CN_DIGIT_CHARS[num];
  if (num < 20) return `十${CN_DIGIT_CHARS[num - 10]}`;
  const tens = Math.floor(num / 10);
  const rem = num % 10;
  return `${CN_DIGIT_CHARS[tens]}十${rem > 0 ? CN_DIGIT_CHARS[rem] : ""}`;
}

/** 生成中英文多格式日期时间候选列表（纯函数，供单测与弹窗复用）。 */
export function formatDateTimePresets(dateObj: Date, lang: "zh" | "en", useFullWidth: boolean): string[] {
  const yr = dateObj.getFullYear();
  const mo = dateObj.getMonth() + 1;
  const dy = dateObj.getDate();
  const hh = String(dateObj.getHours()).padStart(2, "0");
  const mm = String(dateObj.getMinutes()).padStart(2, "0");
  const ss = String(dateObj.getSeconds()).padStart(2, "0");
  const padMo = String(mo).padStart(2, "0");
  const padDy = String(dy).padStart(2, "0");
  const list =
    lang === "zh"
      ? [
          `${yr}年${mo}月${dy}日`,
          `${toChineseNumberYear(yr)}年${toChineseSmallNum(mo)}月${toChineseSmallNum(dy)}日`,
          `${yr}年${mo}月${dy}日 ${CN_WEEKDAYS[dateObj.getDay()]}`,
          `${yr}-${padMo}-${padDy}`,
          `${yr}/${padMo}/${padDy} ${hh}:${mm}`,
          `${yr}-${padMo}-${padDy} ${hh}:${mm}:${ss}`,
          `${hh}时${mm}分`,
          `${hh}:${mm}:${ss}`
        ]
      : [
          `${EN_MONTHS[mo - 1]} ${dy}, ${yr}`,
          `${padMo}/${padDy}/${yr}`,
          `${yr}-${padMo}-${padDy}`,
          `${EN_MONTHS[mo - 1]} ${dy}, ${yr} ${hh}:${mm}`,
          `${hh}:${mm}:${ss}`
        ];
  return useFullWidth ? list.map(toHalfToFullWidth) : list;
}

function collectDocAnchorTargets(pageEl: HTMLElement): Array<{ anchor: string; label: string }> {
  const list: Array<{ anchor: string; label: string }> = [];
  pageEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6, [data-wo-bookmark]").forEach((el, idx) => {
    if (!el.id) el.id = `wo-hl-anchor-${idx + 1}`;
    const bm = el.dataset.woBookmark;
    const text = bm ? `[Bookmark] ${bm}` : `[${el.tagName}] ${(el.textContent ?? "").trim().slice(0, 36)}`;
    if (text.trim()) list.push({ anchor: `#${el.id}`, label: text });
  });
  return list;
}

interface HyperlinkFormState {
  kind: HyperlinkKind;
  textInput: HTMLInputElement;
  tipInput: HTMLInputElement;
  addrInput: HTMLInputElement;
  placeSelect: HTMLSelectElement;
  emailInput: HTMLInputElement;
  subjInput: HTMLInputElement;
}

function buildHyperlinkCenterStack(
  state: HyperlinkFormState,
  anchors: ReadonlyArray<{ anchor: string; label: string }>
): { webPanel: HTMLElement; placePanel: HTMLElement; emailPanel: HTMLElement } {
  const webPanel = document.createElement("div");
  webPanel.appendChild(makeFieldRow(t("writer.insertDialogs.hlAddressLabel"), state.addrInput));
  const placePanel = document.createElement("div");
  placePanel.style.cssText = "display:none;flex-direction:column;gap:6px;font-size:12px;";
  anchors.forEach((item, idx) => {
    state.placeSelect.appendChild(Object.assign(document.createElement("option"), { value: item.anchor, textContent: item.label, selected: idx === 0 }));
  });
  placePanel.append(Object.assign(document.createElement("div"), { textContent: t("writer.insertDialogs.hlPlaceLabel") }), state.placeSelect);
  const emailPanel = document.createElement("div");
  emailPanel.style.cssText = "display:none;flex-direction:column;gap:6px;";
  emailPanel.append(makeFieldRow(t("writer.insertDialogs.hlEmailLabel"), state.emailInput), makeFieldRow(t("writer.insertDialogs.hlSubjectLabel"), state.subjInput));
  return { webPanel, placePanel, emailPanel };
}

function createHyperlinkInputs(initialText: string, initialHref: string, initialTip: string): HyperlinkFormState {
  const css = "width:210px;height:26px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-size:12px;";
  const mkInp = (name: string, val: string): HTMLInputElement => {
    const inp = Object.assign(document.createElement("input"), { type: "text", value: val });
    inp.dataset.objectName = name;
    inp.style.cssText = css;
    return inp;
  };
  const isMail = initialHref.startsWith("mailto:");
  const isAnchor = initialHref.startsWith("#");
  const placeSelect = document.createElement("select");
  placeSelect.dataset.objectName = "lbDocPlaces";
  placeSelect.size = 5;
  placeSelect.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:4px;font-size:12px;";
  return {
    kind: isAnchor ? "placeInDoc" : isMail ? "email" : "webpage",
    textInput: mkInp("edDisplayText", initialText),
    tipInput: mkInp("edScreenTip", initialTip),
    addrInput: mkInp("edWebAddress", !isMail && !isAnchor ? (initialHref || "https://example.com") : "https://example.com"),
    placeSelect,
    emailInput: mkInp("edEmailAddress", isMail ? initialHref.replace(/^mailto:/i, "").split("?")[0] : ""),
    subjInput: mkInp("edEmailSubject", "")
  };
}

/** 打开原版三栏规格「插入/编辑超链接（DlgHyperlink）」模态对话框。 */
export function openWriterHyperlinkDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const selRange = peekWriterRange(pageEl);
  const startEl = selRange?.startContainer instanceof Element ? selRange.startContainer : selRange?.startContainer.parentElement;
  const existingLink = startEl?.closest<HTMLAnchorElement>("a[href]") ?? null;
  const selText = existingLink ? (existingLink.textContent ?? "") : (selRange?.toString().trim() || "");
  const state = createHyperlinkInputs(selText, existingLink?.getAttribute("href") ?? "", existingLink?.title ?? "");
  const anchors = collectDocAnchorTargets(pageEl);
  const panels = buildHyperlinkCenterStack(state, anchors);
  const leftNav = buildHyperlinkLeftNav(state, panels);
  const body = assembleHyperlinkBody(state, leftNav, panels, existingLink, onCommitted);
  openWriterFormDialog({
    title: t("writer.insertDialogs.hyperlinkTitle"),
    dialogId: "wo-hyperlink-dialog",
    widthPx: 460,
    body,
    onConfirm: () => {
      applyHyperlinkConfirm(pageEl, state, existingLink);
      onCommitted();
      showCommandExecutionToast(t("writer.insertDialogs.hlInsertedToast"));
      return true;
    }
  });
}

function buildHyperlinkLeftNav(
  state: HyperlinkFormState,
  panels: { webPanel: HTMLElement; placePanel: HTMLElement; emailPanel: HTMLElement }
): HTMLElement {
  const nav = document.createElement("div");
  nav.style.cssText = "width:124px;display:flex;flex-direction:column;gap:6px;border-right:1px solid #e2e8f0;padding-right:8px;";
  const items: ReadonlyArray<readonly [HyperlinkKind, string, string]> = [
    ["webpage", "btnLinkWeb", t("writer.insertDialogs.hlTypeWeb")],
    ["placeInDoc", "btnLinkPlace", t("writer.insertDialogs.hlTypePlace")],
    ["email", "btnLinkEmail", t("writer.insertDialogs.hlTypeEmail")]
  ];
  const syncKind = (picked: HyperlinkKind): void => {
    state.kind = picked;
    panels.webPanel.style.display = picked === "webpage" ? "block" : "none";
    panels.placePanel.style.display = picked === "placeInDoc" ? "flex" : "none";
    panels.emailPanel.style.display = picked === "email" ? "flex" : "none";
  };
  for (const [kind, objName, label] of items) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: label });
    btn.dataset.objectName = objName;
    btn.style.textAlign = "left";
    btn.addEventListener("click", () => syncKind(kind));
    nav.appendChild(btn);
  }
  syncKind(state.kind);
  return nav;
}

function assembleHyperlinkBody(
  state: HyperlinkFormState,
  leftNav: HTMLElement,
  panels: { webPanel: HTMLElement; placePanel: HTMLElement; emailPanel: HTMLElement },
  existingLink: HTMLAnchorElement | null,
  onCommitted: () => void
): HTMLElement {
  const body = document.createElement("div");
  body.dataset.objectName = "DlgHyperlink";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  const midRow = document.createElement("div");
  midRow.style.cssText = "display:flex;gap:10px;min-height:110px;";
  const rightStack = document.createElement("div");
  rightStack.style.cssText = "flex:1;";
  rightStack.append(panels.webPanel, panels.placePanel, panels.emailPanel);
  midRow.append(leftNav, rightStack);
  body.append(makeFieldRow(t("writer.insertDialogs.hlTextToDisplay"), state.textInput), makeFieldRow(t("writer.insertDialogs.hlScreenTip"), state.tipInput), midRow);
  if (existingLink) {
    const rmBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.insertDialogs.hlRemoveBtn") });
    rmBtn.dataset.objectName = "pbRemoveLink";
    rmBtn.style.alignSelf = "flex-end";
    rmBtn.addEventListener("click", () => {
      existingLink.replaceWith(document.createTextNode(existingLink.textContent ?? ""));
      onCommitted();
      document.getElementById("wo-hyperlink-dialog")?.remove();
      showCommandExecutionToast(t("writer.insertDialogs.hlRemovedToast"));
    });
    body.appendChild(rmBtn);
  }
  return body;
}

function applyHyperlinkConfirm(pageEl: HTMLElement, state: HyperlinkFormState, existingLink: HTMLAnchorElement | null): void {
  let rawHref = state.addrInput.value;
  if (state.kind === "placeInDoc") rawHref = state.placeSelect.value || "#";
  else if (state.kind === "email") {
    const addr = state.emailInput.value.trim() || "user@example.com";
    const subj = state.subjInput.value.trim();
    rawHref = subj ? `mailto:${addr}?subject=${encodeURIComponent(subj)}` : `mailto:${addr}`;
  }
  const safeHref = sanitizeSafeHyperlinkHref(rawHref);
  const display = state.textInput.value.trim() || safeHref;
  const tip = state.tipInput.value.trim();
  if (existingLink) {
    existingLink.setAttribute("href", safeHref);
    existingLink.textContent = display;
    if (tip) existingLink.title = tip; else existingLink.removeAttribute("title");
    return;
  }
  const titleAttr = tip ? ` title="${escapeHtml(tip)}"` : "";
  insertHtmlAtActiveCaret(pageEl, `<a href="${escapeHtml(safeHref)}"${titleAttr} style="color:#2563eb;text-decoration:underline;">${escapeHtml(display)}</a>`);
}

/** 打开原版规格「日期和时间（DlgInsertDateTime）」模态对话框。 */
export function openWriterDateTimeDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  const now = new Date();
  let lang: "zh" | "en" = isEnglishLocale() ? "en" : "zh";
  const langSel = document.createElement("select");
  langSel.dataset.objectName = "cbDateLanguage";
  langSel.style.cssText = "width:150px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  langSel.append(
    Object.assign(document.createElement("option"), { value: "zh", textContent: t("writer.insertDialogs.dtLangZh"), selected: lang === "zh" }),
    Object.assign(document.createElement("option"), { value: "en", textContent: t("writer.insertDialogs.dtLangEn"), selected: lang === "en" })
  );
  const fullChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: false });
  fullChk.dataset.objectName = "chkFullWidth";
  const autoChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: false });
  autoChk.dataset.objectName = "chkAutoUpdate";
  const listSel = document.createElement("select");
  listSel.dataset.objectName = "lbDateFormats";
  listSel.size = 7;
  listSel.style.cssText = "width:100%;border:1px solid #cbd5e1;border-radius:4px;padding:4px;font-size:12px;";
  const reloadFormats = (): void => {
    lang = langSel.value === "en" ? "en" : "zh";
    listSel.innerHTML = "";
    formatDateTimePresets(now, lang, fullChk.checked).forEach((str, idx) => {
      listSel.appendChild(Object.assign(document.createElement("option"), { value: str, textContent: str, selected: idx === 0 }));
    });
  };
  langSel.addEventListener("change", reloadFormats);
  fullChk.addEventListener("change", reloadFormats);
  reloadFormats();
  mountDateTimeModal(pageEl, langSel, fullChk, autoChk, listSel, onCommitted);
}

function mountDateTimeModal(
  pageEl: HTMLElement,
  langSel: HTMLSelectElement,
  fullChk: HTMLInputElement,
  autoChk: HTMLInputElement,
  listSel: HTMLSelectElement,
  onCommitted: () => void
): void {
  const chkRow = document.createElement("div");
  chkRow.style.cssText = "display:flex;gap:14px;font-size:12px;";
  const l1 = document.createElement("label"); l1.append(fullChk, " ", t("writer.insertDialogs.dtFullWidthChk"));
  const l2 = document.createElement("label"); l2.append(autoChk, " ", t("writer.insertDialogs.dtUpdateAutoChk"));
  chkRow.append(l1, l2);
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInsertDateTime";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  body.append(makeFieldRow(t("writer.insertDialogs.dtLangLabel"), langSel), listSel, chkRow);
  openWriterFormDialog({
    title: t("writer.insertDialogs.dateTimeTitle"),
    dialogId: "wo-date-time-dialog",
    widthPx: 360,
    body,
    onConfirm: () => {
      const chosen = listSel.value || listSel.options[0]?.value || "";
      const html = autoChk.checked ? `<span data-wo-field-code="DATE">${escapeHtml(chosen)}</span>` : escapeHtml(chosen);
      insertHtmlAtActiveCaret(pageEl, html);
      onCommitted();
      showCommandExecutionToast(t("writer.insertDialogs.dtInsertedToast"));
      return true;
    }
  });
}

/** 打开原版三页签规格「符号（DlgInsertSymbol）」对话框（支持连续插入不关窗）。 */
export function openWriterSymbolDialog(pageEl: HTMLElement, onCommitted: () => void): void {
  let pickedSym = "±";
  const codeInput = Object.assign(document.createElement("input"), { type: "text", value: "00B1" });
  codeInput.dataset.objectName = "edCharCode";
  codeInput.style.cssText = "width:88px;height:24px;border:1px solid #cbd5e1;border-radius:4px;padding:0 6px;font-family:monospace;";
  const syncPicked = (sym: string): void => {
    pickedSym = sym;
    const cp = sym.codePointAt(0);
    if (cp !== undefined) codeInput.value = cp.toString(16).toUpperCase().padStart(4, "0");
  };
  codeInput.addEventListener("change", () => {
    const cp = Number.parseInt(codeInput.value.replace(/^0x|^U\+/i, ""), 16);
    if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) pickedSym = String.fromCodePoint(cp);
  });
  const tabSymbols = buildSymbolsGridTab(syncPicked);
  const tabSpecial = buildSpecialCharsTab(syncPicked);
  const tabCustom = buildCustomSymbolsTab(syncPicked);
  const body = assembleSymbolTabsBody(tabSymbols, tabSpecial, tabCustom, codeInput, () => {
    insertHtmlAtActiveCaret(pageEl, escapeHtml(pickedSym));
    if (!recentSymbols.includes(pickedSym)) recentSymbols.unshift(pickedSym);
    onCommitted();
  });
  openWriterFormDialog({
    title: t("writer.insertDialogs.symbolTitle"),
    dialogId: "wo-symbol-dialog",
    isInfoOnly: true,
    widthPx: 420,
    body
  });
}

function buildSymbolsGridTab(onPick: (sym: string) => void): HTMLElement {
  const pane = document.createElement("div");
  pane.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  const subSel = document.createElement("select");
  subSel.dataset.objectName = "cbSymbolSubset";
  subSel.style.cssText = "width:180px;height:26px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;";
  const subsets: ReadonlyArray<readonly [string, string]> = [
    ["math", t("writer.insertDialogs.symSubMath")],
    ["punct", t("writer.insertDialogs.symSubPunct")],
    ["arrows", t("writer.insertDialogs.symSubArrows")],
    ["greek", t("writer.insertDialogs.symSubGreek")],
    ["currency", t("writer.insertDialogs.symSubCurrency")],
    ["circled", t("writer.insertDialogs.symSubCircled")]
  ];
  for (const [val, lbl] of subsets) subSel.appendChild(Object.assign(document.createElement("option"), { value: val, textContent: lbl }));
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:repeat(8,1fr);gap:4px;";
  const renderGrid = (): void => {
    grid.innerHTML = "";
    for (const ch of SYMBOL_SUBSETS[subSel.value] ?? SYMBOL_SUBSETS.math) {
      const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: ch });
      btn.dataset.symChar = ch;
      btn.addEventListener("click", () => onPick(ch));
      grid.appendChild(btn);
    }
  };
  subSel.addEventListener("change", renderGrid);
  renderGrid();
  pane.append(makeFieldRow(t("writer.insertDialogs.symSubsetLabel"), subSel), grid);
  return pane;
}

function buildSpecialCharsTab(onPick: (sym: string) => void): HTMLElement {
  const pane = document.createElement("div");
  pane.style.cssText = "display:none;flex-direction:column;gap:4px;";
  for (const [ch, labelKey] of SPECIAL_CHARS) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t(labelKey) });
    btn.style.textAlign = "left";
    btn.addEventListener("click", () => onPick(ch));
    pane.appendChild(btn);
  }
  return pane;
}

function buildCustomSymbolsTab(onPick: (sym: string) => void): HTMLElement {
  const pane = document.createElement("div");
  pane.style.cssText = "display:none;grid-template-columns:repeat(4,1fr);gap:6px;";
  for (const slot of customSymbolSlots) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: slot });
    btn.addEventListener("click", () => onPick(slot));
    pane.appendChild(btn);
  }
  return pane;
}

function assembleSymbolTabsBody(
  tabSymbols: HTMLElement,
  tabSpecial: HTMLElement,
  tabCustom: HTMLElement,
  codeInput: HTMLInputElement,
  onInsertClick: () => void
): HTMLElement {
  const body = document.createElement("div");
  body.dataset.objectName = "DlgInsertSymbol";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;gap:6px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;";
  const b1 = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.insertDialogs.symTabSymbols") });
  const b2 = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.insertDialogs.symTabSpecial") });
  const b3 = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.insertDialogs.symTabCustom") });
  b1.addEventListener("click", () => { tabSymbols.style.display = "flex"; tabSpecial.style.display = "none"; tabCustom.style.display = "none"; });
  b2.addEventListener("click", () => { tabSymbols.style.display = "none"; tabSpecial.style.display = "flex"; tabCustom.style.display = "none"; });
  b3.addEventListener("click", () => { tabSymbols.style.display = "none"; tabSpecial.style.display = "none"; tabCustom.style.display = "grid"; });
  strip.append(b1, b2, b3);
  const foot = document.createElement("div");
  foot.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding-top:6px;border-top:1px solid #e2e8f0;";
  const insBtn = Object.assign(document.createElement("button"), { type: "button", className: "ribbon-file-menu-btn", textContent: t("writer.insertDialogs.symInsertBtn") });
  insBtn.dataset.objectName = "pbInsertSymbol";
  insBtn.addEventListener("click", onInsertClick);
  foot.append(makeFieldRow(t("writer.insertDialogs.symCharCodeLabel"), codeInput), insBtn);
  body.append(strip, tabSymbols, tabSpecial, tabCustom, foot);
  return body;
}
