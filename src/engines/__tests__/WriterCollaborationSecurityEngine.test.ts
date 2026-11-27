import { describe, it, expect, vi } from "vitest";
import {
  WriterCollaborationSecurityEngine,
  type CollaborationPolicy
} from "../WriterCollaborationSecurityEngine";

describe("WriterCollaborationSecurityEngine - 协同办公免密扫码鉴权与防复制打印控制", () => {
  it("创建扫码鉴权会话并完成用户授权流", () => {
    const session = WriterCollaborationSecurityEngine.createQrAuthSession(10000);

    expect(session.sessionId).toContain("qr_auth_");
    expect(session.isAuthorized).toBe(false);
    expect(session.qrPayload).toContain("wo://auth/scan");

    // 鉴权前查询
    const checkBefore = WriterCollaborationSecurityEngine.checkAuthorization(session.sessionId);
    expect(checkBefore.authorized).toBe(false);

    // 执行扫码授权
    const authOk = WriterCollaborationSecurityEngine.authorizeSession(session.sessionId, "李四_法务部");
    expect(authOk).toBe(true);

    // 鉴权后查询
    const checkAfter = WriterCollaborationSecurityEngine.checkAuthorization(session.sessionId);
    expect(checkAfter.authorized).toBe(true);
    expect(checkAfter.user).toBe("李四_法务部");
  });

  it("applySecurityConstraints 实施 userSelect 样式与防复制事件挂载", () => {
    const mockEl = {
      style: { userSelect: "" },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    } as unknown as HTMLElement;

    const strictPolicy: CollaborationPolicy = {
      canCopy: false,
      canPrint: false,
      canExport: false,
      expiresAtMs: Date.now() + 60000
    };

    const cleanup = WriterCollaborationSecurityEngine.applySecurityConstraints(mockEl, strictPolicy);
    expect(mockEl.style.userSelect).toBe("none");
    expect(mockEl.addEventListener).toHaveBeenCalledWith("copy", expect.any(Function), true);
    expect(mockEl.addEventListener).toHaveBeenCalledWith("contextmenu", expect.any(Function), true);

    cleanup();
    expect(mockEl.style.userSelect).toBe("");
    expect(mockEl.removeEventListener).toHaveBeenCalledWith("copy", expect.any(Function), true);
  });

  it("isPrintAllowed 基于打印策略与过期时间判断", () => {
    const allowedPolicy: CollaborationPolicy = {
      canCopy: true,
      canPrint: true,
      canExport: true,
      expiresAtMs: Date.now() + 50000
    };
    expect(WriterCollaborationSecurityEngine.isPrintAllowed(allowedPolicy)).toBe(true);

    const expiredPolicy: CollaborationPolicy = {
      ...allowedPolicy,
      expiresAtMs: Date.now() - 1000
    };
    expect(WriterCollaborationSecurityEngine.isPrintAllowed(expiredPolicy)).toBe(false);
  });
});
