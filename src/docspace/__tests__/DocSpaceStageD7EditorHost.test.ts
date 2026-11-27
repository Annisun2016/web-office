import { describe, expect, it } from "vitest";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../../engines/DocxCodec";
import { decodeZipArchive } from "../../engines/ZipArchiveCodec";
import { buildWatermarkSvgDataUri, EditorPolicyGuard } from "../editorWatermarkAndGuards";
import { uint8ArrayToBase64 } from "../editorMainWiring";

async function compressStoreZipToDeflateZip(storeZip: Uint8Array): Promise<Uint8Array> {
  const entries = await decodeZipArchive(storeZip);
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const encoder = new TextEncoder();
  let offset = 0;
  let centralLen = 0;

  for (const [name, raw] of entries.entries()) {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    const writeDone = writer.write(new Uint8Array(raw)).then(() => writer.close());
    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let compLen = 0;
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      compLen += step.value.length;
    }
    await writeDone;
    const comp = new Uint8Array(compLen);
    let pos = 0;
    for (const c of chunks) {
      comp.set(c, pos);
      pos += c.length;
    }
    const nameBytes = encoder.encode(name);
    const lhdr = new Uint8Array(30 + nameBytes.length);
    const lview = new DataView(lhdr.buffer);
    lview.setUint32(0, 0x04034b50, true);
    lview.setUint16(4, 20, true);
    lview.setUint16(6, 0x0800, true);
    lview.setUint16(8, 8, true);
    lview.setUint32(18, comp.length, true);
    lview.setUint32(22, raw.length, true);
    lview.setUint16(26, nameBytes.length, true);
    lhdr.set(nameBytes, 30);

    const chdr = new Uint8Array(46 + nameBytes.length);
    const cview = new DataView(chdr.buffer);
    cview.setUint32(0, 0x02014b50, true);
    cview.setUint16(4, 20, true);
    cview.setUint16(6, 20, true);
    cview.setUint16(8, 0x0800, true);
    cview.setUint16(10, 8, true);
    cview.setUint32(20, comp.length, true);
    cview.setUint32(24, raw.length, true);
    cview.setUint16(28, nameBytes.length, true);
    cview.setUint32(42, offset, true);
    chdr.set(nameBytes, 46);

    localParts.push(lhdr, comp);
    centralParts.push(chdr);
    offset += lhdr.length + comp.length;
    centralLen += chdr.length;
  }
  const eocd = new Uint8Array(22);
  const eview = new DataView(eocd.buffer);
  eview.setUint32(0, 0x06054b50, true);
  eview.setUint16(8, centralParts.length, true);
  eview.setUint16(10, centralParts.length, true);
  eview.setUint32(12, centralLen, true);
  eview.setUint32(16, offset, true);

  const total = offset + centralLen + 22;
  const out = new Uint8Array(total);
  let cur = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cur);
    cur += part.length;
  }
  return out;
}

describe("Stage D7: 四大编辑器宿主桥接、防篡改斜向访客水印与权限策略锁验收", () => {
  it("buildWatermarkSvgDataUri 安全转义特殊字符并生成斜向旋转 SVG Data URI", () => {
    const uri = buildWatermarkSvgDataUri("CONFIDENTIAL | <Alice & Bob>");
    const decoded = decodeURIComponent(uri.replace("data:image/svg+xml;utf8,", ""));
    expect(decoded).toContain("CONFIDENTIAL | &lt;Alice &amp; Bob&gt;");
    expect(decoded).toContain('transform="rotate(-24 180 110)"');
  });

  it("EditorPolicyGuard 精确跟踪初始只读态与收到服务端 Drop 后的动态只读降级", () => {
    const guard = new EditorPolicyGuard(
      {
        edit: true,
        download: false,
        print: false,
        copy: false,
        review: true,
        comment: true,
        fillForms: true,
        modifyFilter: false,
        modifyContentControl: true,
        protect: false
      },
      false,
      () => undefined
    );
    expect(guard.isReadOnly()).toBe(false);
    guard.enforceReadOnlyNow();
    expect(guard.isReadOnly()).toBe(true);
  });

  it("uint8ArrayToBase64 无损编码二进制文档流供 Callback status 2/6 保存", () => {
    const raw = new TextEncoder().encode("DocSpace-Binary-Check");
    expect(atob(uint8ArrayToBase64(raw))).toBe("DocSpace-Binary-Check");
  });

  it("大体积 Deflate 压缩真实 .docx 文档（>64KB 解压流）无背压死锁且完整解析正文", async () => {
    const largeHtml = Array.from({ length: 180 }, (_, idx) => `<p>报价系统需求评审会议纪要 第 ${idx + 1} 条核心决议与排期结论</p>`).join("");
    const storeDocx = exportWriterDocToDocxBytes(largeHtml);
    const deflateDocx = await compressStoreZipToDeflateZip(storeDocx);
    const parsed = await importDocxBytesToWriterDoc(deflateDocx);
    expect(parsed.html).toContain("报价系统需求评审会议纪要 第 1 条核心决议");
    expect(parsed.html).toContain("第 180 条核心决议");
  });
});
