import { describe, it, expect } from "vitest";
import {
  WriterPhoneticPolyphoneEngine
} from "../WriterPhoneticPolyphoneEngine";

describe("WriterPhoneticPolyphoneEngine - 中文拼音词组多音字智能消歧与注音引擎", () => {
  it("在不同词组上下文中精准消歧“重”字的读音（zhòng vs chóng）", () => {
    const textZhong = "这项工作非常重要，责任重大";
    const segsZhong = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(textZhong);
    const zhong1 = segsZhong.find((s) => s.char === "重");
    expect(zhong1?.pinyin).toBe("zhòng");

    const textChong = "我们需要重新安排，避免重复";
    const segsChong = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(textChong);
    const chong1 = segsChong.find((s) => s.char === "重");
    expect(chong1?.pinyin).toBe("chóng");
  });

  it("在不同词组上下文中精准消歧“行”与“乐”的读音", () => {
    const textBank = "建设银行是金融行业的龙头";
    const segsBank = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(textBank);
    const hang = segsBank.find((s) => s.char === "行");
    expect(hang?.pinyin).toBe("háng");

    const textWalk = "他在街上慢慢行走";
    const segsWalk = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(textWalk);
    const xing = segsWalk.find((s) => s.char === "行");
    expect(xing?.pinyin).toBe("xíng");

    const textMusic = "音乐与乐曲能带来快乐";
    const segsMusic = WriterPhoneticPolyphoneEngine.disambiguatePolyphones(textMusic);
    expect(segsMusic[0].pinyin).toBe("yīn");
    expect(segsMusic[1].pinyin).toBe("yuè"); // 音乐 的 乐 -> yuè
    expect(segsMusic[segsMusic.length - 1].pinyin).toBe("lè"); // 快乐 的 乐 -> lè
  });

  it("generateRubyHtml 输出符合 HTML5 规范的 <ruby> 结构", () => {
    const html = WriterPhoneticPolyphoneEngine.generateRubyHtml("重要");
    expect(html).toContain("<ruby style=\"ruby-align:center;\">重<rp>(</rp><rt style=\"font-size:0.6em;color:#475569;\">zhòng</rt><rp>)</rp></ruby>");
    expect(html).toContain("yào");
  });

  it("generateOpenXmlRuby 输出符合 ECMA-376 规范的 <w:ruby> 结构", () => {
    const openXml = WriterPhoneticPolyphoneEngine.generateOpenXmlRuby("银行", { alignment: "distribute" });
    expect(openXml).toContain("<w:ruby>");
    expect(openXml).toContain("<w:rubyAlign w:val=\"distributeLetter\"/>");
    expect(openXml).toContain("<w:rt><w:r><w:t>háng</w:t></w:r></w:rt>");
    expect(openXml).toContain("<w:rubyBase><w:r><w:t>行</w:t></w:r></w:rubyBase>");
  });
});
