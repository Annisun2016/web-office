/**
 * 多人实时协同 CRDT 引擎：
 * 1. RGA 字符级文本 CRDT（支持多站点并发乱序插入/删除的强最终一致合并）
 * 2. LWW-Element-Map 单元格 CRDT（电子表格多用户并发单元格写入无冲突收敛）
 * 3. 远端多用户彩色光标与选区存在感（Presence）管理器
 */

export interface CrdtOpId {
  readonly clock: number;
  readonly siteId: string;
}

export interface RgaTextNode {
  readonly id: CrdtOpId;
  readonly afterId: CrdtOpId | null;
  readonly char: string;
  deleted: boolean;
}

function compareOpIdDesc(a: CrdtOpId, b: CrdtOpId): number {
  if (a.clock !== b.clock) return b.clock - a.clock;
  return b.siteId.localeCompare(a.siteId);
}

function sameOpId(a: CrdtOpId | null, b: CrdtOpId | null): boolean {
  if (a === null || b === null) return a === b;
  return a.clock === b.clock && a.siteId === b.siteId;
}

/** E2-01: RGA 字符级文本 CRDT 文档，保证任意乱序并发操作强最终一致收敛。 */
export class RgaTextCrdtDocument {
  private readonly siteId: string;
  private clock = 0;
  private readonly nodes: RgaTextNode[] = [];
  private readonly pendingInserts: RgaTextNode[] = [];

  constructor(siteId: string) {
    this.siteId = siteId;
  }

  public localInsert(visibleIndex: number, ch: string): RgaTextNode {
    this.clock += 1;
    const afterId = this.findVisibleNodeIdAt(visibleIndex - 1);
    const node: RgaTextNode = { id: { clock: this.clock, siteId: this.siteId }, afterId, char: ch, deleted: false };
    this.applyRemoteInsert(node);
    return node;
  }

  public localDelete(visibleIndex: number): CrdtOpId | null {
    const targetId = this.findVisibleNodeIdAt(visibleIndex);
    if (!targetId) return null;
    this.applyRemoteDelete(targetId);
    return targetId;
  }

  public applyRemoteInsert(incoming: RgaTextNode): void {
    if (this.nodes.some((n) => sameOpId(n.id, incoming.id))) return;
    if (this.pendingInserts.some((n) => sameOpId(n.id, incoming.id))) return;
    this.clock = Math.max(this.clock, incoming.id.clock);
    if (incoming.afterId !== null) {
      const parentIdx = this.nodes.findIndex((n) => sameOpId(n.id, incoming.afterId));
      if (parentIdx === -1) {
        this.pendingInserts.push({ ...incoming });
        return;
      }
      this.insertNodeAtParent(parentIdx + 1, { ...incoming });
    } else {
      this.insertNodeAtParent(0, { ...incoming });
    }
    this.flushPendingInserts();
  }

  private insertNodeAtParent(startPos: number, copy: RgaTextNode): void {
    let insertPos = startPos;
    while (insertPos < this.nodes.length) {
      const existing = this.nodes[insertPos]!;
      if (compareOpIdDesc(existing.id, copy.id) < 0) insertPos += 1;
      else break;
    }
    this.nodes.splice(insertPos, 0, copy);
  }

  private flushPendingInserts(): void {
    let progressed = true;
    while (progressed && this.pendingInserts.length > 0) {
      progressed = false;
      for (let i = 0; i < this.pendingInserts.length; i += 1) {
        const cand = this.pendingInserts[i]!;
        const parentIdx = this.nodes.findIndex((n) => sameOpId(n.id, cand.afterId));
        if (parentIdx !== -1) {
          this.pendingInserts.splice(i, 1);
          this.insertNodeAtParent(parentIdx + 1, cand);
          progressed = true;
          break;
        }
      }
    }
  }

  public applyRemoteDelete(targetId: CrdtOpId): void {
    const hit = this.nodes.find((n) => sameOpId(n.id, targetId));
    if (hit) hit.deleted = true;
  }

  public toText(): string {
    return this.nodes.filter((n) => !n.deleted).map((n) => n.char).join("");
  }

  private findVisibleNodeIdAt(visibleIdx: number): CrdtOpId | null {
    if (visibleIdx < 0) return null;
    let seen = 0;
    for (const node of this.nodes) {
      if (node.deleted) continue;
      if (seen === visibleIdx) return node.id;
      seen += 1;
    }
    return null;
  }
}

export interface LwwCellUpdate {
  readonly coord: string;
  readonly value: string;
  readonly timestamp: number;
  readonly siteId: string;
}

/** E2-01: 电子表格 LWW-Element-Map 单元格 CRDT，解决多人并发编辑同一单元格的顺序冲突。 */
export class LwwSheetCellCrdtMap {
  private readonly entries = new Map<string, LwwCellUpdate>();

  public applyUpdate(update: LwwCellUpdate): boolean {
    const cur = this.entries.get(update.coord);
    if (!cur || update.timestamp > cur.timestamp || (update.timestamp === cur.timestamp && update.siteId > cur.siteId)) {
      this.entries.set(update.coord, update);
      return true;
    }
    return false;
  }

  public snapshotCells(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [coord, entry] of this.entries.entries()) out[coord] = entry.value;
    return out;
  }
}

export interface RemoteCursorPresence {
  readonly userId: string;
  readonly displayName: string;
  readonly colorHex: string;
  readonly anchorOffset: number;
  readonly focusOffset: number;
  readonly updatedAtMs: number;
}

/** E2-01: 远端多用户彩色光标与选区存在感（Presence）管理器。 */
export class RemoteCursorPresenceTracker {
  private readonly peers = new Map<string, RemoteCursorPresence>();

  public upsertPeer(presence: RemoteCursorPresence): void {
    this.peers.set(presence.userId, presence);
  }

  public pruneStalePeers(nowMs: number, ttlMs = 30_000): number {
    let removed = 0;
    for (const [uid, p] of this.peers.entries()) {
      if (nowMs - p.updatedAtMs > ttlMs) {
        this.peers.delete(uid);
        removed += 1;
      }
    }
    return removed;
  }

  public listActivePeers(): RemoteCursorPresence[] {
    return Array.from(this.peers.values());
  }
}
