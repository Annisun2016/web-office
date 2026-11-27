const FOCUSABLE_CONTROL_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "[tabindex]"
].join(", ");

function asFocusElement(candidate: unknown): HTMLElement | null {
  if (!candidate || typeof candidate !== "object" || !("tagName" in candidate)) {
    return null;
  }
  return candidate as HTMLElement;
}

function safeElementContains(containerEl: HTMLElement, targetEl: HTMLElement | null): boolean {
  if (!targetEl) return false;
  if (typeof containerEl.contains === "function") return containerEl.contains(targetEl);
  let cursor: HTMLElement | null = targetEl;
  while (cursor) {
    if (cursor === containerEl) return true;
    cursor = cursor.parentElement ?? asFocusElement(cursor.parentNode);
  }
  return false;
}

function isControlEligibleForTabOrder(elem: HTMLElement): boolean {
  if ((elem as HTMLButtonElement).disabled) return false;
  const tag = elem.tagName.toUpperCase();
  if (tag === "INPUT" && ((elem as HTMLInputElement).type || elem.getAttribute("type")) === "hidden") {
    return false;
  }
  if (elem.getAttribute("tabindex") === "-1") return false;
  return true;
}

function isElementVisiblyFocusable(elem: HTMLElement): boolean {
  if (!elem.isConnected || !isControlEligibleForTabOrder(elem)) return false;
  if (typeof elem.closest === "function" && elem.closest("[hidden]")) return false;
  let cursor: HTMLElement | null = elem;
  while (cursor && cursor !== document.body && typeof cursor.style === "object") {
    if (cursor.style.display === "none" || cursor.style.visibility === "hidden") {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const computed = window.getComputedStyle(cursor);
      if (computed.display === "none" || computed.visibility === "hidden") {
        return false;
      }
    }
    cursor = cursor.parentElement ?? asFocusElement(cursor.parentNode);
  }
  return true;
}

export function collectFocusableModalElements(dialogEl: HTMLElement): HTMLElement[] {
  const candidates = Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR));
  return candidates.filter(isElementVisiblyFocusable);
}

function isTopMostBackdrop(backdropEl: HTMLElement): boolean {
  if (typeof document === "undefined") return false;
  const openBackdrops = document.querySelectorAll<HTMLElement>(".ds-modal-backdrop");
  if (openBackdrops.length === 0) return true;
  return openBackdrops[openBackdrops.length - 1] === backdropEl;
}

function handleTrapTabKeydown(ev: KeyboardEvent, backdropEl: HTMLElement, dialogEl: HTMLElement): void {
  if (typeof document === "undefined") return;
  if (ev.key !== "Tab" || !isTopMostBackdrop(backdropEl)) return;
  const focusables = collectFocusableModalElements(dialogEl);
  if (focusables.length === 0) {
    ev.preventDefault();
    dialogEl.tabIndex = -1;
    dialogEl.focus?.();
    return;
  }
  const firstEl = focusables[0]!;
  const lastEl = focusables[focusables.length - 1]!;
  const activeEl = asFocusElement(document.activeElement);
  if (ev.shiftKey) {
    if (!activeEl || !safeElementContains(dialogEl, activeEl) || activeEl === firstEl) {
      ev.preventDefault();
      lastEl.focus?.();
    }
    return;
  }
  if (!activeEl || !safeElementContains(dialogEl, activeEl) || activeEl === lastEl) {
    ev.preventDefault();
    firstEl.focus?.();
  }
}

function restorePreviousFocusSafely(previousFocusEl: HTMLElement | null, hadFocusInsideModal: boolean): void {
  if (typeof document === "undefined") return;
  if (!previousFocusEl || !previousFocusEl.isConnected || previousFocusEl === document.body) return;
  if ((previousFocusEl as HTMLButtonElement).disabled) return;
  const currentActive = document.activeElement;
  if (hadFocusInsideModal || !currentActive || currentActive === document.body) {
    previousFocusEl.focus?.();
  }
}

export function installModalFocusTrap(backdropEl: HTMLElement, dialogEl: HTMLElement): () => void {
  if (typeof document === "undefined") return () => undefined;
  const previousFocusEl = asFocusElement(document.activeElement);
  let isDisposed = false;
  let observer: MutationObserver | null = null;
  const nativeRemove = backdropEl.remove.bind(backdropEl);

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!backdropEl.isConnected) {
      disposeTrap(false);
      return;
    }
    handleTrapTabKeydown(ev, backdropEl, dialogEl);
  };

  const disposeTrap = (hadFocusInside: boolean): void => {
    if (isDisposed) return;
    isDisposed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    observer?.disconnect();
    observer = null;
    restorePreviousFocusSafely(previousFocusEl, hadFocusInside);
  };

  backdropEl.remove = (): void => {
    const activeEl = asFocusElement(document.activeElement);
    const hadFocusInside = safeElementContains(backdropEl, activeEl);
    nativeRemove();
    disposeTrap(hadFocusInside);
  };

  observer = attachBackdropRemovalObserver(backdropEl, () => disposeTrap(true));
  document.addEventListener("keydown", onKeyDown, true);
  scheduleFallbackInitialModalFocus(backdropEl, dialogEl);
  return () => {
    const activeEl = asFocusElement(document.activeElement);
    disposeTrap(safeElementContains(backdropEl, activeEl));
  };
}

function attachBackdropRemovalObserver(backdropEl: HTMLElement, onDetached: () => void): MutationObserver | null {
  if (typeof MutationObserver === "undefined" || typeof Node === "undefined") return null;
  const parentHost = backdropEl.parentNode ?? document.body;
  if (!parentHost || !(parentHost instanceof Node)) return null;
  const obs = new MutationObserver(() => {
    if (!backdropEl.isConnected) {
      onDetached();
    }
  });
  obs.observe(parentHost, { childList: true });
  return obs;
}

function scheduleFallbackInitialModalFocus(backdropEl: HTMLElement, dialogEl: HTMLElement): void {
  queueMicrotask(() => {
    queueMicrotask(() => {
      if (typeof document === "undefined" || !backdropEl.isConnected || !isTopMostBackdrop(backdropEl)) return;
      const activeEl = asFocusElement(document.activeElement);
      if (safeElementContains(dialogEl, activeEl)) return;
      const focusables = collectFocusableModalElements(dialogEl);
      if (focusables.length > 0) {
        focusables[0]!.focus?.();
      }
    });
  });
}
