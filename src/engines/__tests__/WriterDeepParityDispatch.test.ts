import { describe, it, expect, vi } from "vitest";
import { dispatchDeepParityCommands } from "../WriterDeepParityDispatch";

// Mock 外部 UI toast
vi.mock("../../components/RibbonPopupMenu", () => ({
  showCommandExecutionToast: vi.fn()
}));

describe("WriterDeepParityDispatch", () => {
  it("should handle smartbeautify command and clean text", () => {
    let committed = false;
    const mockPage = {
      innerText: "    未规整的段落内容。\n\n    第二段内容。",
      innerHTML: ""
    } as unknown as HTMLElement;

    const handled = dispatchDeepParityCommands({
      page: mockPage,
      norm: "smartbeautify",
      onCommitMutation: () => { committed = true; }
    });

    expect(handled).toBe(true);
    expect(committed).toBe(true);
    expect(mockPage.innerText).toContain("\u3000\u3000未规整的段落内容。");
  });

  it("should handle compresscitations command and format GB/T 7714 citations", () => {
    let committed = false;
    const mockPage = {
      innerText: "",
      innerHTML: "请参见文献[1][2][3]深入探讨。"
    } as unknown as HTMLElement;

    const handled = dispatchDeepParityCommands({
      page: mockPage,
      norm: "compresscitations",
      onCommitMutation: () => { committed = true; }
    });

    expect(handled).toBe(true);
    expect(committed).toBe(true);
    expect(mockPage.innerHTML).toContain("[1-3]");
  });

  it("should return false for unrecognized commands", () => {
    const mockPage = { innerText: "", innerHTML: "" } as unknown as HTMLElement;
    const handled = dispatchDeepParityCommands({
      page: mockPage,
      norm: "unknown_command_xyz",
      onCommitMutation: () => {}
    });

    expect(handled).toBe(false);
  });
});
