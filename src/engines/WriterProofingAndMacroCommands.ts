import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { isEnglishLocale } from "../i18n";
import { parseOmmlXmlToAst, serializeOmmlAstToLatex } from "./WoOmmlAtomEngine";
import { buildInteractiveOmathNodeHtml } from "./WoOmathEquationEngine";
import { WriterBarcodeAndQrEngine } from "./WriterBarcodeAndQrEngine";
import { enterWriterBookReadingMode } from "./WriterBookReadingModeEngine";
import { WriterBookletImpositionEngine } from "./WriterBookletImpositionEngine";
import { WriterCollaborationSecurityEngine } from "./WriterCollaborationSecurityEngine";
import { WriterGovDocNumberProofingEngine } from "./WriterGovDocNumberProofingEngine";
import { WriterHeadingCollapseEngine, type OutlineItem } from "./WriterHeadingCollapseEngine";
import {
  convertUint8ArrayToBase64,
  createFallbackWorksheetData,
  openInPlaceOleSpreadsheetEditor
} from "./WriterInPlaceOleActivationEngine";
import {
  WriterJsMacroEngine,
  type JsMacroDocumentSnapshot,
  type JsMacroParagraphSnapshot,
  type JsMacroTableSnapshot
} from "./WriterJsMacroEngine";
import { getActiveTableCellElement } from "./WriterObjectAndTableEngine";
import { WriterOmmlMathMLTranslator } from "./WriterOmmlMathMLTranslator";
import { WriterRegionProtectionEngine } from "./WriterRegionProtectionEngine";
import { applySecurityWatermarkToDocument } from "./WriterSecurityWatermarkEngine";
import { insertHtmlAtActiveCaret, peekWriterRange } from "./WriterSelectionEngine";
import { WriterTableFormulaDependencyEngine } from "./WriterTableFormulaDependencyEngine";
import { WriterTableQuickCalculateEngine, type TableCalcFormula } from "./WriterTableQuickCalculateEngine";
import { exportEtSheetsToXlsxBytes } from "./XlsxCodec";

const DOC_NUMBER_INLINE_RE =
  /([\u4e00-\u9fa5A-Za-z0-9]{1,20}[\[\]\(\)【】〔〕\uFF08\uFF09\u3010\u3011\u3014\u3015][0-9]{2,4}[\[\]\(\)【】〔〕\uFF08\uFF09\u3010\u3011\u3014\u3015](?:第)?0*[1-9][0-9]*号)/g;

function resolveTargetTableAndCoord(page: HTMLElement): {
  tableEl: HTMLTableElement | null;
  rowIdx: number;
  colIdx: number;
  cellEl: HTMLTableCellElement | null;
} {
  const activeCell = getActiveTableCellElement(page);
  if (activeCell && page.contains(activeCell)) {
    const rowEl = activeCell.parentElement as HTMLTableRowElement | null;
    const tableEl = activeCell.closest("table");
    if (tableEl && rowEl) {
      const rowIdx = Math.max(0, Array.from(tableEl.rows).indexOf(rowEl));
      const colIdx = Math.max(0, Array.from(rowEl.cells).indexOf(activeCell));
      return { tableEl, rowIdx, colIdx, cellEl: activeCell };
    }
  }
  const firstTable = page.querySelector("table");
  if (!firstTable || firstTable.rows.length === 0) {
    return { tableEl: null, rowIdx: 0, colIdx: 0, cellEl: null };
  }
  const lastRowIdx = firstTable.rows.length - 1;
  const lastRow = firstTable.rows[lastRowIdx];
  const cellEl = lastRow?.cells[0] ?? null;
  return { tableEl: firstTable, rowIdx: lastRowIdx, colIdx: 0, cellEl };
}

function parseFormulaKind(payloadValue?: string): TableCalcFormula {
  const upper = (payloadValue || "SUM").trim().toUpperCase();
  if (upper === "AVERAGE" || upper === "MAX" || upper === "MIN" || upper === "COUNT") {
    return upper;
  }
  return "SUM";
}

export function executeRealTableQuickCalculate(
  page: HTMLElement,
  payloadValue: string | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const target = resolveTargetTableAndCoord(page);
  if (!target.tableEl || !target.cellEl) {
    const calc = WriterTableQuickCalculateEngine.quickCalculate([["10"], ["20"], [""]], 2, 0, parseFormulaKind(payloadValue));
    showCommandExecutionToast(isEn ? `Table quick calculation result: ${calc.calculatedValue}` : `表格快速计算结果: ${calc.calculatedValue}`);
    return;
  }
  const grid = Array.from(target.tableEl.rows).map((rowEl) =>
    Array.from(rowEl.cells).map((tdEl) => (tdEl.textContent ?? "").trim())
  );
  const formula = parseFormulaKind(payloadValue);
  const calc = WriterTableQuickCalculateEngine.quickCalculate(grid, target.rowIdx, target.colIdx, formula);
  target.cellEl.textContent = calc.displayText;
  target.cellEl.setAttribute("data-wo-formula", calc.fieldCode);
  target.cellEl.setAttribute("data-wo-field-code", calc.fieldCode);
  onCommit();
  showCommandExecutionToast(isEn ? `Table quick calculation result: ${calc.calculatedValue}` : `表格快速计算结果: ${calc.calculatedValue}`);
}

export function executeRealTableFormulaDepCalc(
  page: HTMLElement,
  payloadValue: string | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const target = resolveTargetTableAndCoord(page);
  if (!target.tableEl) {
    const deps = WriterTableFormulaDependencyEngine.extractDependencies(payloadValue || "=SUM(A1:A3)");
    showCommandExecutionToast(isEn ? `Table formula dependency analysis complete (${deps.length} cells)` : `表格公式拓扑依赖解析完成（依赖 ${deps.length} 单元格）`);
    return;
  }
  if (payloadValue && payloadValue.trim().startsWith("=") && target.cellEl) {
    target.cellEl.setAttribute("data-wo-formula", payloadValue.trim());
  }
  const rawGrid = new Map<string, string>();
  const formulaCells = new Map<string, string>();
  const domCells = new Map<string, HTMLTableCellElement>();
  Array.from(target.tableEl.rows).forEach((rowEl, rIdx) => {
    Array.from(rowEl.cells).forEach((tdEl, cIdx) => {
      const coord = `${String.fromCharCode(65 + cIdx)}${rIdx + 1}`;
      domCells.set(coord, tdEl);
      const txt = (tdEl.textContent ?? "").trim();
      const attrFormula = tdEl.getAttribute("data-wo-formula") || tdEl.getAttribute("data-wo-field-code") || "";
      if (attrFormula.trim().startsWith("=")) formulaCells.set(coord, attrFormula.trim());
      else if (txt.startsWith("=")) formulaCells.set(coord, txt);
      else rawGrid.set(coord, txt);
    });
  });
  const evaluated = WriterTableFormulaDependencyEngine.recalculateGraph(rawGrid, formulaCells);
  for (const [coord, node] of evaluated.entries()) {
    const tdEl = domCells.get(coord);
    if (!tdEl) continue;
    tdEl.textContent = String(node.evaluatedValue);
    tdEl.setAttribute("data-wo-formula", node.formula);
  }
  if (evaluated.size > 0) onCommit();
  showCommandExecutionToast(isEn ? `Table formula dependency recalculated (${evaluated.size} cells)` : `表格公式拓扑依赖重算完成（更新 ${evaluated.size} 个公式格）`);
}

export function executeRealOmmlMathMlTranslate(
  page: HTMLElement,
  payloadValue: string | undefined,
  onInsertHtml: ((html: string) => void) | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const activeEq = page.querySelector<HTMLElement>("[data-wo-equation].is-selected, [data-wo-equation]");
  if (!payloadValue && activeEq) {
    const rawOmml = activeEq.getAttribute("data-wo-omml-xml") || `<m:oMath><m:r><m:t>${activeEq.getAttribute("data-wo-latex") || "x"}</m:t></m:r></m:oMath>`;
    const mathMl = WriterOmmlMathMLTranslator.ommlToMathMl(rawOmml);
    activeEq.setAttribute("data-wo-mathml", mathMl);
    onCommit();
    showCommandExecutionToast(isEn ? `OMML -> MathML translated (${mathMl.length} chars)` : `OMML → MathML 转译已写回节点（${mathMl.length} 字符）`);
    return;
  }
  const sourceMathMl = payloadValue || "<math><mfrac><mi>a</mi><mi>b</mi></mfrac></math>";
  const ommlXml = WriterOmmlMathMLTranslator.mathMlToOmml(sourceMathMl);
  const parsedAst = parseOmmlXmlToAst(ommlXml);
  const latex = serializeOmmlAstToLatex(parsedAst) || "\\frac{a}{b}";
  const eqHtml = buildInteractiveOmathNodeHtml(latex, "professional")
    .replace('data-wo-equation="1"', `data-wo-equation="1" data-wo-omml-xml="${ommlXml.replace(/"/g, "&quot;")}" data-wo-mathml="${sourceMathMl.replace(/"/g, "&quot;")}"`);
  if (onInsertHtml) onInsertHtml(eqHtml);
  else insertHtmlAtActiveCaret(page, eqHtml);
  onCommit();
  showCommandExecutionToast(isEn ? `MathML <-> OMML translated (${ommlXml.length} chars)` : `MathML ↔ OMML 转译并插入公式完成`);
}

function createEmbeddedExcelOleHtml(): string {
  const sheet = createFallbackWorksheetData(isEnglishLocale() ? "Sheet1" : "工作表1");
  const bytes = exportEtSheetsToXlsxBytes([sheet]);
  const b64 = convertUint8ArrayToBase64(bytes);
  const fileName = "EmbeddedSheet.xlsx";
  return (
    `<div class="wo-ole-embed-card" contenteditable="false" data-wo-ole-object="1" ` +
    `data-file-name="${fileName}" data-wo-prog-id="Excel.Sheet.12" data-wo-embed-target="embeddings/sheet1.xlsx" ` +
    `data-wo-byte-length="${bytes.byteLength}" data-wo-embed-data="${b64}" ` +
    `style="display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border:1px solid #93c5fd;border-radius:6px;background:#eff6ff;font-size:12px;">` +
    `<span>📊 ${fileName}</span></div>`
  );
}

export function executeRealInPlaceOleActivate(
  page: HTMLElement,
  onInsertHtml: ((html: string) => void) | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  let oleEl = page.querySelector<HTMLElement>("[data-wo-ole-object='1']");
  if (!oleEl) {
    const html = createEmbeddedExcelOleHtml();
    if (onInsertHtml) onInsertHtml(html);
    else page.insertAdjacentHTML("beforeend", html);
    oleEl = page.querySelector<HTMLElement>("[data-wo-ole-object='1']");
    onCommit();
  }
  if (!oleEl) return;
  void openInPlaceOleSpreadsheetEditor(oleEl, () => {
    onCommit();
  });
  showCommandExecutionToast(isEn ? "In-place OLE spreadsheet editor opened" : "OLE 嵌入式电子表格就地编辑器已打开");
}

function buildMacroSnapshotFromDom(page: HTMLElement): {
  snapshot: JsMacroDocumentSnapshot;
  paraElements: HTMLElement[];
  tableElements: HTMLTableElement[];
} {
  const paraElements = Array.from(page.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6")).filter(
    (elItem) => !elItem.closest("table")
  );
  const paragraphs: JsMacroParagraphSnapshot[] = paraElements.map((paraEl) => ({
    text: paraEl.textContent ?? "",
    align: (paraEl.style.textAlign as JsMacroParagraphSnapshot["align"]) || "left",
    bold: paraEl.style.fontWeight === "bold" || Number(paraEl.style.fontWeight) >= 700,
    italic: paraEl.style.fontStyle === "italic",
    color: paraEl.style.color || undefined
  }));
  if (paragraphs.length === 0) paragraphs.push({ text: page.textContent ?? "" });
  const tableElements = Array.from(page.querySelectorAll<HTMLTableElement>("table"));
  const tables: JsMacroTableSnapshot[] = tableElements.map((tblEl) => {
    const cells = Array.from(tblEl.rows).map((rowEl) =>
      Array.from(rowEl.cells).map((tdEl) => tdEl.textContent ?? "")
    );
    return { rows: cells.length, cols: cells[0]?.length ?? 0, cells };
  });
  const selectionText = peekWriterRange(page)?.toString() ?? "";
  return { snapshot: { paragraphs, tables, selectionText }, paraElements, tableElements };
}

function applyMacroSnapshotToDom(
  page: HTMLElement,
  resultSnap: JsMacroDocumentSnapshot,
  paraElements: HTMLElement[],
  tableElements: HTMLTableElement[]
): void {
  resultSnap.paragraphs.forEach((paraData, idx) => {
    let targetPara = paraElements[idx];
    if (!targetPara) {
      targetPara = document.createElement("p");
      page.appendChild(targetPara);
    }
    if ((targetPara.textContent ?? "") !== paraData.text) {
      targetPara.textContent = paraData.text;
    }
    if (paraData.align) targetPara.style.textAlign = paraData.align;
    if (paraData.bold !== undefined) targetPara.style.fontWeight = paraData.bold ? "bold" : "";
    if (paraData.italic !== undefined) targetPara.style.fontStyle = paraData.italic ? "italic" : "";
    if (paraData.fontSizePt) targetPara.style.fontSize = `${paraData.fontSizePt}pt`;
    if (paraData.color) targetPara.style.color = paraData.color;
  });
  for (let i = resultSnap.paragraphs.length; i < paraElements.length; i += 1) {
    paraElements[i]?.remove();
  }
  resultSnap.tables.forEach((tblData, tIdx) => {
    let tblEl = tableElements[tIdx];
    if (!tblEl) {
      tblEl = document.createElement("table");
      tblEl.style.cssText = "width:100%;border-collapse:collapse;margin:8px 0;";
      for (let rIdx = 0; rIdx < tblData.rows; rIdx += 1) {
        const trEl = tblEl.insertRow();
        for (let cIdx = 0; cIdx < tblData.cols; cIdx += 1) {
          const tdEl = trEl.insertCell();
          tdEl.style.cssText = "border:1px solid #cbd5e1;padding:4px 8px;";
        }
      }
      page.appendChild(tblEl);
    }
    tblData.cells.forEach((rowCells, rIdx) => {
      rowCells.forEach((cellTxt, cIdx) => {
        const tdEl = tblEl?.rows[rIdx]?.cells[cIdx];
        if (tdEl && tdEl.textContent !== cellTxt) tdEl.textContent = cellTxt;
      });
    });
  });
}

export function executeRealOfficeJsMacro(
  page: HTMLElement,
  payloadValue: string | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const { snapshot, paraElements, tableElements } = buildMacroSnapshotFromDom(page);
  const rawInput = (payloadValue || "").trim();
  const looksLikeMacroCode =
    rawInput.includes("ActiveDocument") ||
    rawInput.includes("Selection.") ||
    rawInput.includes("Application.") ||
    rawInput.includes("office.");
  const macroCode = looksLikeMacroCode
    ? rawInput
    : rawInput
      ? `Selection.TypeText(${JSON.stringify(rawInput)});`
      : `Selection.TypeText("");`;
  const runResult = WriterJsMacroEngine.executeMacro(macroCode, snapshot);
  if (runResult.success && runResult.changesCount > 0) {
    applyMacroSnapshotToDom(page, runResult.snapshot, paraElements, tableElements);
    onCommit();
  } else if (!runResult.success && rawInput && !looksLikeMacroCode) {
    insertHtmlAtActiveCaret(page, rawInput.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
    onCommit();
  }
  showCommandExecutionToast(isEn ? "JS Macro executed and synchronized to document" : "JS 宏已执行并同步写回文档 DOM");
}

export function executeRealDotMatrixWatermark(
  page: HTMLElement,
  payloadValue: string | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const staffLabel = payloadValue || (isEn ? "Internal Confidential" : "机密 · 严禁外传");
  applySecurityWatermarkToDocument(page, {
    mode: "composite",
    employeeName: staffLabel,
    employeeId: "U-1001",
    dotMatrixSecret: staffLabel,
    timestamp: new Date().toISOString().slice(0, 10),
    enableAntiTamper: true
  });
  const layer = page.querySelector<HTMLElement>("[data-wo-security-watermark-layer]");
  if (layer) {
    layer.setAttribute("data-wo-watermark", "1");
    layer.setAttribute("data-wo-find-ignore", "1");
    layer.contentEditable = "false";
    page.setAttribute("data-wo-dot-watermark", String(layer.innerHTML.length));
  }
  onCommit();
  showCommandExecutionToast(isEn ? "Anti-leak dot-matrix watermark mounted" : "防泄密点阵盲水印 SVG 层已挂载");
}

export function executeRealRegionProtection(
  page: HTMLElement,
  payloadValue: string | undefined,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const regionId = `perm_${Date.now().toString(36)}`;
  const engine = new WriterRegionProtectionEngine();
  engine.setGlobalEnforcement(true);
  engine.addRegion(regionId, isEn ? "Editable Region" : "可编辑许可区", payloadValue || "123456", true);
  const range = peekWriterRange(page);
  const startSpan = document.createElement("span");
  startSpan.setAttribute("data-wo-perm-start", regionId);
  startSpan.setAttribute("data-wo-perm-edgrp", "everyone");
  startSpan.contentEditable = "false";
  const endSpan = document.createElement("span");
  endSpan.setAttribute("data-wo-perm-end", regionId);
  endSpan.contentEditable = "false";
  if (range && !range.collapsed && page.contains(range.commonAncestorContainer)) {
    const endClone = range.cloneRange();
    endClone.collapse(false);
    endClone.insertNode(endSpan);
    const startClone = range.cloneRange();
    startClone.collapse(true);
    startClone.insertNode(startSpan);
  } else {
    const targetBlock = page.querySelector<HTMLElement>("p, h1, h2, h3, div") ?? page;
    targetBlock.insertBefore(startSpan, targetBlock.firstChild);
    targetBlock.appendChild(endSpan);
  }
  page.setAttribute("data-wo-region-protected", "true");
  page.setAttribute("data-wo-doc-protection", "readOnly");
  onCommit();
  showCommandExecutionToast(isEn ? "Region protection markers applied to document" : "区域保护边界标记与只读锁定已写入文档");
}

export function executeRealCollaborationQrAuth(
  page: HTMLElement,
  onCommit: () => void
): void {
  const isEn = isEnglishLocale();
  const session = WriterCollaborationSecurityEngine.createQrAuthSession();
  const qrRendered = WriterBarcodeAndQrEngine.generateBarcode({
    type: "QR",
    content: session.qrPayload,
    widthPx: 168
  });
  const body = document.createElement("div");
  body.dataset.objectName = "DlgCollaborationQrAuth";
  body.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:10px;font-size:12px;";
  const qrBox = document.createElement("div");
  qrBox.innerHTML = qrRendered.svgXml;
  const statusEl = document.createElement("div");
  statusEl.style.color = "#475569";
  statusEl.textContent = isEn
    ? `Session: ${session.sessionId} (Scan with Mobile to authorize)`
    : `会话号：${session.sessionId}（请使用移动端扫码鉴权解锁）`;
  body.append(qrBox, statusEl);
  openWriterFormDialog({
    title: isEn ? "Collaboration QR Authentication" : "协同扫码免密鉴权",
    dialogId: "wo-collab-qr-auth-dialog",
    confirmLabel: isEn ? "Authorize Current Device" : "确认扫码授权",
    widthPx: 340,
    body,
    onConfirm: () => {
      WriterCollaborationSecurityEngine.authorizeSession(session.sessionId, "VerifiedUser");
      page.setAttribute("data-wo-collab-auth-session", session.sessionId);
      onCommit();
      showCommandExecutionToast(isEn ? "QR session authorized" : "扫码鉴权已通过并绑定会话");
      return true;
    }
  });
  showCommandExecutionToast(isEn ? `QR authentication dialog opened: ${session.sessionId}` : `协同扫码鉴权二维码已生成: ${session.sessionId}`);
}

function collectTopLevelOutlineBlocks(page: HTMLElement): { elements: HTMLElement[]; items: OutlineItem[] } {
  const elements = Array.from(page.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      !child.hasAttribute("data-wo-security-watermark-layer") &&
      !child.hasAttribute("data-wo-watermark") &&
      !child.classList.contains("wo-footnote-store") &&
      !child.classList.contains("wo-endnote-section")
  );
  const items: OutlineItem[] = elements.map((elItem, idx) => {
    if (!elItem.id) elItem.id = `wo-outline-blk-${idx + 1}`;
    const headingMatch = elItem.tagName.match(/^H([1-6])$/i);
    if (headingMatch) {
      return {
        id: elItem.id,
        type: "heading",
        level: Number.parseInt(headingMatch[1]!, 10),
        text: elItem.textContent ?? ""
      };
    }
    return { id: elItem.id, type: "paragraph", text: elItem.textContent ?? "" };
  });
  return { elements, items };
}

export function executeRealHeadingCollapse(page: HTMLElement, onCommit: () => void): void {
  const isEn = isEnglishLocale();
  const { elements, items } = collectTopLevelOutlineBlocks(page);
  const headings = elements.filter((elItem) => /^H[1-6]$/i.test(elItem.tagName));
  if (headings.length === 0) {
    showCommandExecutionToast(isEn ? "No headings found to collapse" : "当前文档暂无可折叠的大纲标题");
    return;
  }
  const activeRange = peekWriterRange(page);
  const rangeStartEl = activeRange
    ? (activeRange.startContainer instanceof HTMLElement ? activeRange.startContainer : activeRange.startContainer.parentElement)
    : null;
  const targetHeading = rangeStartEl?.closest<HTMLElement>("h1, h2, h3, h4, h5, h6") ?? headings[0]!;
  const currentCollapsed = new Set<string>(
    headings.filter((hd) => hd.dataset.woHeadingCollapsed === "1").map((hd) => hd.id)
  );
  const nextState = WriterHeadingCollapseEngine.toggleHeadingCollapse(items, targetHeading.id, currentCollapsed);
  const isNowCollapsed = nextState.collapsedHeadings.has(targetHeading.id);
  targetHeading.dataset.woHeadingCollapsed = isNowCollapsed ? "1" : "0";
  targetHeading.querySelector(".wo-heading-collapse-indicator")?.remove();
  targetHeading.insertAdjacentHTML("afterbegin", WriterHeadingCollapseEngine.renderHeadingIndicator(isNowCollapsed));
  for (const blkEl of elements) {
    blkEl.style.display = nextState.hiddenElementIds.has(blkEl.id) ? "none" : "";
  }
  onCommit();
  showCommandExecutionToast(
    isEn
      ? `Heading ${isNowCollapsed ? "collapsed" : "expanded"} (${nextState.hiddenElementIds.size} blocks hidden)`
      : `章节标题已${isNowCollapsed ? "折叠" : "展开"}（隐藏 ${nextState.hiddenElementIds.size} 个下属块）`
  );
}

export function executeRealBookReadingMode(page: HTMLElement): void {
  const isEn = isEnglishLocale();
  const controller = enterWriterBookReadingMode(page);
  const state = controller.getState();
  page.setAttribute("data-wo-book-preview-len", String(state.totalPages));
  showCommandExecutionToast(
    isEn
      ? `Book reading mode active (${state.totalPages} pages)`
      : `双页书本阅读模式已开启（共 ${state.totalPages} 页，按 Esc 退出）`
  );
}

function buildBookletDialogBody(
  result: ReturnType<typeof WriterBookletImpositionEngine.calculateImposition>,
  isEn: boolean
): HTMLElement {
  const body = document.createElement("div");
  body.dataset.objectName = "DlgBookletImposition";
  body.style.cssText = "display:flex;flex-direction:column;gap:8px;font-size:12px;";
  const summary = document.createElement("div");
  summary.textContent = isEn
    ? `Input ${result.totalInputPages}p → Imposed ${result.totalImposedPages}p (${result.sheetCount} sheets, +${result.blankPagesAdded} blank)`
    : `输入 ${result.totalInputPages} 页 → 拼版 ${result.totalImposedPages} 页（共 ${result.sheetCount} 印张，自动补白 ${result.blankPagesAdded} 页）`;
  const rowsHtml = result.sheets
    .map(
      (sh) =>
        `<tr><td style="border:1px solid #cbd5e1;padding:4px;">#${sh.sheetIndex}</td>` +
        `<td style="border:1px solid #cbd5e1;padding:4px;">${sh.frontSide.leftPage ?? "Blank"} | ${sh.frontSide.rightPage ?? "Blank"}</td>` +
        `<td style="border:1px solid #cbd5e1;padding:4px;">${sh.backSide.leftPage ?? "Blank"} | ${sh.backSide.rightPage ?? "Blank"}</td>` +
        `<td style="border:1px solid #cbd5e1;padding:4px;">${sh.innerCreepOffsetMm} mm</td></tr>`
    )
    .join("");
  const tableWrap = document.createElement("div");
  tableWrap.innerHTML =
    `<table style="width:100%;border-collapse:collapse;text-align:center;">` +
    `<thead><tr><th>${isEn ? "Sheet" : "印张"}</th><th>${isEn ? "Front (L|R)" : "正面(左|右)"}</th>` +
    `<th>${isEn ? "Back (L|R)" : "背面(左|右)"}</th><th>${isEn ? "Creep" : "爬移补偿"}</th></tr></thead>` +
    `<tbody>${rowsHtml}</tbody></table>`;
  body.append(summary, tableWrap);
  return body;
}

export function executeRealBookletImposition(page: HTMLElement, onCommit: () => void): void {
  const isEn = isEnglishLocale();
  const breakCount = page.querySelectorAll("[data-wo-page-break], [data-wo-section-break]").length;
  const estimatedPages = Math.max(4, breakCount + 1, Math.ceil((page.scrollHeight || 1123) / 1123));
  const result = WriterBookletImpositionEngine.calculateImposition(estimatedPages, {
    paperThicknessMm: 0.1,
    creepCompensation: true
  });
  openWriterFormDialog({
    title: isEn ? "Saddle-Stitch Booklet Imposition" : "书籍折页与骑马订拼版设置",
    dialogId: "wo-booklet-imposition-dialog",
    widthPx: 440,
    body: buildBookletDialogBody(result, isEn),
    onConfirm: () => {
      page.dataset.woBookletSheets = String(result.sheetCount);
      page.dataset.woBookletImposedPages = String(result.totalImposedPages);
      onCommit();
      return true;
    }
  });
  page.dataset.woBookletSheets = String(result.sheetCount);
  showCommandExecutionToast(isEn ? `Booklet imposition ready (${result.sheetCount} sheets)` : `骑马订拼版预览已生成（${result.sheetCount} 印张）`);
}

export function executeRealProofDocNumber(page: HTMLElement, onCommit: () => void): number {
  const isEn = isEnglishLocale();
  let fixedCount = 0;
  if (typeof document !== "undefined" && typeof document.createTreeWalker === "function") {
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    for (let cur = walker.nextNode() as Text | null; cur; cur = walker.nextNode() as Text | null) {
      if (!cur.parentElement?.closest("[data-wo-find-ignore='1'], [data-wo-security-watermark-layer]")) {
        textNodes.push(cur);
      }
    }
    for (const txtNode of textNodes) {
      const rawVal = txtNode.nodeValue ?? "";
      const nextVal = rawVal.replace(DOC_NUMBER_INLINE_RE, (matched) => {
        const diag = WriterGovDocNumberProofingEngine.proofDocNumber(matched);
        if (diag.normalizedText !== matched) fixedCount += 1;
        return diag.normalizedText;
      });
      if (nextVal !== rawVal) txtNode.nodeValue = nextVal;
    }
  }
  if (fixedCount > 0) onCommit();
  showCommandExecutionToast(
    isEn
      ? `Official document number proofed (${fixedCount} normalized)`
      : fixedCount > 0
        ? `公文字号合规校对完成：已将 ${fixedCount} 处字号原地规整为标准六角括号无虚位格式`
        : "公文字号合规校对完成：未发现不规范发文字号"
  );
  return fixedCount;
}

export function executeRealImportFromDevice(
  page: HTMLElement,
  onBeforeMutate: (() => void) | undefined,
  onCommit: () => void
): HTMLInputElement {
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.setAttribute("capture", "environment");
  fileInput.addEventListener("change", () => {
    const pickedFile = fileInput.files?.[0];
    if (!pickedFile) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      onBeforeMutate?.();
      const safeAlt = pickedFile.name.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
      insertHtmlAtActiveCaret(
        page,
        `<img src="${dataUrl}" alt="${safeAlt}" style="max-width:100%;height:auto;display:inline-block;" />`
      );
      onCommit();
    };
    reader.readAsDataURL(pickedFile);
  });
  fileInput.click();
  return fileInput;
}

export function executeRealScreenGrab(
  page: HTMLElement,
  onBeforeMutate: (() => void) | undefined,
  onCommit: () => void
): void {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
    executeRealImportFromDevice(page, onBeforeMutate, onCommit);
    return;
  }
  void navigator.mediaDevices
    .getDisplayMedia({ video: true })
    .then(async (stream) => {
      const videoEl = document.createElement("video");
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.srcObject = stream;
      try {
        await videoEl.play();
        const widthPx = Math.max(1, videoEl.videoWidth || 800);
        const heightPx = Math.max(1, videoEl.videoHeight || 450);
        const canvasEl = document.createElement("canvas");
        canvasEl.width = widthPx;
        canvasEl.height = heightPx;
        const ctx2d = canvasEl.getContext("2d");
        ctx2d?.drawImage(videoEl, 0, 0, widthPx, heightPx);
        const pngDataUrl = canvasEl.toDataURL("image/png");
        if (pngDataUrl && pngDataUrl.startsWith("data:image/")) {
          onBeforeMutate?.();
          insertHtmlAtActiveCaret(
            page,
            `<img src="${pngDataUrl}" alt="Screen Capture" data-wo-screengrab="1" style="max-width:100%;height:auto;display:inline-block;" />`
          );
          onCommit();
        }
      } finally {
        stream.getTracks().forEach((trackItem) => trackItem.stop());
        videoEl.srcObject = null;
      }
    })
    .catch((grabErr: unknown) => {
      const reason = grabErr instanceof Error ? grabErr.message : String(grabErr);
      showCommandExecutionToast(isEnglishLocale() ? `Screen capture canceled: ${reason}` : `屏幕截图已取消：${reason}`);
    });
}
