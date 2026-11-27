import { describe, expect, it } from "vitest";
import {
  createWriterMacroRecorderPanel,
  evaluatePivotCalculatedField,
  mountEtSlicerFloatingCard,
  mountWppSmartArtFloatingToolbar,
  openEtPivotCalculatedFieldModal,
  openPdfParagraphReflowEditorModal,
  openPdfPasswordUnlockModal,
  openWppAnimationPathAndMediaModal,
  openWriterMailMergeMappingModal
} from "../FrontierAdvancedUiPanels";
import {
  computeNestedTablePageSplitRows,
  parseBiff8ArrayAndExternRecords,
  parseEquation3MtefBytes,
  parseLegacyWordArtFromEscher
} from "../LegacyOfficeLongtailCodec";

describe("四大组件高阶交互面板与旧版二进制极长尾实证 (U2-01..U2-04, L3-01..L3-04)", () => {
  it("U2-01 & U2-02: PDF 密码解锁与段落重排弹窗、ET 切片器卡片与透视表计算字段", () => {
    expect(evaluatePivotCalculatedField({ 利润: 25, 营收: 100 }, "=利润/营收")).toBeCloseTo(0.25, 4);
    if (typeof document === "undefined") return;

    let unlockedPwd = "";
    const pwdModal = openPdfPasswordUnlockModal(
      { isEncrypted: true, version: 4, revision: 4, keyLengthBits: 128, permissionsMask: -4, algorithm: "AES-128" },
      (pwd) => { unlockedPwd = pwd; }
    );
    (pwdModal.querySelector("#wo-pdf-pwd-input") as HTMLInputElement).value = "secret123";
    (pwdModal.querySelector("#wo-pdf-pwd-ok") as HTMLButtonElement).click();
    expect(unlockedPwd).toBe("secret123");

    let reflowed = "";
    const reflowModal = openPdfParagraphReflowEditorModal("原段落", (p) => { reflowed = `${p.text}|${p.fontFamily}`; });
    (reflowModal.querySelector("#wo-pdf-reflow-text") as HTMLTextAreaElement).value = "新段落";
    (reflowModal.querySelector("#wo-pdf-reflow-ok") as HTMLButtonElement).click();
    expect(reflowed).toBe("新段落|SimSun");

    const host = document.createElement("div");
    let selectedSlicers: string[] = [];
    const card = mountEtSlicerFloatingCard(host, "地区", ["华东", "华北"], (vals) => { selectedSlicers = vals; });
    (card.querySelector('[data-wo-slicer-opt="华东"]') as HTMLButtonElement).click();
    expect(selectedSlicers).toEqual(["华东"]);

    let createdField = "";
    const calcModal = openEtPivotCalculatedFieldModal((spec) => { createdField = `${spec.name}:${spec.formula}`; });
    (calcModal.querySelector("#wo-pcf-ok") as HTMLButtonElement).click();
    expect(createdField).toBe("利润率:=利润/营收");
  });

  it("U2-03 & U2-04: WPP SmartArt 工具栏、动画/媒体面板、Writer 宏录制器与邮件合并映射", () => {
    if (typeof document === "undefined") return;
    const host = document.createElement("div");
    let mutatedCount = 0;
    const bar = mountWppSmartArtFloatingToolbar(host, ["A", "B"], "process", (items) => { mutatedCount = items.length; });
    (bar.querySelector('[data-sa-act="add"]') as HTMLButtonElement).click();
    expect(mutatedCount).toBe(3);

    let animEndMs = 0;
    const animModal = openWppAnimationPathAndMediaModal((cfg) => { animEndMs = cfg.trimEndMs; });
    (animModal.querySelector("#wo-anim-apply") as HTMLButtonElement).click();
    expect(animEndMs).toBe(5000);

    let recordedJs = "";
    const recorder = createWriterMacroRecorderPanel(host, (code) => { recordedJs = code; });
    (recorder.element.querySelector('[data-rec="start"]') as HTMLButtonElement).click();
    recorder.recordAction('ActiveDocument.Content.InsertAfter("OK");');
    (recorder.element.querySelector('[data-rec="stop"]') as HTMLButtonElement).click();
    expect(recordedJs).toContain('InsertAfter("OK")');

    let mapped: Record<string, string> = {};
    const mmModal = openWriterMailMergeMappingModal(["姓名", "部门"], ["姓名", "部门"], (m) => { mapped = m; });
    (mmModal.querySelector("#wo-mm-ok") as HTMLButtonElement).click();
    expect(mapped).toEqual({ 姓名: "姓名", 部门: "部门" });
  });

  it("L3-01..L3-04: Equation 3.0 MTEF、Escher WordArt、BIFF8 数组公式/外部宏表与嵌套表跨页拆分", () => {
    // MTEF v3: header(5) + CHAR('a') + TMPL(fraction=11) + CHAR('b') + END(0)
    const mtef = new Uint8Array([3, 1, 0, 1, 0, 2, 0, 0x61, 0x00, 3, 11, 0, 2, 0, 0x62, 0x00, 0]);
    const eq = parseEquation3MtefBytes(mtef);
    expect(eq.mtefVersion).toBe(3);
    expect(eq.plainText).toBe("a/b");
    expect(eq.mathMl).toContain("<math>");

    // Escher OfficeArtFOPT (0xF00B) with 1 complex prop gtextUNICODE (0x00C0) = "艺术字"
    const wordArtStr = "艺术字";
    const strBytes = new Uint8Array(wordArtStr.length * 2);
    const sdv = new DataView(strBytes.buffer);
    for (let i = 0; i < wordArtStr.length; i += 1) sdv.setUint16(i * 2, wordArtStr.charCodeAt(i), true);
    const escher = new Uint8Array(8 + 6 + strBytes.length);
    const edv = new DataView(escher.buffer);
    edv.setUint16(0, (1 << 4) | 0x03, true);
    edv.setUint16(2, 0xf00b, true);
    edv.setUint32(4, 6 + strBytes.length, true);
    edv.setUint16(8, 0x8000 | 0x00c0, true);
    edv.setUint32(10, strBytes.length, true);
    escher.set(strBytes, 14);
    const wordArts = parseLegacyWordArtFromEscher(escher);
    expect(wordArts[0]?.text).toBe("艺术字");

    // BIFF8 ARRAY(0x0221) for A1:A2 with RPN = SUM(B1:B2) + EXTERNNAME(0x0023) "XLL_FUNC"
    const rpn = new Uint8Array([0x25, 0, 0, 1, 0, 1, 0, 1, 0, 0x22, 1, 4, 0]);
    const arrRec = new Uint8Array(4 + 14 + rpn.length);
    const adv = new DataView(arrRec.buffer);
    adv.setUint16(0, 0x0221, true); adv.setUint16(2, 14 + rpn.length, true);
    adv.setUint16(4, 0, true); adv.setUint16(6, 1, true); arrRec[8] = 0; arrRec[9] = 0;
    adv.setUint16(16, rpn.length, true);
    arrRec.set(rpn, 18);
    const extName = "XLL_FUNC";
    const extRec = new Uint8Array(4 + 8 + extName.length);
    const xdv = new DataView(extRec.buffer);
    xdv.setUint16(0, 0x0023, true); xdv.setUint16(2, 8 + extName.length, true);
    extRec[10] = extName.length; extRec[11] = 0;
    for (let i = 0; i < extName.length; i += 1) extRec[12 + i] = extName.charCodeAt(i);
    const wb = new Uint8Array(arrRec.length + extRec.length);
    wb.set(arrRec, 0); wb.set(extRec, arrRec.length);
    const parsedBiff = parseBiff8ArrayAndExternRecords(wb);
    expect(parsedBiff.arrayFormulas[0]).toEqual({ rangeRef: "A1:A2", formula: "{=SUM(B1:B2)}" });
    expect(parsedBiff.externNames[0]?.name).toBe("XLL_FUNC");

    const slices = computeNestedTablePageSplitRows([400, 500, 500, 500], 1000, true);
    expect(slices.length).toBe(3);
    expect(slices[1].repeatHeaderRow).toBe(true);
  });
});
