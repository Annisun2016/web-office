import { describe, it, expect, beforeEach } from "vitest";
import {
  EtWorkSpaceTabCommandDispatcher,
  IEtSheetWorkSpaceContext
} from "../EtWorkSpaceTabCommandDispatcher";
import {
  EtSecurityTabCommandDispatcher,
  IEtSheetSecurityContext
} from "../EtSecurityTabCommandDispatcher";
import {
  EtProofreadTabCommandDispatcher,
  IEtSheetProofreadContext
} from "../EtProofreadTabCommandDispatcher";

describe("ET 剩余基础选项卡派发器 (CT_WorkSpace / CT_Security / CT_Proofread)", () => {
  describe("CT_WorkSpace 会员专享 (7组21控件)", () => {
    let ctx: IEtSheetWorkSpaceContext;

    beforeEach(() => {
      ctx = {
        toolboxOpen: false,
        smartOrganizedCount: 0,
        aiGeneratedFormulas: [],
        aiConditionalRules: [],
        exportJobs: [],
        clipboardHistory: [],
        isReadingAloud: false,
        selectedCoord: "A1",
        selectionCoords: ["A1", "D10"],
        activeSheetName: "财务表"
      };
    });

    it("正确执行智能工具箱、AI写公式、AI条件格式与智能整理", () => {
      expect(EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "ettoolbox_trigger")).toBe(true);
      expect(ctx.toolboxOpen).toBe(true);

      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "AiSmartOrganizeTab");
      expect(ctx.smartOrganizedCount).toBe(1);

      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "MacVipTabFormula", "=SUMIFS(C:C,A:A,\"华东\")");
      expect(ctx.aiGeneratedFormulas).toHaveLength(1);

      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "MacVipAIConditionalFormat", "标红异常值");
      expect(ctx.aiConditionalRules).toContain("标红异常值");
    });

    it("正确执行格式输出转换、OCR、群发与云剪贴板工具", () => {
      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "PrintToPDF");
      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "app_kpdf2wordv3_workspace_pdf2excel");
      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "ScrngrabOcr");
      expect(ctx.exportJobs.map((j) => j.format)).toEqual(["pdf", "xlsx", "ocr_text"]);

      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "KxCloudClipboardCommand", "季度预算");
      expect(ctx.clipboardHistory).toContain("季度预算");

      EtWorkSpaceTabCommandDispatcher.dispatch(ctx, "AISpeaker");
      expect(ctx.isReadingAloud).toBe(true);
    });
  });

  describe("CT_Security 安全选项卡 (7组18控件)", () => {
    let ctx: IEtSheetSecurityContext;

    beforeEach(() => {
      ctx = {
        userPermissions: [],
        secretLevel: "公开",
        isSecretConfirmed: false,
        isSignedAndIssued: false,
        encryptionStandard: "none",
        isEncrypted: false,
        outwardPackageCount: 0,
        offlineKeyRegistered: false,
        activeSheetName: "涉密台账"
      };
    });

    it("完整覆盖标密、定密、签发、撤回与脱密全生命周期", () => {
      EtSecurityTabCommandDispatcher.dispatch(ctx, "setMBInSecurytyTab", "机密");
      expect(ctx.secretLevel).toBe("机密");

      EtSecurityTabCommandDispatcher.dispatch(ctx, "confirmMBInSecurytyTab");
      expect(ctx.isSecretConfirmed).toBe(true);

      EtSecurityTabCommandDispatcher.dispatch(ctx, "signedMBInSecurytyTab");
      expect(ctx.isSignedAndIssued).toBe(true);

      EtSecurityTabCommandDispatcher.dispatch(ctx, "withdrawSignedMBInSecurytyTab");
      expect(ctx.isSignedAndIssued).toBe(false);

      EtSecurityTabCommandDispatcher.dispatch(ctx, "liftMBInSecurytyTab");
      expect(ctx.secretLevel).toBe("公开");
      expect(ctx.isSecretConfirmed).toBe(false);
    });

    it("正确执行普密/核密加密、外发制作与离线密钥管理", () => {
      EtSecurityTabCommandDispatcher.dispatch(ctx, "CoreEncryption");
      expect(ctx.encryptionStandard).toBe("core");
      expect(ctx.isEncrypted).toBe(true);

      EtSecurityTabCommandDispatcher.dispatch(ctx, "RB_MakeOutwardDoc");
      expect(ctx.outwardPackageCount).toBe(1);

      EtSecurityTabCommandDispatcher.dispatch(ctx, "OfflineManagementInSecurytyTab");
      expect(ctx.offlineKeyRegistered).toBe(true);

      EtSecurityTabCommandDispatcher.dispatch(ctx, "BatchDocDecryption");
      expect(ctx.isEncrypted).toBe(false);
    });
  });

  describe("CT_Proofread 校对选项卡 (4组9控件)", () => {
    let ctx: IEtSheetProofreadContext;

    beforeEach(() => {
      ctx = {
        isProofreadActive: false,
        isLoggedIn: false,
        rightWordsDict: new Set(),
        errorWordsDict: new Map(),
        checkedCellsCount: 0,
        strictMode: false,
        activeSheetName: "核算表"
      };
    });

    it("正确覆盖通用/批量校对、正错词库管理与会话关闭", () => {
      EtProofreadTabCommandDispatcher.dispatch(ctx, "ProxyProofreadGeneralCmd");
      EtProofreadTabCommandDispatcher.dispatch(ctx, "ProxyProofreadBatchCmd");
      expect(ctx.isProofreadActive).toBe(true);
      expect(ctx.checkedCellsCount).toBe(120);

      EtProofreadTabCommandDispatcher.dispatch(ctx, "ProxyProofreadAddRightWordCmd", "金税四期");
      expect(ctx.rightWordsDict.has("金税四期")).toBe(true);

      EtProofreadTabCommandDispatcher.dispatch(ctx, "ProxyProofreadAddErrorWordCmd", "帐号=账号");
      expect(ctx.errorWordsDict.get("帐号")).toBe("账号");

      EtProofreadTabCommandDispatcher.dispatch(ctx, "ProxyProofreadSettingCmd", "true");
      expect(ctx.strictMode).toBe(true);

      EtProofreadTabCommandDispatcher.dispatch(ctx, "ProxyCloseProofreadCmd");
      expect(ctx.isProofreadActive).toBe(false);
    });
  });
});
