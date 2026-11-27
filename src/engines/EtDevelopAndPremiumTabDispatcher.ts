/**
 * 电子表格 (ET) 开发工具与增值服务上下文选项卡 (CT_DevelopTools & CT_PremiumServices) 派发器
 * 对齐 dist/shell_bundle.json 中 7 个功能组 26 个控件
 */

export type EtFormControlKind =
  | "button"
  | "checkbox"
  | "listbox"
  | "combobox"
  | "optionbutton"
  | "textbox"
  | "label"
  | "togglebutton"
  | "scrollbar"
  | "spinbutton";

export interface IEtDevelopAndPremiumContext {
  isRecordingMacro: boolean;
  useRelativeReferences: boolean;
  macroSecurityLevel: "low" | "medium" | "high";
  designMode: boolean;
  codeViewerOpen: boolean;
  formControls: Array<{ id: string; kind: EtFormControlKind }>;
  loadedAddIns: string[];
  isTabOpen: boolean;
  slimmingSavedBytes: number;
  premiumTasks: string[];
  lastDevAction?: string;
}

const JDE_CONTROL_MAP: Record<string, EtFormControlKind> = {
  jde_button: "button",
  jde_checkbox: "checkbox",
  jde_listbox: "listbox",
  jde_combobox: "combobox",
  jde_optionbutton: "optionbutton",
  jde_textbox: "textbox",
  jde_label: "label",
  jde_togglebutton: "togglebutton",
  jde_scrollbar: "scrollbar",
  jde_spinbutton: "spinbutton"
};

export class EtDevelopAndPremiumTabDispatcher {
  public static dispatch(
    ctx: IEtDevelopAndPremiumContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.handleMacroAndDesign(ctx, norm, payloadValue)) return true;
    if (this.handleFormControlsAndAddIns(ctx, norm, payloadValue)) return true;
    return this.handlePremiumServices(ctx, norm, payloadValue);
  }

  private static handleMacroAndDesign(
    ctx: IEtDevelopAndPremiumContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("runmacro")) {
      ctx.lastDevAction = `运行宏: ${payload || "Main"}`;
      return true;
    }
    if (id.includes("macrorecord")) {
      ctx.isRecordingMacro = !ctx.isRecordingMacro;
      return true;
    }
    if (id.includes("macrorelativereferences")) {
      ctx.useRelativeReferences = !ctx.useRelativeReferences;
      return true;
    }
    if (id.includes("macrosecurity")) {
      ctx.macroSecurityLevel = (payload as IEtDevelopAndPremiumContext["macroSecurityLevel"]) || "high";
      return true;
    }
    if (id === "designmode") { ctx.designMode = !ctx.designMode; return true; }
    if (id === "viewcode") { ctx.codeViewerOpen = true; return true; }
    if (id === "controlproperties") { ctx.lastDevAction = "打开表单控件属性面板"; return true; }
    if (id === "developtoolclose") { ctx.isTabOpen = false; return true; }
    return false;
  }

  private static handleFormControlsAndAddIns(
    ctx: IEtDevelopAndPremiumContext,
    id: string,
    payload?: string
  ): boolean {
    const kind = JDE_CONTROL_MAP[id];
    if (kind) {
      ctx.formControls.push({ id: `ctrl_${ctx.formControls.length + 1}`, kind });
      return true;
    }
    if (id.includes("loadmacro") || id === "rb_jsaddins") {
      ctx.loadedAddIns.push(payload || "JSAddIn_1");
      return true;
    }
    return false;
  }

  private static handlePremiumServices(
    ctx: IEtDevelopAndPremiumContext,
    id: string,
    payload?: string
  ): boolean {
    if (id === "documentslimmingtab") {
      ctx.slimmingSavedBytes += Number(payload || 102400);
      ctx.premiumTasks.push("slim");
      return true;
    }
    if (
      id === "app_splitdocument" ||
      id === "app_mergedocument" ||
      id === "rbfilemenuexportweiboimage" ||
      id === "convert_printtopdf"
    ) {
      ctx.premiumTasks.push(id);
      return true;
    }
    return false;
  }
}
