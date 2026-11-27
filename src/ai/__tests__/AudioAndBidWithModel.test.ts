import { describe, expect, it } from "vitest";
import { buildAudioNoteHtml, buildBidDraftHtml, parseAudioNoteResult, parseBidDocumentResult } from "../AudioAndBidWithModel";

describe("AudioAndBidWithModel", () => {
  it("解析语音听记 JSON 并转义 HTML", () => {
    const note = parseAudioNoteResult('{"transcript":"大家好<1>","summary":"项目启动会","todos":["确认排期"]}');
    expect(note.summary).toBe("项目启动会");
    expect(note.todos).toEqual(["确认排期"]);
    const html = buildAudioNoteHtml(note);
    expect(html).toContain("大家好&lt;1&gt;");
    expect(html).toContain("确认排期");
  });

  it("解析结构化标书草案 JSON 并校验必填章节", () => {
    const draft = parseBidDocumentResult(
      '```json\n{"title":"智慧园区投标方案","sections":[{"heading":"一、总体架构","paragraphs":["采用分层设计。"]}]}\n```'
    );
    expect(draft.title).toBe("智慧园区投标方案");
    expect(buildBidDraftHtml(draft)).toContain("<h2>一、总体架构</h2>");
    expect(() => parseBidDocumentResult('{"title":"空标书","sections":[]}')).toThrow(/标书/);
  });
});
