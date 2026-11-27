import { describe, it, expect } from "vitest";
import {
  WriterOfficialDocQrTrackerEngine,
  type OfficialDocQrPayload
} from "../WriterOfficialDocQrTrackerEngine";

describe("WriterOfficialDocQrTrackerEngine", () => {
  const samplePayload: OfficialDocQrPayload = {
    docId: "DOC-2026-X001",
    issuingAuthority: "国务院办公厅",
    docNumber: "国办发〔2026〕15号",
    title: "关于进一步优化政务服务提升行政效能的若干意见",
    signDate: "2026-03-15",
    secretLevel: "内部",
    signers: ["李克", "王宁"],
    checksum: "A1B2C3D4E5F6",
    verificationUrl: "https://gov.cn/verify/DOC-2026-X001"
  };

  it("should encode payload into standard format string", () => {
    const encoded = WriterOfficialDocQrTrackerEngine.encodePayload(samplePayload);
    expect(encoded).toContain("GOVDOCQR//");
    expect(encoded).toContain("ID:DOC-2026-X001");
    expect(encoded).toContain("ORG:国务院办公厅");
    expect(encoded).toContain("NUM:国办发〔2026〕15号");
    expect(encoded).toContain("DATE:2026-03-15");
    expect(encoded).toContain("SIGN:李克,王宁");
  });

  it("should generate 25x25 QR matrix with finder patterns intact", () => {
    const matrix = WriterOfficialDocQrTrackerEngine.generateQrMatrix("TEST_CONTENT");
    expect(matrix.length).toBe(25);
    expect(matrix[0].length).toBe(25);

    // 检查左上寻标图案 (0,0) 为 true
    expect(matrix[0][0]).toBe(true);
    expect(matrix[6][6]).toBe(true);
  });

  it("should generate valid SVG vector graphics with specified mm dimensions", () => {
    const result = WriterOfficialDocQrTrackerEngine.buildOfficialDocQr(samplePayload, {
      sizeMm: 22,
      position: "top-right"
    });

    expect(result.widthMm).toBe(22);
    expect(result.heightMm).toBe(22);
    expect(result.position.xMm).toBe(210 - 20 - 22);
    expect(result.svgXml).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(result.svgXml).toContain('width="22mm"');
    expect(result.svgXml).toContain('height="22mm"');
    expect(result.svgXml).toContain("<path d=");
  });
});
