import { describe, it, expect } from "vitest";
import { WriterGovDocSignetBoardEngine } from "../WriterGovDocSignetBoardEngine";

describe("WriterGovDocSignetBoardEngine", () => {
  it("should render official document signet board with recipients and printing department", () => {
    const html = WriterGovDocSignetBoardEngine.renderSignetBoard({
      recipients: ["各省、自治区、直辖市人民政府", "国务院各部委、各直属机构"],
      issuingDepartment: "国务院办公厅秘书一局",
      issueDate: "2026年3月25日印发",
      containerWidthPx: 600
    });

    expect(html).toContain("wo-gov-signet-board");
    expect(html).toContain("抄送：各省、自治区、直辖市人民政府，国务院各部委、各直属机构。");
    expect(html).toContain("国务院办公厅秘书一局");
    expect(html).toContain("2026年3月25日印发");
    expect(html).toContain("wo-gov-board-divider");
  });

  it("should render signet board without recipients when none are specified", () => {
    const html = WriterGovDocSignetBoardEngine.renderSignetBoard({
      issuingDepartment: "办公厅",
      issueDate: "2026年3月1日印发"
    });

    expect(html).toContain("wo-gov-signet-board");
    expect(html).not.toContain("抄送：");
    expect(html).toContain("办公厅");
  });
});
