import { describe, expect, it } from "vitest";
import {
  ALL_TEN_SDK_MODES,
  DocSpaceSDK,
  OAUTH_TOKEN_REFRESH_LEAD_SEC,
  SDK_RPC_METHOD_CATALOG,
  buildIframeEmbedUrl
} from "../../sdk/docspaceSdk";

describe("Stage D8: 嵌入式 JS SDK 10 大模式、24 项 RPC 目录与无 Cookie 续期契约验收", () => {
  it("完整暴露 10 种嵌入模式、24 项标准方法名与 60s 提前续期窗口常量", () => {
    expect(ALL_TEN_SDK_MODES).toEqual([
      "manager",
      "room-selector",
      "file-selector",
      "public-room",
      "editor",
      "viewer",
      "uploader",
      "forms",
      "personal",
      "system"
    ]);
    expect(SDK_RPC_METHOD_CATALOG.length).toBe(24);
    expect(OAUTH_TOKEN_REFRESH_LEAD_SEC).toBe(60);
    expect(typeof DocSpaceSDK.initFrame).toBe("function");
    expect(typeof DocSpaceSDK.initForms).toBe("function");
    expect(typeof DocSpaceSDK.initPublicRoom).toBe("function");
  });

  it("buildIframeEmbedUrl 对文件态模式映射 fileId、对目录/房间模式映射 folderId", () => {
    const editorUrl = buildIframeEmbedUrl({
      frameId: "slot-ed",
      src: "https://space.example.com/",
      mode: "editor",
      id: "doc-42",
      requestToken: "pub-tok",
      locale: "en-US"
    });
    expect(editorUrl).toContain("sdkMode=editor");
    expect(editorUrl).toContain("fileId=doc-42");
    expect(editorUrl).toContain("linkToken=pub-tok");

    const roomUrl = buildIframeEmbedUrl({
      frameId: "slot-rm",
      src: "https://space.example.com",
      mode: "public-room",
      id: "room-88"
    });
    expect(roomUrl).toContain("sdkMode=public-room");
    expect(roomUrl).toContain("folderId=room-88");
  });
});
