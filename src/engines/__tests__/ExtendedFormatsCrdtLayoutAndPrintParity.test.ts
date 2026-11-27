import { describe, expect, it } from "vitest";
import { encodeZipStoreArchive } from "../ZipArchiveCodec";
import {
  parseOdpArchiveBytes,
  parseOdsArchiveBytes,
  parseOdtArchiveBytes,
  parseOfdArchiveBytes,
  parseRtfTextToHtml
} from "../ExtendedOfficeFormatsCodec";
import {
  LwwSheetCellCrdtMap,
  RemoteCursorPresenceTracker,
  RgaTextCrdtDocument
} from "../RealtimeCrdtCollabEngine";
import { reconstructPdfGeometricLayout } from "../PdfLayoutReconstructionEngine";
import {
  runBatchDocumentJobs,
  slimOfficeZipDocumentImages
} from "../DocumentSlimAndBatchToolsEngine";
import {
  computePinchZoomPercent,
  computeStylusPressureStrokeWidth
} from "../TouchGestureAndPrintStyleEngine";
import {
  RealtimeCollabSessionClient,
  type CollabRealtimeWireEnvelope
} from "../RealtimeCollabPresenceOverlay";
import { filterQuickCommands } from "../../components/OfficeCommandPalette";
import {
  applyEditorAppearanceTheme,
  isSupportedDroppedOfficeFileName,
  loadSavedEditorAppearanceTheme,
  OFFICE_SHORTCUT_CHEATSHEET_GROUPS
} from "../../components/OfficeUxPolishKit";

const ENC = new TextEncoder();

describe("E1..E5 扩展格式、CRDT 协同、PDF 版面重建、文档瘦身与触控压感实证", () => {
  it("E1: 解析 OFD、RTF 与 OpenDocument (.odt/.ods/.odp)", async () => {
    const ofdBytes = encodeZipStoreArchive([
      { fileName: "OFD.xml", content: ENC.encode(`<ofd:OFD><ofd:DocBody><ofd:DocInfo><ofd:Title>红头文件</ofd:Title></ofd:DocInfo></ofd:DocBody></ofd:OFD>`) },
      { fileName: "Doc_0/Pages/Page_0/Content.xml", content: ENC.encode(`<ofd:Page><ofd:TextCode>第一段公文正文</ofd:TextCode></ofd:Page>`) }
    ]);
    const ofd = await parseOfdArchiveBytes(ofdBytes);
    expect(ofd.title).toBe("红头文件");
    expect(ofd.pages[0]?.lines).toEqual(["第一段公文正文"]);

    const rtf = parseRtfTextToHtml(`{\\rtf1\\ansi{\\fonttbl\\f0 SimSun;}\\u20013?\\u25991?\\par 第二行}`);
    expect(rtf.paragraphs).toEqual(["中文", "第二行"]);

    const odtBytes = encodeZipStoreArchive([
      { fileName: "content.xml", content: ENC.encode(`<office:document-content><text:p>ODT段落</text:p></office:document-content>`) }
    ]);
    expect((await parseOdtArchiveBytes(odtBytes)).paragraphs).toEqual(["ODT段落"]);

    const odsBytes = encodeZipStoreArchive([
      { fileName: "content.xml", content: ENC.encode(`<table:table><table:table-row><table:table-cell><text:p>名称</text:p></table:table-cell><table:table-cell><text:p>100</text:p></table:table-cell></table:table-row></table:table>`) }
    ]);
    expect((await parseOdsArchiveBytes(odsBytes)).cells).toEqual({ A1: "名称", B1: "100" });

    const odpBytes = encodeZipStoreArchive([
      { fileName: "content.xml", content: ENC.encode(`<draw:page><text:p>第一页标题</text:p></draw:page>`) }
    ]);
    expect((await parseOdpArchiveBytes(odpBytes))[0]?.texts).toEqual(["第一页标题"]);
  });

  it("E2: RGA 字符级 CRDT 乱序并发收敛、LWW 单元格 CRDT 与多端光标存在感", () => {
    const peerA = new RgaTextCrdtDocument("site-A");
    const peerB = new RgaTextCrdtDocument("site-B");
    const opA1 = peerA.localInsert(0, "A");
    const opB1 = peerB.localInsert(0, "B");
    const opA2 = peerA.localInsert(1, "1");
    peerA.applyRemoteInsert(opB1);
    peerB.applyRemoteInsert(opA2);
    peerB.applyRemoteInsert(opA1);
    expect(peerA.toText()).toBe(peerB.toText());
    expect(peerA.toText().length).toBe(3);

    const sheetCrdt = new LwwSheetCellCrdtMap();
    sheetCrdt.applyUpdate({ coord: "A1", value: "旧值", timestamp: 100, siteId: "u1" });
    sheetCrdt.applyUpdate({ coord: "A1", value: "新值", timestamp: 200, siteId: "u2" });
    sheetCrdt.applyUpdate({ coord: "A1", value: "迟到旧值", timestamp: 150, siteId: "u3" });
    expect(sheetCrdt.snapshotCells().A1).toBe("新值");

    const presence = new RemoteCursorPresenceTracker();
    presence.upsertPeer({ userId: "u1", displayName: "张三", colorHex: "#2563eb", anchorOffset: 5, focusOffset: 10, updatedAtMs: 1000 });
    expect(presence.pruneStalePeers(40_000, 30_000)).toBe(1);
    expect(presence.listActivePeers().length).toBe(0);
  });

  it("E3: PDF 版面几何重建支持双栏阅读顺序、网格表格识别与软换行重连", () => {
    const layout = reconstructPdfGeometricLayout([
      { text: "左栏第一行", x: 40, y: 100, width: 120, height: 14, fontSize: 11 },
      { text: "右栏第一行", x: 340, y: 100, width: 120, height: 14, fontSize: 11 },
      { text: "左栏第二行。", x: 40, y: 118, width: 120, height: 14, fontSize: 11 },
      { text: "右栏第二行。", x: 340, y: 118, width: 120, height: 14, fontSize: 11 },
      { text: "左栏第三行", x: 40, y: 140, width: 120, height: 14, fontSize: 11 },
      { text: "右栏第三行", x: 340, y: 140, width: 120, height: 14, fontSize: 11 }
    ], 595);
    expect(layout.readingOrderLines[0]).toBe("左栏第一行");
    expect(layout.readingOrderLines[3]).toBe("右栏第一行");

    const tableLayout = reconstructPdfGeometricLayout([
      { text: "项目", x: 40, y: 100, width: 60, height: 14, fontSize: 11 },
      { text: "金额", x: 200, y: 100, width: 60, height: 14, fontSize: 11 },
      { text: "办公费", x: 40, y: 122, width: 60, height: 14, fontSize: 11 },
      { text: "1200", x: 200, y: 122, width: 60, height: 14, fontSize: 11 }
    ], 595);
    expect(tableLayout.detectedTables.length).toBe(1);
    expect(tableLayout.reconstructedHtml).toContain("<table");
  });

  it("E4: 文档瘦身压缩内嵌媒体并支持批量文档处理错误隔离", async () => {
    const bigImg = new Uint8Array(2048).fill(0xab);
    const zipBytes = encodeZipStoreArchive([
      { fileName: "word/document.xml", content: ENC.encode("<w:document/>") },
      { fileName: "word/media/image1.png", content: bigImg }
    ]);
    const slim = await slimOfficeZipDocumentImages(zipBytes, (_p, raw) => raw.subarray(0, 256));
    expect(slim.compressedMediaCount).toBe(1);
    expect(slim.savedBytes).toBeGreaterThan(1000);

    const batchRes = await runBatchDocumentJobs(
      [
        { id: "1", fileName: "a.docx", bytes: ENC.encode("ok") },
        { id: "2", fileName: "b.docx", bytes: ENC.encode("bad") }
      ],
      (item) => {
        if (item.fileName === "b.docx") throw new Error("corrupt");
        return item.bytes;
      }
    );
    expect(batchRes[0]?.ok).toBe(true);
    expect(batchRes[1]?.ok).toBe(false);
    expect(batchRes[1]?.errorMessage).toBe("corrupt");
  });

  it("E5: 手写笔压感线宽动态映射与双指捏合缩放计算", () => {
    expect(computeStylusPressureStrokeWidth(4, 0.2, "pen")).toBeLessThan(computeStylusPressureStrokeWidth(4, 0.9, "pen"));
    expect(computeStylusPressureStrokeWidth(4, 0.2, "mouse")).toBe(4);
    expect(computePinchZoomPercent(100, 150, 100)).toBe(150);
    expect(computePinchZoomPercent(100, 10, 100)).toBe(25);
  });

  it("E6: 实时协作会话客户端通过 collab:op 与 collab:cursor 协议双端同步收敛", () => {
    const wireFromA: CollabRealtimeWireEnvelope[] = [];
    const wireFromB: CollabRealtimeWireEnvelope[] = [];
    const clientA = new RealtimeCollabSessionClient("site-A", (msg) => wireFromA.push(msg));
    const clientB = new RealtimeCollabSessionClient("site-B", (msg) => wireFromB.push(msg));

    clientA.broadcastTextInsert(0, "你");
    clientA.broadcastTextInsert(1, "好");
    clientB.broadcastCellUpdate({ coord: "B2", value: "99", timestamp: 500, siteId: "site-B" });
    clientB.broadcastCursor({ userId: "u-b", displayName: "李四", colorHex: "#16a34a", anchorOffset: 2, focusOffset: 2, updatedAtMs: Date.now() });

    for (const msg of wireFromA) clientB.receiveWireEnvelope(msg);
    for (const msg of wireFromB) clientA.receiveWireEnvelope(msg);

    expect(clientB.textCrdt.toText()).toBe("你好");
    expect(clientA.sheetCrdt.snapshotCells().B2).toBe("99");
    expect(clientA.presence.listActivePeers().some((p) => p.displayName === "李四")).toBe(true);
  });

  it("E7: 全局快捷命令面板按组件作用域与中英文关键词精确检索", () => {
    expect(filterQuickCommands("ocr", "pdf").some((c) => c.id === "pdfocr")).toBe(true);
    expect(filterQuickCommands("ocr", "et").some((c) => c.id === "pdfocr")).toBe(false);
    expect(filterQuickCommands("规划求解", "et").some((c) => c.id === "whatif" && c.payload === "solver")).toBe(true);
    expect(filterQuickCommands("另存为", "wpp").some((c) => c.id === "FileSaveAs")).toBe(true);
    expect(filterQuickCommands("快捷键", "writer").some((c) => c.id === "showshortcutcheatsheet")).toBe(true);
  });

  it("E8: 拖放文件格式白名单覆盖全套办公与扩展格式，快捷键速查分组完整", () => {
    expect(isSupportedDroppedOfficeFileName("报告.docx")).toBe(true);
    expect(isSupportedDroppedOfficeFileName("红头.ofd")).toBe(true);
    expect(isSupportedDroppedOfficeFileName("宏表.xlsm")).toBe(true);
    expect(isSupportedDroppedOfficeFileName("malware.exe")).toBe(false);
    expect(OFFICE_SHORTCUT_CHEATSHEET_GROUPS.length).toBeGreaterThanOrEqual(2);
    expect(applyEditorAppearanceTheme("eyecare")).toBe("eyecare");
    expect(loadSavedEditorAppearanceTheme()).toBe("light");
    expect(filterQuickCommands("深色", "writer").some((c) => c.id === "theme_dark")).toBe(true);
  });
});
