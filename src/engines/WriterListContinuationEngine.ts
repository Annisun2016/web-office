import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  refreshCustomNumberedListDom,
  refreshOutlineListDom
} from "./OutlineNumberingDom";

export interface ListContinuationResult {
  readonly success: boolean;
  readonly mode: "restart" | "continue" | "setValue";
  readonly resolvedStartValue?: number;
}

export function findEnclosingListAndItem(
  targetEl: HTMLElement | null
): { listElement: HTMLElement; itemElement: HTMLElement | null } | null {
  if (!targetEl) return null;
  const itemElement = targetEl.closest<HTMLElement>("li");
  const listElement = itemElement ? itemElement.parentElement : targetEl.closest<HTMLElement>("ol, ul");
  if (!listElement) return null;
  return { listElement, itemElement };
}

function isHtmlElement(node: Element | null): node is HTMLElement {
  return node !== null && "dataset" in node;
}

export function findPrecedingSiblingList(currentList: HTMLElement): HTMLElement | null {
  let prevSibling = currentList.previousElementSibling;
  while (prevSibling) {
    if (isHtmlElement(prevSibling) && prevSibling.tagName === currentList.tagName) {
      if ((prevSibling.dataset.woList ?? "") === (currentList.dataset.woList ?? "")) {
        return prevSibling;
      }
    }
    prevSibling = prevSibling.previousElementSibling;
  }
  return null;
}

function computeLastTopSequenceOfOrderedList(olEl: HTMLElement): number {
  const directItems = Array.from(olEl.children).filter(
    (childNode): childNode is HTMLElement => isHtmlElement(childNode) && childNode.tagName === "LI"
  );
  const baseStart = Math.max(1, Number.parseInt(olEl.dataset.woListStartAt ?? olEl.getAttribute("start") ?? "1", 10) || 1);
  let seq = baseStart - 1;
  for (const liItem of directItems) {
    const lvl = Math.max(0, Number.parseInt(liItem.dataset.woListLevel ?? "0", 10) || 0);
    if (lvl > 0) continue;
    const explicitVal = liItem.dataset.woListRestart === "1"
      ? Number.parseInt(liItem.dataset.woListStartAt ?? liItem.getAttribute("value") ?? "1", 10)
      : Number.parseInt(liItem.getAttribute("value") ?? "", 10);
    seq = Number.isFinite(explicitVal) && explicitVal >= 1 ? explicitVal : seq + 1;
  }
  return Math.max(0, seq);
}

function setListItemDomValue(liEl: HTMLElement, valNum: number | null): void {
  if (valNum === null) {
    liEl.removeAttribute("value");
    (liEl as HTMLLIElement).value = 0;
  } else {
    liEl.setAttribute("value", String(valNum));
    (liEl as HTMLLIElement).value = valNum;
  }
}

function refreshConventionalOrderedListDom(targetList: HTMLElement): void {
  if (targetList.tagName !== "OL") return;
  const directItems = Array.from(targetList.children).filter(
    (childNode): childNode is HTMLElement => isHtmlElement(childNode) && childNode.tagName === "LI"
  );
  const firstLi = directItems[0];
  const wantsContinue = targetList.dataset.woListContinue === "1" || firstLi?.dataset.woListContinue === "1";
  let baseStart = Math.max(1, Number.parseInt(targetList.dataset.woListStartAt ?? targetList.getAttribute("start") ?? "1", 10) || 1);
  if (wantsContinue) {
    const prevList = findPrecedingSiblingList(targetList);
    if (prevList) {
      baseStart = computeLastTopSequenceOfOrderedList(prevList) + 1;
      const sharedGroup = prevList.dataset.woNumGroupId || `conv_grp_${Date.now()}`;
      prevList.dataset.woNumGroupId = sharedGroup;
      targetList.dataset.woNumGroupId = sharedGroup;
    }
    targetList.dataset.woListContinue = "1";
    targetList.dataset.woListStartAt = String(baseStart);
  }
  if (firstLi?.dataset.woListRestart === "1") {
    baseStart = Math.max(1, Number.parseInt(firstLi.dataset.woListStartAt ?? "1", 10) || 1);
    targetList.dataset.woListStartAt = String(baseStart);
  }
  targetList.setAttribute("start", String(baseStart));
  (targetList as HTMLOListElement).start = baseStart;

  let seq = baseStart - 1;
  directItems.forEach((liEl, itemIdx) => {
    const lvl = Math.max(0, Number.parseInt(liEl.dataset.woListLevel ?? "0", 10) || 0);
    if (lvl > 0) return;
    if (liEl.dataset.woListRestart === "1") {
      seq = Math.max(1, Number.parseInt(liEl.dataset.woListStartAt ?? "1", 10) || 1);
      setListItemDomValue(liEl, itemIdx === 0 ? null : seq);
    } else if (liEl.dataset.woListContinue === "1") {
      seq += 1;
      setListItemDomValue(liEl, null);
    } else {
      const existingVal = Number.parseInt(liEl.getAttribute("value") ?? "", 10);
      seq = Number.isFinite(existingVal) && existingVal >= 1 ? existingVal : seq + 1;
    }
  });
}

function refreshSingleListElement(listEl: HTMLElement): void {
  if (listEl.dataset.woList === "outline") {
    refreshOutlineListDom(listEl);
  } else if (listEl.dataset.woList === "num-custom") {
    refreshCustomNumberedListDom(listEl);
  } else if (listEl.tagName === "OL") {
    refreshConventionalOrderedListDom(listEl);
  }
}

function refreshListDomRecursively(targetList: HTMLElement): void {
  refreshSingleListElement(targetList);
  let nextEl = targetList.nextElementSibling;
  while (nextEl) {
    if (isHtmlElement(nextEl) && nextEl.tagName === targetList.tagName && (nextEl.dataset.woList ?? "") === (targetList.dataset.woList ?? "")) {
      refreshSingleListElement(nextEl);
    }
    nextEl = nextEl.nextElementSibling;
  }
}

export function applyRestartNumberingAt(
  pageEl: HTMLElement,
  targetEl: HTMLElement | null,
  startValue = 1
): ListContinuationResult {
  if (targetEl && !pageEl.contains(targetEl)) return { success: false, mode: "restart" };
  const targetInfo = findEnclosingListAndItem(targetEl);
  if (!targetInfo) return { success: false, mode: "restart" };
  const { listElement, itemElement } = targetInfo;
  const clampedStart = Math.max(1, Math.trunc(startValue));

  if (itemElement) {
    itemElement.dataset.woListRestart = "1";
    itemElement.dataset.woListStartAt = String(clampedStart);
    delete itemElement.dataset.woListContinue;
    if (listElement.firstElementChild === itemElement) {
      listElement.dataset.woListRestart = "1";
      listElement.dataset.woListStartAt = String(clampedStart);
      delete listElement.dataset.woListContinue;
      delete listElement.dataset.woNumGroupId;
    }
  } else {
    listElement.dataset.woListRestart = "1";
    listElement.dataset.woListStartAt = String(clampedStart);
    delete listElement.dataset.woListContinue;
    delete listElement.dataset.woNumGroupId;
  }

  refreshListDomRecursively(listElement);
  showCommandExecutionToast(t("writer.listContinuation.restartedToast", { value: clampedStart }));
  return { success: true, mode: "restart", resolvedStartValue: clampedStart };
}

export function applyContinuePreviousList(
  pageEl: HTMLElement,
  targetEl: HTMLElement | null
): ListContinuationResult {
  if (targetEl && !pageEl.contains(targetEl)) return { success: false, mode: "continue" };
  const targetInfo = findEnclosingListAndItem(targetEl);
  if (!targetInfo) return { success: false, mode: "continue" };
  const { listElement, itemElement } = targetInfo;

  if (itemElement) {
    delete itemElement.dataset.woListRestart;
    delete itemElement.dataset.woListStartAt;
    itemElement.dataset.woListContinue = "1";
    if (listElement.firstElementChild === itemElement) {
      delete listElement.dataset.woListRestart;
      delete listElement.dataset.woListStartAt;
      listElement.dataset.woListContinue = "1";
    }
  } else {
    delete listElement.dataset.woListRestart;
    delete listElement.dataset.woListStartAt;
    listElement.dataset.woListContinue = "1";
  }

  refreshListDomRecursively(listElement);
  showCommandExecutionToast(t("writer.listContinuation.continuedToast"));
  return { success: true, mode: "continue" };
}

export function openSetNumberingValueDialog(
  pageEl: HTMLElement,
  targetEl: HTMLElement | null,
  onCommitted: () => void
): void {
  const targetInfo = findEnclosingListAndItem(targetEl);
  if (!targetInfo) {
    showCommandExecutionToast(t("writer.listContinuation.noListSelectedToast"));
    return;
  }
  const currentStart = Number.parseInt(
    targetInfo.itemElement?.dataset.woListStartAt ?? targetInfo.listElement.dataset.woListStartAt ?? targetInfo.listElement.getAttribute("start") ?? "1",
    10
  ) || 1;

  const valueInput = document.createElement("input");
  valueInput.type = "number";
  valueInput.min = "1";
  valueInput.max = "9999";
  valueInput.value = String(currentStart);
  valueInput.style.cssText = "width:120px;height:28px;border:1px solid #cbd5e1;border-radius:4px;padding:0 8px;font-size:12px;";

  const labelRow = document.createElement("div");
  labelRow.style.cssText = "display:flex;align-items:center;gap:10px;";
  const label = document.createElement("span");
  label.textContent = t("writer.listContinuation.setStartValueLabel");
  labelRow.append(label, valueInput);

  openWriterFormDialog({
    title: t("writer.listContinuation.dialogTitle"),
    dialogId: "wo-set-numbering-value-dialog",
    widthPx: 320,
    body: labelRow,
    onConfirm: () => {
      const parsed = Number.parseInt(valueInput.value, 10);
      const startValue = Number.isFinite(parsed) ? Math.max(1, parsed) : 1;
      applyRestartNumberingAt(pageEl, targetEl, startValue);
      onCommitted();
      return true;
    }
  });
}
