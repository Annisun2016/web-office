export interface ContextMenuItemDef {
  kind: "item";
  id: string;
  label: string;
  iconSvg?: Element;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  children?: ContextMenuEntry[];
  onClick?: () => void;
}

export interface ContextMenuSeparatorDef {
  kind: "separator";
  id: string;
}

export type ContextMenuEntry = ContextMenuItemDef | ContextMenuSeparatorDef;

export function ctxItem(
  id: string,
  label: string,
  iconSvg: Element | undefined,
  onClick?: () => void,
  extra?: Partial<Pick<ContextMenuItemDef, "shortcut" | "danger" | "disabled" | "children">>
): ContextMenuItemDef {
  return { kind: "item", id, label, iconSvg, onClick, ...extra };
}

export function ctxSep(id: string): ContextMenuSeparatorDef {
  return { kind: "separator", id };
}

export interface ContextMenuOptions {
  headerEl?: HTMLElement;
  minWidthPx?: number;
}

const VIEWPORT_MARGIN_PX = 10;
const ANCHOR_GAP_PX = 6;
const MIN_SUBMENU_SIDE_PX = 120;
const DEFAULT_MENU_MIN_WIDTH_PX = 188;
const submenuChildClosers = new WeakMap<HTMLElement, () => void>();
const submenuParentLinks = new WeakMap<HTMLElement, { triggerBtn: HTMLButtonElement; closeSelf: () => void }>();
let activeCleanup: (() => void) | null = null;
let activeAnchorEl: HTMLElement | null = null;

export function closeActiveContextMenu(): void {
  activeAnchorEl = null;
  if (activeCleanup) {
    const fn = activeCleanup;
    activeCleanup = null;
    fn();
  }
}

function measureMenuDimensions(menuEl: HTMLElement): { width: number; height: number } {
  const rect = menuEl.getBoundingClientRect();
  const width = menuEl.offsetWidth > 0 ? menuEl.offsetWidth : rect.width;
  const height = menuEl.offsetHeight > 0 ? menuEl.offsetHeight : rect.height;
  return { width, height };
}

export function openContextMenuAt(
  posX: number,
  posY: number,
  entries: readonly ContextMenuEntry[],
  options: ContextMenuOptions = {}
): void {
  closeActiveContextMenu();
  const normalized = trimRedundantSeparators(entries);
  if (normalized.length === 0 && !options.headerEl) return;

  const rootMenu = buildMenuContainer(normalized, options);
  const previousFocusEl = asMenuFocusElement(document.activeElement);
  document.body.appendChild(rootMenu);
  const menuSize = measureMenuDimensions(rootMenu);
  const flippedLeft = posX + menuSize.width + VIEWPORT_MARGIN_PX > window.innerWidth && posX - menuSize.width >= VIEWPORT_MARGIN_PX
    ? posX - menuSize.width
    : posX;
  const flippedTop = posY + menuSize.height + VIEWPORT_MARGIN_PX > window.innerHeight && posY - menuSize.height >= VIEWPORT_MARGIN_PX
    ? posY - menuSize.height
    : posY;
  positionMenuWithinViewport(rootMenu, flippedLeft, flippedTop);
  registerGlobalDismissHandlers(rootMenu, null, previousFocusEl);
  focusFirstEnabledMenuItem(rootMenu);
}

export function openPopoverMenuForAnchor(
  anchorEl: HTMLElement,
  entries: readonly ContextMenuEntry[],
  placement: "top-left" | "bottom-right" | "bottom-left" = "bottom-right",
  options: ContextMenuOptions = {}
): void {
  if (activeAnchorEl === anchorEl && activeCleanup !== null) {
    closeActiveContextMenu();
    return;
  }
  closeActiveContextMenu();
  const normalized = trimRedundantSeparators(entries);
  if (normalized.length === 0 && !options.headerEl) return;

  const rootMenu = buildMenuContainer(normalized, options);
  const previousFocusEl = asMenuFocusElement(document.activeElement) ?? anchorEl;
  document.body.appendChild(rootMenu);
  activeAnchorEl = anchorEl;
  const rect = anchorEl.getBoundingClientRect();
  const menuSize = measureMenuDimensions(rootMenu);
  const coords = resolveAnchorCoordinates(rect, menuSize, placement);
  positionMenuWithinViewport(rootMenu, coords.left, coords.top);
  registerGlobalDismissHandlers(rootMenu, anchorEl, previousFocusEl);
  focusFirstEnabledMenuItem(rootMenu);
}

function resolveAnchorCoordinates(
  anchorRect: DOMRect,
  menuSize: { width: number; height: number },
  placement: "top-left" | "bottom-right" | "bottom-left"
): { left: number; top: number } {
  const spaceBelow = window.innerHeight - anchorRect.bottom - VIEWPORT_MARGIN_PX;
  const spaceAbove = anchorRect.top - VIEWPORT_MARGIN_PX;
  if (placement === "top-left") {
    const canFitAbove = menuSize.height + ANCHOR_GAP_PX <= spaceAbove || spaceAbove >= spaceBelow;
    const top = canFitAbove ? anchorRect.top - menuSize.height - ANCHOR_GAP_PX : anchorRect.bottom + ANCHOR_GAP_PX;
    return { left: anchorRect.left, top };
  }
  const shouldFlipUp = menuSize.height + ANCHOR_GAP_PX > spaceBelow && spaceAbove > spaceBelow;
  const top = shouldFlipUp ? anchorRect.top - menuSize.height - ANCHOR_GAP_PX : anchorRect.bottom + ANCHOR_GAP_PX;
  const left = placement === "bottom-left" ? anchorRect.left : anchorRect.right - menuSize.width;
  return { left, top };
}

function trimRedundantSeparators(entries: readonly ContextMenuEntry[]): ContextMenuEntry[] {
  const result: ContextMenuEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "separator") {
      if (result.length === 0 || result[result.length - 1]?.kind === "separator") continue;
    }
    result.push(entry);
  }
  if (result[result.length - 1]?.kind === "separator") {
    result.pop();
  }
  return result;
}

function buildMenuContainer(
  entries: readonly ContextMenuEntry[],
  options: ContextMenuOptions,
  parentLink?: { triggerBtn: HTMLButtonElement; closeSelf: () => void }
): HTMLElement {
  const menu = document.createElement("div");
  menu.className = "ds-context-menu";
  menu.setAttribute("role", "menu");
  menu.style.left = "0px";
  menu.style.top = "0px";
  if (parentLink) submenuParentLinks.set(menu, parentLink);
  if (options.minWidthPx) menu.style.minWidth = `${options.minWidthPx}px`;
  if (options.headerEl) {
    const headerWrap = document.createElement("div");
    headerWrap.className = "ds-context-header";
    headerWrap.appendChild(options.headerEl);
    menu.appendChild(headerWrap);
  }
  let openSubEl: HTMLElement | null = null;
  let openSubTriggerBtn: HTMLButtonElement | null = null;
  const closeChildSub = (): void => {
    if (openSubTriggerBtn) {
      openSubTriggerBtn.setAttribute("aria-expanded", "false");
      openSubTriggerBtn = null;
    }
    if (!openSubEl) return;
    const currentSub = openSubEl;
    openSubEl = null;
    submenuChildClosers.get(currentSub)?.();
    submenuChildClosers.delete(currentSub);
    submenuParentLinks.delete(currentSub);
    currentSub.remove();
  };
  submenuChildClosers.set(menu, closeChildSub);
  menu.addEventListener("scroll", closeChildSub, { passive: true });
  bindMenuKeyboardNavigation(menu);
  appendMenuEntriesToContainer(menu, entries, closeChildSub, (subEl, triggerBtn) => {
    openSubEl = subEl;
    openSubTriggerBtn = triggerBtn;
  });
  return menu;
}

function appendMenuEntriesToContainer(
  menu: HTMLElement,
  entries: readonly ContextMenuEntry[],
  closeChildSub: () => void,
  registerSub: (subEl: HTMLElement, triggerBtn: HTMLButtonElement) => void
): void {
  for (const entry of entries) {
    if (entry.kind === "separator") {
      menu.appendChild(Object.assign(document.createElement("div"), { className: "ds-context-sep" }));
    } else {
      menu.appendChild(buildMenuItemRow(entry, closeChildSub, registerSub));
    }
  }
}

function asMenuFocusElement(candidate: unknown): HTMLElement | null {
  if (!candidate || typeof candidate !== "object" || !("tagName" in candidate)) return null;
  return candidate as HTMLElement;
}

function collectDirectEnabledMenuItems(menuEl: HTMLElement): HTMLButtonElement[] {
  return Array.from(menuEl.querySelectorAll<HTMLButtonElement>(":scope > .ds-context-item")).filter(
    (btn) => !btn.disabled && !btn.classList.contains("is-disabled")
  );
}

function focusFirstEnabledMenuItem(menuEl: HTMLElement): void {
  const enabledItems = collectDirectEnabledMenuItems(menuEl);
  if (enabledItems.length > 0) {
    enabledItems[0]!.focus?.();
  }
}

function bindMenuKeyboardNavigation(menuEl: HTMLElement): void {
  menuEl.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "ArrowLeft") {
      const parentLink = submenuParentLinks.get(menuEl);
      if (parentLink) {
        ev.preventDefault();
        ev.stopPropagation();
        parentLink.closeSelf();
        parentLink.triggerBtn.focus?.();
      }
      return;
    }
    const items = collectDirectEnabledMenuItems(menuEl);
    if (items.length === 0) return;
    const activeBtn = asMenuFocusElement(document.activeElement) as HTMLButtonElement | null;
    const curIdx = activeBtn ? items.indexOf(activeBtn) : -1;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      ev.stopPropagation();
      const delta = ev.key === "ArrowDown" ? 1 : -1;
      const nextIdx = curIdx < 0 ? (delta > 0 ? 0 : items.length - 1) : (curIdx + delta + items.length) % items.length;
      items[nextIdx]?.focus?.();
      return;
    }
    if (ev.key === "Home" || ev.key === "End") {
      ev.preventDefault();
      ev.stopPropagation();
      items[ev.key === "Home" ? 0 : items.length - 1]?.focus?.();
    }
  });
}

function buildMenuItemRow(
  item: ContextMenuItemDef,
  closeSiblingSub: () => void,
  registerSub: (subEl: HTMLElement, triggerBtn: HTMLButtonElement) => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.ctxId = item.id;
  btn.setAttribute("role", "menuitem");
  btn.className = `ds-context-item${item.danger ? " is-danger" : ""}${item.disabled ? " is-disabled" : ""}`;
  if (item.disabled) {
    btn.setAttribute("aria-disabled", "true");
  }
  if (item.children && item.children.length > 0) {
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
  }
  const left = document.createElement("span");
  left.className = "ds-context-item-left";
  if (item.iconSvg) {
    const iconSlot = document.createElement("span");
    iconSlot.className = "ds-context-icon";
    iconSlot.appendChild(item.iconSvg);
    left.appendChild(iconSlot);
  }
  const labelSpan = document.createElement("span");
  labelSpan.textContent = item.label;
  left.appendChild(labelSpan);
  btn.appendChild(left);
  appendMenuItemTrailing(btn, item);
  bindMenuItemInteractions(btn, item, closeSiblingSub, registerSub);
  return btn;
}

function appendMenuItemTrailing(btn: HTMLButtonElement, item: ContextMenuItemDef): void {
  if (item.children && item.children.length > 0) {
    const caret = document.createElement("span");
    caret.className = "ds-context-caret";
    caret.textContent = "›";
    btn.appendChild(caret);
    return;
  }
  if (item.shortcut) {
    const kbd = document.createElement("span");
    kbd.className = "ds-context-shortcut";
    kbd.textContent = item.shortcut;
    btn.appendChild(kbd);
  }
}

function openChildSubmenuForRow(
  btn: HTMLButtonElement,
  item: ContextMenuItemDef,
  closeSiblingSub: () => void,
  registerSub: (subEl: HTMLElement, triggerBtn: HTMLButtonElement) => void,
  autoFocusFirst: boolean
): void {
  closeSiblingSub();
  if (item.disabled || !item.children || item.children.length === 0) return;
  const subMenu = buildMenuContainer(trimRedundantSeparators(item.children), {}, {
    triggerBtn: btn,
    closeSelf: closeSiblingSub
  });
  subMenu.classList.add("is-submenu");
  document.body.appendChild(subMenu);
  positionSubmenuNextToRow(btn, subMenu);
  btn.setAttribute("aria-expanded", "true");
  registerSub(subMenu, btn);
  if (autoFocusFirst) focusFirstEnabledMenuItem(subMenu);
}

function bindMenuItemInteractions(
  btn: HTMLButtonElement,
  item: ContextMenuItemDef,
  closeSiblingSub: () => void,
  registerSub: (subEl: HTMLElement, triggerBtn: HTMLButtonElement) => void
): void {
  const hasChildren = Boolean(item.children && item.children.length > 0);
  const openSub = (autoFocusFirst: boolean): void =>
    openChildSubmenuForRow(btn, item, closeSiblingSub, registerSub, autoFocusFirst);
  btn.addEventListener("mouseenter", () => openSub(false));
  btn.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "ArrowRight" && hasChildren && !item.disabled) {
      ev.preventDefault();
      ev.stopPropagation();
      openSub(true);
      return;
    }
    if (ev.key === "Enter" || ev.key === " " || ev.code === "Space") {
      ev.preventDefault();
      ev.stopPropagation();
      if (item.disabled) return;
      if (hasChildren) openSub(true);
      else {
        closeActiveContextMenu();
        item.onClick?.();
      }
    }
  });
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (item.disabled) {
      ev.preventDefault();
      return;
    }
    if (hasChildren) return openSub(true);
    closeActiveContextMenu();
    item.onClick?.();
  });
}

function applyMenuWidthCap(menuEl: HTMLElement, maxWidthPx: number): void {
  const safeCap = Math.max(96, Math.floor(maxWidthPx));
  menuEl.style.maxWidth = `${safeCap}px`;
  if (safeCap < DEFAULT_MENU_MIN_WIDTH_PX) {
    menuEl.style.minWidth = `${safeCap}px`;
  }
}

function positionSubmenuNextToRow(rowEl: HTMLElement, subMenu: HTMLElement): void {
  subMenu.style.maxWidth = "";
  subMenu.style.minWidth = "";
  const rowRect = rowEl.getBoundingClientRect();
  const parentMenu = rowEl.closest<HTMLElement>(".ds-context-menu");
  const parentRect = parentMenu ? parentMenu.getBoundingClientRect() : rowRect;
  const subSize = measureMenuDimensions(subMenu);
  const spaceRight = window.innerWidth - parentRect.right - VIEWPORT_MARGIN_PX;
  const spaceLeft = parentRect.left - VIEWPORT_MARGIN_PX;
  if (subSize.width <= spaceRight + 2 || subSize.width <= spaceLeft + 2) {
    const targetLeft = subSize.width <= spaceRight + 2 ? rowRect.right - 2 : rowRect.left - subSize.width + 2;
    const fitsDown = rowRect.top + subSize.height + VIEWPORT_MARGIN_PX <= window.innerHeight;
    const targetTop = fitsDown ? rowRect.top - 5 : Math.max(VIEWPORT_MARGIN_PX, rowRect.bottom - subSize.height + 5);
    positionMenuWithinViewport(subMenu, targetLeft, targetTop);
    return;
  }
  positionConstrainedNarrowSubmenu(rowRect, parentRect, subMenu, subSize, spaceLeft, spaceRight);
}

function positionConstrainedNarrowSubmenu(
  rowRect: DOMRect,
  parentRect: DOMRect,
  subMenu: HTMLElement,
  subSize: { width: number; height: number },
  spaceLeft: number,
  spaceRight: number
): void {
  const preferRight = spaceRight >= spaceLeft;
  const largerSideSpace = Math.max(spaceRight, spaceLeft);
  if (largerSideSpace >= MIN_SUBMENU_SIDE_PX) {
    applyMenuWidthCap(subMenu, largerSideSpace);
    const effectiveWidth = Math.min(measureMenuDimensions(subMenu).width, Math.floor(largerSideSpace));
    const targetLeft = preferRight ? parentRect.right : parentRect.left - effectiveWidth;
    const fitsDown = rowRect.top + subSize.height + VIEWPORT_MARGIN_PX <= window.innerHeight;
    const targetTop = fitsDown ? rowRect.top - 4 : Math.max(VIEWPORT_MARGIN_PX, rowRect.bottom - subSize.height + 4);
    positionMenuWithinViewport(subMenu, targetLeft, targetTop, effectiveWidth);
    return;
  }
  const viewportMax = Math.max(96, window.innerWidth - VIEWPORT_MARGIN_PX * 2);
  const cappedWidth = Math.min(Math.floor(subSize.width), viewportMax);
  applyMenuWidthCap(subMenu, cappedWidth);
  const effectiveWidth = Math.min(measureMenuDimensions(subMenu).width, cappedWidth);
  const targetLeft = preferRight ? window.innerWidth - VIEWPORT_MARGIN_PX - effectiveWidth : VIEWPORT_MARGIN_PX;
  const canPlaceBelowRow = rowRect.bottom + 4 + subSize.height + VIEWPORT_MARGIN_PX <= window.innerHeight;
  const targetTop = canPlaceBelowRow ? rowRect.bottom + 4 : Math.max(VIEWPORT_MARGIN_PX, rowRect.top - subSize.height - 4);
  positionMenuWithinViewport(subMenu, targetLeft, targetTop, effectiveWidth);
}

function positionMenuWithinViewport(
  menuEl: HTMLElement,
  rawLeft: number,
  rawTop: number,
  overrideWidthPx?: number
): void {
  const viewportAvailWidth = Math.max(96, window.innerWidth - VIEWPORT_MARGIN_PX * 2);
  let measured = measureMenuDimensions(menuEl);
  if (measured.width > viewportAvailWidth) {
    applyMenuWidthCap(menuEl, viewportAvailWidth);
    measured = measureMenuDimensions(menuEl);
  }
  const effectiveWidth = Math.min(overrideWidthPx ?? measured.width, viewportAvailWidth);
  const maxLeft = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - effectiveWidth - VIEWPORT_MARGIN_PX);
  const maxTop = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - measured.height - VIEWPORT_MARGIN_PX);
  const clampedLeft = Math.min(Math.max(VIEWPORT_MARGIN_PX, rawLeft), maxLeft);
  const clampedTop = Math.min(Math.max(VIEWPORT_MARGIN_PX, rawTop), maxTop);
  menuEl.style.left = `${clampedLeft}px`;
  menuEl.style.top = `${clampedTop}px`;
}

function isTargetInsideContextMenus(target: Node | null): boolean {
  if (!target) return false;
  const menus = document.querySelectorAll(".ds-context-menu");
  for (const node of menus) {
    if (node.contains(target)) return true;
  }
  return false;
}

function tryCloseDeepestOpenSubmenuOnEscape(): boolean {
  const activeEl = asMenuFocusElement(document.activeElement);
  const focusedSub = activeEl && typeof activeEl.closest === "function"
    ? activeEl.closest<HTMLElement>(".ds-context-menu.is-submenu")
    : null;
  const openSubs = document.querySelectorAll<HTMLElement>(".ds-context-menu.is-submenu");
  const targetSub = focusedSub ?? (openSubs.length > 0 ? openSubs[openSubs.length - 1] : null);
  if (!targetSub) return false;
  const parentLink = submenuParentLinks.get(targetSub);
  if (!parentLink) return false;
  parentLink.closeSelf();
  parentLink.triggerBtn.focus?.();
  return true;
}

function registerGlobalDismissHandlers(
  rootMenu: HTMLElement,
  triggerAnchor: HTMLElement | null,
  previousFocusEl: HTMLElement | null
): void {
  const onPointerDown = (ev: MouseEvent): void => {
    const target = ev.target as Node | null;
    if (!target || isTargetInsideContextMenus(target)) return;
    if (triggerAnchor && triggerAnchor.contains(target)) return;
    closeActiveContextMenu();
  };
  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    if (tryCloseDeepestOpenSubmenuOnEscape()) return;
    const hadFocusInMenu = isTargetInsideContextMenus(document.activeElement);
    closeActiveContextMenu();
    const restoreEl = triggerAnchor && triggerAnchor.isConnected ? triggerAnchor : previousFocusEl;
    if (hadFocusInMenu && restoreEl && restoreEl.isConnected && restoreEl !== document.body) {
      restoreEl.focus();
    }
  };
  const onWindowScroll = (ev: Event): void => {
    if (isTargetInsideContextMenus(ev.target as Node | null)) return;
    closeActiveContextMenu();
  };
  const cleanup = (): void => {
    activeAnchorEl = null;
    document.querySelectorAll(".ds-context-menu").forEach((node) => node.remove());
    window.removeEventListener("mousedown", onPointerDown, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", onWindowScroll, true);
    window.removeEventListener("resize", closeActiveContextMenu);
    if (rootMenu.isConnected) rootMenu.remove();
  };
  activeCleanup = cleanup;
  window.addEventListener("mousedown", onPointerDown, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", onWindowScroll, true);
  window.addEventListener("resize", closeActiveContextMenu);
}
