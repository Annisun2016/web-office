import { describe, expect, it } from "vitest";
import {
  parseActiveXControlXml,
  parseVbaDeclareStatement,
  renderInteractiveActiveXControlHtml
} from "../Win32ComActiveXSandboxEngine";
import { executeFullVbaInSandbox } from "../VbaFullInterpreterEngine";
import { renderTextToOfflineOcrTestImage } from "../OfflineLocalOcrEngine";
import { openEtLinearSolverModal, openPdfOfflineOcrModal } from "../FrontierInteractiveModals";

describe("Win32 API / COM / ActiveX 安全沙箱与高阶交互弹窗实证 (C-01..C-04, U-01..U-02)", () => {
  it("C-01..C-03: VBA Declare Win32 API 沙箱仿真/高危进程拦截 + CreateObject 字典/正则/虚拟文件系统", () => {
    const decl = parseVbaDeclareStatement('Private Declare PtrSafe Function GetTickCount Lib "kernel32" () As Long');
    expect(decl?.fnName).toBe("GetTickCount");
    expect(decl?.dllName).toBe("kernel32");

    const vba = [
      'Private Declare PtrSafe Function GetTickCount Lib "kernel32" () As Long',
      'Private Declare PtrSafe Function ShellExecuteA Lib "shell32.dll" () As Long',
      "Sub RunComAndWin32()",
      "  Dim tick As Long",
      "  tick = GetTickCount()",
      "  Dim blocked As Long",
      "  blocked = ShellExecuteA()",
      "  Dim dict As Object",
      '  Set dict = CreateObject("Scripting.Dictionary")',
      '  dict.Add("dept", "R&D")',
      '  Range("A1").Value = dict.Item("dept")',
      "  Dim re As Object",
      '  Set re = CreateObject("VBScript.RegExp")',
      '  re.Pattern = "\\d+"',
      "  re.Global = True",
      '  Range("A2").Value = re.Replace("OFFICE-2026", "9999")',
      "  Dim fso As Object",
      '  Set fso = CreateObject("Scripting.FileSystemObject")',
      "  Dim tf As Object",
      '  Set tf = fso.CreateTextFile("report.txt")',
      '  tf.WriteLine("hello-vba-fs")',
      '  Range("A3").Value = Trim(fso.OpenTextFile("report.txt").ReadAll())',
      "  Range(\"A4\").Value = tick",
      "  Range(\"A5\").Value = blocked",
      "End Sub"
    ].join("\n");
    const res = executeFullVbaInSandbox(vba, {}, "RunComAndWin32");
    expect(res.success).toBe(true);
    expect(res.cells.A1).toBe("R&D");
    expect(res.cells.A2).toBe("OFFICE-9999");
    expect(res.cells.A3).toBe("hello-vba-fs");
    expect(Number(res.cells.A4)).toBeGreaterThan(0);
    expect(res.cells.A5).toBe("0");
    expect(res.auditEvents?.some((ev) => ev.target === "ShellExecuteA" && ev.action === "blocked")).toBe(true);
  });

  it("C-04: ActiveX 表单控件 XML 解析与可交互 HTML 渲染", () => {
    const btn = parseActiveXControlXml('<ax:commandButton xmlns:ax="http://schemas.microsoft.com/office/2006/activeX" ax:id="btnRun" ax:caption="提交审批"/>');
    expect(btn.kind).toBe("CommandButton");
    expect(renderInteractiveActiveXControlHtml(btn)).toContain('data-wo-activex-kind="CommandButton"');

    const chk = parseActiveXControlXml('<ax:checkBox xmlns:ax="http://schemas.microsoft.com/office/2006/activeX" ax:id="chkOk" ax:caption="已复核" ax:value="1"/>');
    expect(chk.kind).toBe("CheckBox");
    expect(renderInteractiveActiveXControlHtml(chk)).toContain("checked");
  });

  it("U-01 & U-02: 电子表格线性规划求解器弹窗与 PDF 离线 OCR 弹窗全链路交互", () => {
    if (typeof document === "undefined") return;
    let appliedObj = 0;
    const solverModal = openEtLinearSolverModal({
      onApplySolution: (res) => { appliedObj = res.objectiveValue; }
    });
    (solverModal.querySelector("#wo-solver-run") as HTMLButtonElement).click();
    expect(appliedObj).toBe(9);
    solverModal.remove();

    let ocrText = "";
    const ocrModal = openPdfOfflineOcrModal({
      captureCurrentPageImage: () => renderTextToOfflineOcrTestImage("OFFICE-2026", 3),
      onMountOverlayHtml: (res) => { ocrText = res.fullText; }
    });
    (ocrModal.querySelector("#wo-ocr-run") as HTMLButtonElement).click();
    expect(ocrText).toBe("OFFICE-2026");
    ocrModal.remove();
  });
});
