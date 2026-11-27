import { getLocale, t } from "../i18n/core";
import type { FileEntry, RoomType, WorkspaceSectionId } from "./types";

let activePortalTimezone = "Asia/Shanghai";

function resolveSystemFolderLabel(key: string, zhFallback: string, enFallback: string): string {
  const translated = t(key);
  if (translated !== key) return translated;
  return getLocale() === "en-US" ? enFallback : zhFallback;
}

export function formatFolderDisplayTitle(folder: { title: string; folderType?: string }): string {
  const rawTitle = folder.title ?? "";
  const folderType = folder.folderType ?? "";
  if ((folderType === "user_root" || folderType === "my_documents") && rawTitle === "My Documents") {
    return resolveSystemFolderLabel("docspace.sections.my", "我的文档", "My Documents");
  }
  if (folderType === "ai_knowledge" && rawTitle === "Knowledge") {
    return resolveSystemFolderLabel("docspace.r8.folderKnowledge", "知识库", "Knowledge");
  }
  if (folderType === "ai_chat_outputs" && rawTitle === "ChatOutputs") {
    return resolveSystemFolderLabel("docspace.r8.folderChatOutputs", "对话沉淀", "Chat Outputs");
  }
  if (folderType === "in_process_form_folder" && rawTitle === "InProcess") {
    return resolveSystemFolderLabel("docspace.r8.folderFormsInProgress", "填写中", "In Progress");
  }
  if (folderType === "form_done_folder" && rawTitle === "Done") {
    return resolveSystemFolderLabel("docspace.r8.folderFormsCompleted", "已完成", "Completed");
  }
  return rawTitle;
}

export function setUiPortalTimezone(timezoneName?: string): void {
  const cleanTz = (timezoneName ?? "").trim();
  if (cleanTz) {
    activePortalTimezone = cleanTz;
  }
}

const SECTION_SVG_PATHS: Readonly<Record<WorkspaceSectionId, string>> = {
  overview: "M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5h-4v5.5H5.5A1.5 1.5 0 0 1 4 19v-8.5z",
  my: "M3.5 6.5A2 2 0 0 1 5.5 4.5h3.8l1.8 2h7.4a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11z",
  share: "M15.5 7.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM6 18.5c0-2.8 2.9-4.5 6.5-4.5s6.5 1.7 6.5 4.5",
  recent: "M12 4.5a7.5 7.5 0 1 0 7.5 7.5A7.5 7.5 0 0 0 12 4.5zm0 3.5v4.2l2.8 1.7",
  favorites: "M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.3 7.2 18.9l.9-5.4-3.9-3.8 5.4-.8z",
  templates: "M6 3.5h8.5L19 8v11.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1zm8 1V8h3.5",
  defaulttemplates: "M4.5 4.5h6.5v6.5H4.5zm8.5 0h6.5v6.5H13zM4.5 13h6.5v6.5H4.5zm8.5 0h6.5v6.5H13z",
  trash: "M5.5 7h13m-8.5 0V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2m2.5 0v11.5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 18.5V7",
  rooms: "M4.5 6A1.5 1.5 0 0 1 6 4.5h12A1.5 1.5 0 0 1 19.5 6v12a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V6zm0 4.5h15M9.5 4.5v15",
  archive: "M4 5h16v3.5H4zm1.5 3.5h13V19a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V8.5zm4.5 4h4",
  forms: "M8.5 4.5H6.5A1.5 1.5 0 0 0 5 6v12.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5h-2M9 12.5l2 2 4-4",
  aiagents: "M12 3.5l2 4.8 4.8 2-4.8 2-2 4.8-2-4.8-4.8-2 4.8-2 2-4.8z",
  accounts: "M12 11.5a3.8 3.8 0 1 0 0-7.6 3.8 3.8 0 0 0 0 7.6zm-6.5 8a6.5 6.5 0 0 1 13 0",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7-3a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.3.9a7 7 0 0 0-1.7-1l-.4-2.5h-4l-.4 2.5a7 7 0 0 0-1.7 1l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7 7 0 0 0 1.7-1l2.3.9 2-3.4-2-1.5c.1-.3.1-.7.1-1z",
  devtools: "M8.5 8.5L4.5 12l4 3.5m7-7l4 3.5-4 3.5M13.5 6.5l-3 11",
  profile: "M12 11.5a3.8 3.8 0 1 0 0-7.6 3.8 3.8 0 0 0 0 7.6zm-6.5 8a6.5 6.5 0 0 1 13 0"
};

const ROOM_PALETTE: Readonly<Record<RoomType, { bg: string; border: string; fg: string; path: string }>> = {
  editing_room: {
    bg: "#ECF4F6",
    border: "#CBE0E6",
    fg: "#164E63",
    path: "M12 20h8M16.2 4.2a2 2 0 0 1 2.8 2.8L7.5 18.5l-3.8 1 1-3.8L16.2 4.2z"
  },
  custom_room: {
    bg: "#F1F4F7",
    border: "#D8DFE6",
    fg: "#334155",
    path: "M4 20v-6m0-4V4m8 16v-8m0-4V4m8 16v-4m0-4V4M1.5 14h5m3-6h5m3 8h5"
  },
  public_room: {
    bg: "#ECF6F2",
    border: "#CBE4DA",
    fg: "#166534",
    path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3.5 12h17M12 3a13.5 13.5 0 0 1 3.6 9A13.5 13.5 0 0 1 12 21a13.5 13.5 0 0 1-3.6-9A13.5 13.5 0 0 1 12 3z"
  },
  virtual_data_room: {
    bg: "#FBF5EB",
    border: "#EBDCBE",
    fg: "#9A5B13",
    path: "M12 21s7-3.6 7-9V5.5L12 3 5 5.5V12c0 5.4 7 9 7 9zm-2-9l1.6 1.6 3.4-3.4"
  },
  filling_forms_room: {
    bg: "#F7F1F3",
    border: "#E5D4DA",
    fg: "#88294B",
    path: "M8.5 4.5H6.5A1.5 1.5 0 0 0 5 6v12.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5h-2M9 12.5l2 2 4-4"
  },
  ai_room: {
    bg: "#EEF3F6",
    border: "#CFDCE3",
    fg: "#1D4E68",
    path: "M12 3.5l2.1 5 5 2.1-5 2.1-2.1 5-2.1-5-5-2.1 5-2.1 2.1-5z"
  }
};

const FILE_PALETTE: Readonly<Record<FileEntry["componentKind"], { tint: string; stroke: string; ink: string; label: string }>> = {
  writer: { tint: "#EEF4F8", stroke: "#B8D0DF", ink: "#184E77", label: "W" },
  et: { tint: "#EDF6F1", stroke: "#B7DBC7", ink: "#1B653E", label: "X" },
  wpp: { tint: "#FDF3EC", stroke: "#EBCAB3", ink: "#9C4221", label: "P" },
  pdf: { tint: "#FCEFEF", stroke: "#E8C0C0", ink: "#991B1B", label: "PDF" },
  binary: { tint: "#F2F4F7", stroke: "#D0D7DE", ink: "#475467", label: "BIN" }
};

interface FileVisualPaletteItem {
  tint: string;
  stroke: string;
  ink: string;
  label: string;
}

const EXT_VISUAL_PALETTE: Readonly<Record<string, FileVisualPaletteItem>> = {
  png: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  jpg: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  jpeg: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  gif: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  webp: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  svg: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  bmp: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  ico: { tint: "#EFF8FF", stroke: "#B2DDFF", ink: "#175CD3", label: "IMG" },
  mp4: { tint: "#F4F3FF", stroke: "#D9D6FE", ink: "#5925DC", label: "VID" },
  webm: { tint: "#F4F3FF", stroke: "#D9D6FE", ink: "#5925DC", label: "VID" },
  mp3: { tint: "#FDF2FA", stroke: "#FCCEEE", ink: "#C11574", label: "AUD" },
  wav: { tint: "#FDF2FA", stroke: "#FCCEEE", ink: "#C11574", label: "AUD" },
  ogg: { tint: "#FDF2FA", stroke: "#FCCEEE", ink: "#C11574", label: "AUD" },
  m4a: { tint: "#FDF2FA", stroke: "#FCCEEE", ink: "#C11574", label: "AUD" },
  md: { tint: "#EEF4FF", stroke: "#C7D7FE", ink: "#3538CD", label: "MD" },
  markdown: { tint: "#EEF4FF", stroke: "#C7D7FE", ink: "#3538CD", label: "MD" },
  txt: { tint: "#F8FAFC", stroke: "#CBD5E1", ink: "#334155", label: "TXT" },
  log: { tint: "#F8FAFC", stroke: "#CBD5E1", ink: "#334155", label: "TXT" },
  ini: { tint: "#F8FAFC", stroke: "#CBD5E1", ink: "#334155", label: "TXT" },
  conf: { tint: "#F8FAFC", stroke: "#CBD5E1", ink: "#334155", label: "TXT" },
  json: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  xml: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  yaml: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  yml: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  sql: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  sh: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  py: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  go: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  ts: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  tsx: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  js: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  jsx: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  css: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  html: { tint: "#ECFDF3", stroke: "#ABEFC6", ink: "#067647", label: "CODE" },
  zip: { tint: "#FFFAEB", stroke: "#FEDF89", ink: "#B54708", label: "ZIP" },
  tar: { tint: "#FFFAEB", stroke: "#FEDF89", ink: "#B54708", label: "ZIP" },
  gz: { tint: "#FFFAEB", stroke: "#FEDF89", ink: "#B54708", label: "ZIP" },
  "7z": { tint: "#FFFAEB", stroke: "#FEDF89", ink: "#B54708", label: "ZIP" },
  rar: { tint: "#FFFAEB", stroke: "#FEDF89", ink: "#B54708", label: "ZIP" },
  csv: { tint: "#EDF6F1", stroke: "#B7DBC7", ink: "#1B653E", label: "CSV" }
};

function extractCleanBadgeExt(fileNameOrExt: string): string {
  const clean = fileNameOrExt.trim();
  if (!clean) return "";
  if (!clean.includes(".")) return clean.toLowerCase();
  const dotIdx = clean.lastIndexOf(".");
  return dotIdx >= 0 ? clean.slice(dotIdx + 1).toLowerCase() : "";
}

export function createSectionSvgIcon(section: WorkspaceSectionId): SVGSVGElement {
  return buildStrokeSvg(SECTION_SVG_PATHS[section], 16);
}

export type GlyphIconKind =
  | "plus"
  | "upload"
  | "folder"
  | "search"
  | "close"
  | "grid"
  | "list"
  | "chevronRight"
  | "chevronDown"
  | "arrowLeft"
  | "sidebarToggle"
  | "moreVertical"
  | "moreHorizontal"
  | "share"
  | "download"
  | "copy"
  | "move"
  | "rename"
  | "star"
  | "lock"
  | "history"
  | "info"
  | "trash"
  | "restore"
  | "pin"
  | "archive"
  | "keyboard"
  | "logout"
  | "edit"
  | "eye"
  | "check";

const GLYPH_SVG_PATHS: Readonly<Record<GlyphIconKind, string>> = {
  plus: "M12 5v14M5 12h14",
  upload: "M12 16V4m0 0L8 8m4-4l4 4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2",
  folder: "M3.5 6.5A2 2 0 0 1 5.5 4.5h3.8l1.8 2h7.4a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm9 2l-4.35-4.35",
  close: "M6 6l12 12M18 6L6 18",
  grid: "M4 4h6.5v6.5H4zm9.5 0H20v6.5h-6.5zM4 13.5h6.5V20H4zm9.5 0H20V20h-6.5z",
  list: "M4 6h16M4 12h16M4 18h16",
  chevronRight: "M9 6l6 6-6 6",
  chevronDown: "M6 9l6 6 6-6",
  arrowLeft: "M19 12H5m0 0l6-6m-6 6l6 6",
  sidebarToggle: "M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13zM9.5 4v16",
  moreVertical: "M12 6.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm0 6.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm0 6.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2z",
  moreHorizontal: "M6.5 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0zm6.5 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0zm6.5 0a1 1 0 1 1-2 0 1 1 0 0 1 2 0z",
  share: "M15 8a3 3 0 1 0-2.8-4M9 12a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm6 6a3 3 0 1 0 0-6m-6.3-1.2l5.6-3.1m-5.6 5.5l5.6 3.1",
  download: "M12 4v12m0 0l-4-4m4 4l4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2",
  copy: "M8 8h11v11H8zM5 16H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v1",
  move: "M5 12h14m0 0l-5-5m5 5l-5 5",
  rename: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z",
  star: "M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.3 7.2 18.9l.9-5.4-3.9-3.8 5.4-.8z",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5v-7A1.5 1.5 0 0 1 5.5 11z",
  history: "M4 12a8 8 0 1 0 2.3-5.7L4 8.5m0-4.5v4.5h4.5M12 7.5V12l3 2",
  info: "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zm0-11h.01M12 12v4",
  trash: "M5.5 7h13m-8.5 0V5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2m2.5 0v11.5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 18.5V7",
  restore: "M4 12a8 8 0 1 1 2.3 5.7M4 16v-4h4",
  pin: "M12 17v5M8 4h8l-1.5 6 2.5 3H7l2.5-3L8 4z",
  archive: "M4 5h16v3.5H4zm1.5 3.5h13V19a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V8.5zm4.5 4h4",
  keyboard: "M3 7.5A1.5 1.5 0 0 1 4.5 6h15A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5v-9zM7 10h.01M10 10h.01M13 10h.01M16 10h.01M8 14h8",
  logout: "M15 17l5-5-5-5M20 12H9M12 19H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h7",
  edit: "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z",
  eye: "M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zm9.5 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  check: "M5 12.5l4.5 4.5L19 7.5"
};

const strokeSvgTemplateCache = new Map<string, SVGSVGElement>();
const folderBadgeTemplateCache = new Map<string, HTMLElement>();
const fileBadgeTemplateCache = new Map<string, HTMLElement>();
let cachedEmptyStateTemplate: HTMLElement | null = null;

export function createActionSvgIcon(kind: GlyphIconKind, sizePx = 15): SVGSVGElement {
  return buildStrokeSvg(GLYPH_SVG_PATHS[kind], sizePx);
}

function tryCloneCachedElement<T extends Element>(cache: Map<string, T>, key: string): T | null {
  const cached = cache.get(key);
  if (!cached || typeof cached.cloneNode !== "function") return null;
  if (typeof document !== "undefined" && cached.ownerDocument && cached.ownerDocument !== document) {
    return typeof document.importNode === "function" ? document.importNode(cached, true) : null;
  }
  return cached.cloneNode(true) as T;
}

function storeAndCloneElement<T extends Element>(cache: Map<string, T>, key: string, built: T): T {
  if (typeof built.cloneNode !== "function") return built;
  cache.set(key, built);
  return built.cloneNode(true) as T;
}

export function createFolderVisualBadge(folderType: string, size: "sm" | "lg" = "sm"): HTMLElement {
  const isRoom = folderType.endsWith("_room");
  const cacheKey = isRoom && folderType in ROOM_PALETTE ? `room:${folderType}:${size}` : `regular:${size}`;
  const cloned = tryCloneCachedElement(folderBadgeTemplateCache, cacheKey);
  if (cloned) return cloned;

  const box = document.createElement("span");
  box.className = `ds-item-icon${size === "lg" ? " is-lg" : ""}`;
  if (isRoom && folderType in ROOM_PALETTE) {
    const rType = folderType as RoomType;
    const pal = ROOM_PALETTE[rType];
    box.classList.add("ds-room-type-badge");
    box.dataset.roomType = rType;
    box.style.background = `var(--ds-room-bg, ${pal.bg})`;
    box.style.border = `1px solid var(--ds-room-border, ${pal.border})`;
    box.style.color = `var(--ds-room-fg, ${pal.fg})`;
    box.appendChild(buildStrokeSvg(pal.path, size === "lg" ? 22 : 15));
    return storeAndCloneElement(folderBadgeTemplateCache, cacheKey, box);
  }
  const px = size === "lg" ? 42 : 26;
  box.dataset.folderVisual = "regular";
  box.innerHTML =
    `<svg viewBox="0 0 32 32" width="${px}" height="${px}" fill="none">` +
    `<path d="M4 8.5A2 2 0 0 1 6 6.5h6.2a1.8 1.8 0 0 1 1.35.6l1.65 1.9H26a2 2 0 0 1 2 2v13.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-16z" fill="var(--ds-folder-fill, #F5EFE4)" stroke="var(--ds-folder-stroke, #C6A972)" stroke-width="1.4"/>` +
    `<path d="M4 12.2h24" stroke="var(--ds-folder-divider, #D5BC8E)" stroke-width="1.2"/>` +
    `</svg>`;
  return storeAndCloneElement(folderBadgeTemplateCache, cacheKey, box);
}

export function createFileVisualBadge(
  kind: FileEntry["componentKind"],
  size: "sm" | "lg" = "sm",
  fileNameOrExt = ""
): HTMLElement {
  const cleanExt = extractCleanBadgeExt(fileNameOrExt);
  const extPalette = cleanExt ? EXT_VISUAL_PALETTE[cleanExt] : undefined;
  const pal = extPalette ?? FILE_PALETTE[kind] ?? FILE_PALETTE.writer;
  const fileKindKey = extPalette ? extPalette.label.toLowerCase() : kind;
  const cacheKey = `${fileKindKey}:${size}:${pal.label}`;
  const cloned = tryCloneCachedElement(fileBadgeTemplateCache, cacheKey);
  if (cloned) return cloned;

  const box = document.createElement("span");
  box.className = `ds-item-icon${size === "lg" ? " is-lg" : ""}`;
  box.dataset.fileKind = fileKindKey;
  const px = size === "lg" ? 42 : 26;
  const fontSize = pal.label.length > 3 ? 6.2 : pal.label.length > 1 ? 7.2 : 10.5;
  box.innerHTML =
    `<svg viewBox="0 0 32 32" width="${px}" height="${px}" fill="none">` +
    `<path d="M6.5 5A2 2 0 0 1 8.5 3h10.7L25.5 9.3V27a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V5z" fill="var(--ds-file-tint, ${pal.tint})" stroke="var(--ds-file-stroke, ${pal.stroke})" stroke-width="1.4"/>` +
    `<path d="M19 3v4.5a2 2 0 0 0 2 2h4.5" stroke="var(--ds-file-stroke, ${pal.stroke})" stroke-width="1.3" stroke-linejoin="round"/>` +
    `<text x="16" y="21.8" text-anchor="middle" fill="var(--ds-file-ink, ${pal.ink})" font-size="${fontSize}" font-weight="700" font-family="IBM Plex Sans, system-ui, sans-serif">${pal.label}</text>` +
    `</svg>`;
  return storeAndCloneElement(fileBadgeTemplateCache, cacheKey, box);
}

export function createRoomCardIcon(roomType: RoomType): HTMLElement {
  const pal = ROOM_PALETTE[roomType];
  const badge = document.createElement("div");
  badge.className = "ds-room-card-icon ds-room-type-badge";
  badge.dataset.roomType = roomType;
  badge.style.background = `var(--ds-room-bg, ${pal.bg})`;
  badge.style.border = `1px solid var(--ds-room-border, ${pal.border})`;
  badge.style.color = `var(--ds-room-fg, ${pal.fg})`;
  badge.appendChild(buildStrokeSvg(pal.path, 18));
  return badge;
}

export function createEmptyStateGraphic(): HTMLElement {
  if (cachedEmptyStateTemplate && typeof cachedEmptyStateTemplate.cloneNode === "function") {
    if (!cachedEmptyStateTemplate.ownerDocument || cachedEmptyStateTemplate.ownerDocument === document) {
      return cachedEmptyStateTemplate.cloneNode(true) as HTMLElement;
    }
  }
  const wrap = document.createElement("div");
  wrap.className = "ds-empty-art";
  wrap.innerHTML =
    `<svg viewBox="0 0 112 84" width="96" height="72" fill="none">` +
    `<rect x="20" y="18" width="72" height="52" rx="6" fill="var(--ds-linen)" stroke="var(--ds-rule-strong)" stroke-width="1.25"/>` +
    `<rect x="28" y="10" width="56" height="52" rx="6" fill="var(--ds-paper)" stroke="var(--ds-rule-strong)" stroke-width="1.25"/>` +
    `<line x1="38" y1="26" x2="72" y2="26" stroke="var(--ds-rule-strong)" stroke-width="2" stroke-linecap="round"/>` +
    `<line x1="38" y1="35" x2="60" y2="35" stroke="var(--ds-rule)" stroke-width="2" stroke-linecap="round"/>` +
    `<line x1="38" y1="44" x2="54" y2="44" stroke="var(--ds-rule)" stroke-width="2" stroke-linecap="round"/>` +
    `<circle cx="78" cy="56" r="11" fill="var(--ds-accent-soft)" stroke="var(--ds-accent-border)" stroke-width="1.25"/>` +
    `<path d="M78 51.5v9M73.5 56h9" stroke="var(--ds-accent)" stroke-width="1.5" stroke-linecap="round"/>` +
    `</svg>`;
  if (typeof wrap.cloneNode === "function") {
    cachedEmptyStateTemplate = wrap;
    return wrap.cloneNode(true) as HTMLElement;
  }
  return wrap;
}

export function formatShortRelativeTime(isoString: string, timezoneOverride?: string): string {
  if (!isoString) return "";
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return "";
  const isEn = getLocale() === "en-US";
  const diffSec = Math.floor((Date.now() - dt.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 60) {
    return isEn ? "Just now" : "刚刚";
  }
  if (diffSec >= 60 && diffSec < 3600) {
    const mins = Math.max(1, Math.floor(diffSec / 60));
    return isEn ? `${mins}m ago` : `${mins} 分钟前`;
  }
  const resolvedTz = (timezoneOverride ?? "").trim() || activePortalTimezone || "Asia/Shanghai";
  return formatDateInPortalTimezone(dt, isEn, resolvedTz);
}

function formatDateInPortalTimezone(dt: Date, isEn: boolean, timezoneName: string): string {
  const baseOptions: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: isEn ? "short" : "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  };
  try {
    const formatted = new Intl.DateTimeFormat(isEn ? "en-US" : "zh-CN", { ...baseOptions, timeZone: timezoneName }).format(dt);
    return isEn ? formatted : formatted.replace(/\//g, "-");
  } catch (tzErr: unknown) {
    const fallback = new Intl.DateTimeFormat(isEn ? "en-US" : "zh-CN", baseOptions).format(tzErr instanceof Error ? dt : dt);
    return isEn ? fallback : fallback.replace(/\//g, "-");
  }
}

function buildStrokeSvg(pathData: string, sizePx: number): SVGSVGElement {
  const cacheKey = `${sizePx}:${pathData}`;
  const cloned = tryCloneCachedElement(strokeSvgTemplateCache, cacheKey);
  if (cloned) return cloned;

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(sizePx));
  svg.setAttribute("height", String(sizePx));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.65");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", pathData);
  svg.appendChild(path);
  return storeAndCloneElement(strokeSvgTemplateCache, cacheKey, svg);
}
