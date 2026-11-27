import { describe, expect, it } from "vitest";
import {
  myersDiff,
  myersDiffSequences
} from "../TextDiff";
import {
  compareDocumentsWithMyers,
  extractRevisionsFromHtml,
  acceptRevision,
  rejectRevision,
  acceptAllRevisions,
  rejectAllRevisions,
  type DocumentRevisionItem
} from "../DocumentComparer";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";

describe("Writer Myers Diff & Revision Merge Flow (6.6)", () => {
  it("computes sequence diffs accurately using Myers algorithm", () => {
    const before = ["A", "B", "C", "A", "B", "B", "A"];
    const after = ["C", "B", "A", "B", "A", "C"];

    const steps = myersDiffSequences(before, after);
    expect(steps.length).toBeGreaterThan(0);

    // 验证由 steps 能够无损从 before 重构为 after
    const reconstructed: string[] = [];
    for (const step of steps) {
      if (step.kind === "equal" || step.kind === "insert") {
        reconstructed.push(after[step.afterIndex]);
      }
    }
    expect(reconstructed).toEqual(after);
  });

  it("leverages common prefix and suffix fast-path optimization", () => {
    const before = ["Header", "A", "B", "Footer"];
    const after = ["Header", "A", "X", "B", "Footer"];

    const steps = myersDiff(before, after);
    expect(steps[0]).toEqual({ kind: "equal", beforeIndex: 0, afterIndex: 0 }); // Header
    expect(steps[1]).toEqual({ kind: "equal", beforeIndex: 1, afterIndex: 1 }); // A
    expect(steps[2]).toEqual({ kind: "insert", beforeIndex: -1, afterIndex: 2 }); // X
    expect(steps[3]).toEqual({ kind: "equal", beforeIndex: 2, afterIndex: 3 }); // B
    expect(steps[4]).toEqual({ kind: "equal", beforeIndex: 3, afterIndex: 4 }); // Footer
  });

  it("compares two html documents and produces revision markers and balloon items", () => {
    const originalHtml = "<p>本项目拟于2026年10月启动交付。</p>";
    const revisedHtml = "<p>本项目拟于2026年11月启动全国正式交付。</p>";

    const result = compareDocumentsWithMyers(originalHtml, revisedHtml, {
      originalAuthor: "张三",
      revisedAuthor: "李四"
    });

    expect(result.hasDifference).toBe(true);
    expect(result.mergedHtml).toContain('class="wo-rev-del"');
    expect(result.mergedHtml).toContain('class="wo-rev-ins"');
    expect(result.mergedHtml).toContain(">0</del>");
    expect(result.mergedHtml).toContain(">1</ins>");
    expect(result.mergedHtml).toContain("全国正式");

    // 验证侧边气泡修订条目提取
    const revs = result.revisions;
    expect(revs.length).toBeGreaterThanOrEqual(2);
    const delItem = revs.find((r: DocumentRevisionItem) => r.type === "delete");
    const insItem = revs.find((r: DocumentRevisionItem) => r.type === "insert");

    expect(delItem?.author).toBe("张三");
    expect(delItem?.text).toBe("0");

    expect(insItem?.author).toBe("李四");
    expect(insItem?.text).toBe("1");
  });

  it("supports granular revision acceptance and rejection in the resolution stream", () => {
    const htmlWithRevisions =
      '<p>标准条款：<del class="wo-rev-del" data-rev-id="cmp-1" data-rev-type="delete" data-rev-author="张三">旧规定</del><ins class="wo-rev-ins" data-rev-id="cmp-2" data-rev-type="insert" data-rev-author="李四">新规范</ins>生效。</p>';

    // 1. 接受修订 cmp-2（新规范生效，cmp-1 删除尚未裁决）
    const acceptedIns = acceptRevision(htmlWithRevisions, "cmp-2");
    expect(acceptedIns).toContain("新规范");
    expect(acceptedIns).not.toContain('data-rev-id="cmp-2"');
    expect(acceptedIns).toContain('data-rev-id="cmp-1"');

    // 2. 拒绝修订 cmp-1（不删除旧规定，恢复旧规定）
    const rejectedDel = rejectRevision(htmlWithRevisions, "cmp-1");
    expect(rejectedDel).toContain("旧规定");
    expect(rejectedDel).not.toContain('data-rev-id="cmp-1"');

    // 3. 一键全部接受（保留全部 ins 内容，清除所有 del 标记及内容）
    const allAccepted = acceptAllRevisions(htmlWithRevisions);
    expect(allAccepted).toBe("<p>标准条款：新规范生效。</p>");

    // 4. 一键全部拒绝（保留全部 del 内容，清除所有 ins 标记及内容）
    const allRejected = rejectAllRevisions(htmlWithRevisions);
    expect(allRejected).toBe("<p>标准条款：旧规定生效。</p>");
  });

  it("exports revisions to OpenXML w:ins and w:del and imports them losslessly", async () => {
    const docHtml =
      '<p>系统提示：<del class="wo-rev-del" data-rev-author="审核员甲" data-rev-time="2026-11-20T10:00:00Z">废弃功能</del><ins class="wo-rev-ins" data-rev-author="审核员乙" data-rev-time="2026-11-20T10:05:00Z">新增特性</ins>。</p>';

    const docxBytes = exportWriterDocToDocxBytes(docHtml);
    expect(docxBytes.length).toBeGreaterThan(0);

    const imported = await importDocxBytesToWriterDoc(docxBytes);
    expect(imported.html).toContain("废弃功能");
    expect(imported.html).toContain("新增特性");
    expect(imported.html).toContain("审核员甲");
    expect(imported.html).toContain("审核员乙");

    const importedRevs = extractRevisionsFromHtml(imported.html);
    expect(importedRevs.length).toBe(2);
    expect(importedRevs.some((r: DocumentRevisionItem) => r.type === "delete" && r.author === "审核员甲")).toBe(true);
    expect(importedRevs.some((r: DocumentRevisionItem) => r.type === "insert" && r.author === "审核员乙")).toBe(true);
  });
});
