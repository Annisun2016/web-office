import { describe, expect, it } from "vitest";
import { evaluateAdhocFormulaExpression } from "../EtFormulaEvaluator";
import { formatScalarByOoxmlNumFmtCode } from "../EtOoxmlNumFmtFormatter";
import { EtSharedStringsCodec } from "../EtSharedStringsCodec";
import {
  buildAutoFilterXml,
  formatImportedNumericOrDateCell,
  parseAutoFilterFromXml,
  parseWorkbookStylesXml
} from "../EtXlsxStyleAndMetaHelper";
import type { EtWorksheetData } from "../EtSpreadsheetCanvas";

const ENCODER = new TextEncoder();

describe("M2-01 桌面办公ET 单元格数字格式、缩放尾逗号与 1904 日期对齐", () => {
  it("带小数位的千分/百万分缩放格式 0.0,\"千\" 与 0.00,, 应精确缩放且不残留尾逗号", () => {
    expect(formatScalarByOoxmlNumFmtCode(12500, '0.0,"千"')).toBe("12.5千");
    expect(formatScalarByOoxmlNumFmtCode(2500000, '0.00,,"M"')).toBe("2.50M");
    expect(formatScalarByOoxmlNumFmtCode(999, ";;;")).toBe("");
    expect(formatScalarByOoxmlNumFmtCode("秘密文本", ";;;")).toBe("");
  });

  it("外部 Office/Excel 使用 numFmtId=164/176 自定义格式时不应被内部合成 ID 吞噬", () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="2">' +
      '<numFmt numFmtId="164" formatCode="0.0,&quot;千&quot;"/>' +
      '<numFmt numFmtId="176" formatCode="#,##0.0,&quot;K&quot;"/>' +
      "</numFmts>" +
      '<fonts count="1"><font><sz val="11"/><name val="宋体"/></font></fonts>' +
      '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>' +
      '<borders count="1"><border/></borders>' +
      '<cellXfs count="3">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="176" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>' +
      "</cellXfs>" +
      "</styleSheet>";
    const catalog = parseWorkbookStylesXml(ENCODER.encode(stylesXml));
    expect(catalog.xfStyles[1]?.rawNumFmtCode).toBe('0.0,"千"');
    expect(catalog.xfStyles[2]?.rawNumFmtCode).toBe('#,##0.0,"K"');
    expect(catalog.xfStyles[2]?.decimalPlaces).toBeUndefined();
  });

  it("date1904 工作簿中纯时间/累计时长单元格不应叠加 1462 天偏移", () => {
    expect(formatImportedNumericOrDateCell("1.5", true, true, "time")).toBe("1.5");
    expect(formatImportedNumericOrDateCell("100", true, true, "date")).toBe("1562");
  });
});

describe("M2-02 桌面办公ET 公式引擎 AGGREGATE 与 OFFSET 负高宽对齐", () => {
  it("AGGREGATE 忽略错误值求和与第 k 大值应与 etcore 一致", () => {
    const cells: Record<string, string> = { A1: "10", A2: "#DIV/0!", A3: "30", A4: "20" };
    expect(evaluateAdhocFormulaExpression("=AGGREGATE(9,6,A1:A4)", cells)).toBe(60);
    expect(evaluateAdhocFormulaExpression("=AGGREGATE(14,6,A1:A4,2)", cells)).toBe(20);
    expect(evaluateAdhocFormulaExpression("=AGGREGATE(9,4,A1:A4)", cells)).toBe("#DIV/0!");
  });

  it("OFFSET 负高度/负宽度应向上/向左延伸区域，零高宽返回 #REF!", () => {
    const cells: Record<string, string> = { A1: "1", A2: "2", A3: "10", A4: "20", A5: "30" };
    expect(evaluateAdhocFormulaExpression("=SUM(OFFSET(A5,0,0,-3,1))", cells)).toBe(60);
    expect(evaluateAdhocFormulaExpression("=OFFSET(A5,0,0,0,1)", cells)).toBe("#REF!");
  });
});

describe("M2-03 & M2-04 桌面办公ET 筛选相对 colId 与共享字符串 rPh 剥离", () => {
  it("非 A 列起始的 autoFilter 应按相对左边界编码与解码 filterColumn colId", () => {
    const sheet: EtWorksheetData = {
      sheetName: "Sheet1",
      cells: { C1: "地区", D1: "销量", C2: "华东", D2: "100", C3: "华南", D3: "200" },
      styles: {},
      autoFilterRef: "C1:D3",
      autoFilterCustomByCol: { 3: { op1: "gt", val1: "150" } }
    };
    const afXml = buildAutoFilterXml(sheet);
    expect(afXml).toContain('ref="C1:D3"');
    expect(afXml).toContain('colId="1"');
    const target: EtWorksheetData = { sheetName: "Sheet1", cells: { ...sheet.cells }, styles: {} };
    parseAutoFilterFromXml(`<worksheet>${afXml}</worksheet>`, target);
    expect(target.autoFilterCustomByCol?.[3]).toEqual({ op1: "gt", val1: "150" });
  });

  it("SharedStrings 应保留 xml:space=preserve 前导空格并剥离东亚注音 rPh", () => {
    const sst = new EtSharedStringsCodec();
    sst.addString("  =NotAFormula");
    const xml = sst.encodeToXml();
    expect(xml).toContain('xml:space="preserve"');
    const decoder = new EtSharedStringsCodec();
    decoder.decodeFromXml(
      '<sst><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>'
    );
    expect(decoder.getStringByIndex(0)?.text).toBe("東京");
  });
});
