import { describe, expect, it } from "vitest";
import {
  EIGHT_SDK_PRESET_MODES,
  buildSdkPreviewUrl,
  exportAuditRowsToCsvText,
  generateDocSpaceSdkSnippet
} from "../adminTypesAndApi";

describe("Stage D6: 门户管理中心、审计 CSV 导出与 8 模式可视化 JS SDK 生成器验收", () => {
  it("支持全部 8 种 JS SDK 预设模式生成标准嵌入脚本与实时预览 URL", () => {
    expect(EIGHT_SDK_PRESET_MODES.length).toBe(8);
    for (const preset of EIGHT_SDK_PRESET_MODES) {
      const snippet = generateDocSpaceSdkSnippet({
        baseOrigin: "https://docs.enterprise.local",
        frameId: "embed-slot",
        mode: preset,
        targetId: "item-123",
        linkToken: "tok-abc",
        locale: "en-US",
        width: "100%",
        height: "720px"
      });
      expect(snippet).toContain(`"mode": "${preset}"`);
      expect(snippet).toContain(`src="https://docs.enterprise.local/docspace-sdk.js"`);
      expect(snippet).toContain(`"requestToken": "tok-abc"`);

      const previewUrl = buildSdkPreviewUrl({
        baseOrigin: "https://docs.enterprise.local",
        frameId: "embed-slot",
        mode: preset,
        targetId: "item-123",
        locale: "en-US",
        width: "100%",
        height: "720px"
      });
      expect(previewUrl).toContain(`sdkMode=${preset}`);
    }
  });

  it("exportAuditRowsToCsvText 正确转义双引号并合并操作与登录审计记录", () => {
    const csv = exportAuditRowsToCsvText(
      [{ id: 1, actorName: 'Owner "Root"', action: "room.remove_user", entryType: "folder", clientIp: "10.0.0.1", createdAt: "2026-11-23T00:00:00Z" }],
      [{ id: 2, emailAttempted: "alice@corp.local", action: "auth.login.tfa", isSuccess: true, clientIp: "10.0.0.2", createdAt: "2026-11-23T00:01:00Z" }]
    );
    const lines = csv.split("\n");
    expect(lines.length).toBe(3);
    expect(lines[1]).toContain("auth.login.tfa");
    expect(lines[2]).toContain('"Owner ""Root"""');
  });
});
