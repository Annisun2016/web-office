import { describe, expect, it } from "vitest";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";
import { importXlsxWorkbookFromBytes } from "../XlsxCodec";
import { importPptxBytesToWppSlides } from "../PptxCodec";
import { EtCanvasEngineBridge } from "../EtCanvasEngineBridge";
import {
  computePdfByteRangeSha256Hex,
  decryptPdfAesCbcBytes
} from "../PdfFrontierSecurityColorOcrEngine";
import {
  runEtJsMacroInSandbox,
  transpileSafeVbaToJsMacro
} from "../OfficeMacroRuntimeAndVbaCodec";

const ENCODER = new TextEncoder();

describe("全链路接线与深度差异闭环实证 (I-01..I-06)", () => {
  it("I-02: PDF /ByteRange 真实 SHA-256 摘要计算与 Web Crypto AES-128 CBC 真实解密", async () => {
    const sample = ENCODER.encode("HEADER_PART_0123456789<SIGHEX>TRAILER_PART_END");
    const hashHex = await computePdfByteRangeSha256Hex(sample, [0, 22, 30, sample.length - 30]);
    expect(hashHex).toMatch(/^[0-9a-f]{64}$/);

    const key = new Uint8Array(16).fill(0x2a);
    const iv = new Uint8Array(16).fill(0x11);
    const plain = ENCODER.encode("PDF AES-128 Stream");
    const cryptoKey = await globalThis.crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["encrypt"]);
    const cipherBuf = await globalThis.crypto.subtle.encrypt({ name: "AES-CBC", iv }, cryptoKey, plain);
    const ivAndCipher = new Uint8Array(16 + cipherBuf.byteLength);
    ivAndCipher.set(iv, 0);
    ivAndCipher.set(new Uint8Array(cipherBuf), 16);

    const decrypted = await decryptPdfAesCbcBytes(key, ivAndCipher);
    expect(new TextDecoder().decode(decrypted)).toBe("PDF AES-128 Stream");
  });

  it("I-03 & I-04: XLSX 导入自动解析 externalLinks 并经 EtCanvasEngineBridge 完成断链转值、单纯形求解与切片器筛选", async () => {
    const xlsxBytes = encodeZipStoreArchive([
      {
        fileName: "xl/workbook.xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
        )
      },
      {
        fileName: "xl/_rels/workbook.xml.rels",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
            "</Relationships>"
        )
      },
      {
        fileName: "xl/worksheets/sheet1.xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            '<row r="1"><c r="A1"><f>[1]Budget!B2</f><v>0</v></c></row>' +
            "</sheetData></worksheet>"
        )
      },
      {
        fileName: "xl/externalLinks/externalLink1.xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><externalBook>' +
            '<sheetNames><sheetName val="Budget"/></sheetNames>' +
            '<sheetDataSet><sheetData sheetId="0"><row r="2"><cell r="B2"><v>6500</v></cell></row></sheetData></sheetDataSet>' +
            "</externalBook></externalLink>"
        )
      }
    ]);
    const wb = await importXlsxWorkbookFromBytes(xlsxBytes);
    expect(wb.externalLinks?.length).toBe(1);

    const bridge = new EtCanvasEngineBridge();
    bridge.freezeExternalWorkbookLinks(wb.sheets[0], wb.externalLinks ?? []);
    expect(wb.sheets[0].cells.A1).toBe("6500");

    const opt = bridge.solveLinearOptimization([5, 4], [
      { coefficients: [1, 1], rhs: 5 },
      { coefficients: [10, 6], rhs: 45 }
    ]);
    expect(opt.status).toBe("optimal");
    expect(opt.objectiveValue).toBeCloseTo(23.75, 2);

    const filtered = bridge.filterRecordsBySlicers(
      [{ dept: "研发", dt: "2026-02-01" }, { dept: "销售", dt: "2026-02-01" }],
      [{ fieldName: "dept", selectedValues: ["研发"] }],
      { dateFieldName: "dt", startIsoDate: "2026-01-01", endIsoDate: "2026-03-01" }
    );
    expect(filtered.length).toBe(1);
  });

  it("I-05: PPTX 导入自动提取内嵌音视频媒体轨道挂载至幻灯片模型", async () => {
    const pptxBytes = encodeZipStoreArchive([
      {
        fileName: "ppt/presentation.xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>'
        )
      },
      {
        fileName: "ppt/_rels/presentation.xml.rels",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
            "</Relationships>"
        )
      },
      {
        fileName: "ppt/slides/slide1.xml",
        content: ENCODER.encode(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>媒体页</a:t></a:r></a:p></p:txBody></p:sp>' +
            '<p:pic><p:nvPicPr><p:nvPr><a:audioFile r:link="rIdAudio9"/></p:nvPr></p:nvPicPr></p:pic></p:spTree></p:cSld></p:sld>'
        )
      }
    ]);
    const slides = await importPptxBytesToWppSlides(pptxBytes, { applyGlobalMaster: false });
    expect(slides.length).toBe(1);
    expect(slides[0].embeddedMediaTracks?.[0]?.mediaType).toBe("audio");
    expect(slides[0].embeddedMediaTracks?.[0]?.relId).toBe("rIdAudio9");
  });

  it("I-06: 深化 VBA 控制流转译（Dim/For/If/Else/Cells/Debug.Print）并在沙箱精确执行", () => {
    const vba = [
      "Sub FillSeries()",
      "  Dim total As Integer",
      "  total = 0",
      "  For i = 1 To 4",
      "    If i > 2 Then",
      "      Cells(i, 1).Value = i * 10",
      "    Else",
      "      Cells(i, 1).Value = i",
      "    End If",
      "    total = total + i",
      "  Next i",
      "  Range(\"B1\").Value = total",
      "  Debug.Print total",
      "End Sub"
    ].join("\n");
    const js = transpileSafeVbaToJsMacro(vba);
    const res = runEtJsMacroInSandbox(js, [{ name: "Sheet1", cells: {} }]);
    expect(res.success).toBe(true);
    expect(res.sheets[0].cells.A1).toBe("1");
    expect(res.sheets[0].cells.A2).toBe("2");
    expect(res.sheets[0].cells.A3).toBe("30");
    expect(res.sheets[0].cells.A4).toBe("40");
    expect(res.sheets[0].cells.B1).toBe("10");
    expect(res.logs).toEqual(["10"]);
  });
});
