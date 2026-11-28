export interface WriterShortcutDispatch {
  triggerCommand(cmdId: string, payload?: string): boolean;
  applyBrushPaste?(): boolean;
}

const IS_MAC_PLATFORM = (): boolean =>
  typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");

const MOD_KEY_MATCH = (ev: KeyboardEvent): boolean =>
  IS_MAC_PLATFORM() ? ev.metaKey : ev.ctrlKey;

function isOutlineModeActive(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.getElementById("wo-writer-active-page")?.classList.contains("wo-outline-mode"));
}

function isDialogOrSearchInput(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  if (target.classList.contains("wo-typo-input")) return false;
  if (target.id === "wo-writer-active-page") return false;
  return Boolean(target.closest("input, textarea, select"));
}

function resolveSimpleModCommand(ev: KeyboardEvent): string | null {
  const key = ev.key.toLowerCase();
  if (ev.altKey || ev.shiftKey) return null;
  const code = ev.code;
  const directByKey: Readonly<Record<string, string>> = {
    d: "Font",
    p: "PrintPreview",
    l: "FormatAlignLeft",
    e: "FormatAlignCenter",
    r: "FormatAlignRight",
    j: "FormatAlignJustify",
    g: "GoTo",
    m: "IncreaseIndent",
    "1": "LineSpacing1_0",
    "2": "LineSpacing2_0",
    "5": "LineSpacing1_5"
  };
  if (ev.key === "Enter") return "InsertPageBreak";
  if (directByKey[key]) return directByKey[key];
  if (code === "Equal" || key === "=") return "Subscript";
  if (code === "BracketLeft" || key === "[" || ev.key === "【") return "ShrinkFontRainbow";
  if (code === "BracketRight" || key === "]" || ev.key === "】") return "GrowFontRainbow";
  return null;
}

function resolveModShiftCommand(ev: KeyboardEvent): string | null {
  const key = ev.key.toLowerCase();
  const code = ev.code;
  if (!ev.shiftKey || ev.altKey) return null;
  if (ev.key === "Enter") return "SplitTableOrColumnBreak";
  if (code === "Comma" || key === "," || key === "<" || ev.key === "，" || ev.key === "《") return "ShrinkFontRainbow";
  if (code === "Period" || key === "." || key === ">" || ev.key === "。" || ev.key === "》") return "GrowFontRainbow";
  if (key === "j") return "FormatAlignDistributed";
  if (key === "x") return "Strikethought";
  if (key === "c") return "FormatPainter";
  if (key === "h") return "HighlightColor";
  if (key === "n") return "DemoteToLowestLevelOnParagraph";
  if (key === "m") return "DecreaseIndent";
  if (key === "e") return "RbTrackChangesToolBar";
  if (ev.key === "F5") return "m_rbInsertBookmark";
  if (code === "Equal" || key === "=" || key === "+") return "Superscript";
  return null;
}

function resolveCtrlAltHeadingOrNoteCommand(code: string, keyLow: string, isPlainCtrlOnMac: boolean): string | null {
  if (code === "Digit1" || keyLow === "1") return "Heading1";
  if (code === "Digit2" || keyLow === "2") return "Heading2";
  if (code === "Digit3" || keyLow === "3") return "Heading3";
  if (code === "KeyM" || keyLow === "m") return isPlainCtrlOnMac ? "Paragraph" : "InsertComment";
  if (code === "KeyA" || keyLow === "a") return "InsertComment";
  if (code === "KeyF" || keyLow === "f") return "InsertFootnote";
  if (code === "KeyD" || keyLow === "d" || code === "KeyE" || keyLow === "e") return "InsertEndnote";
  return null;
}

function isEditingInNonOutlineSurface(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const probe = target as { classList?: { contains?: (cls: string) => boolean }; closest?: (sel: string) => Element | null };
  if (probe.classList?.contains?.("wo-typo-input")) {
    return !isOutlineModeActive();
  }
  if (typeof probe.closest === "function") {
    const pageHost = probe.closest("#wo-writer-active-page");
    if (pageHost) return !pageHost.classList.contains("wo-outline-mode");
  }
  return false;
}

function resolveAltShiftOrCtrlAltCommand(ev: KeyboardEvent): string | null {
  const code = ev.code;
  const keyLow = ev.key.toLowerCase();
  if (!ev.ctrlKey && !ev.metaKey && ev.altKey && !ev.shiftKey && (code === "Equal" || ev.key === "=")) {
    return "InsertEquation";
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.altKey && !ev.shiftKey) {
    const hit = resolveCtrlAltHeadingOrNoteCommand(code, keyLow, ev.ctrlKey && !ev.metaKey);
    if (hit) return hit;
  }
  const isMacPlainOptionShift = IS_MAC_PLATFORM() && !ev.ctrlKey && !ev.metaKey && ev.shiftKey && ev.altKey;
  const shouldYieldToMacWordSelect = isMacPlainOptionShift && isEditingInNonOutlineSurface(ev.target);
  const canOutlinePromoteDemote = ev.altKey && (ev.ctrlKey || (ev.shiftKey && !shouldYieldToMacWordSelect));
  if (canOutlinePromoteDemote && code === "ArrowLeft") return "PromoteOnParagraph";
  if (canOutlinePromoteDemote && code === "ArrowRight") return "DemoteOnParagraph";
  if (ev.shiftKey && ev.altKey && (code === "Comma" || ev.key === "," || ev.key === "<")) return "DecreaseIndent";
  if (ev.shiftKey && ev.altKey && (code === "Period" || ev.key === "." || ev.key === ">")) return "IncreaseIndent";
  return null;
}

function resolveSpecialClipboardShortcut(ev: KeyboardEvent, isMod: boolean): string | null {
  const key = ev.key.toLowerCase();
  if (isMod && ev.shiftKey && ev.altKey && key === "v") return "ExpandPasteText";
  if (ev.shiftKey && !isMod && !ev.altKey && ev.key === "Delete") return "Cut";
  if (isMod && !ev.shiftKey && !ev.altKey && ev.key === "Insert") return "Copy";
  if (ev.shiftKey && !isMod && !ev.altKey && ev.key === "F3") return "ShiftF3ChangeCase";
  if (!isMod && !ev.altKey && !ev.shiftKey && ev.key === "F4") return "RepeatLastAction";
  if (!isMod && !ev.altKey && !ev.shiftKey && ev.key === "F7") return "CheckSpelling";
  if (ev.shiftKey && !isMod && !ev.altKey && ev.key === "F7") return "Thesaurus";
  return null;
}

/** 统一分发文字组件键盘快捷键（页面视图与全局共享），命中时返回 true。 */
export function handleWriterExtendedShortcut(
  ev: KeyboardEvent,
  dispatch: WriterShortcutDispatch
): boolean {
  if (isDialogOrSearchInput(ev.target)) return false;
  const isMod = MOD_KEY_MATCH(ev);
  const clipCmd = resolveSpecialClipboardShortcut(ev, isMod);
  if (clipCmd) {
    ev.preventDefault();
    ev.stopPropagation();
    return dispatch.triggerCommand(clipCmd);
  }
  const altCmd = resolveAltShiftOrCtrlAltCommand(ev);
  if (altCmd) {
    ev.preventDefault();
    ev.stopPropagation();
    return dispatch.triggerCommand(altCmd);
  }
  if (!isMod) return false;
  if (ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "v") {
    ev.preventDefault();
    ev.stopPropagation();
    if (dispatch.applyBrushPaste?.()) return true;
    return dispatch.triggerCommand("ExpandPasteText");
  }
  const cmdId = resolveModShiftCommand(ev) ?? resolveSimpleModCommand(ev);
  if (!cmdId) return false;
  ev.preventDefault();
  ev.stopPropagation();
  return dispatch.triggerCommand(cmdId, cmdId === "HighlightColor" ? "#ffec3d" : undefined);
}
