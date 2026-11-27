/**
 * 电子表格 (ET) 会员专享选项卡 (CT_WorkSpace) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_WorkSpace 7 个功能组 21 个控件
 * 智能工具箱、AI 智能整理、AI 写公式/条件格式、PDF/图片/OCR 输出转换、群发与云剪贴板工具
 */

export interface IEtSheetWorkSpaceContext {
  toolboxOpen: boolean;
  smartOrganizedCount: number;
  aiGeneratedFormulas: string[];
  aiConditionalRules: string[];
  exportJobs: Array<{ format: string; targetName: string }>;
  clipboardHistory: string[];
  isReadingAloud: boolean;
  lastWorkSpaceReport?: string;
  selectedCoord: string;
  selectionCoords: string[];
  activeSheetName: string;
}

export class EtWorkSpaceTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetWorkSpaceContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.isAiOrToolboxCommand(norm)) {
      return this.handleAiAndToolbox(ctx, norm, payloadValue);
    }
    if (this.isConvertOrExportCommand(norm)) {
      return this.handleConvertAndExport(ctx, norm, payloadValue);
    }
    return this.handleUtilityTools(ctx, norm, payloadValue);
  }

  private static isAiOrToolboxCommand(id: string): boolean {
    return (
      id.includes("ettoolbox") ||
      id.includes("aismartorganize") ||
      id.includes("viptabformula") ||
      id.includes("aiconditionalformat")
    );
  }

  private static isConvertOrExportCommand(id: string): boolean {
    return (
      id.includes("pdf2") ||
      id.includes("split_merge") ||
      id.includes("printtopdf") ||
      id.includes("exportweiboimage") ||
      id.includes("photo2pdf") ||
      id.includes("ocr") ||
      id.includes("batch_toolbox")
    );
  }

  private static handleAiAndToolbox(
    ctx: IEtSheetWorkSpaceContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("ettoolbox")) {
      ctx.toolboxOpen = !ctx.toolboxOpen;
      ctx.lastWorkSpaceReport = ctx.toolboxOpen ? "智能工具箱已展开" : "智能工具箱已收起";
      return true;
    }
    if (id.includes("aismartorganize")) {
      ctx.smartOrganizedCount += 1;
      ctx.lastWorkSpaceReport = "AI 智能美化整理已完成";
      return true;
    }
    if (id.includes("viptabformula")) {
      const formula = payload || "=XLOOKUP(A2,Sheet2!A:A,Sheet2!B:B)";
      ctx.aiGeneratedFormulas.push(formula);
      ctx.lastWorkSpaceReport = `AI 写公式已生成: ${formula}`;
      return true;
    }
    if (id.includes("aiconditionalformat")) {
      const rule = payload || "高亮前10%高增长项";
      ctx.aiConditionalRules.push(rule);
      ctx.lastWorkSpaceReport = `AI 条件格式已应用: ${rule}`;
      return true;
    }
    return false;
  }

  private static handleConvertAndExport(
    ctx: IEtSheetWorkSpaceContext,
    id: string,
    payload?: string
  ): boolean {
    const format = this.resolveExportFormat(id);
    ctx.exportJobs.push({
      format,
      targetName: payload || `${ctx.activeSheetName}.${format}`
    });
    ctx.lastWorkSpaceReport = `格式转换与输出任务已启动: ${format}`;
    return true;
  }

  private static resolveExportFormat(id: string): string {
    if (id.includes("pdf2excel")) return "xlsx";
    if (id.includes("pdf2ppt")) return "pptx";
    if (id.includes("pdf2word")) return "docx";
    if (id.includes("printtopdf") || id.includes("photo2pdf")) return "pdf";
    if (id.includes("exportweiboimage")) return "png";
    if (id.includes("ocr")) return "ocr_text";
    if (id.includes("split_merge")) return "split_merge";
    return "batch_task";
  }

  private static handleUtilityTools(
    ctx: IEtSheetWorkSpaceContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("groupsend")) {
      ctx.lastWorkSpaceReport = `群发工资条/通知工具已就绪: ${payload || ctx.activeSheetName}`;
      return true;
    }
    if (id.includes("texttospeech") || id.includes("aispeaker")) {
      ctx.isReadingAloud = !ctx.isReadingAloud;
      ctx.lastWorkSpaceReport = ctx.isReadingAloud ? "AI 语音朗读已启动" : "AI 语音朗读已停止";
      return true;
    }
    if (id.includes("cloudclipboard")) {
      if (payload) ctx.clipboardHistory.push(payload);
      ctx.lastWorkSpaceReport = `云剪贴板已同步（共 ${ctx.clipboardHistory.length} 条记录）`;
      return true;
    }
    if (id.includes("screenrecorder") || id.includes("more_app")) {
      ctx.lastWorkSpaceReport = `扩展效率应用已触发: ${id}`;
      return true;
    }
    return false;
  }
}
