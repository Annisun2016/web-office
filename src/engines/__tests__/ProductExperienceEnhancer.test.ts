import { describe, expect, it } from "vitest";
import {
  BUILTIN_OFFICE_TEMPLATES,
  normalizeChineseOfficialFormattingHtml,
  redactSensitiveTextInHtml
} from "../ProductExperienceEnhancer";
import { filterQuickCommands } from "../../components/OfficeCommandPalette";

describe("产品深度体验增强实证（模板中心/隐私脱敏/公文规整/命令面板）", () => {
  it("内置 6 套覆盖文字/表格/演示的高频专业办公模板", () => {
    expect(BUILTIN_OFFICE_TEMPLATES.length).toBe(6);
    expect(BUILTIN_OFFICE_TEMPLATES.some((t) => t.kind === "writer" && Boolean(t.writerHtml))).toBe(true);
    expect(BUILTIN_OFFICE_TEMPLATES.some((t) => t.kind === "et" && Boolean(t.etCells))).toBe(true);
    expect(BUILTIN_OFFICE_TEMPLATES.some((t) => t.kind === "wpp" && (t.wppSlides?.length ?? 0) >= 4)).toBe(true);
  });

  it("隐私敏感信息脱敏保留 HTML 标签属性并精确打码手机、身份证与邮箱", () => {
    const raw = `<p data-id="13812345678">联系手机 13812345678，身份证 11010119900101123X，邮箱 zhangsan@example.com</p>`;
    const res = redactSensitiveTextInHtml(raw);
    expect(res.phoneCount).toBe(1);
    expect(res.idCardCount).toBe(1);
    expect(res.emailCount).toBe(1);
    expect(res.totalRedacted).toBe(3);
    expect(res.html).toContain('data-id="13812345678"');
    expect(res.html).toContain("138****5678");
    expect(res.html).toContain("110101********123X");
    expect(res.html).toContain("zh***@example.com");
  });

  it("中文公文一键规范排版清理空行并注入首行缩进，命令面板可检索全部新命令", () => {
    const raw = `<p>   </p><p><br/></p><p>正文第一段</p><p style="text-align:center;">落款标题</p>`;
    const cleaned = normalizeChineseOfficialFormattingHtml(raw);
    expect(cleaned).not.toContain("<br/>");
    expect(cleaned).toContain('text-indent:2em;line-height:1.65;">正文第一段');
    expect(cleaned).toContain('<p style="text-align:center;">落款标题</p>');

    expect(filterQuickCommands("模板", "writer").some((c) => c.id === "templategallery")).toBe(true);
    expect(filterQuickCommands("脱敏", "writer").some((c) => c.id === "redactsensitive")).toBe(true);
    expect(filterQuickCommands("时光机", "writer").some((c) => c.id === "snapshottimeline")).toBe(true);
  });
});
