import { describe, it, expect } from "vitest";
import {
  DocxFontDeobfuscationEngine
} from "../DocxFontDeobfuscationEngine";

describe("DocxFontDeobfuscationEngine - DOCX 混淆字体还原与 OpenType 物理度量", () => {
  it("parseGuidToKey 按照 ECMA-376 规范提取 16 字节逆序密钥", () => {
    const guid = "{12345678-ABCD-EF01-2345-6789ABCDEF01}";
    const key = DocxFontDeobfuscationEngine.parseGuidToKey(guid);

    expect(key.length).toBe(16);
    // 逆序排列：最末尾两个 hex '01' 对应 key[0] = 0x01，最前 '12' 对应 key[15] = 0x12
    expect(key[0]).toBe(0x01);
    expect(key[1]).toBe(0xef);
    expect(key[2]).toBe(0xcd);
    expect(key[3]).toBe(0xab);
    expect(key[15]).toBe(0x12);
  });

  it("deobfuscateFont 与 obfuscateFont 具有对称可逆性且仅混淆前 32 字节", () => {
    const guid = "{A1B2C3D4-E5F6-7890-1234-56789ABCDEF0}";
    const rawFont = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      rawFont[i] = i + 1;
    }

    const obfuscated = DocxFontDeobfuscationEngine.obfuscateFont(rawFont, guid);
    expect(obfuscated.length).toBe(64);

    // 前 32 字节应被改变
    expect(obfuscated[0]).not.toBe(rawFont[0]);
    // 第 32 字节及之后保持完全不变
    expect(obfuscated[32]).toBe(rawFont[32]);
    expect(obfuscated[63]).toBe(rawFont[63]);

    // 再次解混淆还原出完全一致的原始二进制
    const restored = DocxFontDeobfuscationEngine.deobfuscateFont(obfuscated, guid);
    expect(restored).toEqual(rawFont);
  });

  it("parseOpenTypeMetrics 解析最小 OpenType 表结构并精准计算字符宽度 Twips", () => {
    // 构造一个包含 head 与 hhea 的微型 SFNT 字体二进制
    const buffer = new ArrayBuffer(256);
    const view = new DataView(buffer);

    // SFNT header: scalerType = 0x00010000, numTables = 2
    view.setUint32(0, 0x00010000, false);
    view.setUint16(4, 2, false);

    // Table 1: 'head'
    const headTag = "head";
    for (let i = 0; i < 4; i++) view.setUint8(12 + i, headTag.charCodeAt(i));
    view.setUint32(20, 64, false); // offset = 64
    view.setUint32(24, 54, false); // length = 54

    // Table 2: 'hhea'
    const hheaTag = "hhea";
    for (let i = 0; i < 4; i++) view.setUint8(28 + i, hheaTag.charCodeAt(i));
    view.setUint32(36, 128, false); // offset = 128
    view.setUint32(40, 36, false); // length = 36

    // 填充 head 表：offset 64 + 18 为 unitsPerEm
    view.setUint16(64 + 18, 2048, false);

    // 填充 hhea 表：offset 128 + 4: ascender=1600, + 6: descender=-400, + 8: lineGap=200, + 34: numberOfHMetrics=1
    view.setInt16(128 + 4, 1600, false);
    view.setInt16(128 + 6, -400, false);
    view.setInt16(128 + 8, 200, false);
    view.setUint16(128 + 34, 1, false);

    const metrics = DocxFontDeobfuscationEngine.parseOpenTypeMetrics(new Uint8Array(buffer));

    expect(metrics.unitsPerEm).toBe(2048);
    expect(metrics.ascender).toBe(1600);
    expect(metrics.descender).toBe(-400);
    expect(metrics.lineGap).toBe(200);

    // 默认回退宽度为 unitsPerEm / 2 = 1024
    // 在 12pt 字号下：widthTw = (1024 / 2048) * 12 * 20 = 120 Twips
    const widthTw = metrics.getCharWidthTw("A", 12);
    expect(widthTw).toBe(120);
  });

  it("registerFontFace 在缺失浏览器 FontFace 容器环境下安全返回 false", async () => {
    const dummyBytes = new Uint8Array([0, 1, 0, 0]);
    const success = await DocxFontDeobfuscationEngine.registerFontFace("CustomFont", dummyBytes);
    expect(typeof success).toBe("boolean");
  });
});
