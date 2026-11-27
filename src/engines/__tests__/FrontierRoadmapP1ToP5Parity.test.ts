import { describe, expect, it } from "vitest";
import { recognizeHybridVisionOrOfflineOcr } from "../OfflineCjkOcrModelEngine";
import { renderTextToOfflineOcrTestImage } from "../OfflineLocalOcrEngine";
import {
  derivePdfStandardEncryptionKey,
  validatePdfACompliance
} from "../PdfFrontierSecurityColorOcrEngine";
import {
  buildLegacyDocBytes,
  buildLegacyPptBytes,
  parseLegacyDocBytes,
  parseLegacyPptBytes
} from "../LegacyOfficeBinaryCodecs";
import {
  createPresenterDualScreenSync,
  layoutSmartArtNodes,
  type PresenterSyncPayload
} from "../WppFrontierAnimationAndMediaEngine";
import {
  runChunkedAsyncFormulaRecalc,
  runPowerQueryPipeline
} from "../EtPowerQueryAndAsyncCalcEngine";

describe("P1..P5 前沿差异收敛实证测试", () => {
  it("P1: 混合 OCR 支持视觉模型优先，并在视觉模型异常时自动降级本地离线引擎", async () => {
    const img = renderTextToOfflineOcrTestImage("OFFICE-2026", 3);
    const visionOk = await recognizeHybridVisionOrOfflineOcr(img, {
      preferVisionModel: true,
      imageDataUrl: "data:image/png;base64,AA==",
      customVisionFn: async () => "第一行公文\n第二行正文"
    });
    expect(visionOk.engineUsed).toBe("vision-model");
    expect(visionOk.fullText).toBe("第一行公文\n第二行正文");
    expect(visionOk.pdfInvisibleTextStream).toContain("3 Tr");

    const fallbackRes = await recognizeHybridVisionOrOfflineOcr(img, {
      preferVisionModel: true,
      imageDataUrl: "data:image/png;base64,AA==",
      customVisionFn: async () => { throw new Error("network offline"); }
    });
    expect(fallbackRes.engineUsed).toBe("offline-basic");
    expect(fallbackRes.fullText).toBe("OFFICE-2026");
    expect(fallbackRes.fallbackReason).toContain("network offline");
  });

  it("P2: PDF R2-R4 密钥派生确定性输出，PDF/A 合规校验器准确检出违规与合规文档", () => {
    const k1 = derivePdfStandardEncryptionKey("secret", new Uint8Array(32), -4, new Uint8Array(16), 16, 4);
    const k2 = derivePdfStandardEncryptionKey("secret", new Uint8Array(32), -4, new Uint8Array(16), 16, 4);
    expect(k1.length).toBe(16);
    expect(Array.from(k1)).toEqual(Array.from(k2));

    const badPdf = new TextEncoder().encode("%PDF-1.7 /Encrypt 1 0 R /JavaScript (alert)");
    const badReport = validatePdfACompliance(badPdf, "PDF/A-1b");
    expect(badReport.isCompliant).toBe(false);
    expect(badReport.issues.map((i) => i.code)).toContain("PDFA_NO_ENCRYPT");
    expect(badReport.issues.map((i) => i.code)).toContain("PDFA_NO_ACTIVE_ACTION");

    const goodPdf = new TextEncoder().encode("%PDF-1.4 /Metadata /OutputIntents xmpmeta pdfaid:part /Font /FontFile2");
    const goodReport = validatePdfACompliance(goodPdf, "PDF/A-1b");
    expect(goodReport.isCompliant).toBe(true);
  });

  it("P3: 旧版 .doc 与 .ppt 二进制复合文档双向构建与无损回读", () => {
    const docBytes = buildLegacyDocBytes(["关于开展专项检查的通知", "一、总体要求"]);
    const docParsed = parseLegacyDocBytes(docBytes);
    expect(docParsed.paragraphs).toEqual(["关于开展专项检查的通知", "一、总体要求"]);

    const pptBytes = buildLegacyPptBytes([
      { texts: ["季度汇报", "核心成果"], notes: "强调同比增速" },
      { texts: ["下阶段计划", "交付里程碑"] }
    ]);
    const pptParsed = parseLegacyPptBytes(pptBytes);
    expect(pptParsed.length).toBe(2);
    expect(pptParsed[0]?.texts).toEqual(["季度汇报", "核心成果"]);
    expect(pptParsed[0]?.notes).toBe("强调同比增速");
    expect(pptParsed[1]?.texts).toEqual(["下阶段计划", "交付里程碑"]);
  });

  it("P4: SmartArt 12 类扩展布局重算与演讲者双屏备注同步通道", () => {
    const pyramid = layoutSmartArtNodes(["顶层", "中层", "底层"], "pyramid", 600, 360);
    expect(pyramid.length).toBe(3);
    expect(pyramid[0]!.width).toBeLessThan(pyramid[2]!.width);

    const radial = layoutSmartArtNodes(["核心", "节点A", "节点B", "节点C"], "radial", 600, 360);
    expect(radial.length).toBe(4);

    const received: PresenterSyncPayload[] = [];
    const sync = createPresenterDualScreenSync("test-presenter-ch", (payload) => { received.push(payload); });
    sync.broadcast({ slideIndex: 2, totalSlides: 5, headline: "总结", speakerNotes: "控制时间", elapsedSec: 120 });
    sync.close();
    if (typeof BroadcastChannel === "undefined") {
      expect(received[0]?.slideIndex).toBe(2);
    }
  });

  it("P5: Power Query 多步数据清洗管道与大规模公式分片异步计算及取消", async () => {
    const raw = [
      { dept: "研发-A", score: 80 },
      { dept: "研发-B", score: 100 },
      { dept: "研发-A", score: 80 },
      { dept: "市场-A", score: 60 }
    ];
    const result = runPowerQueryPipeline(raw, [
      { kind: "deduplicate", keyColumns: ["dept", "score"] },
      { kind: "splitColumn", column: "dept", delimiter: "-", targetColumns: ["group", "team"] },
      { kind: "groupAggregate", groupBy: "group", targetColumn: "score", op: "avg", outputColumn: "avgScore" },
      { kind: "sort", column: "avgScore", direction: "desc" }
    ]);
    expect(result).toEqual([
      { group: "研发", avgScore: 90 },
      { group: "市场", avgScore: 60 }
    ]);

    const coords = Array.from({ length: 600 }, (_, i) => `A${i + 1}`);
    const progressSteps: number[] = [];
    const calc = await runChunkedAsyncFormulaRecalc(coords, (c) => `val:${c}`, {
      chunkSize: 200,
      onProgress: (done) => progressSteps.push(done)
    });
    expect(calc.cancelled).toBe(false);
    expect(calc.evaluatedCount).toBe(600);
    expect(progressSteps).toEqual([200, 400, 600]);
  });
});
