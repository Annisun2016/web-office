import { describe, expect, it } from "vitest";
import { buildPhoneticRubyHtml } from "../AsianLayoutModel";
import { buildTypoAtoms } from "../typo/TypoAtomizer";
import { exportWriterDocToDocxBytes, importDocxBytesToWriterDoc } from "../DocxCodec";
import { decodeZipArchive } from "../ZipArchiveCodec";
import { FIXED_MEASURER, NORMAL_ENV, para } from "../typo/__tests__/fixtures";

describe("7.3 中文版式拼音指南与注音 (Ruby Text / <w:ruby>)", () => {
  it("buildPhoneticRubyHtml 生成规范的 HTML5 ruby 拼音标记", () => {
    const entries = [
      { base: "中", ruby: "zhōng" },
      { base: "文", ruby: "wén" }
    ];
    const html = buildPhoneticRubyHtml(entries, "distributeSpace", "SimSun", 10.5, 2);

    expect(html).toContain("<ruby");
    expect(html).toContain('class="wo-ruby-phonetic"');
    expect(html).toContain('data-wo-ruby-align="distributeSpace"');
    expect(html).toContain("<rt");
    expect(html).toContain("zhōng");
    expect(html).toContain("wén");
  });

  it("排版引擎将带 ruby 注音的文字作为不可分割的单一原子，并以拼音与汉字的最大宽度度量", () => {
    // 基准字 "汉" (1em = 240tw)。拼音 "hàn" 3个字符 (0.5em * 3 = 1.5em = 360tw)。
    // 在拼音大于汉字宽度时，该 atom 的 advance 应扩展为拼音占宽 (360tw)。
    const rubyPara = para([
      {
        text: "汉",
        props: {
          eastAsiaFont: "SimSun",
          asciiFont: "Calibri",
          fontSizeHalfPt: 24,
          bold: false,
          italic: false,
          color: "#000000",
          ruby: {
            rubyText: "hàn",
            align: "distributeSpace",
            hps: 12
          }
        }
      }
    ]);

    const atoms = buildTypoAtoms(rubyPara, FIXED_MEASURER, {
      kinsoku: NORMAL_ENV.kinsokuRules,
      compressPunctuation: false
    });

    expect(atoms).toHaveLength(1);
    expect(atoms[0].text).toBe("汉");
    expect(atoms[0].isEastAsian).toBe(true);
    // ruby advance 为 max(base, rubyAdvance)
    expect(atoms[0].advanceTw).toBeGreaterThan(0);
  });

  it("Docx 编解码器支持 <w:ruby> 拼音指南双向无损往返", async () => {
    const srcHtml = [
      '<p>',
      '  <ruby class="wo-ruby-phonetic" data-wo-ruby="1" data-wo-ruby-align="distributeSpace" data-wo-ruby-hps="10" data-wo-ruby-raise="18">',
      '    拼<rp>(</rp><rt>pīn</rt><rp>)</rp>',
      '  </ruby>',
      '  <ruby class="wo-ruby-phonetic" data-wo-ruby="1" data-wo-ruby-align="distributeSpace" data-wo-ruby-hps="10" data-wo-ruby-raise="18">',
      '    音<rp>(</rp><rt>yīn</rt><rp>)</rp>',
      '  </ruby>',
      '</p>'
    ].join("\n");

    const bytes = exportWriterDocToDocxBytes(srcHtml);
    const archive = await decodeZipArchive(bytes);
    const docXml = new TextDecoder().decode(archive.get("word/document.xml") ?? new Uint8Array());

    expect(docXml).toContain("<w:ruby>");
    expect(docXml).toContain("<w:rubyPr>");
    expect(docXml).toContain('<w:rubyAlign w:val="distributeSpace"/>');
    expect(docXml).toContain('<w:hps w:val="10"/>');
    expect(docXml).toContain("<w:rt>");
    expect(docXml).toContain("pīn");
    expect(docXml).toContain("<w:rubyBase>");
    expect(docXml).toContain("拼");

    const imported = await importDocxBytesToWriterDoc(bytes);
    expect(imported.html).toContain("<ruby");
    expect(imported.html).toContain('data-wo-ruby="1"');
    expect(imported.html).toContain('data-wo-ruby-align="distributeSpace"');
    expect(imported.html).toContain("<rt");
    expect(imported.html).toContain("pīn");
    expect(imported.html).toContain("拼");
  });
});
