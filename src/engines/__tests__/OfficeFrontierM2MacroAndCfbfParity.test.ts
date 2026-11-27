import { describe, expect, it } from "vitest";
import { buildCfbfArchive, isCfbfSignature, parseCfbfArchive } from "../Ole2CfbfCodec";
import {
  decompressVbaContainer,
  evaluateMacroSecurityPolicy,
  extractVbaModulesFromProjectBin,
  inspectOleEmbeddedPackage,
  runEtJsMacroInSandbox,
  runWppJsMacroInSandbox,
  transpileSafeVbaToJsMacro
} from "../OfficeMacroRuntimeAndVbaCodec";

const ENCODER = new TextEncoder();

describe("第二阶段 M-01..M-04 & B-01 OLE2 底座、宏运行时、VBA 与 OLE 包实证", () => {
  it("B-01: CFBF / OLE2 复合文档构建与解析往返无损一致", () => {
    const payloadA = ENCODER.encode("Office_CFBF_STREAM_ALPHA_".repeat(40));
    const payloadB = ENCODER.encode("STREAM_BETA_12345");
    const bin = buildCfbfArchive([
      { name: "WordDocument", content: payloadA },
      { name: "1Table", content: payloadB }
    ]);
    expect(isCfbfSignature(bin)).toBe(true);
    const parsed = parseCfbfArchive(bin);
    expect(parsed.sectorSize).toBe(512);
    expect(parsed.streams.get("WordDocument")).toEqual(payloadA);
    expect(parsed.streams.get("1Table")).toEqual(payloadB);
  });

  it("M-01: ET 与 WPP JS 宏沙箱按原版 jsetapi/jswppapi 对象模型执行并拦截危险语法", () => {
    const etRes = runEtJsMacroInSandbox(
      `Application.ActiveSheet.Range("B2").Value2 = 999; Application.ActiveSheet.Cells(3, 1).Value2 = "汇总"; console.log("ok");`,
      [{ name: "Sheet1", cells: { A1: "100" } }]
    );
    expect(etRes.success).toBe(true);
    expect(etRes.sheets[0].cells["B2"]).toBe("999");
    expect(etRes.sheets[0].cells["A3"]).toBe("汇总");
    expect(etRes.logs).toEqual(["ok"]);

    const blocked = runEtJsMacroInSandbox(`window.location = "http://evil";`, [{ name: "Sheet1", cells: {} }]);
    expect(blocked.success).toBe(false);

    const wppRes = runWppJsMacroInSandbox(
      `Application.ActivePresentation.Slides.Item(1).Shapes.Item(1).TextFrame.TextRange.Text = "新标题";`,
      [{ title: "S1", shapes: [{ name: "Title1", text: "旧标题" }] }]
    );
    expect(wppRes.success).toBe(true);
    expect(wppRes.slides[0].shapes[0].text).toBe("新标题");
  });

  it("M-02: MS-OVBA 压缩容器解压、vbaProject.bin 模块提取与安全 VBA 转译执行", () => {
    const rawVba = 'Attribute VB_Name = "Module1"\r\nSub FillData()\r\n  Range("C1").Value = 42\r\n  MsgBox "Done"\r\nEnd Sub\r\n';
    const rawBytes = ENCODER.encode(rawVba);
    const header = (0x3000 | (rawBytes.length - 1)) & 0xffff;
    const uncompressedChunk = new Uint8Array(3 + rawBytes.length);
    uncompressedChunk[0] = 0x01;
    uncompressedChunk[1] = header & 0xff;
    uncompressedChunk[2] = (header >>> 8) & 0xff;
    uncompressedChunk.set(rawBytes, 3);
    expect(new TextDecoder().decode(decompressVbaContainer(uncompressedChunk))).toBe(rawVba);

    const vbaBin = buildCfbfArchive([{ name: "Module1", content: uncompressedChunk }]);
    const mods = extractVbaModulesFromProjectBin(vbaBin);
    expect(mods.length).toBe(1);
    expect(mods[0].name).toBe("Module1");

    const jsCode = transpileSafeVbaToJsMacro(mods[0].sourceCode);
    const runRes = runEtJsMacroInSandbox(jsCode, [{ name: "Sheet1", cells: {} }]);
    expect(runRes.success).toBe(true);
    expect(runRes.sheets[0].cells["C1"]).toBe("42");
    expect(runRes.logs).toEqual(["Done"]);
  });

  it("M-03 & M-04: 宏安全三级策略门禁与 OLE 嵌入包类型识别", () => {
    expect(evaluateMacroSecurityPolicy("disable_all", true, true).allowed).toBe(false);
    expect(evaluateMacroSecurityPolicy("trust_signed", true, false).allowed).toBe(true);
    expect(evaluateMacroSecurityPolicy("prompt_untrusted", false, false).requiresPrompt).toBe(true);
    expect(evaluateMacroSecurityPolicy("prompt_untrusted", false, true).allowed).toBe(true);

    const oleDoc = buildCfbfArchive([{ name: "WordDocument", content: ENCODER.encode("doc-body") }]);
    const info = inspectOleEmbeddedPackage(oleDoc);
    expect(info.isCfbf).toBe(true);
    expect(info.detectedType).toBe("word");
  });
});
