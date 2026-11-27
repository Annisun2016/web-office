/**
 * 独立左侧停靠「章节导航」侧栏（SectionToolbox）：
 * 按文档 `[data-wo-section-break]` 分节边界列出所有节，提供跳转、字数、横/竖切换、
 * 重命名节、新增下节、复制节、合并到上一节与删除节。
 * 注意：绝不使用 `.ribbon-file-menu-btn` 类名以免影响全局菜单栏选择器。
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { t } from "../i18n";
import { promptAsyncModal } from "./AsyncModalDialog";
import { deleteActiveSectionInPage } from "./WriterThesaurusAndSectionFeatures";
import { selectNodeAndSaveRange } from "./WriterSelectionEngine";

const SECTION_PANE_ID = "wo-writer-section-nav-pane";

interface DocumentSectionSlice {
  index: number;
  title: string;
  orientation: "portrait" | "landscape";
  wordCount: number;
  nodes: HTMLElement[];
  trailingBreak: HTMLElement | null;
}

function collectDocumentSections(pageEl: HTMLElement): DocumentSectionSlice[] {
  const children = Array.from(pageEl.children) as HTMLElement[];
  const sections: DocumentSectionSlice[] = [];
  let bucket: HTMLElement[] = [];
  let curOrientation: "portrait" | "landscape" =
    pageEl.dataset.woOrientation === "landscape" ? "landscape" : "portrait";

  const pushBucket = (brk: HTMLElement | null): void => {
    const idx = sections.length;
    const rawTitle = brk?.dataset.woSectionTitle ?? bucket[0]?.dataset.woSectionTitle;
    const title = rawTitle?.trim() || t("writer.sectionNav.defaultTitle", { num: idx + 1 });
    const text = bucket.map((node) => node.innerText || node.textContent || "").join("").replace(/\s+/g, "");
    sections.push({ index: idx, title, orientation: curOrientation, wordCount: text.length, nodes: bucket, trailingBreak: brk });
    bucket = [];
  };

  for (const child of children) {
    if (child.hasAttribute("data-wo-section-break")) {
      pushBucket(child);
      const nextOri = child.getAttribute("data-wo-section-orientation");
      if (nextOri === "landscape" || nextOri === "portrait") curOrientation = nextOri;
    } else {
      bucket.push(child);
    }
  }
  pushBucket(null);
  return sections;
}

function makeSecActBtn(labelKey: string, handler: () => void): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t(labelKey) });
  btn.style.fontSize = "11px";
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    handler();
  });
  return btn;
}

function appendExtraSectionActions(bar: HTMLElement, pageEl: HTMLElement, sec: DocumentSectionSlice, onMutated: () => void): void {
  bar.appendChild(
    makeSecActBtn("writer.sectionNav.duplicateBtn", () => {
      const brk = Object.assign(document.createElement("div"), { className: "wo-page-break" });
      brk.setAttribute("contenteditable", "false");
      brk.dataset.woPageBreak = "nextPage";
      brk.dataset.woSectionBreak = "1";
      const clones = sec.nodes.map((item) => item.cloneNode(true) as HTMLElement);
      const anchor = sec.trailingBreak ?? sec.nodes[sec.nodes.length - 1];
      if (anchor) anchor.after(brk, ...clones);
      onMutated();
    })
  );
  if (sec.trailingBreak) {
    bar.appendChild(makeSecActBtn("writer.sectionNav.mergePrevBtn", () => { sec.trailingBreak?.remove(); onMutated(); }));
  }
  bar.appendChild(
    makeSecActBtn("writer.sectionNav.deleteBtn", () => {
      if (sec.nodes[0]) selectNodeAndSaveRange(sec.nodes[0]);
      deleteActiveSectionInPage(pageEl);
      onMutated();
    })
  );
}

function buildSectionActionsBar(pageEl: HTMLElement, sec: DocumentSectionSlice, onMutated: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;";
  bar.append(
    makeSecActBtn("writer.sectionNav.renameBtn", () => {
      void promptAsyncModal(t("writer.sectionNav.renamePrompt"), sec.title).then((rawName) => {
        const nextName = rawName?.trim();
        if (!nextName) return;
        const target = sec.trailingBreak ?? sec.nodes[0];
        if (target) target.dataset.woSectionTitle = nextName;
        onMutated();
      });
    }),
    makeSecActBtn("writer.sectionNav.toggleOriBtn", () => {
      const nextOri = sec.orientation === "landscape" ? "portrait" : "landscape";
      if (sec.index === 0) pageEl.dataset.woOrientation = nextOri;
      else {
        const prevSec = collectDocumentSections(pageEl)[sec.index - 1];
        if (prevSec?.trailingBreak) prevSec.trailingBreak.dataset.woSectionOrientation = nextOri;
      }
      onMutated();
    }),
    makeSecActBtn("writer.sectionNav.insertNextBtn", () => {
      const brk = document.createElement("div");
      brk.className = "wo-page-break";
      brk.setAttribute("contenteditable", "false");
      brk.dataset.woPageBreak = "nextPage";
      brk.dataset.woSectionBreak = "1";
      const nextPara = Object.assign(document.createElement("p"), { textContent: t("writer.sectionNav.newSectionBody") });
      const anchor = sec.trailingBreak ?? sec.nodes[sec.nodes.length - 1] ?? pageEl.lastElementChild;
      if (anchor) anchor.after(brk, nextPara);
      else pageEl.append(brk, nextPara);
      onMutated();
    })
  );
  appendExtraSectionActions(bar, pageEl, sec, onMutated);
  return bar;
}

function buildSectionCard(
  pageEl: HTMLElement,
  sec: DocumentSectionSlice,
  onNavigateNode: (node: HTMLElement) => void,
  onMutated: () => void
): HTMLElement {
  const card = document.createElement("div");
  card.dataset.sectionIndex = String(sec.index);
  card.style.cssText = "padding:8px;border:1px solid var(--border-color, #cbd5e1);border-radius:6px;background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);cursor:pointer;";
  const header = document.createElement("div");
  header.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);";
  const oriBadge = document.createElement("span");
  oriBadge.textContent = t(sec.orientation === "landscape" ? "writer.sectionNav.badgeLandscape" : "writer.sectionNav.badgePortrait");
  oriBadge.style.cssText = "font-size:10px;padding:1px 5px;border-radius:3px;background:rgba(59, 130, 246, 0.16);color:#3b82f6;";
  header.append(document.createTextNode(sec.title), oriBadge);
  const stats = Object.assign(document.createElement("div"), {
    textContent: t("writer.sectionNav.wordCountLabel", { count: sec.wordCount }),
    style: "font-size:11px;color:var(--text-secondary, #64748b);margin-top:2px;"
  });
  card.addEventListener("click", () => {
    const target = sec.nodes[0] ?? sec.trailingBreak;
    if (target) {
      selectNodeAndSaveRange(target);
      onNavigateNode(target);
    }
  });
  card.append(header, stats, buildSectionActionsBar(pageEl, sec, onMutated));
  return card;
}

function renderSectionPaneContent(
  pane: HTMLElement,
  pageEl: HTMLElement,
  onNavigateNode: (node: HTMLElement) => void,
  onMutated: () => void
): void {
  pane.replaceChildren();
  const titleBar = document.createElement("div");
  titleBar.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding-bottom:8px;border-bottom:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);font-weight:600;font-size:13px;";
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "×" });
  closeBtn.dataset.objectName = "closeSectionPaneBtn";
  closeBtn.addEventListener("click", () => pane.remove());
  titleBar.append(document.createTextNode(t("writer.sectionNav.paneTitle")), closeBtn);
  const list = document.createElement("div");
  list.style.cssText = "display:flex;flex-direction:column;gap:8px;overflow-y:auto;padding-top:8px;";
  for (const sec of collectDocumentSections(pageEl)) {
    list.appendChild(buildSectionCard(pageEl, sec, onNavigateNode, () => {
      onMutated();
      renderSectionPaneContent(pane, pageEl, onNavigateNode, onMutated);
    }));
  }
  pane.append(titleBar, list);
}

/** 打开或切换独立左侧停靠的「章节导航」侧栏面板（SectionToolbox）。 */
export function toggleWriterSectionNavigationPane(
  pageEl: HTMLElement,
  onNavigateNode: (node: HTMLElement) => void,
  onMutated: () => void
): void {
  const existing = document.getElementById(SECTION_PANE_ID);
  if (existing) {
    existing.remove();
    showCommandExecutionToast(t("writer.sectionNav.closedToast"));
    return;
  }
  const hostContainer = pageEl.closest<HTMLElement>(".writer-workspace-body, .editor-shell-body") ?? pageEl.parentElement ?? document.body;
  const pane = document.createElement("aside");
  pane.id = SECTION_PANE_ID;
  pane.dataset.objectName = "SectionToolbox";
  pane.style.cssText = "position:fixed;left:16px;top:148px;width:248px;max-height:72vh;z-index:80;background:var(--shell-bg, #f8fafc);border:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,0.18);padding:12px;display:flex;flex-direction:column;";
  renderSectionPaneContent(pane, pageEl, onNavigateNode, onMutated);
  hostContainer.appendChild(pane);
  showCommandExecutionToast(t("writer.sectionNav.openedToast"));
}
