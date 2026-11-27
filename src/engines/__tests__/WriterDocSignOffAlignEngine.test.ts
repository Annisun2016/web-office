import { describe, it, expect } from "vitest";
import { WriterDocSignOffAlignEngine, type DocSignOffConfig } from "../WriterDocSignOffAlignEngine";

describe("WriterDocSignOffAlignEngine", () => {
  it("should layout single signer correctly aligned with document number", () => {
    const config: DocSignOffConfig = {
      documentNumber: "国办发〔2026〕12号",
      signers: [{ name: "张三" }]
    };

    const result = WriterDocSignOffAlignEngine.layoutSignOff(config);

    expect(result.docNumPos.text).toBe("国办发〔2026〕12号");
    expect(result.signerPositions.length).toBe(1);
    expect(result.signerPositions[0].name).toBe("张三");
    expect(result.signerPositions[0].title).toBe("签发人：");
    expect(result.signerPositions[0].y).toBe(0);
    expect(result.html).toContain("国办发〔2026〕12号");
    expect(result.html).toContain("张三");
    expect(result.totalHeightPx).toBe(28);
  });

  it("should layout multiple signers vertically stacked on the right side", () => {
    const config: DocSignOffConfig = {
      documentNumber: "发改体改〔2026〕88号",
      signers: [
        { name: "张三", title: "签发人：" },
        { name: "李四", title: "会签人：" },
        { name: "王五", title: "会签人：" }
      ],
      containerWidthPx: 600,
      lineHeightPx: 30
    };

    const result = WriterDocSignOffAlignEngine.layoutSignOff(config);

    expect(result.signerPositions.length).toBe(3);
    expect(result.signerPositions[0].y).toBe(0);
    expect(result.signerPositions[1].y).toBe(30);
    expect(result.signerPositions[2].y).toBe(60);
    expect(result.totalHeightPx).toBe(90);
    expect(result.html).toContain("李四");
    expect(result.html).toContain("王五");
  });
});
