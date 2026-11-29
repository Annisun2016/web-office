import { isEnglishLocale, t, tContextMenuItem } from "../i18n";
import { resolvePublicAssetUrl } from "../utils/publicAssetUrl";
import { createOfficeIconNode } from "../components/OfficeIconResolver";

export interface UiContextMenuEntryItem {
  cmdId: string;
  idPath: string;
  uiName: string;
  label: string;
  iconUrl: string;
  shortcut: string;
  nativeCmd?: string;
  isCheckable?: boolean;
  children: UiContextMenuEntryItem[];
}

interface UiCompiledMenuSpec {
  component: "writer" | "et" | "wpp" | "pdf";
  uiSource: string;
  rootIdPath: string;
  items: UiContextMenuEntryItem[];
}

interface UiEntriesContextBundle {
  sourceFiles: string[];
  totalRawUiEntries: number;
  menus: Record<string, UiCompiledMenuSpec>;
}

export interface UiActionTargetState {
  hasTextSelection: boolean;
  hasObjectOrCellTarget: boolean;
  isInsideTable: boolean;
  isMergedCell: boolean;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isAutoFilterActive: boolean;
  isTrackChangesActive: boolean;
  canDeleteSheet: boolean;
  hasComment?: boolean;
  hasHyperlink?: boolean;
}

interface EvaluatedCommandState {
  isEnabled: boolean;
  isChecked: boolean;
  isVisible: boolean;
}

export type OfficialUiMenuKey =
  | "wo_text"
  | "wo_table_cells"
  | "wo_picture"
  | "wo_floatbar"
  | "et_cell"
  | "et_row"
  | "et_column"
  | "et_sheet_tab"
  | "wpp_slide_thumb"
  | "wpp_slide_bg"
  | "wpp_shape"
  | "pdf_text_selection"
  | "pdf_page"
  | "pdf_comment";

const ENTRIES_BUNDLE_URL = resolvePublicAssetUrl("wo_entries_context_menus.json");
const ACTIVE_MENU_DOM_ID = "wo-ui-official-context-menu";
const ACTIVE_SUBMENU_DOM_ID = "wo-ui-official-context-submenu";
const ACTIVE_FLOATBAR_DOM_ID = "wo-ui-official-floatbar";
const MENU_VIEWPORT_PADDING_PX = 12;
const MENU_ESTIMATED_WIDTH_PX = 242;
const MENU_ITEM_HEIGHT_PX = 30;
const FLOATBAR_OFFSET_TOP_PX = 44;

let cachedEntriesBundle: UiEntriesContextBundle | null = null;
let pendingEntriesPromise: Promise<UiEntriesContextBundle> | null = null;
let isGlobalDismissBound = false;

function getFallbackClipboardItems(): UiContextMenuEntryItem[] {
  return [
    { cmdId: "Cut", idPath: "Cut", uiName: "PopupCut", label: tContextMenuItem("fallback", "Cut", 0, isEnglishLocale() ? "Cut" : "剪切"), iconUrl: "", shortcut: "⌘X", children: [] },
    { cmdId: "Copy", idPath: "Copy", uiName: "PopupCopy", label: tContextMenuItem("fallback", "Copy", 1, isEnglishLocale() ? "Copy" : "复制"), iconUrl: "", shortcut: "⌘C", children: [] },
    { cmdId: "Paste", idPath: "Paste", uiName: "PopupPaste", label: tContextMenuItem("fallback", "Paste", 2, isEnglishLocale() ? "Paste" : "粘贴"), iconUrl: "", shortcut: "⌘V", children: [] }
  ];
}

export function closeOfficialUiFloatingMenus(): void {
  document.getElementById(ACTIVE_SUBMENU_DOM_ID)?.remove();
  document.getElementById(ACTIVE_MENU_DOM_ID)?.remove();
  document.getElementById(ACTIVE_FLOATBAR_DOM_ID)?.remove();
}

function bindGlobalOutsideDismissOnce(): void {
  if (isGlobalDismissBound) return;
  isGlobalDismissBound = true;
  window.addEventListener("mousedown", (mouseEvent) => {
    const targetElement = mouseEvent.target as HTMLElement | null;
    if (!targetElement) return;
    const isInsideMenu = Boolean(
      targetElement.closest(`#${ACTIVE_MENU_DOM_ID}, #${ACTIVE_SUBMENU_DOM_ID}, #${ACTIVE_FLOATBAR_DOM_ID}`)
    );
    if (!isInsideMenu) closeOfficialUiFloatingMenus();
  });
}

export function ensureUiEntriesMenusLoaded(): Promise<UiEntriesContextBundle> {
  bindGlobalOutsideDismissOnce();
  if (cachedEntriesBundle) return Promise.resolve(cachedEntriesBundle);
  if (pendingEntriesPromise) return pendingEntriesPromise;
  pendingEntriesPromise = fetch(ENTRIES_BUNDLE_URL)
    .then((response) => {
      if (!response.ok) {
        const msg = isEnglishLocale() ? `Failed to load context menu bundle (${ENTRIES_BUNDLE_URL}): HTTP ${response.status}` : `加载上下文菜单包失败 (${ENTRIES_BUNDLE_URL}): HTTP ${response.status}`;
        throw new Error(msg);
      }
      return response.json() as Promise<UiEntriesContextBundle>;
    })
    .then((bundleData) => {
      cachedEntriesBundle = bundleData;
      return bundleData;
    })
    .catch((loadError: unknown) => {
      const errorDetail = loadError instanceof Error ? loadError.message : String(loadError);
      console.warn(`上下文菜单包回退至基础剪贴板项: ${errorDetail}`);
      const fallbackBundle: UiEntriesContextBundle = { sourceFiles: [], totalRawUiEntries: 0, menus: {} };
      cachedEntriesBundle = fallbackBundle;
      return fallbackBundle;
    });
  return pendingEntriesPromise;
}

function captureLiveActionTargetState(menuKey: OfficialUiMenuKey): UiActionTargetState {
  const sel = window.getSelection();
  const hasTextSelection = Boolean(sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed);
  const anchorNode = sel && sel.rangeCount > 0 ? sel.anchorNode : null;
  const anchorEl = anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement ?? null;
  const cellEl = anchorEl?.closest<HTMLTableCellElement>("td, th") ?? null;
  const computed = anchorEl ? window.getComputedStyle(anchorEl) : null;
  const sheetTabs = document.querySelectorAll(".et-sheet-tab");
  const hasObjectOrCellTarget = menuKey !== "wo_text" && menuKey !== "pdf_page";

  return {
    hasTextSelection,
    hasObjectOrCellTarget,
    isInsideTable: Boolean(cellEl) || menuKey === "wo_table_cells",
    isMergedCell: Boolean(cellEl && (cellEl.colSpan > 1 || cellEl.rowSpan > 1)),
    isBold: Boolean(computed && (computed.fontWeight === "bold" || Number.parseInt(computed.fontWeight, 10) >= 600)),
    isItalic: computed?.fontStyle === "italic",
    isUnderline: Boolean(computed?.textDecorationLine.includes("underline")),
    isAutoFilterActive: Boolean(document.querySelector(".et-autofilter-badge, [data-et-filtered='1']")),
    isTrackChangesActive: Boolean(document.getElementById("wo-writer-active-page")?.dataset.trackChanges === "1"),
    canDeleteSheet: sheetTabs.length === 0 || sheetTabs.length > 1,
    hasComment: Boolean(anchorEl?.closest("[data-wo-comment], [data-has-comment='1']")),
    hasHyperlink: Boolean(anchorEl?.closest("a[href], [data-has-hyperlink='1']"))
  };
}

function evaluateDynamicEntryVisibility(
  entry: UiContextMenuEntryItem,
  cid: string,
  targetState: UiActionTargetState
): boolean {
  if (cid.includes("Table") && !targetState.isInsideTable && entry.cmdId.endsWith("InTableCellMenu")) {
    return false;
  }
  if (entry.cmdId === "RejectRevision" && entry.idPath.startsWith("Cell.")) {
    return false;
  }
  if ((entry.cmdId === "DeleteComment" || entry.cmdId === "DeleteCommentPopupMenu") && !targetState.hasComment) {
    return false;
  }
  if (entry.cmdId === "EditHyperlink" && !targetState.hasHyperlink) {
    return false;
  }
  if (entry.cmdId === "InsertHyperlinkInPopup" && targetState.hasHyperlink) {
    return false;
  }
  return true;
}

function evaluateCommandTriggerState(
  entry: UiContextMenuEntryItem,
  targetState: UiActionTargetState
): EvaluatedCommandState {
  const cid = entry.nativeCmd || entry.cmdId;
  let isEnabled = true;
  if ((cid === "Cut" || cid === "Copy" || cid === "CopyText") && !targetState.hasObjectOrCellTarget) {
    isEnabled = targetState.hasTextSelection;
  } else if (cid === "DeleteSheet" || entry.cmdId.includes("SheetDelete")) {
    isEnabled = targetState.canDeleteSheet;
  }

  let isChecked = false;
  if (cid === "Bold" || entry.cmdId.startsWith("Bold")) isChecked = targetState.isBold;
  else if (cid === "Italic" || entry.cmdId.startsWith("Italic")) isChecked = targetState.isItalic;
  else if (cid === "Underline" || entry.cmdId.startsWith("Underline")) isChecked = targetState.isUnderline;
  else if (cid.includes("AutoFilter")) isChecked = targetState.isAutoFilterActive;
  else if (cid.includes("TrackChanges")) isChecked = targetState.isTrackChangesActive;

  const isVisible = evaluateDynamicEntryVisibility(entry, cid, targetState);
  return { isEnabled, isChecked, isVisible };
}

function createMenuIconOrCheckNode(
  iconUrl: string,
  isChecked: boolean,
  cmdId = "",
  label = ""
): HTMLElement | SVGSVGElement {
  if (isChecked) {
    const checkBadge = document.createElement("span");
    checkBadge.textContent = "✓";
    checkBadge.style.cssText = "display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;font-size:12px;font-weight:700;color:#d93026;flex-shrink:0;";
    return checkBadge;
  }
  if (iconUrl || cmdId) {
    return createOfficeIconNode({ iconUrl, commandId: cmdId, label, sizePx: 15 });
  }
  const blankSlot = document.createElement("span");
  blankSlot.style.cssText = "display:inline-block;width:15px;height:15px;flex-shrink:0;";
  return blankSlot;
}

function renderChildSubmenuPanel(
  anchorButton: HTMLElement,
  childItems: UiContextMenuEntryItem[],
  targetState: UiActionTargetState,
  onTriggerCommand: (cmdId: string, label: string) => void
): void {
  document.getElementById(ACTIVE_SUBMENU_DOM_ID)?.remove();
  const anchorRect = anchorButton.getBoundingClientRect();
  const subPanel = document.createElement("div");
  subPanel.id = ACTIVE_SUBMENU_DOM_ID;
  subPanel.className = "wo-popup-menu";
  subPanel.dataset.woFindIgnore = "1";
  const fitsRight = anchorRect.right + MENU_ESTIMATED_WIDTH_PX < window.innerWidth - MENU_VIEWPORT_PADDING_PX;
  const leftPos = fitsRight ? anchorRect.right - 2 : Math.max(MENU_VIEWPORT_PADDING_PX, anchorRect.left - MENU_ESTIMATED_WIDTH_PX);
  const topPos = Math.min(anchorRect.top, window.innerHeight - childItems.length * MENU_ITEM_HEIGHT_PX - 20);
  subPanel.style.left = `${leftPos}px`;
  subPanel.style.top = `${Math.max(MENU_VIEWPORT_PADDING_PX, topPos)}px`;
  subPanel.style.zIndex = "10020";

  for (let idx = 0; idx < childItems.length; idx += 1) {
    const subEntry = childItems[idx];
    const evalState = evaluateCommandTriggerState(subEntry, targetState);
    if (!evalState.isVisible) continue;
    const localLabel = tContextMenuItem("sub", subEntry.cmdId, idx, subEntry.label);
    const itemBtn = createSingleMenuRowButton({ ...subEntry, label: localLabel }, false, evalState, () => {
      closeOfficialUiFloatingMenus();
      onTriggerCommand(subEntry.cmdId, localLabel);
    });
    subPanel.appendChild(itemBtn);
  }
  document.body.appendChild(subPanel);
}

function createSingleMenuRowButton(
  entry: UiContextMenuEntryItem,
  hasSubmenu: boolean,
  evalState: EvaluatedCommandState,
  onClickAction: () => void
): HTMLButtonElement {
  const rowBtn = document.createElement("button");
  rowBtn.type = "button";
  rowBtn.className = "wo-popup-item";
  rowBtn.disabled = !evalState.isEnabled;
  rowBtn.title = `${entry.label} (${entry.idPath})`;
  if (!evalState.isEnabled) {
    rowBtn.style.opacity = "0.45";
    rowBtn.style.cursor = "not-allowed";
  }

  const leftWrap = document.createElement("span");
  leftWrap.className = "wo-popup-item-left";
  leftWrap.style.cssText = "display:inline-flex;align-items:center;gap:8px;";
  leftWrap.appendChild(createMenuIconOrCheckNode(entry.iconUrl, evalState.isChecked, entry.cmdId, entry.label));
  const textSpan = document.createElement("span");
  textSpan.textContent = entry.label;
  leftWrap.appendChild(textSpan);

  const rightSpan = document.createElement("span");
  rightSpan.className = "wo-popup-shortcut";
  rightSpan.textContent = hasSubmenu ? "▸" : entry.shortcut;

  rowBtn.append(leftWrap, rightSpan);
  rowBtn.addEventListener("mousedown", (mouseEv) => mouseEv.preventDefault());
  if (evalState.isEnabled) rowBtn.addEventListener("click", onClickAction);
  return rowBtn;
}

const EXTRA_CN_TO_EN_MAP: Readonly<Record<string, string>> = {
  "取消超链接": "Remove Hyperlink",
  "隐藏行": "Hide Rows",
  "取消隐藏行": "Unhide Rows",
  "隐藏列": "Hide Columns",
  "取消隐藏列": "Unhide Columns",
  "刷新数据透视表": "Refresh PivotTable",
  "显示字段列表": "Show Field List",
  "切换表格汇总行": "Toggle Total Row",
  "切换镶边行": "Toggle Banded Rows"
};

function appendCustomExtraEntries(
  menuContainer: HTMLElement,
  extraEntries: Array<{ cmdId: string; label: string; badge?: string }>,
  onTriggerCommand: (cmdId: string, label: string) => void
): void {
  if (extraEntries.length === 0) return;
  const divider = document.createElement("div");
  divider.className = "wo-popup-divider";
  menuContainer.appendChild(divider);
  const enabledState: EvaluatedCommandState = { isEnabled: true, isChecked: false, isVisible: true };
  for (const extraItem of extraEntries) {
    const dispLabel = isEnglishLocale() ? (EXTRA_CN_TO_EN_MAP[extraItem.label] ?? extraItem.label) : extraItem.label;
    const syntheticEntry: UiContextMenuEntryItem = {
      cmdId: extraItem.cmdId,
      idPath: extraItem.cmdId,
      uiName: extraItem.cmdId,
      label: dispLabel,
      iconUrl: "",
      shortcut: extraItem.badge ?? "",
      children: []
    };
    const rowBtn = createSingleMenuRowButton(syntheticEntry, false, enabledState, () => {
      closeOfficialUiFloatingMenus();
      onTriggerCommand(extraItem.cmdId, dispLabel);
    });
    menuContainer.appendChild(rowBtn);
  }
}

export function showOfficialUiContextMenu(
  menuKey: OfficialUiMenuKey,
  clientX: number,
  clientY: number,
  onTriggerCommand: (cmdId: string, label: string) => void,
  extraTopEntries: Array<{ cmdId: string; label: string; badge?: string }> = [],
  explicitStateOverride?: Partial<UiActionTargetState>
): void {
  void ensureUiEntriesMenusLoaded().then((bundleData) => {
    closeOfficialUiFloatingMenus();
    const targetState: UiActionTargetState = { ...captureLiveActionTargetState(menuKey), ...explicitStateOverride };
    const menuSpec = bundleData.menus[menuKey];
    const items = menuSpec?.items.length ? menuSpec.items : getFallbackClipboardItems();

    const menuEl = document.createElement("div");
    menuEl.id = ACTIVE_MENU_DOM_ID;
    menuEl.className = "wo-popup-menu";
    menuEl.dataset.woFindIgnore = "1";
    menuEl.style.minWidth = `${MENU_ESTIMATED_WIDTH_PX}px`;
    menuEl.style.zIndex = "10015";
    appendCustomExtraEntries(menuEl, extraTopEntries, onTriggerCommand);

    for (let idx = 0; idx < items.length; idx += 1) {
      const entryItem = items[idx];
      const evalState = evaluateCommandTriggerState(entryItem, targetState);
      if (!evalState.isVisible) continue;
      const hasChildren = entryItem.children.length > 0;
      const rawLocalLabel = tContextMenuItem(menuKey, entryItem.cmdId, idx, entryItem.label);
      const localLabel =
        entryItem.cmdId === "InsertComment" && targetState.hasComment
          ? t("et.contextMenu.editComment")
          : rawLocalLabel;
      const itemBtn = createSingleMenuRowButton({ ...entryItem, label: localLabel }, hasChildren, evalState, () => {
        if (hasChildren) renderChildSubmenuPanel(itemBtn, entryItem.children, targetState, onTriggerCommand);
        else { closeOfficialUiFloatingMenus(); onTriggerCommand(entryItem.cmdId, localLabel); }
      });
      itemBtn.addEventListener("mouseenter", () => {
        if (hasChildren && evalState.isEnabled) renderChildSubmenuPanel(itemBtn, entryItem.children, targetState, onTriggerCommand);
        else document.getElementById(ACTIVE_SUBMENU_DOM_ID)?.remove();
      });
      menuEl.appendChild(itemBtn);
    }

    const estHeight = (items.length + extraTopEntries.length + 1) * MENU_ITEM_HEIGHT_PX + 16;
    menuEl.style.left = `${Math.min(clientX, window.innerWidth - MENU_ESTIMATED_WIDTH_PX - MENU_VIEWPORT_PADDING_PX)}px`;
    menuEl.style.top = `${Math.max(MENU_VIEWPORT_PADDING_PX, Math.min(clientY, window.innerHeight - estHeight))}px`;
    document.body.appendChild(menuEl);
  });
}

function createFloatBarIconButton(
  label: string,
  iconUrl: string,
  tooltipText: string,
  isChecked: boolean,
  onClick: () => void,
  cmdId = ""
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = isChecked ? "wo-mini-btn active" : "wo-mini-btn";
  btn.title = tooltipText;
  if (isChecked) btn.style.background = "var(--active-bg)";
  btn.appendChild(
    createOfficeIconNode({
      iconUrl,
      commandId: cmdId || label,
      label: tooltipText || label,
      sizePx: 14
    })
  );
  btn.addEventListener("mousedown", (mouseEv) => mouseEv.preventDefault());
  btn.addEventListener("click", onClick);
  return btn;
}

function appendFloatBarActionButtons(
  floatBar: HTMLElement,
  iconByCmd: Readonly<Record<string, string>>,
  liveState: UiActionTargetState,
  onTriggerCommand: (cmdId: string, payload?: string, label?: string) => void
): void {
  const growLbl = t("shell.overlays.floatGrowFont");
  const shrinkLbl = t("shell.overlays.floatShrinkFont");
  const boldLbl = t("shell.overlays.floatBold");
  const italicLbl = t("shell.overlays.floatItalic");
  const underLbl = t("shell.overlays.floatUnderline");
  const highTip = t("shell.overlays.floatHighlightTip");
  const colorLbl = t("shell.overlays.floatFontColor");
  floatBar.append(
    createFloatBarIconButton("A+", iconByCmd.GrowFontRainbowPopup ?? "", growLbl, false, () => onTriggerCommand("GrowFontRainbow", undefined, growLbl), "GrowFontRainbow"),
    createFloatBarIconButton("A-", iconByCmd.ShrinkFontPopup ?? "", shrinkLbl, false, () => onTriggerCommand("ShrinkFontRainbow", undefined, shrinkLbl), "ShrinkFontRainbow"),
    createFloatBarIconButton("B", iconByCmd.BoldPopup ?? "", boldLbl, liveState.isBold, () => onTriggerCommand("Bold", undefined, boldLbl), "Bold"),
    createFloatBarIconButton("I", iconByCmd.ItalicPopup ?? "", italicLbl, liveState.isItalic, () => onTriggerCommand("Italic", undefined, italicLbl), "Italic"),
    createFloatBarIconButton("U", "", underLbl, liveState.isUnderline, () => onTriggerCommand("Underline", undefined, underLbl), "Underline"),
    createFloatBarIconButton(t("shell.overlays.floatHighlightText"), iconByCmd.HighlightColorPopup ?? "", highTip, false, () => onTriggerCommand("HighlightColor", "#ffec3d", highTip), "HighlightColor"),
    createFloatBarIconButton(t("shell.overlays.floatRedText"), iconByCmd.FontColorPopup ?? "", colorLbl, false, () => onTriggerCommand("FontColor", "#d93026", colorLbl), "FontColor"),
    createFloatBarIconButton(t("shell.overlays.floatTcscText"), "", t("shell.overlays.floatTcscTip"), false, () => onTriggerCommand("SwitchSimplifiedAndTraditionalChinese", undefined, t("shell.overlays.floatTcscLabel")), "SwitchSimplifiedAndTraditionalChinese")
  );
}

export function showOfficialUiFloatBar(
  selectionRect: DOMRect,
  currentFontSizeDisplay: string,
  onTriggerCommand: (cmdId: string, payload?: string, label?: string) => void
): void {
  void ensureUiEntriesMenusLoaded().then((bundleData) => {
    document.getElementById(ACTIVE_FLOATBAR_DOM_ID)?.remove();
    const liveState = captureLiveActionTargetState("wo_floatbar");
    const iconByCmd: Record<string, string> = {};
    for (const item of bundleData.menus.wo_floatbar?.items ?? []) {
      iconByCmd[item.cmdId] = item.iconUrl;
    }

    const floatBar = document.createElement("div");
    floatBar.id = ACTIVE_FLOATBAR_DOM_ID;
    floatBar.className = "wo-mini-toolbar";
    floatBar.dataset.woFindIgnore = "1";
    floatBar.style.top = `${Math.max(MENU_VIEWPORT_PADDING_PX, selectionRect.top - FLOATBAR_OFFSET_TOP_PX)}px`;
    floatBar.style.left = `${Math.min(Math.max(MENU_VIEWPORT_PADDING_PX, selectionRect.left), window.innerWidth - 380)}px`;

    const sizeInput = document.createElement("input");
    sizeInput.type = "text";
    sizeInput.className = "wo-mini-size-input";
    sizeInput.value = currentFontSizeDisplay;
    sizeInput.title = t("shell.overlays.floatFontSizeTitle");
    sizeInput.addEventListener("keydown", (keyEv) => {
      if (keyEv.key === "Enter") {
        keyEv.preventDefault();
        onTriggerCommand("FontSize", sizeInput.value.trim(), t("shell.overlays.floatFontSizeLabel"));
        closeOfficialUiFloatingMenus();
      }
    });
    floatBar.appendChild(sizeInput);
    appendFloatBarActionButtons(floatBar, iconByCmd, liveState, onTriggerCommand);
    document.body.appendChild(floatBar);
  });
}
