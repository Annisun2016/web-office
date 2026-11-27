/**
 * 电子表格 (ET) 校对选项卡 (CT_Proofread) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_Proofread 4 个功能组 9 个控件
 * 通用校对、批量校对、正错词库管理、规则设置、问题反馈与审校会话启停
 */

export interface IEtSheetProofreadContext {
  isProofreadActive: boolean;
  isLoggedIn: boolean;
  rightWordsDict: Set<string>;
  errorWordsDict: Map<string, string>;
  checkedCellsCount: number;
  strictMode: boolean;
  lastProofreadReport?: string;
  activeSheetName: string;
}

export class EtProofreadTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetProofreadContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (norm.includes("proofreadgeneral") || norm.includes("proofreadbatch")) {
      ctx.isProofreadActive = true;
      ctx.checkedCellsCount += norm.includes("batch") ? 100 : 20;
      ctx.lastProofreadReport = norm.includes("batch")
        ? `批量校对完成（累计扫描 ${ctx.checkedCellsCount} 个单元格）`
        : `通用校对完成（累计扫描 ${ctx.checkedCellsCount} 个单元格）`;
      return true;
    }
    if (norm.includes("addrightword")) {
      const word = (payloadValue || "基准术语").trim();
      ctx.rightWordsDict.add(word);
      ctx.lastProofreadReport = `已添加正词至词库: ${word}`;
      return true;
    }
    if (norm.includes("adderrorword")) {
      const [wrong, right] = (payloadValue || "帐号=账号").split("=");
      ctx.errorWordsDict.set(wrong.trim(), (right || "").trim());
      ctx.lastProofreadReport = `已添加错词映射: ${wrong.trim()} -> ${(right || "").trim()}`;
      return true;
    }
    return this.handleDictAndSession(ctx, norm, payloadValue);
  }

  private static handleDictAndSession(
    ctx: IEtSheetProofreadContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("worddictmanagement")) {
      ctx.lastProofreadReport = `词库管理已打开（正词 ${ctx.rightWordsDict.size} 条，错词 ${ctx.errorWordsDict.size} 条）`;
      return true;
    }
    if (id.includes("proofreadsetting")) {
      ctx.strictMode = payload !== undefined ? payload === "true" : !ctx.strictMode;
      ctx.lastProofreadReport = `校对严格模式: ${ctx.strictMode ? "开启" : "关闭"}`;
      return true;
    }
    if (id.includes("proofreadfeedback")) {
      ctx.lastProofreadReport = `校对问题反馈已提交: ${payload || "规则建议"}`;
      return true;
    }
    if (id.includes("proofreadlogin")) {
      ctx.isLoggedIn = true;
      ctx.lastProofreadReport = "审校服务账号已登录";
      return true;
    }
    if (id.includes("closeproofread")) {
      ctx.isProofreadActive = false;
      ctx.lastProofreadReport = "校对选项卡会话已关闭";
      return true;
    }
    return false;
  }
}
