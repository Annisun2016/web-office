import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import type { SmartArtData, SmartArtNode } from "./WriterSmartArt";

/**
 * SmartArt 7 大类几何布局库与节点树增删升降级编辑器 (Phase C1)。
 */

export type SmartArtLayoutKind =
  | "hierarchy"
  | "process"
  | "list"
  | "cycle"
  | "relationship"
  | "matrix"
  | "pyramid";

export interface SmartArtBoxPlacement {
  node: SmartArtNode;
  posX: number;
  posY: number;
  width: number;
  height: number;
  polygonPoints?: string;
}

export interface SmartArtLayoutGeometry {
  boxes: SmartArtBoxPlacement[];
  connectorsSvg: string;
  totalHeight: number;
}

const CANVAS_WIDTH = 600;
const STD_BOX_H = 44;

export const SMARTART_LAYOUT_OPTIONS: ReadonlyArray<{ kind: SmartArtLayoutKind; labelKey: string }> = [
  { kind: "hierarchy", labelKey: "writer.deepFeatures.saLayoutHierarchy" },
  { kind: "process", labelKey: "writer.deepFeatures.saLayoutProcess" },
  { kind: "list", labelKey: "writer.deepFeatures.saLayoutList" },
  { kind: "cycle", labelKey: "writer.deepFeatures.saLayoutCycle" },
  { kind: "relationship", labelKey: "writer.deepFeatures.saLayoutRelationship" },
  { kind: "matrix", labelKey: "writer.deepFeatures.saLayoutMatrix" },
  { kind: "pyramid", labelKey: "writer.deepFeatures.saLayoutPyramid" }
];

function groupNodesByHierarchyDepth(nodes: readonly SmartArtNode[]): Map<number, SmartArtNode[]> {
  const byId = new Map(nodes.map((nd) => [nd.id, nd]));
  const depthMap = new Map<string, number>();
  const resolveDepth = (nd: SmartArtNode, guard = 0): number => {
    const hit = depthMap.get(nd.id);
    if (hit !== undefined) return hit;
    const parent = nd.parent ? byId.get(nd.parent) : undefined;
    const depth = parent && guard < nodes.length ? resolveDepth(parent, guard + 1) + 1 : 0;
    depthMap.set(nd.id, depth);
    return depth;
  };
  nodes.forEach((nd) => resolveDepth(nd));
  const rows = new Map<number, SmartArtNode[]>();
  nodes.forEach((nd) => {
    const dVal = depthMap.get(nd.id) ?? 0;
    rows.set(dVal, [...(rows.get(dVal) ?? []), nd]);
  });
  return rows;
}

function computeHierarchyLayout(nodes: readonly SmartArtNode[], isRtl: boolean): SmartArtLayoutGeometry {
  const rows = groupNodesByHierarchyDepth(nodes);
  const boxes: SmartArtBoxPlacement[] = [];
  const boxMap = new Map<string, SmartArtBoxPlacement>();
  let maxBottom = 160;
  for (const [depth, list] of rows.entries()) {
    const ordered = isRtl ? [...list].reverse() : list;
    const slotW = CANVAS_WIDTH / Math.max(1, ordered.length);
    const boxW = Math.min(150, Math.max(84, slotW - 16));
    ordered.forEach((nd, idx) => {
      const posX = Math.round(slotW * idx + slotW / 2 - boxW / 2);
      const posY = 20 + depth * 96;
      const box: SmartArtBoxPlacement = { node: nd, posX, posY, width: boxW, height: STD_BOX_H };
      boxes.push(box);
      boxMap.set(nd.id, box);
      maxBottom = Math.max(maxBottom, posY + STD_BOX_H + 24);
    });
  }
  const paths: string[] = [];
  for (const nd of nodes) {
    const parentBox = nd.parent ? boxMap.get(nd.parent) : undefined;
    const childBox = boxMap.get(nd.id);
    if (!parentBox || !childBox) continue;
    const x1 = parentBox.posX + parentBox.width / 2;
    const y1 = parentBox.posY + parentBox.height;
    const x2 = childBox.posX + childBox.width / 2;
    const y2 = childBox.posY;
    const midY = Math.round((y1 + y2) / 2);
    paths.push(`<path d="M${x1},${y1} V${midY} H${x2} V${y2}" fill="none" stroke="#94a3b8" stroke-width="1.5"/>`);
  }
  return { boxes, connectorsSvg: paths.join(""), totalHeight: maxBottom };
}

function computeProcessLayout(nodes: readonly SmartArtNode[], isRtl: boolean): SmartArtLayoutGeometry {
  const ordered = isRtl ? [...nodes].reverse() : [...nodes];
  const perRow = Math.min(4, Math.max(1, ordered.length));
  const boxW = Math.min(126, Math.floor((CANVAS_WIDTH - 40 - (perRow - 1) * 28) / perRow));
  const boxes: SmartArtBoxPlacement[] = [];
  const arrows: string[] = [];
  ordered.forEach((nd, idx) => {
    const rowIdx = Math.floor(idx / perRow);
    const colIdx = idx % perRow;
    const posX = 24 + colIdx * (boxW + 28);
    const posY = 32 + rowIdx * 84;
    boxes.push({ node: nd, posX, posY, width: boxW, height: STD_BOX_H });
    if (colIdx + 1 < perRow && idx + 1 < ordered.length) {
      const ax1 = posX + boxW + 4;
      const ax2 = posX + boxW + 22;
      const ay = posY + STD_BOX_H / 2;
      arrows.push(
        `<path d="M${ax1},${ay} H${ax2} M${ax2 - 5},${ay - 5} L${ax2},${ay} L${ax2 - 5},${ay + 5}" fill="none" stroke="#64748b" stroke-width="2"/>`
      );
    }
  });
  const rowsCount = Math.ceil(ordered.length / perRow);
  return { boxes, connectorsSvg: arrows.join(""), totalHeight: Math.max(140, 48 + rowsCount * 84) };
}

function computeListAndMatrixLayout(nodes: readonly SmartArtNode[], kind: "list" | "matrix"): SmartArtLayoutGeometry {
  if (kind === "list") {
    const boxes: SmartArtBoxPlacement[] = [];
    const accents: string[] = [];
    nodes.forEach((nd, idx) => {
      const posY = 20 + idx * 56;
      accents.push(`<rect x="64" y="${posY}" width="8" height="42" rx="3" fill="#3662ec"/>`);
      boxes.push({ node: nd, posX: 80, posY, width: 456, height: 42 });
    });
    return { boxes, connectorsSvg: accents.join(""), totalHeight: Math.max(150, 32 + nodes.length * 56) };
  }
  const boxes: SmartArtBoxPlacement[] = [];
  nodes.forEach((nd, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    boxes.push({ node: nd, posX: col === 0 ? 70 : 320, posY: 24 + row * 94, width: 210, height: 74 });
  });
  const totalRows = Math.max(2, Math.ceil(nodes.length / 2));
  const totalHeight = 36 + totalRows * 94;
  const crossSvg = `<path d="M300,16 V${totalHeight - 16} M54,${Math.round(totalHeight / 2)} H546" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="4,4"/>`;
  return { boxes, connectorsSvg: crossSvg, totalHeight };
}

function computeRadialOrCycleLayout(nodes: readonly SmartArtNode[], kind: "cycle" | "relationship"): SmartArtLayoutGeometry {
  const centerX = CANVAS_WIDTH / 2;
  const centerY = 148;
  const radius = 96;
  const boxes: SmartArtBoxPlacement[] = [];
  const lines: string[] = [];

  if (kind === "relationship" && nodes.length > 0) {
    boxes.push({ node: nodes[0], posX: centerX - 62, posY: centerY - 22, width: 124, height: 44 });
    const outer = nodes.slice(1);
    outer.forEach((nd, idx) => {
      const angle = (idx / Math.max(1, outer.length)) * Math.PI * 2 - Math.PI / 2;
      const nx = Math.round(centerX + Math.cos(angle) * (radius + 28));
      const ny = Math.round(centerY + Math.sin(angle) * radius);
      lines.push(`<line x1="${centerX}" y1="${centerY}" x2="${nx}" y2="${ny}" stroke="#94a3b8" stroke-width="1.6"/>`);
      boxes.push({ node: nd, posX: nx - 58, posY: ny - 20, width: 116, height: 40 });
    });
    return { boxes, connectorsSvg: lines.join(""), totalHeight: 296 };
  }

  nodes.forEach((nd, idx) => {
    const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2;
    const nx = Math.round(centerX + Math.cos(angle) * (radius + 20));
    const ny = Math.round(centerY + Math.sin(angle) * radius);
    boxes.push({ node: nd, posX: nx - 56, posY: ny - 20, width: 112, height: 40 });
  });
  const ringSvg = `<ellipse cx="${centerX}" cy="${centerY}" rx="${radius + 20}" ry="${radius}" fill="none" stroke="#93c5fd" stroke-width="2" stroke-dasharray="6,4"/>`;
  return { boxes, connectorsSvg: ringSvg, totalHeight: 296 };
}

function computePyramidLayout(nodes: readonly SmartArtNode[]): SmartArtLayoutGeometry {
  const count = Math.max(1, nodes.length);
  const stepH = 48;
  const topW = 120;
  const bottomW = 460;
  const boxes: SmartArtBoxPlacement[] = [];
  nodes.forEach((nd, idx) => {
    const upperW = topW + ((bottomW - topW) * idx) / count;
    const lowerW = topW + ((bottomW - topW) * (idx + 1)) / count;
    const y1 = 20 + idx * (stepH + 4);
    const y2 = y1 + stepH;
    const cx = CANVAS_WIDTH / 2;
    const pts = `${Math.round(cx - upperW / 2)},${y1} ${Math.round(cx + upperW / 2)},${y1} ${Math.round(cx + lowerW / 2)},${y2} ${Math.round(cx - lowerW / 2)},${y2}`;
    boxes.push({
      node: nd,
      posX: Math.round(cx - lowerW / 2),
      posY: y1,
      width: Math.round(lowerW),
      height: stepH,
      polygonPoints: pts
    });
  });
  return { boxes, connectorsSvg: "", totalHeight: Math.max(160, 32 + count * (stepH + 4)) };
}

export function computeSmartArtGeometry(data: SmartArtData): SmartArtLayoutGeometry {
  const kind: SmartArtLayoutKind = data.layout ?? "hierarchy";
  const isRtl = Boolean(data.isRtl);
  if (kind === "process") return computeProcessLayout(data.nodes, isRtl);
  if (kind === "list" || kind === "matrix") return computeListAndMatrixLayout(data.nodes, kind);
  if (kind === "cycle" || kind === "relationship") return computeRadialOrCycleLayout(data.nodes, kind);
  if (kind === "pyramid") return computePyramidLayout(data.nodes);
  return computeHierarchyLayout(data.nodes, isRtl);
}

function nextNodeId(nodes: readonly SmartArtNode[]): string {
  let maxNum = nodes.length;
  for (const nd of nodes) {
    const match = nd.id.match(/^n(\d+)$/);
    if (match) maxNum = Math.max(maxNum, Number(match[1]) + 1);
  }
  return `n${maxNum}`;
}

export function addSmartArtSibling(data: SmartArtData, targetId?: string, text?: string): string {
  const refNode = data.nodes.find((nd) => nd.id === targetId) ?? data.nodes[data.nodes.length - 1];
  const newId = nextNodeId(data.nodes);
  const parentId = refNode ? refNode.parent : null;
  data.nodes.push({ id: newId, text: text ?? t("writer.deepFeatures.saNewNodeDefault"), parent: parentId });
  data.activeNodeId = newId;
  return newId;
}

export function addSmartArtChild(data: SmartArtData, targetId?: string, text?: string): string {
  const refNode = data.nodes.find((nd) => nd.id === targetId) ?? data.nodes[0];
  const newId = nextNodeId(data.nodes);
  data.nodes.push({ id: newId, text: text ?? t("writer.deepFeatures.saNewNodeDefault"), parent: refNode ? refNode.id : null });
  data.activeNodeId = newId;
  return newId;
}

export function deleteSmartArtNodeById(data: SmartArtData, targetId?: string): boolean {
  if (data.nodes.length <= 1) return false;
  const target = data.nodes.find((nd) => nd.id === targetId) ?? data.nodes[data.nodes.length - 1];
  if (!target) return false;
  const fallbackParent = target.parent ?? data.nodes.find((nd) => nd.id !== target.id)?.id ?? null;
  for (const nd of data.nodes) {
    if (nd.parent === target.id) {
      nd.parent = target.parent !== null ? target.parent : nd.id === fallbackParent ? null : fallbackParent;
    }
  }
  data.nodes = data.nodes.filter((nd) => nd.id !== target.id);
  if (!data.nodes.some((nd) => nd.parent === null) && data.nodes[0]) data.nodes[0].parent = null;
  data.activeNodeId = data.nodes[0]?.id;
  return true;
}

export function promoteSmartArtNode(data: SmartArtData, targetId?: string): boolean {
  const target = data.nodes.find((nd) => nd.id === targetId);
  if (!target || !target.parent) return false;
  const parentNode = data.nodes.find((nd) => nd.id === target.parent);
  target.parent = parentNode ? parentNode.parent : null;
  return true;
}

export function demoteSmartArtNode(data: SmartArtData, targetId?: string): boolean {
  const target = data.nodes.find((nd) => nd.id === targetId);
  if (!target) return false;
  const siblings = data.nodes.filter((nd) => nd.parent === target.parent);
  const idx = siblings.findIndex((nd) => nd.id === target.id);
  if (idx <= 0) return false;
  target.parent = siblings[idx - 1].id;
  return true;
}

function buildNodeEditorListDom(
  draft: SmartArtData,
  listHost: HTMLElement
): void {
  listHost.innerHTML = "";
  draft.nodes.forEach((nd, idx) => {
    const row = document.createElement("div");
    const isSel = (draft.activeNodeId ?? draft.nodes[0]?.id) === nd.id;
    row.style.cssText = `display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:4px;background:${isSel ? "#eff6ff" : "transparent"};`;
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "saActiveNode", checked: isSel });
    radio.addEventListener("change", () => {
      draft.activeNodeId = nd.id;
      buildNodeEditorListDom(draft, listHost);
    });
    const badge = document.createElement("span");
    badge.style.cssText = "font-size:11px;color:#64748b;min-width:22px;";
    badge.textContent = `#${idx + 1}`;
    const input = Object.assign(document.createElement("input"), {
      type: "text",
      value: nd.text,
      className: "writer-find-input"
    });
    input.dataset.saNodeInput = nd.id;
    input.style.cssText = "flex:1;padding:4px 8px;font-size:12px;";
    input.addEventListener("focus", () => { draft.activeNodeId = nd.id; });
    input.addEventListener("input", () => { nd.text = input.value; });
    row.append(radio, badge, input);
    listHost.appendChild(row);
  });
}

export function openSmartArtNodeAndLayoutEditor(
  initialData: SmartArtData,
  onCommit: (nextData: SmartArtData) => void
): void {
  const draft: SmartArtData = JSON.parse(JSON.stringify(initialData)) as SmartArtData;
  draft.activeNodeId ??= draft.nodes[0]?.id;

  const body = document.createElement("div");
  body.id = "wo-smartart-editor-body";
  body.style.cssText = "display:flex;flex-direction:column;gap:10px;font-size:12px;";

  const layoutRow = document.createElement("label");
  layoutRow.style.cssText = "display:flex;align-items:center;gap:8px;";
  layoutRow.textContent = t("writer.deepFeatures.saLayoutLabel");
  const select = document.createElement("select");
  select.name = "saLayoutSelect";
  select.className = "writer-find-input";
  select.style.flex = "1";
  for (const opt of SMARTART_LAYOUT_OPTIONS) {
    const optEl = Object.assign(document.createElement("option"), {
      value: opt.kind,
      textContent: t(opt.labelKey),
      selected: (draft.layout ?? "hierarchy") === opt.kind
    });
    select.appendChild(optEl);
  }
  select.addEventListener("change", () => { draft.layout = select.value as SmartArtLayoutKind; });
  layoutRow.appendChild(select);

  const listHost = document.createElement("div");
  listHost.style.cssText = "max-height:200px;overflow-y:auto;border:1px solid #cbd5e1;border-radius:4px;padding:6px;";
  buildNodeEditorListDom(draft, listHost);

  const toolbar = buildSmartArtEditorToolbar(draft, () => buildNodeEditorListDom(draft, listHost));
  body.append(layoutRow, toolbar, listHost);

  openWriterFormDialog({
    title: t("writer.deepFeatures.saEditorTitle"),
    dialogId: "wo-smartart-editor-dialog",
    body,
    widthPx: 460,
    onConfirm: () => {
      onCommit(draft);
      return true;
    }
  });
}

function buildSmartArtEditorToolbar(draft: SmartArtData, refreshList: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
  const actions: Array<{ key: string; labelKey: string; run: () => void }> = [
    { key: "addSibling", labelKey: "writer.deepFeatures.saAddSibling", run: () => { addSmartArtSibling(draft, draft.activeNodeId); refreshList(); } },
    { key: "addChild", labelKey: "writer.deepFeatures.saAddChild", run: () => { addSmartArtChild(draft, draft.activeNodeId); refreshList(); } },
    { key: "delete", labelKey: "writer.deepFeatures.saDeleteNode", run: () => { deleteSmartArtNodeById(draft, draft.activeNodeId); refreshList(); } },
    { key: "promote", labelKey: "writer.deepFeatures.saPromote", run: () => { promoteSmartArtNode(draft, draft.activeNodeId); refreshList(); } },
    { key: "demote", labelKey: "writer.deepFeatures.saDemote", run: () => { demoteSmartArtNode(draft, draft.activeNodeId); refreshList(); } },
    { key: "rtl", labelKey: "writer.deepFeatures.saFlipRtl", run: () => { draft.isRtl = !draft.isRtl; } }
  ];
  for (const act of actions) {
    const btn = Object.assign(document.createElement("button"), {
      type: "button",
      className: "shell-action-pill",
      textContent: t(act.labelKey)
    });
    btn.dataset.saAction = act.key;
    btn.addEventListener("click", act.run);
    bar.appendChild(btn);
  }
  return bar;
}
