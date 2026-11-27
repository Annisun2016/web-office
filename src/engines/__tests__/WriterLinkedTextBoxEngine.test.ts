import { describe, it, expect } from "vitest";
import {
  WriterLinkedTextBoxEngine,
  type LinkedTextBoxDef
} from "../WriterLinkedTextBoxEngine";

describe("WriterLinkedTextBoxEngine", () => {
  it("should distribute text sequentially across chained text boxes", () => {
    const boxes: LinkedTextBoxDef[] = [
      { id: "box-1", capacityChars: 5, nextBoxId: "box-2" },
      { id: "box-2", capacityChars: 5, nextBoxId: "box-3" },
      { id: "box-3", capacityChars: 5 }
    ];

    const result = WriterLinkedTextBoxEngine.flowTextThroughChain(
      "一二三四五六七八九十十一",
      boxes
    );

    expect(result.allocations.length).toBe(3);
    expect(result.allocations[0].content).toBe("一二三四五");
    expect(result.allocations[0].isFilled).toBe(true);

    expect(result.allocations[1].content).toBe("六七八九十");
    expect(result.allocations[1].isFilled).toBe(true);

    expect(result.allocations[2].content).toBe("十一");
    expect(result.allocations[2].isFilled).toBe(false);

    expect(result.hasOverflow).toBe(false);
    expect(result.overflowText).toBe("");
  });

  it("should capture overflow text when capacity is exceeded", () => {
    const boxes: LinkedTextBoxDef[] = [
      { id: "box-a", capacityChars: 4 }
    ];

    const result = WriterLinkedTextBoxEngine.flowTextThroughChain("超量排版文本流", boxes);
    expect(result.allocations[0].content).toBe("超量排版");
    expect(result.hasOverflow).toBe(true);
    expect(result.overflowText).toBe("文本流");

    const html = WriterLinkedTextBoxEngine.renderBoxHtml("box-a", result.allocations[0].content, result.hasOverflow);
    expect(html).toContain("wo-box-overflow-badge");
  });
});
