import {
  SUPPORTED_LOCALES,
  getLocale,
  setLocale,
  t,
  tQatItem,
  type LocaleCode
} from "../i18n";
import type { DocumentTabItem, UiSubmenuItem, WoComponentKind } from "../types/woBundle";
import { createOfficeIconNode } from "./OfficeIconResolver";

export interface ShellHeaderCallbacks {
  onSelectDocTab: (tabId: string) => void;
  onCloseDocTab: (tabId: string) => void;
  onCloseOtherDocTabs?: (keepTabId: string) => void;
  onSaveDocTab?: (tabId: string) => void;
  onCreateNewComponentTab: (chosenKind?: WoComponentKind) => void;
  onToggleMacroDrawer: () => void;
  onTriggerQatCommand: (cmdId: string) => void;
  onOpenDocSpace?: () => void;
  onMountDocSpaceCollabSlot?: (slot: HTMLElement) => void;
  isOuterDocSpaceMode?: boolean;
  isDocSpaceEditorSession?: boolean;
  isDocSpaceReadOnly?: boolean;
}

const MAX_QAT_VISIBLE = 8;
const BADGE_TEXT_MAP: Record<string, string> = {
  writer: "W",
  et: "S",
  wpp: "P",
  pdf: "F"
};

const DEFAULT_TAB_TITLE_KEYS: Readonly<Record<string, string>> = {
  "doc-wo-1": "shell.tabs.defaultWriter",
  "doc-et-1": "shell.tabs.defaultEt",
  "doc-wpp-1": "shell.tabs.defaultWpp",
  "doc-pdf-1": "shell.tabs.defaultPdf"
};

const BUILTIN_SAMPLE_TITLES = new Set([
  "文字 - 示例文档.docx",
  "Writer - Sample.docx",
  "表格 - 示例工作簿.xlsx",
  "Spreadsheets - Sample.xlsx",
  "演示 - 示例幻灯片.pptx",
  "Presentation - Sample.pptx",
  "PDF 阅读 - 示例文档.pdf",
  "PDF Reader - Sample.pdf"
]);

function resolveDocTabDisplayTitle(doc: DocumentTabItem): string {
  const defaultKey = DEFAULT_TAB_TITLE_KEYS[doc.tabId];
  if (defaultKey && BUILTIN_SAMPLE_TITLES.has(doc.title)) {
    return t(defaultKey);
  }
  return doc.title;
}

function createTrafficLights(onCloseActive: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "shell-traffic-lights";
  for (const cls of ["close", "minimize", "maximize"]) {
    const dot = document.createElement("span");
    dot.className = `shell-dot ${cls}`;
    if (cls === "close") {
      dot.title = t("shell.header.closeTab");
      dot.addEventListener("click", onCloseActive);
    }
    wrap.appendChild(dot);
  }
  return wrap;
}

const QAT_STORAGE_KEY = "wo.qat.hidden.v1";
const TOUCH_UI_STORAGE_KEY = "wo.ui.touchMode.v1";

export function isTouchUiModeEnabled(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(TOUCH_UI_STORAGE_KEY) === "1";
  } catch (storageErr: unknown) {
    return storageErr instanceof Error ? false : false;
  }
}

export function syncTouchUiModeClass(): boolean {
  const isTouch = isTouchUiModeEnabled();
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.classList.toggle("wo-touch-ui-mode", isTouch);
  }
  return isTouch;
}

export function toggleTouchUiMode(): boolean {
  const nextState = !isTouchUiModeEnabled();
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(TOUCH_UI_STORAGE_KEY, nextState ? "1" : "0");
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length === 0) return nextState;
  }
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.classList.toggle("wo-touch-ui-mode", nextState);
  }
  return nextState;
}

export function filterOfflineQatItems(items: readonly UiSubmenuItem[]): UiSubmenuItem[] {
  return items.filter((it) => {
    const low = (it.id || "").toLowerCase();
    return Boolean(low) && !low.startsWith("app_") && !low.includes("vip") && !low.includes("online");
  });
}

function readHiddenQatSet(): Set<string> {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(QAT_STORAGE_KEY) : null;
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch (storageErr: unknown) {
    return storageErr instanceof Error ? new Set() : new Set();
  }
}

function writeHiddenQatSet(hiddenSet: Set<string>): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(QAT_STORAGE_KEY, JSON.stringify([...hiddenSet]));
  } catch (storageErr: unknown) {
    if (storageErr instanceof Error && storageErr.message.length === 0) return;
  }
}

function createQatCustomizeDropdownBtn(
  bar: HTMLElement,
  qatItems: UiSubmenuItem[],
  onTrigger: (cmdId: string) => void
): HTMLButtonElement {
  const moreBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-qat-more-btn",
    textContent: "▾",
    title: t("shell.header.customizeQatTip")
  });
  moreBtn.style.cssText = "border:none;background:transparent;cursor:pointer;padding:0 4px;font-size:11px;color:#475569;height:22px;border-radius:4px;";
  moreBtn.addEventListener("click", () => {
    const rect = moreBtn.getBoundingClientRect();
    const curHidden = readHiddenQatSet();
    const menuItems = qatItems.slice(0, 12).map((it) => {
      const lbl = tQatItem(it.id, it.label);
      const isVisible = !curHidden.has(it.id);
      return {
        label: `${isVisible ? "✓ " : "   "}${lbl}`,
        run: () => {
          if (isVisible) curHidden.add(it.id);
          else curHidden.delete(it.id);
          writeHiddenQatSet(curHidden);
          bar.replaceWith(createQatBar(qatItems, onTrigger));
        }
      };
    });
    showFloatingTabPopup(rect.left, rect.bottom + 4, menuItems);
  });
  return moreBtn;
}

function createQatBar(qatItems: UiSubmenuItem[], onTrigger: (cmdId: string) => void): HTMLElement {
  const isTouchActive = syncTouchUiModeClass();
  const offlineItems = filterOfflineQatItems(qatItems);
  const bar = document.createElement("div");
  bar.className = "shell-qat-bar";
  const hiddenIds = readHiddenQatSet();
  for (const item of offlineItems.filter((it) => !hiddenIds.has(it.id)).slice(0, MAX_QAT_VISIBLE)) {
    const localLabel = tQatItem(item.id, item.label);
    const isPressed = item.id === "TouchUiMode" && isTouchActive;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = isPressed ? "shell-qat-btn active" : "shell-qat-btn";
    btn.dataset.woQatId = item.id;
    btn.setAttribute("aria-pressed", isPressed ? "true" : "false");
    btn.title = `${localLabel} (${item.id})`;
    btn.appendChild(
      createOfficeIconNode({
        iconUrl: item.iconUrl,
        commandId: item.id,
        label: localLabel,
        sizePx: 16
      })
    );
    btn.addEventListener("mousedown", (ev) => ev.preventDefault());
    btn.addEventListener("click", () => onTrigger(item.id));
    bar.appendChild(btn);
  }
  bar.appendChild(createQatCustomizeDropdownBtn(bar, offlineItems, onTrigger));
  return bar;
}

function showFloatingTabPopup(posX: number, posY: number, items: Array<{ label: string; run: () => void }>): void {
  document.getElementById("wo-shell-tab-popup")?.remove();
  const pop = Object.assign(document.createElement("div"), {
    id: "wo-shell-tab-popup",
    className: "wo-popup-menu"
  });
  pop.style.cssText = `position:fixed;left:${Math.min(posX, window.innerWidth - 180)}px;top:${posY}px;padding:4px;z-index:999;min-width:160px;`;
  for (const item of items) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "wo-popup-item", textContent: item.label });
    btn.addEventListener("click", () => { pop.remove(); item.run(); });
    pop.appendChild(btn);
  }
  document.body.appendChild(pop);
  const dismiss = (ev: MouseEvent): void => {
    if (!pop.contains(ev.target as Node)) { pop.remove(); window.removeEventListener("mousedown", dismiss); }
  };
  window.setTimeout(() => window.addEventListener("mousedown", dismiss), 10);
}

function createSingleDocTabElement(
  doc: DocumentTabItem,
  isActive: boolean,
  canClose: boolean,
  callbacks: ShellHeaderCallbacks
): HTMLElement {
  const tabEl = document.createElement("div");
  tabEl.className = isActive ? "shell-doc-tab active" : "shell-doc-tab";
  const badge = document.createElement("span");
  badge.className = `shell-badge ${doc.kind}`;
  badge.textContent = BADGE_TEXT_MAP[doc.kind] ?? "W";
  const titleSpan = document.createElement("span");
  titleSpan.className = "shell-tab-title";
  const displayTitle = resolveDocTabDisplayTitle(doc);
  const showDirtyStar = doc.isModified && !(callbacks.isDocSpaceEditorSession && callbacks.isDocSpaceReadOnly);
  titleSpan.textContent = showDirtyStar ? `${displayTitle} *` : displayTitle;
  titleSpan.title = displayTitle;
  tabEl.append(badge, titleSpan);

  if (canClose) {
    const closeBtn = Object.assign(document.createElement("button"), {
      type: "button",
      className: "shell-tab-close",
      textContent: "×",
      title: t("shell.header.closeTab")
    });
    closeBtn.addEventListener("click", (ev) => { ev.stopPropagation(); callbacks.onCloseDocTab(doc.tabId); });
    tabEl.appendChild(closeBtn);
  }
  tabEl.addEventListener("click", () => callbacks.onSelectDocTab(doc.tabId));
  tabEl.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    const menuItems: Array<{ label: string; run: () => void }> = [];
    const canSaveCurrent = Boolean(callbacks.onSaveDocTab) && !(callbacks.isDocSpaceEditorSession && callbacks.isDocSpaceReadOnly);
    if (canSaveCurrent) menuItems.push({ label: t("shell.header.saveDocItem"), run: () => callbacks.onSaveDocTab?.(doc.tabId) });
    if (canClose) menuItems.push({ label: t("shell.header.closeCurrentTab"), run: () => callbacks.onCloseDocTab(doc.tabId) });
    if (callbacks.onCloseOtherDocTabs && canClose && !callbacks.isDocSpaceEditorSession) {
      menuItems.push({ label: t("shell.header.closeOtherTabs"), run: () => callbacks.onCloseOtherDocTabs?.(doc.tabId) });
    }
    if (menuItems.length > 0) showFloatingTabPopup(ev.clientX, ev.clientY, menuItems);
  });
  return tabEl;
}

function createLocaleSwitcherSelect(): HTMLSelectElement {
  const selectEl = document.createElement("select");
  selectEl.className = "shell-action-pill";
  selectEl.dataset.woLangSwitcher = "1";
  selectEl.setAttribute("aria-label", t("shell.header.languageAria"));
  selectEl.title = t("shell.header.languageAria");
  selectEl.style.cssText = "cursor:pointer;padding:2px 6px;font-size:11px;";
  const currentLocale = getLocale();
  for (const item of SUPPORTED_LOCALES) {
    const option = document.createElement("option");
    option.value = item.code;
    option.textContent = item.nativeLabel;
    option.selected = item.code === currentLocale;
    selectEl.appendChild(option);
  }
  selectEl.addEventListener("change", () => {
    setLocale(selectEl.value as LocaleCode);
  });
  return selectEl;
}

export function renderShellHeader(
  docs: DocumentTabItem[],
  activeTabId: string,
  qatItems: UiSubmenuItem[],
  isMacroOpen: boolean,
  callbacks: ShellHeaderCallbacks
): HTMLElement {
  const header = document.createElement("header");
  header.className = "shell-titlebar";
  header.append(createTrafficLights(() => callbacks.onCloseDocTab(activeTabId)), createQatBar(qatItems, callbacks.onTriggerQatCommand));

  const tabsStrip = document.createElement("div");
  tabsStrip.className = "shell-doc-tabs";
  const allowMultiLocalTabs = !callbacks.isDocSpaceEditorSession;
  for (const doc of docs) {
    tabsStrip.appendChild(
      createSingleDocTabElement(doc, doc.tabId === activeTabId, true, callbacks)
    );
  }
  if (allowMultiLocalTabs) {
    const addTabBtn = document.createElement("button");
    addTabBtn.type = "button";
    addTabBtn.className = "shell-qat-btn";
    addTabBtn.title = t("shell.header.newDocTooltip");
    addTabBtn.textContent = "+";
    addTabBtn.style.fontWeight = "700";
    addTabBtn.addEventListener("click", () => {
      const rect = addTabBtn.getBoundingClientRect();
      showFloatingTabPopup(rect.left, rect.bottom + 4, [
        { label: t("shell.header.newBlankWriter"), run: () => callbacks.onCreateNewComponentTab("writer") },
        { label: t("shell.header.newBlankEt"), run: () => callbacks.onCreateNewComponentTab("et") },
        { label: t("shell.header.newBlankWpp"), run: () => callbacks.onCreateNewComponentTab("wpp") }
      ]);
    });
    tabsStrip.appendChild(addTabBtn);
  }
  header.appendChild(tabsStrip);
  header.appendChild(createRightActionsBox(isMacroOpen, callbacks));
  return header;
}

function createRightActionsBox(isMacroOpen: boolean, callbacks: ShellHeaderCallbacks): HTMLElement {
  const rightBox = document.createElement("div");
  rightBox.className = "shell-right-actions";
  rightBox.style.cssText = "display:inline-flex;align-items:center;gap:6px;";
  if (callbacks.isDocSpaceEditorSession) {
    const collabSlot = document.createElement("div");
    collabSlot.id = "ds-inline-collab-slot";
    collabSlot.className = "ds-inline-collab-slot";
    callbacks.onMountDocSpaceCollabSlot?.(collabSlot);
    rightBox.appendChild(collabSlot);
    rightBox.appendChild(createLocaleSwitcherSelect());
    return rightBox;
  }
  if (callbacks.onOpenDocSpace) {
    const docSpaceBtn = document.createElement("button");
    docSpaceBtn.id = "wo-open-docspace-btn";
    docSpaceBtn.type = "button";
    docSpaceBtn.className = "shell-action-pill";
    docSpaceBtn.textContent = callbacks.isOuterDocSpaceMode
      ? t("docspace.brand.backToEditor")
      : t("docspace.brand.openDocSpace");
    docSpaceBtn.addEventListener("click", callbacks.onOpenDocSpace);
    rightBox.appendChild(docSpaceBtn);
  }
  rightBox.appendChild(createLocaleSwitcherSelect());
  const macroBtn = document.createElement("button");
  macroBtn.type = "button";
  macroBtn.className = "shell-action-pill";
  macroBtn.textContent = isMacroOpen ? t("shell.header.closeMacroIde") : t("shell.header.openMacroIde");
  macroBtn.addEventListener("click", callbacks.onToggleMacroDrawer);
  rightBox.appendChild(macroBtn);
  return rightBox;
}
