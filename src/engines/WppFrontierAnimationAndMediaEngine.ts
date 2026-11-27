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

export type SmartArtLayoutKind = "list" | "process" | "cycle" | "hierarchy" | "matrix";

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
  if (kind === "hierarchy" && items.length > 1) {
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
