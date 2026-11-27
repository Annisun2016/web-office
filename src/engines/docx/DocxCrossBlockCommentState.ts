import type { DocxCommentEntry, DocxExportContext, DocxImportContext, LiteElement } from "./DocxTypes";
import { findDescendantsByLocal } from "./DocxXmlDom";

export interface PersistentCommentFrameMeta {
  readonly idKey: string;
  readonly commentId: number;
}

interface DocxCommentImportPersistState {
  openFrames: PersistentCommentFrameMeta[];
  closedCommentIds: Set<number>;
  spanContinuationIds: Set<number>;
}

interface ExportSpanBoundaryInfo {
  readonly firstEl: LiteElement;
  readonly lastEl: LiteElement;
  allocatedCommentId?: number;
}

const IMPORT_COMMENT_STATE = new WeakMap<DocxImportContext, DocxCommentImportPersistState>();
const EXPORT_SPAN_MAP = new WeakMap<DocxExportContext, Map<string, ExportSpanBoundaryInfo>>();

export function getDocxCommentImportState(ctx: DocxImportContext): DocxCommentImportPersistState {
  let state = IMPORT_COMMENT_STATE.get(ctx);
  if (!state) {
    state = {
      openFrames: [],
      closedCommentIds: new Set<number>(),
      spanContinuationIds: new Set<number>()
    };
    IMPORT_COMMENT_STATE.set(ctx, state);
  }
  return state;
}

export function clearDocxCommentImportOpenFrames(ctx: DocxImportContext): void {
  const state = IMPORT_COMMENT_STATE.get(ctx);
  if (state) {
    state.openFrames = [];
  }
}

export function preindexExportCommentSpans(rootEl: LiteElement, ctx: DocxExportContext): void {
  const grouped = new Map<string, LiteElement[]>();
  for (const spanEl of findDescendantsByLocal(rootEl, "span")) {
    if (spanEl.getAttribute("data-wo-comment") === null) continue;
    const spanKey = spanEl.getAttribute("data-wo-comment-span-id");
    if (!spanKey) continue;
    const bucket = grouped.get(spanKey) ?? [];
    bucket.push(spanEl);
    grouped.set(spanKey, bucket);
  }
  const boundaryMap = new Map<string, ExportSpanBoundaryInfo>();
  for (const [spanKey, elements] of grouped.entries()) {
    if (elements.length < 2) continue;
    boundaryMap.set(spanKey, {
      firstEl: elements[0]!,
      lastEl: elements[elements.length - 1]!
    });
  }
  if (boundaryMap.size > 0) {
    EXPORT_SPAN_MAP.set(ctx, boundaryMap);
  }
}

export function resolveCrossBlockCommentExportRole(
  el: LiteElement,
  ctx: DocxExportContext,
  allocateFn: () => { commentId: number; entry: DocxCommentEntry }
): { role: "single" } | { role: "start" | "middle" | "end"; commentId: number } {
  const spanKey = el.getAttribute("data-wo-comment-span-id");
  if (!spanKey) return { role: "single" };
  const boundary = EXPORT_SPAN_MAP.get(ctx)?.get(spanKey);
  if (!boundary) return { role: "single" };
  if (boundary.allocatedCommentId === undefined) {
    const allocated = allocateFn();
    boundary.allocatedCommentId = allocated.commentId;
    ctx.comments.push(allocated.entry);
  }
  const commentId = boundary.allocatedCommentId;
  if (el === boundary.firstEl) return { role: "start", commentId };
  if (el === boundary.lastEl) return { role: "end", commentId };
  return { role: "middle", commentId };
}
