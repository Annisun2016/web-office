import { afterEach, describe, expect, it } from "vitest";
import {
  getLocale,
  getLocaleCatalogForTest,
  onLocaleChange,
  setLocale,
  t,
  tRibbonControl,
  tRibbonTab,
  type LocaleCode
} from "../index";

type TreeRecord = Readonly<Record<string, unknown>>;

function collectLeafEntries(node: unknown, prefix = ""): Map<string, string> {
  const result = new Map<string, string>();
  if (typeof node === "string") {
    result.set(prefix, node);
    return result;
  }
  if (node && typeof node === "object") {
    for (const [key, child] of Object.entries(node as TreeRecord)) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      for (const [leafKey, leafVal] of collectLeafEntries(child, nextPrefix)) {
        result.set(leafKey, leafVal);
      }
    }
  }
  return result;
}

describe("i18n engine & locale catalogs", () => {
  afterEach(() => {
    setLocale("zh-CN");
  });

  it("zh-CN 与 en-US 全命名空间键集合 100% 对称，且 en-US 无中文字符残留", () => {
    const zhLeaves = collectLeafEntries(getLocaleCatalogForTest("zh-CN"));
    const enLeaves = collectLeafEntries(getLocaleCatalogForTest("en-US"));

    const zhKeys = Array.from(zhLeaves.keys()).sort();
    const enKeys = Array.from(enLeaves.keys()).sort();
    expect(enKeys).toEqual(zhKeys);
    expect(zhKeys.length).toBeGreaterThan(3000);

    const cjkInEn: string[] = [];
    for (const [key, val] of enLeaves) {
      if (/[\u4e00-\u9fff]/.test(val)) {
        cjkInEn.push(`${key} => ${val}`);
      }
    }
    expect(cjkInEn).toEqual([]);
  });

  it("支持 {name} 与 %1 占位符插值，以及运行时切换语言通知", () => {
    const observed: LocaleCode[] = [];
    const unsubscribe = onLocaleChange((next) => observed.push(next));

    expect(getLocale()).toBe("zh-CN");
    expect(tRibbonTab("writer", "CT_Home", "开始")).toBe("开始");
    expect(t("shell.combo.rangeError", { min: 1, max: 1638 })).toBe("输入的值应该介于 1 和 1638 之间。");

    setLocale("en-US");
    expect(getLocale()).toBe("en-US");
    expect(tRibbonTab("writer", "CT_Home", "开始")).toBe("Home");
    expect(tRibbonControl("RB_Compare", "CompareMenu", 0, "比较")).toBe("Compare");
    expect(t("shell.combo.rangeError", { min: 1, max: 1638 })).toBe("The number must be between 1 and 1638.");

    unsubscribe();
    expect(observed).toEqual(["en-US"]);
  });
});
