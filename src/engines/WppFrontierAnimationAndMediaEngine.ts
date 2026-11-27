import { parseXmlDocument, findDescendantsByLocal, getAttrByLocal } from "./docx/DocxXmlDom";

export interface MotionPathPoint {
  readonly x: number;
  readonly y: number;
}

export interface MotionPathCommand {
  readonly cmd: "M" | "L" | "C" | "Z";
  readonly coords: readonly number[];
}

export interface InteractiveTriggerSequence {
  readonly triggerShapeId: string;
  readonly targetShapeIds: readonly string[];
  readonly effectName: string;
}

export type SmartArtLayoutKind =
  | "list"
  | "process"
  | "cycle"
  | "hierarchy"
  | "matrix"
  | "pyramid"
  | "funnel"
  | "relationship"
  | "timeline"
  | "orgchart"
  | "comparison"
  | "radial";

export interface SmartArtNodeBox {
  readonly id: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MorphShapeState {
  readonly id: string;
  readonly matchKey: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotateDeg: number;
  readonly opacity: number;
}

export interface EmbeddedMediaTrack {
  readonly mediaType: "audio" | "video";
  readonly relId: string;
  readonly fileName: string;
  readonly playMode: "onClick" | "auto" | "acrossSlides";
  readonly loop: boolean;
  readonly trimStartMs: number;
  readonly trimEndMs: number;
}

/** A-01: 解析 OOXML animMotion 相对路径（M/L/C/Z/E）。 */
export function parseOoxmlMotionPath(pathStr: string): MotionPathCommand[] {
  const tokens = pathStr.trim().split(/[\s,]+/).filter(Boolean);
  const commands: MotionPathCommand[] = [];
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx].toUpperCase();
    idx += 1;
    if (tok === "E") break;
    if (tok === "Z") { commands.push({ cmd: "Z", coords: [] }); continue; }
    const needed = tok === "C" ? 6 : (tok === "M" || tok === "L" ? 2 : 0);
    if (needed === 0) continue;
    const coords: number[] = [];
    for (let k = 0; k < needed && idx < tokens.length; k += 1, idx += 1) {
      coords.push(Number.parseFloat(tokens[idx]) || 0);
    }
    commands.push({ cmd: tok as "M" | "L" | "C", coords });
  }
  return commands;
}

/** A-01: 按进度 t∈[0,1] 采样动作路径坐标（支持二次缓入缓出）。 */
export function sampleOoxmlMotionPath(pathStr: string, rawProgress: number, ease = true): MotionPathPoint {
  const cmds = parseOoxmlMotionPath(pathStr);
  const clamped = Math.max(0, Math.min(1, rawProgress));
  const t = ease ? (clamped < 0.5 ? 2 * clamped * clamped : 1 - Math.pow(-2 * clamped + 2, 2) / 2) : clamped;
  const start = cmds.find((c) => c.cmd === "M")?.coords ?? [0, 0];
  let curX = start[0] ?? 0;
  let curY = start[1] ?? 0;
  const segments: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  for (const c of cmds) {
    if (c.cmd === "L") {
      segments.push({ x0: curX, y0: curY, x1: c.coords[0], y1: c.coords[1] });
      curX = c.coords[0];
      curY = c.coords[1];
    } else if (c.cmd === "C") {
      segments.push({ x0: curX, y0: curY, x1: c.coords[4], y1: c.coords[5] });
      curX = c.coords[4];
      curY = c.coords[5];
    } else if (c.cmd === "Z") {
      segments.push({ x0: curX, y0: curY, x1: start[0] ?? 0, y1: start[1] ?? 0 });
      curX = start[0] ?? 0;
      curY = start[1] ?? 0;
    }
  }
  if (segments.length === 0) return { x: curX, y: curY };
  const scaled = t * segments.length;
  const segIdx = Math.min(segments.length - 1, Math.floor(scaled));
  const localT = scaled - segIdx;
  const seg = segments[segIdx];
  return {
    x: seg.x0 + (seg.x1 - seg.x0) * localT,
    y: seg.y0 + (seg.y1 - seg.y0) * localT
  };
}

/** A-02: 触发器动画调度（根据点击的形状 ID 激活对应的 interactiveSeq）。 */
export function dispatchShapeClickTrigger(
  sequences: readonly InteractiveTriggerSequence[],
  clickedShapeId: string
): InteractiveTriggerSequence[] {
  return sequences.filter((seq) => seq.triggerShapeId === clickedShapeId);
}

/** A-03: 解析 SmartArt dgm:dataModel XML 节点文本并按核心布局重算坐标。 */
export function parseSmartArtDataModelItems(dataModelXml: string): string[] {
  const root = parseXmlDocument(dataModelXml);
  const items: string[] = [];
  for (const ptNode of findDescendantsByLocal(root, "pt")) {
    const ptType = getAttrByLocal(ptNode, "type") ?? "node";
    if (ptType !== "node" && ptType !== "") continue;
    const textParts = findDescendantsByLocal(ptNode, "t")
      .filter((tNode) => tNode.children.length === 0)
      .map((tNode) => tNode.textContent.trim())
      .filter(Boolean);
    if (textParts.length > 0) items.push(textParts.join(" "));
  }
  return items;
}

/** A-03: SmartArt 5 大核心布局（列表/流程/循环/层次/矩阵）动态重算。 */
export function layoutSmartArtNodes(
  items: readonly string[],
  kind: SmartArtLayoutKind,
  canvasWidth = 600,
  canvasHeight = 360
): SmartArtNodeBox[] {
  const count = Math.max(1, items.length);
  if (kind === "cycle") {
    const cx = canvasWidth / 2;
    const cy = canvasHeight / 2;
    const radius = Math.min(canvasWidth, canvasHeight) * 0.34;
    return items.map((text, idx) => {
      const angle = (idx / count) * Math.PI * 2 - Math.PI / 2;
      return { id: `sa-${idx}`, text, x: Math.round(cx + Math.cos(angle) * radius - 50), y: Math.round(cy + Math.sin(angle) * radius - 22), width: 100, height: 44 };
    });
  }
  if (kind === "matrix") {
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const cellW = Math.floor((canvasWidth - 40) / cols);
    const cellH = Math.floor((canvasHeight - 40) / rows);
    return items.map((text, idx) => ({
      id: `sa-${idx}`,
      text,
      x: 20 + (idx % cols) * cellW,
      y: 20 + Math.floor(idx / cols) * cellH,
      width: cellW - 12,
      height: cellH - 12
    }));
  }
  if (kind === "pyramid" || kind === "funnel") {
    const rowH = Math.floor((canvasHeight - 40) / count);
    return items.map((text, idx) => {
      const ratio = kind === "pyramid" ? (idx + 1) / count : (count - idx) / count;
      const w = Math.max(90, Math.round((canvasWidth - 60) * ratio));
      return { id: `sa-${idx}`, text, x: Math.round((canvasWidth - w) / 2), y: 20 + idx * rowH, width: w, height: Math.max(24, rowH - 8) };
    });
  }
  if (kind === "timeline") {
    const stepW = Math.floor((canvasWidth - 40) / count);
    return items.map((text, idx) => ({
      id: `sa-${idx}`,
      text,
      x: 20 + idx * stepW,
      y: idx % 2 === 0 ? 60 : Math.round(canvasHeight * 0.56),
      width: Math.max(70, stepW - 12),
      height: 54
    }));
  }
  if (kind === "radial" && items.length > 1) {
    const cx = canvasWidth / 2;
    const cy = canvasHeight / 2;
    const radius = Math.min(canvasWidth, canvasHeight) * 0.35;
    return items.map((text, idx) => {
      if (idx === 0) return { id: "sa-0", text, x: Math.round(cx - 56), y: Math.round(cy - 24), width: 112, height: 48 };
      const angle = ((idx - 1) / (items.length - 1)) * Math.PI * 2 - Math.PI / 2;
      return { id: `sa-${idx}`, text, x: Math.round(cx + Math.cos(angle) * radius - 48), y: Math.round(cy + Math.sin(angle) * radius - 20), width: 96, height: 40 };
    });
  }
  if (kind === "comparison" || kind === "relationship") {
    const halfW = Math.floor((canvasWidth - 60) / 2);
    const rowsPerCol = Math.max(1, Math.ceil(count / 2));
    const rowH = Math.floor((canvasHeight - 40) / rowsPerCol);
    return items.map((text, idx) => ({
      id: `sa-${idx}`,
      text,
      x: idx % 2 === 0 ? 20 : 40 + halfW,
      y: 20 + Math.floor(idx / 2) * rowH,
      width: halfW,
      height: Math.max(28, rowH - 10)
    }));
  }
  if ((kind === "hierarchy" || kind === "orgchart") && items.length > 1) {
    const childrenCount = items.length - 1;
    const childW = Math.floor((canvasWidth - 40) / childrenCount);
    return items.map((text, idx) => idx === 0
      ? { id: "sa-0", text, x: Math.round(canvasWidth / 2 - 80), y: 24, width: 160, height: 52 }
      : { id: `sa-${idx}`, text, x: 20 + (idx - 1) * childW, y: 160, width: childW - 12, height: 52 }
    );
  }
  const isHorizontal = kind === "process";
  return items.map((text, idx) => isHorizontal
    ? { id: `sa-${idx}`, text, x: 20 + idx * Math.floor((canvasWidth - 40) / count), y: Math.round(canvasHeight / 2 - 30), width: Math.floor((canvasWidth - 40) / count) - 16, height: 60 }
    : { id: `sa-${idx}`, text, x: 30, y: 20 + idx * Math.floor((canvasHeight - 40) / count), width: canvasWidth - 60, height: Math.floor((canvasHeight - 40) / count) - 10 }
  );
}

export interface WppTimelineTrackItem {
  readonly id: string;
  readonly label: string;
  readonly trigger: "onClick" | "withPrevious" | "afterPrevious";
  readonly delayMs: number;
  readonly durationMs: number;
}

/** P4-02: 可视化动画时间轴轨道编辑面板（支持触发方式、延迟与时长编排）。 */
export function openWppAnimationTimelineModal(
  initialTracks: readonly WppTimelineTrackItem[],
  onApply: (tracks: WppTimelineTrackItem[]) => void
): HTMLElement {
  document.getElementById("wo-wpp-timeline-modal")?.remove();
  const tracks: WppTimelineTrackItem[] = initialTracks.map((t) => ({ ...t }));
  const overlay = document.createElement("div");
  overlay.id = "wo-wpp-timeline-modal";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:10000;";
  const rowsHtml = tracks.map((tr, i) =>
    `<div data-tl-row="${i}" style="display:flex;gap:6px;align-items:center;margin-bottom:6px;">` +
    `<span style="width:90px;">${tr.label}</span>` +
    `<select data-tl-trig="${i}"><option value="onClick"${tr.trigger === "onClick" ? " selected" : ""}>单击</option><option value="withPrevious"${tr.trigger === "withPrevious" ? " selected" : ""}>同时</option><option value="afterPrevious"${tr.trigger === "afterPrevious" ? " selected" : ""}>之后</option></select>` +
    `<input data-tl-delay="${i}" type="number" value="${tr.delayMs}" style="width:70px;"/>ms` +
    `<input data-tl-dur="${i}" type="number" value="${tr.durationMs}" style="width:70px;"/>ms</div>`
  ).join("");
  overlay.innerHTML = `<div style="background:#fff;border-radius:10px;padding:18px;width:480px;font-size:13px;"><h3 style="margin:0 0 10px;font-size:15px;">动画时间轴轨道编辑</h3>${rowsHtml}<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;"><button id="wo-tl-cancel" type="button">取消</button><button id="wo-tl-ok" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:4px;">应用时间轴</button></div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector("#wo-tl-cancel")?.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#wo-tl-ok")?.addEventListener("click", () => {
    const next = tracks.map((tr, i) => ({
      ...tr,
      trigger: (overlay.querySelector<HTMLSelectElement>(`[data-tl-trig="${i}"]`)?.value ?? tr.trigger) as WppTimelineTrackItem["trigger"],
      delayMs: Number(overlay.querySelector<HTMLInputElement>(`[data-tl-delay="${i}"]`)?.value ?? tr.delayMs) || 0,
      durationMs: Number(overlay.querySelector<HTMLInputElement>(`[data-tl-dur="${i}"]`)?.value ?? tr.durationMs) || 300
    }));
    onApply(next);
    overlay.remove();
  });
  return overlay;
}

export interface PresenterSyncPayload {
  readonly slideIndex: number;
  readonly totalSlides: number;
  readonly headline: string;
  readonly speakerNotes: string;
  readonly elapsedSec: number;
}

/** P4-02: 基于 BroadcastChannel 的演讲者双屏备注视图同步器。 */
export function createPresenterDualScreenSync(
  channelName = "wo-presenter-dual-screen",
  onSync?: (payload: PresenterSyncPayload) => void
): { broadcast: (payload: PresenterSyncPayload) => void; close: () => void } {
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName) : null;
  if (channel && onSync) {
    channel.onmessage = (ev: MessageEvent<PresenterSyncPayload>) => {
      if (ev.data && typeof ev.data.slideIndex === "number") onSync(ev.data);
    };
  }
  return {
    broadcast: (payload: PresenterSyncPayload): void => {
      channel?.postMessage(payload);
      if (!channel) onSync?.(payload);
    },
    close: (): void => {
      channel?.close();
    }
  };
}

/** A-04: 平滑切换（Morph）同名元素帧插值计算。 */
export function computeMorphTransitionKeyframes(
  fromShapes: readonly MorphShapeState[],
  toShapes: readonly MorphShapeState[],
  progress: number
): MorphShapeState[] {
  const t = Math.max(0, Math.min(1, progress));
  const fromByKey = new Map(fromShapes.map((s) => [s.matchKey, s]));
  return toShapes.map((target) => {
    const src = fromByKey.get(target.matchKey);
    if (!src) return { ...target, opacity: target.opacity * t };
    return {
      id: target.id,
      matchKey: target.matchKey,
      x: src.x + (target.x - src.x) * t,
      y: src.y + (target.y - src.y) * t,
      width: src.width + (target.width - src.width) * t,
      height: src.height + (target.height - src.height) * t,
      rotateDeg: src.rotateDeg + (target.rotateDeg - src.rotateDeg) * t,
      opacity: src.opacity + (target.opacity - src.opacity) * t
    };
  });
}

/** A-04: 3D 幻灯片切换 CSS 变换样式生成（cube/flip/door/blinds）。 */
export function build3dSlideTransitionCss(kind: "cube" | "flip" | "door" | "blinds", progress: number): string {
  const t = Math.max(0, Math.min(1, progress));
  if (kind === "cube") return `perspective(1200px) rotateY(${(-90 * t).toFixed(2)}deg)`;
  if (kind === "flip") return `perspective(1200px) rotateX(${(180 * t).toFixed(2)}deg)`;
  if (kind === "door") return `perspective(1000px) rotateY(${(85 * t).toFixed(2)}deg) scaleX(${(1 - 0.15 * t).toFixed(3)})`;
  return `perspective(800px) rotateY(${(90 * t).toFixed(2)}deg)`;
}

/** A-05: 从幻灯片 XML 解析内嵌音视频媒体轨道与播放模式。 */
export function extractEmbeddedMediaTracksFromSlideXml(slideXml: string): EmbeddedMediaTrack[] {
  const root = parseXmlDocument(slideXml);
  const tracks: EmbeddedMediaTrack[] = [];
  for (const audioNode of findDescendantsByLocal(root, "audioFile")) {
    const relId = getAttrByLocal(audioNode, "link") ?? "";
    if (!relId) continue;
    tracks.push({ mediaType: "audio", relId, fileName: `${relId}.mp3`, playMode: "auto", loop: false, trimStartMs: 0, trimEndMs: 0 });
  }
  for (const videoNode of findDescendantsByLocal(root, "videoFile")) {
    const relId = getAttrByLocal(videoNode, "link") ?? "";
    if (!relId) continue;
    tracks.push({ mediaType: "video", relId, fileName: `${relId}.mp4`, playMode: "onClick", loop: false, trimStartMs: 0, trimEndMs: 0 });
  }
  return tracks;
}
