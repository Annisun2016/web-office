import { isEnglishLocale } from "../i18n";

export type BookPageTheme = "ivory" | "sepia" | "green" | "night";
export type BookSpreadMode = "two_page" | "single_page";

export interface BookReadingState {
  isActive: boolean;
  currentSpreadIndex: number;
  totalPages: number;
  spreadMode: BookSpreadMode;
  theme: BookPageTheme;
}

export interface BookReadingController {
  getState: () => BookReadingState;
  nextPage: () => boolean;
  prevPage: () => boolean;
  goToSpread: (targetIndex: number) => boolean;
  setSpreadMode: (mode: BookSpreadMode) => void;
  setTheme: (theme: BookPageTheme) => void;
  destroy: () => void;
}

export const BOOK_THEME_CONFIG: Record<
  BookPageTheme,
  { viewportBg: string; pageBg: string; textColor: string; spineShadow: string }
> = {
  ivory: {
    viewportBg: "#2d3748",
    pageBg: "#fdfbf7",
    textColor: "#1a202c",
    spineShadow: "rgba(0, 0, 0, 0.18)"
  },
  sepia: {
    viewportBg: "#3d3226",
    pageBg: "#fbf0d9",
    textColor: "#3d2b1f",
    spineShadow: "rgba(60, 40, 20, 0.22)"
  },
  green: {
    viewportBg: "#1e3329",
    pageBg: "#e2f0d9",
    textColor: "#132b1d",
    spineShadow: "rgba(10, 30, 20, 0.2)"
  },
  night: {
    viewportBg: "#0f172a",
    pageBg: "#1e293b",
    textColor: "#e2e8f0",
    spineShadow: "rgba(0, 0, 0, 0.45)"
  }
};

const OVERLAY_CONTAINER_ID = "wo-writer-book-reading-overlay";

export function calcSpreadPageIndices(
  currentIndex: number,
  totalPages: number,
  mode: BookSpreadMode
): number[] {
  if (totalPages <= 0) return [0];
  const safeCurrent = Math.max(0, Math.min(currentIndex, totalPages - 1));
  if (mode === "single_page") return [safeCurrent];

  const leftIndex = safeCurrent % 2 === 0 ? safeCurrent : safeCurrent - 1;
  const indices: number[] = [leftIndex];
  if (leftIndex + 1 < totalPages) {
    indices.push(leftIndex + 1);
  }
  return indices;
}

export function formatSpreadPageIndicator(
  indices: readonly number[],
  totalPages: number
): string {
  const isEn = isEnglishLocale();
  if (totalPages <= 0) return isEn ? "Page 0" : "第 0 页";
  if (indices.length === 1) {
    return isEn ? `Page ${indices[0] + 1} of ${totalPages}` : `第 ${indices[0] + 1} 页 / 共 ${totalPages} 页`;
  }
  return isEn
    ? `Pages ${indices[0] + 1}-${indices[1] + 1} of ${totalPages}`
    : `第 ${indices[0] + 1}-${indices[1] + 1} 页 / 共 ${totalPages} 页`;
}

export function renderBookThemeCss(theme: BookPageTheme): string {
  const cfg = BOOK_THEME_CONFIG[theme];
  return (
    `background:${cfg.viewportBg};color:${cfg.textColor};`
  );
}

export function renderBookPageCard(
  pageIndex: number,
  pageContentHtml: string,
  theme: BookPageTheme,
  isLeft: boolean,
  isSingle: boolean
): string {
  const cfg = BOOK_THEME_CONFIG[theme];
  const shadowSide = isSingle
    ? "box-shadow:0 8px 30px rgba(0,0,0,0.3);"
    : isLeft
    ? `box-shadow:inset -10px 0 16px -6px ${cfg.spineShadow}, 4px 6px 20px rgba(0,0,0,0.22);`
    : `box-shadow:inset 10px 0 16px -6px ${cfg.spineShadow}, -4px 6px 20px rgba(0,0,0,0.22);`;

  return (
    `<div class="wo-book-page-card ${isLeft ? "is-left" : "is-right"}" data-page-idx="${pageIndex}" ` +
    `style="flex:1;max-width:620px;height:840px;background:${cfg.pageBg};color:${cfg.textColor};` +
    `border-radius:4px;padding:36px 32px;overflow-y:auto;position:relative;${shadowSide}">` +
    `  <div class="wo-book-page-inner">${pageContentHtml}</div>` +
    `  <div style="position:absolute;bottom:14px;left:0;right:0;text-align:center;font-size:11px;opacity:0.6;">- ${pageIndex + 1} -</div>` +
    `</div>`
  );
}

export function renderBookModeHtml(
  state: BookReadingState,
  pageContents: readonly string[]
): string {
  const indices = calcSpreadPageIndices(state.currentSpreadIndex, state.totalPages, state.spreadMode);
  const cardsHtml = indices.map((idx, pos) => {
    const isSingle = indices.length === 1;
    const isLeft = pos === 0 && !isSingle;
    return renderBookPageCard(idx, pageContents[idx] || "", state.theme, isLeft, isSingle);
  }).join("");

  const pageIndicator = formatSpreadPageIndicator(indices, state.totalPages);
  const spineHtml = indices.length === 2
    ? `<div class="wo-book-spine" style="width:12px;height:840px;background:linear-gradient(to right, rgba(0,0,0,0.25), rgba(255,255,255,0.06), rgba(0,0,0,0.25));box-shadow:inset 0 0 6px rgba(0,0,0,0.5);"></div>`
    : "";

  const isEn = isEnglishLocale();
  const modeTitle = isEn ? "📖 Reading Layout · Two-Page Book Mode" : "📖 阅读版式 · 双页书本模式";
  const prevLabel = isEn ? "Previous Spread" : "上一跨页";
  const nextLabel = isEn ? "Next Spread" : "下一跨页";
  const exitLabel = isEn ? "Exit (Esc)" : "退出 (Esc)";

  return (
    `<div class="wo-book-toolbar" style="display:flex;align-items:center;justify-content:space-between;padding:12px 24px;background:rgba(0,0,0,0.4);backdrop-filter:blur(8px);color:#fff;font-size:13px;z-index:10010;">` +
    `  <div style="font-weight:700;">${modeTitle}</div>` +
    `  <div class="wo-book-indicator">${pageIndicator}</div>` +
    `  <div style="display:flex;gap:10px;align-items:center;">` +
    `    <button type="button" class="wo-book-btn-prev" style="border:none;background:#3b82f6;color:#fff;padding:4px 10px;border-radius:4px;cursor:pointer;">${prevLabel}</button>` +
    `    <button type="button" class="wo-book-btn-next" style="border:none;background:#3b82f6;color:#fff;padding:4px 10px;border-radius:4px;cursor:pointer;">${nextLabel}</button>` +
    `    <button type="button" class="wo-book-btn-exit" style="border:none;background:#ef4444;color:#fff;padding:4px 10px;border-radius:4px;cursor:pointer;">${exitLabel}</button>` +
    `  </div>` +
    `</div>` +
    `<div class="wo-book-stage" style="flex:1;display:flex;align-items:center;justify-content:center;gap:0;padding:24px;overflow:hidden;">` +
    `  ${cardsHtml.split("</div>")[0]}</div>${spineHtml}${cardsHtml.includes("is-right") ? cardsHtml.slice(cardsHtml.indexOf('<div class="wo-book-page-card is-right"')) : ""}` +
    `</div>`
  );
}

export function extractPageContentsFromContainer(container: HTMLElement): string[] {
  const pageNodes = container.querySelectorAll<HTMLElement>(".wo-page, .wo-typo-page, [data-page-index]");
  if (pageNodes.length > 0) {
    return Array.from(pageNodes).map((p) => p.innerHTML);
  }
  return [container.innerHTML];
}

export function enterWriterBookReadingMode(
  container: HTMLElement,
  options?: Partial<BookReadingState>
): BookReadingController {
  exitWriterBookReadingMode();
  document.body.classList.add("wo-writer-fullscreen-reading");

  const pageContents = extractPageContentsFromContainer(container);
  const state: BookReadingState = {
    isActive: true,
    currentSpreadIndex: options?.currentSpreadIndex ?? 0,
    totalPages: pageContents.length,
    spreadMode: options?.spreadMode ?? (pageContents.length > 1 ? "two_page" : "single_page"),
    theme: options?.theme ?? "sepia"
  };

  const overlay = document.createElement("div");
  overlay.id = OVERLAY_CONTAINER_ID;
  overlay.className = "wo-writer-book-reading-overlay";
  overlay.style.cssText = `position:fixed;left:0;top:0;right:0;bottom:0;z-index:10000;display:flex;flex-direction:column;${renderBookThemeCss(state.theme)}`;
  document.body.appendChild(overlay);

  const controller: BookReadingController = createBookReadingController(state, overlay, pageContents);
  bindBookControllerEvents(overlay, controller);
  return controller;
}

function createBookReadingController(
  state: BookReadingState,
  overlay: HTMLElement,
  pageContents: readonly string[]
): BookReadingController {
  const render = (): void => {
    overlay.style.cssText = `position:fixed;left:0;top:0;right:0;bottom:0;z-index:10000;display:flex;flex-direction:column;${renderBookThemeCss(state.theme)}`;
    overlay.innerHTML = renderBookModeHtml(state, pageContents);
  };
  const stepPage = (dir: 1 | -1): boolean => {
    const step = (state.spreadMode === "two_page" ? 2 : 1) * dir;
    const nextIdx = state.currentSpreadIndex + step;
    if (dir > 0 ? nextIdx >= state.totalPages : nextIdx < 0) return false;
    state.currentSpreadIndex = Math.max(0, nextIdx);
    render();
    return true;
  };
  const controller: BookReadingController = {
    getState: () => ({ ...state }),
    nextPage: () => stepPage(1),
    prevPage: () => stepPage(-1),
    goToSpread: (targetIndex: number) => {
      if (targetIndex < 0 || targetIndex >= state.totalPages) return false;
      state.currentSpreadIndex = targetIndex;
      render();
      return true;
    },
    setSpreadMode: (mode: BookSpreadMode) => { state.spreadMode = mode; render(); },
    setTheme: (theme: BookPageTheme) => { state.theme = theme; render(); },
    destroy: () => exitWriterBookReadingMode()
  };
  render();
  return controller;
}

let activeBookKeyDownHandler: ((ev: KeyboardEvent) => void) | null = null;

function detachBookKeyDownListener(): void {
  if (activeBookKeyDownHandler && typeof window !== "undefined") {
    window.removeEventListener("keydown", activeBookKeyDownHandler);
  }
  activeBookKeyDownHandler = null;
}

function bindBookControllerEvents(overlay: HTMLElement, controller: BookReadingController): void {
  detachBookKeyDownListener();
  const onKeyDown = (keyEv: KeyboardEvent): void => {
    if (keyEv.key === "Escape") {
      controller.destroy();
    } else if (keyEv.key === "ArrowRight" || keyEv.key === "PageDown" || keyEv.key === " ") {
      controller.nextPage();
      keyEv.preventDefault();
    } else if (keyEv.key === "ArrowLeft" || keyEv.key === "PageUp") {
      controller.prevPage();
      keyEv.preventDefault();
    }
  };
  activeBookKeyDownHandler = onKeyDown;
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
  }

  overlay.addEventListener("click", (clickEv) => {
    const target = clickEv.target as HTMLElement | null;
    if (!target) return;
    if (target.classList.contains("wo-book-btn-prev")) controller.prevPage();
    else if (target.classList.contains("wo-book-btn-next")) controller.nextPage();
    else if (target.classList.contains("wo-book-btn-exit")) {
      controller.destroy();
    }
  });
}

export function exitWriterBookReadingMode(): void {
  detachBookKeyDownListener();
  if (typeof document !== "undefined") {
    document.body?.classList.remove("wo-writer-fullscreen-reading");
    document.getElementById(OVERLAY_CONTAINER_ID)?.remove();
  }
}
