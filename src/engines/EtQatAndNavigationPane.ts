/**
 * 电子表格 (ET) 快捷访问工具栏（QAT）与工作簿结构导航窗格引擎
 * 对齐 17.1 与 shell_bundle.json 中 components.et.quickAccessToolbar / navigationPaneItems
 */

import { t } from "../i18n";
import type { UiSubmenuItem } from "../types/woBundle";
import type { EtSpreadsheetState } from "./EtSpreadsheetCanvas";

export interface IEtNavigationTreeNode {
  id: string;
  category: "sheet" | "namedRange" | "table" | "pivot" | "comment";
  label: string;
  sheetIndex: number;
  targetCoord: string;
}

const DEFAULT_ET_QAT_SPEC: ReadonlyArray<UiSubmenuItem> = [
  { id: "SaveFile", label: "保存", iconUrl: "", shortcut: "Ctrl+S" },
  { id: "PrintToPDF", label: "输出为PDF", iconUrl: "", shortcut: "" },
  { id: "Print2022Dialog", label: "打印", iconUrl: "", shortcut: "Ctrl+P" },
  { id: "Print", label: "打印预览与打印", iconUrl: "", shortcut: "Meta+Alt+P" },
  { id: "Undo", label: "撤销", iconUrl: "", shortcut: "Ctrl+Z" },
  { id: "Redo", label: "重做", iconUrl: "", shortcut: "Ctrl+Y" }
];

const extraPinnedQatCommands: UiSubmenuItem[] = [];
let isEtNavigationPaneVisible = false;

export function isEtNavPaneOpen(): boolean {
  return isEtNavigationPaneVisible;
}

export function setEtNavPaneOpen(shouldOpen: boolean): void {
  isEtNavigationPaneVisible = shouldOpen;
}

export function toggleEtNavPaneOpen(): boolean {
  isEtNavigationPaneVisible = !isEtNavigationPaneVisible;
  return isEtNavigationPaneVisible;
}

export function resolveEtQuickAccessToolbarItems(bundleItems?: readonly UiSubmenuItem[]): UiSubmenuItem[] {
  const base = bundleItems && bundleItems.length > 0 ? [...bundleItems] : [...DEFAULT_ET_QAT_SPEC];
  for (const extra of extraPinnedQatCommands) {
    if (!base.some((existing) => existing.id === extra.id)) {
      base.push(extra);
    }
  }
  return base;
}

export function pinOrUnpinEtQatCommand(item: UiSubmenuItem): boolean {
  const existingIdx = extraPinnedQatCommands.findIndex((cand) => cand.id === item.id);
  if (existingIdx >= 0) {
    extraPinnedQatCommands.splice(existingIdx, 1);
    return false;
  }
  extraPinnedQatCommands.push(item);
  return true;
}

export function collectWorkbookNavigationItems(
  state: EtSpreadsheetState,
  definedNames?: Readonly<Record<string, string>>
): IEtNavigationTreeNode[] {
  const nodes: IEtNavigationTreeNode[] = [];
  state.sheets.forEach((sheetItem, sheetIdx) => {
    if (sheetItem.isHidden) return;
    nodes.push({
      id: `nav-sheet-${sheetIdx}`,
      category: "sheet",
      label: `📄 ${sheetItem.sheetName}`,
      sheetIndex: sheetIdx,
      targetCoord: "A1"
    });
    if (sheetItem.comments) {
      for (const [coord, text] of Object.entries(sheetItem.comments)) {
        nodes.push({
          id: `nav-cmt-${sheetIdx}-${coord}`,
          category: "comment",
          label: `💬 ${sheetItem.sheetName}!${coord}: ${text.slice(0, 14)}`,
          sheetIndex: sheetIdx,
          targetCoord: coord
        });
      }
    }
  });
  if (definedNames) {
    for (const [nameKey, refExpr] of Object.entries(definedNames)) {
      const bangIdx = refExpr.indexOf("!");
      const refSheetName = bangIdx > 0 ? refExpr.slice(0, bangIdx).replace(/^'|'$/g, "") : "";
      const coordPart = (bangIdx > 0 ? refExpr.slice(bangIdx + 1) : refExpr).split(":")[0] || "A1";
      const foundIdx = refSheetName ? state.sheets.findIndex((sh) => sh.sheetName === refSheetName) : state.activeSheetIndex;
      nodes.push({
        id: `nav-name-${nameKey}`,
        category: "namedRange",
        label: `🏷️ ${nameKey} (${refExpr})`,
        sheetIndex: foundIdx >= 0 ? foundIdx : 0,
        targetCoord: coordPart.replace(/\$/g, "")
      });
    }
  }
  return nodes;
}

export function renderEtNavigationPaneDom(
  state: EtSpreadsheetState,
  definedNames: Readonly<Record<string, string>>,
  onJumpToNode: (sheetIndex: number, coord: string) => void,
  onClosePane: () => void
): HTMLElement {
  const aside = Object.assign(document.createElement("aside"), { className: "et-navigation-pane" });
  aside.style.cssText =
    "width:220px;border-right:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #f8fafc);color:var(--text-primary, #1e293b);display:flex;flex-direction:column;font-size:12px;flex-shrink:0;";

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid var(--border-color, #cbd5e1);color:var(--text-primary, #1e293b);font-weight:600;";
  header.textContent = t("et.dialogs.workbookNavTitle");
  const closeBtn = Object.assign(document.createElement("button"), {
    type: "button",
    className: "shell-action-pill",
    textContent: "✕"
  });
  closeBtn.addEventListener("click", onClosePane);
  header.appendChild(closeBtn);

  const listWrap = document.createElement("div");
  listWrap.style.cssText = "padding:6px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;flex:1;";
  for (const nodeItem of collectWorkbookNavigationItems(state, definedNames)) {
    const isActiveSheet = nodeItem.category === "sheet" && nodeItem.sheetIndex === state.activeSheetIndex;
    const itemBtn = Object.assign(document.createElement("button"), {
      type: "button",
      className: isActiveSheet ? "et-nav-node-btn is-active" : "et-nav-node-btn",
      textContent: nodeItem.label
    });
    itemBtn.style.cssText =
      `text-align:left;padding:5px 8px;border:1px solid ${isActiveSheet ? "#3b82f6" : "transparent"};border-radius:4px;background:${isActiveSheet ? "rgba(59, 130, 246, 0.18)" : "transparent"};color:var(--text-primary, #1e293b);cursor:pointer;font-size:12px;font-weight:${isActiveSheet ? "600" : "400"};`;
    itemBtn.addEventListener("click", () => onJumpToNode(nodeItem.sheetIndex, nodeItem.targetCoord));
    listWrap.appendChild(itemBtn);
  }
  aside.append(header, listWrap);
  return aside;
}
