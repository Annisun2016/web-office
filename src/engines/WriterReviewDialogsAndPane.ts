/**
 * 审阅选项卡对话框与停靠审阅窗格（修订选项、用户信息、审阅人筛选、使用批注框、审阅时间、审阅窗格）。
 * 控件对象名与界面原文依据见 docs/writer-provenance.json。
 */

import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  collectDistinctReviewersInPage,
  getBalloonTitleConfig,
  getReviewerUserInfo,
  getReviewFilterState,
  getReviewPaneOrientation,
  getTrackChangesStyleConfig,
  isRevisionNodeMatchingFilter,
  jumpToWriterSourceNode,
  setBalloonTitleConfig,
  setReviewerUserInfo,
  setReviewPaneOrientation,
  setTrackChangesStyleConfig,
  syncTrackChangesDynamicStyles,
  updateReviewFilterState,
  type BalloonDisplayMode,
  type ChangedLineBorderKind,
  type DeletionMarkKind,
  type InsertionMarkKind
} from "./WriterReviewConfigStore";

const REVIEWING_PANE_ID = "wo-writer-reviewing-pane";
const CTRL_CSS = "height:26px;padding:0 6px;border:1px solid var(--ribbon-border);border-radius:3px;box-sizing:border-box;font-size:12px;";
const ROW_CSS = "display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;color:var(--text-primary);";

const COLOR_PRESETS: ReadonlyArray<{ labelKey: string; hex: string }> = [
  { labelKey: "writer.review.colorByAuthor", hex: "#d93026" },
  { labelKey: "writer.review.colorBlue", hex: "#1d4ed8" },
  { labelKey: "writer.review.colorGreen", hex: "#15803d" },
  { labelKey: "writer.review.colorPurple", hex: "#7e22ce" },
  { labelKey: "writer.review.colorDarkGray", hex: "#64748b" }
];

function makeSelect<T extends string>(
  name: string,
  options: ReadonlyArray<{ value: T; label: string }>,
  current: T
): HTMLSelectElement {
  const sel = document.createElement("select");
  sel.name = name;
  sel.style.cssText = `${CTRL_CSS}flex:1;`;
  for (const item of options) {
    const opt = document.createElement("option");
    opt.value = item.value;
    opt.textContent = item.label;
    opt.selected = item.value === current;
    sel.appendChild(opt);
  }
  return sel;
}

function makeLabeledRow(labelText: string, ...controls: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = ROW_CSS;
  const span = document.createElement("span");
  span.style.minWidth = "92px";
  span.textContent = labelText;
  row.append(span, ...controls);
  return row;
}

function makeCheckbox(objectName: string, labelText: string, isChecked: boolean): { wrap: HTMLLabelElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.style.cssText = "display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--text-primary);margin-bottom:6px;";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.objectName = objectName;
  input.checked = isChecked;
  wrap.append(input, document.createTextNode(labelText));
  return { wrap, input };
}

interface TrackChangesDialogFields {
  body: HTMLElement;
  insMarkSel: HTMLSelectElement;
  insColorSel: HTMLSelectElement;
  delMarkSel: HTMLSelectElement;
  delColorSel: HTMLSelectElement;
  lineSel: HTMLSelectElement;
  balloonSel: HTMLSelectElement;
  fmtInput: HTMLInputElement;
  connInput: HTMLInputElement;
}

function buildBalloonModeOptions(): ReadonlyArray<{ value: BalloonDisplayMode; label: string }> {
  return [
    { value: "balloon", label: t("writer.review.balloonRevisions") },
    { value: "inline", label: t("writer.review.balloonInline") },
    { value: "mixed", label: t("writer.review.balloonMixed") }
  ];
}

function buildTrackChangesDialogFields(): TrackChangesDialogFields {
  const cur = getTrackChangesStyleConfig();
  const colorOpts = COLOR_PRESETS.map((item) => ({ value: item.hex, label: t(item.labelKey) }));
  const insMarkSel = makeSelect<InsertionMarkKind>("cbxInsertions", [
    { value: "underline", label: t("writer.review.markUnderline") },
    { value: "doubleUnderline", label: t("writer.review.markDoubleUnderline") },
    { value: "strikethrough", label: t("writer.review.markStrikethrough") },
    { value: "colorOnly", label: t("writer.review.markColorOnly") }
  ], cur.insertionMark);
  const insColorSel = makeSelect("cpInsertColor", colorOpts, cur.insertionColor);
  const delMarkSel = makeSelect<DeletionMarkKind>("cbxDeletions", [
    { value: "strikethrough", label: t("writer.review.markStrikethrough") },
    { value: "hidden", label: t("writer.review.markHidden") },
    { value: "colorOnly", label: t("writer.review.markColorOnly") }
  ], cur.deletionMark);
  const delColorSel = makeSelect("cpDeleteColor", colorOpts, cur.deletionColor);
  const lineSel = makeSelect<ChangedLineBorderKind>("cbxChangedLines", [
    { value: "none", label: t("writer.review.borderNone") },
    { value: "left", label: t("writer.review.borderLeft") },
    { value: "right", label: t("writer.review.borderRight") },
    { value: "outside", label: t("writer.review.borderOutside") }
  ], cur.changedLineBorder);
  const balloonSel = makeSelect<BalloonDisplayMode>("cbbUserBallonns", buildBalloonModeOptions(), cur.balloonMode);
  const fmtChk = makeCheckbox("cbTrackFormatSetting", t("writer.review.trackFormatting"), cur.isTrackingFormat);
  const connChk = makeCheckbox("cbLinesConnectingToText", t("writer.review.showConnectingLines"), cur.isConnectingLinesShown);
  const body = document.createElement("div");
  body.append(
    makeLabeledRow(t("writer.review.insertionsLabel"), insMarkSel, insColorSel),
    makeLabeledRow(t("writer.review.deletionsLabel"), delMarkSel, delColorSel),
    makeLabeledRow(t("writer.review.changedLinesLabel"), lineSel),
    makeLabeledRow(t("writer.review.useBalloonsLabel"), balloonSel),
    fmtChk.wrap, document.createElement("br"), connChk.wrap
  );
  return { body, insMarkSel, insColorSel, delMarkSel, delColorSel, lineSel, balloonSel, fmtInput: fmtChk.input, connInput: connChk.input };
}

export function openTrackChangesOptionsDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const cur = getTrackChangesStyleConfig();
  const fields = buildTrackChangesDialogFields();
  openWriterFormDialog({
    title: t("writer.review.optionsTitle"),
    body: fields.body,
    widthPx: 460,
    onConfirm: () => {
      setTrackChangesStyleConfig({
        insertionMark: fields.insMarkSel.value as InsertionMarkKind,
        insertionColor: fields.insColorSel.value,
        deletionMark: fields.delMarkSel.value as DeletionMarkKind,
        deletionColor: fields.delColorSel.value,
        changedLineBorder: fields.lineSel.value as ChangedLineBorderKind,
        changedLineColor: cur.changedLineColor,
        isTrackingFormat: fields.fmtInput.checked,
        balloonMode: fields.balloonSel.value as BalloonDisplayMode,
        isConnectingLinesShown: fields.connInput.checked
      });
      syncTrackChangesDynamicStyles(pageEl);
      onApplied();
      return true;
    }
  });
}

function buildUserInfoFormFields(): {
  body: HTMLElement;
  nameInput: HTMLInputElement;
  initialsInput: HTMLInputElement;
  addrInput: HTMLTextAreaElement;
  useInput: HTMLInputElement;
} {
  const cur = getReviewerUserInfo();
  const nameInput = Object.assign(document.createElement("input"), { type: "text", name: "edUserName", value: cur.userName });
  nameInput.style.cssText = `${CTRL_CSS}flex:1;`;
  const initialsInput = Object.assign(document.createElement("input"), { type: "text", name: "edUserInitials", value: cur.userInitials });
  initialsInput.style.cssText = `${CTRL_CSS}width:96px;`;
  const addrInput = Object.assign(document.createElement("textarea"), { name: "mmMailingAddress", value: cur.mailingAddress, rows: 3 });
  addrInput.style.cssText = "flex:1;padding:6px;border:1px solid #cbd5e1;border-radius:3px;font-size:12px;";
  const useChk = makeCheckbox("cbUsingThisUserInfo", t("writer.review.useInRevisions"), cur.isUsingInRevisions);
  const body = document.createElement("div");
  body.append(
    makeLabeledRow(t("writer.review.userNameLabel"), nameInput),
    makeLabeledRow(t("writer.review.userInitialsLabel"), initialsInput),
    makeLabeledRow(t("writer.review.mailingAddressLabel"), addrInput),
    useChk.wrap
  );
  return { body, nameInput, initialsInput, addrInput, useInput: useChk.input };
}

export function openChangeUserNameDialog(onApplied: () => void): void {
  const fields = buildUserInfoFormFields();
  openWriterFormDialog({
    title: t("writer.review.userInfoTitle"),
    body: fields.body,
    widthPx: 400,
    onConfirm: () => {
      setReviewerUserInfo({
        userName: fields.nameInput.value.trim() || t("writer.common.defaultReviewer"),
        userInitials: fields.initialsInput.value.trim() || t("writer.common.defaultInitials"),
        mailingAddress: fields.addrInput.value.trim(),
        isUsingInRevisions: fields.useInput.checked
      });
      onApplied();
      return true;
    }
  });
}

export function openReviewersFilterDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const authors = collectDistinctReviewersInPage(pageEl);
  const cur = getReviewFilterState().selectedReviewers;
  const body = document.createElement("div");
  body.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const allChk = makeCheckbox("AllReviewers", t("writer.review.allReviewers"), cur === null);
  const itemChecks = authors.map((author) => ({
    author,
    chk: makeCheckbox(`reviewer-${author}`, author, cur === null || cur.has(author))
  }));
  allChk.input.addEventListener("change", () => {
    itemChecks.forEach(({ chk }) => {
      chk.input.checked = allChk.input.checked;
    });
  });
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "shell-action-pill";
  clearBtn.textContent = t("writer.review.clearFilter");
  clearBtn.addEventListener("click", () => {
    allChk.input.checked = true;
    itemChecks.forEach(({ chk }) => {
      chk.input.checked = true;
    });
  });
  body.append(allChk.wrap, ...itemChecks.map((item) => item.chk.wrap), clearBtn);
  openWriterFormDialog({
    title: t("writer.review.reviewersTitle"),
    body,
    widthPx: 320,
    onConfirm: () => {
      const chosen = itemChecks.filter((item) => item.chk.input.checked).map((item) => item.author);
      const isAll = chosen.length === authors.length;
      updateReviewFilterState({ selectedReviewers: isAll ? null : new Set(chosen) });
      syncTrackChangesDynamicStyles(pageEl);
      onApplied();
      return true;
    }
  });
}

export function openUsingBalloonsDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const styleCur = getTrackChangesStyleConfig();
  const titleCur = getBalloonTitleConfig();
  const modeSel = makeSelect<BalloonDisplayMode>("UseBalloonsMode", buildBalloonModeOptions(), styleCur.balloonMode);
  const authorChk = makeCheckbox("ShowBalloonTitleAuthor", t("writer.review.showAuthor"), titleCur.shouldShowAuthor);
  const dateChk = makeCheckbox("ShowBalloonTitleDate", t("writer.review.showDate"), titleCur.shouldShowDate);
  const timeChk = makeCheckbox("ShowBalloonTitleTime", t("writer.review.showTime"), titleCur.shouldShowTime);
  const body = document.createElement("div");
  body.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  body.append(makeLabeledRow(t("writer.review.displayModeLabel"), modeSel), authorChk.wrap, dateChk.wrap, timeChk.wrap);
  openWriterFormDialog({
    title: t("writer.review.balloonsTitle"),
    body,
    widthPx: 380,
    onConfirm: () => {
      setTrackChangesStyleConfig({ ...styleCur, balloonMode: modeSel.value as BalloonDisplayMode });
      setBalloonTitleConfig({
        shouldShowAuthor: authorChk.input.checked,
        shouldShowDate: dateChk.input.checked,
        shouldShowTime: timeChk.input.checked
      });
      syncTrackChangesDynamicStyles(pageEl);
      onApplied();
      return true;
    }
  });
}

export function openReviewTimeFilterDialog(pageEl: HTMLElement, onApplied: () => void): void {
  const cur = getReviewFilterState();
  const startInput = document.createElement("input");
  startInput.type = "date";
  startInput.name = "startDateEdit";
  startInput.value = cur.startDateIso;
  startInput.style.cssText = `${CTRL_CSS}flex:1;`;
  const endInput = document.createElement("input");
  endInput.type = "date";
  endInput.name = "endDateEdit";
  endInput.value = cur.endDateIso;
  endInput.style.cssText = `${CTRL_CSS}flex:1;`;
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "shell-action-pill";
  clearBtn.textContent = t("writer.review.clearFilter");
  clearBtn.addEventListener("click", () => {
    startInput.value = "";
    endInput.value = "";
  });
  const body = document.createElement("div");
  body.append(makeLabeledRow(t("writer.review.startDateLabel"), startInput), makeLabeledRow(t("writer.review.endDateLabel"), endInput), clearBtn);
  openWriterFormDialog({
    title: t("writer.review.reviewTimeTitle"),
    body,
    widthPx: 340,
    onConfirm: () => {
      updateReviewFilterState({ startDateIso: startInput.value, endDateIso: endInput.value });
      syncTrackChangesDynamicStyles(pageEl);
      onApplied();
      return true;
    }
  });
}

function computeReviewSummaryText(pageEl: HTMLElement): string {
  const insCount = pageEl.querySelectorAll("ins.wo-rev-ins").length;
  const delCount = pageEl.querySelectorAll("del.wo-rev-del").length;
  const fmtCount = pageEl.querySelectorAll("[data-wo-rev-format]").length;
  const cmtCount = pageEl.querySelectorAll("[data-wo-comment]").length;
  return t("writer.review.paneSummary", {
    total: insCount + delCount + fmtCount + cmtCount,
    ins: insCount,
    del: delCount,
    fmt: fmtCount,
    cmt: cmtCount
  });
}

function buildReviewPaneSummaryHeader(pageEl: HTMLElement, onClose: () => void, onSwitchDir: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "wo-review-pane-header";
  const topRow = document.createElement("div");
  topRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;";
  const titleEl = Object.assign(document.createElement("strong"), { textContent: t("writer.review.paneTitle") });
  titleEl.dataset.objectName = "ReviewPaneNameLabel";
  const btnGroup = document.createElement("div");
  btnGroup.style.cssText = "display:flex;gap:4px;";
  const dirLabel = getReviewPaneOrientation() === "horizontal" ? t("writer.review.dirVertical") : t("writer.review.dirHorizontal");
  const dirBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: dirLabel });
  dirBtn.addEventListener("click", onSwitchDir);
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "×" });
  closeBtn.dataset.objectName = "ReviewPaneCloseBtn";
  closeBtn.addEventListener("click", onClose);
  btnGroup.append(dirBtn, closeBtn);
  topRow.append(titleEl, btnGroup);
  const summaryEl = Object.assign(document.createElement("div"), { textContent: computeReviewSummaryText(pageEl) });
  summaryEl.style.cssText = "color:var(--text-secondary);line-height:1.6;";
  wrap.append(topRow, summaryEl);
  return wrap;
}

function buildReviewPaneItemList(pageEl: HTMLElement): HTMLElement {
  const listEl = document.createElement("div");
  listEl.style.cssText = "flex:1;overflow:auto;padding:8px 12px;font-size:12px;display:flex;flex-direction:column;gap:6px;";
  const nodes = Array.from(pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del")).filter(isRevisionNodeMatchingFilter);
  for (const revNode of nodes) {
    const item = document.createElement("div");
    item.className = "wo-review-pane-item";
    const isIns = revNode.tagName.toLowerCase() === "ins";
    const author = revNode.dataset.revAuthor ?? t("writer.common.defaultReviewer");
    const tagText = isIns ? t("writer.review.itemInsertTag") : t("writer.review.itemDeleteTag");
    item.textContent = t("writer.review.itemEntry", { tag: tagText, author, text: (revNode.textContent ?? "").slice(0, 40) });
    item.addEventListener("click", () => jumpToWriterSourceNode(revNode));
    listEl.appendChild(item);
  }
  for (const cmNode of Array.from(pageEl.querySelectorAll<HTMLElement>("[data-wo-comment]"))) {
    const item = document.createElement("div");
    item.className = "wo-review-pane-item is-comment";
    const author = cmNode.dataset.revAuthor ?? cmNode.dataset.commentAuthor ?? t("writer.common.defaultReviewer");
    const txt = cmNode.dataset.commentText ?? cmNode.dataset.woCommentText ?? cmNode.textContent ?? "";
    item.textContent = t("writer.review.itemEntry", { tag: t("writer.proofingDlg.commentCardTag"), author, text: txt.slice(0, 40) });
    item.addEventListener("click", () => jumpToWriterSourceNode(cmNode));
    listEl.appendChild(item);
  }
  return listEl;
}

/** 渲染停靠的垂直或水平「审阅窗格」。 */
export function syncWriterDockReviewingPane(pageEl: HTMLElement): void {
  document.getElementById(REVIEWING_PANE_ID)?.remove();
  const orientation = getReviewPaneOrientation();
  if (orientation === "none") return;
  const viewportEl = pageEl.parentElement;
  const outerHost = viewportEl?.parentElement;
  if (!viewportEl || !outerHost) return;
  const pane = document.createElement("aside");
  pane.id = REVIEWING_PANE_ID;
  pane.dataset.woFindIgnore = "1";
  pane.dataset.orientation = orientation;
  pane.style.cssText =
    orientation === "horizontal"
      ? "position:sticky;bottom:0;width:100%;height:180px;display:flex;flex-direction:column;z-index:12;"
      : "width:280px;min-width:260px;display:flex;flex-direction:column;overflow:hidden;";
  const closePane = (): void => {
    setReviewPaneOrientation("none");
    pane.remove();
  };
  const toggleOrientation = (): void => {
    setReviewPaneOrientation(orientation === "vertical" ? "horizontal" : "vertical");
    syncWriterDockReviewingPane(pageEl);
  };
  pane.append(buildReviewPaneSummaryHeader(pageEl, closePane, toggleOrientation), buildReviewPaneItemList(pageEl));
  if (orientation === "horizontal") viewportEl.appendChild(pane);
  else outerHost.insertBefore(pane, viewportEl);
}

function toggleReviewPaneByCmd(pageEl: HTMLElement, normCmd: string, onApplied: () => void): boolean {
  if (normCmd === "reviewpane" || normCmd === "verticalreviewpane" || normCmd === "vertreviewpane") {
    setReviewPaneOrientation(getReviewPaneOrientation() === "vertical" ? "none" : "vertical");
    syncWriterDockReviewingPane(pageEl);
    onApplied();
    return true;
  }
  if (normCmd === "horizontalreviewpane" || normCmd === "horzreviewpane") {
    setReviewPaneOrientation(getReviewPaneOrientation() === "horizontal" ? "none" : "horizontal");
    syncWriterDockReviewingPane(pageEl);
    onApplied();
    return true;
  }
  return false;
}

function applyBalloonCascadeOrReviewerAll(pageEl: HTMLElement, normCmd: string, onApplied: () => void): boolean {
  if (normCmd === "allreviewers") {
    updateReviewFilterState({ selectedReviewers: null });
    syncTrackChangesDynamicStyles(pageEl);
    onApplied();
    return true;
  }
  if (
    normCmd === "showallrevisionsinballoons" ||
    normCmd === "showallrevisionsinline" ||
    normCmd === "showonlycommentsandformattinginballoons"
  ) {
    const balloonMode =
      normCmd === "showallrevisionsinballoons" ? "balloon" : normCmd === "showallrevisionsinline" ? "inline" : "mixed";
    setTrackChangesStyleConfig({ ...getTrackChangesStyleConfig(), balloonMode });
    syncTrackChangesDynamicStyles(pageEl);
    onApplied();
    return true;
  }
  return false;
}

/** 分发审阅选项卡下的修订选项、用户信息、显示标记筛选、批注框、审阅时间与审阅窗格命令。 */
export function dispatchReviewSubCommands(pageEl: HTMLElement, normCmd: string, onApplied: () => void): boolean {
  if (toggleReviewPaneByCmd(pageEl, normCmd, onApplied)) return true;
  if (applyBalloonCascadeOrReviewerAll(pageEl, normCmd, onApplied)) return true;
  if (normCmd === "trackchangesoptions") { openTrackChangesOptionsDialog(pageEl, onApplied); return true; }
  if (normCmd === "changeusername") { openChangeUserNameDialog(onApplied); return true; }
  if (normCmd === "showinsanddel" || normCmd === "showformatchange") {
    const cur = getReviewFilterState();
    const patch = normCmd === "showinsanddel"
      ? { shouldShowInsAndDel: !cur.shouldShowInsAndDel }
      : { shouldShowFormatChange: !cur.shouldShowFormatChange };
    updateReviewFilterState(patch);
    syncTrackChangesDynamicStyles(pageEl);
    onApplied();
    return true;
  }
  if (normCmd === "reviewersmenu" || normCmd === "reviewersmenucopy") { openReviewersFilterDialog(pageEl, onApplied); return true; }
  if (normCmd === "usingballoons") { openUsingBalloonsDialog(pageEl, onApplied); return true; }
  if (normCmd === "reviewtimemenu" || normCmd === "timereviewcmd") { openReviewTimeFilterDialog(pageEl, onApplied); return true; }
  return false;
}
