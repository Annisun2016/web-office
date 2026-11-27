/**
 * 电子表格 (ET) 工具选项卡 (CT_Tools) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_Tools 4 个功能组 14 个控件
 * 宏与开发工具(JS/Python编辑器与加载项)、应用(票据助手与查询)、数据处理(表格拆分合并美化)与多维表导出
 */

export interface IEtMacroScript {
  name: string;
  code: string;
  language: "javascript" | "python";
}

export interface IEtDbExportConfig {
  isExported: boolean;
  targetTableName: string;
}

export interface IEtSheetToolsContext {
  macros: IEtMacroScript[];
  macroSecurityLevel: "low" | "medium" | "high";
  activeEditor: "none" | "js" | "python";
  installedAddIns: string[];
  lastToolReport?: string;
  selectedCoord: string;
  selectionCoords: string[];
  activeSheetName: string;
  dbExportConfig?: IEtDbExportConfig;
}

export class EtToolsTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetToolsContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.isDevelopToolCommand(norm)) {
      return this.handleDevelopTools(ctx, norm, payloadValue);
    }
    if (this.isAppCommand(norm)) {
      return this.handleApps(ctx, norm, payloadValue);
    }
    if (this.isDataProcessCommand(norm)) {
      return this.handleDataProcess(ctx, norm, payloadValue);
    }
    if (this.isDbSheetCommand(norm)) {
      return this.handleDbSheetExport(ctx, payloadValue);
    }
    return false;
  }

  private static isDevelopToolCommand(id: string): boolean {
    return (
      id.includes("runmacro") ||
      id.includes("macrosecurity") ||
      id.includes("developeditor") ||
      id.includes("pyeditor") ||
      id.includes("loadmacro") ||
      id.includes("jsaddins") ||
      id.includes("developtool")
    );
  }

  private static isAppCommand(id: string): boolean {
    return id.includes("quicksearch") || id.includes("billassistant");
  }

  private static isDataProcessCommand(id: string): boolean {
    return (
      id.includes("splitsheet") ||
      id.includes("mergesheet") ||
      id.includes("aismartorganize") ||
      id.includes("formulaassistant")
    );
  }

  private static isDbSheetCommand(id: string): boolean {
    return id.includes("exporttodbsheet");
  }

  private static handleDevelopTools(
    ctx: IEtSheetToolsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("runmacro")) {
      ctx.lastToolReport = `运行宏成功: ${payload || "默认宏"}`;
      return true;
    }
    if (id.includes("macrosecurity")) {
      ctx.macroSecurityLevel = (payload as IEtSheetToolsContext["macroSecurityLevel"]) || "medium";
      return true;
    }
    if (id.includes("developeditor")) {
      ctx.activeEditor = "js";
      return true;
    }
    if (id.includes("pyeditor")) {
      ctx.activeEditor = "python";
      return true;
    }
    if (id.includes("loadmacro") || id.includes("jsaddins")) {
      ctx.installedAddIns.push(payload || "Office_Official_AddIn");
      return true;
    }
    if (id.includes("developtool")) {
      ctx.lastToolReport = "开发工具选项组已展开";
      return true;
    }
    return false;
  }

  private static handleApps(
    ctx: IEtSheetToolsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("quicksearch")) {
      ctx.lastToolReport = `全局数据查询面板已就绪: ${payload || ""}`;
      return true;
    }
    if (id.includes("billassistant")) {
      ctx.lastToolReport = `票据助手: 正在处理单元格 ${ctx.selectedCoord} 金额人行大写转换`;
      return true;
    }
    return false;
  }

  private static handleDataProcess(
    ctx: IEtSheetToolsContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("splitsheet")) {
      ctx.lastToolReport = `工作表拆分向导完成: 依据 ${payload || "首列唯一值"}`;
      return true;
    }
    if (id.includes("mergesheet")) {
      ctx.lastToolReport = `多表合并向导完成: 合并至汇总表`;
      return true;
    }
    if (id.includes("aismartorganize")) {
      ctx.lastToolReport = `AI 智能美化整理完成: 格式已规整`;
      return true;
    }
    if (id.includes("formulaassistant")) {
      ctx.lastToolReport = `便捷公式助手已就绪: ${payload || "智能公式提取"}`;
      return true;
    }
    return false;
  }

  private static handleDbSheetExport(
    ctx: IEtSheetToolsContext,
    payload?: string
  ): boolean {
    ctx.dbExportConfig = {
      isExported: true,
      targetTableName: payload || `${ctx.activeSheetName}_多维表`
    };
    ctx.lastToolReport = `已成功导出至多维表格: ${ctx.dbExportConfig.targetTableName}`;
    return true;
  }
}
