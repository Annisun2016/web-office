/**
 * 审阅与修订状态存储及动态样式同步（修订选项、用户信息、显示标记筛选、批注框模式、审阅窗格方向）。
 * 依据见 docs/writer-provenance.json 中 TrackChangesOptions、ChangeUserName、UsingBalloons、ReviewPane 等条目。
 */

import { t } from "../i18n";
import type { ReviewDisplayMode } from "./WriterReviewFilterEngine";

export type { ReviewDisplayMode };
export type InsertionMarkKind = "underline" | "doubleUnderline" | "strikethrough" | "colorOnly";
export type DeletionMarkKind = "strikethrough" | "hidden" | "colorOnly";
export type ChangedLineBorderKind = "none" | "left" | "right" | "outside";
export type BalloonDisplayMode = "balloon" | "inline" | "mixed";
export type ReviewPaneOrientation = "none" | "vertical" | "horizontal";

export interface ReviewerUserInfo {
  userName: string;
  userInitials: string;
  mailingAddress: string;
  isUsingInRevisions: boolean;
}

export interface TrackChangesStyleConfig {
  insertionMark: InsertionMarkKind;
  insertionColor: string;
  deletionMark: DeletionMarkKind;
  deletionColor: string;
  changedLineBorder: ChangedLineBorderKind;
  changedLineColor: string;
  isTrackingFormat: boolean;
  balloonMode: BalloonDisplayMode;
  isConnectingLinesShown: boolean;
}

export interface BalloonTitleConfig {
  shouldShowAuthor: boolean;
  shouldShowDate: boolean;
  shouldShowTime: boolean;
}

export interface ReviewFilterState {
  displayMode: ReviewDisplayMode;
  shouldShowInsAndDel: boolean;
  shouldShowFormatChange: boolean;
  selectedReviewers: Set<string> | null;
  startDateIso: string;
  endDateIso: string;
}

const DYNAMIC_STYLE_ID = "wo-track-changes-dynamic-style";
const DEFAULT_INSERT_COLOR = "#d93026";
const DEFAULT_DELETE_COLOR = "#64748b";
const DEFAULT_LINE_COLOR = "#1d4ed8";

let hasCustomUserInfo = false;

let reviewerUserInfo: ReviewerUserInfo = {
  userName: "",
  userInitials: "",
  mailingAddress: "",
  isUsingInRevisions: true
};

let trackStyleConfig: TrackChangesStyleConfig = {
  insertionMark: "underline",
  insertionColor: DEFAULT_INSERT_COLOR,
  deletionMark: "strikethrough",
  deletionColor: DEFAULT_DELETE_COLOR,
  changedLineBorder: "left",
  changedLineColor: DEFAULT_LINE_COLOR,
  isTrackingFormat: true,
  balloonMode: "balloon",
  isConnectingLinesShown: true
};

let balloonTitleConfig: BalloonTitleConfig = {
  shouldShowAuthor: true,
  shouldShowDate: false,
  shouldShowTime: true
};

let reviewFilterState: ReviewFilterState = {
  displayMode: "all_markup",
  shouldShowInsAndDel: true,
  shouldShowFormatChange: true,
  selectedReviewers: null,
  startDateIso: "",
  endDateIso: ""
};

let activeReviewPaneOrientation: ReviewPaneOrientation = "none";
let writerSourceNodeJumpHandler: ((node: HTMLElement) => boolean | void) | null = null;

export function registerWriterSourceNodeJumpHandler(
  handler: ((node: HTMLElement) => boolean | void) | null
): void {
  writerSourceNodeJumpHandler = handler;
}

export function jumpToWriterSourceNode(node: HTMLElement): void {
  node.classList.add("wo-rev-focused");
  if (typeof window !== "undefined") {
    window.setTimeout(() => {
      node.classList.remove("wo-rev-focused");
    }, 1200);
  }
  if (writerSourceNodeJumpHandler) {
    const handled = writerSourceNodeJumpHandler(node);
    if (handled !== false) {
      return;
    }
  }
  if (typeof node.scrollIntoView === "function") {
    node.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

export function getReviewerUserInfo(): ReviewerUserInfo {
  if (!hasCustomUserInfo) {
    return {
      ...reviewerUserInfo,
      userName: t("writer.common.defaultReviewer"),
      userInitials: t("writer.common.defaultInitials")
    };
  }
  return { ...reviewerUserInfo };
}

export function setReviewerUserInfo(nextInfo: ReviewerUserInfo): void {
  hasCustomUserInfo = true;
  reviewerUserInfo = { ...nextInfo };
}

export function getActiveRevisionAuthorName(): string {
  const defaultReviewer = t("writer.common.defaultReviewer");
  if (!hasCustomUserInfo) return defaultReviewer;
  return reviewerUserInfo.isUsingInRevisions && reviewerUserInfo.userName.trim()
    ? reviewerUserInfo.userName.trim()
    : defaultReviewer;
}

export function getTrackChangesStyleConfig(): TrackChangesStyleConfig {
  return { ...trackStyleConfig };
}

export function setTrackChangesStyleConfig(nextConfig: TrackChangesStyleConfig): void {
  trackStyleConfig = { ...nextConfig };
}

export function getBalloonTitleConfig(): BalloonTitleConfig {
  return { ...balloonTitleConfig };
}

export function setBalloonTitleConfig(nextConfig: BalloonTitleConfig): void {
  balloonTitleConfig = { ...nextConfig };
}

export function getReviewFilterState(): ReviewFilterState {
  return {
    ...reviewFilterState,
    selectedReviewers: reviewFilterState.selectedReviewers ? new Set(reviewFilterState.selectedReviewers) : null
  };
}

export function updateReviewFilterState(patch: Partial<ReviewFilterState>): void {
  reviewFilterState = { ...reviewFilterState, ...patch };
}

export function getReviewPaneOrientation(): ReviewPaneOrientation {
  return activeReviewPaneOrientation;
}

export function setReviewPaneOrientation(orientation: ReviewPaneOrientation): void {
  activeReviewPaneOrientation = orientation;
}

function resolveInsertionDecorationCss(mark: InsertionMarkKind, color: string): string {
  if (mark === "doubleUnderline") return `text-decoration: underline double ${color};`;
  if (mark === "strikethrough") return `text-decoration: line-through ${color};`;
  if (mark === "colorOnly") return "text-decoration: none;";
  return `text-decoration: underline ${color};`;
}

function resolveDeletionDecorationCss(mark: DeletionMarkKind, color: string): string {
  if (mark === "hidden") return "display: none !important;";
  if (mark === "colorOnly") return "text-decoration: none;";
  return `text-decoration: line-through ${color};`;
}

function resolveChangedLineCss(side: ChangedLineBorderKind, color: string): string {
  if (side === "none") return "";
  if (side === "right") return `border-right: 2px solid ${color}; padding-right: 4px;`;
  return `border-left: 2px solid ${color}; padding-left: 4px;`;
}

function buildDynamicStyleSheetText(): string {
  const insDeco = resolveInsertionDecorationCss(trackStyleConfig.insertionMark, trackStyleConfig.insertionColor);
  const delDeco = resolveDeletionDecorationCss(trackStyleConfig.deletionMark, trackStyleConfig.deletionColor);
  const lineCss = resolveChangedLineCss(trackStyleConfig.changedLineBorder, trackStyleConfig.changedLineColor);
  const hideSel = `#wo-writer-active-page.wo-hide-review-markup, #wo-writer-active-page[data-wo-review-display-mode="final"], #wo-writer-active-page[data-wo-review-display-mode="no_markup"], #wo-writer-active-page[data-wo-review-display-mode="original"]`;
  return [
    `#wo-writer-active-page ins.wo-rev-ins { color: ${trackStyleConfig.insertionColor}; ${insDeco} }`,
    `#wo-writer-active-page del.wo-rev-del { color: ${trackStyleConfig.deletionColor}; ${delDeco} }`,
    lineCss ? `#wo-writer-active-page:not(.wo-hide-review-markup) p:has(ins.wo-rev-ins, del.wo-rev-del) { ${lineCss} }` : "",
    `#wo-writer-active-page[data-wo-review-display-mode="simple_markup"] p:has(ins.wo-rev-ins, del.wo-rev-del) { border-left: 2px solid #ef4444 !important; padding-left: 4px; }`,
    `#wo-writer-active-page[data-wo-review-display-mode="simple_markup"] del.wo-rev-del { display: none !important; }`,
    `#wo-writer-active-page[data-wo-review-display-mode="simple_markup"] ins.wo-rev-ins { color: inherit !important; text-decoration: none !important; }`,
    `${hideSel} p { border-left: none !important; border-right: none !important; }`,
    `${hideSel} ins.wo-rev-ins, #wo-writer-active-page.wo-hide-ins-del ins.wo-rev-ins { color: inherit !important; text-decoration: none !important; background: transparent !important; }`,
    `#wo-writer-active-page.wo-hide-review-markup del.wo-rev-del, #wo-writer-active-page[data-wo-review-display-mode="final"] del.wo-rev-del, #wo-writer-active-page[data-wo-review-display-mode="no_markup"] del.wo-rev-del, #wo-writer-active-page.wo-hide-ins-del del.wo-rev-del { display: none !important; }`,
    `#wo-writer-active-page[data-wo-review-display-mode="original"] ins.wo-rev-ins { display: none !important; }`,
    `#wo-writer-active-page[data-wo-review-display-mode="original"] del.wo-rev-del { color: inherit !important; text-decoration: none !important; }`,
    `#wo-writer-active-page.wo-hide-format-change [data-wo-rev-format] { outline: none !important; }`,
    `#wo-writer-active-page [data-wo-rev-filtered="1"] { opacity: 0.25; text-decoration: none !important; }`
  ].join("\n");
}

export function isRevisionNodeMatchingFilter(revNode: HTMLElement): boolean {
  const defaultReviewer = t("writer.common.defaultReviewer");
  const author = (revNode.dataset.revAuthor ?? defaultReviewer).trim() || defaultReviewer;
  if (reviewFilterState.selectedReviewers && !reviewFilterState.selectedReviewers.has(author)) {
    return false;
  }
  const revDate = revNode.dataset.revDate ?? new Date().toISOString().slice(0, 10);
  if (reviewFilterState.startDateIso && revDate < reviewFilterState.startDateIso) return false;
  if (reviewFilterState.endDateIso && revDate > reviewFilterState.endDateIso) return false;
  return true;
}

export function collectDistinctReviewersInPage(pageEl: HTMLElement): string[] {
  const defaultReviewer = t("writer.common.defaultReviewer");
  const authorSet = new Set<string>();
  pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del, [data-wo-comment]").forEach((node) => {
    const author = (node.dataset.revAuthor ?? node.dataset.commentAuthor ?? defaultReviewer).trim() || defaultReviewer;
    authorSet.add(author);
  });
  if (authorSet.size === 0) authorSet.add(getActiveRevisionAuthorName());
  return Array.from(authorSet);
}

/** 将当前修订显示配置与筛选器应用到页面元素与全局动态样式表。 */
export function syncTrackChangesDynamicStyles(pageEl: HTMLElement): void {
  let styleEl = document.getElementById(DYNAMIC_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = DYNAMIC_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = buildDynamicStyleSheetText();
  pageEl.classList.toggle("wo-hide-ins-del", !reviewFilterState.shouldShowInsAndDel);
  pageEl.classList.toggle("wo-hide-format-change", !reviewFilterState.shouldShowFormatChange);
  pageEl.classList.toggle("wo-balloon-inline", trackStyleConfig.balloonMode === "inline");
  pageEl.querySelectorAll<HTMLElement>("ins.wo-rev-ins, del.wo-rev-del").forEach((node) => {
    if (isRevisionNodeMatchingFilter(node)) delete node.dataset.woRevFiltered;
    else node.dataset.woRevFiltered = "1";
  });
}
