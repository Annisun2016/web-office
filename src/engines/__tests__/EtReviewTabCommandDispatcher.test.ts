import { describe, it, expect, beforeEach } from "vitest";
import { EtCellAtomVariety } from "../EtCellAtomVariety";
import { parseCellCoordString } from "../EtFormulaEvaluator";
import {
  EtReviewTabCommandDispatcher,
  IEtSheetReviewContext
} from "../EtReviewTabCommandDispatcher";

describe("EtReviewTabCommandDispatcher - CT_Review 审阅选项卡全量命令派发", () => {
  let ctx: IEtSheetReviewContext;

  beforeEach(() => {
    ctx = {
      varietyStorage: new EtCellAtomVariety(),
      lockedCells: new Set(["A1"]),
      isSheetProtected: false,
      isBookProtected: false,
      allowEditRanges: [],
      visibleCommentCoords: new Set(),
      allCommentCoords: [],
      currentCommentIndex: 0,
      userPermissions: [],
      isFinalized: false,
      isEncrypted: false,
      selectedCoord: "B2",
      selectionCoords: ["B2", "D10"],
      activeSheetName: "Sheet1"
    };
  });

  describe("校对与语音朗读组", () => {
    it("正确执行校对扫描、AI语音朗读与激活同义词库", () => {
      EtReviewTabCommandDispatcher.dispatch(ctx, "CheckSpellingToolBar");
      expect(ctx.lastProofreadReport).toContain("校对拼写扫描完毕");

      EtReviewTabCommandDispatcher.dispatch(ctx, "AISpeaker", "总销售额合计");
      expect(ctx.lastProofreadReport).toContain("总销售额合计");

      EtReviewTabCommandDispatcher.dispatch(ctx, "OpenThesaurus");
      expect(ctx.lastProofreadReport).toContain("同义词库");
    });
  });

  describe("批注管理生命周期 (新建/删除/上一条/下一条/显示/重置)", () => {
    it("正确新建与读取批注", () => {
      EtReviewTabCommandDispatcher.dispatch(ctx, "rComment", "请核对本月数据");
      const coord = parseCellCoordString("B2")!;
      const comment = ctx.varietyStorage.getComment(coord.row, coord.col);
      expect(comment?.text).toBe("请核对本月数据");
      expect(ctx.allCommentCoords).toContain("B2");
    });

    it("正确切换批注显示与删除批注", () => {
      EtReviewTabCommandDispatcher.dispatch(ctx, "rComment", "测试批注");
      EtReviewTabCommandDispatcher.dispatch(ctx, "rShowComment");
      expect(ctx.visibleCommentCoords.has("B2")).toBe(true);

      EtReviewTabCommandDispatcher.dispatch(ctx, "rDeleteComment");
      const coord = parseCellCoordString("B2")!;
      expect(ctx.varietyStorage.getComment(coord.row, coord.col)).toBeUndefined();
      expect(ctx.visibleCommentCoords.has("B2")).toBe(false);
      expect(ctx.allCommentCoords).not.toContain("B2");
    });

    it("正确在多条批注间前后跳转与重置隐藏", () => {
      ctx.allCommentCoords = ["A1", "B2", "C3"];
      ctx.currentCommentIndex = 0;

      EtReviewTabCommandDispatcher.dispatch(ctx, "rNextComment");
      expect(ctx.selectedCoord).toBe("B2");

      EtReviewTabCommandDispatcher.dispatch(ctx, "rPreviousComment");
      expect(ctx.selectedCoord).toBe("A1");

      ctx.visibleCommentCoords.add("A1");
      EtReviewTabCommandDispatcher.dispatch(ctx, "rResetComment");
      expect(ctx.visibleCommentCoords.size).toBe(0);
    });
  });

  describe("保护与安全权限组 (锁定/允许区域/保护表/保护簿/加密/定稿)", () => {
    it("正确切换单元格锁定状态", () => {
      expect(ctx.lockedCells.has("B2")).toBe(false);
      EtReviewTabCommandDispatcher.dispatch(ctx, "rLockCell");
      expect(ctx.lockedCells.has("B2")).toBe(true);
      EtReviewTabCommandDispatcher.dispatch(ctx, "rLockCell");
      expect(ctx.lockedCells.has("B2")).toBe(false);
    });

    it("正确配置允许编辑区域与工作表/工作簿保护", () => {
      EtReviewTabCommandDispatcher.dispatch(ctx, "rAllowEditRanges", "C1:C10");
      expect(ctx.allowEditRanges).toHaveLength(1);
      expect(ctx.allowEditRanges[0].range).toBe("C1:C10");

      EtReviewTabCommandDispatcher.dispatch(ctx, "rProtectSheet");
      expect(ctx.isSheetProtected).toBe(true);

      EtReviewTabCommandDispatcher.dispatch(ctx, "rBookProtection");
      expect(ctx.isBookProtected).toBe(true);
    });

    it("正确处理文档权限、加密与定稿归档", () => {
      EtReviewTabCommandDispatcher.dispatch(ctx, "KxCurUserPermissionCommand");
      expect(ctx.userPermissions).toContain("WRITE");

      EtReviewTabCommandDispatcher.dispatch(ctx, "AccountEncryptionInReviewTab");
      expect(ctx.isEncrypted).toBe(true);

      EtReviewTabCommandDispatcher.dispatch(ctx, "app_kdocfinalizedmgr_list_tab");
      expect(ctx.isFinalized).toBe(true);
    });
  });

  describe("语言组 (简繁转换与翻译)", () => {
    it("正确派发转简、转繁与金山翻译", () => {
      EtReviewTabCommandDispatcher.dispatch(ctx, "rTranslateToSimplifiedChinese");
      expect(ctx.lastProofreadReport).toContain("繁体转简体");

      EtReviewTabCommandDispatcher.dispatch(ctx, "rTranslateToTraditionalChinese");
      expect(ctx.lastProofreadReport).toContain("简体转繁体");

      EtReviewTabCommandDispatcher.dispatch(ctx, "rChineseTranslation");
      expect(ctx.lastProofreadReport).toContain("金山中英互译");
    });
  });
});
