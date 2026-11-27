/**
 * OLE2 / CFBF (Compound File Binary Format) 通用读写底座。
 * 供旧版 .doc / .xls / .ppt 二进制格式、vbaProject.bin 宏工程及嵌入式 OLE 对象共用。
 */

const CFBF_SIGNATURE: readonly number[] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const SECTOR_SIZE_V3 = 512;
const MINI_SECTOR_SIZE = 64;
const MINI_STREAM_CUTOFF = 4096;
const DIR_ENTRY_SIZE = 128;
const FREE_SECT = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;
const FAT_SECT = 0xfffffffd;
const NO_STREAM = 0xffffffff;
const HEADER_DIFAT_COUNT = 109;
const MAX_CHAIN_STEPS = 262144;

export interface CfbfDirectoryEntry {
  readonly id: number;
  readonly name: string;
  readonly objectType: number;
  readonly leftSiblingId: number;
  readonly rightSiblingId: number;
  readonly childId: number;
  readonly startSector: number;
  readonly streamSize: number;
}

export interface CfbfParsedArchive {
  readonly sectorSize: number;
  readonly miniSectorSize: number;
  readonly miniStreamCutoff: number;
  readonly entries: readonly CfbfDirectoryEntry[];
  readonly streams: ReadonlyMap<string, Uint8Array>;
}

export interface CfbfBuildStreamInput {
  readonly name: string;
  readonly content: Uint8Array;
}

interface CfbfHeaderInfo {
  readonly sectorSize: number;
  readonly miniSectorSize: number;
  readonly dirStartSector: number;
  readonly miniStreamCutoff: number;
  readonly miniFatStartSector: number;
  readonly miniFatSectorCount: number;
  readonly difatStartSector: number;
  readonly difatSectorCount: number;
  readonly headerDifat: readonly number[];
}

export function isCfbfSignature(bytes: Uint8Array): boolean {
  if (bytes.length < SECTOR_SIZE_V3) return false;
  for (let i = 0; i < CFBF_SIGNATURE.length; i += 1) {
    if (bytes[i] !== CFBF_SIGNATURE[i]) return false;
  }
  return true;
}

function readHeaderInfo(bytes: Uint8Array): CfbfHeaderInfo {
  if (!isCfbfSignature(bytes)) {
    throw new Error("CFBF 解析失败：缺少标准 OLE2 复合文档签名 D0 CF 11 E0");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = view.getUint16(30, true);
  const miniShift = view.getUint16(32, true);
  const sectorSize = sectorShift === 12 ? 4096 : 512;
  const miniSectorSize = miniShift >= 4 && miniShift <= 10 ? 1 << miniShift : MINI_SECTOR_SIZE;
  const headerDifat: number[] = [];
  for (let i = 0; i < HEADER_DIFAT_COUNT; i += 1) {
    const sect = view.getUint32(76 + i * 4, true);
    if (sect !== FREE_SECT) headerDifat.push(sect);
  }
  return {
    sectorSize,
    miniSectorSize,
    dirStartSector: view.getUint32(48, true),
    miniStreamCutoff: view.getUint32(56, true) || MINI_STREAM_CUTOFF,
    miniFatStartSector: view.getUint32(60, true),
    miniFatSectorCount: view.getUint32(64, true),
    difatStartSector: view.getUint32(68, true),
    difatSectorCount: view.getUint32(72, true),
    headerDifat
  };
}

function getSectorOffset(sectorId: number, sectorSize: number): number {
  return (sectorId + 1) * sectorSize;
}

function buildFatTable(bytes: Uint8Array, header: CfbfHeaderInfo): Uint32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fatSectors: number[] = [...header.headerDifat];
  let difatSect = header.difatStartSector;
  let difatSteps = 0;
  const entriesPerSect = header.sectorSize / 4;
  while (difatSect !== END_OF_CHAIN && difatSect !== FREE_SECT && difatSteps < header.difatSectorCount && difatSteps < 4096) {
    const off = getSectorOffset(difatSect, header.sectorSize);
    if (off + header.sectorSize > bytes.length) break;
    for (let i = 0; i < entriesPerSect - 1; i += 1) {
      const s = view.getUint32(off + i * 4, true);
      if (s !== FREE_SECT) fatSectors.push(s);
    }
    difatSect = view.getUint32(off + (entriesPerSect - 1) * 4, true);
    difatSteps += 1;
  }
  const fat = new Uint32Array(fatSectors.length * entriesPerSect);
  for (let sIdx = 0; sIdx < fatSectors.length; sIdx += 1) {
    const off = getSectorOffset(fatSectors[sIdx], header.sectorSize);
    if (off < 0 || off + header.sectorSize > bytes.length) continue;
    for (let j = 0; j < entriesPerSect; j += 1) {
      fat[sIdx * entriesPerSect + j] = view.getUint32(off + j * 4, true);
    }
  }
  return fat;
}

function readSectorChainBytes(
  bytes: Uint8Array,
  fat: Uint32Array,
  startSector: number,
  sectorSize: number,
  expectedLength?: number
): Uint8Array {
  if (startSector === END_OF_CHAIN || startSector === FREE_SECT) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  const visited = new Set<number>();
  let cur = startSector;
  let total = 0;
  while (cur !== END_OF_CHAIN && cur !== FREE_SECT && cur < fat.length && !visited.has(cur) && visited.size < MAX_CHAIN_STEPS) {
    visited.add(cur);
    const off = getSectorOffset(cur, sectorSize);
    if (off < 0 || off >= bytes.length) break;
    const end = Math.min(bytes.length, off + sectorSize);
    const slice = bytes.subarray(off, end);
    chunks.push(slice);
    total += slice.length;
    if (expectedLength !== undefined && total >= expectedLength) break;
    cur = fat[cur];
  }
  const outLen = expectedLength !== undefined ? Math.min(expectedLength, total) : total;
  const out = new Uint8Array(outLen);
  let pos = 0;
  for (const ch of chunks) {
    const copyLen = Math.min(ch.length, outLen - pos);
    if (copyLen <= 0) break;
    out.set(ch.subarray(0, copyLen), pos);
    pos += copyLen;
  }
  return out;
}

function readMiniStreamBytes(
  miniContainer: Uint8Array,
  miniFat: Uint32Array,
  startSector: number,
  miniSectorSize: number,
  streamSize: number
): Uint8Array {
  const out = new Uint8Array(streamSize);
  const visited = new Set<number>();
  let cur = startSector;
  let pos = 0;
  while (cur !== END_OF_CHAIN && cur !== FREE_SECT && cur < miniFat.length && !visited.has(cur) && pos < streamSize) {
    visited.add(cur);
    const off = cur * miniSectorSize;
    if (off >= miniContainer.length) break;
    const copyLen = Math.min(miniSectorSize, miniContainer.length - off, streamSize - pos);
    out.set(miniContainer.subarray(off, off + copyLen), pos);
    pos += copyLen;
    cur = miniFat[cur];
  }
  return out;
}

function parseDirectoryEntries(dirBytes: Uint8Array, sectorSize: number): CfbfDirectoryEntry[] {
  const view = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const count = Math.floor(dirBytes.length / DIR_ENTRY_SIZE);
  const entries: CfbfDirectoryEntry[] = [];
  for (let id = 0; id < count; id += 1) {
    const base = id * DIR_ENTRY_SIZE;
    const nameLenBytes = view.getUint16(base + 64, true);
    const objectType = dirBytes[base + 66];
    if (objectType === 0 || nameLenBytes < 2 || nameLenBytes > 64) continue;
    let name = "";
    for (let p = 0; p < nameLenBytes - 2; p += 2) {
      name += String.fromCharCode(view.getUint16(base + p, true));
    }
    const lowSize = view.getUint32(base + 120, true);
    const highSize = sectorSize === 4096 ? view.getUint32(base + 124, true) : 0;
    entries.push({
      id,
      name,
      objectType,
      leftSiblingId: view.getUint32(base + 68, true),
      rightSiblingId: view.getUint32(base + 72, true),
      childId: view.getUint32(base + 76, true),
      startSector: view.getUint32(base + 116, true),
      streamSize: highSize * 0x100000000 + lowSize
    });
  }
  return entries;
}

function collectDirectoryPaths(entries: readonly CfbfDirectoryEntry[]): Map<number, string> {
  const byId = new Map<number, CfbfDirectoryEntry>();
  for (const e of entries) byId.set(e.id, e);
  const paths = new Map<number, string>();
  const walkTree = (nodeId: number, prefix: string, seen: Set<number>): void => {
    if (nodeId === NO_STREAM || seen.has(nodeId)) return;
    seen.add(nodeId);
    const node = byId.get(nodeId);
    if (!node) return;
    walkTree(node.leftSiblingId, prefix, seen);
    const fullPath = prefix ? `${prefix}/${node.name}` : node.name;
    paths.set(node.id, fullPath);
    if (node.objectType === 1 || node.objectType === 5) {
      walkTree(node.childId, node.objectType === 5 ? "" : fullPath, seen);
    }
    walkTree(node.rightSiblingId, prefix, seen);
  };
  const root = byId.get(0);
  if (root) walkTree(root.childId, "", new Set<number>([0]));
  return paths;
}

export function parseCfbfArchive(bytes: Uint8Array): CfbfParsedArchive {
  const header = readHeaderInfo(bytes);
  const fat = buildFatTable(bytes, header);
  const dirBytes = readSectorChainBytes(bytes, fat, header.dirStartSector, header.sectorSize);
  const entries = parseDirectoryEntries(dirBytes, header.sectorSize);
  const root = entries.find((e) => e.id === 0);
  const miniFatRaw = header.miniFatSectorCount > 0
    ? readSectorChainBytes(bytes, fat, header.miniFatStartSector, header.sectorSize, header.miniFatSectorCount * header.sectorSize)
    : new Uint8Array(0);
  const miniFat = new Uint32Array(Math.floor(miniFatRaw.length / 4));
  const mfView = new DataView(miniFatRaw.buffer, miniFatRaw.byteOffset, miniFatRaw.byteLength);
  for (let i = 0; i < miniFat.length; i += 1) miniFat[i] = mfView.getUint32(i * 4, true);
  const miniContainer = root && root.streamSize > 0
    ? readSectorChainBytes(bytes, fat, root.startSector, header.sectorSize, root.streamSize)
    : new Uint8Array(0);
  const pathMap = collectDirectoryPaths(entries);
  const streams = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.objectType !== 2) continue;
    const path = pathMap.get(entry.id) ?? entry.name;
    const isMini = entry.streamSize < header.miniStreamCutoff && miniContainer.length > 0 && miniFat.length > 0;
    const data = entry.streamSize === 0
      ? new Uint8Array(0)
      : isMini
        ? readMiniStreamBytes(miniContainer, miniFat, entry.startSector, header.miniSectorSize, entry.streamSize)
        : readSectorChainBytes(bytes, fat, entry.startSector, header.sectorSize, entry.streamSize);
    streams.set(path, data);
  }
  return {
    sectorSize: header.sectorSize,
    miniSectorSize: header.miniSectorSize,
    miniStreamCutoff: header.miniStreamCutoff,
    entries,
    streams
  };
}

function writeDirEntry(
  buf: Uint8Array,
  slot: number,
  name: string,
  objectType: number,
  leftId: number,
  rightId: number,
  childId: number,
  startSector: number,
  streamSize: number
): void {
  const base = slot * DIR_ENTRY_SIZE;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const truncated = name.slice(0, 31);
  for (let i = 0; i < truncated.length; i += 1) {
    view.setUint16(base + i * 2, truncated.charCodeAt(i), true);
  }
  view.setUint16(base + truncated.length * 2, 0, true);
  view.setUint16(base + 64, (truncated.length + 1) * 2, true);
  buf[base + 66] = objectType;
  buf[base + 67] = 1;
  view.setUint32(base + 68, leftId, true);
  view.setUint32(base + 72, rightId, true);
  view.setUint32(base + 76, childId, true);
  view.setUint32(base + 116, startSector, true);
  view.setUint32(base + 120, streamSize >>> 0, true);
}

function writeCfbfHeaderV3(
  out: Uint8Array,
  view: DataView,
  fatSectors: number,
  fatStartSect: number
): void {
  for (let i = 0; i < CFBF_SIGNATURE.length; i += 1) out[i] = CFBF_SIGNATURE[i];
  view.setUint16(24, 0x003e, true);
  view.setUint16(26, 0x0003, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, fatSectors, true);
  view.setUint32(48, 0, true);
  view.setUint32(56, 0, true);
  view.setUint32(60, END_OF_CHAIN, true);
  view.setUint32(64, 0, true);
  view.setUint32(68, END_OF_CHAIN, true);
  view.setUint32(72, 0, true);
  for (let i = 0; i < HEADER_DIFAT_COUNT; i += 1) {
    view.setUint32(76 + i * 4, i < fatSectors ? fatStartSect + i : FREE_SECT, true);
  }
}

/**
 * 构建标准 OLE2 / CFBF v3 (512 字节扇区) 复合文档字节流。
 * 所有流直接存放于常规扇区（miniStreamCutoff=0），兼容全部标准 OLE2 读取器。
 */
export function buildCfbfArchive(inputs: readonly CfbfBuildStreamInput[]): Uint8Array {
  const dirSectors = Math.max(1, Math.ceil(((inputs.length + 1) * DIR_ENTRY_SIZE) / SECTOR_SIZE_V3));
  const streamMeta: Array<{ startSect: number; sectCount: number; input: CfbfBuildStreamInput }> = [];
  let nextSect = dirSectors;
  for (const inp of inputs) {
    const sectCount = inp.content.length === 0 ? 0 : Math.ceil(inp.content.length / SECTOR_SIZE_V3);
    streamMeta.push({ startSect: sectCount > 0 ? nextSect : END_OF_CHAIN, sectCount, input: inp });
    nextSect += sectCount;
  }
  const fatEntriesPerSect = SECTOR_SIZE_V3 / 4;
  let fatSectors = Math.max(1, Math.ceil((nextSect + 1) / fatEntriesPerSect));
  while (nextSect + fatSectors > fatSectors * fatEntriesPerSect) fatSectors += 1;
  const out = new Uint8Array((nextSect + fatSectors + 1) * SECTOR_SIZE_V3);
  const view = new DataView(out.buffer);
  writeCfbfHeaderV3(out, view, fatSectors, nextSect);
  const dirBuf = out.subarray(SECTOR_SIZE_V3, (dirSectors + 1) * SECTOR_SIZE_V3);
  writeDirEntry(dirBuf, 0, "Root Entry", 5, NO_STREAM, NO_STREAM, inputs.length > 0 ? 1 : NO_STREAM, END_OF_CHAIN, 0);
  for (let i = 0; i < streamMeta.length; i += 1) {
    const item = streamMeta[i];
    writeDirEntry(dirBuf, i + 1, item.input.name, 2, NO_STREAM, i + 1 < streamMeta.length ? i + 2 : NO_STREAM, NO_STREAM, item.startSect, item.input.content.length);
    if (item.sectCount > 0) out.set(item.input.content, getSectorOffset(item.startSect, SECTOR_SIZE_V3));
  }
  const fat = new Uint32Array(fatSectors * fatEntriesPerSect);
  fat.fill(FREE_SECT);
  for (let i = 0; i < dirSectors; i += 1) fat[i] = i + 1 < dirSectors ? i + 1 : END_OF_CHAIN;
  for (const item of streamMeta) {
    for (let k = 0; k < item.sectCount; k += 1) fat[item.startSect + k] = k + 1 < item.sectCount ? item.startSect + k + 1 : END_OF_CHAIN;
  }
  for (let f = 0; f < fatSectors; f += 1) fat[nextSect + f] = FAT_SECT;
  const fatStartByte = getSectorOffset(nextSect, SECTOR_SIZE_V3);
  for (let i = 0; i < fat.length; i += 1) view.setUint32(fatStartByte + i * 4, fat[i], true);
  return out;
}
