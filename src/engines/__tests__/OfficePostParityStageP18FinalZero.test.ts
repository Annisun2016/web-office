import { describe, expect, it } from "vitest";
import type { ShellBundle, UiRibbonControl, UiSubmenuItem } from "../../types/woBundle";
import {
  filterOfflineQatItems,
  isTouchUiModeEnabled,
  syncTouchUiModeClass,
  toggleTouchUiMode
} from "../../components/ShellHeader";
import { getMergedSubmenuItems } from "../../components/RibbonPopupMenu";
import { isModelBackedControlId, isModelBackedSubItemId } from "../../ai/ModelBackedControls";
import { isExcludedHardwareOrPluginId } from "../WriterCommandStatus";

interface MinimalFsModule {
  existsSync: (filePath: string) => boolean;
  readFileSync: (filePath: string, encoding: string) => string;
}

class SimpleClassList {
  private readonly set = new Set<string>();
  contains(token: string): boolean {
    return this.set.has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : force;
    if (next) this.set.add(token);
    else this.set.delete(token);
    return next;
  }
}

function installMinimalStorageAndDoc(): { classList: SimpleClassList } {
  const store = new Map<string, string>();
  const classList = new SimpleClassList();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string): string | null => store.get(key) ?? null,
      setItem: (key: string, val: string): void => {
        store.set(key, String(val));
      },
      removeItem: (key: string): void => {
        store.delete(key);
      }
    }
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      documentElement: { classList },
      getElementById: (): null => null
    }
  });
  return { classList };
}

async function loadShellBundle(): Promise<ShellBundle> {
  const fsSpecifier = "node:fs";
  const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as unknown as MinimalFsModule;
  const bundlePath = fsMod.existsSync("dist/shell_bundle.json")
    ? "dist/shell_bundle.json"
    : "public/shell_bundle.json";
  const rawJson = fsMod.readFileSync(bundlePath, "utf8");
  return JSON.parse(rawJson) as ShellBundle;
}

function collectVisibleControls(bundle: ShellBundle): Array<{ kind: string; ctrl: UiRibbonControl }> {
  const out: Array<{ kind: string; ctrl: UiRibbonControl }> = [];
  const kinds = ["writer", "et", "wpp", "pdf"] as const;
  for (const kind of kinds) {
    const comp = bundle.components[kind];
    for (const tab of comp.ribbonTabs ?? []) {
      for (const grp of tab.groups ?? []) {
        for (const ctrl of grp.controls ?? []) {
          if (ctrl.controlType !== "separator" && !isExcludedHardwareOrPluginId(ctrl.id)) {
            out.push({ kind, ctrl });
          }
        }
      }
    }
  }
  return out;
}

describe("Stage P18-A: QAT TouchUiMode 与离线快捷项过滤验收", () => {
  it("toggleTouchUiMode 在 localStorage 与 html.wo-touch-ui-mode 之间确定性双向同步", () => {
    const { classList } = installMinimalStorageAndDoc();
    expect(isTouchUiModeEnabled()).toBe(false);
    expect(syncTouchUiModeClass()).toBe(false);
    expect(classList.contains("wo-touch-ui-mode")).toBe(false);

    expect(toggleTouchUiMode()).toBe(true);
    expect(isTouchUiModeEnabled()).toBe(true);
    expect(classList.contains("wo-touch-ui-mode")).toBe(true);

    expect(toggleTouchUiMode()).toBe(false);
    expect(isTouchUiModeEnabled()).toBe(false);
    expect(classList.contains("wo-touch-ui-mode")).toBe(false);
  });

  it("filterOfflineQatItems 保留本地快捷操作并过滤外部 app_ 批量打印与 VIP 插件入口", () => {
    const sampleQat: UiSubmenuItem[] = [
      { id: "SaveFile", label: "保存", iconUrl: "", shortcut: "Ctrl+S" },
      { id: "TouchUiMode", label: "触摸模式", iconUrl: "", shortcut: "" },
      { id: "app_batchprint_quickmenu", label: "批量打印", iconUrl: "", shortcut: "" },
      { id: "MoreVipAction", label: "会员专享", iconUrl: "", shortcut: "" }
    ];
    const filtered = filterOfflineQatItems(sampleQat);
    expect(filtered.map((it) => it.id)).toEqual(["SaveFile", "TouchUiMode"]);
  });
});

describe("Stage P18-B: 全组件外壳 QAT 与二级下拉子菜单零 VIP/云端残留验收", () => {
  it("四大组件全部快捷访问工具栏经 filterOfflineQatItems 过滤后零外部插件残留", async () => {
    const bundle = await loadShellBundle();
    const kinds = ["writer", "et", "wpp", "pdf"] as const;
    for (const kind of kinds) {
      const visibleQat = filterOfflineQatItems(bundle.components[kind].quickAccessToolbar ?? []);
      for (const qatItem of visibleQat) {
        expect(qatItem.id.toLowerCase().startsWith("app_")).toBe(false);
        expect(qatItem.id.toLowerCase().includes("vip")).toBe(false);
      }
    }
  });

  it("四大组件全部下拉子菜单经 getMergedSubmenuItems 过滤后零会员/VIP/稻壳/协作残留", async () => {
    installMinimalStorageAndDoc();
    const bundle = await loadShellBundle();
    const leaks: string[] = [];
    for (const { kind, ctrl } of collectVisibleControls(bundle)) {
      if (isModelBackedControlId(ctrl.id)) continue;
      for (const sub of getMergedSubmenuItems(ctrl)) {
        const sid = sub.id || "";
        const slabel = sub.label || "";
        if (isModelBackedSubItemId(sid) || sid.toLowerCase() === "aispeaker") continue;
        if (/vip/i.test(sid) || /会员|去水印|稻壳|云文档|云签名|processon|素材中心|资源夹|他人一起/i.test(slabel)) {
          leaks.push(`${kind}:${ctrl.id}->${sid}(${slabel})`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });
});
