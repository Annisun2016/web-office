import type { WppStageLayer } from "./WppPresentationCanvas";

export function buildStageLayerTransformCssValue(
  layer: Pick<WppStageLayer, "rotationDeg" | "flipX" | "flipY">
): string {
  const transforms: string[] = [];
  if (layer.rotationDeg) transforms.push(`rotate(${layer.rotationDeg}deg)`);
  if (layer.flipX) transforms.push("scaleX(-1)");
  if (layer.flipY) transforms.push("scaleY(-1)");
  return transforms.join(" ");
}

export type WppResizeGripDir = "nw" | "n" | "ne" | "w" | "e" | "sw" | "s" | "se";

const RESIZE_DIR_VECTORS: Readonly<Record<WppResizeGripDir, readonly [number, number]>> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  w: [-1, 0],
  e: [1, 0],
  sw: [-1, 1],
  s: [0, 1],
  se: [1, 1]
};

export function computeInverseTransformedResize(
  origBox: {
    leftPx: number;
    topPx: number;
    widthPx: number;
    heightPx: number;
    rotationDeg?: number;
    flipX?: boolean;
    flipY?: boolean;
    lockAspectRatio?: boolean;
  },
  stageDx: number,
  stageDy: number,
  minDimPx: number,
  dir: WppResizeGripDir = "se"
): { leftPx: number; topPx: number; widthPx: number; heightPx: number } {
  const [dirX, dirY] = RESIZE_DIR_VECTORS[dir];
  const thetaRad = ((origBox.rotationDeg ?? 0) * Math.PI) / 180;
  const cosVal = Math.cos(thetaRad);
  const sinVal = Math.sin(thetaRad);
  const signX = origBox.flipX ? -1 : 1;
  const signY = origBox.flipY ? -1 : 1;
  const localDeltaW = dirX * signX * (stageDx * cosVal + stageDy * sinVal);
  const localDeltaH = dirY * signY * (-stageDx * sinVal + stageDy * cosVal);
  const aspect = origBox.widthPx / Math.max(1, origBox.heightPx);
  let nextWidthPx = dirX !== 0 ? Math.max(minDimPx, Math.round(origBox.widthPx + localDeltaW)) : origBox.widthPx;
  let nextHeightPx = dirY !== 0 ? Math.max(minDimPx, Math.round(origBox.heightPx + localDeltaH)) : origBox.heightPx;
  if (origBox.lockAspectRatio && dirX !== 0 && dirY !== 0) {
    nextHeightPx = Math.max(minDimPx, Math.round(nextWidthPx / Math.max(0.2, aspect)));
  }
  const halfGrowX = (dirX * signX * (nextWidthPx - origBox.widthPx)) / 2;
  const halfGrowY = (dirY * signY * (nextHeightPx - origBox.heightPx)) / 2;
  const origCenterX = origBox.leftPx + origBox.widthPx / 2;
  const origCenterY = origBox.topPx + origBox.heightPx / 2;
  const nextCenterX = origCenterX + halfGrowX * cosVal - halfGrowY * sinVal;
  const nextCenterY = origCenterY + halfGrowX * sinVal + halfGrowY * cosVal;
  return {
    leftPx: Math.round(nextCenterX - nextWidthPx / 2),
    topPx: Math.round(nextCenterY - nextHeightPx / 2),
    widthPx: nextWidthPx,
    heightPx: nextHeightPx
  };
}

export function computeInverseTransformedSeResize(
  origBox: Parameters<typeof computeInverseTransformedResize>[0],
  stageDx: number,
  stageDy: number,
  minDimPx: number
): { leftPx: number; topPx: number; widthPx: number; heightPx: number } {
  return computeInverseTransformedResize(origBox, stageDx, stageDy, minDimPx, "se");
}

function resolveLayerCenterInClientCoords(
  layerDom: HTMLElement,
  layerModel: WppStageLayer,
  zoomScale: number
): { centerX: number; centerY: number } {
  const domRect = layerDom.getBoundingClientRect();
  if (domRect.width > 0 || domRect.height > 0) {
    return { centerX: domRect.left + domRect.width / 2, centerY: domRect.top + domRect.height / 2 };
  }
  const parentRect = layerDom.parentElement?.getBoundingClientRect();
  const originLeft = parentRect?.left ?? 0;
  const originTop = parentRect?.top ?? 0;
  return {
    centerX: originLeft + (layerModel.leftPx + layerModel.widthPx / 2) * zoomScale,
    centerY: originTop + (layerModel.topPx + layerModel.heightPx / 2) * zoomScale
  };
}

interface LayerOrbitOrigin {
  readonly layer: WppStageLayer;
  readonly leftPx: number;
  readonly topPx: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly rotationDeg: number;
}

function resolveGroupMembersForTransform(
  layerModel: WppStageLayer,
  peerLayers?: readonly WppStageLayer[]
): WppStageLayer[] {
  if (!layerModel.groupId || !peerLayers || peerLayers.length <= 1) return [layerModel];
  const members = peerLayers.filter((item) => item.groupId === layerModel.groupId);
  return members.length > 1 ? members : [layerModel];
}

function applyGroupOrbitRotation(
  stageEl: HTMLElement | null,
  origins: readonly LayerOrbitOrigin[],
  deltaDeg: number
): void {
  const minX = Math.min(...origins.map((item) => item.leftPx));
  const minY = Math.min(...origins.map((item) => item.topPx));
  const maxX = Math.max(...origins.map((item) => item.leftPx + item.widthPx));
  const maxY = Math.max(...origins.map((item) => item.topPx + item.heightPx));
  const groupCx = (minX + maxX) / 2;
  const groupCy = (minY + maxY) / 2;
  const rad = (deltaDeg * Math.PI) / 180;
  const cosVal = Math.cos(rad);
  const sinVal = Math.sin(rad);
  for (const item of origins) {
    const relX = item.leftPx + item.widthPx / 2 - groupCx;
    const relY = item.topPx + item.heightPx / 2 - groupCy;
    const nextCx = groupCx + relX * cosVal - relY * sinVal;
    const nextCy = groupCy + relX * sinVal + relY * cosVal;
    item.layer.leftPx = Math.round(nextCx - item.widthPx / 2);
    item.layer.topPx = Math.round(nextCy - item.heightPx / 2);
    item.layer.rotationDeg = (((item.rotationDeg + deltaDeg) % 360) + 360) % 360;
    const domEl = stageEl?.querySelector<HTMLElement>(`.wpp-free-layer[data-layer-id="${item.layer.layerId}"]`);
    if (domEl) {
      domEl.style.left = `${item.layer.leftPx}px`;
      domEl.style.top = `${item.layer.topPx}px`;
      domEl.style.transform = buildStageLayerTransformCssValue(item.layer);
    }
  }
}

function applyGroupProportionalResize(
  stageEl: HTMLElement | null,
  primaryId: string,
  primaryOrig: { leftPx: number; topPx: number; widthPx: number; heightPx: number },
  nextRect: { leftPx: number; topPx: number; widthPx: number; heightPx: number },
  origins: readonly LayerOrbitOrigin[],
  minDimPx: number
): void {
  const scaleX = nextRect.widthPx / Math.max(1, primaryOrig.widthPx);
  const scaleY = nextRect.heightPx / Math.max(1, primaryOrig.heightPx);
  for (const item of origins) {
    if (item.layer.layerId === primaryId) continue;
    const peerRect = {
      leftPx: Math.round(nextRect.leftPx + (item.leftPx - primaryOrig.leftPx) * scaleX),
      topPx: Math.round(nextRect.topPx + (item.topPx - primaryOrig.topPx) * scaleY),
      widthPx: Math.max(minDimPx, Math.round(item.widthPx * scaleX)),
      heightPx: Math.max(minDimPx, Math.round(item.heightPx * scaleY))
    };
    const domEl = stageEl?.querySelector<HTMLElement>(`.wpp-free-layer[data-layer-id="${item.layer.layerId}"]`);
    if (domEl) applyLayerRectToModelAndDom(item.layer, domEl, peerRect);
    else Object.assign(item.layer, peerRect);
  }
}

export function createAndBindLayerRotateGrip(opts: {
  layerDom: HTMLElement;
  layerModel: WppStageLayer;
  peerLayers?: readonly WppStageLayer[];
  isLocked: () => boolean;
  getZoomScale: () => number;
  onBeforeMutate?: () => void;
  onMutate?: () => void;
}): HTMLDivElement {
  const rotGrip = document.createElement("div");
  rotGrip.className = "writer-obj-grip grip-rot";
  rotGrip.dataset.wppGrip = "rotate";
  rotGrip.style.cssText =
    "position:absolute;left:calc(50% - 5px);top:-20px;width:10px;height:10px;border-radius:50%;background:#ffffff;border:1.5px solid #2563eb;cursor:grab;z-index:4;";
  if (opts.isLocked()) rotGrip.style.display = "none";
  rotGrip.addEventListener("mousedown", (downEv) => {
    downEv.preventDefault();
    downEv.stopPropagation();
    if (opts.isLocked()) return;
    const { centerX, centerY } = resolveLayerCenterInClientCoords(opts.layerDom, opts.layerModel, opts.getZoomScale());
    const hasStartPos = !(downEv.clientX === 0 && downEv.clientY === 0 && (centerX !== 0 || centerY !== 0));
    const startRad = hasStartPos ? Math.atan2(downEv.clientY - centerY, downEv.clientX - centerX) : -Math.PI / 2;
    const origRot = opts.layerModel.rotationDeg ?? 0;
    const groupMembers = resolveGroupMembersForTransform(opts.layerModel, opts.peerLayers);
    const groupOrigins: LayerOrbitOrigin[] = groupMembers.map((item) => ({
      layer: item, leftPx: item.leftPx, topPx: item.topPx, widthPx: item.widthPx, heightPx: item.heightPx, rotationDeg: item.rotationDeg ?? 0
    }));
    let hasRotated = false;
    const onRotateMove = (moveEv: MouseEvent): void => {
      if (opts.isLocked()) return;
      const deltaDeg = ((Math.atan2(moveEv.clientY - centerY, moveEv.clientX - centerX) - startRad) * 180) / Math.PI;
      if (!hasRotated && Math.abs(deltaDeg) < 0.5) return;
      if (!hasRotated) { hasRotated = true; opts.onBeforeMutate?.(); }
      const snappedDeg = moveEv.shiftKey ? Math.round((origRot + deltaDeg) / 15) * 15 : Math.round(origRot + deltaDeg);
      if (groupOrigins.length > 1) {
        applyGroupOrbitRotation(opts.layerDom.parentElement, groupOrigins, snappedDeg - origRot);
        return;
      }
      opts.layerModel.rotationDeg = ((snappedDeg % 360) + 360) % 360;
      opts.layerDom.style.transform = buildStageLayerTransformCssValue(opts.layerModel);
    };
    const onRotateEnd = (): void => {
      window.removeEventListener("mousemove", onRotateMove);
      window.removeEventListener("mouseup", onRotateEnd);
      if (hasRotated) opts.onMutate?.();
    };
    window.addEventListener("mousemove", onRotateMove);
    window.addEventListener("mouseup", onRotateEnd);
  });
  return rotGrip;
}

function applyLayerRectToModelAndDom(
  layerModel: WppStageLayer,
  layerDom: HTMLElement,
  rect: { leftPx: number; topPx: number; widthPx: number; heightPx: number }
): void {
  layerModel.leftPx = rect.leftPx;
  layerModel.topPx = rect.topPx;
  layerModel.widthPx = rect.widthPx;
  layerModel.heightPx = rect.heightPx;
  layerDom.style.left = `${rect.leftPx}px`;
  layerDom.style.top = `${rect.topPx}px`;
  layerDom.style.width = `${rect.widthPx}px`;
  layerDom.style.height = `${rect.heightPx}px`;
}

export function bindInverseTransformResizeGrip(opts: {
  layerDom: HTMLElement;
  gripDom: HTMLElement;
  layerModel: WppStageLayer;
  peerLayers?: readonly WppStageLayer[];
  minDimPx: number;
  dir?: WppResizeGripDir;
  isLocked: () => boolean;
  getZoomScale: () => number;
  onBeforeMutate?: () => void;
  onMutate?: () => void;
}): void {
  opts.gripDom.addEventListener("mousedown", (downEv) => {
    downEv.preventDefault();
    downEv.stopPropagation();
    if (opts.isLocked()) return;
    const [startX, startY] = [downEv.clientX, downEv.clientY];
    const snapBox = {
      leftPx: opts.layerModel.leftPx, topPx: opts.layerModel.topPx, widthPx: opts.layerModel.widthPx, heightPx: opts.layerModel.heightPx,
      rotationDeg: opts.layerModel.rotationDeg, flipX: opts.layerModel.flipX, flipY: opts.layerModel.flipY, lockAspectRatio: opts.layerModel.lockAspectRatio
    };
    const groupMembers = resolveGroupMembersForTransform(opts.layerModel, opts.peerLayers);
    const groupOrigins: LayerOrbitOrigin[] = groupMembers.map((item) => ({
      layer: item, leftPx: item.leftPx, topPx: item.topPx, widthPx: item.widthPx, heightPx: item.heightPx, rotationDeg: item.rotationDeg ?? 0
    }));
    let hasResized = false;
    const onResizeMove = (moveEv: MouseEvent): void => {
      const [rawDx, rawDy] = [moveEv.clientX - startX, moveEv.clientY - startY];
      if (!hasResized && Math.abs(rawDx) < 1 && Math.abs(rawDy) < 1) return;
      if (!hasResized) { hasResized = true; opts.onBeforeMutate?.(); }
      const zoomScale = opts.getZoomScale();
      const effectiveSnap = moveEv.shiftKey ? { ...snapBox, lockAspectRatio: true } : snapBox;
      const nextRect = computeInverseTransformedResize(effectiveSnap, rawDx / zoomScale, rawDy / zoomScale, opts.minDimPx, opts.dir ?? "se");
      applyLayerRectToModelAndDom(opts.layerModel, opts.layerDom, nextRect);
      if (groupOrigins.length > 1) {
        applyGroupProportionalResize(opts.layerDom.parentElement, opts.layerModel.layerId, snapBox, nextRect, groupOrigins, opts.minDimPx);
      }
    };
    const onResizeStop = (): void => {
      window.removeEventListener("mousemove", onResizeMove);
      window.removeEventListener("mouseup", onResizeStop);
      if (hasResized) opts.onMutate?.();
    };
    window.addEventListener("mousemove", onResizeMove);
    window.addEventListener("mouseup", onResizeStop);
  });
}

export interface SmartAlignSnapResult {
  readonly snapDx: number;
  readonly snapDy: number;
  readonly guideX: number | null;
  readonly guideY: number | null;
}

export function computeSmartAlignSnapForLayer(
  movingRect: { leftPx: number; topPx: number; widthPx: number; heightPx: number },
  peerLayers: readonly WppStageLayer[],
  stageWidth: number,
  stageHeight: number,
  thresholdPx = 6
): SmartAlignSnapResult {
  const xAnchors: number[] = [stageWidth / 2];
  const yAnchors: number[] = [stageHeight / 2];
  for (const peer of peerLayers) {
    xAnchors.push(peer.leftPx, peer.leftPx + peer.widthPx / 2, peer.leftPx + peer.widthPx);
    yAnchors.push(peer.topPx, peer.topPx + peer.heightPx / 2, peer.topPx + peer.heightPx);
  }
  const movXs = [movingRect.leftPx, movingRect.leftPx + movingRect.widthPx / 2, movingRect.leftPx + movingRect.widthPx];
  const movYs = [movingRect.topPx, movingRect.topPx + movingRect.heightPx / 2, movingRect.topPx + movingRect.heightPx];
  let bestDx = 0;
  let bestDistX = thresholdPx + 1;
  let guideX: number | null = null;
  for (const mx of movXs) {
    for (const ax of xAnchors) {
      const dist = Math.abs(ax - mx);
      if (dist < bestDistX) { bestDistX = dist; bestDx = Math.round(ax - mx); guideX = ax; }
    }
  }
  let bestDy = 0;
  let bestDistY = thresholdPx + 1;
  let guideY: number | null = null;
  for (const my of movYs) {
    for (const ay of yAnchors) {
      const dist = Math.abs(ay - my);
      if (dist < bestDistY) { bestDistY = dist; bestDy = Math.round(ay - my); guideY = ay; }
    }
  }
  return { snapDx: guideX !== null ? bestDx : 0, snapDy: guideY !== null ? bestDy : 0, guideX, guideY };
}

export function renderWppSmartGuidesOverlay(stageEl: HTMLElement | null, guideX: number | null, guideY: number | null): void {
  if (!stageEl) return;
  stageEl.querySelectorAll("[data-wpp-smart-guide]").forEach((node) => node.remove());
  if (guideX !== null) {
    const vLine = document.createElement("div");
    vLine.dataset.wppSmartGuide = "x";
    vLine.style.cssText = `position:absolute;left:${guideX}px;top:0;bottom:0;width:1px;border-left:1px dashed #ef4444;pointer-events:none;z-index:20;`;
    stageEl.appendChild(vLine);
  }
  if (guideY !== null) {
    const hLine = document.createElement("div");
    hLine.dataset.wppSmartGuide = "y";
    hLine.style.cssText = `position:absolute;top:${guideY}px;left:0;right:0;height:1px;border-top:1px dashed #ef4444;pointer-events:none;z-index:20;`;
    stageEl.appendChild(hLine);
  }
}

function updateMarqueeBoxGeometry(boxEl: HTMLElement, x1: number, y1: number, x2: number, y2: number): void {
  boxEl.style.left = `${Math.min(x1, x2)}px`;
  boxEl.style.top = `${Math.min(y1, y2)}px`;
  boxEl.style.width = `${Math.abs(x2 - x1)}px`;
  boxEl.style.height = `${Math.abs(y2 - y1)}px`;
}

function collectMarqueeHitLayerIds(layers: readonly WppStageLayer[], x1: number, y1: number, x2: number, y2: number): string[] {
  const [minX, maxX] = [Math.min(x1, x2), Math.max(x1, x2)];
  const [minY, maxY] = [Math.min(y1, y2), Math.max(y1, y2)];
  return layers
    .filter((ly) => ly.leftPx <= maxX && ly.leftPx + ly.widthPx >= minX && ly.topPx <= maxY && ly.topPx + ly.heightPx >= minY)
    .map((ly) => ly.layerId);
}

export function bindWppStageMarqueeSelect(
  stageEl: HTMLElement,
  getLayers: () => readonly WppStageLayer[],
  getZoomScale: () => number,
  isLocked: () => boolean,
  onCommitSelectedIds: (ids: string[]) => void
): void {
  stageEl.addEventListener("mousedown", (downEv) => {
    if (downEv.button !== 0 || isLocked()) return;
    const targetEl = downEv.target as HTMLElement | null;
    if (targetEl?.closest?.(".wpp-free-layer, [contenteditable='true'], button, input")) return;
    const stageRect = stageEl.getBoundingClientRect();
    const zoom = Math.max(0.1, getZoomScale());
    const [startX, startY] = [(downEv.clientX - stageRect.left) / zoom, (downEv.clientY - stageRect.top) / zoom];
    let boxEl: HTMLDivElement | null = null;
    let [curX, curY] = [startX, startY];
    const onMove = (moveEv: MouseEvent): void => {
      [curX, curY] = [(moveEv.clientX - stageRect.left) / zoom, (moveEv.clientY - stageRect.top) / zoom];
      if (!boxEl && Math.hypot(curX - startX, curY - startY) < 4) return;
      if (!boxEl) {
        boxEl = Object.assign(document.createElement("div"), { style: "position:absolute;border:1px solid #2563eb;background:rgba(37,99,235,0.12);pointer-events:none;z-index:25;" });
        boxEl.dataset.wppMarqueeBox = "1";
        stageEl.appendChild(boxEl);
      }
      updateMarqueeBoxGeometry(boxEl, startX, startY, curX, curY);
    };
    const onUp = (): void => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (!boxEl) return;
      boxEl.remove();
      const hitIds = collectMarqueeHitLayerIds(getLayers(), startX, startY, curX, curY);
      if (hitIds.length > 0) onCommitSelectedIds(hitIds);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

export function applyRigidLayerZOrderCommand(
  layers: WppStageLayer[],
  targets: readonly WppStageLayer[],
  normCmd: string
): boolean {
  if (targets.length === 0) return false;
  const targetSet = new Set(targets);
  const orderedTargets = layers.filter((item) => targetSet.has(item));
  if (orderedTargets.length === 0) return false;
  const others = layers.filter((item) => !targetSet.has(item));
  if (normCmd.includes("bringtofront") || normCmd === "bringtop") {
    layers.splice(0, layers.length, ...others, ...orderedTargets);
    return true;
  }
  if (normCmd.includes("sendtoback") || normCmd === "sendbottom") {
    layers.splice(0, layers.length, ...orderedTargets, ...others);
    return true;
  }
  if (normCmd.includes("bringforward")) {
    const maxIdx = layers.reduce((acc, item, idx) => (targetSet.has(item) ? idx : acc), -1);
    if (maxIdx >= layers.length - 1) return true;
    const blocker = layers[maxIdx + 1];
    const stepIdx = blocker?.groupId
      ? layers.reduce((acc, item, idx) => (!targetSet.has(item) && item.groupId === blocker.groupId ? idx : acc), maxIdx + 1)
      : maxIdx + 1;
    const before = layers.slice(0, stepIdx + 1).filter((item) => !targetSet.has(item));
    const after = layers.slice(stepIdx + 1).filter((item) => !targetSet.has(item));
    layers.splice(0, layers.length, ...before, ...orderedTargets, ...after);
    return true;
  }
  if (normCmd.includes("sendbackward")) {
    const minIdx = layers.findIndex((item) => targetSet.has(item));
    if (minIdx <= 0) return true;
    const blocker = layers[minIdx - 1];
    const stepIdx = blocker?.groupId
      ? layers.findIndex((item) => !targetSet.has(item) && item.groupId === blocker.groupId)
      : minIdx - 1;
    const safeStep = stepIdx >= 0 ? stepIdx : minIdx - 1;
    const before = layers.slice(0, safeStep).filter((item) => !targetSet.has(item));
    const after = layers.slice(safeStep).filter((item) => !targetSet.has(item));
    layers.splice(0, layers.length, ...before, ...orderedTargets, ...after);
    return true;
  }
  return false;
}

export function applyNestedGroupOrUngroupToggle(
  layers: WppStageLayer[],
  targets: readonly WppStageLayer[],
  selectedCount: number,
  normCmd: string,
  allocGroupId: () => string
): boolean {
  if (normCmd.includes("ungroup")) {
    if (!targets.some((ly) => Boolean(ly.groupId))) return false;
    for (const ly of targets) {
      if (!ly.groupId) continue;
      if (ly.parentGroupStack && ly.parentGroupStack.length > 0) {
        const [nextOuter, ...restStack] = ly.parentGroupStack;
        ly.groupId = nextOuter;
        ly.parentGroupStack = restStack.length > 0 ? restStack : undefined;
      } else {
        ly.groupId = undefined;
        ly.parentGroupStack = undefined;
      }
    }
    return true;
  }
  if (normCmd === "group" || normCmd === "groupobjects" || normCmd.includes("rbgroup")) {
    if (selectedCount < 2 || targets.length < 2) return false;
    const newOuterGroupId = allocGroupId();
    const candSet = new Set(targets);
    for (const ly of targets) {
      if (ly.groupId) {
        ly.parentGroupStack = [ly.groupId, ...(ly.parentGroupStack ?? [])];
      }
      ly.groupId = newOuterGroupId;
    }
    const firstPos = layers.findIndex((ly) => candSet.has(ly));
    if (firstPos >= 0) {
      const before = layers.slice(0, firstPos).filter((ly) => !candSet.has(ly));
      const after = layers.slice(firstPos).filter((ly) => !candSet.has(ly));
      layers.splice(0, layers.length, ...before, ...targets, ...after);
    }
    return true;
  }
  return false;
}

export function remapClonedLayerNestedGroups(
  srcLayers: readonly WppStageLayer[],
  clonedLayers: WppStageLayer[],
  allocFreshGroupId: () => string
): void {
  const pathTokenCounts = new Map<string, number>();
  for (const srcItem of srcLayers) {
    const tokens = srcItem.groupId ? [srcItem.groupId, ...(srcItem.parentGroupStack ?? [])] : [];
    for (const tok of tokens) {
      pathTokenCounts.set(tok, (pathTokenCounts.get(tok) ?? 0) + 1);
    }
  }
  const remapped = new Map<string, string>();
  const mapToken = (oldTok: string, minCount: number): string | undefined => {
    if ((pathTokenCounts.get(oldTok) ?? 0) < minCount) return undefined;
    let nextTok = remapped.get(oldTok);
    if (!nextTok) {
      nextTok = allocFreshGroupId();
      remapped.set(oldTok, nextTok);
    }
    return nextTok;
  };
  srcLayers.forEach((srcItem, idx) => {
    const dstItem = clonedLayers[idx];
    if (!dstItem) return;
    if (!srcItem.groupId || srcLayers.length < 2) {
      dstItem.groupId = undefined;
      dstItem.parentGroupStack = undefined;
      return;
    }
    const mappedOuter = mapToken(srcItem.groupId, 2);
    if (!mappedOuter) {
      dstItem.groupId = undefined;
      dstItem.parentGroupStack = undefined;
      return;
    }
    dstItem.groupId = mappedOuter;
    const mappedSub = (srcItem.parentGroupStack ?? [])
      .map((subTok) => mapToken(subTok, 1))
      .filter((subTok): subTok is string => Boolean(subTok));
    dstItem.parentGroupStack = mappedSub.length > 0 ? mappedSub : undefined;
  });
}

function createSvgElementSafe<TagKey extends keyof SVGElementTagNameMap>(localTag: TagKey): SVGElementTagNameMap[TagKey] {
  if (typeof document.createElementNS === "function") {
    return document.createElementNS("http://www.w3.org/2000/svg", localTag);
  }
  return document.createElement(localTag) as unknown as SVGElementTagNameMap[TagKey];
}

const WPP_CHART_SERIES_PALETTE = ["#3b82f6", "#f97316", "#10b981", "#8b5cf6", "#ef4444", "#06b6d4"] as const;

function resolveChartSeriesMatrix(layer: WppStageLayer): number[][] {
  if (layer.chartSeriesList && layer.chartSeriesList.length > 0) {
    const valid = layer.chartSeriesList.map((sr) => sr.values).filter((vals) => vals.length > 0);
    if (valid.length > 0) return valid;
  }
  const single = layer.chartDataSeries && layer.chartDataSeries.length > 0 ? layer.chartDataSeries : [45, 72, 60, 88];
  return [single];
}

export function buildStageChartVisualPreviewElement(layer: WppStageLayer): SVGSVGElement {
  const viewW = Math.max(120, layer.widthPx);
  const viewH = Math.max(80, layer.heightPx);
  const svg = createSvgElementSafe("svg");
  if (svg.dataset) svg.dataset.wppChartSvg = layer.chartType ?? "column";
  svg.setAttribute("viewBox", `0 0 ${viewW} ${viewH}`);
  svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;opacity:0.32;z-index:0;";
  const seriesMatrix = resolveChartSeriesMatrix(layer);
  const maxCats = Math.max(1, ...seriesMatrix.map((sr) => sr.length));
  const maxVal = Math.max(1, ...seriesMatrix.flat().map((valItem) => Math.abs(valItem)));
  const padX = 18;
  const baseBottom = viewH - 14;
  const usableH = Math.max(24, viewH - 42);
  const stepX = (viewW - padX * 2) / maxCats;
  if (layer.chartType === "line" || layer.chartType === "area") {
    seriesMatrix.forEach((vals, sIdx) => {
      const pts = vals
        .map((valItem, idx) => `${(padX + idx * stepX + stepX / 2).toFixed(1)},${(baseBottom - (Math.max(0, valItem) / maxVal) * usableH).toFixed(1)}`)
        .join(" ");
      const poly = createSvgElementSafe("polyline");
      poly.setAttribute("points", pts);
      poly.setAttribute("fill", "none");
      poly.setAttribute("stroke", WPP_CHART_SERIES_PALETTE[sIdx % WPP_CHART_SERIES_PALETTE.length]);
      poly.setAttribute("stroke-width", "2.5");
      svg.appendChild(poly);
    });
    return svg;
  }
  const groupW = Math.max(8, stepX * 0.72);
  const barW = Math.max(4, groupW / Math.max(1, seriesMatrix.length) - 1);
  seriesMatrix.forEach((vals, sIdx) => {
    const fillHex = WPP_CHART_SERIES_PALETTE[sIdx % WPP_CHART_SERIES_PALETTE.length];
    vals.forEach((valItem, idx) => {
      const barEl = createSvgElementSafe("rect");
      const barH = Math.max(4, (Math.max(0, valItem) / maxVal) * usableH);
      const xPos = padX + idx * stepX + (stepX - groupW) / 2 + sIdx * (barW + 1);
      barEl.setAttribute("x", xPos.toFixed(1));
      barEl.setAttribute("y", (baseBottom - barH).toFixed(1));
      barEl.setAttribute("width", barW.toFixed(1));
      barEl.setAttribute("height", barH.toFixed(1));
      barEl.setAttribute("rx", "2");
      barEl.setAttribute("fill", fillHex);
      svg.appendChild(barEl);
    });
  });
  return svg;
}
