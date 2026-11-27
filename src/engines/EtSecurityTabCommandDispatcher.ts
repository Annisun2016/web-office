/**
 * 电子表格 (ET) 安全选项卡 (CT_Security) 全量命令派发器
 * 对齐 dist/shell_bundle.json 中 CT_Security 7 个功能组 18 个控件
 * 权限查询、批量解密、密标全生命周期(标密/定密/签发/撤回/查密/密级变更/解除/脱密)、普密/核密、文件加解密与外发离线密钥
 */

export type EtSecretLevel = "公开" | "内部" | "秘密" | "机密" | "绝密";
export type EtEncryptionStandard = "none" | "normal" | "core" | "custom";

export interface IEtSheetSecurityContext {
  userPermissions: string[];
  secretLevel: EtSecretLevel;
  isSecretConfirmed: boolean;
  isSignedAndIssued: boolean;
  encryptionStandard: EtEncryptionStandard;
  isEncrypted: boolean;
  outwardPackageCount: number;
  offlineKeyRegistered: boolean;
  lastSecurityReport?: string;
  activeSheetName: string;
}

export class EtSecurityTabCommandDispatcher {
  public static dispatch(
    ctx: IEtSheetSecurityContext,
    cmdId: string,
    payloadValue?: string
  ): boolean {
    const norm = cmdId.toLowerCase();
    if (this.isPermissionCommand(norm)) {
      return this.handlePermissionAndBatch(ctx, norm, payloadValue);
    }
    if (this.isSecretMarkCommand(norm)) {
      return this.handleSecretMarkLifecycle(ctx, norm, payloadValue);
    }
    return this.handleEncryptionAndOutward(ctx, norm, payloadValue);
  }

  private static isPermissionCommand(id: string): boolean {
    return (
      id.includes("permission") ||
      id.includes("batchdocdecryption")
    );
  }

  private static isSecretMarkCommand(id: string): boolean {
    return id.includes("mbinsecurytytab");
  }

  private static handlePermissionAndBatch(
    ctx: IEtSheetSecurityContext,
    id: string,
    _payload?: string
  ): boolean {
    if (id.includes("docpermissions")) {
      ctx.isEncrypted = true;
      ctx.lastSecurityReport = "文档权限加密已开启";
      return true;
    }
    if (id.includes("permission")) {
      ctx.userPermissions = ["READ", "EDIT", "PRINT", "EXPORT"];
      ctx.lastSecurityReport = `当前权限核验通过（${ctx.userPermissions.join("/")}）`;
      return true;
    }
    if (id.includes("batchdocdecryption")) {
      ctx.isEncrypted = false;
      ctx.encryptionStandard = "none";
      ctx.lastSecurityReport = "批量文档解密已完成";
      return true;
    }
    return false;
  }

  private static handleSecretMarkLifecycle(
    ctx: IEtSheetSecurityContext,
    id: string,
    payload?: string
  ): boolean {
    if (id.includes("setmb") || id.includes("changemb")) {
      ctx.secretLevel = (payload as EtSecretLevel) || "秘密";
      ctx.lastSecurityReport = `文档密级已设定为: ${ctx.secretLevel}`;
      return true;
    }
    if (id.includes("confirmmb")) {
      ctx.isSecretConfirmed = true;
      ctx.lastSecurityReport = `定密确认完成（${ctx.secretLevel}）`;
      return true;
    }
    if (id.includes("withdrawsignedmb")) {
      ctx.isSignedAndIssued = false;
      ctx.lastSecurityReport = "密标签发已撤回";
      return true;
    }
    if (id.includes("signedmb")) {
      ctx.isSignedAndIssued = true;
      ctx.lastSecurityReport = "密标签发已完成";
      return true;
    }
    if (id.includes("checkmb")) {
      ctx.lastSecurityReport = `密级核查结果: ${ctx.secretLevel}（定密=${ctx.isSecretConfirmed}）`;
      return true;
    }
    if (id.includes("decryptmb") || id.includes("liftmb")) {
      ctx.secretLevel = "公开";
      ctx.isSecretConfirmed = false;
      ctx.isSignedAndIssued = false;
      ctx.lastSecurityReport = "文档已解除密级并完成脱密";
      return true;
    }
    return false;
  }

  private static handleEncryptionAndOutward(
    ctx: IEtSheetSecurityContext,
    id: string,
    _payload?: string
  ): boolean {
    if (id.includes("normalencryption")) {
      ctx.encryptionStandard = "normal";
      ctx.isEncrypted = true;
      ctx.lastSecurityReport = "已切换为普密加密格式";
      return true;
    }
    if (id.includes("coreencryption")) {
      ctx.encryptionStandard = "core";
      ctx.isEncrypted = true;
      ctx.lastSecurityReport = "已切换为核密加密格式";
      return true;
    }
    if (id.includes("docencryption")) {
      ctx.encryptionStandard = "custom";
      ctx.isEncrypted = true;
      ctx.lastSecurityReport = "自定义安全文件加密已完成";
      return true;
    }
    if (id.includes("docdecryption")) {
      ctx.encryptionStandard = "none";
      ctx.isEncrypted = false;
      ctx.lastSecurityReport = "安全文件解密已完成";
      return true;
    }
    if (id.includes("makeoutwarddoc")) {
      ctx.outwardPackageCount += 1;
      ctx.lastSecurityReport = `外发受控文档包已制作（累计 ${ctx.outwardPackageCount} 份）`;
      return true;
    }
    if (id.includes("offlinemanagement")) {
      ctx.offlineKeyRegistered = true;
      ctx.lastSecurityReport = "离线安全密钥已同步";
      return true;
    }
    return false;
  }
}
