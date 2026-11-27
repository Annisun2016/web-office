import { describe, expect, it } from "vitest";
import { buildTocBlockHtml, parseTocEntries } from "../TableOfContentsWithModel";

describe("TableOfContentsWithModel", () => {
  it("解析多级目录 JSON 并渲染缩进列表", () => {
    const raw = '```json\n{"entries":[{"level":1,"title":"一、项目背景","paragraphIndex":0},{"level":2,"title":"1.1 范围<A>","paragraphIndex":2}]}\n```';
    const entries = parseTocEntries(raw, 5);
    expect(entries).toEqual([
      { level: 1, title: "一、项目背景", paragraphIndex: 0 },
      { level: 2, title: "1.1 范围<A>", paragraphIndex: 2 }
    ]);
    const html = buildTocBlockHtml(entries);
    expect(html).toContain("data-wo-toc=\"1\"");
    expect(html).toContain("padding-left:18px");
    expect(html).toContain("1.1 范围&lt;A&gt;");
  });

  it("拒绝越界段落编号与非法层级", () => {
    expect(() => parseTocEntries('{"entries":[{"level":4,"title":"越界级","paragraphIndex":0}]}', 3)).toThrow(/目录条目/);
    expect(() => parseTocEntries('{"entries":[{"level":1,"title":"越界段","paragraphIndex":3}]}', 3)).toThrow(/目录条目/);
    expect(() => parseTocEntries('{"entries":[]}', 3)).toThrow(/目录条目/);
  });
});
