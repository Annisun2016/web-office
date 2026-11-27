import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activateWriterFormatPainter,
  handleWriterContextCommand,
  handleWriterMouseUpFloatBar
} from "../../components/WriterFloatingOverlays";
import {
  EditorPolicyGuard,
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  isWriterBodyEditLockedByPolicy,
  isWriterStructureLockedByPolicy,
  purgeResidualWriterOverlayDom
} from "../../docspace/editorWatermarkAndGuards";
import type { EditorPermissions } from "../../docspace/types";
import { setLocale } from "../../i18n";
import { checkWriterShortcutAllowedByPolicy } from "../../main";
import {
  executeEtReplaceAllCells,
  executeEtReplaceSingleCell
} from "../EtFindReplaceBar";
import {
  applyCommandToEtSpreadsheet,
  createInitialEtState,
  getActiveWorksheet,
  isEtCellEditLockedBySessionRole,
  isEtCellLockedForActiveRole,
  isEtRectLockedForActiveRole
} from "../EtSpreadsheetCanvas";
import { canEditPdfAcroFormControlsByRole } from "../PdfContextMeasureAndOverlays";
import {
  addPdfBookmark,
  applyCommandToPdfZoom,
  clearAllPdfAnnotations,
  clearOrResetPdfFormFields,
  deletePdfBookmarkById,
  getPdfBookmarksSnapshot,
  renamePdfBookmarkById,
  resetPdfTransientToolAndFindState,
  restorePdfTabSnapshot,
  updatePdfAcroFormFieldValue
} from "../PdfReaderCanvas";
import {
  handleWriterActivePagePaste,
  unmountActiveWriterCanvas
} from "../WoWriterCanvas";
import {
  applyCommandToWppSlides,
  createInitialWppSlides,
  isWppSlideEditingLocked,
  reorderSlideInDeck
} from "../WppPresentationCanvas";

class StubClassList {
  constructor(private readonly host: StubDomNode) {}
  private tokens(): string[] { return this.host.className.split(/\s+/).filter(Boolean); }
  add(...items: string[]): void {
    const merged = new Set(this.tokens());
    for (const item of items) if (item) merged.add(item);
    this.host.className = [...merged].join(" ");
  }
  remove(...items: string[]): void {
    const drop = new Set(items);
    this.host.className = this.tokens().filter((tok) => !drop.has(tok)).join(" ");
  }
  toggle(tok: string, force?: boolean): boolean {
    const has = this.contains(tok);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave) this.add(tok);
    else this.remove(tok);
    return shouldHave;
  }
  contains(tok: string): boolean { return this.tokens().includes(tok); }
}

function matchesSimpleSelector(node: StubDomNode, rawSel: string): boolean {
  let rem = rawSel.trim();
  if (!rem) return false;
  if (rem.includes(" ")) {
    const segs = rem.split(/\s+/).filter(Boolean);
    if (!matchesSimpleSelector(node, segs[segs.length - 1]!)) return false;
    let cur = node.parentElement;
    for (let i = segs.length - 2; i >= 0; i -= 1) {
      while (cur && !matchesSimpleSelector(cur, segs[i]!)) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }
  const attrRe = /\[([^\]=*]+)(\*=|=)?['"]?([^'"\]]*)['"]?\]/g;
  let match = attrRe.exec(rem);
  while (match) {
    const attrVal = node.getAttribute(match[1]!.trim());
    if (attrVal === null) return false;
    if (match[2] === "=" && attrVal !== match[3]) return false;
    if (match[2] === "*=" && !attrVal.includes(match[3] ?? "")) return false;
    match = attrRe.exec(rem);
  }
  rem = rem.replace(attrRe, "");
  const idMatch = rem.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch && node.id !== idMatch[1]) return false;
  rem = rem.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const cls of rem.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!node.classList.contains(cls[1]!)) return false;
  }
  rem = rem.replace(/\.[A-Za-z0-9_-]+/g, "").trim();
  return !rem || rem === "*" || node.tagName.toLowerCase() === rem.toLowerCase();
}

class StubDomNode {
  tagName: string;
  nodeType = 1;
  id = "";
  className = "";
  value = "";
  readOnly = false;
  disabled = false;
  dataset: Record<string, string> = {};
  style: Record<string, unknown> = {
    getPropertyValue: () => "",
    setProperty: () => undefined,
    removeProperty: () => ""
  };
  parentElement: StubDomNode | null = null;
  readonly children: StubDomNode[] = [];
  readonly classList = new StubClassList(this);
  private textData = "";
  private readonly attrs = new Map<string, string>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get textContent(): string { return this.textData + this.children.map((ch) => ch.textContent).join(""); }
  set textContent(val: string) { this.textData = String(val ?? ""); this.children.length = 0; }
  get innerHTML(): string { return this.textContent; }
  set innerHTML(val: string) { this.textContent = val; }
  setAttribute(name: string, val: string): void {
    const str = String(val);
    this.attrs.set(name, str);
    if (name === "id") this.id = str;
    if (name === "class") this.className = str;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      this.dataset[key] = str;
    }
  }
  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      if (key in this.dataset) return this.dataset[key]!;
    }
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_all, ch: string) => ch.toUpperCase());
      delete this.dataset[key];
    }
  }
  appendChild<T extends StubDomNode>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...items: Array<StubDomNode | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const textNode = new StubDomNode("#text");
        textNode.textContent = item;
        this.appendChild(textNode);
      } else {
        this.appendChild(item);
      }
    }
  }
  remove(): void {
    if (!this.parentElement) return;
    const pos = this.parentElement.children.indexOf(this);
    if (pos >= 0) this.parentElement.children.splice(pos, 1);
    this.parentElement = null;
  }
  contains(other: StubDomNode | null): boolean {
    let cur: StubDomNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesSimpleSelector(this, part));
  }
  closest(selector: string): StubDomNode | null {
    let cur: StubDomNode | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(selector: string): StubDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string): StubDomNode[] {
    const groups = selector.split(",").map((item) => item.trim()).filter(Boolean);
    const out: StubDomNode[] = [];
    const walk = (root: StubDomNode): void => {
      for (const ch of root.children) {
        if (groups.some((sel) => matchesSimpleSelector(ch, sel))) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
}

function createStubWindowObject(): Record<string, unknown> {
  return {
    getComputedStyle: () => ({
      backgroundColor: "transparent",
      color: "#000000",
      fontFamily: "Calibri",
      fontSize: "16px",
      fontWeight: "400",
      fontStyle: "normal",
      textDecorationLine: "none",
      textDecorationStyle: "solid",
      textDecorationColor: "#000000",
      textAlign: "left"
    }),
    getSelection: () => null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  };
}

function installEngineStubDom(): StubDomNode {
  const htmlEl = new StubDomNode("html");
  const bodyEl = htmlEl.appendChild(new StubDomNode("body"));
  const fakeDoc = {
    body: bodyEl,
    documentElement: htmlEl,
    createElement: (tag: string) => new StubDomNode(tag),
    createTextNode: (txt: string) => {
      const txtNode = new StubDomNode("#text");
      txtNode.textContent = txt;
      return txtNode;
    },
    getElementById: (id: string) => htmlEl.querySelector(`#${id}`),
    querySelector: (sel: string) => htmlEl.querySelector(sel),
    querySelectorAll: (sel: string) => htmlEl.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  vi.stubGlobal("HTMLElement", StubDomNode);
  vi.stubGlobal("HTMLInputElement", StubDomNode);
  vi.stubGlobal("HTMLTextAreaElement", StubDomNode);
  vi.stubGlobal("HTMLSelectElement", StubDomNode);
  vi.stubGlobal("document", fakeDoc);
  vi.stubGlobal("window", createStubWindowObject());
  return bodyEl;
}

function makePerms(overrides: Partial<EditorPermissions> = {}): EditorPermissions {
  return {
    edit: false,
    download: true,
    print: true,
    copy: true,
    review: false,
    comment: false,
    fillForms: false,
    modifyFilter: false,
    modifyContentControl: false,
    protect: false,
    ...overrides
  };
}

function mountRoleGuard(
  overrides: Partial<EditorPermissions>,
  initialReadOnly = false,
  isCustomFilterMode = false
): EditorPolicyGuard {
  const guard = new EditorPolicyGuard(makePerms(overrides), initialReadOnly, () => undefined, { isCustomFilterMode });
  guard.mount();
  return guard;
}

let bodyEl!: StubDomNode;
let activeGuard: EditorPolicyGuard | null = null;

function verifyWriterRoleGuardsCase(): void {
  activeGuard = mountRoleGuard({ review: true });
  expect(getActiveEditorGranularRole()).toBe("review_only");
  expect(checkActiveEditorCommandAllowed("writer", "rbtrackchangestoolbar", false).allowed).toBe(false);
  expect(checkActiveEditorCommandAllowed("writer", "AcceptAllChangesInDoc", false).allowed).toBe(false);
  expect(checkActiveEditorCommandAllowed("writer", "Bold", false).allowed).toBe(true);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ comment: true });
  expect(isWriterStructureLockedByPolicy()).toBe(true);
  expect(isWriterBodyEditLockedByPolicy(false)).toBe(true);
  expect(isWriterBodyEditLockedByPolicy(true)).toBe(true);
  expect(checkActiveEditorCommandAllowed("writer", "InsertComment", false).allowed).toBe(true);
  expect(checkActiveEditorCommandAllowed("writer", "Bold", false).allowed).toBe(false);
  const pageEl = bodyEl.appendChild(new StubDomNode("div"));
  pageEl.id = "wo-writer-active-page";
  activateWriterFormatPainter(pageEl as unknown as HTMLElement, false);
  expect(pageEl.classList.contains("format-painter-active")).toBe(false);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ fillForms: true });
  expect(isWriterStructureLockedByPolicy()).toBe(true);
  expect(isWriterBodyEditLockedByPolicy(false)).toBe(true);
  expect(isWriterBodyEditLockedByPolicy(true)).toBe(false);
  for (const blockedCmd of ["InsertTable", "PageBreak", "Margins", "FormatPainter", "Cut", "HeaderFooter"]) {
    expect(checkActiveEditorCommandAllowed("writer", blockedCmd, false).allowed).toBe(false);
  }
}

function verifyEtSpreadsheetRoleGuardsCase(): void {
  const etState = createInitialEtState();
  const sheet = getActiveWorksheet(etState);
  sheet.styles.A1 = { isLocked: true };
  sheet.styles.B2 = { isLocked: false };

  activeGuard = mountRoleGuard({ modifyFilter: true }, false, true);
  expect(getActiveEditorGranularRole()).toBe("custom_filter_only");
  expect(isEtCellEditLockedBySessionRole()).toBe(true);
  expect(applyCommandToEtSpreadsheet(etState, "AutoFilter")).toBe(true);
  expect(applyCommandToEtSpreadsheet(etState, "RowsHeight", "36")).toBe(false);
  expect(applyCommandToEtSpreadsheet(etState, "Bold")).toBe(false);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ comment: true });
  expect(isEtCellEditLockedBySessionRole()).toBe(true);
  expect(isEtRectLockedForActiveRole(sheet, { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 })).toBe(true);
  expect(applyCommandToEtSpreadsheet(etState, "ColumnWidth", "120")).toBe(false);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ fillForms: true });
  expect(isEtCellEditLockedBySessionRole()).toBe(false);
  expect(isEtCellLockedForActiveRole(sheet, "A1")).toBe(true);
  expect(isEtCellLockedForActiveRole(sheet, "B2")).toBe(false);
  expect(isEtRectLockedForActiveRole(sheet, { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 })).toBe(true);
  expect(isEtRectLockedForActiveRole(sheet, { minRow: 2, maxRow: 2, minCol: 1, maxCol: 1 })).toBe(false);
  expect(applyCommandToEtSpreadsheet(etState, "RowsHeight", "40")).toBe(false);
  expect(applyCommandToEtSpreadsheet(etState, "InsertRow")).toBe(false);
}

function verifyWppPresentationRoleGuardsCase(): void {
  const slides = createInitialWppSlides();
  const origFirstId = slides[0]!.slideId;
  const initialCount = slides.length;

  activeGuard = mountRoleGuard({}, true);
  expect(isWppSlideEditingLocked()).toBe(true);
  expect(reorderSlideInDeck(slides, 0, 1, 0)).toBe(0);
  expect(slides[0]!.slideId).toBe(origFirstId);
  applyCommandToWppSlides(slides, 0, "NewSlide");
  expect(slides.length).toBe(initialCount);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ comment: true });
  expect(isWppSlideEditingLocked()).toBe(true);
  expect(reorderSlideInDeck(slides, 0, 1, 0)).toBe(0);
  applyCommandToWppSlides(slides, 0, "DeleteSlide");
  expect(slides.length).toBe(initialCount);
  expect(checkActiveEditorCommandAllowed("wpp", "InsertComment", false).allowed).toBe(true);
}

function verifyPdfIsolationAndOverlayCleanupCase(): void {
  activeGuard = mountRoleGuard({ fillForms: true });
  expect(canEditPdfAcroFormControlsByRole()).toBe(true);
  expect(updatePdfAcroFormFieldValue("ApplicantName", "Alice")).toBe(true);
  expect(checkActiveEditorCommandAllowed("pdf", "stamp", false).allowed).toBe(false);
  expect(checkActiveEditorCommandAllowed("pdf", "graffiti", false).allowed).toBe(false);
  expect(clearAllPdfAnnotations()).toBe(0);
  expect(clearOrResetPdfFormFields()).toBe(1);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ comment: true });
  expect(canEditPdfAcroFormControlsByRole()).toBe(false);
  expect(updatePdfAcroFormFieldValue("ApplicantName", "Tampered")).toBe(false);
  expect(clearOrResetPdfFormFields()).toBe(0);
  const zoomPct = applyCommandToPdfZoom(100, "resetform", "ResetForm");
  expect(zoomPct).toBe(100);
  activeGuard.dispose();

  const pageEl = bodyEl.appendChild(new StubDomNode("div"));
  pageEl.id = "wo-writer-active-page";
  pageEl.classList.add("format-painter-active");
  for (const overlayId of ["wo-official-ui-float-bar", "wo-horz-ruler-guideline", "wo-table-resize-guide-col"]) {
    const node = bodyEl.appendChild(new StubDomNode("div"));
    node.id = overlayId;
  }
  unmountActiveWriterCanvas();
  purgeResidualWriterOverlayDom();
  expect(document.getElementById("wo-official-ui-float-bar")).toBeNull();
  expect(document.getElementById("wo-horz-ruler-guideline")).toBeNull();
  expect(document.getElementById("wo-table-resize-guide-col")).toBeNull();
  expect(pageEl.classList.contains("format-painter-active")).toBe(false);
}

function verifyDeepShortcutContextAndPasteCase(): void {
  activeGuard = mountRoleGuard({ review: true, print: false });
  expect(checkWriterShortcutAllowedByPolicy("rbTrackChangesToolbar").allowed).toBe(false);
  expect(checkWriterShortcutAllowedByPolicy("GoTo").allowed).toBe(true);
  expect(checkWriterShortcutAllowedByPolicy("PrintPreview").allowed).toBe(false);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ comment: true });
  let mutatedCount = 0;
  const pageNode = bodyEl.appendChild(new StubDomNode("div")) as unknown as HTMLElement;
  handleWriterContextCommand("SpellFix:fixed", "fixed", pageNode, pageNode, () => undefined, () => { mutatedCount += 1; });
  handleWriterContextCommand("EditOmathEquation", "eq", pageNode, pageNode, () => undefined, () => { mutatedCount += 1; });
  handleWriterMouseUpFloatBar(pageNode, () => undefined, () => { mutatedCount += 1; });
  expect(mutatedCount).toBe(0);
  expect(document.getElementById("wo-official-ui-float-bar")).toBeNull();
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ fillForms: true });
  const ctrlNode = new StubDomNode("span");
  ctrlNode.setAttribute("data-wo-cc", "text");
  (pageNode as unknown as StubDomNode).appendChild(ctrlNode);
  let isPastePrevented = false;
  const pasteEv = {
    target: ctrlNode,
    preventDefault: () => { isPastePrevented = true; },
    clipboardData: { getData: (mime: string) => (mime === "text/plain" ? "Line1\r\nLine2" : "<div><b>Rich</b></div>") }
  } as unknown as ClipboardEvent;
  handleWriterActivePagePaste(pageNode, pasteEv, () => { mutatedCount += 1; });
  expect(isPastePrevented).toBe(true);
  expect(ctrlNode.textContent).toBe("Line1 Line2");
  expect(mutatedCount).toBe(1);
}

function verifyDeepEtReplacePdfBookmarkAndWppCommentCase(): void {
  activeGuard = mountRoleGuard({ fillForms: true });
  const etState = createInitialEtState();
  const sheet = getActiveWorksheet(etState);
  sheet.cells.A1 = "Val_Locked";
  sheet.cells.B1 = "Val_Open";
  sheet.styles.A1 = { isLocked: true };
  sheet.styles.B1 = { isLocked: false };
  expect(executeEtReplaceSingleCell(etState, "A1", "Val_", "New_")).toBe(false);
  expect(executeEtReplaceAllCells(etState, 5, 5, "Val_", "New_").replacedCount).toBe(1);
  expect(sheet.cells.A1).toBe("Val_Locked");
  expect(sheet.cells.B1).toBe("New_Open");
  expect(addPdfBookmark("ForbiddenBM", 0)).toBe(false);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ edit: true });
  expect(addPdfBookmark("ValidBM", 0)).toBe(true);
  const bmId = getPdfBookmarksSnapshot()[0]!.id;
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ fillForms: true });
  expect(renamePdfBookmarkById(bmId, "Hacked")).toBe(false);
  expect(deletePdfBookmarkById(bmId)).toBe(false);
  activeGuard.dispose();

  activeGuard = mountRoleGuard({ comment: true });
  const slides = createInitialWppSlides();
  applyCommandToWppSlides(slides, 0, "ObjectsRotate90");
  expect(slides[0]!.stageLayers?.[0]?.rotationDeg).toBeUndefined();
  applyCommandToWppSlides(slides, 0, "InsertCommentInReviewTab", "ReviewerNote");
  expect(slides[0]!.comments?.length).toBe(1);
}

function auditSingleSourceFileAst(relPath: string, text: string): string[] {
  const lines = text.split(/\r?\n/);
  const sf = ts.createSourceFile(relPath, text, ts.ScriptTarget.ES2022, true);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} any`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      violations.push(`${relPath}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} empty catch`);
    }
    const isFuncNode =
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node);
    if (isFuncNode && node.body && ts.isBlock(node.body)) {
      const startL = sf.getLineAndCharacterOfPosition(node.body.getStart(sf)).line;
      const endL = sf.getLineAndCharacterOfPosition(node.body.getEnd()).line;
      let eff = 0;
      for (let i = startL + 1; i < endL; i += 1) {
        const tr = (lines[i] ?? "").trim();
        if (tr && !tr.startsWith("//") && !tr.startsWith("/*") && !tr.startsWith("*")) eff += 1;
      }
      if (eff > 40) violations.push(`${relPath}:${startL + 1} effective lines ${eff} > 40`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

async function verifyAstQualityGateCase(): Promise<void> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as { readFileSync: (filePath: string, enc: string) => string };
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as { resolve: (...segs: string[]) => string };
  const guardedFiles = [
    "src/docspace/editorWatermarkAndGuards.ts",
    "src/main.ts",
    "src/components/WriterFloatingOverlays.ts",
    "src/engines/WoWriterCanvas.ts",
    "src/engines/WriterTypoPageView.ts",
    "src/engines/WriterPaginationAndRuler.ts",
    "src/engines/WriterRulerTabStops.ts",
    "src/engines/WriterVerticalRuler.ts",
    "src/engines/WriterTableResizer.ts",
    "src/engines/EtSpreadsheetCanvas.ts",
    "src/engines/EtFindReplaceBar.ts",
    "src/engines/WppPresentationCanvas.ts",
    "src/engines/WppDeepCommandsEngine.ts",
    "src/engines/PdfReaderCanvas.ts",
    "src/engines/PdfContextTabsEngine.ts",
    "src/engines/PdfContextMeasureAndOverlays.ts",
    "src/engines/__tests__/Round18RoleGuardsAndOverlayCleanup.test.ts"
  ];
  const violations: string[] = [];
  for (const relPath of guardedFiles) {
    violations.push(...auditSingleSourceFileAst(relPath, fsMod.readFileSync(pathMod.resolve(relPath), "utf8")));
  }
  expect(violations).toEqual([]);
}

describe("Round 18: 四大办公引擎细粒度角色门禁与退出编辑器浮层清理 (R18-11 ~ R18-20)", () => {
  beforeEach(() => {
    bodyEl = installEngineStubDom();
    setLocale("zh-CN");
    restorePdfTabSnapshot({ activePageIdx: 0, rotationDeg: 0 });
  });

  afterEach(() => {
    activeGuard?.dispose();
    activeGuard = null;
    resetPdfTransientToolAndFindState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("R18-11 ~ R18-16: Writer 强制审阅拦截 rbtrackchangestoolbar，仅评论与仅填表严格锁定版式结构、格式刷与非控件正文", verifyWriterRoleGuardsCase);
  it("R18-17: 电子表格 (ET) 在 comment_only、custom_filter_only 与 fill_forms_only 下阻断行列尺寸与锁定区写入", verifyEtSpreadsheetRoleGuardsCase);
  it("R18-18: 演示文稿 (WPP) 在 strict_readonly 与 comment_only 下锁定幻灯片增删重排并仅对评论角色放行批注", verifyWppPresentationRoleGuardsCase);
  it("R18-19 & R18-20: PDF 严格隔离 fill_forms_only 与 comment_only 表单/批注边界，且退出编辑器清理全部 Writer 浮层", verifyPdfIsolationAndOverlayCleanupCase);
  it("深度门禁补充 A：覆盖快捷键入口、右键扩展项与内容控件纯文本粘贴净化", verifyDeepShortcutContextAndPasteCase);
  it("深度门禁补充 B：覆盖 ET 查找替换锁定保护、PDF 书签隔离与 WPP 旋转/批注边界", verifyDeepEtReplacePdfBookmarkAndWppCommentCase);
  it("AST 静态质量死命令校验：涉及文件全部函数/方法/构造器/箭头函数有效行数 <= 40、零 any、零空 catch", verifyAstQualityGateCase);
});
