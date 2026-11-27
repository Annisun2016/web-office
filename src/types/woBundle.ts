export type WoComponentKind = "writer" | "et" | "wpp" | "pdf";

export interface UiSubmenuItem {
  id: string;
  label: string;
  iconUrl: string;
  shortcut: string;
}

export interface UiRibbonControl {
  id: string;
  xmlTag: string;
  nativeCmd: string;
  idMso: string;
  controlType: string;
  label: string;
  rawText: string;
  iconName: string;
  iconUrl: string;
  rbHotKey: string;
  shortcutHint: string;
  fontSizeList: string[];
  targetModule: string;
  subItems: UiSubmenuItem[];
}

export interface UiRibbonGroup {
  id: string;
  xmlTag: string;
  title: string;
  rawTitle: string;
  iconUrl: string;
  controls: UiRibbonControl[];
}

export interface UiRibbonTab {
  id: string;
  xmlTag: string;
  title: string;
  rawText: string;
  rbHotKey: string;
  delayloadPath: string;
  isContextual: boolean;
  contextColor: string;
  groups: UiRibbonGroup[];
}

export interface UiShortcutEntry {
  cmd: string;
  key: string;
}

export interface ComponentRibbonShell {
  component: string;
  sourceUi: string;
  quickAccessToolbar: UiSubmenuItem[];
  navigationPaneItems: UiSubmenuItem[];
  shortcuts: UiShortcutEntry[];
  ribbonTabs: UiRibbonTab[];
}

export interface ShellMenubarItem {
  id: string;
  xmlTag: string;
  label: string;
  rawText: string;
}

export interface ShellMenuGroup {
  id: string;
  label: string;
  items: ShellMenubarItem[];
}

export interface ShellTopShell {
  sourceUi: string;
  menus: ShellMenuGroup[];
}

export interface ShellBundle {
  topShell: ShellTopShell;
  paletteColors: Record<string, string>;
  components: {
    writer: ComponentRibbonShell;
    et: ComponentRibbonShell;
    wpp: ComponentRibbonShell;
    pdf: ComponentRibbonShell;
  };
}

export interface DocumentTabItem {
  tabId: string;
  title: string;
  kind: WoComponentKind;
  isModified: boolean;
}

