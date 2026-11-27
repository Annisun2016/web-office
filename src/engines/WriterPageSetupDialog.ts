import { showCommandExecutionToast, showNativeDialogModal } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";
import {
  MAX_GRID_CHARS_PER_LINE,
  MAX_GRID_LINES_PER_PAGE,
  MAX_MARGIN_CM,
  MAX_PAPER_CM,
  MIN_GRID_CHARS_PER_LINE,
  MIN_GRID_LINES_PER_PAGE,
  MIN_PAPER_CM,
  PAPER_OPTION_KEYS,
  computeGridLinePitchTw,
  getPresetPaperSizeCm,
  validatePageSetupState,
  type PageSetupDialogState,
  type PageSetupGridMode,
  type PageSetupTabKey
} from "./PageSetupSettings";

export interface PageSetupDialogCallbacks {
  onApply: (nextState: PageSetupDialogState) => void;
  onSaveAsDefault?: (defaultState: PageSetupDialogState) => void;
  onOpenLineNumbers?: () => void;
  onOpenPageBorders?: () => void;
  onOpenDrawingGrid?: () => void;
  onOpenFontDialog?: () => void;
}

const DIALOG_WIDTH_PX = 580;
const TAB_BTN_BASE_CSS = "padding:6px 14px;border:none;border-bottom:2px solid transparent;background:transparent;font-size:12px;cursor:pointer;color:var(--text-secondary, #64748b);";
const TAB_BTN_ACTIVE_CSS = "padding:6px 14px;border:none;border-bottom:2px solid #3662ec;background:var(--surface-bg, #ffffff);font-size:12px;font-weight:600;cursor:pointer;color:var(--text-primary, #1e293b);";
const FIELD_INPUT_CSS = "width:100%;height:24px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;box-sizing:border-box;font-size:12px;margin-top:3px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
const SECTION_TITLE_CSS = "font-size:12px;font-weight:600;color:var(--text-primary, #1e293b);margin:8px 0 6px;border-bottom:1px solid var(--border-color, #cbd5e1);padding-bottom:3px;";

interface PageSetupUiContext {
  state: PageSetupDialogState;
  previews: HTMLElement[];
  marginSideLabels: { leftCaption: HTMLElement | null; rightCaption: HTMLElement | null };
  paperInputs: { selectEl: HTMLSelectElement | null; widthEl: HTMLInputElement | null; heightEl: HTMLInputElement | null };
  gridPitchHint: HTMLElement | null;
  confirmDialog: () => void;
}

function createFieldBlock(labelText: string, controlEl: HTMLElement): HTMLLabelElement {
  const wrap = document.createElement("label");
  wrap.style.cssText = "display:flex;flex-direction:column;font-size:12px;color:var(--text-primary, #1e293b);";
  const caption = document.createElement("span");
  caption.textContent = labelText;
  wrap.append(caption, controlEl);
  return wrap;
}

function createNumberBox(
  objectName: string,
  value: number,
  minVal: number,
  maxVal: number,
  stepVal: string,
  onChangeVal: (numVal: number) => void
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.name = objectName;
  input.dataset.objectName = objectName;
  input.min = String(minVal);
  input.max = String(maxVal);
  input.step = stepVal;
  input.value = String(value);
  input.style.cssText = FIELD_INPUT_CSS;
  const handleSync = (): void => {
    const parsed = Number.parseFloat(input.value);
    onChangeVal(Number.isFinite(parsed) ? parsed : Number.NaN);
  };
  input.addEventListener("input", handleSync);
  input.addEventListener("change", handleSync);
  return input;
}

function createSelectBox(
  objectName: string,
  options: ReadonlyArray<{ value: string; label: string }>,
  currentVal: string,
  onChangeVal: (val: string) => void
): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = objectName;
  select.dataset.objectName = objectName;
  select.style.cssText = FIELD_INPUT_CSS;
  for (const item of options) {
    const opt = document.createElement("option");
    opt.value = item.value;
    opt.textContent = item.label;
    select.appendChild(opt);
  }
  select.value = currentVal;
  select.addEventListener("change", () => onChangeVal(select.value));
  return select;
}

function createPreviewWidget(objectName: string): HTMLElement {
  const host = document.createElement("div");
  host.dataset.objectName = objectName;
  host.style.cssText = "height:84px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #f8fafc);display:flex;align-items:center;justify-content:center;padding:6px;box-sizing:border-box;";
  return host;
}

function refreshAllPreviews(ctx: PageSetupUiContext): void {
  const st = ctx.state;
  const aspect = Math.max(0.4, Math.min(2.2, (st.paperWidthCm || 21) / Math.max(1, st.paperHeightCm || 29.7)));
  const sheetH = 64;
  const sheetW = Math.round(sheetH * aspect);
  const padT = Math.min(18, Math.round(st.marginTopCm * 2.2));
  const padB = Math.min(18, Math.round(st.marginBottomCm * 2.2));
  const padL = Math.min(18, Math.round(st.marginLeftCm * 2.2));
  const padR = Math.min(18, Math.round(st.marginRightCm * 2.2));
  const pitchPt = Number((computeGridLinePitchTw(st) / 20).toFixed(1));
  if (ctx.gridPitchHint) {
    ctx.gridPitchHint.textContent = t("writer.pageSetupDialog.gridPitchHint", { lines: st.linesPerPage, pitchPt });
  }
  for (const previewEl of ctx.previews) {
    previewEl.innerHTML = "";
    const paper = document.createElement("div");
    paper.style.cssText = `width:${sheetW}px;height:${sheetH}px;background:#ffffff;color:#1f2329;border:1px solid #64748b;box-shadow:1px 1px 3px rgba(15,23,42,0.18);padding:${padT}px ${padR}px ${padB}px ${padL}px;box-sizing:border-box;display:flex;flex-direction:column;gap:2px;`;
    for (let i = 0; i < 4; i += 1) {
      const lineBar = document.createElement("div");
      lineBar.style.cssText = `height:2px;background:#94a3b8;width:${i === 3 ? "60%" : "100%"};`;
      paper.appendChild(lineBar);
    }
    previewEl.appendChild(paper);
  }
}

function syncMarginSideLabels(ctx: PageSetupUiContext): void {
  const isSymmetric = ctx.state.multiPageMode === "mirror" || ctx.state.multiPageMode === "bookFold";
  if (ctx.marginSideLabels.leftCaption) {
    ctx.marginSideLabels.leftCaption.textContent = t(isSymmetric ? "writer.pageSetupDialog.marginInside" : "writer.pageSetupDialog.marginLeft");
  }
  if (ctx.marginSideLabels.rightCaption) {
    ctx.marginSideLabels.rightCaption.textContent = t(isSymmetric ? "writer.pageSetupDialog.marginOutside" : "writer.pageSetupDialog.marginRight");
  }
}

function applyOrientationChange(ctx: PageSetupUiContext, nextOrient: "portrait" | "landscape"): void {
  if (ctx.state.orientation === nextOrient) return;
  ctx.state.orientation = nextOrient;
  const prevW = ctx.state.paperWidthCm;
  ctx.state.paperWidthCm = ctx.state.paperHeightCm;
  ctx.state.paperHeightCm = prevW;
  if (ctx.paperInputs.widthEl) ctx.paperInputs.widthEl.value = String(ctx.state.paperWidthCm);
  if (ctx.paperInputs.heightEl) ctx.paperInputs.heightEl.value = String(ctx.state.paperHeightCm);
  refreshAllPreviews(ctx);
}

function buildOrientationCardsRow(ctx: PageSetupUiContext): HTMLElement {
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:12px;margin-top:8px;";
  const paintCardSelection = (cardEl: HTMLElement, isSelected: boolean): void => {
    cardEl.classList.toggle("is-selected", isSelected);
    cardEl.style.borderColor = isSelected ? "#3b82f6" : "var(--border-color, #cbd5e1)";
    cardEl.style.background = isSelected ? "rgba(59, 130, 246, 0.18)" : "var(--shell-bg, #f8fafc)";
    cardEl.style.color = "var(--text-primary, #1e293b)";
  };
  const makeCard = (objectName: string, mode: "portrait" | "landscape", labelKey: string): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.objectName = objectName;
    btn.style.cssText = "flex:1;padding:8px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #f8fafc);color:var(--text-primary, #1e293b);cursor:pointer;font-size:12px;";
    btn.textContent = t(labelKey);
    paintCardSelection(btn, ctx.state.orientation === mode);
    btn.addEventListener("click", () => {
      applyOrientationChange(ctx, mode);
      row.querySelectorAll("button").forEach((el) => {
        const isBtnSelected = el.dataset.objectName === (ctx.state.orientation === "portrait" ? "rcPortrait" : "rcLandscape");
        paintCardSelection(el as HTMLElement, isBtnSelected);
      });
    });
    btn.addEventListener("dblclick", () => {
      applyOrientationChange(ctx, mode);
      ctx.confirmDialog();
    });
    return btn;
  };
  row.append(
    makeCard("rcPortrait", "portrait", "writer.pageSetupDialog.portrait"),
    makeCard("rcLandscape", "landscape", "writer.pageSetupDialog.landscape")
  );
  return row;
}

function makeMarginCmField(
  ctx: PageSetupUiContext,
  objName: string,
  labelKey: string,
  getter: () => number,
  setter: (val: number) => void
): HTMLLabelElement {
  return createFieldBlock(
    t(labelKey),
    createNumberBox(objName, getter(), 0, MAX_MARGIN_CM, "0.1", (val) => {
      setter(val);
      refreshAllPreviews(ctx);
    })
  );
}

function buildMarginsGridFields(ctx: PageSetupUiContext): HTMLElement {
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;";
  const topField = makeMarginCmField(ctx, "ucTop", "writer.pageSetupDialog.marginTop", () => ctx.state.marginTopCm, (val) => { ctx.state.marginTopCm = val; });
  const botField = makeMarginCmField(ctx, "ucBottom", "writer.pageSetupDialog.marginBottom", () => ctx.state.marginBottomCm, (val) => { ctx.state.marginBottomCm = val; });
  const leftField = makeMarginCmField(ctx, "ucInside", "writer.pageSetupDialog.marginLeft", () => ctx.state.marginLeftCm, (val) => { ctx.state.marginLeftCm = val; });
  const rightField = makeMarginCmField(ctx, "ucOutSide", "writer.pageSetupDialog.marginRight", () => ctx.state.marginRightCm, (val) => { ctx.state.marginRightCm = val; });
  const gutterField = makeMarginCmField(ctx, "ucGutter", "writer.pageSetupDialog.gutterWidth", () => ctx.state.gutterCm, (val) => { ctx.state.gutterCm = val; });
  ctx.marginSideLabels.leftCaption = leftField.querySelector("span");
  ctx.marginSideLabels.rightCaption = rightField.querySelector("span");
  syncMarginSideLabels(ctx);
  const gutterPosSel = createSelectBox("cbxGutterPosition", [
    { value: "left", label: t("writer.pageSetupDialog.gutterLeft") },
    { value: "top", label: t("writer.pageSetupDialog.gutterTop") }
  ], ctx.state.gutterPosition, (val) => {
    ctx.state.gutterPosition = val === "top" ? "top" : "left";
    refreshAllPreviews(ctx);
  });
  grid.append(topField, botField, leftField, rightField, gutterField, createFieldBlock(t("writer.pageSetupDialog.gutterPosition"), gutterPosSel));
  return grid;
}

function buildMarginsTab(ctx: PageSetupUiContext): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tsMargins";
  const multiSel = createSelectBox("cmbBookfold", [
    { value: "normal", label: t("writer.pageSetupDialog.multiNormal") },
    { value: "mirror", label: t("writer.pageSetupDialog.multiMirror") },
    { value: "twoOnOne", label: t("writer.pageSetupDialog.multiTwoOnOne") },
    { value: "bookFold", label: t("writer.pageSetupDialog.multiBookFold") }
  ], ctx.state.multiPageMode, (val) => {
    ctx.state.multiPageMode = val as PageSetupDialogState["multiPageMode"];
    syncMarginSideLabels(ctx);
    refreshAllPreviews(ctx);
  });
  const applySel = createSelectBox("cbxMarginsApplyto", [
    { value: "all", label: t("writer.pageSetupDialog.applyAll") },
    { value: "forward", label: t("writer.pageSetupDialog.applyForward") }
  ], ctx.state.applyTo, (val) => {
    ctx.state.applyTo = val === "forward" ? "forward" : "all";
  });
  const preview = createPreviewWidget("scPageSetupPreview");
  ctx.previews.push(preview);
  const bottomRow = document.createElement("div");
  bottomRow.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:10px;align-items:end;";
  bottomRow.append(createFieldBlock(t("writer.pageSetupDialog.multiPages"), multiSel), createFieldBlock(t("writer.pageSetupDialog.applyTo"), applySel));
  pane.append(buildMarginsGridFields(ctx), buildOrientationCardsRow(ctx), bottomRow, Object.assign(document.createElement("div"), { style: "margin-top:8px;" }));
  pane.lastElementChild?.appendChild(preview);
  return pane;
}

function buildPaperSizeSelector(ctx: PageSetupUiContext, widthInput: HTMLInputElement, heightInput: HTMLInputElement): HTMLSelectElement {
  return createSelectBox(
    "cbxPaperSize",
    PAPER_OPTION_KEYS.map((key) => ({ value: key, label: t(`writer.pageSetupDialog.paper_${key}`) })),
    ctx.state.paperKey,
    (val) => {
      ctx.state.paperKey = val;
      if (val !== "custom") {
        const dims = getPresetPaperSizeCm(val, ctx.state.orientation === "landscape");
        ctx.state.paperWidthCm = dims.widthCm;
        ctx.state.paperHeightCm = dims.heightCm;
        widthInput.value = String(dims.widthCm);
        heightInput.value = String(dims.heightCm);
      }
      refreshAllPreviews(ctx);
    }
  );
}

function buildPaperTab(ctx: PageSetupUiContext): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tsPaper";
  const widthInput = createNumberBox("ucPaperWidth", ctx.state.paperWidthCm, MIN_PAPER_CM, MAX_PAPER_CM, "0.1", (val) => {
    ctx.state.paperWidthCm = val;
    ctx.state.paperKey = "custom";
    if (ctx.paperInputs.selectEl) ctx.paperInputs.selectEl.value = "custom";
    refreshAllPreviews(ctx);
  });
  const heightInput = createNumberBox("ucPaperHeight", ctx.state.paperHeightCm, MIN_PAPER_CM, MAX_PAPER_CM, "0.1", (val) => {
    ctx.state.paperHeightCm = val;
    ctx.state.paperKey = "custom";
    if (ctx.paperInputs.selectEl) ctx.paperInputs.selectEl.value = "custom";
    refreshAllPreviews(ctx);
  });
  const paperSel = buildPaperSizeSelector(ctx, widthInput, heightInput);
  ctx.paperInputs = { selectEl: paperSel, widthEl: widthInput, heightEl: heightInput };
  const trayOptions = [
    { value: "default", label: t("writer.pageSetupDialog.trayDefault") },
    { value: "auto", label: t("writer.pageSetupDialog.trayAuto") },
    { value: "manual", label: t("writer.pageSetupDialog.trayManual") }
  ];
  const grid = document.createElement("div");
  grid.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;";
  const sizeWrap = createFieldBlock(t("writer.pageSetupDialog.paperSize"), paperSel);
  sizeWrap.style.gridColumn = "span 2";
  grid.append(
    sizeWrap,
    createFieldBlock(t("writer.pageSetupDialog.paperWidth"), widthInput),
    createFieldBlock(t("writer.pageSetupDialog.paperHeight"), heightInput),
    createFieldBlock(t("writer.pageSetupDialog.firstPageTray"), createSelectBox("lbxFirstPage", trayOptions, ctx.state.firstPageTray, (val) => { ctx.state.firstPageTray = val; })),
    createFieldBlock(t("writer.pageSetupDialog.otherPageTray"), createSelectBox("lbxOtherPage", trayOptions, ctx.state.otherPagesTray, (val) => { ctx.state.otherPagesTray = val; }))
  );
  const preview = createPreviewWidget("scPageSetupPreview1");
  ctx.previews.push(preview);
  const previewWrap = Object.assign(document.createElement("div"), { style: "margin-top:10px;" });
  previewWrap.appendChild(preview);
  pane.append(grid, previewWrap);
  return pane;
}

function createCheckLabel(objectName: string, labelText: string, isChecked: boolean, onToggle: (next: boolean) => void): HTMLLabelElement {
  const label = document.createElement("label");
  label.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-primary, #1e293b);cursor:pointer;";
  const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: isChecked });
  box.dataset.objectName = objectName;
  box.addEventListener("change", () => onToggle(box.checked));
  label.append(box, document.createTextNode(labelText));
  return label;
}

function buildLayoutActionButtons(callbacks: PageSetupDialogCallbacks): HTMLElement {
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:8px;margin-top:12px;";
  const lineNumBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.pageSetupDialog.lineNumbersBtn") });
  lineNumBtn.dataset.objectName = "bnLineNumbers";
  lineNumBtn.addEventListener("click", () => callbacks.onOpenLineNumbers?.());
  const borderBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.pageSetupDialog.bordersBtn") });
  borderBtn.dataset.objectName = "bnBorder";
  borderBtn.addEventListener("click", () => callbacks.onOpenPageBorders?.());
  btnRow.append(lineNumBtn, borderBtn);
  return btnRow;
}

function buildLayoutTab(ctx: PageSetupUiContext, callbacks: PageSetupDialogCallbacks): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tsLayout";
  const topGrid = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;" });
  topGrid.append(
    createFieldBlock(t("writer.pageSetupDialog.sectionStart"), createSelectBox("cbxSectionStart", [
      { value: "continuous", label: t("writer.pageSetupDialog.secContinuous") },
      { value: "newColumn", label: t("writer.pageSetupDialog.secNewColumn") },
      { value: "newPage", label: t("writer.pageSetupDialog.secNewPage") },
      { value: "evenPage", label: t("writer.pageSetupDialog.secEvenPage") },
      { value: "oddPage", label: t("writer.pageSetupDialog.secOddPage") }
    ], ctx.state.sectionStart, (val) => { ctx.state.sectionStart = val as PageSetupDialogState["sectionStart"]; })),
    createFieldBlock(t("writer.pageSetupDialog.vertAlign"), createSelectBox("cbxVerticalAlign", [
      { value: "top", label: t("writer.pageSetupDialog.valignTop") },
      { value: "center", label: t("writer.pageSetupDialog.valignCenter") },
      { value: "justified", label: t("writer.pageSetupDialog.valignJustified") },
      { value: "bottom", label: t("writer.pageSetupDialog.valignBottom") }
    ], ctx.state.verticalAlign, (val) => { ctx.state.verticalAlign = val as PageSetupDialogState["verticalAlign"]; }))
  );
  const hfChecks = Object.assign(document.createElement("div"), { style: "display:flex;gap:16px;margin:10px 0 6px;" });
  hfChecks.append(
    createCheckLabel("cbDiffevenodd", t("writer.pageSetupDialog.diffOddEven"), ctx.state.isOddEvenDifferent, (next) => { ctx.state.isOddEvenDifferent = next; }),
    createCheckLabel("cbDifffirstpage", t("writer.pageSetupDialog.diffFirstPage"), ctx.state.isFirstPageDifferent, (next) => { ctx.state.isFirstPageDifferent = next; })
  );
  const hfRow = Object.assign(document.createElement("div"), { style: "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;" });
  hfRow.append(
    createFieldBlock(t("writer.pageSetupDialog.headerDist"), createNumberBox("ucHeader", ctx.state.headerDistCm, 0, MAX_MARGIN_CM, "0.1", (val) => { ctx.state.headerDistCm = val; })),
    createFieldBlock(t("writer.pageSetupDialog.footerDist"), createNumberBox("ucFooter", ctx.state.footerDistCm, 0, MAX_MARGIN_CM, "0.1", (val) => { ctx.state.footerDistCm = val; }))
  );
  const preview = createPreviewWidget("scPageSetupPreview2");
  ctx.previews.push(preview);
  const previewHost = Object.assign(document.createElement("div"), { style: "margin-top:10px;" });
  previewHost.appendChild(preview);
  pane.append(topGrid, hfChecks, hfRow, buildLayoutActionButtons(callbacks), previewHost);
  return pane;
}

function buildGridModeRadios(ctx: PageSetupUiContext, charInput: HTMLInputElement, lineInput: HTMLInputElement): HTMLElement {
  const box = document.createElement("div");
  box.style.cssText = "display:flex;flex-direction:column;gap:5px;margin:6px 0;";
  const modes: ReadonlyArray<{ obj: string; mode: PageSetupGridMode; labelKey: string }> = [
    { obj: "rbNoGrid", mode: "default", labelKey: "writer.pageSetupDialog.gridNone" },
    { obj: "rbSpecifyLineGrid", mode: "lines", labelKey: "writer.pageSetupDialog.gridLinesOnly" },
    { obj: "rbSpecifyLineCharGrid", mode: "linesAndChars", labelKey: "writer.pageSetupDialog.gridLinesAndChars" },
    { obj: "rbTextSnapsToCharGrid", mode: "snapToChars", labelKey: "writer.pageSetupDialog.gridSnapChars" }
  ];
  const syncGridInputStates = (): void => {
    const isLinesEnabled = ctx.state.gridMode !== "default";
    const isCharsEnabled = ctx.state.gridMode === "linesAndChars" || ctx.state.gridMode === "snapToChars";
    charInput.disabled = !isCharsEnabled;
    lineInput.disabled = !isLinesEnabled;
  };
  for (const item of modes) {
    const label = document.createElement("label");
    label.style.cssText = "display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-primary, #1e293b);cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), {
      type: "radio",
      name: "woPageSetupGridMode",
      value: item.mode,
      checked: ctx.state.gridMode === item.mode
    });
    radio.dataset.objectName = item.obj;
    radio.addEventListener("change", () => {
      ctx.state.gridMode = item.mode;
      syncGridInputStates();
      refreshAllPreviews(ctx);
    });
    label.append(radio, document.createTextNode(t(item.labelKey)));
    box.appendChild(label);
  }
  syncGridInputStates();
  return box;
}

function buildGridDirectionRow(ctx: PageSetupUiContext): HTMLElement {
  const dirRow = document.createElement("div");
  dirRow.style.cssText = "display:flex;gap:14px;align-items:center;font-size:12px;color:var(--text-primary, #1e293b);";
  const makeDirRadio = (obj: string, dirVal: "horizontal" | "vertical", key: string): HTMLLabelElement => {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;align-items:center;gap:4px;cursor:pointer;";
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "woPageGridDir", checked: ctx.state.gridDirection === dirVal });
    radio.dataset.objectName = obj;
    radio.addEventListener("change", () => { ctx.state.gridDirection = dirVal; });
    lbl.append(radio, document.createTextNode(t(key)));
    return lbl;
  };
  dirRow.append(
    Object.assign(document.createElement("span"), { textContent: t("writer.pageSetupDialog.textDirection"), style: "font-weight:600;" }),
    makeDirRadio("rbHorizontal", "horizontal", "writer.pageSetupDialog.dirHorizontal"),
    makeDirRadio("rbVertical", "vertical", "writer.pageSetupDialog.dirVertical")
  );
  return dirRow;
}

function buildGridTab(ctx: PageSetupUiContext, callbacks: PageSetupDialogCallbacks): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tsDocumentGrid";
  const charInput = createNumberBox("seCharPerline", ctx.state.charsPerLine, MIN_GRID_CHARS_PER_LINE, MAX_GRID_CHARS_PER_LINE, "1", (val) => {
    ctx.state.charsPerLine = val;
    refreshAllPreviews(ctx);
  });
  const lineInput = createNumberBox("seLinesPerpage", ctx.state.linesPerPage, MIN_GRID_LINES_PER_PAGE, MAX_GRID_LINES_PER_PAGE, "1", (val) => {
    ctx.state.linesPerPage = val;
    refreshAllPreviews(ctx);
  });
  const countsGrid = document.createElement("div");
  countsGrid.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;margin-top:6px;";
  countsGrid.append(
    createFieldBlock(t("writer.pageSetupDialog.charsPerLine"), charInput),
    createFieldBlock(t("writer.pageSetupDialog.linesPerPage"), lineInput)
  );
  const pitchHint = Object.assign(document.createElement("div"), { style: "font-size:11px;color:var(--text-secondary, #64748b);margin-top:6px;" });
  ctx.gridPitchHint = pitchHint;
  const actionRow = Object.assign(document.createElement("div"), { style: "display:flex;gap:8px;margin-top:10px;" });
  const drawGridBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.pageSetupDialog.drawingGridBtn") });
  drawGridBtn.dataset.objectName = "bnDrawingGrid";
  drawGridBtn.addEventListener("click", () => callbacks.onOpenDrawingGrid?.());
  const fontBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.pageSetupDialog.fontSettingsBtn") });
  fontBtn.dataset.objectName = "bnFont";
  fontBtn.addEventListener("click", () => callbacks.onOpenFontDialog?.());
  actionRow.append(drawGridBtn, fontBtn);
  const secTitle = Object.assign(document.createElement("div"), { textContent: t("writer.pageSetupDialog.gridSection"), style: SECTION_TITLE_CSS });
  pane.append(buildGridDirectionRow(ctx), secTitle, buildGridModeRadios(ctx, charInput, lineInput), countsGrid, pitchHint, actionRow);
  return pane;
}

function buildColumnsTab(ctx: PageSetupUiContext): HTMLElement {
  const pane = document.createElement("div");
  pane.dataset.objectName = "tsColumns";
  pane.style.cssText = "display:flex;flex-direction:column;gap:10px;font-size:12px;color:var(--text-primary, #1e293b);";
  const presetRow = document.createElement("div");
  presetRow.style.cssText = "display:flex;gap:8px;";
  const colInput = createNumberBox("spPageSetupCols", ctx.state.columnsCount || 1, 1, 11, "1", (val) => {
    ctx.state.columnsCount = Math.max(1, Math.min(11, Math.round(val)));
    refreshAllPreviews(ctx);
  });
  const presets: ReadonlyArray<readonly [number, string]> = [
    [1, t("writer.insertDialogs.colsPresetOne")],
    [2, t("writer.insertDialogs.colsPresetTwo")],
    [3, t("writer.insertDialogs.colsPresetThree")]
  ];
  for (const [cnt, label] of presets) {
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: label });
    btn.dataset.colsPreset = String(cnt);
    btn.addEventListener("click", () => {
      ctx.state.columnsCount = cnt;
      colInput.value = String(cnt);
      refreshAllPreviews(ctx);
    });
    presetRow.appendChild(btn);
  }
  const lineChk = Object.assign(document.createElement("input"), { type: "checkbox", checked: Boolean(ctx.state.columnsHasLineBetween) });
  lineChk.dataset.objectName = "chkColsLineBetween";
  lineChk.addEventListener("change", () => { ctx.state.columnsHasLineBetween = lineChk.checked; });
  const chkLbl = document.createElement("label");
  chkLbl.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;color:var(--text-primary, #1e293b);";
  chkLbl.append(lineChk, document.createTextNode(t("writer.insertDialogs.colsLineBetweenChk")));
  pane.append(presetRow, createFieldBlock(t("writer.indexDlg.columnsLabel"), colInput), chkLbl);
  return pane;
}

function buildTabStrip(
  initialTab: PageSetupTabKey,
  panes: Record<PageSetupTabKey, HTMLElement>
): HTMLElement {
  const strip = document.createElement("div");
  strip.style.cssText = "display:flex;border-bottom:1px solid var(--border-color, #cbd5e1);margin:-6px -16px 10px;padding:0 12px;background:var(--shell-bg, #f8fafc);";
  const tabMeta: ReadonlyArray<{ key: PageSetupTabKey; labelKey: string }> = [
    { key: "margins", labelKey: "writer.pageSetupDialog.tabMargins" },
    { key: "paper", labelKey: "writer.pageSetupDialog.tabPaper" },
    { key: "layout", labelKey: "writer.pageSetupDialog.tabLayout" },
    { key: "grid", labelKey: "writer.pageSetupDialog.tabGrid" },
    { key: "columns", labelKey: "writer.insertDialogs.pageSetupTabColumns" }
  ];
  const buttons = new Map<PageSetupTabKey, HTMLButtonElement>();
  const activateTab = (targetKey: PageSetupTabKey): void => {
    tabMeta.forEach(({ key }) => {
      const btn = buttons.get(key);
      if (btn) btn.style.cssText = key === targetKey ? TAB_BTN_ACTIVE_CSS : TAB_BTN_BASE_CSS;
      panes[key].style.display = key === targetKey ? "block" : "none";
    });
  };
  for (const item of tabMeta) {
    const tabBtn = Object.assign(document.createElement("button"), { type: "button", textContent: t(item.labelKey) });
    tabBtn.dataset.tabKey = item.key;
    tabBtn.addEventListener("click", () => activateTab(item.key));
    buttons.set(item.key, tabBtn);
    strip.appendChild(tabBtn);
  }
  activateTab(initialTab);
  return strip;
}

function validateAndApplyPageSetup(
  state: PageSetupDialogState,
  onSuccess: (validState: PageSetupDialogState) => void
): boolean {
  const issue = validatePageSetupState(state);
  if (issue) {
    showNativeDialogModal(t("writer.pageSetupDialog.title"), t(issue.key, issue.params));
    return false;
  }
  onSuccess({ ...state });
  return true;
}

export function openWriterPageSetupDialog(
  initialState: PageSetupDialogState,
  initialTab: PageSetupTabKey,
  callbacks: PageSetupDialogCallbacks
): void {
  const state: PageSetupDialogState = { ...initialState };
  let closeDialogFn = (): void => {};
  const ctx: PageSetupUiContext = {
    state,
    previews: [],
    marginSideLabels: { leftCaption: null, rightCaption: null },
    paperInputs: { selectEl: null, widthEl: null, heightEl: null },
    gridPitchHint: null,
    confirmDialog: () => {
      if (validateAndApplyPageSetup(state, callbacks.onApply)) closeDialogFn();
    }
  };
  const body = document.createElement("div");
  body.dataset.objectName = "DlgPageSetup";
  const panes: Record<PageSetupTabKey, HTMLElement> = {
    margins: buildMarginsTab(ctx),
    paper: buildPaperTab(ctx),
    layout: buildLayoutTab(ctx, callbacks),
    grid: buildGridTab(ctx, callbacks),
    columns: buildColumnsTab(ctx)
  };
  const defaultBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: t("writer.pageSetupDialog.setAsDefaultBtn") });
  defaultBtn.dataset.objectName = "bnDefault";
  defaultBtn.style.marginTop = "10px";
  defaultBtn.addEventListener("click", () => {
    if (validateAndApplyPageSetup(state, (valid) => callbacks.onSaveAsDefault?.(valid))) {
      showCommandExecutionToast(t("writer.pageSetupDialog.savedAsDefaultToast"));
    }
  });
  body.append(buildTabStrip(initialTab, panes), panes.margins, panes.paper, panes.layout, panes.grid, panes.columns, defaultBtn);
  refreshAllPreviews(ctx);
  closeDialogFn = openWriterFormDialog({
    title: t("writer.pageSetupDialog.title"),
    dialogId: "wo-page-setup-dialog",
    body,
    widthPx: DIALOG_WIDTH_PX,
    onConfirm: () => validateAndApplyPageSetup(state, callbacks.onApply)
  });
}
