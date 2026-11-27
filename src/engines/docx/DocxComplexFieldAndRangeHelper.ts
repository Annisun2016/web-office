import { getDocxCommentImportState } from "./DocxCrossBlockCommentState";
import type { DocxCommentEntry, DocxImportContext, LiteElement } from "./DocxTypes";
import { escapeXml, findChildByLocal, findDescendantsByLocal, getAttrByLocal } from "./DocxXmlDom";

export interface ComplexFieldFrame {
  stage: "instr" | "result";
  instrChunks: string[];
  preservedMarkers: LiteElement[];
  resultRuns: LiteElement[];
}

export interface RangeSpanFrame {
  kind: "bookmark" | "comment";
  bmId?: string;
  bmName?: string;
  idKey?: string;
  commentId?: number;
  spanKey?: string;
  buffer: string[];
}

export interface InlineContainerSegment {
  html: string;
  closeCommentId?: number;
  closeCommentRawId?: string;
  closeBookmarkId?: string;
}

export interface InlineRangeTracker {
  inlineParts: string[];
  segments: InlineContainerSegment[];
  spanStack: RangeSpanFrame[];
  closedRangeComments: Set<number>;
  outerOpenCommentIds: ReadonlySet<number>;
  outerOpenBookmarkIds: ReadonlySet<string>;
}

function extractFldCharTypesFromNode(nodeEl: LiteElement): string[] {
  if (nodeEl.localName === "r") {
    const fldChar = findChildByLocal(nodeEl, "fldChar");
    const charType = getAttrByLocal(fldChar, "fldCharType");
    return charType ? [charType] : [];
  }
  if (nodeEl.localName === "ins") {
    return findDescendantsByLocal(nodeEl, "fldChar")
      .map((fcEl) => getAttrByLocal(fcEl, "fldCharType") ?? "")
      .filter(Boolean);
  }
  return [];
}

function collectInstrTextFromNode(nodeEl: LiteElement): string {
  if (nodeEl.localName !== "r" && nodeEl.localName !== "ins") return "";
  return findDescendantsByLocal(nodeEl, "instrText")
    .map((itNode) => itNode.textContent)
    .join("");
}

function buildSyntheticFieldElement(frame: ComplexFieldFrame): LiteElement | null {
  const code = frame.instrChunks.join("").trim();
  if (!code) return null;
  const attrs = new Map<string, string>([["w:instr", code]]);
  return {
    kind: "element",
    tagName: "w:fldSimple",
    localName: "fldSimple",
    attrs,
    childNodes: frame.resultRuns,
    children: frame.resultRuns,
    textContent: frame.resultRuns.map((runItem) => runItem.textContent).join(""),
    getAttribute: (attrName: string): string | null => attrs.get(attrName) ?? null
  };
}

function handleClosedFieldFrame(
  closedFrame: ComplexFieldFrame,
  fieldStack: ComplexFieldFrame[],
  outNodes: LiteElement[]
): void {
  const parentFrame = fieldStack[fieldStack.length - 1];
  const code = closedFrame.instrChunks.join("").trim();
  if (!parentFrame) {
    outNodes.push(...closedFrame.preservedMarkers);
    const synth = buildSyntheticFieldElement(closedFrame);
    if (synth) outNodes.push(synth);
    else outNodes.push(...closedFrame.resultRuns);
    return;
  }
  parentFrame.preservedMarkers.push(...closedFrame.preservedMarkers);
  if (parentFrame.stage === "instr") {
    if (code) parentFrame.instrChunks.push(`{ ${code} }`);
  } else {
    const synth = buildSyntheticFieldElement(closedFrame);
    if (synth) parentFrame.resultRuns.push(synth);
    else parentFrame.resultRuns.push(...closedFrame.resultRuns);
  }
}

function applyFldCharTransitions(
  fldTypes: readonly string[],
  fieldStack: ComplexFieldFrame[],
  outNodes: LiteElement[]
): void {
  for (const fldType of fldTypes) {
    if (fldType === "begin") {
      fieldStack.push({ stage: "instr", instrChunks: [], preservedMarkers: [], resultRuns: [] });
    } else if (fldType === "separate" && fieldStack.length > 0) {
      fieldStack[fieldStack.length - 1]!.stage = "result";
    } else if (fldType === "end" && fieldStack.length > 0) {
      handleClosedFieldFrame(fieldStack.pop()!, fieldStack, outNodes);
    }
  }
}

export function preprocessComplexFieldsWithStack(rawChildren: readonly LiteElement[]): LiteElement[] {
  const outNodes: LiteElement[] = [];
  const fieldStack: ComplexFieldFrame[] = [];
  for (const childNode of rawChildren) {
    const fldTypes = extractFldCharTypesFromNode(childNode);
    const activeFrame = fieldStack[fieldStack.length - 1];
    if (!activeFrame) {
      if (fldTypes.includes("begin")) {
        applyFldCharTransitions(fldTypes, fieldStack, outNodes);
      } else {
        outNodes.push(childNode);
      }
      continue;
    }
    if (fldTypes.length > 0) {
      applyFldCharTransitions(fldTypes, fieldStack, outNodes);
      continue;
    }
    const loc = childNode.localName;
    const isRangeMarker =
      loc === "bookmarkStart" ||
      loc === "bookmarkEnd" ||
      loc === "commentRangeStart" ||
      loc === "commentRangeEnd";
    if (activeFrame.stage === "instr") {
      if (isRangeMarker) activeFrame.preservedMarkers.push(childNode);
      const instrPiece = collectInstrTextFromNode(childNode);
      if (instrPiece) activeFrame.instrChunks.push(instrPiece);
    } else {
      activeFrame.resultRuns.push(childNode);
    }
  }
  while (fieldStack.length > 0) {
    handleClosedFieldFrame(fieldStack.pop()!, fieldStack, outNodes);
  }
  return outNodes;
}

export function buildDocxCommentAttrsString(comment: DocxCommentEntry, isPureBadge: boolean): string {
  const safeAuthor = escapeXml(comment.author);
  const safeText = escapeXml(comment.text);
  const attrs: string[] = [
    `data-wo-comment="1"`,
    ...(isPureBadge ? [`data-wo-find-ignore="1"`] : []),
    `data-rev-author="${safeAuthor}"`,
    `data-comment-author="${safeAuthor}"`,
    `data-wo-comment-text="${safeText}"`,
    `data-comment-text="${safeText}"`
  ];
  if (comment.dateIso) {
    const safeDate = escapeXml(comment.dateIso);
    attrs.push(`data-comment-date="${safeDate}"`, `data-rev-time="${safeDate}"`);
  }
  if (comment.isResolved !== undefined) {
    attrs.push(`data-wo-comment-resolved="${comment.isResolved ? "1" : "0"}"`);
  }
  if (comment.repliesJson !== undefined) {
    attrs.push(`data-wo-comment-replies="${escapeXml(comment.repliesJson)}"`);
  }
  if (isPureBadge) attrs.push(`title="${safeText}"`);
  return attrs.join(" ");
}

export function wrapBookmarkSpanHtml(bmName: string, innerHtml: string): string {
  const safeName = escapeXml(bmName);
  return `<span id="${safeName}" data-wo-bookmark="${safeName}">${innerHtml}</span>`;
}

export function wrapCommentSpanHtml(comment: DocxCommentEntry, innerHtml: string, spanKey?: string): string {
  const spanIdAttr = spanKey ? ` data-wo-comment-span-id="${escapeXml(spanKey)}"` : "";
  return `<span ${buildDocxCommentAttrsString(comment, false)}${spanIdAttr} style="background:#fff3cd;border-bottom:2px solid #f59e0b;">${innerHtml}</span>`;
}

function getParentSinkOfFrame(tracker: InlineRangeTracker, frameIdx: number): string[] {
  return frameIdx > 0 ? tracker.spanStack[frameIdx - 1]!.buffer : tracker.inlineParts;
}

function flushInterleavedFramesAbove(
  tracker: InlineRangeTracker,
  hitIdx: number,
  ctx: DocxImportContext
): void {
  for (let i = tracker.spanStack.length - 1; i > hitIdx; i -= 1) {
    const upper = tracker.spanStack[i]!;
    const rawSegment = upper.buffer.join("");
    upper.buffer = [];
    if (!rawSegment) continue;
    const below = tracker.spanStack[i - 1]!;
    if (upper.kind === "comment" && upper.commentId !== undefined) {
      const comment = ctx.commentsById.get(upper.commentId);
      const partKey = upper.spanKey ?? `cm-${upper.commentId}`;
      upper.spanKey = partKey;
      below.buffer.push(comment ? wrapCommentSpanHtml(comment, rawSegment, partKey) : rawSegment);
      tracker.closedRangeComments.add(upper.commentId);
    } else {
      below.buffer.push(rawSegment);
    }
  }
}

function flushTrackerCurrentSegment(tracker: InlineRangeTracker, ctx: DocxImportContext): void {
  for (let i = tracker.spanStack.length - 1; i >= 0; i -= 1) {
    const frame = tracker.spanStack[i]!;
    const rawPart = frame.buffer.join("");
    frame.buffer = [];
    if (!rawPart) continue;
    const sink = getParentSinkOfFrame(tracker, i);
    if (frame.kind === "comment" && frame.commentId !== undefined) {
      const comment = ctx.commentsById.get(frame.commentId);
      const partKey = frame.spanKey ?? `cm-${frame.commentId}`;
      frame.spanKey = partKey;
      sink.push(comment ? wrapCommentSpanHtml(comment, rawPart, partKey) : rawPart);
    } else {
      sink.push(rawPart);
    }
  }
  const chunkHtml = tracker.inlineParts.join("");
  tracker.inlineParts = [];
  if (chunkHtml) tracker.segments.push({ html: chunkHtml });
}

export function closeBookmarkFrameInTracker(
  tracker: InlineRangeTracker,
  bmId: string,
  ctx: DocxImportContext
): void {
  let hitIdx = -1;
  for (let i = tracker.spanStack.length - 1; i >= 0; i -= 1) {
    const frame = tracker.spanStack[i]!;
    if (frame.kind === "bookmark" && frame.bmId === bmId) {
      hitIdx = i;
      break;
    }
  }
  if (hitIdx < 0) {
    if (tracker.outerOpenBookmarkIds.has(bmId)) {
      flushTrackerCurrentSegment(tracker, ctx);
      tracker.segments.push({ html: "", closeBookmarkId: bmId });
    }
    return;
  }
  if (hitIdx < tracker.spanStack.length - 1) {
    flushInterleavedFramesAbove(tracker, hitIdx, ctx);
  }
  const frame = tracker.spanStack[hitIdx]!;
  tracker.spanStack.splice(hitIdx, 1);
  const inner = frame.buffer.join("");
  getParentSinkOfFrame(tracker, hitIdx).push(frame.bmName ? wrapBookmarkSpanHtml(frame.bmName, inner) : inner);
}

function clearPersistentCommentEntry(ctx: DocxImportContext, commentId: number, rawId: string): boolean {
  const persist = getDocxCommentImportState(ctx);
  const hadCont = persist.spanContinuationIds.has(commentId);
  persist.openFrames = persist.openFrames.filter((item) => item.commentId !== commentId && item.idKey !== rawId);
  persist.spanContinuationIds.delete(commentId);
  persist.closedCommentIds.add(commentId);
  return hadCont;
}

export function closeCommentFrameInTracker(
  tracker: InlineRangeTracker,
  rawId: string,
  ctx: DocxImportContext
): void {
  const parsedId = Number.parseInt(rawId, 10);
  if (ctx.commentsById.get(parsedId)?.isReplyChild) {
    tracker.closedRangeComments.add(parsedId);
    getDocxCommentImportState(ctx).closedCommentIds.add(parsedId);
    return;
  }
  let hitIdx = -1;
  for (let i = tracker.spanStack.length - 1; i >= 0; i -= 1) {
    const frame = tracker.spanStack[i]!;
    if (frame.kind === "comment" && (frame.idKey === rawId || frame.commentId === parsedId)) {
      hitIdx = i;
      break;
    }
  }
  if (hitIdx < 0) {
    clearPersistentCommentEntry(ctx, parsedId, rawId);
    tracker.closedRangeComments.add(parsedId);
    if (tracker.outerOpenCommentIds.has(parsedId)) {
      flushTrackerCurrentSegment(tracker, ctx);
      tracker.segments.push({ html: "", closeCommentId: parsedId, closeCommentRawId: rawId });
    }
    return;
  }
  const hadCont = clearPersistentCommentEntry(ctx, parsedId, rawId);
  if (hitIdx < tracker.spanStack.length - 1) {
    flushInterleavedFramesAbove(tracker, hitIdx, ctx);
  }
  const frame = tracker.spanStack[hitIdx]!;
  tracker.spanStack.splice(hitIdx, 1);
  const comment = ctx.commentsById.get(parsedId);
  const spanKey = frame.spanKey ?? (hadCont ? `cm-${parsedId}` : undefined);
  const parentSink = getParentSinkOfFrame(tracker, hitIdx);
  const inner = frame.buffer.join("");
  if (comment && (inner.length > 0 || frame.spanKey)) {
    if (inner.length > 0) parentSink.push(wrapCommentSpanHtml(comment, inner, spanKey));
    tracker.closedRangeComments.add(parsedId);
  } else {
    parentSink.push(inner);
  }
}

export function collectCombinedOpenScopes(tracker: InlineRangeTracker): {
  commentIds: Set<number>;
  bookmarkIds: Set<string>;
} {
  const commentIds = new Set<number>(tracker.outerOpenCommentIds);
  const bookmarkIds = new Set<string>(tracker.outerOpenBookmarkIds);
  for (const frame of tracker.spanStack) {
    if (frame.kind === "comment" && frame.commentId !== undefined) commentIds.add(frame.commentId);
    if (frame.kind === "bookmark" && frame.bmId) bookmarkIds.add(frame.bmId);
  }
  return { commentIds, bookmarkIds };
}
