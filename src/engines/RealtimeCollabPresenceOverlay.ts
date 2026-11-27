/**
 * 实时协作客户端与远端多用户彩色光标渲染层：
 * 直接对接后端 realtime CollabHub 协议（collab:op / collab:cursor），
 * 将 RGA 文本 CRDT、LWW 单元格 CRDT 与画布远端彩色光标徽标打通。
 */
import {
  LwwSheetCellCrdtMap,
  RemoteCursorPresenceTracker,
  RgaTextCrdtDocument,
  type CrdtOpId,
  type LwwCellUpdate,
  type RemoteCursorPresence,
  type RgaTextNode
} from "./RealtimeCrdtCollabEngine";

export type CollabCrdtWirePayload =
  | { readonly opKind: "rga_insert"; readonly node: RgaTextNode }
  | { readonly opKind: "rga_delete"; readonly targetId: CrdtOpId }
  | { readonly opKind: "lww_cell"; readonly update: LwwCellUpdate };

export interface CollabRealtimeWireEnvelope {
  readonly type: "collab:op" | "collab:cursor" | "collab:sync";
  readonly payload?: unknown;
}

export class RealtimeCollabSessionClient {
  public readonly textCrdt: RgaTextCrdtDocument;
  public readonly sheetCrdt = new LwwSheetCellCrdtMap();
  public readonly presence = new RemoteCursorPresenceTracker();
  private readonly sendWireFn: (msg: CollabRealtimeWireEnvelope) => void;

  constructor(siteId: string, sendWireFn: (msg: CollabRealtimeWireEnvelope) => void) {
    this.textCrdt = new RgaTextCrdtDocument(siteId);
    this.sendWireFn = sendWireFn;
  }

  public broadcastTextInsert(visibleIndex: number, ch: string): RgaTextNode {
    const node = this.textCrdt.localInsert(visibleIndex, ch);
    this.sendWireFn({ type: "collab:op", payload: { opKind: "rga_insert", node } satisfies CollabCrdtWirePayload });
    return node;
  }

  public broadcastTextDelete(visibleIndex: number): CrdtOpId | null {
    const targetId = this.textCrdt.localDelete(visibleIndex);
    if (targetId) {
      this.sendWireFn({ type: "collab:op", payload: { opKind: "rga_delete", targetId } satisfies CollabCrdtWirePayload });
    }
    return targetId;
  }

  public broadcastCellUpdate(update: LwwCellUpdate): boolean {
    const applied = this.sheetCrdt.applyUpdate(update);
    if (applied) {
      this.sendWireFn({ type: "collab:op", payload: { opKind: "lww_cell", update } satisfies CollabCrdtWirePayload });
    }
    return applied;
  }

  public broadcastCursor(cursor: RemoteCursorPresence): void {
    this.presence.upsertPeer(cursor);
    this.sendWireFn({ type: "collab:cursor", payload: cursor });
  }

  public receiveWireEnvelope(msg: CollabRealtimeWireEnvelope): boolean {
    if (msg.type === "collab:cursor" && msg.payload && typeof msg.payload === "object") {
      this.presence.upsertPeer(msg.payload as RemoteCursorPresence);
      return true;
    }
    if (msg.type === "collab:op" && msg.payload && typeof msg.payload === "object") {
      const p = msg.payload as CollabCrdtWirePayload;
      if (p.opKind === "rga_insert") { this.textCrdt.applyRemoteInsert(p.node); return true; }
      if (p.opKind === "rga_delete") { this.textCrdt.applyRemoteDelete(p.targetId); return true; }
      if (p.opKind === "lww_cell") return this.sheetCrdt.applyUpdate(p.update);
    }
    return false;
  }
}

/** 在编辑器画布宿主容器上渲染远端协作者的彩色光标竖线与姓名徽标。 */
export function renderRemoteCursorsOverlay(
  hostContainer: HTMLElement,
  peers: readonly RemoteCursorPresence[],
  selfUserId?: string
): HTMLElement {
  const existing = hostContainer.querySelector<HTMLElement>("[data-wo-remote-cursors-layer]");
  const layer = existing ?? document.createElement("div");
  if (!existing) {
    layer.setAttribute("data-wo-remote-cursors-layer", "1");
    layer.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:40;overflow:hidden;";
    hostContainer.appendChild(layer);
  }
  layer.innerHTML = "";
  for (const peer of peers) {
    if (selfUserId && peer.userId === selfUserId) continue;
    const marker = document.createElement("div");
    marker.setAttribute("data-wo-peer-cursor", peer.userId);
    const leftPx = Math.min(92, (peer.focusOffset % 80) * 1.1 + 4);
    const topPx = Math.min(88, Math.floor(peer.focusOffset / 80) * 6 + 6);
    marker.style.cssText = `position:absolute;left:${leftPx.toFixed(1)}%;top:${topPx.toFixed(1)}%;border-left:2px solid ${peer.colorHex};height:18px;`;
    const badge = document.createElement("span");
    badge.textContent = peer.displayName;
    badge.style.cssText = `position:absolute;top:-16px;left:-2px;background:${peer.colorHex};color:#fff;font-size:10px;padding:1px 5px;border-radius:3px;white-space:nowrap;`;
    marker.appendChild(badge);
    layer.appendChild(marker);
  }
  return layer;
}
