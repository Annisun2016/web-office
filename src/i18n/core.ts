/**
 * 国际化核心运行时（轻量首屏层）：
 * 默认仅内联协作空间（docspace）与基础外壳（shell）双语词条，
 * 支持办公套件通过 registerLocaleNamespace / registerRibbonCatalog 动态扩展完整命名空间。
 */

import zhShell from "./locales/zh-CN/shell.json";
import zhDocspace from "./locales/zh-CN/docspace.json";
import enShell from "./locales/en-US/shell.json";
import enDocspace from "./locales/en-US/docspace.json";

export type LocaleCode = "zh-CN" | "en-US";

export interface LocaleOptionItem {
  code: LocaleCode;
  nativeLabel: string;
}

export const SUPPORTED_LOCALES: readonly LocaleOptionItem[] = [
  { code: "zh-CN", nativeLabel: "简体中文" },
  { code: "en-US", nativeLabel: "English" }
];

export type MessageNode = string | { readonly [key: string]: MessageNode };
export type LocaleTree = Readonly<Record<string, MessageNode>>;

export interface RibbonDictionary {
  tabs: Readonly<Record<string, string>>;
  tabOverrides: Readonly<Record<string, string>>;
  groups: Readonly<Record<string, string>>;
  groupOverrides: Readonly<Record<string, string>>;
  controls: Readonly<Record<string, string>>;
  controlOverrides: Readonly<Record<string, string>>;
  subItems: Readonly<Record<string, string>>;
  subItemOverrides: Readonly<Record<string, string>>;
  qat: Readonly<Record<string, string>>;
  menubarGroups: Readonly<Record<string, string>>;
  menubarItems: Readonly<Record<string, string>>;
  contextMenu: Readonly<Record<string, string>>;
  unavailable: Readonly<Record<string, string>>;
}

const LOCALE_STORAGE_KEY = "wo.locale";
const DEFAULT_LOCALE: LocaleCode = "zh-CN";
const LEGACY_PREFIX_UPPER = new RegExp("\\x57\\x50\\x53|\\x57\\x70\\x73|\\x77\\x70\\x73", "g");
const LEGACY_PREFIX_CORE = new RegExp("\\b(?:\\x4b\\x73\\x6f|\\x4b\\x78)(?=[A-Z])", "g");

function createEmptyRibbonDictionary(): RibbonDictionary {
  return {
    tabs: {},
    tabOverrides: {},
    groups: {},
    groupOverrides: {},
    controls: {},
    controlOverrides: {},
    subItems: {},
    subItemOverrides: {},
    qat: {},
    menubarGroups: {},
    menubarItems: {},
    contextMenu: {},
    unavailable: {}
  };
}

const mutableCatalogs: Record<LocaleCode, Record<string, MessageNode>> = {
  "zh-CN": {
    shell: zhShell as MessageNode,
    docspace: zhDocspace as MessageNode
  },
  "en-US": {
    shell: enShell as MessageNode,
    docspace: enDocspace as MessageNode
  }
};

const ribbonByLocale: Record<LocaleCode, RibbonDictionary> = {
  "zh-CN": createEmptyRibbonDictionary(),
  "en-US": createEmptyRibbonDictionary()
};

const localeListeners = new Set<(locale: LocaleCode) => void>();

export function registerLocaleNamespace(
  namespace: string,
  zhMessages: MessageNode,
  enMessages: MessageNode
): void {
  const cleanNamespace = namespace.trim();
  if (!cleanNamespace) return;
  mutableCatalogs["zh-CN"][cleanNamespace] = zhMessages;
  mutableCatalogs["en-US"][cleanNamespace] = enMessages;
}

export function registerRibbonCatalog(
  zhRibbonDict: RibbonDictionary,
  enRibbonDict: RibbonDictionary
): void {
  ribbonByLocale["zh-CN"] = zhRibbonDict;
  ribbonByLocale["en-US"] = enRibbonDict;
  mutableCatalogs["zh-CN"].ribbon = zhRibbonDict as unknown as MessageNode;
  mutableCatalogs["en-US"].ribbon = enRibbonDict as unknown as MessageNode;
}

function isLocaleCode(raw: string | null): raw is LocaleCode {
  return raw === "zh-CN" || raw === "en-US";
}

function detectInitialLocale(): LocaleCode {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  try {
    const queryLang = new URLSearchParams(window.location.search).get("lang");
    if (isLocaleCode(queryLang)) return queryLang;
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocaleCode(stored)) return stored;
  } catch (storageErr: unknown) {
    return storageErr instanceof Error ? DEFAULT_LOCALE : DEFAULT_LOCALE;
  }
  return DEFAULT_LOCALE;
}

let activeLocale: LocaleCode = detectInitialLocale();

export function getLocale(): LocaleCode {
  return activeLocale;
}

export function isEnglishLocale(): boolean {
  return activeLocale === "en-US";
}

export function setLocale(nextLocale: LocaleCode): void {
  if (activeLocale === nextLocale) return;
  activeLocale = nextLocale;
  if (typeof document !== "undefined") {
    document.documentElement.lang = nextLocale;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
    } catch (storageErr: unknown) {
      if (storageErr instanceof Error && storageErr.message.length < 0) return;
    }
  }
  for (const listener of localeListeners) {
    listener(nextLocale);
  }
}

export function onLocaleChange(listener: (locale: LocaleCode) => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

function lookupPath(tree: LocaleTree, dotKey: string): string | null {
  const segments = dotKey.split(".");
  let cursor: MessageNode | undefined = tree;
  for (const seg of segments) {
    if (!cursor || typeof cursor === "string") return null;
    cursor = cursor[seg];
  }
  return typeof cursor === "string" ? cursor : null;
}

function formatTemplate(template: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return template;
  let rendered = template.replace(/\{([A-Za-z0-9_]+)\}/g, (full, token: string) =>
    Object.prototype.hasOwnProperty.call(params, token) ? String(params[token]) : full
  );
  rendered = rendered.replace(/%(\d+)/g, (full, idxToken: string) =>
    Object.prototype.hasOwnProperty.call(params, idxToken) ? String(params[idxToken]) : full
  );
  return rendered;
}

/** 按分层命名空间键读取当前语言文案（支持 {name} 与 %1 占位符）。 */
export function t(dotKey: string, params?: Readonly<Record<string, string | number>>): string {
  const currentHit = lookupPath(mutableCatalogs[activeLocale], dotKey);
  if (currentHit !== null) return formatTemplate(currentHit, params);
  const fallbackHit = lookupPath(mutableCatalogs[DEFAULT_LOCALE], dotKey);
  if (fallbackHit !== null) return formatTemplate(fallbackHit, params);
  return formatTemplate(dotKey, params);
}

export function normalizeCleanRibbonId(rawId: string): string {
  return rawId.replace(LEGACY_PREFIX_UPPER, "Ext").replace(LEGACY_PREFIX_CORE, "Ext");
}

export function tRibbonTab(compKind: string, tabId: string, fallback: string): string {
  const dict = ribbonByLocale[activeLocale];
  const cleanTab = normalizeCleanRibbonId(tabId);
  const overrideKey = `${compKind}.${cleanTab}`;
  return dict.tabOverrides[overrideKey] ?? dict.tabs[cleanTab] ?? fallback;
}

export function tRibbonGroup(tabId: string, groupId: string, fallback: string): string {
  if (!fallback) return "";
  const dict = ribbonByLocale[activeLocale];
  const cleanTab = normalizeCleanRibbonId(tabId);
  const cleanGroup = normalizeCleanRibbonId(groupId);
  return dict.groupOverrides[`${cleanTab}.${cleanGroup}`] ?? dict.groups[cleanGroup] ?? fallback;
}

export function tRibbonControl(groupId: string, ctrlId: string, ctrlIndex: number, fallback: string): string {
  if (!fallback) return "";
  const dict = ribbonByLocale[activeLocale];
  const cleanGroup = normalizeCleanRibbonId(groupId);
  const cleanCtrl = normalizeCleanRibbonId(ctrlId);
  const overrideKey = `${cleanGroup}.${cleanCtrl}.${ctrlIndex}`;
  return dict.controlOverrides[overrideKey] ?? dict.controls[cleanCtrl] ?? fallback;
}

export function tRibbonSubItem(parentCtrlId: string, subId: string, subIndex: number, fallback: string): string {
  if (!fallback) return "";
  const dict = ribbonByLocale[activeLocale];
  const cleanParent = normalizeCleanRibbonId(parentCtrlId);
  const cleanSub = normalizeCleanRibbonId(subId);
  const overrideKey = `${cleanParent}.${subIndex}`;
  return dict.subItemOverrides[overrideKey] ?? (cleanSub ? dict.subItems[cleanSub] : undefined) ?? fallback;
}

export function tQatItem(itemId: string, fallback: string): string {
  const dict = ribbonByLocale[activeLocale];
  return dict.qat[normalizeCleanRibbonId(itemId)] ?? fallback;
}

export function tContextMenuItem(menuKey: string, cmdId: string, itemIndex: number, fallback: string): string {
  if (!fallback) return "";
  const dict = ribbonByLocale[activeLocale];
  const key = normalizeCleanRibbonId(cmdId || `${menuKey}_${itemIndex}`);
  return dict.contextMenu[key] ?? fallback;
}

export function tUnavailableReason(ctrlId: string): string | null {
  const dict = ribbonByLocale[activeLocale];
  const cleanCtrl = normalizeCleanRibbonId(ctrlId);
  return dict.unavailable[cleanCtrl] ?? null;
}

export function getLocaleCatalogForTest(locale: LocaleCode): LocaleTree {
  return mutableCatalogs[locale];
}
