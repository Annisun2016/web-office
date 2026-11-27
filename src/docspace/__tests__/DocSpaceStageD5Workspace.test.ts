import { describe, expect, it, vi } from "vitest";
import { DocSpaceApiClient, DocSpaceApiError } from "../apiClient";
import { t, setLocale } from "../../i18n";

describe("Stage D5: DocSpace API 防 401 死循环探活、分片流式上传与双语词典验收", () => {
  it("probeBootstrapAndMe 在 /auth/me 返回 401 时优雅清空过期令牌且不触发未授权重定向死循环", async () => {
    let hookTriggeredCount = 0;
    const client = new DocSpaceApiClient("expired-jwt-token");
    client.setOnUnauthorized(() => {
      hookTriggeredCount += 1;
    });

    const mockFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const urlText = String(input);
      if (urlText.includes("/portal/bootstrap")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: { isInitialized: true, portalTitle: "Corp Space", brandName: "WebOffice", defaultLocale: "zh-CN", tfaMode: "none" }
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ success: false, error: { code: "UNAUTHORIZED", message: "expired" } }),
        { status: 401 }
      );
    });
    vi.stubGlobal("fetch", mockFetch);

    const probe = await client.probeBootstrapAndMe();
    expect(probe.bootstrap.isInitialized).toBe(true);
    expect(probe.me).toBeNull();
    expect(client.getAccessToken()).toBe("");
    expect(hookTriggeredCount).toBe(0);
    vi.unstubAllGlobals();
  });

  it("uploadFileInChunks 按偏移顺序发送分片并回调 100% 完成进度", async () => {
    const client = new DocSpaceApiClient("valid-token");
    const observedOffsets: string[] = [];
    const observedProgress: number[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const urlText = String(input);
      if (urlText.endsWith("/upload-sessions")) {
        return new Response(
          JSON.stringify({ success: true, data: { sessionId: "sess-01", receivedBytes: 0, totalSizeBytes: 12 } }),
          { status: 201 }
        );
      }
      if (urlText.includes("/api/v1/uploads/sess-01?offset=")) {
        observedOffsets.push(urlText);
        return new Response(
          JSON.stringify({ success: true, data: { sessionId: "sess-01", receivedBytes: 12, totalSizeBytes: 12 } }),
          { status: 200 }
        );
      }
      if (urlText.endsWith("/complete")) {
        return new Response(
          JSON.stringify({ success: true, data: { id: "file-99", title: "Spec.docx", currentVersion: 1 } }),
          { status: 201 }
        );
      }
      throw new DocSpaceApiError(404, "NOT_FOUND", urlText);
    });
    vi.stubGlobal("fetch", mockFetch);

    const rawBytes = new TextEncoder().encode("hello-chunks");
    const sampleFile = {
      name: "Spec.docx",
      size: rawBytes.byteLength,
      arrayBuffer: async (): Promise<ArrayBuffer> => rawBytes.buffer.slice(0)
    };
    const uploaded = await client.uploadFileInChunks("folder-1", sampleFile, "overwrite", (pct) => {
      observedProgress.push(pct);
    });
    expect(uploaded.id).toBe("file-99");
    expect(observedOffsets).toEqual(["/api/v1/uploads/sess-01?offset=0"]);
    expect(observedProgress[observedProgress.length - 1]).toBe(100);
    vi.unstubAllGlobals();
  });

  it("协作空间核心分区与引导词条在中英文切换下准确渲染", () => {
    setLocale("zh-CN");
    expect(t("docspace.sections.forms")).toBe("表单中心");
    expect(t("docspace.rooms.virtual_data_room")).toBe("VDR 虚拟数据室");

    setLocale("en-US");
    expect(t("docspace.sections.forms")).toBe("Forms Center");
    expect(t("docspace.rooms.virtual_data_room")).toBe("Virtual Data Room (VDR)");
    setLocale("zh-CN");
  });
});
