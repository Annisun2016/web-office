import { describe, expect, it } from "vitest";
import { exportHtmlToDocxBytes, importDocxBytesToHtml } from "../DocxCodec";
import { isEditActionBlockedByProtection, type DocProtectionSnapshot } from "../WriterDocProtectionPane";
import { synthesizeTextToWavBytes } from "../WriterDrawingAndObjectDialogs";
import { formatNoteSequenceMarker } from "../WriterFootnotesEngine";
import { computeWordCountMetrics } from "../WriterProofingAndTcscDialogs";
import { formatCaptionSeqNumber } from "../WriterReferencesDialogs";
import { decodeZipArchive } from "../ZipArchiveCodec";
import {
  DEFAULT_KINSOKU,
  NORMAL_DOTM_SECTION,
  NORMAL_DOTM_SETTINGS,
  NORMAL_PARAGRAPH_PROPS,
  NORMAL_RUN_PROPS,
  measureFootnotesReserveTw,
  paginateTypoFlow,
  type TypoFlowBlock,
  type TypoLayoutEnvironment,
  type TypoParagraph
} from "../typo";

function buildMockEnv(): TypoLayoutEnvironment {
  return {
    section: { ...NORMAL_DOTM_SECTION },
    settings: { ...NORMAL_DOTM_SETTINGS },
    kinsokuRules: DEFAULT_KINSOKU,
    measurer: {
      measureAdvanceTw: (text) => text.length * 140,
      measureExtentsTw: () => ({ ascentTw: 200, descentTw: 60 }),
      measureLayoutExtentsTw: () => ({ ascentTw: 200, descentTw: 60, isCjkFont: true })
    },
    columnWidthTw: NORMAL_DOTM_SECTION.pageWidthTw - NORMAL_DOTM_SECTION.marginLeftTw - NORMAL_DOTM_SECTION.marginRightTw
  };
}

describe("Writer Batch-2 R3 Footnote & Caption Numbering", () => {
  it("formats footnote/endnote markers across 5 numbering formats and custom mark", () => {
    expect(formatNoteSequenceMarker(1, "arabic")).toBe("[1]");
    expect(formatNoteSequenceMarker(3, "circled")).toBe("③");
    expect(formatNoteSequenceMarker(4, "romanLower")).toBe("iv");
    expect(formatNoteSequenceMarker(2, "alphaLower")).toBe("b");
    expect(formatNoteSequenceMarker(2, "symbol")).toBe("†");
    expect(formatNoteSequenceMarker(5, "arabic", "※")).toBe("※");
    expect(formatCaptionSeqNumber(2, "cjk", "1")).toBe("1-二");
  });
});

describe("Writer Batch-2 R3 Paginator Footnote Height Reservation", () => {
  it("assigns footnotes to the referencing page and reserves bottom height", () => {
    const env = buildMockEnv();
    const paraWithNote: TypoParagraph = {
      props: { ...NORMAL_PARAGRAPH_PROPS },
      markProps: { ...NORMAL_RUN_PROPS },
      runs: [
        { text: "第一页正文带脚注引用", props: { ...NORMAL_RUN_PROPS } },
        {
          text: "[1]",
          props: { ...NORMAL_RUN_PROPS, script: "superscript", footnoteEntry: { id: "1", marker: "[1]", text: "当页底部注释" } }
        }
      ]
    };
    const blocks: TypoFlowBlock[] = [
      { kind: "paragraph", paragraph: paraWithNote },
      { kind: "pageBreak" },
      { kind: "paragraph", paragraph: { props: { ...NORMAL_PARAGRAPH_PROPS }, markProps: { ...NORMAL_RUN_PROPS }, runs: [{ text: "第二页无脚注", props: { ...NORMAL_RUN_PROPS } }] } }
    ];
    const pages = paginateTypoFlow(blocks, env);
    expect(pages).toHaveLength(2);
    expect(pages[0]?.footnotes).toEqual([{ id: "1", marker: "[1]", text: "当页底部注释" }]);
    expect(pages[1]?.footnotes).toBeUndefined();
    expect(measureFootnotesReserveTw(2)).toBeGreaterThan(measureFootnotesReserveTw(1));
  });
});

describe("Writer Batch-2 R3 Docx Separate Footnotes & Endnotes Roundtrip", () => {
  it("writes word/footnotes.xml separately from word/endnotes.xml and roundtrips cleanly", async () => {
    const inputHtml = `<p>正文<sup id="wo-fn-ref-1" class="wo-footnote-sup" data-wo-footnote-ref="1" data-wo-footnote-text="独立页底脚注">[1]</sup>与<sup id="wo-en-ref-1" class="wo-endnote-sup" data-wo-endnote-ref="1" data-wo-endnote-text="独立文末尾注">[1]</sup></p>`;
    const bytes = exportHtmlToDocxBytes(inputHtml);
    const archive = await decodeZipArchive(bytes);
    expect(archive.has("word/footnotes.xml")).toBe(true);
    expect(archive.has("word/endnotes.xml")).toBe(true);
    const reimported = await importDocxBytesToHtml(bytes);
    expect(reimported).toContain('data-wo-footnote-ref="1"');
    expect(reimported).toContain("独立页底脚注");
    expect(reimported).toContain('data-wo-endnote-ref="1"');
    expect(reimported).toContain("独立文末尾注");
  });
});

describe("Writer Batch-2 R4 WordCount, Protection & WAV PCM Synthesis", () => {
  it("computes word count with/without notes and enforces protection rules", () => {
    const withNotes = computeWordCountMetrics("中文测试 hello world", "脚注补充说明", 3, true);
    const noNotes = computeWordCountMetrics("中文测试 hello world", "脚注补充说明", 3, false);
    expect(withNotes.pages).toBe(3);
    expect(noNotes.asianChars).toBe(4);
    expect(noNotes.nonAsianWords).toBe(2);
    expect(noNotes.words).toBe(6);
    expect(withNotes.asianChars).toBe(10);

    const roSnap: DocProtectionSnapshot = { isEnforced: true, isFormattingLimited: false, isEditingLimited: true, mode: "readOnly", hasPassword: false };
    const tcSnap: DocProtectionSnapshot = { ...roSnap, mode: "trackedChanges" };
    const fmSnap: DocProtectionSnapshot = { ...roSnap, mode: "fillingForms" };
    expect(isEditActionBlockedByProtection(roSnap, false)).toBe(true);
    expect(isEditActionBlockedByProtection(tcSnap, false)).toBe(false);
    expect(isEditActionBlockedByProtection(fmSnap, false)).toBe(true);
    expect(isEditActionBlockedByProtection(fmSnap, true)).toBe(false);
  });

  it("synthesizes valid RIFF WAVE 16-bit PCM bytes for speech export", () => {
    const wav = synthesizeTextToWavBytes("文档转语音测试", 1.25);
    const magicRiff = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
    const magicWave = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
    const magicData = String.fromCharCode(wav[36], wav[37], wav[38], wav[39]);
    expect(magicRiff).toBe("RIFF");
    expect(magicWave).toBe("WAVE");
    expect(magicData).toBe("data");
    expect(wav.byteLength).toBeGreaterThan(1600);
  });
});
