import {
  compressOversizedPasteDataImagesInHtml,
  sanitizeUntrustedRichHtml
} from "./HtmlSanitizer";
import {
  CanvasTypoMeasurer,
  buildBlockSourceIndex,
  buildTypoViewIndex,
  caretGeometry,
  caretPageX,
  comparePositions,
  cssPxToTwips,
  documentEnd,
  documentStart,
  domPointToTypoPosition,
  ensureTypoFontsLoaded,
  extractTypoFlowFromPage,
  findOpaqueEdgeSpan,
  findSourceBlockIndex,
  hitTestPage,
  lineBoundary,
  moveByChar,
  moveByLine,
  moveByWord,
  orderPositions,
  computeTypoLineNumbers,
  getBodyWidthTw,
  paginateTypoFlow,
  paragraphLength,
  paragraphRangeAt,
  readWatermarkText,
  renderTypoPage,
  resolveCaretLine,
  selectionRects,
  twipsToCssPx,
  typoPositionToDomPoint,
  typoRangeToDomRange,
  wordRangeAt,
  type TypoBlockSourceIndex,
  type TypoFlowBlock,
  type TypoLayoutEnvironment,
  type TypoLineLayout,
  type TypoOpaqueSelectionSpan,
  type TypoPage,
  type TypoPageDecorations,
  type TypoPageSetupInput,
  type TypoParagraphLayout,
  type TypoViewIndex,
  type TypoViewPosition,
  type TypoViewRect
} from "./typo";
import { resolveSectionMarginsForPage } from "./typo/TypoNormalDotmBaseline";
import {
  applyWriterFormatPainterIfActive,
  clearFormatPainterState,
  isWriterFormatPainterActive
} from "../components/WriterFloatingOverlays";
import { setSharedWriterClipboard } from "./WriterAdvancedCommands";
import { handleWriterExtendedShortcut } from "./WriterShortcuts";
import { onLocaleChange, t } from "../i18n";
import { subscribeWriterFindMatches, type WriterFindMatchSnapshot } from "./WriterFindReplaceEngine";
import { findSelectableWriterObject, markTableRectSelectionBetweenCells } from "./WriterObjectAndTableEngine";
import { applyWriterTrackedEdit, buildWriterReviewCards } from "./WriterReviewAndOutlineEngine";
import {
  adjacentTableCell,
  caretPointFromClient,
  compareDomPoints,
  domRangeBetween,
  elementRectInPage,
  findResizableCellAt,
  mapPointBetween,
  measureCaretInClone,
  measureRangeInClone,
  resolveNodePath,
  resolveSpanPadOriginCell,
  nodePath,
  type DomPoint,
  type PagePxRect
} from "./WriterTypoPageObjects";
import { applyNextStyleAfterEnterOnBlock } from "./StyleRegistry";
import {
  isCollapsedRangeAtContainerStart,
  isElementVisuallyEmptyBlock,
  tryHandleStructuredWriterDelete,
  tryHandleStructuredWriterEnter
} from "./WriterKeyboardStateMachine";
import { collectFlowFontFamilies, createWriterTypoEnvironment } from "./WriterTypoPrintPreview";
import { createWriterVerticalRuler, type WriterVerticalRulerHandle } from "./WriterVerticalRuler";
import {
  computePageMetrics,
  paintParagraphModeHandles,
  resolvePageEnvAt,
  resolveSourceNodePageNumber,
  startObjectMarqueeDrag,
  startPageViewDrawTableDrag,
  syncArticleModesToPageView
} from "./WriterTypoViewExtras";
import { openInlineShapeTextEditor } from "./WriterViewModesEngine";
import {
  applyAutoCorrectOnSelectionInDom,
  refreshAllFieldsInPage,
  registerPhysicalElementPageResolver,
  toggleAllFieldsCodeDisplay,
  type PhysicalElementPageResolver
} from "./WriterAutoCorrectAndFields";
import { registerWriterCommentBeforeMutateHook } from "./WriterCommentThreadEngine";
import { readSmartArtData, writeSmartArtData } from "./WriterSmartArt";
import { openSmartArtNodeAndLayoutEditor } from "./WriterSmartArtLayouts";
import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import {
  checkActiveEditorCommandAllowed,
  getActiveEditorGranularRole,
  isWriterBodyEditLockedByPolicy,
  isWriterStructureLockedByPolicy
} from "../docspace/editorWatermarkAndGuards";
import { findBookmarkOrAnchorTarget } from "./WriterBookmarkAndCommentDialogs";
import {
  getDocProtectionSnapshot,
  getProtectionModeLabel,
  isCommandAllowedUnderProtection,
  isEditActionBlockedByProtection
} from "./WriterDocProtectionPane";
import { openEditNoteContentDialog } from "./WriterFootnotesEngine";
import { bindPageViewInkCloneSurface } from "./WriterInk";

/**
 * 文字「页面视图」(视图 → 页面)：排版引擎绘制的物理纸张作为编辑界面。
 * - 编辑器 contenteditable (#wo-writer-active-page) 仍是文档模型：保持挂载与原宽度，但不可见 (.wo-typo-source)；
 * - 光标、选区自绘；键盘与输入法输入由隐藏的 textarea (输入层) 接收；
 * - 编辑通过 execCommand 作用于编辑器 DOM (与原编辑器、修订追踪、撤销快照共用同一路径)，随后重新提取、排版、重绘；
 * - 功能区命令照常作用于编辑器：页面视图把当前选区写入 savedWriterRange。
 * 选区有两种：
 * - 正文：文档位置 (块, 段内偏移)，几何来自排版引擎；
 * - 对象内：表格单元格中的文字、整体选中的图片/图形。位置直接记为编辑器 DOM 节点，几何在纸张上的克隆中测量，
 *   方向键交给浏览器在编辑器 DOM 中移动 (Selection.modify)，因此能进出表格、在单元格之间移动。
 */

export interface WriterTypoPageViewHost {
  getPageSetup(): TypoPageSetupInput;
  getDecorations(): Omit<TypoPageDecorations, "watermarkText" | "showCropMarks">;
  /** 选区变化：同步功能区字体状态等。range 为编辑器 DOM 中的对应区间。 */
  onSelectionChange(range: Range | null): void;
  /** 光标进入/离开表格单元格、选中/取消图片：切换上下文选项卡 (表格工具、图片工具)。target 为编辑器 DOM 中的节点。 */
  onObjectFocus(target: HTMLElement | null): void;
  /** 直接改动了编辑器 DOM 的样式 (拖拽列宽、缩放图片)，没有经过 input 事件：通知保存。 */
  onContentMutated(): void;
  /** 页眉文字 / 页脚模板 (含 {PAGE}、{NUMPAGES}) 被编辑。 */
  setHeaderFooterText(zone: HeaderFooterZone, text: string, variant?: "default" | "first" | "even", sectionIdx?: number): void;
  /** 在页面视图里进入 / 退出页眉页脚编辑 (双击页眉页脚区或正文、Esc)：同步功能区的页眉页脚选项卡。 */
  onHeaderFooterEditingChange(active: boolean): void;
  /** 标尺是否可见 (视图 → 标尺)。 */
  isRulerVisible?(): boolean;
  /** 左侧垂直标尺拖拽修改上下页边距 (twips)。 */
  onVerticalMarginsChanged?(topTw: number, bottomTw: number): void;
  /** 在页面视图内部执行编辑快捷键对应的功能区命令。 */
  onExecuteCommand?(cmdId: string, payload?: string): boolean;
  /** 用户编辑会话开始前压入撤销栈钩子。 */
  onBeforeUserMutate?(): void;
  /** 离散结构化/格式动作前非节流压入撤销栈钩子。 */
  onRawBeforeUserMutate?(): void;
  /** 中文等 IME 组词上屏结束通知钩子。 */
  onCompositionEnd?(): void;
}

export type HeaderFooterZone = "header" | "footer";

export interface WriterTypoPageView {
  readonly element: HTMLElement;
  start(): void;
  destroy(): void;
  /** 触发挂起排版帧或立即重排。 */
  requestRelayout(): void;
  /** 立即同步刷新物理分页排版（用于目录插入后回填真实页码等场景）。 */
  flushLayoutNow(): void;
  focus(): void;
  getPageCount(): number;
  /** 功能区「页眉页脚」命令进入 / 退出编辑 (null 为退出)。 */
  editHeaderFooter(zone: HeaderFooterZone | null): void;
  /** 显示比例 (1 = 100%)。只缩放纸张显示，编辑器 DOM 保持原大小 (排版依赖其几何)。 */
  setZoom(scale: number): void;
  /** 当前正文光标 (撤销等重新渲染后用来恢复光标)。 */
  getCaretPosition(): TypoViewPosition | null;
  /** 当前页面视图是否处于 IME 组词期。 */
  isImeComposing(): boolean;
  /** 当前光标或对象选区所在的顶层源段落块节点（直属 #wo-writer-active-page 的子元素）。 */
  getActiveSourceBlockElement(): Element | null;
  /** 同步左侧垂直标尺显隐状态。 */
  syncRulerVisibility(): void;
  /** 返回当前页号与行号摘要（1-based，供查找定位对话框使用）。 */
  getCursorPageAndLine(): { currentPage: number; totalPages: number; currentLine: number; totalLines: number };
  /** 跳转到指定页（1-based）并移动光标。 */
  jumpToPage(oneBasedPage: number): number;
  /** 跳转到指定正文行（1-based）并移动光标。 */
  jumpToLine(oneBasedLine: number): number;
  /** 将页面视图焦点与选区跳转到源 DOM 节点。 */
  jumpToSourceNode(node: Node): boolean;
  /** 设置多页并排列数（1 为单列，2 为双页左右并排）。 */
  setGridColumns(cols: number): void;
  getGridColumns(): number;
  /** 反查源 DOM 节点所在的 1-based 物理页码。 */
  getPageNumberOfNode(targetNode: Node): number | null;
}

export interface WriterTypoPageViewOptions {
  /** 启动后光标放在这里 (越界时就近夹取)；缺省为文首。 */
  initialCaret?: TypoViewPosition | null;
}

const SOURCE_CLASS = "wo-typo-source";
const FOCUSED_CLASS = "is-focused";
const COMPOSING_CLASS = "is-composing";
const COL_RESIZE_CLASS = "is-col-resize";
const FORMAT_PAINTER_CLASS = "is-format-painter";
/** 缓存条目超过段落数的这一倍数时清空 (旧版本段落的排版结果)。 */
const LAYOUT_CACHE_SLACK = 3;
export const MAX_TYPO_PAGEVIEW_LAYOUT_CACHE = 4096;
/** 纸张之间的间距；输入层定位依赖它，与 .wo-typo-pageview-pages 的 gap 由此处统一设置。 */
const PAGE_GAP_PX = 16;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 5;
const DRAG_SCROLL_EDGE_PX = 24;
const DRAG_SCROLL_STEP_PX = 18;
const MIN_COL_WIDTH_PX = 24;
const MIN_OBJECT_PX = 16;
const OBJECT_INPUT_HEIGHT_PX = 16;
const PASTE_FORM_CONTROL_TAGS = "form, input, button, textarea, select, option, optgroup, fieldset";
const OBJECT_GRIPS = ["nw", "ne", "sw", "se"] as const;
const HF_EDITING_CLASS = "is-hf-editing";
/** 页眉页脚输入框：小五 9pt (与 TypoPageRenderer 的页眉页脚样式一致)、高 20px。 */
const HF_FIELD_FONT = '12px SimSun, "Songti SC", serif';
const HF_FIELD_HEIGHT_PX = 20;
const HF_LABEL_OFFSET_PX = 18;
const REVIEW_RAIL_CLASS = "wo-typo-review-rail";
const REVISION_SELECTOR = "ins.wo-rev-ins, del.wo-rev-del, [data-wo-comment]";
const REVIEW_RAIL_GAP_PX = 14;
const REVIEW_CARD_GAP_PX = 6;

/** 对象内的选区：位置都在编辑器源元素中。 */
interface ObjectSelection {
  block: number;
  anchor: DomPoint;
  focus: DomPoint;
  /** 整体选中的图片/图形 (源元素)。 */
  object: HTMLElement | null;
}

type SourceSelection =
  | { kind: "text"; anchor: TypoViewPosition; focus: TypoViewPosition; opaqueSpan?: TypoOpaqueSelectionSpan }
  | { kind: "object"; sel: ObjectSelection };

interface DragState {
  /** 1 单击拖选、2 双击后按词扩展、3 三击后按段扩展。 */
  clicks: number;
  origin: [TypoViewPosition, TypoViewPosition];
  /** 在对象 (表格) 内拖选时：只在该克隆内扩展。 */
  object?: { block: number; clone: HTMLElement; source: HTMLElement; anchor: DomPoint };
}

interface InputFont {
  family: string;
  sizePx: number;
  weight: string;
  style: string;
}

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

function findScrollParent(el: HTMLElement): HTMLElement | null {
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const oy = window.getComputedStyle(cur).overflowY;
    if (oy === "auto" || oy === "scroll") return cur;
  }
  return null;
}

/** 粘贴的 HTML 在惰性文档中严格净化：先尝试压缩超限大图，再复用防 mXSS 净化器并剥离交互表单控件。 */
export function sanitizePastedHtml(html: string): string {
  const downscaledHtml = compressOversizedPasteDataImagesInHtml(html);
  const sanitizedMarkup = sanitizeUntrustedRichHtml(downscaledHtml);
  if (!sanitizedMarkup) return sanitizedMarkup;
  if (typeof DOMParser === "undefined") {
    return sanitizedMarkup
      .replace(/<(button|textarea|select)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
      .replace(/<\/?(?:input|button|textarea|select)\b[^>]*\/?>/gi, "");
  }
  const parsedDoc = new DOMParser().parseFromString(sanitizedMarkup, "text/html");
  parsedDoc.body.querySelectorAll(PASTE_FORM_CONTROL_TAGS).forEach((controlEl) => controlEl.remove());
  return parsedDoc.body.innerHTML;
}

const lineLayoutIds = new WeakMap<TypoLineLayout, number>();
let nextLineLayoutId = 1;

/**
 * 段落排版缓存命中时行对象不变，因此行对象的身份即可代表行内容 (缓存键已含文字、字符属性、段落属性与列表编号)。
 * 未命中 (内容改动、缓存清空) 时是新对象，该页重绘。
 */
function lineLayoutId(line: TypoLineLayout): number {
  let id = lineLayoutIds.get(line);
  if (id === undefined) {
    id = nextLineLayoutId;
    nextLineLayoutId += 1;
    lineLayoutIds.set(line, id);
  }
  return id;
}

function signatureOfPage(page: TypoPage, total: number, decoKey: string): string {
  const parts: string[] = [String(total), page.orientationOverride ?? "", decoKey];
  for (const item of page.items) {
    if (item.kind === "opaque") {
      const sliceKey = item.tableSlice ? `${item.tableSlice.startRow}-${item.tableSlice.endRow}:${item.tableSlice.repeatHeaderCount}` : "all";
      parts.push(`o${item.blockIndex}@${item.topTw}:${item.heightTw}:${sliceKey}:${item.source?.outerHTML ?? ""}`);
    } else {
      parts.push(`l${lineLayoutId(item.line)}@${item.topTw}${item.isParagraphFirstLine ? "f" : ""}`);
    }
  }
  return parts.join("\n");
}

function elementOf(node: Node): HTMLElement | null {
  return node instanceof HTMLElement ? node : node.parentElement;
}

/** 在克隆与源元素之间换算一个节点。 */
function mapNodeBetween(fromRoot: Node, toRoot: Node, node: Node): Node | null {
  const path = nodePath(fromRoot, node);
  return path ? resolveNodePath(toRoot, path) : null;
}

function nodeSelectionOf(el: HTMLElement): [DomPoint, DomPoint] | null {
  const parent = el.parentNode;
  if (!parent) return null;
  const i = Array.prototype.indexOf.call(parent.childNodes, el) as number;
  return [
    { node: parent, offset: i },
    { node: parent, offset: i + 1 }
  ];
}

/** 选区恰好包住一个可整体选中的对象时返回它。 */
function selectedObjectOf(anchorPos: DomPoint, focusItem: DomPoint): HTMLElement | null {
  if (anchorPos.node !== focusItem.node || Math.abs(anchorPos.offset - focusItem.offset) !== 1) return null;
  const child = anchorPos.node.childNodes[Math.min(anchorPos.offset, focusItem.offset)];
  if (!(child instanceof HTMLElement)) return null;
  return findSelectableWriterObject(child) === child ? child : null;
}

let cachedWordSegmenter: Intl.Segmenter | null = null;

/** 文本节点中包含 offset 的词 (双击选词)。 */
function wordAroundTextPoint(text: Text, offset: number): [number, number] {
  cachedWordSegmenter ??= new Intl.Segmenter("zh-CN", { granularity: "word" });
  const probe = Math.min(offset, Math.max(0, text.data.length - 1));
  for (const seg of cachedWordSegmenter.segment(text.data)) {
    if (seg.index <= probe && probe < seg.index + seg.segment.length) return [seg.index, seg.index + seg.segment.length];
  }
  return [offset, offset];
}

interface NativeMove {
  direction: "forward" | "backward";
  granularity: "character" | "word" | "line" | "lineboundary" | "documentboundary";
  repeat: number;
}

function resolveNativeMove(ev: KeyboardEvent, pageLines: number): NativeMove | null {
  const hasWordModifier = IS_MAC ? ev.altKey : ev.ctrlKey;
  const hasLineModifier = IS_MAC && ev.metaKey;
  const hasDocModifier = IS_MAC ? ev.metaKey : ev.ctrlKey;
  const horizontal = (direction: NativeMove["direction"]): NativeMove => ({
    direction,
    granularity: hasLineModifier ? "lineboundary" : hasWordModifier ? "word" : "character",
    repeat: 1
  });
  switch (ev.key) {
    case "ArrowLeft":
      return horizontal("backward");
    case "ArrowRight":
      return horizontal("forward");
    case "ArrowUp":
      return { direction: "backward", granularity: hasLineModifier ? "documentboundary" : "line", repeat: 1 };
    case "ArrowDown":
      return { direction: "forward", granularity: hasLineModifier ? "documentboundary" : "line", repeat: 1 };
    case "Home":
      return { direction: "backward", granularity: hasDocModifier ? "documentboundary" : "lineboundary", repeat: 1 };
    case "End":
      return { direction: "forward", granularity: hasDocModifier ? "documentboundary" : "lineboundary", repeat: 1 };
    case "PageUp":
      return { direction: "backward", granularity: "line", repeat: pageLines };
    case "PageDown":
      return { direction: "forward", granularity: "line", repeat: pageLines };
    default:
      return null;
  }
}

interface PageViewDomNodes {
  frame: HTMLDivElement;
  root: HTMLDivElement;
  pagesHost: HTMLDivElement;
  input: HTMLTextAreaElement;
  compositionView: HTMLSpanElement;
}

function buildPageViewDomNodes(): PageViewDomNodes {
  const frame = document.createElement("div");
  frame.className = "wo-typo-pageview-frame";
  const root = document.createElement("div");
  root.className = "wo-typo-pageview";
  frame.appendChild(root);
  const pagesHost = document.createElement("div");
  pagesHost.className = "wo-typo-pageview-pages";
  pagesHost.style.gap = `${PAGE_GAP_PX}px`;
  const input = document.createElement("textarea");
  input.className = "wo-typo-input";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("aria-label", t("writer.pageView.ariaDocumentBody"));
  input.spellcheck = false;
  input.wrap = "off";
  const compositionView = document.createElement("span");
  compositionView.className = "wo-typo-composition";
  root.append(pagesHost, compositionView, input);
  return { frame, root, pagesHost, input, compositionView };
}

class WriterTypoPageViewController implements WriterTypoPageView {
  private readonly article: HTMLElement;
  private readonly host: WriterTypoPageViewHost;
  private readonly options: WriterTypoPageViewOptions;
  private readonly frame: HTMLDivElement;
  private readonly root: HTMLDivElement;
  private readonly pagesHost: HTMLDivElement;
  private readonly input: HTMLTextAreaElement;
  private readonly compositionView: HTMLSpanElement;
  private readonly vertRuler: WriterVerticalRulerHandle;
  private measurer = new CanvasTypoMeasurer();
  private readonly layoutCache = new Map<string, TypoParagraphLayout>();
  private env: TypoLayoutEnvironment | null = null;
  private sources: TypoBlockSourceIndex = buildBlockSourceIndex([]);
  private index: TypoViewIndex | null = null;
  private anchor: TypoViewPosition | null = null;
  private focusPos: TypoViewPosition | null = null;
  private selectedOpaqueEdgeSpan: TypoOpaqueSelectionSpan | undefined = undefined;
  private objSel: ObjectSelection | null = null;
  private lastObjectFocus: HTMLElement | null = null;
  private goalX: number | null = null;
  private isComposing = false;
  private lastCompositionEndText = "";
  private lastCompositionEndAt = 0;
  private drag: DragState | null = null;
  private pageEls: HTMLElement[] = [];
  private pageSigs: string[] = [];
  private readonly requestedFonts = new Set<string>();
  private relayoutFrame = 0;
  private isStarted = false;
  private isDestroyed = false;
  private isRunningSourceAction = false;
  private shouldRelayoutAfterComposition = false;
  private findSnapshot: WriterFindMatchSnapshot = { ranges: [], activeIndex: 0, shouldScroll: false };
  private unsubscribeFind: (() => void) | null = null;
  private unsubscribeLocale: (() => void) | null = null;
  private hfZone: HeaderFooterZone | null = null;
  private hfPageIndex = 0;
  private zoom = 1;
  private gridColumns = 1;
  private readonly observer: MutationObserver;

  public constructor(
    article: HTMLElement,
    host: WriterTypoPageViewHost,
    options: WriterTypoPageViewOptions = {}
  ) {
    this.article = article;
    this.host = host;
    this.options = options;
    const dom = buildPageViewDomNodes();
    this.frame = dom.frame;
    this.root = dom.root;
    this.pagesHost = dom.pagesHost;
    this.input = dom.input;
    this.compositionView = dom.compositionView;
    this.vertRuler = createWriterVerticalRuler(this.root, (topTw, bottomTw) => {
      if (this.isStructureOrHeaderFooterLocked()) return;
      this.host.onVerticalMarginsChanged?.(topTw, bottomTw);
      this.relayout();
    });
    this.root.appendChild(this.vertRuler.element);
    this.observer = new MutationObserver(() => this.requestRelayout());
  }

  public syncRulerVisibility(): void {
    if (!this.index) return;
    const activePageIdx = this.hfPageForCommand();
    const sec = (resolvePageEnvAt(this.index, activePageIdx) ?? this.index.env).section;
    this.vertRuler.update({
      pageTopPx: this.pageTopPx(activePageIdx),
      pageHeightTw: sec.pageHeightTw,
      marginTopTw: sec.marginTopTw,
      marginBottomTw: sec.marginBottomTw,
      isHidden: this.host.isRulerVisible ? !this.host.isRulerVisible() : false
    });
  }

  public get element(): HTMLElement {
    return this.frame;
  }

  private readonly pageResolverFn: PhysicalElementPageResolver = (rootPageEl, targetEl) =>
    rootPageEl === this.article ? this.getPageNumberOfNode(targetEl) : null;
  private readonly fireRawMutate = (): void => {
    (this.host.onRawBeforeUserMutate ?? this.host.onBeforeUserMutate)?.();
  };
  private readonly commentBeforeMutateFn = (): void => {
    this.fireRawMutate();
  };

  public start(): void {
    if (this.isStarted || this.isDestroyed || !this.article.isConnected) return;
    this.isStarted = true;
    this.article.classList.add(SOURCE_CLASS);
    registerPhysicalElementPageResolver(this.pageResolverFn);
    registerWriterCommentBeforeMutateHook(this.commentBeforeMutateFn);
    this.observer.observe(this.article, { childList: true, subtree: true, characterData: true, attributes: true });
    this.bindEvents();
    this.unsubscribeLocale = onLocaleChange(() => {
      if (this.isDestroyed) return;
      this.input.setAttribute("aria-label", t("writer.pageView.ariaDocumentBody"));
      if (this.hfZone) this.setHeaderFooterEditing(this.hfZone, false);
      this.requestRelayout();
    });
    void this.startAsync();
  }

  public destroy(): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.observer.disconnect();
    registerPhysicalElementPageResolver(null);
    registerWriterCommentBeforeMutateHook(null);
    if (this.relayoutFrame) window.cancelAnimationFrame(this.relayoutFrame);
    this.onWindowMouseUp();
    document.removeEventListener("selectionchange", this.onDocumentSelectionChange);
    this.unsubscribeFind?.();
    this.unsubscribeLocale?.();
    this.article.classList.remove(SOURCE_CLASS);
    if (this.lastObjectFocus) this.host.onObjectFocus(null);
    this.layoutCache.clear();
    this.measurer.clearCache();
    this.frame.remove();
  }

  public isViewDestroyed(): boolean {
    return this.isDestroyed;
  }

  public getLayoutCacheSize(): number {
    return this.layoutCache.size;
  }

  public focus(): void {
    this.input.focus({ preventScroll: true });
  }

  public getPageCount(): number {
    return this.index?.pageCount ?? 0;
  }

  public editHeaderFooter(zone: HeaderFooterZone | null): void {
    if (zone !== null && this.isStructureOrHeaderFooterLocked()) return;
    if (zone === this.hfZone) {
      if (zone) this.root.querySelector<HTMLInputElement>(`.wo-typo-hf-field[data-zone="${zone}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (zone && this.hfZone === null) this.hfPageIndex = this.hfPageForCommand();
    this.setHeaderFooterEditing(zone, false);
  }

  public getCaretPosition(): TypoViewPosition | null {
    return this.focusPos ? { ...this.focusPos } : null;
  }

  public isImeComposing(): boolean {
    return this.isComposing;
  }

  public getActiveSourceBlockElement(): Element | null {
    const blockIdx = this.objSel ? this.objSel.block : this.focusPos?.block ?? null;
    if (blockIdx === null) return null;
    let curEl: Element | null = this.sources.blocks[blockIdx]?.source ?? null;
    while (curEl && curEl.parentElement && curEl.parentElement !== this.article) {
      curEl = curEl.parentElement;
    }
    return curEl && curEl.parentElement === this.article ? curEl : null;
  }

  public getCursorPageAndLine(): { currentPage: number; totalPages: number; currentLine: number; totalLines: number } {
    const totalPages = this.index?.pageCount ?? 1;
    const totalLines = this.index?.lines.length ?? 0;
    if (!this.index || !this.focusPos) return { currentPage: 1, totalPages, currentLine: 1, totalLines };
    const lineItem = resolveCaretLine(this.index, this.focusPos);
    return {
      currentPage: (lineItem?.pageIndex ?? 0) + 1,
      totalPages,
      currentLine: (lineItem?.index ?? 0) + 1,
      totalLines
    };
  }

  public jumpToPage(oneBasedPage: number): number {
    if (!this.index || this.index.pageCount === 0) return 1;
    const targetIdx = Math.max(0, Math.min(this.index.pageCount - 1, Math.round(oneBasedPage) - 1));
    const pageLines = this.index.linesByPage[targetIdx] ?? [];
    if (pageLines.length > 0) {
      this.collapseTo({ block: pageLines[0].block, offset: pageLines[0].startOffset });
    }
    this.pageEls[targetIdx]?.scrollIntoView({ block: "start", behavior: "smooth" });
    this.input.focus({ preventScroll: true });
    return targetIdx + 1;
  }

  public jumpToLine(oneBasedLine: number): number {
    if (!this.index || this.index.lines.length === 0) return 1;
    const lineIdx = Math.max(0, Math.min(this.index.lines.length - 1, Math.round(oneBasedLine) - 1));
    const targetLine = this.index.lines[lineIdx];
    this.collapseTo({ block: targetLine.block, offset: targetLine.startOffset });
    this.scrollCaretIntoView();
    this.input.focus({ preventScroll: true });
    return lineIdx + 1;
  }

  private jumpToOpaqueSourceBlock(blockIdx: number, node: Node): boolean {
    const targetEl = node instanceof HTMLElement ? node : node.parentElement;
    if (!targetEl) return false;
    const located = this.locateClone(blockIdx, node);
    const sourceRoot = this.sources.blocks[blockIdx]?.source;
    const cellHost = targetEl.closest<HTMLElement>("td, th");
    if (cellHost && sourceRoot?.contains(cellHost)) {
      this.setObjectSelection({ block: blockIdx, anchor: { node: targetEl, offset: 0 }, focus: { node: targetEl, offset: 0 }, object: null });
    } else {
      this.selectObjectNode(blockIdx, targetEl);
    }
    const mappedInClone = located && sourceRoot ? mapNodeBetween(sourceRoot, located.clone, node) : null;
    const mappedEl = mappedInClone ? elementOf(mappedInClone) : null;
    const fallbackPageIdx = Math.max(0, (resolveSourceNodePageNumber(this.index, this.sources, node) ?? 1) - 1);
    const scrollTarget = mappedEl ?? located?.clone ?? located?.pageEl ?? this.pageEls[fallbackPageIdx] ?? this.pageEls[0];
    scrollTarget?.scrollIntoView({ block: "center", inline: "nearest" });
    this.input.focus({ preventScroll: true });
    return true;
  }

  public jumpToSourceNode(node: Node): boolean {
    if (!this.index || !this.article.contains(node)) return false;
    const blockIdx = findSourceBlockIndex(this.sources, node);
    if (blockIdx !== null && this.sources.blocks[blockIdx]?.kind === "opaque") {
      return this.jumpToOpaqueSourceBlock(blockIdx, node);
    }
    const pos = domPointToTypoPosition(this.sources, { node, offset: 0 });
    if (!pos) return false;
    this.collapseTo(pos);
    this.scrollCaretIntoView();
    this.input.focus({ preventScroll: true });
    return true;
  }

  private async loadMissingFonts(blocks: TypoFlowBlock[]): Promise<boolean> {
    const missing = collectFlowFontFamilies(blocks).filter((focusItem2) => !this.requestedFonts.has(focusItem2));
    if (missing.length === 0) return false;
    missing.forEach((focusItem3) => this.requestedFonts.add(focusItem3));
    await ensureTypoFontsLoaded(missing);
    if (this.isDestroyed || typeof document === "undefined") return false;
    // 新字体到位后旧的字宽缓存与段落排版缓存都失效。
    this.measurer = new CanvasTypoMeasurer();
    this.layoutCache.clear();
    return true;
  }

  private renderPages(pages: TypoPage[], layoutEnv: TypoLayoutEnvironment): void {
    const deco: TypoPageDecorations = { ...this.host.getDecorations(), watermarkText: readWatermarkText(this.article), showCropMarks: true };
    const decoKey = JSON.stringify([deco, layoutEnv.section]);
    const lineNumbers = computeTypoLineNumbers(pages, deco.lineNumbering);
    pages.forEach((page, i) => {
      const pageLineNumbers = lineNumbers?.[i] ?? null;
      const sig = `${signatureOfPage(page, pages.length, decoKey)}|${JSON.stringify(pageLineNumbers)}`;
      if (this.pageSigs[i] === sig && this.pageEls[i]) return;
      const el = renderTypoPage(page, pages.length, layoutEnv, deco, pageLineNumbers);
      el.dataset.pageIndex = String(i);
      el.querySelectorAll("[contenteditable]").forEach((nodeItem) => nodeItem.removeAttribute("contenteditable"));
      const overlay = document.createElement("div");
      overlay.className = "wo-typo-page-overlay";
      el.appendChild(overlay);
      this.bindPageInteractiveClones(el);
      if (this.pageEls[i]) this.pageEls[i].replaceWith(el);
      else this.pagesHost.appendChild(el);
      this.pageEls[i] = el;
      this.pageSigs[i] = sig;
    });
    for (let i = pages.length; i < this.pageEls.length; i += 1) this.pageEls[i].remove();
    this.pageEls = this.pageEls.slice(0, pages.length);
    this.pageSigs = this.pageSigs.slice(0, pages.length);
  }

  private bindCloneCheckboxGuard(pageEl: HTMLElement): void {
    pageEl.querySelectorAll<HTMLInputElement>("input[type='checkbox']").forEach((cloneChk) => {
      const resolveSrcCheckbox = (): HTMLInputElement | null => {
        const ctx = this.cloneContext(cloneChk);
        if (ctx) {
          const mapped = mapNodeBetween(ctx.clone, ctx.source, cloneChk);
          return mapped instanceof HTMLInputElement ? mapped : null;
        }
        const lineBox = cloneChk.closest<HTMLElement>("[data-typo-block]");
        const blockIdx = lineBox ? Number.parseInt(lineBox.dataset.typoBlock ?? "-1", 10) : -1;
        const srcBlock = blockIdx >= 0 ? this.sources.blocks[blockIdx]?.source : null;
        return srcBlock?.querySelector<HTMLInputElement>("input[type='checkbox']") ?? null;
      };
      cloneChk.addEventListener("click", (clickEv) => {
        const srcChk = resolveSrcCheckbox();
        if (this.isBlockedByDocProtection(srcChk)) {
          clickEv.preventDefault();
          clickEv.stopPropagation();
          if (srcChk) cloneChk.checked = srcChk.checked;
          return;
        }
        if (srcChk) {
          this.host.onBeforeUserMutate?.();
          srcChk.checked = cloneChk.checked;
          if (cloneChk.checked) srcChk.setAttribute("checked", "");
          else srcChk.removeAttribute("checked");
          this.host.onContentMutated();
        }
      });
    });
  }

  private bindPageInteractiveClones(pageEl: HTMLElement): void {
    this.bindCloneCheckboxGuard(pageEl);
    pageEl.querySelectorAll<HTMLElement>(".wo-typo-opaque[data-wo-ink]").forEach((cloneInk) => {
      const blockIdx = Number.parseInt(cloneInk.dataset.typoBlock ?? "-1", 10);
      const srcEl = blockIdx >= 0 ? this.sources.blocks[blockIdx]?.source : undefined;
      if (srcEl) {
        bindPageViewInkCloneSurface(cloneInk, srcEl, () => {
          if (this.isStructureOrHeaderFooterLocked()) return;
          this.host.onContentMutated();
          this.requestRelayout();
        });
      }
    });
    pageEl.querySelectorAll<HTMLElement>(".wo-typo-footnote-item").forEach((fnItem) => {
      fnItem.addEventListener("mousedown", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        if (this.isStructureOrHeaderFooterLocked()) return;
        const fnId = fnItem.dataset.footnoteId ?? "";
        const supEl = fnId ? this.article.querySelector<HTMLElement>(`sup[data-wo-footnote-ref="${CSS.escape(fnId)}"]`) : null;
        if (supEl) {
          openEditNoteContentDialog(this.article, supEl, () => {
            this.host.onContentMutated();
            this.relayout();
          });
        }
      });
    });
  }

  private clampPosition(pos: TypoViewPosition | null): TypoViewPosition | null {
    if (!this.index) return null;
    if (!pos) return documentStart(this.index);
    if (this.index.linesByBlock.has(pos.block)) {
      const len = paragraphLength(this.index, pos.block);
      return pos.offset > len ? { block: pos.block, offset: len } : pos;
    }
    const after = this.index.paragraphBlocks.find((boundVal) => boundVal > pos.block);
    if (after !== undefined) return { block: after, offset: 0 };
    return documentEnd(this.index);
  }

  private trimLayoutCacheToCap(blockCount: number): void {
    const maxCap = Math.min(MAX_TYPO_PAGEVIEW_LAYOUT_CACHE, Math.max(64, blockCount * LAYOUT_CACHE_SLACK));
    while (this.layoutCache.size > maxCap) {
      const oldestKey = this.layoutCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.layoutCache.delete(oldestKey);
    }
  }

  private reconcilePostRelayoutSelection(): void {
    this.focusPos = this.clampPosition(this.focusPos);
    this.anchor = this.anchor ? this.clampPosition(this.anchor) : this.focusPos;
    if (this.objSel && (!this.article.contains(this.objSel.focus.node) || !this.article.contains(this.objSel.anchor.node))) {
      this.leaveObjectMode();
    }
    if (!this.focusPos && !this.objSel) {
      this.applyOpaqueOnlyFallbackSelection(false);
    }
  }

  private relayout(): void {
    if (this.isDestroyed || typeof window === "undefined" || !this.article.isConnected) return;
    if (this.isComposing) {
      // 组字期间不重排 (输入法窗口位置与组字框保持不动)，上屏后补做。
      this.shouldRelayoutAfterComposition = true;
      return;
    }
    this.shouldRelayoutAfterComposition = false;
    this.observer.takeRecords();
    const blocks = extractTypoFlowFromPage(this.article);
    this.sources = buildBlockSourceIndex(blocks);
    const baseSetup = this.host.getPageSetup();
    const rawTabAttr = Number.parseInt(this.article.dataset.woDefaultTabStopTw ?? "", 10);
    const effectiveSetup = Number.isFinite(rawTabAttr) && rawTabAttr > 0 && !baseSetup.defaultTabStopTw
      ? { ...baseSetup, defaultTabStopTw: rawTabAttr }
      : baseSetup;
    this.env = { ...createWriterTypoEnvironment(effectiveSetup, this.measurer), paragraphLayoutCache: this.layoutCache };
    const pages = paginateTypoFlow(blocks, this.env);
    this.trimLayoutCacheToCap(blocks.length);
    this.index = buildTypoViewIndex(pages, this.env);
    this.renderPages(pages, this.env);
    syncArticleModesToPageView(this.article, this.root);
    this.root.dataset.pageCount = String(pages.length);
    this.root.dataset.ready = "1";
    this.updateFrameSize();
    if (this.hfZone && this.hfPageIndex >= pages.length) this.hfPageIndex = pages.length - 1;
    this.renderReviewRail();
    this.reconcilePostRelayoutSelection();
    this.paintSelection();
    this.syncRulerVisibility();
    void this.loadMissingFonts(blocks).then((changed) => {
      if (changed) this.relayout();
    });
  }

  public flushLayoutNow(): void {
    if (this.isDestroyed) return;
    if (this.relayoutFrame) {
      window.cancelAnimationFrame(this.relayoutFrame);
      this.relayoutFrame = 0;
    }
    this.relayout();
  }

  public requestRelayout(): void {
    if (this.relayoutFrame || this.isDestroyed) return;
    this.relayoutFrame = window.requestAnimationFrame(() => {
      this.relayoutFrame = 0;
      this.relayout();
      this.adoptSourceSelectionIfFocused();
    });
  }

  private updateFrameSize(): void {
    if (!this.index) return;
    const metrics = computePageMetrics(this.index, PAGE_GAP_PX, this.gridColumns);
    const isMultiCol = this.gridColumns > 1;
    this.pagesHost.classList.toggle("is-multi-column-grid", isMultiCol);
    this.pagesHost.style.width = isMultiCol ? `${metrics.maxWidthPx}px` : "";
    this.pagesHost.style.height = isMultiCol ? `${Math.max(120, metrics.totalHeightPx)}px` : "";
    this.pageEls.forEach((pageEl, idx) => {
      const box = metrics.boxes[idx];
      if (isMultiCol && box) {
        pageEl.style.position = "absolute";
        pageEl.style.left = `${box.leftPx}px`;
        pageEl.style.top = `${box.topPx}px`;
      } else {
        pageEl.style.removeProperty("position");
        pageEl.style.removeProperty("left");
        pageEl.style.removeProperty("top");
      }
    });
    this.frame.style.width = `${metrics.maxWidthPx * this.zoom}px`;
    this.frame.style.height = `${Math.max(120, metrics.totalHeightPx) * this.zoom}px`;
    this.root.style.transform = this.zoom === 1 ? "" : `scale(${this.zoom})`;
    this.root.dataset.zoom = String(this.zoom);
    this.root.dataset.gridCols = String(this.gridColumns);
  }

  public setZoom(scale: number): void {
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    this.updateFrameSize();
  }

  public setGridColumns(cols: number): void {
    const nextCols = Math.max(1, Math.min(6, Math.round(cols)));
    if (this.gridColumns === nextCols) return;
    this.gridColumns = nextCols;
    this.updateFrameSize();
    this.renderReviewRail();
    this.paintSelection();
  }

  public getGridColumns(): number {
    return this.gridColumns;
  }

  public getPageNumberOfNode(targetNode: Node): number | null {
    return resolveSourceNodePageNumber(this.index, this.sources, targetNode);
  }

  private rectToStyle(el: HTMLElement, rowIdx: TypoViewRect): void {
    el.style.left = `${twipsToCssPx(rowIdx.leftTw)}px`;
    el.style.top = `${twipsToCssPx(rowIdx.topTw)}px`;
    el.style.width = `${twipsToCssPx(rowIdx.widthTw)}px`;
    el.style.height = `${twipsToCssPx(rowIdx.heightTw)}px`;
  }

  private pxRectToStyle(el: HTMLElement, rowIdx2: PagePxRect): void {
    el.style.left = `${rowIdx2.left}px`;
    el.style.top = `${rowIdx2.top}px`;
    el.style.width = `${rowIdx2.width}px`;
    el.style.height = `${rowIdx2.height}px`;
  }

  private overlayOf(pageIndex: number): HTMLElement | null {
    return this.pageEls[pageIndex]?.querySelector<HTMLElement>(".wo-typo-page-overlay") ?? null;
  }

  private placeInputLayer(pageIndex: number, leftPx: number, topPx: number, heightPx: number, font: InputFont): void {
    if (!this.index) return;
    const sec = (resolvePageEnvAt(this.index, pageIndex) ?? this.index.env).section;
    const pageWidthPx = twipsToCssPx(sec.pageWidthTw);
    this.input.style.left = `${this.pageLeftPx(pageIndex) + leftPx}px`;
    this.input.style.top = `${this.pageTopPx(pageIndex) + topPx}px`;
    this.input.style.height = `${heightPx}px`;
    this.input.style.lineHeight = `${heightPx}px`;
    this.input.style.fontFamily = font.family;
    this.input.style.fontSize = `${font.sizePx}px`;
    this.input.style.fontWeight = font.weight;
    this.input.style.fontStyle = font.style;
    this.input.style.width = `${Math.max(40, pageWidthPx - leftPx)}px`;
  }

  private appendCaret(pageIndex: number, rect: PagePxRect, hidden: boolean): HTMLElement | null {
    const caret = document.createElement("div");
    caret.className = hidden ? "wo-typo-caret is-hidden" : "wo-typo-caret";
    this.pxRectToStyle(caret, rect);
    this.overlayOf(pageIndex)?.appendChild(caret);
    return caret;
  }

  private paintTextSelection(): void {
    if (!this.index || !this.focusPos) return;
    const hasSelectionExtent = Boolean(
      this.anchor && (comparePositions(this.anchor, this.focusPos) !== 0 || this.selectedOpaqueEdgeSpan)
    );
    const sel = hasSelectionExtent && this.anchor
      ? selectionRects(this.index, this.anchor, this.focusPos, this.selectedOpaqueEdgeSpan)
      : [];
    for (const rowIdx3 of sel) {
      const box = document.createElement("div");
      box.className = "wo-typo-sel";
      this.rectToStyle(box, rowIdx3);
      this.overlayOf(rowIdx3.pageIndex)?.appendChild(box);
    }
    const geo = caretGeometry(this.index, this.focusPos);
    if (!geo) return;
    const caretRect = { left: twipsToCssPx(geo.leftTw), top: twipsToCssPx(geo.topTw), width: 1, height: twipsToCssPx(geo.heightTw) };
    this.appendCaret(geo.pageIndex, caretRect, sel.length > 0);
    const font = { family: geo.face.cssFamily, sizePx: twipsToCssPx(geo.fontSizeTw), weight: String(geo.face.weight), style: geo.face.italic ? "italic" : "normal" };
    this.placeInputLayer(geo.pageIndex, caretRect.left, caretRect.top, caretRect.height, font);
    this.root.dataset.mode = "text";
    this.root.dataset.caret = `${this.focusPos.block}:${this.focusPos.offset}`;
    this.root.dataset.selection = this.anchor ? `${this.anchor.block}:${this.anchor.offset}-${this.focusPos.block}:${this.focusPos.offset}` : "";
  }

  private paintSelection(): void {
    for (let i = 0; i < this.pageEls.length; i += 1) {
      this.overlayOf(i)?.replaceChildren();
    }
    this.paintFindHighlights();
    if (this.objSel && this.paintObjectSelection(this.objSel)) {
      this.syncRulerVisibility();
      return;
    }
    if (this.objSel) this.leaveObjectMode();
    this.paintTextSelection();
    paintParagraphModeHandles({
      article: this.article,
      index: this.index,
      focusPos: this.focusPos,
      sources: this.sources,
      overlayOf: (pageIndex) => this.overlayOf(pageIndex),
      onToggleParaLayout: () => {
        this.host.onExecuteCommand?.("ShowHideTextOctopusInHomeTab");
        this.relayout();
      },
      onInsertParagraphAfter: (srcBlock) => {
        const nextPara = document.createElement("p");
        nextPara.innerHTML = "<br>";
        srcBlock.after(nextPara);
        this.host.onContentMutated();
        this.relayout();
        this.jumpToSourceNode(nextPara);
      }
    });
    this.syncRulerVisibility();
  }

  private rectsOfSourceRange(range: Range): Array<{ pageIndex: number; rect: PagePxRect }> {
    if (!this.index) return [];
    const block = findSourceBlockIndex(this.sources, range.startContainer);
    const source = block === null ? undefined : this.sources.blocks[block]?.source;
    if (block !== null && source && this.sources.blocks[block].kind === "opaque") {
      const located = this.locateClone(block, range.startContainer);
      const seriesItem2 = located && mapPointBetween(source, located.clone, { node: range.startContainer, offset: range.startOffset });
      const elemItem = located && mapPointBetween(source, located.clone, { node: range.endContainer, offset: range.endOffset });
      if (!located || !seriesItem2 || !elemItem) return [];
      return measureRangeInClone(seriesItem2, elemItem, located.pageEl).map((rect) => ({ pageIndex: located.pageIndex, rect }));
    }
    const anchorPos2 = domPointToTypoPosition(this.sources, { node: range.startContainer, offset: range.startOffset });
    const boundVal2 = domPointToTypoPosition(this.sources, { node: range.endContainer, offset: range.endOffset });
    if (!anchorPos2 || !boundVal2) return [];
    return selectionRects(this.index, anchorPos2, boundVal2).map((rowIdx4) => ({
      pageIndex: rowIdx4.pageIndex,
      rect: { left: twipsToCssPx(rowIdx4.leftTw), top: twipsToCssPx(rowIdx4.topTw), width: twipsToCssPx(rowIdx4.widthTw), height: twipsToCssPx(rowIdx4.heightTw) }
    }));
  }

  private paintFindHighlights(): void {
    this.findSnapshot.ranges.forEach((range, i) => {
      const isActive = i === this.findSnapshot.activeIndex;
      for (const { pageIndex, rect } of this.rectsOfSourceRange(range)) {
        const mark = document.createElement("div");
        mark.className = isActive ? "wo-typo-find is-active" : "wo-typo-find";
        this.pxRectToStyle(mark, rect);
        this.overlayOf(pageIndex)?.appendChild(mark);
      }
    });
  }

  private pageTopPx(pageIndex: number): number {
    if (!this.index) return 0;
    const metrics = computePageMetrics(this.index, PAGE_GAP_PX, this.gridColumns);
    return metrics.boxes[pageIndex]?.topPx ?? 0;
  }

  private pageLeftPx(pageIndex: number): number {
    if (!this.index) return 0;
    const metrics = computePageMetrics(this.index, PAGE_GAP_PX, this.gridColumns);
    return metrics.boxes[pageIndex]?.leftPx ?? 0;
  }

  private selectSourceNodeContents(node: HTMLElement): void {
    const anchorPos3 = domPointToTypoPosition(this.sources, { node, offset: 0 });
    const boundVal3 = domPointToTypoPosition(this.sources, { node, offset: node.childNodes.length });
    if (!anchorPos3 || !boundVal3) return;
    this.input.focus({ preventScroll: true });
    this.setSelection(anchorPos3, boundVal3);
    this.scrollCaretIntoView();
  }

  private renderReviewRail(): void {
    this.root.querySelector(`.${REVIEW_RAIL_CLASS}`)?.remove();
    if (!this.index || !this.article.querySelector(REVISION_SELECTOR)) return;
    registerWriterCommentBeforeMutateHook(this.commentBeforeMutateFn);
    const cards = buildWriterReviewCards(this.article, () => this.host.onContentMutated());
    if (cards.length === 0) return;
    const allowRevisionDecision = checkActiveEditorCommandAllowed("writer", "acceptchange", false).allowed;
    const metrics = computePageMetrics(this.index, PAGE_GAP_PX, this.gridColumns);
    const rail = document.createElement("aside");
    rail.className = REVIEW_RAIL_CLASS;
    rail.style.left = `${metrics.maxWidthPx + REVIEW_RAIL_GAP_PX}px`;
    this.root.appendChild(rail);
    let nextFreeTop = 0;
    for (const { node, card } of cards) {
      if (!allowRevisionDecision) {
        card.querySelectorAll(".wo-rev-card-actions").forEach((actionRow) => actionRow.remove());
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      const hit = this.rectsOfSourceRange(range)[0];
      const top = Math.max(hit ? this.pageTopPx(hit.pageIndex) + hit.rect.top : nextFreeTop, nextFreeTop);
      card.style.top = `${top}px`;
      card.addEventListener("click", () => {
        if (this.article.contains(node)) this.selectSourceNodeContents(node);
      });
      rail.appendChild(card);
      nextFreeTop = top + card.offsetHeight + REVIEW_CARD_GAP_PX;
    }
  }

  private readonly onFindMatchesChanged = (snapshot: WriterFindMatchSnapshot): void => {
    this.findSnapshot = snapshot;
    // 编辑过程中 (替换、键入) 由随后的重排统一重绘。
    if (this.isRunningSourceAction || !this.index) return;
    this.paintSelection();
    if (snapshot.shouldScroll) this.root.querySelector(".wo-typo-find.is-active")?.scrollIntoView({ block: "center", inline: "nearest" });
  };

  private scrollCaretIntoView(): void {
    const target = this.root.querySelector<HTMLElement>(".wo-typo-caret:not(.is-hidden), .wo-typo-objframe, .wo-typo-caret");
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private resolveOpaqueEdgeDomPoint(blockIdx: number, isEnd: boolean): DomPoint | null {
    const sourceEl = this.sources.blocks[blockIdx]?.source;
    const parent = sourceEl?.parentNode;
    if (!sourceEl || !parent) return null;
    const childIdx = Array.prototype.indexOf.call(parent.childNodes, sourceEl);
    return childIdx >= 0 ? { node: parent, offset: isEnd ? childIdx + 1 : childIdx } : null;
  }

  private currentSourceRange(): Range | null {
    if (this.objSel) return domRangeBetween(this.objSel.anchor, this.objSel.focus);
    if (!this.anchor || !this.focusPos) return null;
    const [startPos, endPos] = orderPositions(this.anchor, this.focusPos);
    const range = typoRangeToDomRange(this.sources, startPos, endPos);
    if (!range || !this.selectedOpaqueEdgeSpan) return range;
    if (this.selectedOpaqueEdgeSpan.minBlock < startPos.block) {
      const startEdge = this.resolveOpaqueEdgeDomPoint(this.selectedOpaqueEdgeSpan.minBlock, false);
      if (startEdge) range.setStart(startEdge.node, startEdge.offset);
    }
    if (this.selectedOpaqueEdgeSpan.maxBlock > endPos.block) {
      const endEdge = this.resolveOpaqueEdgeDomPoint(this.selectedOpaqueEdgeSpan.maxBlock, true);
      if (endEdge) range.setEnd(endEdge.node, endEdge.offset);
    }
    return range;
  }

  private syncSourceRange(): void {
    this.host.onSelectionChange(this.currentSourceRange());
  }

  private clearAllCellSelectionMarks(): void {
    this.article.querySelectorAll("[data-wo-cell-selected]").forEach((el) => el.removeAttribute("data-wo-cell-selected"));
    this.pagesHost.querySelectorAll("[data-wo-cell-selected]").forEach((el) => el.removeAttribute("data-wo-cell-selected"));
  }

  private resolveOpaqueFallbackObjectSelection(): ObjectSelection | null {
    const idx = this.sources.blocks.findIndex((blk) => blk.kind === "opaque" && Boolean(blk.source));
    const srcEl = idx >= 0 ? this.sources.blocks[idx]?.source : undefined;
    if (!srcEl) return null;
    const firstCell = srcEl instanceof HTMLTableElement
      ? srcEl.querySelector<HTMLTableCellElement>("td, th")
      : srcEl.querySelector<HTMLTableCellElement>("table td, table th");
    if (firstCell) {
      return { block: idx, anchor: { node: firstCell, offset: 0 }, focus: { node: firstCell, offset: 0 }, object: null };
    }
    const selectable = findSelectableWriterObject(srcEl) ?? srcEl;
    const pts = nodeSelectionOf(selectable);
    if (pts) return { block: idx, anchor: pts[0], focus: pts[1], object: selectable };
    return { block: idx, anchor: { node: srcEl, offset: 0 }, focus: { node: srcEl, offset: 0 }, object: null };
  }

  private applyOpaqueOnlyFallbackSelection(shouldPaint: boolean): boolean {
    if (!this.index || this.focusPos || this.objSel) return false;
    const fallbackSel = this.resolveOpaqueFallbackObjectSelection();
    if (!fallbackSel) return false;
    if (shouldPaint) {
      this.setObjectSelection(fallbackSel);
      return true;
    }
    this.objSel = fallbackSel;
    this.syncSourceRange();
    const target = this.objectFocusTarget(fallbackSel);
    if (target !== this.lastObjectFocus) {
      this.lastObjectFocus = target;
      this.host.onObjectFocus(target);
    }
    return true;
  }

  private leaveObjectMode(): void {
    this.objSel = null;
    this.clearAllCellSelectionMarks();
    if (this.lastObjectFocus) {
      this.lastObjectFocus = null;
      this.host.onObjectFocus(null);
    }
  }

  private setSelection(
    nextAnchor: TypoViewPosition,
    nextFocus: TypoViewPosition,
    keepGoalX = false,
    opaqueSpan?: TypoOpaqueSelectionSpan
  ): void {
    this.leaveObjectMode();
    this.anchor = nextAnchor;
    this.focusPos = nextFocus;
    this.selectedOpaqueEdgeSpan = opaqueSpan;
    if (!keepGoalX) this.goalX = null;
    this.paintSelection();
    this.syncSourceRange();
  }

  private collapseTo(pos: TypoViewPosition, keepGoalX = false): void {
    this.setSelection(pos, pos, keepGoalX);
  }

  private hasSelection(): boolean {
    if (this.objSel) return compareDomPoints(this.objSel.anchor, this.objSel.focus) !== 0;
    if (this.selectedOpaqueEdgeSpan) return true;
    return !!this.anchor && !!this.focusPos && comparePositions(this.anchor, this.focusPos) !== 0;
  }

  private locateClone(
    block: number,
    targetSourceNode?: Node
  ): { clone: HTMLElement; pageEl: HTMLElement; pageIndex: number } | null {
    const candidates = Array.from(this.pagesHost.querySelectorAll<HTMLElement>(`.wo-typo-opaque[data-typo-block="${block}"]`));
    if (candidates.length === 0) return null;
    const sourceRoot = this.sources.blocks[block]?.source;
    let picked = candidates[0];
    if (candidates.length > 1 && targetSourceNode && sourceRoot) {
      for (const cand of candidates) {
        const mapped = mapNodeBetween(sourceRoot, cand, targetSourceNode);
        if (!mapped) continue;
        const mappedEl = elementOf(mapped);
        const mappedRow = mappedEl?.closest<HTMLElement>("tr");
        if (mappedRow ? mappedRow.style.display !== "none" : mappedEl?.style.display !== "none") {
          picked = cand;
          break;
        }
      }
    }
    const pageEl = picked.closest<HTMLElement>(".wo-typo-page");
    if (!pageEl) return null;
    return { clone: picked, pageEl, pageIndex: Number(pageEl.dataset.pageIndex) };
  }

  private objectFocusTarget(sel: ObjectSelection): HTMLElement | null {
    if (sel.object) return sel.object;
    const el = elementOf(sel.focus.node);
    return el?.closest<HTMLElement>("td, th") ?? el;
  }

  private setObjectSelection(sel: ObjectSelection): void {
    this.objSel = sel;
    this.goalX = null;
    // 正文位置记为对象之后最近的段落，对象被删除时光标落在那里。
    this.focusPos = this.clampPosition({ block: sel.block, offset: 0 });
    this.anchor = this.focusPos;
    this.paintSelection();
    this.syncSourceRange();
    const target = this.objectFocusTarget(sel);
    if (target !== this.lastObjectFocus) {
      this.lastObjectFocus = target;
      this.host.onObjectFocus(target);
    }
  }

  private fontOfElement(el: Element): InputFont {
    const cs = window.getComputedStyle(el);
    return { family: cs.fontFamily, sizePx: Number.parseFloat(cs.fontSize) || 14, weight: cs.fontWeight, style: cs.fontStyle };
  }

  private paintObjectFrame(cloneObj: HTMLElement, pageEl: HTMLElement, pageIndex: number): void {
    const rect = elementRectInPage(cloneObj, pageEl);
    const frame = document.createElement("div");
    frame.className = "wo-typo-objframe";
    this.pxRectToStyle(frame, rect);
    for (const grip of OBJECT_GRIPS) {
      const handle = document.createElement("div");
      handle.className = `wo-typo-objgrip grip-${grip}`;
      handle.dataset.grip = grip;
      handle.style.left = grip.endsWith("w") ? "0" : "100%";
      handle.style.top = grip.startsWith("n") ? "0" : "100%";
      frame.appendChild(handle);
    }
    this.overlayOf(pageIndex)?.appendChild(frame);
    this.placeInputLayer(pageIndex, rect.left, rect.top, OBJECT_INPUT_HEIGHT_PX, this.fontOfElement(cloneObj));
  }

  private paintObjectText(sel: ObjectSelection, clone: HTMLElement, source: HTMLElement, pageEl: HTMLElement, pageIndex: number): boolean {
    const cf = mapPointBetween(source, clone, sel.focus);
    const ca = mapPointBetween(source, clone, sel.anchor);
    if (!cf || !ca) return false;
    const isCollapsed = compareDomPoints(sel.anchor, sel.focus) === 0;
    let paintedRangeCount = 0;
    if (!isCollapsed) {
      const [s, e] = compareDomPoints(ca, cf) <= 0 ? [ca, cf] : [cf, ca];
      const measuredRects = measureRangeInClone(s, e, pageEl);
      paintedRangeCount = measuredRects.length;
      for (const rowIdx5 of measuredRects) {
        const box = document.createElement("div");
        box.className = "wo-typo-sel";
        this.pxRectToStyle(box, rowIdx5);
        this.overlayOf(pageIndex)?.appendChild(box);
      }
    }
    const caret = measureCaretInClone(cf, pageEl);
    if (!caret) return false;
    const caretRect = { ...caret.rect, width: 1 };
    this.appendCaret(pageIndex, caretRect, !isCollapsed && paintedRangeCount > 0);
    this.placeInputLayer(pageIndex, caretRect.left, caretRect.top, caretRect.height, this.fontOfElement(caret.styleHost));
    return true;
  }

  private syncTableCloneSelectedMarks(block: number, source: HTMLTableElement): void {
    const srcCells = Array.from(source.querySelectorAll<HTMLTableCellElement>("td, th"));
    const clones = Array.from(
      this.pagesHost.querySelectorAll<HTMLTableElement>(`.wo-typo-opaque[data-typo-block="${block}"]`)
    );
    for (const cloneTbl of clones) {
      const realCells = Array.from(
        cloneTbl.querySelectorAll<HTMLTableCellElement>("td:not([data-typo-span-pad='1']), th:not([data-typo-span-pad='1'])")
      );
      realCells.forEach((clnTd, idx) => {
        if (srcCells[idx]?.getAttribute("data-wo-cell-selected") === "1") clnTd.setAttribute("data-wo-cell-selected", "1");
        else clnTd.removeAttribute("data-wo-cell-selected");
      });
      const padCells = Array.from(
        cloneTbl.querySelectorAll<HTMLTableCellElement>("td[data-typo-span-pad='1'], th[data-typo-span-pad='1']")
      );
      for (const padTd of padCells) {
        const originCell = resolveSpanPadOriginCell(padTd, source);
        if (originCell?.getAttribute("data-wo-cell-selected") === "1") padTd.setAttribute("data-wo-cell-selected", "1");
        else padTd.removeAttribute("data-wo-cell-selected");
      }
    }
  }

  private paintObjectSelection(sel: ObjectSelection): boolean {
    if (!this.article.contains(sel.focus.node) || !this.article.contains(sel.anchor.node)) return false;
    const block = findSourceBlockIndex(this.sources, sel.focus.node);
    const source = block === null ? undefined : this.sources.blocks[block]?.source;
    if (block === null || !source || this.sources.blocks[block].kind !== "opaque") return false;
    sel.block = block;
    const located = this.locateClone(block, sel.focus.node);
    if (!located) return false;
    const { clone, pageEl, pageIndex } = located;
    this.root.dataset.mode = sel.object ? "object" : "object-text";
    this.root.dataset.caret = `obj:${block}`;
    if (sel.object) {
      const cloneObj = mapNodeBetween(source, clone, sel.object);
      if (!(cloneObj instanceof HTMLElement)) return false;
      this.paintObjectFrame(cloneObj, pageEl, pageIndex);
      return true;
    }
    if (source instanceof HTMLTableElement) {
      const aCell = elementOf(sel.anchor.node)?.closest<HTMLTableCellElement>("td, th") ?? null;
      const fCell = elementOf(sel.focus.node)?.closest<HTMLTableCellElement>("td, th") ?? null;
      markTableRectSelectionBetweenCells(source, aCell, fCell);
      this.syncTableCloneSelectedMarks(block, source);
    }
    return this.paintObjectText(sel, clone, source, pageEl, pageIndex);
  }

  private selectObjectNode(block: number, el: HTMLElement): void {
    const pts = nodeSelectionOf(el);
    if (pts) this.setObjectSelection({ block, anchor: pts[0], focus: pts[1], object: el });
  }

  private readSourceSelection(): SourceSelection | null {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) return null;
    if (!this.article.contains(sel.anchorNode) || !this.article.contains(sel.focusNode)) return null;
    const anchorPos4: DomPoint = { node: sel.anchorNode, offset: sel.anchorOffset };
    const focusItem4: DomPoint = { node: sel.focusNode, offset: sel.focusOffset };
    const ab = findSourceBlockIndex(this.sources, anchorPos4.node);
    if (ab !== null && ab === findSourceBlockIndex(this.sources, focusItem4.node) && this.sources.blocks[ab].kind === "opaque") {
      return { kind: "object", sel: { block: ab, anchor: anchorPos4, focus: focusItem4, object: selectedObjectOf(anchorPos4, focusItem4) } };
    }
    const pa = domPointToTypoPosition(this.sources, anchorPos4);
    const pf = domPointToTypoPosition(this.sources, focusItem4);
    if (!pa || !pf) return null;
    const opaqueSpan = findOpaqueEdgeSpan(this.sources, this.article, anchorPos4, focusItem4);
    return { kind: "text", anchor: pa, focus: pf, opaqueSpan };
  }

  private applySourceSelection(picked: SourceSelection | null): void {
    if (!picked) return;
    if (picked.kind === "object") this.setObjectSelection(picked.sel);
    else this.setSelection(picked.anchor, picked.focus, false, picked.opaqueSpan);
  }

  private adoptSourceSelectionIfFocused(): void {
    if (this.isRunningSourceAction || document.activeElement !== this.article) return;
    this.applySourceSelection(this.readSourceSelection());
    this.input.focus({ preventScroll: true });
  }

  private currentSourcePoints(): [DomPoint, DomPoint] | null {
    if (this.objSel) return [this.objSel.anchor, this.objSel.focus];
    if (!this.anchor || !this.focusPos) return null;
    const isForward = comparePositions(this.anchor, this.focusPos) <= 0;
    const [startPos, endPos] = isForward ? [this.anchor, this.focusPos] : [this.focusPos, this.anchor];
    let startPt = typoPositionToDomPoint(this.sources, startPos);
    let endPt = typoPositionToDomPoint(this.sources, endPos);
    if (!startPt || !endPt) return null;
    if (this.selectedOpaqueEdgeSpan) {
      if (this.selectedOpaqueEdgeSpan.minBlock < startPos.block) {
        startPt = this.resolveOpaqueEdgeDomPoint(this.selectedOpaqueEdgeSpan.minBlock, false) ?? startPt;
      }
      if (this.selectedOpaqueEdgeSpan.maxBlock > endPos.block) {
        endPt = this.resolveOpaqueEdgeDomPoint(this.selectedOpaqueEdgeSpan.maxBlock, true) ?? endPt;
      }
    }
    return isForward ? [startPt, endPt] : [endPt, startPt];
  }

  private withSourceSelection(action: (sel: Selection) => void, relayoutAfter: boolean): void {
    const points = this.currentSourcePoints();
    const sel = window.getSelection();
    if (!points || !sel) return;
    const scroller = findScrollParent(this.root);
    const keepTop = scroller?.scrollTop ?? 0;
    this.isRunningSourceAction = true;
    try {
      this.article.focus({ preventScroll: true });
      sel.setBaseAndExtent(points[0].node, points[0].offset, points[1].node, points[1].offset);
      action(sel);
      if (relayoutAfter) this.relayout();
      this.applySourceSelection(this.readSourceSelection());
    } finally {
      this.isRunningSourceAction = false;
      this.input.focus({ preventScroll: true });
      if (scroller) scroller.scrollTop = keepTop;
    }
    this.scrollCaretIntoView();
  }

  private runOnSource(action: () => void): void {
    this.withSourceSelection(() => action(), true);
  }

  private trackedOrNative(inputType: string, data: string | null, native: () => void): void {
    this.runOnSource(() => {
      if (!applyWriterTrackedEdit(this.article, inputType, data, () => this.host.onContentMutated())) native();
    });
  }

  private isNodeInsideFormField(probeNode: Node | null | undefined): boolean {
    if (!probeNode) return false;
    const elem = probeNode instanceof Element ? probeNode : probeNode.parentElement;
    return Boolean(elem?.closest("[data-wo-cc], [data-wo-form-field]"));
  }

  private isStructureOrHeaderFooterLocked(): boolean {
    if (isWriterStructureLockedByPolicy()) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    const snap = getDocProtectionSnapshot();
    if (snap.isEnforced && (snap.mode === "readOnly" || snap.mode === "comments" || snap.mode === "fillingForms")) {
      showCommandExecutionToast(t("writer.protectionPane.blockedToast", { mode: getProtectionModeLabel(snap.mode) }));
      return true;
    }
    return false;
  }

  private isBlockedByDocProtection(explicitTargetNode?: Node | null): boolean {
    let isInsideForm = false;
    if (explicitTargetNode !== undefined) {
      isInsideForm = this.isNodeInsideFormField(explicitTargetNode);
    } else {
      const srcPts = this.currentSourcePoints();
      isInsideForm = Boolean(srcPts && this.isNodeInsideFormField(srcPts[0].node) && this.isNodeInsideFormField(srcPts[1].node));
    }
    if (isWriterBodyEditLockedByPolicy(isInsideForm)) {
      showCommandExecutionToast(t("docspace.editor.readOnlyBadge"));
      return true;
    }
    const snap = getDocProtectionSnapshot();
    if (!isEditActionBlockedByProtection(snap, isInsideForm)) return false;
    showCommandExecutionToast(t("writer.protectionPane.blockedToast", { mode: getProtectionModeLabel(snap.mode) }));
    return true;
  }

  private insertText(text: string): void {
    if (!text || this.isBlockedByDocProtection()) return;
    this.trackedOrNative("insertText", text, () => {
      document.execCommand("insertText", false, text);
      if (text.length === 1) applyAutoCorrectOnSelectionInDom(this.article);
    });
  }

  private moveNatively(move: NativeMove, extend: boolean): void {
    this.withSourceSelection((sel) => {
      for (let i = 0; i < move.repeat; i += 1) sel.modify(extend ? "extend" : "move", move.direction, move.granularity);
    }, false);
  }

  private pageIndexAtClient(clientX: number, clientY: number): number {
    let best = 0;
    let bestDistSq = Number.POSITIVE_INFINITY;
    this.pageEls.forEach((el, i) => {
      const box = el.getBoundingClientRect();
      const dx = clientX < box.left ? box.left - clientX : clientX > box.right ? clientX - box.right : 0;
      const dy = clientY < box.top ? box.top - clientY : clientY > box.bottom ? clientY - box.bottom : 0;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = i;
      }
    });
    return best;
  }

  private hitFromClient(clientX: number, clientY: number): TypoViewPosition | null {
    if (!this.index || this.pageEls.length === 0) return null;
    const pageIndex = this.pageIndexAtClient(clientX, clientY);
    const rowIdx7 = this.pageEls[pageIndex].getBoundingClientRect();
    return hitTestPage(this.index, pageIndex, cssPxToTwips((clientX - rowIdx7.left) / this.zoom), cssPxToTwips((clientY - rowIdx7.top) / this.zoom));
  }

  private extendDrag(pos: TypoViewPosition): void {
    if (!this.drag || !this.index) return;
    const [originStart, originEnd] = this.drag.origin;
    if (this.drag.clicks === 1) {
      this.setSelection(originStart, pos);
      return;
    }
    const unit = this.drag.clicks === 2 ? wordRangeAt(this.index, pos) : paragraphRangeAt(this.index, pos);
    if (comparePositions(pos, originStart) < 0) this.setSelection(originEnd, unit[0]);
    else this.setSelection(originStart, unit[1]);
  }

  private extendObjectDrag(clientX: number, clientY: number): void {
    const obj = this.drag?.object;
    const pt = caretPointFromClient(clientX, clientY);
    if (!obj || !pt) return;
    const hitClone = elementOf(pt.node)?.closest<HTMLElement>(".wo-typo-opaque") ?? null;
    if (!hitClone || !hitClone.isConnected || Number(hitClone.dataset.typoBlock) !== obj.block) return;
    const hitPadCell = elementOf(pt.node)?.closest<HTMLElement>("td[data-typo-span-pad='1'], th[data-typo-span-pad='1']") ?? null;
    let focus: DomPoint | null = null;
    if (hitPadCell && hitClone.contains(hitPadCell)) {
      const originCell = resolveSpanPadOriginCell(hitPadCell, obj.source);
      if (originCell) focus = { node: originCell, offset: 0 };
    } else {
      focus = mapPointBetween(hitClone, obj.source, pt);
    }
    if (focus) this.setObjectSelection({ block: obj.block, anchor: obj.anchor, focus, object: null });
  }

  private autoScrollWhileDragging(clientY: number): void {
    const scroller = findScrollParent(this.root);
    if (!scroller) return;
    const rowIdx8 = scroller.getBoundingClientRect();
    if (clientY < rowIdx8.top + DRAG_SCROLL_EDGE_PX) scroller.scrollTop -= DRAG_SCROLL_STEP_PX;
    else if (clientY > rowIdx8.bottom - DRAG_SCROLL_EDGE_PX) scroller.scrollTop += DRAG_SCROLL_STEP_PX;
  }

  private readonly onWindowMouseMove = (ev: MouseEvent): void => {
    if (!this.drag) return;
    this.autoScrollWhileDragging(ev.clientY);
    if (this.drag.object) {
      this.extendObjectDrag(ev.clientX, ev.clientY);
      return;
    }
    const pos = this.hitFromClient(ev.clientX, ev.clientY);
    if (pos) this.extendDrag(pos);
  };

  private readonly onWindowMouseUp = (): void => {
    const hasWasDragging = this.drag !== null;
    this.drag = null;
    window.removeEventListener("mousemove", this.onWindowMouseMove);
    window.removeEventListener("mouseup", this.onWindowMouseUp);
    if (hasWasDragging && !this.isDestroyed) this.applyFormatPainterToSelection();
  };

  private applyFormatPainterToSelection(): void {
    if (!isWriterFormatPainterActive() || (!this.anchor && !this.objSel)) return;
    if (this.isStructureOrHeaderFooterLocked()) {
      clearFormatPainterState();
      return;
    }
    this.fireRawMutate();
    this.withSourceSelection(() => {
      applyWriterFormatPainterIfActive(this.article, () => this.host.onContentMutated());
    }, true);
  }

  private beginDrag(state: DragState): void {
    this.drag = state;
    window.addEventListener("mousemove", this.onWindowMouseMove);
    window.addEventListener("mouseup", this.onWindowMouseUp);
  }

  private trackPointer(onMove: (ev: MouseEvent) => void, onDone: () => void): void {
    const move = (ev: MouseEvent): void => onMove(ev);
    const up = (): void => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      onDone();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  private cloneContext(cloneNode: Element): { block: number; clone: HTMLElement; source: HTMLElement } | null {
    const clone = cloneNode.closest<HTMLElement>(".wo-typo-opaque");
    const block = Number(clone?.dataset.typoBlock);
    const source = Number.isInteger(block) ? this.sources.blocks[block]?.source : undefined;
    return clone && source ? { block, clone, source } : null;
  }

  private startColumnResize(ev: MouseEvent, cloneCell: HTMLTableCellElement): void {
    if (this.isStructureOrHeaderFooterLocked()) {
      ev.preventDefault();
      return;
    }
    const ctx = this.cloneContext(cloneCell);
    const srcCell = ctx ? mapNodeBetween(ctx.clone, ctx.source, cloneCell) : null;
    if (!(srcCell instanceof HTMLTableCellElement)) return;
    ev.preventDefault();
    const startX = ev.clientX;
    const startWidth = cloneCell.getBoundingClientRect().width / this.zoom;
    this.root.classList.add(COL_RESIZE_CLASS);
    this.trackPointer(
      (moveEv) => {
        srcCell.style.width = `${Math.max(MIN_COL_WIDTH_PX, Math.round(startWidth + (moveEv.clientX - startX) / this.zoom))}px`;
      },
      () => {
        this.root.classList.remove(COL_RESIZE_CLASS);
        this.host.onContentMutated();
      }
    );
  }

  private startObjectResize(ev: MouseEvent, grip: string): void {
    if (this.isStructureOrHeaderFooterLocked()) {
      ev.preventDefault();
      return;
    }
    const obj = this.objSel?.object;
    if (!obj) return;
    ev.preventDefault();
    const start = obj.getBoundingClientRect();
    const [startX, startY] = [ev.clientX, ev.clientY];
    const sx = grip.endsWith("w") ? -1 : 1;
    const sy = grip.startsWith("n") ? -1 : 1;
    const shouldKeepRatio = obj.tagName === "IMG";
    this.trackPointer(
      (moveEv) => {
        // start 量的是编辑器中的源元素 (不缩放)；鼠标位移是屏幕像素，按显示比例换回纸张像素。
        obj.style.width = `${Math.max(MIN_OBJECT_PX, Math.round(start.width + (sx * (moveEv.clientX - startX)) / this.zoom))}px`;
        obj.style.maxWidth = "100%";
        const hasFreeHeight = !shouldKeepRatio || moveEv.shiftKey;
        obj.style.height = hasFreeHeight ? `${Math.max(MIN_OBJECT_PX, Math.round(start.height + (sy * (moveEv.clientY - startY)) / this.zoom))}px` : "auto";
      },
      () => this.host.onContentMutated()
    );
  }

  private selectUnitInObject(block: number, source: HTMLElement, point: DomPoint, clicks: number): void {
    if (clicks >= 3) {
      const unit = elementOf(point.node)?.closest<HTMLElement>("td, th") ?? source;
      this.setObjectSelection({ block, anchor: { node: unit, offset: 0 }, focus: { node: unit, offset: unit.childNodes.length }, object: null });
      return;
    }
    if (point.node instanceof Text) {
      const [startOff, endOff] = wordAroundTextPoint(point.node, point.offset);
      this.setObjectSelection({ block, anchor: { node: point.node, offset: startOff }, focus: { node: point.node, offset: endOff }, object: null });
    }
  }

  private tryNavigatePageViewLink(ev: MouseEvent, target: Element): boolean {
    const glyphHref = target.closest<HTMLElement>("[data-wo-href]")?.dataset.woHref ?? "";
    const anchorEl = target.closest<HTMLAnchorElement>("a[href]");
    const inToc = Boolean(anchorEl?.closest("[data-wo-toc]"));
    const rawHref = anchorEl?.getAttribute("href") || glyphHref;
    if (!rawHref) return false;
    const shouldFollow = inToc || ev.ctrlKey || ev.metaKey;
    if (!shouldFollow) return false;
    ev.preventDefault();
    if (rawHref.startsWith("#")) {
      const dest = findBookmarkOrAnchorTarget(this.article, rawHref.slice(1));
      if (dest) this.jumpToSourceNode(dest);
      return true;
    }
    if (/^(https?:|mailto:)/i.test(rawHref)) {
      window.open(rawHref, "_blank", "noopener,noreferrer");
      return true;
    }
    return false;
  }

  private handleSelectableObjectClick(ev: MouseEvent, ctx: { block: number; clone: HTMLElement; source: HTMLElement }, cloneObj: HTMLElement): boolean {
    const srcObj = mapNodeBetween(ctx.clone, ctx.source, cloneObj);
    if (!(srcObj instanceof HTMLElement)) return false;
    ev.preventDefault();
    this.input.focus({ preventScroll: true });
    const clickedSaNode = (ev.target instanceof Element ? ev.target : null)?.closest<HTMLElement>("[data-sa-node-id]");
    if (clickedSaNode?.dataset.saNodeId && srcObj.hasAttribute("data-wo-smartart")) {
      srcObj.dataset.activeNodeId = clickedSaNode.dataset.saNodeId;
    }
    this.selectObjectNode(ctx.block, srcObj);
    if (ev.detail === 2) {
      if (this.isStructureOrHeaderFooterLocked()) return true;
      if (srcObj.hasAttribute("data-wo-smartart")) {
        const saData = readSmartArtData(srcObj);
        if (saData) {
          openSmartArtNodeAndLayoutEditor(saData, (nextData) => {
            writeSmartArtData(srcObj, nextData);
            this.host.onContentMutated();
            this.relayout();
          });
        }
        return true;
      }
      if (srcObj.hasAttribute("data-wo-chart")) {
        srcObj.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
        return true;
      }
      if (srcObj.hasAttribute("data-wo-shape") || srcObj.hasAttribute("data-wo-wordart")) {
        openInlineShapeTextEditor(srcObj, () => {
          this.host.onContentMutated();
          this.relayout();
        });
        return true;
      }
    }
    return true;
  }

  private handleEmbeddedControlMouseDown(ev: MouseEvent, target: Element): boolean {
    if (!target.closest("audio, video, input, select, button")) return false;
    const cloneInput = target.closest("input[type='checkbox']");
    const ctxForInput = cloneInput ? this.cloneContext(target) : null;
    if (cloneInput instanceof HTMLInputElement && ctxForInput) {
      const srcInput = mapNodeBetween(ctxForInput.clone, ctxForInput.source, cloneInput);
      if (srcInput instanceof HTMLInputElement && this.isBlockedByDocProtection(srcInput)) {
        ev.preventDefault();
      }
    }
    return true;
  }

  private resolveObjectMouseDownPoint(
    ev: MouseEvent,
    target: Element,
    ctx: { block: number; clone: HTMLElement; source: HTMLElement }
  ): { point: DomPoint | null; handledSpanPad: boolean } {
    const hitCloneCell = target.closest<HTMLElement>("td, th");
    if (hitCloneCell?.dataset.typoSpanPad === "1") {
      const originCell = resolveSpanPadOriginCell(hitCloneCell, ctx.source);
      if (!originCell) return { point: null, handledSpanPad: false };
      ev.preventDefault();
      this.input.focus({ preventScroll: true });
      const ptInOrigin: DomPoint = { node: originCell, offset: 0 };
      this.setObjectSelection({ block: ctx.block, anchor: ptInOrigin, focus: ptInOrigin, object: null });
      return { point: null, handledSpanPad: true };
    }
    const pt = caretPointFromClient(ev.clientX, ev.clientY);
    let srcPt = pt && ctx.clone.contains(pt.node) ? mapPointBetween(ctx.clone, ctx.source, pt) : null;
    if (hitCloneCell && ctx.clone.contains(hitCloneCell)) {
      const mappedCell = mapNodeBetween(ctx.clone, ctx.source, hitCloneCell);
      if (mappedCell instanceof HTMLElement && (!srcPt || !mappedCell.contains(srcPt.node) || isElementVisuallyEmptyBlock(mappedCell))) {
        srcPt = { node: mappedCell, offset: 0 };
      }
    }
    return { point: srcPt, handledSpanPad: false };
  }

  private onObjectMouseDown(ev: MouseEvent, target: Element): boolean {
    if (this.handleEmbeddedControlMouseDown(ev, target)) return true;
    const ctx = this.cloneContext(target);
    if (!ctx) return false;
    const cloneObj = findSelectableWriterObject(target as HTMLElement);
    if (cloneObj && ctx.clone.contains(cloneObj)) {
      return this.handleSelectableObjectClick(ev, ctx, cloneObj);
    }
    const clicks = Math.min(ev.detail || 1, 3);
    const cloneEquation = clicks === 2 ? target.closest("[data-wo-equation='1']") : null;
    const srcEquation = cloneEquation ? mapNodeBetween(ctx.clone, ctx.source, cloneEquation) : null;
    if (srcEquation instanceof HTMLElement) {
      ev.preventDefault();
      if (this.isStructureOrHeaderFooterLocked()) return true;
      srcEquation.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      return true;
    }
    const resolved = this.resolveObjectMouseDownPoint(ev, target, ctx);
    if (resolved.handledSpanPad) return true;
    const srcPt = resolved.point;
    if (!srcPt) return false;
    ev.preventDefault();
    this.input.focus({ preventScroll: true });
    if (clicks > 1) {
      this.selectUnitInObject(ctx.block, ctx.source, srcPt, clicks);
      return true;
    }
    const keepAnchor = ev.shiftKey && this.objSel && this.objSel.block === ctx.block ? this.objSel.anchor : srcPt;
    this.setObjectSelection({ block: ctx.block, anchor: keepAnchor, focus: srcPt, object: null });
    const origin = this.focusPos ?? { block: ctx.block, offset: 0 };
    this.beginDrag({ clicks: 1, origin: [origin, origin], object: { block: ctx.block, clone: ctx.clone, source: ctx.source, anchor: keepAnchor } });
    return true;
  }

  private onTextMouseDown(ev: MouseEvent): void {
    if (!this.index) return;
    const pos = this.hitFromClient(ev.clientX, ev.clientY);
    if (!pos) return;
    ev.preventDefault();
    this.input.focus({ preventScroll: true });
    const clicks = Math.min(ev.detail || 1, 3);
    if (clicks === 2) {
      const [ws, we] = wordRangeAt(this.index, pos);
      this.setSelection(ws, we);
      this.beginDrag({ clicks, origin: [ws, we] });
    } else if (clicks === 3) {
      const [ps, pe] = paragraphRangeAt(this.index, pos);
      this.setSelection(ps, pe);
      this.beginDrag({ clicks, origin: [ps, pe] });
    } else {
      const from = ev.shiftKey && this.anchor && !this.objSel ? this.anchor : pos;
      this.setSelection(from, pos);
      this.beginDrag({ clicks: 1, origin: [from, from] });
    }
  }

  private handleSpecialArticleModeMouseDown(ev: MouseEvent): boolean {
    if (this.article.classList.contains("wo-draw-table-mode")) {
      ev.preventDefault();
      if (this.isStructureOrHeaderFooterLocked()) return true;
      startPageViewDrawTableDrag(ev, this.article, () => {
        this.host.onContentMutated();
        this.relayout();
      });
      return true;
    }
    if (this.article.classList.contains("wo-select-objects-mode")) {
      ev.preventDefault();
      startObjectMarqueeDrag({
        downEvent: ev,
        article: this.article,
        pagesHost: this.pagesHost,
        sources: this.sources,
        onSelectPrimaryObject: (blockIndex, srcEl) => {
          this.input.focus({ preventScroll: true });
          this.selectObjectNode(blockIndex, srcEl);
        },
        onClickFallback: (upEv) => this.onTextMouseDown(upEv)
      });
      return true;
    }
    return false;
  }

  private readonly onMouseDown = (ev: MouseEvent): void => {
    if (ev.button !== 0 || !this.index) return;
    if (this.handleHeaderFooterMouseDown(ev)) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (target && this.tryNavigatePageViewLink(ev, target)) return;
    if (target?.closest("input[type='checkbox']") && !target.closest(".wo-typo-opaque")) return;
    const grip = target?.closest<HTMLElement>(".wo-typo-objgrip");
    if (grip?.dataset.grip) { this.startObjectResize(ev, grip.dataset.grip); return; }
    const cell = findResizableCellAt(target, ev.clientX, this.zoom);
    if (cell) { this.startColumnResize(ev, cell); return; }
    if (target?.closest(".wo-typo-opaque") && this.onObjectMouseDown(ev, target)) return;
    if (this.handleSpecialArticleModeMouseDown(ev)) return;
    this.onTextMouseDown(ev);
  };

  private readonly onHoverMove = (ev: MouseEvent): void => {
    this.root.classList.toggle(FORMAT_PAINTER_CLASS, isWriterFormatPainterActive());
    if (this.drag || (this.root.classList.contains(COL_RESIZE_CLASS) && ev.buttons)) return;
    const canResizeCol = !isWriterStructureLockedByPolicy() && Boolean(findResizableCellAt(ev.target, ev.clientX, this.zoom));
    this.root.classList.toggle(COL_RESIZE_CLASS, canResizeCol);
  };

  private sourceTargetForContextMenu(ev: MouseEvent): HTMLElement | null {
    const target = ev.target instanceof Element ? ev.target : null;
    const ctx = target?.closest(".wo-typo-opaque") ? this.cloneContext(target as Element) : null;
    if (ctx && target) {
      // 右键表格单元格：光标移到该处 (表格菜单的插入行列等命令作用于当前单元格)；对象内已有选区时保留。
      const shouldKeepSelection = this.objSel?.block === ctx.block && this.hasSelection();
      const pt = caretPointFromClient(ev.clientX, ev.clientY);
      const srcPt = pt && ctx.clone.contains(pt.node) ? mapPointBetween(ctx.clone, ctx.source, pt) : null;
      if (srcPt && !shouldKeepSelection) this.setObjectSelection({ block: ctx.block, anchor: srcPt, focus: srcPt, object: null });
      const mapped = mapNodeBetween(ctx.clone, ctx.source, target);
      return mapped ? elementOf(mapped) : ctx.source;
    }
    const pos = this.hitFromClient(ev.clientX, ev.clientY);
    if (!pos) return null;
    // 右键点在选区外：先把光标移到右键处 (常见字处理软件的行为)；点在选区内则保留选区。
    const inside = this.anchor && this.focusPos && this.hasSelection() && comparePositions(pos, orderPositions(this.anchor, this.focusPos)[0]) >= 0 && comparePositions(pos, orderPositions(this.anchor, this.focusPos)[1]) <= 0;
    if (!inside) this.collapseTo(pos);
    const point = typoPositionToDomPoint(this.sources, pos);
    return point ? elementOf(point.node) : null;
  }

  private readonly onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
    if (!this.index || this.hfZone) return;
    this.input.focus({ preventScroll: true });
    const target = this.sourceTargetForContextMenu(ev);
    target?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ev.clientX, clientY: ev.clientY }));
  };

  private headerFooterZoneAt(pageIndex: number, clientY: number): HeaderFooterZone | null {
    if (!this.index || !this.pageEls[pageIndex]) return null;
    const sec = (resolvePageEnvAt(this.index, pageIndex) ?? this.index.env).section;
    const posY = (clientY - this.pageEls[pageIndex].getBoundingClientRect().top) / this.zoom;
    if (posY < twipsToCssPx(sec.marginTopTw)) return "header";
    if (posY > twipsToCssPx(sec.pageHeightTw - sec.marginBottomTw)) return "footer";
    return null;
  }

  private removeHeaderFooterFields(): void {
    this.root.querySelectorAll(".wo-typo-hf-field, .wo-typo-hf-label").forEach((el) => el.remove());
  }

  private resolveActiveHfVariant(): "default" | "first" | "even" {
    const deco = this.host.getDecorations();
    const pageEl = this.pageEls[this.hfPageIndex];
    const isSecFirst = this.hfPageIndex === 0 || pageEl?.dataset.sectionFirst === "1";
    const pageNum = Number.parseInt(pageEl?.dataset.pageNumber ?? String(this.hfPageIndex + 1), 10) || (this.hfPageIndex + 1);
    if (deco.isFirstPageDifferent && isSecFirst) return "first";
    if (deco.isOddEvenDifferent && pageNum % 2 === 0) return "even";
    return "default";
  }

  private readInitialHfFieldValue(zone: HeaderFooterZone, variant: "default" | "first" | "even", secIdx = 0): string {
    const decorations = this.host.getDecorations();
    const secMap = (zone === "header" ? decorations.sectionHeaderByIdx : decorations.sectionFooterByIdx) as Record<string, string> | undefined;
    if (variant === "first") {
      for (let secCursor = secIdx; secCursor >= 1; secCursor -= 1) {
        if (secMap?.[`${secCursor}:first`] !== undefined) return secMap[`${secCursor}:first`];
        if (secMap?.[String(secCursor)] !== undefined) return "";
      }
      return zone === "header" ? (decorations.firstHeaderText ?? "") : (decorations.firstFooterTemplate ?? "");
    }
    if (variant === "even") {
      for (let secCursor = secIdx; secCursor >= 1; secCursor -= 1) {
        if (secMap?.[`${secCursor}:even`] !== undefined) return secMap[`${secCursor}:even`];
        if (secMap?.[String(secCursor)] !== undefined) return secMap[String(secCursor)];
      }
      const evenVal = zone === "header" ? decorations.evenHeaderText : decorations.evenFooterTemplate;
      if (evenVal !== undefined) return evenVal;
    }
    for (let secCursor = secIdx; secCursor >= 1; secCursor -= 1) {
      const secOverride = secMap?.[String(secCursor)];
      if (secOverride !== undefined) return secOverride;
    }
    return zone === "header" ? decorations.headerText : decorations.footerTemplate;
  }

  private bindHfFieldEvents(field: HTMLInputElement, zone: HeaderFooterZone, variant: "default" | "first" | "even", secIdx: number): void {
    field.addEventListener("focus", () => this.host.onBeforeUserMutate?.());
    field.addEventListener("input", () => {
      if (this.isStructureOrHeaderFooterLocked()) return;
      this.host.setHeaderFooterText(zone, field.value, variant, secIdx);
      this.host.onContentMutated();
      this.relayout();
    });
    field.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" || ev.key === "Enter") { ev.preventDefault(); this.setHeaderFooterEditing(null, true); }
      else if (ev.key === "Tab") {
        ev.preventDefault();
        this.root.querySelector<HTMLInputElement>(`.wo-typo-hf-field[data-zone="${zone === "header" ? "footer" : "header"}"]`)?.focus();
      }
    });
  }

  private buildHeaderFooterField(zone: HeaderFooterZone, pageTopOffsetPx: number): HTMLInputElement {
    if (!this.index) throw new Error(t("writer.pageView.notLaidOutError"));
    const secGeom = (resolvePageEnvAt(this.index, this.hfPageIndex) ?? this.index.env).section;
    const effMargins = resolveSectionMarginsForPage(secGeom, this.hfPageIndex);
    const variant = this.resolveActiveHfVariant();
    const pageEl = this.pageEls[this.hfPageIndex];
    const secIdx = Number.parseInt(pageEl?.dataset.sectionIndex ?? "0", 10) || 0;
    const pageNum = Number.parseInt(pageEl?.dataset.pageNumber ?? String(this.hfPageIndex + 1), 10) || (this.hfPageIndex + 1);
    const alignCss = this.host.getDecorations().isOddEvenDifferent ? (pageNum % 2 === 1 ? "right" : "left") : "center";
    const field = Object.assign(document.createElement("input"), {
      type: "text",
      className: "wo-typo-hf-field",
      value: this.readInitialHfFieldValue(zone, variant, secIdx),
      title: zone === "footer" ? t("writer.headerFooter.footerFieldTip") : t("writer.headerFooter.headerLabel")
    });
    Object.assign(field.dataset, { zone, hfVariant: variant, sectionIndex: String(secIdx) });
    const leftPx = this.pageLeftPx(this.hfPageIndex) + twipsToCssPx(effMargins.leftTw);
    const topPx = zone === "header" ? twipsToCssPx(secGeom.headerTw) : twipsToCssPx(secGeom.pageHeightTw - secGeom.footerTw) - HF_FIELD_HEIGHT_PX;
    field.style.cssText = `left:${leftPx}px;top:${pageTopOffsetPx + topPx}px;width:${twipsToCssPx(getBodyWidthTw(secGeom))}px;height:${HF_FIELD_HEIGHT_PX}px;font:${HF_FIELD_FONT};text-align:${alignCss};`;
    this.bindHfFieldEvents(field, zone, variant, secIdx);
    const label = Object.assign(document.createElement("span"), {
      className: "wo-typo-hf-label",
      textContent: zone === "header" ? t("writer.headerFooter.headerLabel") : t("writer.headerFooter.footerLabel")
    });
    label.style.cssText = `left:${leftPx}px;top:${pageTopOffsetPx + topPx + (zone === "header" ? -HF_LABEL_OFFSET_PX : HF_FIELD_HEIGHT_PX + 2)}px;`;
    this.root.append(label);
    return field;
  }

  private setHeaderFooterEditing(zone: HeaderFooterZone | null, notifyHost: boolean): void {
    const isPreviouslyActive = this.hfZone !== null;
    this.hfZone = zone;
    this.root.classList.toggle(HF_EDITING_CLASS, zone !== null);
    this.removeHeaderFooterFields();
    if (zone && this.index) {
      const seriesItem5 = (resolvePageEnvAt(this.index, this.hfPageIndex) ?? this.index.env).section;
      this.root.style.setProperty("--wo-hf-body-top", `${twipsToCssPx(seriesItem5.marginTopTw)}px`);
      this.root.style.setProperty("--wo-hf-body-bottom", `${twipsToCssPx(seriesItem5.marginBottomTw)}px`);
      const pageTopOffset = this.pageTopPx(this.hfPageIndex);
      const fields = (["header", "footer"] as const).map((posZ) => this.buildHeaderFooterField(posZ, pageTopOffset));
      this.root.append(...fields);
      fields.find((focusItem6) => focusItem6.dataset.zone === zone)?.focus({ preventScroll: true });
    } else if (isPreviouslyActive) {
      this.input.focus({ preventScroll: true });
    }
    if (notifyHost && isPreviouslyActive !== (zone !== null)) this.host.onHeaderFooterEditingChange(zone !== null);
  }

  private hfPageForCommand(): number {
    if (this.objSel) return this.locateClone(this.objSel.block, this.objSel.focus.node)?.pageIndex ?? 0;
    return (this.focusPos && this.index && resolveCaretLine(this.index, this.focusPos)?.pageIndex) || 0;
  }

  private handleHeaderFooterMouseDown(ev: MouseEvent): boolean {
    const pageIndex = this.pageIndexAtClient(ev.clientX, ev.clientY);
    const zone = this.headerFooterZoneAt(pageIndex, ev.clientY);
    if (ev.detail === 2 && zone) {
      ev.preventDefault();
      if (this.isStructureOrHeaderFooterLocked()) return true;
      this.hfPageIndex = pageIndex;
      this.setHeaderFooterEditing(zone, true);
      return true;
    }
    if (this.hfZone === null) return false;
    ev.preventDefault();
    if (ev.detail === 2) this.setHeaderFooterEditing(null, true);
    return true;
  }

  private visibleLineStep(): number {
    const scroller = findScrollParent(this.root);
    const avgLinePx = this.index && this.index.lines.length > 0 ? twipsToCssPx(this.index.lines[0].line.heightTw) : 20;
    return Math.max(1, Math.floor((scroller?.clientHeight ?? 600) / avgLinePx) - 1);
  }

  private resolveNavigation(ev: KeyboardEvent, from: TypoViewPosition): { pos: TypoViewPosition; vertical: boolean } | null {
    if (!this.index) return null;
    const hasWordModifier2 = IS_MAC ? ev.altKey : ev.ctrlKey;
    const hasLineModifier2 = IS_MAC && ev.metaKey;
    const hasDocModifier2 = IS_MAC ? ev.metaKey : ev.ctrlKey;
    const vertical = (delta: number): { pos: TypoViewPosition; vertical: boolean } => {
      this.goalX ??= caretPageX(this.index as TypoViewIndex, from);
      return { pos: moveByLine(this.index as TypoViewIndex, from, delta, this.goalX ?? 0), vertical: true };
    };
    switch (ev.key) {
      case "ArrowLeft":
        if (hasLineModifier2) return { pos: lineBoundary(this.index, from, "start"), vertical: false };
        return { pos: hasWordModifier2 ? moveByWord(this.index, from, -1) : moveByChar(this.index, from, -1), vertical: false };
      case "ArrowRight":
        if (hasLineModifier2) return { pos: lineBoundary(this.index, from, "end"), vertical: false };
        return { pos: hasWordModifier2 ? moveByWord(this.index, from, 1) : moveByChar(this.index, from, 1), vertical: false };
      case "ArrowUp":
        if (hasLineModifier2) return { pos: documentStart(this.index) ?? from, vertical: false };
        return vertical(-1);
      case "ArrowDown":
        if (hasLineModifier2) return { pos: documentEnd(this.index) ?? from, vertical: false };
        return vertical(1);
      case "Home":
        return { pos: hasDocModifier2 ? (documentStart(this.index) ?? from) : lineBoundary(this.index, from, "start"), vertical: false };
      case "End":
        return { pos: hasDocModifier2 ? (documentEnd(this.index) ?? from) : lineBoundary(this.index, from, "end"), vertical: false };
      case "PageUp":
        return vertical(-this.visibleLineStep());
      case "PageDown":
        return vertical(this.visibleLineStep());
      default:
        return null;
    }
  }

  private entersAdjacentObject(ev: KeyboardEvent, from: TypoViewPosition): boolean {
    if (!this.index || ev.metaKey || ev.key === "Home" || ev.key === "End" || ev.key.startsWith("Page")) return false;
    const dir = ev.key === "ArrowLeft" || ev.key === "ArrowUp" ? -1 : ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : 0;
    if (dir === 0 || this.sources.blocks[from.block + dir]?.kind !== "opaque") return false;
    if (ev.key === "ArrowLeft") return from.offset === 0;
    if (ev.key === "ArrowRight") return from.offset >= paragraphLength(this.index, from.block);
    const lines = this.index.linesByBlock.get(from.block) ?? [];
    const line = resolveCaretLine(this.index, from);
    return line === (dir < 0 ? lines[0] : lines[lines.length - 1]);
  }

  private handleTextNavigation(ev: KeyboardEvent, from: TypoViewPosition, fromAnchor: TypoViewPosition): boolean {
    const isHorizontal = ev.key === "ArrowLeft" || ev.key === "ArrowRight";
    const shouldPlainCollapse = isHorizontal && !ev.shiftKey && this.hasSelection() && !ev.altKey && !ev.metaKey && !ev.ctrlKey;
    if (shouldPlainCollapse) {
      const [s, e] = orderPositions(fromAnchor, from);
      ev.preventDefault();
      this.collapseTo(ev.key === "ArrowLeft" ? s : e);
      this.scrollCaretIntoView();
      return true;
    }
    const target = this.resolveNavigation(ev, from);
    if (!target) return false;
    ev.preventDefault();
    if (ev.shiftKey) this.setSelection(fromAnchor, target.pos, target.vertical);
    else this.collapseTo(target.pos, target.vertical);
    this.scrollCaretIntoView();
    return true;
  }

  private handleNavigation(ev: KeyboardEvent): boolean {
    if (!this.index) return false;
    if (this.objSel || (this.focusPos && this.entersAdjacentObject(ev, this.focusPos))) {
      const move = resolveNativeMove(ev, this.visibleLineStep());
      if (!move) return false;
      ev.preventDefault();
      this.moveNatively(move, ev.shiftKey);
      return true;
    }
    if (!this.focusPos || !this.anchor) return false;
    return this.handleTextNavigation(ev, this.focusPos, this.anchor);
  }

  private ensureNonEmptyArticle(): void {
    const hasBlock = Array.from(this.article.children).some((child) => !child.matches("[data-wo-watermark], [data-wo-ui-chrome='1'], [data-wo-footnote-store]"));
    if (hasBlock) return;
    const emptyPara = document.createElement("p");
    emptyPara.appendChild(document.createElement("br"));
    this.article.appendChild(emptyPara);
  }

  private clearSelectedMultiTableCells(multiCells: HTMLTableCellElement[]): void {
    this.fireRawMutate();
    multiCells.forEach((cellEl) => {
      cellEl.innerHTML = "<br/>";
      cellEl.removeAttribute("data-wo-cell-selected");
    });
    const firstCell = multiCells[0];
    if (firstCell && this.objSel) {
      const pt: DomPoint = { node: firstCell, offset: 0 };
      this.setObjectSelection({ block: this.objSel.block, anchor: pt, focus: pt, object: null });
    }
    this.host.onContentMutated();
    this.relayout();
  }

  private restoreCaretAfterStructureChange(): void {
    if (!this.index) return;
    const docStart = documentStart(this.index);
    if (docStart) this.collapseTo(docStart);
    else this.applyOpaqueOnlyFallbackSelection(true);
  }

  private removeSelectedObjectBlock(): void {
    if (!this.objSel?.object) return;
    this.fireRawMutate();
    this.objSel.object.remove();
    this.leaveObjectMode();
    this.ensureNonEmptyArticle();
    this.host.onContentMutated();
    this.relayout();
    this.restoreCaretAfterStructureChange();
  }

  private deleteBackwardOrForward(forward: boolean, byWord: boolean): void {
    if (!this.index || this.isBlockedByDocProtection()) return;
    if (!this.focusPos && !this.objSel) {
      this.applyOpaqueOnlyFallbackSelection(true);
      if (!this.focusPos && !this.objSel) return;
    }
    const multiCells = this.getSelectedTableCells();
    if (multiCells.length >= 2) {
      this.clearSelectedMultiTableCells(multiCells);
      return;
    }
    if (this.objSel?.object) {
      this.removeSelectedObjectBlock();
      return;
    }
    if (!this.objSel && this.focusPos && !this.hasSelection() && byWord) {
      this.anchor = this.focusPos;
      this.focusPos = moveByWord(this.index, this.focusPos, forward ? 1 : -1);
    }
    const command = this.hasSelection() ? "delete" : forward ? "forwardDelete" : "delete";
    const inputKind = forward ? "deleteContentForward" : "deleteContentBackward";
    this.runOnSource(() => {
      const sel = window.getSelection();
      const guard = sel ? tryHandleStructuredWriterDelete(this.article, sel, forward, byWord, this.fireRawMutate) : "unhandled";
      if (guard === "blocked") return;
      if (guard === "mutated") {
        this.ensureNonEmptyArticle();
        this.host.onContentMutated();
        return;
      }
      this.host.onBeforeUserMutate?.();
      if (!applyWriterTrackedEdit(this.article, inputKind, null, () => this.host.onContentMutated())) {
        document.execCommand(command);
        this.ensureNonEmptyArticle();
        this.host.onContentMutated();
      }
    });
    if (!this.focusPos && !this.objSel) this.applyOpaqueOnlyFallbackSelection(true);
  }

  private selectOpaqueOnlyDocument(): void {
    const blocks = this.sources.blocks;
    if (blocks.length === 0) return;
    const firstSource = blocks[0]?.source;
    if (!firstSource) return;
    if (blocks.length === 1) {
      this.selectObjectNode(0, firstSource);
      return;
    }
    const startPt = this.resolveOpaqueEdgeDomPoint(0, false);
    const endPt = this.resolveOpaqueEdgeDomPoint(blocks.length - 1, true);
    if (!startPt || !endPt) return;
    this.setObjectSelection({ block: 0, anchor: startPt, focus: endPt, object: null });
  }

  private selectAll(): void {
    if (this.hfZone) {
      const activeField = this.root.querySelector<HTMLInputElement>(`.wo-typo-hf-field[data-zone="${this.hfZone}"]`);
      activeField?.select();
      return;
    }
    if (!this.index) return;
    const blocks = this.sources.blocks;
    const start = documentStart(this.index);
    const end = documentEnd(this.index);
    if (!start || !end) {
      this.selectOpaqueOnlyDocument();
      return;
    }
    const lastBlockIdx = blocks.length - 1;
    const hasEdgeOpaque =
      blocks[0]?.kind === "opaque" || (lastBlockIdx >= 0 && blocks[lastBlockIdx]?.kind === "opaque");
    const opaqueSpan = hasEdgeOpaque ? { minBlock: 0, maxBlock: lastBlockIdx } : undefined;
    this.setSelection(start, end, false, opaqueSpan);
  }

  private applyBrushPasteFromShortcut(): boolean {
    if (!isWriterFormatPainterActive() || !this.hasSelection()) return false;
    const brushGate = checkActiveEditorCommandAllowed("writer", "FormatPainter", false);
    if (!brushGate.allowed || this.isStructureOrHeaderFooterLocked()) {
      if (brushGate.toastMessage) showCommandExecutionToast(brushGate.toastMessage);
      clearFormatPainterState();
      return false;
    }
    this.fireRawMutate();
    let isApplied = false;
    this.withSourceSelection(() => {
      isApplied = applyWriterFormatPainterIfActive(this.article, () => this.host.onContentMutated());
    }, true);
    return isApplied;
  }

  private dispatchShortcutOrEscape(ev: KeyboardEvent): boolean {
    if (ev.key === "Escape" && isWriterFormatPainterActive()) {
      ev.preventDefault();
      clearFormatPainterState();
      return true;
    }
    if (this.handleFormattingShortcut(ev)) return true;
    return handleWriterExtendedShortcut(ev, {
      triggerCommand: (cmdId, payload) => this.host.onExecuteCommand?.(cmdId, payload) ?? false,
      applyBrushPaste: () => this.applyBrushPasteFromShortcut()
    });
  }

  private handleFormattingShortcut(ev: KeyboardEvent): boolean {
    const hasPrimaryModifier = IS_MAC ? ev.metaKey || ev.ctrlKey : ev.ctrlKey;
    if (!hasPrimaryModifier || ev.altKey || ev.shiftKey) return false;
    const keyLower = ev.key.toLowerCase();
    const spec = (
      {
        b: { exec: "bold", prot: "Bold" },
        i: { exec: "italic", prot: "Italic" },
        u: { exec: "underline", prot: "Underline" }
      } as Readonly<Record<string, { exec: string; prot: string } | undefined>>
    )[keyLower];
    if (!spec) return false;
    ev.preventDefault();
    ev.stopPropagation?.();
    const cmdGate = checkActiveEditorCommandAllowed("writer", spec.prot, false);
    if (!cmdGate.allowed || this.isBlockedByDocProtection() || !isCommandAllowedUnderProtection(spec.prot)) {
      if (!cmdGate.allowed && cmdGate.toastMessage) showCommandExecutionToast(cmdGate.toastMessage);
      return true;
    }
    this.fireRawMutate();
    this.runOnSource(() => document.execCommand(spec.exec));
    this.host.onContentMutated();
    return true;
  }

  private moveToAdjacentCell(backward: boolean): void {
    const cell = this.objSel && !this.objSel.object ? elementOf(this.objSel.focus.node)?.closest<HTMLTableCellElement>("td, th") : null;
    if (!cell || !this.objSel) return;
    const next = adjacentTableCell(cell, backward ? -1 : 1);
    if (!next) {
      if (!backward && !this.isStructureOrHeaderFooterLocked()) {
        const tbl = cell.closest("table");
        if (tbl) {
          this.fireRawMutate();
          const newRow = appendCleanLogicalTableRow(tbl);
          const firstCell = readDirectRowCells(newRow)[0] ?? null;
          if (firstCell) {
            this.host.onContentMutated();
            this.relayout();
            this.setObjectSelection({ block: this.objSel.block, anchor: { node: firstCell, offset: 0 }, focus: { node: firstCell, offset: 0 }, object: null });
          }
        }
      }
      return;
    }
    const focusEndOffset = isElementVisuallyEmptyBlock(next) ? 0 : next.childNodes.length;
    this.setObjectSelection({ block: this.objSel.block, anchor: { node: next, offset: 0 }, focus: { node: next, offset: focusEndOffset }, object: null });
  }

  private handleF9FieldRefreshShortcut(isAltF9: boolean): void {
    if (this.isBlockedByDocProtection(this.article)) return;
    if (!this.index) this.relayout();
    this.fireRawMutate();
    const pagesCount = this.getPageCount() || 1;
    if (isAltF9) toggleAllFieldsCodeDisplay(this.article, pagesCount, "", this.pageResolverFn);
    else refreshAllFieldsInPage(this.article, pagesCount, "", this.pageResolverFn);
    this.host.onContentMutated();
    this.relayout();
  }

  private handleTabKeyInPageView(isShift: boolean): void {
    if (this.objSel && !this.objSel.object) {
      this.moveToAdjacentCell(isShift);
      return;
    }
    const srcRange = this.currentSourceRange();
    const anchorEl = srcRange ? elementOf(srcRange.startContainer) : null;
    const liEl = anchorEl?.closest<HTMLElement>("li") ?? null;
    const blockEl = anchorEl?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, blockquote") ?? null;
    const isMultiSelection = this.hasSelection();
    if (liEl && srcRange && (isMultiSelection || isCollapsedRangeAtContainerStart(srcRange, liEl))) {
      this.fireRawMutate();
      this.host.onExecuteCommand?.(isShift ? "DecreaseIndent" : "IncreaseIndent");
      this.host.onContentMutated();
      return;
    }
    if (isShift && blockEl && srcRange && (isMultiSelection || isCollapsedRangeAtContainerStart(srcRange, blockEl))) {
      this.fireRawMutate();
      this.host.onExecuteCommand?.("DecreaseIndent");
      this.host.onContentMutated();
      return;
    }
    if (!isShift && !this.isBlockedByDocProtection()) {
      this.fireRawMutate();
      this.insertText("\t");
    }
  }

  private handleEnterKeyInPageView(isShift: boolean): void {
    if (this.isBlockedByDocProtection()) return;
    this.runOnSource(() => {
      let didSnap = false;
      const ensureRawSnap = (): void => {
        if (didSnap) return;
        didSnap = true;
        this.fireRawMutate();
      };
      const sel = window.getSelection();
      if (!isShift && sel && tryHandleStructuredWriterEnter(this.article, sel, ensureRawSnap)) {
        this.host.onContentMutated();
        return;
      }
      ensureRawSnap();
      const srcRange = sel?.rangeCount ? sel.getRangeAt(0) : null;
      const prevBlock = !isShift && srcRange ? elementOf(srcRange.startContainer)?.closest<HTMLElement>("h1, h2, h3, h4, h5, h6, p, blockquote") ?? null : null;
      document.execCommand(isShift ? "insertLineBreak" : "insertParagraph");
      if (!isShift) applyNextStyleAfterEnterOnBlock(this.article, prevBlock);
      this.host.onContentMutated();
    });
  }

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (this.isComposing || ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "F9") {
      ev.preventDefault();
      this.handleF9FieldRefreshShortcut(ev.altKey);
      return;
    }
    if (this.dispatchShortcutOrEscape(ev) || this.handleNavigation(ev)) return;
    const hasPrimaryModifier2 = IS_MAC ? ev.metaKey : ev.ctrlKey;
    const hasWordModifier3 = IS_MAC ? ev.altKey : ev.ctrlKey;
    if (hasPrimaryModifier2 && ev.key.toLowerCase() === "a") {
      ev.preventDefault();
      this.selectAll();
    } else if (ev.key === "Backspace" || ev.key === "Delete") {
      ev.preventDefault();
      this.deleteBackwardOrForward(ev.key === "Delete", hasWordModifier3);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      this.handleEnterKeyInPageView(ev.shiftKey);
    } else if (ev.key === "Tab") {
      ev.preventDefault();
      this.handleTabKeyInPageView(ev.shiftKey);
    }
  };

  private readonly onInput = (ev: Event): void => {
    if (this.isComposing || (ev as InputEvent).isComposing) {
      this.showCompositionText(this.input.value);
      return;
    }
    const text = this.input.value;
    this.input.value = "";
    if (text && text === this.lastCompositionEndText && Date.now() - this.lastCompositionEndAt < 80) {
      this.lastCompositionEndText = "";
      return;
    }
    this.host.onBeforeUserMutate?.();
    this.insertText(text);
  };

  private readonly onCompositionStart = (): void => {
    this.isComposing = true;
    this.root.classList.add(COMPOSING_CLASS);
    this.showCompositionText("");
  };

  private showCompositionText(text: string): void {
    this.compositionView.textContent = text;
    this.compositionView.style.left = this.input.style.left;
    this.compositionView.style.top = this.input.style.top;
    this.compositionView.style.height = this.input.style.height;
    this.compositionView.style.lineHeight = this.input.style.lineHeight;
    this.compositionView.style.fontFamily = this.input.style.fontFamily;
    this.compositionView.style.fontSize = this.input.style.fontSize;
    this.compositionView.style.fontWeight = this.input.style.fontWeight;
    this.compositionView.style.fontStyle = this.input.style.fontStyle;
  }

  private readonly onCompositionUpdate = (ev: CompositionEvent): void => {
    this.showCompositionText(ev.data);
  };

  private readonly onCompositionEnd = (ev: CompositionEvent): void => {
    this.isComposing = false;
    this.root.classList.remove(COMPOSING_CLASS);
    this.compositionView.textContent = "";
    const text = ev.data || this.input.value;
    this.input.value = "";
    if (text) {
      this.lastCompositionEndText = text;
      this.lastCompositionEndAt = Date.now();
      this.host.onBeforeUserMutate?.();
      this.insertText(text);
    } else if (this.shouldRelayoutAfterComposition) this.relayout();
    if (!this.isDestroyed) this.host.onCompositionEnd?.();
  };

  private selectedSourceRange(): Range | null {
    return this.hasSelection() ? this.currentSourceRange() : null;
  }

  private getSelectedTableCells(): HTMLTableCellElement[] {
    const cells = Array.from(this.article.querySelectorAll<HTMLTableCellElement>("td[data-wo-cell-selected='1'], th[data-wo-cell-selected='1']"));
    return cells.length >= 2 ? cells : [];
  }

  private writeClipboard(ev: ClipboardEvent): boolean {
    if (!ev.clipboardData) return false;
    const multiCells = this.getSelectedTableCells();
    if (multiCells.length >= 2) {
      const { html, plain } = serializeMultiCellTableSelection(multiCells);
      ev.clipboardData.setData("text/html", html);
      ev.clipboardData.setData("text/plain", plain);
      setSharedWriterClipboard(html, plain);
      ev.preventDefault();
      return true;
    }
    if (this.objSel?.object) {
      const objHtml = this.objSel.object.outerHTML;
      const objPlain = (this.objSel.object.innerText || this.objSel.object.textContent || "").trim();
      ev.clipboardData.setData("text/html", objHtml);
      ev.clipboardData.setData("text/plain", objPlain);
      setSharedWriterClipboard(objHtml, objPlain);
      ev.preventDefault();
      return true;
    }
    const range = this.selectedSourceRange();
    if (!range) return false;
    const { html, plain } = serializeRangePreservingAncestors(range, this.article);
    ev.clipboardData.setData("text/html", html);
    ev.clipboardData.setData("text/plain", plain);
    setSharedWriterClipboard(html, plain);
    ev.preventDefault();
    return true;
  }

  private readonly onCopy = (ev: ClipboardEvent): void => {
    this.writeClipboard(ev);
  };

  private readonly onCut = (ev: ClipboardEvent): void => {
    if (this.isBlockedByDocProtection()) { ev.preventDefault(); return; }
    const multiCells = this.getSelectedTableCells();
    if (multiCells.length >= 2 && this.writeClipboard(ev)) {
      this.clearSelectedMultiTableCells(multiCells);
      return;
    }
    if (this.objSel?.object && this.writeClipboard(ev)) {
      this.removeSelectedObjectBlock();
      return;
    }
    if (this.writeClipboard(ev)) {
      this.fireRawMutate();
      this.trackedOrNative("deleteContentBackward", null, () => {
        const execOk = typeof document.execCommand === "function" ? document.execCommand("delete") : false;
        const sel = window.getSelection();
        if (!execOk && sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed) {
          sel.getRangeAt(0).deleteContents();
        }
        this.ensureNonEmptyArticle();
        this.host.onContentMutated();
      });
      if (!this.focusPos && !this.objSel) this.applyOpaqueOnlyFallbackSelection(true);
    }
  };

  private resolveActiveSingleFormControl(): HTMLElement | null {
    const srcPts = this.currentSourcePoints();
    if (!srcPts) return null;
    const startEl = elementOf(srcPts[0].node);
    const endEl = elementOf(srcPts[1].node);
    const startCtrl = startEl?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
    const endCtrl = endEl?.closest<HTMLElement>("[data-wo-cc], [data-wo-form-field]") ?? null;
    return startCtrl && startCtrl === endCtrl && this.article.contains(startCtrl) ? startCtrl : null;
  }

  private handleFormFillPlainPaste(data: DataTransfer): void {
    const ctrlEl = this.resolveActiveSingleFormControl();
    if (!ctrlEl) return;
    const singleLinePlain = (data.getData("text/plain") ?? "").replace(/[\r\n]+/g, " ");
    if (!singleLinePlain) return;
    this.host.onBeforeUserMutate?.();
    this.withSourceSelection((sel) => {
      if (sel.rangeCount > 0) {
        const rng = sel.getRangeAt(0);
        if (ctrlEl.contains(rng.startContainer) && ctrlEl.contains(rng.endContainer)) {
          rng.deleteContents();
          const textNode = document.createTextNode(singleLinePlain);
          rng.insertNode(textNode);
          rng.setStartAfter(textNode);
          rng.collapse(true);
          sel.removeAllRanges();
          sel.addRange(rng);
          this.host.onContentMutated();
        }
      }
    }, true);
  }

  private readonly onPaste = (ev: ClipboardEvent): void => {
    if (this.isBlockedByDocProtection()) { ev.preventDefault(); return; }
    const data = ev.clipboardData;
    if (!data) return;
    ev.preventDefault();
    if (getActiveEditorGranularRole() === "fill_forms_only") {
      this.handleFormFillPlainPaste(data);
      return;
    }
    this.host.onBeforeUserMutate?.();
    const html = data.getData("text/html");
    const text = data.getData("text/plain");
    if (text && this.article.classList.contains("wo-track-changes-active")) {
      this.insertText(text);
      return;
    }
    const activeCell = this.objSel && !this.objSel.object ? elementOf(this.objSel.focus.node)?.closest<HTMLTableCellElement>("td, th") ?? null : null;
    if (activeCell && html && tryOverlayHtmlTableIntoActiveCell(activeCell, html)) {
      this.host.onContentMutated();
      this.relayout();
      return;
    }
    if (html) {
      const safePasted = sanitizePastedHtml(html);
      if (safePasted) {
        this.runOnSource(() => {
          document.execCommand("insertHTML", false, safePasted);
          this.host.onContentMutated();
        });
      }
    } else if (text) {
      this.insertText(text);
    }
  };

  private readonly onDocumentSelectionChange = (): void => {
    if (!this.isRunningSourceAction && document.activeElement === this.article) this.requestRelayout();
  };

  private bindEvents(): void {
    this.pagesHost.addEventListener("mousedown", this.onMouseDown);
    this.pagesHost.addEventListener("mousemove", this.onHoverMove);
    this.pagesHost.addEventListener("contextmenu", this.onContextMenu);
    this.input.addEventListener("keydown", this.onKeyDown);
    this.input.addEventListener("input", this.onInput);
    this.input.addEventListener("compositionstart", this.onCompositionStart);
    this.input.addEventListener("compositionupdate", this.onCompositionUpdate);
    this.input.addEventListener("compositionend", this.onCompositionEnd);
    this.input.addEventListener("copy", this.onCopy);
    this.input.addEventListener("cut", this.onCut);
    this.input.addEventListener("paste", this.onPaste);
    this.input.addEventListener("focus", () => this.root.classList.add(FOCUSED_CLASS));
    this.input.addEventListener("blur", () => this.root.classList.remove(FOCUSED_CLASS));
    document.addEventListener("selectionchange", this.onDocumentSelectionChange);
  }

  private async startAsync(): Promise<void> {
    const initialBlocks = extractTypoFlowFromPage(this.article);
    await this.loadMissingFonts(initialBlocks);
    if (this.isDestroyed) return;
    this.relayout();
    const initial = this.options.initialCaret ? this.clampPosition(this.options.initialCaret) : null;
    if (initial) {
      this.collapseTo(initial);
      this.input.focus({ preventScroll: true });
      this.root.querySelector<HTMLElement>(".wo-typo-caret")?.scrollIntoView({ block: "center", inline: "nearest" });
    } else if (!this.focusPos && !this.objSel && this.index) {
      const docStart = documentStart(this.index);
      if (docStart) this.collapseTo(docStart);
      else this.applyOpaqueOnlyFallbackSelection(true);
    }
    this.unsubscribeFind = subscribeWriterFindMatches(this.onFindMatchesChanged);
  }
}

const INLINE_CLONE_ANCESTORS = new Set(["SPAN", "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "DEL", "INS", "A", "SUB", "SUP"]);

function serializeMultiCellTableSelection(selectedCells: HTMLTableCellElement[]): { html: string; plain: string } {
  const byRow = new Map<HTMLTableRowElement, HTMLTableCellElement[]>();
  for (const td of selectedCells) {
    const tr = td.parentElement as HTMLTableRowElement | null;
    if (!tr) continue;
    const arr = byRow.get(tr) ?? [];
    arr.push(td);
    byRow.set(tr, arr);
  }
  const trHtmls: string[] = [];
  const tsvLines: string[] = [];
  for (const cells of byRow.values()) {
    trHtmls.push(`<tr>${cells.map((cellItem) => cellItem.outerHTML).join("")}</tr>`);
    tsvLines.push(cells.map((cellItem) => (cellItem.innerText || cellItem.textContent || "").trim()).join("\t"));
  }
  return { html: `<table style="border-collapse:collapse;">${trHtmls.join("")}</table>`, plain: tsvLines.join("\n") };
}

function serializeRangePreservingAncestors(range: Range, article: HTMLElement): { html: string; plain: string } {
  const holder = document.createElement("div");
  let fragNode: Node = range.cloneContents();
  let anc: Node | null = range.commonAncestorContainer;
  if (anc.nodeType === Node.TEXT_NODE) anc = anc.parentElement;
  while (anc instanceof HTMLElement && anc !== article && INLINE_CLONE_ANCESTORS.has(anc.tagName)) {
    const shell = anc.cloneNode(false) as HTMLElement;
    shell.removeAttribute("id");
    shell.appendChild(fragNode);
    fragNode = shell;
    anc = anc.parentElement;
  }
  holder.appendChild(fragNode);
  if (holder.querySelector(":scope > li")) {
    const listAnc = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest("ol, ul");
    const listTag = listAnc?.tagName.toLowerCase() === "ol" ? "ol" : "ul";
    return { html: `<${listTag}>${holder.innerHTML}</${listTag}>`, plain: range.toString() };
  }
  return { html: holder.innerHTML, plain: range.toString() };
}

export interface TableLogicalGridSlot {
  cell: HTMLTableCellElement;
  originRow: number;
  originCol: number;
  isOrigin: boolean;
}

export interface TableLogicalGrid {
  rowCount: number;
  colCount: number;
  slots: Array<Array<TableLogicalGridSlot | null>>;
  cellCoords: WeakMap<HTMLTableCellElement, { row: number; col: number; rowSpan: number; colSpan: number }>;
}

function readDirectTableRows(tableEl: HTMLTableElement): HTMLTableRowElement[] {
  if (tableEl.rows && typeof tableEl.rows.length === "number") {
    return Array.from(tableEl.rows);
  }
  return Array.from(tableEl.querySelectorAll("tr")).filter((trEl) => trEl.closest("table") === tableEl);
}

function readDirectRowCells(rowEl: HTMLTableRowElement): HTMLTableCellElement[] {
  if (rowEl.cells && typeof rowEl.cells.length === "number") {
    return Array.from(rowEl.cells);
  }
  return Array.from(rowEl.children).filter(
    (childEl): childEl is HTMLTableCellElement => childEl.tagName === "TD" || childEl.tagName === "TH"
  );
}

function readEffectiveCellSpan(cellEl: HTMLTableCellElement, attrName: "rowspan" | "colspan"): number {
  const propVal = attrName === "rowspan" ? cellEl.rowSpan : cellEl.colSpan;
  const rawAttr = Number.parseInt(cellEl.getAttribute(attrName) ?? "1", 10);
  const safeProp = Number.isFinite(propVal) && propVal >= 1 ? propVal : 1;
  const safeAttr = Number.isFinite(rawAttr) && rawAttr >= 1 ? rawAttr : 1;
  return Math.max(1, safeProp, safeAttr);
}

export function buildHtmlTableLogicalGrid(tableEl: HTMLTableElement): TableLogicalGrid {
  const rowList = readDirectTableRows(tableEl);
  const slots: Array<Array<TableLogicalGridSlot | null>> = [];
  const cellCoords = new WeakMap<HTMLTableCellElement, { row: number; col: number; rowSpan: number; colSpan: number }>();
  let maxRow = rowList.length;
  let maxCol = 0;
  for (let i = 0; i < rowList.length; i += 1) {
    slots[i] ??= [];
    let colCursor = 0;
    for (const cellEl of readDirectRowCells(rowList[i])) {
      while (slots[i]?.[colCursor]) colCursor += 1;
      const rowSpan = readEffectiveCellSpan(cellEl, "rowspan");
      const colSpan = readEffectiveCellSpan(cellEl, "colspan");
      cellCoords.set(cellEl, { row: i, col: colCursor, rowSpan, colSpan });
      for (let rOff = 0; rOff < rowSpan; rOff += 1) {
        slots[i + rOff] ??= [];
        for (let cOff = 0; cOff < colSpan; cOff += 1) {
          slots[i + rOff][colCursor + cOff] = { cell: cellEl, originRow: i, originCol: colCursor, isOrigin: rOff === 0 && cOff === 0 };
        }
      }
      maxRow = Math.max(maxRow, i + rowSpan);
      maxCol = Math.max(maxCol, colCursor + colSpan);
      colCursor += colSpan;
    }
  }
  for (let i = 0; i < maxRow; i += 1) {
    slots[i] ??= [];
    for (let j = 0; j < maxCol; j += 1) slots[i][j] ??= null;
  }
  return { rowCount: maxRow, colCount: maxCol, slots, cellCoords };
}

export function appendCleanLogicalTableRow(
  tableEl: HTMLTableElement,
  explicitGrid?: TableLogicalGrid
): HTMLTableRowElement {
  const grid = explicitGrid ?? buildHtmlTableLogicalGrid(tableEl);
  const totalCols = Math.max(1, grid.colCount);
  const rowList = readDirectTableRows(tableEl);
  const lastRow = rowList[rowList.length - 1] ?? null;
  const newRow = document.createElement("tr");
  const refRowIdx = Math.max(0, grid.rowCount - 1);
  for (let j = 0; j < totalCols; j += 1) {
    const td = document.createElement("td");
    const tplSlot = grid.slots[refRowIdx]?.[j];
    const tplCell = tplSlot?.cell;
    if (tplCell) {
      if (tplCell.style.border) td.style.border = tplCell.style.border;
      if (tplCell.style.padding) td.style.padding = tplCell.style.padding;
      const tplMeta = grid.cellCoords.get(tplCell);
      if (tplMeta?.colSpan === 1 && tplCell.style.width) td.style.width = tplCell.style.width;
    }
    td.innerHTML = "<br/>";
    newRow.appendChild(td);
  }
  if (lastRow && lastRow.parentNode) lastRow.after(newRow);
  else (tableEl.querySelector("tbody") ?? tableEl).appendChild(newRow);
  return newRow;
}

function ensureLogicalTableColumns(tableEl: HTMLTableElement, targetCols: number): TableLogicalGrid {
  let grid = buildHtmlTableLogicalGrid(tableEl);
  if (grid.colCount >= targetCols) return grid;
  const rowList = readDirectTableRows(tableEl);
  for (let i = 0; i < rowList.length; i += 1) {
    const occupiedInRow = (grid.slots[i] ?? []).filter((slot) => slot !== null).length;
    const missing = Math.max(0, targetCols - occupiedInRow);
    for (let j = 0; j < missing; j += 1) {
      const extraTd = document.createElement("td");
      extraTd.innerHTML = "<br/>";
      rowList[i].appendChild(extraTd);
    }
  }
  grid = buildHtmlTableLogicalGrid(tableEl);
  return grid;
}

function parsePastedSourceTable(html: string): HTMLTableElement | null {
  if (!html.toLowerCase().includes("<table")) return null;
  const safeHtml = sanitizePastedHtml(html);
  if (!safeHtml.toLowerCase().includes("<table")) return null;
  if (typeof DOMParser !== "undefined") {
    return new DOMParser().parseFromString(safeHtml, "text/html").querySelector("table");
  }
  if (typeof document !== "undefined") {
    const holder = document.createElement("div");
    holder.innerHTML = safeHtml;
    return holder.querySelector("table");
  }
  return null;
}

export function tryOverlayHtmlTableIntoActiveCell(activeCell: HTMLTableCellElement, html: string): boolean {
  const srcTable = parsePastedSourceTable(html);
  const dstTable = activeCell.closest("table") as HTMLTableElement | null;
  if (!srcTable || !dstTable) return false;
  const srcGrid = buildHtmlTableLogicalGrid(srcTable);
  let dstGrid = buildHtmlTableLogicalGrid(dstTable);
  const anchorMeta = dstGrid.cellCoords.get(activeCell);
  if (srcGrid.rowCount === 0 || srcGrid.colCount === 0 || !anchorMeta) return false;

  const requiredCols = anchorMeta.col + srcGrid.colCount;
  if (dstGrid.colCount < requiredCols) {
    dstGrid = ensureLogicalTableColumns(dstTable, requiredCols);
  }
  const requiredRows = anchorMeta.row + srcGrid.rowCount;
  while (dstGrid.rowCount < requiredRows) {
    appendCleanLogicalTableRow(dstTable, dstGrid);
    dstGrid = buildHtmlTableLogicalGrid(dstTable);
  }
  const writtenDstCells = new Set<HTMLTableCellElement>();
  const srcOriginToDstCell = new WeakMap<HTMLTableCellElement, HTMLTableCellElement>();
  for (let i = 0; i < srcGrid.rowCount; i += 1) {
    for (let j = 0; j < srcGrid.colCount; j += 1) {
      const srcSlot = srcGrid.slots[i]?.[j];
      const dstSlot = dstGrid.slots[anchorMeta.row + i]?.[anchorMeta.col + j];
      if (!srcSlot || !dstSlot) continue;
      if (srcSlot.isOrigin) {
        if (dstSlot.isOrigin || !writtenDstCells.has(dstSlot.cell)) {
          dstSlot.cell.innerHTML = sanitizePastedHtml(srcSlot.cell.innerHTML) || "<br/>";
          writtenDstCells.add(dstSlot.cell);
          srcOriginToDstCell.set(srcSlot.cell, dstSlot.cell);
        }
      } else {
        const mappedOrigin = srcOriginToDstCell.get(srcSlot.cell);
        if (dstSlot.cell !== mappedOrigin && !writtenDstCells.has(dstSlot.cell)) {
          dstSlot.cell.innerHTML = "<br/>";
          writtenDstCells.add(dstSlot.cell);
        }
      }
    }
  }
  return true;
}

export function createWriterTypoPageView(
  article: HTMLElement,
  host: WriterTypoPageViewHost,
  options: WriterTypoPageViewOptions = {}
): WriterTypoPageView {
  return new WriterTypoPageViewController(article, host, options);
}
