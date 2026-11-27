import { describe, it, expect } from "vitest";
import { EtCanvasEngineBridge, IEtBridgeSheetState } from "../EtCanvasEngineBridge";
import { EtDeepParityDispatch } from "../EtDeepParityDispatch";

describe("EtCanvasEngineBridge 画布状态桥接测试", () => {
  it("应桥接单变量求解并更新可变单元格", () => {
    const dispatch = new EtDeepParityDispatch();
    const bridge = new EtCanvasEngineBridge(dispatch);
    const sheet: IEtBridgeSheetState = {
      sheetName: "Sheet1",
      cells: { B1: "0" }
    };

    const ok = bridge.runGoalSeek("A1", "B1", 30, sheet);
    expect(ok).toBe(true);
    expect(parseFloat(sheet.cells["B1"])).toBeCloseTo(20, 2);
  });

  it("应桥接多列去重并物理清除被删除行", () => {
    const dispatch = new EtDeepParityDispatch();
    const bridge = new EtCanvasEngineBridge(dispatch);
    const sheet: IEtBridgeSheetState = {
      sheetName: "Sheet1",
      cells: {
        A1: "张三", B1: "100",
        A2: "李四", B2: "200",
        A3: "张三", B3: "100" // 重复
      }
    };

    const removed = bridge.cleanDuplicatesInRange(sheet, 1, 3, [0, 1]);
    expect(removed).toBe(1);
    expect(sheet.cells["A1"]).toBe("张三");
    expect(sheet.cells["A2"]).toBe("李四");
    expect(sheet.cells["A3"]).toBeUndefined();
  });

  it("应桥接双击自适应列宽计算", () => {
    const dispatch = new EtDeepParityDispatch();
    const bridge = new EtCanvasEngineBridge(dispatch);
    const sheet: IEtBridgeSheetState = {
      sheetName: "Sheet1",
      cells: {
        A1: "公司全称：北京金山办公软件股份有限公司"
      }
    };

    const width = bridge.autoFitColumnWidth(sheet, 0);
    expect(width).toBeGreaterThan(100);
    expect(sheet.colWidths?.[0]).toBe(width);
  });
});
