import { describe, it, expect } from "vitest";
import { WriterRareCharacterEngine } from "../WriterRareCharacterEngine";

describe("WriterRareCharacterEngine", () => {
  it("should identify PUA and extension characters accurately", () => {
    // 䶮 U+4DAE (Ext A)
    expect(WriterRareCharacterEngine.isRareCjkCharacter(0x4dae)).toBe(true);
    // PUA U+E001
    expect(WriterRareCharacterEngine.isRareCjkCharacter(0xe001)).toBe(true);
    // 常见字 "中" U+4E2D
    expect(WriterRareCharacterEngine.isRareCjkCharacter(0x4e2d)).toBe(false);
  });

  it("should scan text and detect rare characters with position", () => {
    const text = "公民姓名：张\u4DAE，测试\uE005字符。";
    const occurrences = WriterRareCharacterEngine.scanRareCharacters(text);

    expect(occurrences.length).toBe(2);
    expect(occurrences[0].char).toBe("\u4DAE");
    expect(occurrences[0].isPua).toBe(false);
    expect(occurrences[1].char).toBe("\uE005");
    expect(occurrences[1].isPua).toBe(true);
  });

  it("should wrap rare characters with metric preserving inline spans", () => {
    const text = "任\u4DAE同志";
    const wrapped = WriterRareCharacterEngine.wrapRareCharacters(text);

    expect(wrapped).toContain('class="wo-cjk-rare-char"');
    expect(wrapped).toContain("width:1em;height:1em;");
    expect(wrapped).toContain("\u4DAE");
  });
});
