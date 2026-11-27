/**
 * 开发工具（CT_DevelopTools）上下文选项卡引擎：
 * - 宏安全性对话框（MacroSecurityInDevelopToolsTab）
 * - 9 种现代内容控件（ContentControl*）、设计模式（DesignMode）、原版 DlgContentControl 属性对话框（ControlProperties）、组合/取消组合
 * - 10 种传统表单控件（JDE_*）
 * - XML 映射侧栏（ToggleXmlMappingPane）与自定义 XML 架构/结构对话框（XmlSchema / XmlStructure）
 */

import { showCommandExecutionToast } from "../components/RibbonPopupMenu";
import { openWriterFormDialog } from "../components/WriterFormDialog";
import { t } from "../i18n";

const XML_PANE_ID = "wo-writer-xml-mapping-pane";
const DEFAULT_XML_SOURCE = `<DocumentMeta>\n  <Title>Project Report</Title>\n  <Author>Author Name</Author>\n  <Department>R&D</Department>\n  <PublishDate>2026-11-18</PublishDate>\n</DocumentMeta>`;

let macroSecurityLevel: "veryHigh" | "high" | "medium" | "low" = "high";
let customXmlSource = DEFAULT_XML_SOURCE;

/** 从 XML 片段中提取叶子节点路径与值列表（纯函数，供测试与映射窗格复用）。 */
export function extractSimpleXmlLeafNodes(xmlText: string): Array<{ path: string; tag: string; value: string }> {
  const leafRegex = /<([A-Za-z_][\w.-]*)>([^<>]*)<\/\1>/g;
  const nodes: Array<{ path: string; tag: string; value: string }> = [];
  const rootMatch = /^\s*<([A-Za-z_][\w.-]*)>/.exec(xmlText);
  const rootName = rootMatch ? rootMatch[1] : "Root";
  let match = leafRegex.exec(xmlText);
  while (match) {
    nodes.push({ path: `/${rootName}/${match[1]}`, tag: match[1], value: match[2].trim() });
    match = leafRegex.exec(xmlText);
  }
  return nodes;
}

/** 打开「宏安全性」对话框（MacroSecurityInDevelopToolsTab）。 */
export function openMacroSecurityDialog(): void {
  let nextSec = macroSecurityLevel;
  const levels: ReadonlyArray<readonly ["veryHigh" | "high" | "medium" | "low", string]> = [
    ["veryHigh", "writer.developTools.secVeryHigh"],
    ["high", "writer.developTools.secHigh"],
    ["medium", "writer.developTools.secMedium"],
    ["low", "writer.developTools.secLow"]
  ];
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);" });
  body.dataset.objectName = "MacroSecurityDlg";
  for (const [val, key] of levels) {
    const row = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:8px;cursor:pointer;" });
    const radio = Object.assign(document.createElement("input"), { type: "radio", name: "macroSecLevel", value: val, checked: val === macroSecurityLevel });
    radio.addEventListener("change", () => { if (radio.checked) nextSec = val; });
    row.append(radio, document.createTextNode(t(key)));
    body.appendChild(row);
  }
  openWriterFormDialog({
    title: t("writer.developTools.macroSecurityTitle"),
    dialogId: "wo-macro-security-dialog",
    body,
    widthPx: 380,
    onConfirm: () => {
      macroSecurityLevel = nextSec;
      showCommandExecutionToast(t("writer.developTools.macroSecuritySavedToast"));
      return true;
    }
  });
}

/** 构造 9 种现代内容控件的 HTML 片段。 */
export function buildContentControlHtml(normCmd: string): string | null {
  const wrapStyle = "display:inline-flex;align-items:center;gap:4px;margin:2px 4px;padding:2px 8px;border:1px solid #93c5fd;border-radius:4px;background:#f8fafc;font-size:12px;";
  if (normCmd === "contentcontrolrichtext" || normCmd === "contentcontroltext") {
    const kind = normCmd.endsWith("richtext") ? "richText" : "plainText";
    return `<span data-wo-cc="${kind}" data-wo-cc-title="${kind}" style="${wrapStyle}">${t("writer.developTools.ccPlaceholderText")}</span>`;
  }
  if (normCmd === "contentcontrolpicture") {
    return `<span contenteditable="false" data-wo-cc="picture" data-wo-cc-title="Picture" style="${wrapStyle};padding:8px 14px;border-style:dashed;">🖼 ${t("writer.developTools.ccPlaceholderPic")}</span>`;
  }
  if (normCmd === "contentcontrolbuildingblockgallery") {
    return `<span data-wo-cc="buildingBlock" data-wo-cc-title="Block" style="${wrapStyle}">${t("writer.developTools.ccPlaceholderBuilding")}</span>`;
  }
  if (normCmd === "contentcontrolcheckbox") {
    return `<label contenteditable="false" data-wo-cc="checkBox" data-wo-cc-title="Check" style="${wrapStyle};cursor:pointer;"><input type="checkbox"/><span>☐</span></label>`;
  }
  if (normCmd === "contentcontrolcombobox" || normCmd === "contentcontroldropdownlist") {
    const o1 = t("writer.developTools.ccComboOpt1");
    const o2 = t("writer.developTools.ccComboOpt2");
    const o3 = t("writer.developTools.ccComboOpt3");
    return `<span contenteditable="false" data-wo-cc="dropDown" data-wo-cc-title="List" style="${wrapStyle}"><select style="border:none;background:transparent;font-size:12px;"><option>${o1}</option><option>${o2}</option><option>${o3}</option></select></span>`;
  }
  if (normCmd === "contentcontroldata") {
    return `<span contenteditable="false" data-wo-cc="date" data-wo-cc-title="Date" style="${wrapStyle}"><input type="date" value="2026-11-18" style="border:none;background:transparent;font-size:12px;"/></span>`;
  }
  if (normCmd === "contentcontrolrepeating") {
    return `<div data-wo-cc="repeating" data-wo-cc-title="Repeating" style="margin:6px 0;padding:6px 10px;border:1px dashed #60a5fa;border-radius:4px;background:#f8fafc;"><div>${t("writer.developTools.ccRepeatingSample")} 1</div></div>`;
  }
  return null;
}

/** 构造 10 种传统 JDE 表单控件的 HTML 片段。 */
export function buildJdeFormControlHtml(normCmd: string): string | null {
  const box = "display:inline-flex;align-items:center;gap:4px;margin:2px 4px;vertical-align:middle;font-size:12px;";
  if (normCmd === "jde_commandbutton") {
    return `<span contenteditable="false" data-wo-jde="button" style="${box}"><button type="button" style="padding:3px 10px;border:1px solid #94a3b8;border-radius:3px;background:#f1f5f9;">${t("writer.developTools.jdeBtnText")}</button></span>`;
  }
  if (normCmd === "jde_checkbox") {
    return `<label contenteditable="false" data-wo-jde="checkbox" style="${box}"><input type="checkbox"/><span>${t("writer.developTools.jdeChkText")}</span></label>`;
  }
  if (normCmd === "jde_optionbutton") {
    return `<label contenteditable="false" data-wo-jde="radio" style="${box}"><input type="radio" name="woJdeRadio"/><span>${t("writer.developTools.jdeOptText")}</span></label>`;
  }
  if (normCmd === "jde_listbox") {
    return `<span contenteditable="false" data-wo-jde="listbox" style="${box}"><select size="2" style="font-size:12px;border:1px solid #cbd5e1;"><option>${t("writer.developTools.ccComboOpt1")}</option><option>${t("writer.developTools.ccComboOpt2")}</option></select></span>`;
  }
  if (normCmd === "jde_combobox") {
    return `<span contenteditable="false" data-wo-jde="combobox" style="${box}"><select style="height:24px;border:1px solid #cbd5e1;"><option>${t("writer.developTools.ccComboOpt1")}</option><option>${t("writer.developTools.ccComboOpt2")}</option></select></span>`;
  }
  if (normCmd === "jde_textbox") {
    return `<span contenteditable="false" data-wo-jde="textbox" style="${box}"><input type="text" value="TextBox" style="width:110px;height:22px;padding:0 4px;border:1px solid #cbd5e1;"/></span>`;
  }
  if (normCmd === "jde_label") {
    return `<span contenteditable="false" data-wo-jde="label" style="${box};padding:2px 6px;background:#f8fafc;border:1px dotted #cbd5e1;">${t("writer.developTools.jdeLblText")}</span>`;
  }
  if (normCmd === "jde_togglebutton") {
    return `<span contenteditable="false" data-wo-jde="toggle" style="${box}"><button type="button" onclick="this.dataset.on=this.dataset.on==='1'?'0':'1';this.style.background=this.dataset.on==='1'?'#dbeafe':'#f1f5f9';" style="padding:3px 10px;border:1px solid #60a5fa;border-radius:3px;background:#f1f5f9;">${t("writer.developTools.jdeToggleText")}</button></span>`;
  }
  if (normCmd === "jde_scrollbar") {
    return `<span contenteditable="false" data-wo-jde="scrollbar" style="${box}"><input type="range" min="0" max="100" value="50" style="width:100px;"/></span>`;
  }
  if (normCmd === "jde_spinbutton") {
    return `<span contenteditable="false" data-wo-jde="spin" style="${box}"><input type="number" value="1" style="width:60px;height:22px;border:1px solid #cbd5e1;"/></span>`;
  }
  return null;
}

function findActiveOrFirstContentControl(pageEl: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  if (sel && sel.anchorNode && pageEl.contains(sel.anchorNode)) {
    const base = sel.anchorNode.nodeType === Node.ELEMENT_NODE ? (sel.anchorNode as HTMLElement) : sel.anchorNode.parentElement;
    const hit = base?.closest<HTMLElement>("[data-wo-cc], [data-wo-jde]");
    if (hit && pageEl.contains(hit)) return hit;
  }
  return pageEl.querySelector<HTMLElement>("[data-wo-cc], [data-wo-jde]");
}

function applyCcPropertiesToTarget(
  target: HTMLElement | null,
  title: string,
  tag: string,
  showAs: string,
  isDelLocked: boolean,
  isEditLocked: boolean
): void {
  if (!target) return;
  target.dataset.woCcTitle = title;
  target.dataset.woCcTag = tag;
  target.dataset.woLockDel = isDelLocked ? "1" : "0";
  target.dataset.woLockEdit = isEditLocked ? "1" : "0";
  target.contentEditable = isEditLocked ? "false" : "true";
  target.style.borderStyle = showAs === "tags" ? "dashed" : "solid";
}

/** 对照原版 DlgContentControl 打开「内容控件属性」对话框（ControlProperties）。 */
export function openContentControlPropertiesDialog(pageEl: HTMLElement): void {
  const target = findActiveOrFirstContentControl(pageEl);
  const ctrlCss = "width:160px;height:24px;padding:0 6px;border:1px solid var(--border-color, #cbd5e1);border-radius:3px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  const leTitle = Object.assign(document.createElement("input"), { type: "text", name: "leTitle", value: target?.dataset.woCcTitle ?? "Title", style: ctrlCss });
  const leTag = Object.assign(document.createElement("input"), { type: "text", name: "leTag", value: target?.dataset.woCcTag ?? "tag_1", style: ctrlCss });
  const cbShowAs = document.createElement("select");
  cbShowAs.name = "cbShowAs";
  cbShowAs.style.cssText = ctrlCss;
  cbShowAs.append(
    Object.assign(document.createElement("option"), { value: "box", textContent: t("writer.developTools.ccShowBounding") }),
    Object.assign(document.createElement("option"), { value: "tags", textContent: t("writer.developTools.ccShowStartEnd") })
  );
  const chkDel = Object.assign(document.createElement("input"), { type: "checkbox", name: "cbControlLocked", checked: target?.dataset.woLockDel === "1" });
  const chkEdit = Object.assign(document.createElement("input"), { type: "checkbox", name: "cbContentsLocked", checked: target?.dataset.woLockEdit === "1" });
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--text-primary, #1e293b);" });
  body.dataset.objectName = "DlgContentControl";
  for (const [lbl, ctrl] of [[t("writer.developTools.ccTitleLabel"), leTitle], [t("writer.developTools.ccTagLabel"), leTag], [t("writer.developTools.ccShowAsLabel"), cbShowAs]] as const) {
    const fieldRow = Object.assign(document.createElement("label"), { style: "display:flex;justify-content:space-between;align-items:center;" });
    fieldRow.append(document.createTextNode(lbl), ctrl);
    body.appendChild(fieldRow);
  }
  for (const [lbl, chk] of [[t("writer.developTools.ccLockDeleteLabel"), chkDel], [t("writer.developTools.ccLockEditLabel"), chkEdit]] as const) {
    const checkRow = Object.assign(document.createElement("label"), { style: "display:flex;align-items:center;gap:6px;" });
    checkRow.append(chk, document.createTextNode(lbl));
    body.appendChild(checkRow);
  }
  openWriterFormDialog({
    title: t("writer.developTools.ccPropsTitle"),
    dialogId: "wo-cc-properties-dialog",
    body,
    widthPx: 360,
    onConfirm: () => {
      applyCcPropertiesToTarget(target, leTitle.value.trim(), leTag.value.trim(), cbShowAs.value, chkDel.checked, chkEdit.checked);
      showCommandExecutionToast(t("writer.developTools.ccPropsSavedToast"));
      return true;
    }
  });
}

function toggleXmlMappingSidePane(pageEl: HTMLElement, onInsertHtml: (html: string) => void): void {
  const existing = document.getElementById(XML_PANE_ID);
  if (existing) {
    existing.remove();
    return;
  }
  const viewport = pageEl.parentElement;
  const host = viewport?.parentElement;
  if (!host) return;
  const pane = document.createElement("aside");
  pane.id = XML_PANE_ID;
  pane.dataset.woFindIgnore = "1";
  pane.style.cssText = "width:230px;flex-shrink:0;border-left:1px solid var(--border-color, #cbd5e1);background:var(--surface-bg, #ffffff);color:var(--text-primary, #1e293b);padding:10px;font-size:12px;display:flex;flex-direction:column;gap:8px;";
  const head = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;font-weight:700;color:var(--text-primary, #1e293b);", textContent: t("writer.developTools.xmlPaneTitle") });
  const closeBtn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "✕" });
  closeBtn.addEventListener("click", () => pane.remove());
  head.appendChild(closeBtn);
  pane.appendChild(head);
  for (const node of extractSimpleXmlLeafNodes(customXmlSource)) {
    const row = Object.assign(document.createElement("div"), { style: "display:flex;justify-content:space-between;align-items:center;padding:4px 6px;border:1px solid var(--border-color, #cbd5e1);background:var(--shell-bg, #f8fafc);color:var(--text-primary, #1e293b);border-radius:4px;" });
    row.appendChild(Object.assign(document.createElement("span"), { textContent: `${node.tag}: ${node.value}` }));
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "shell-action-pill", textContent: "+" });
    btn.title = t("writer.developTools.xmlBindBtn");
    btn.addEventListener("click", () => {
      onInsertHtml(`<span data-wo-cc="xmlMapped" data-wo-xpath="${node.path}" style="padding:1px 6px;border:1px solid #3b82f6;border-radius:3px;background:#eff6ff;color:#1f2329;">${node.value}</span>`);
    });
    row.appendChild(btn);
    pane.appendChild(row);
  }
  host.appendChild(pane);
}

function openXmlSchemaDialog(pageEl: HTMLElement): void {
  const area = document.createElement("textarea");
  area.name = "customXmlInput";
  area.value = customXmlSource;
  area.rows = 6;
  area.style.cssText = "width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;padding:6px;border:1px solid var(--border-color, #cbd5e1);border-radius:4px;background:var(--shell-bg, #ffffff);color:var(--text-primary, #1e293b);";
  const body = Object.assign(document.createElement("div"), { style: "display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text-primary, #1e293b);" });
  body.dataset.objectName = "XmlSchemaDlg";
  body.append(Object.assign(document.createElement("div"), { textContent: t("writer.developTools.xmlRootLabel") }), area);
  openWriterFormDialog({
    title: t("writer.developTools.xmlSchemaTitle"),
    dialogId: "wo-xml-schema-dialog",
    body,
    widthPx: 400,
    onConfirm: () => {
      customXmlSource = area.value.trim() || DEFAULT_XML_SOURCE;
      pageEl.dataset.woXmlNodes = String(extractSimpleXmlLeafNodes(customXmlSource).length);
      showCommandExecutionToast(t("writer.developTools.xmlSavedToast"));
      return true;
    }
  });
}

function handleContentControlGroupAndMode(pageEl: HTMLElement, norm: string): boolean {
  if (norm === "designmode") {
    const isOn = pageEl.classList.toggle("wo-cc-design-mode");
    pageEl.querySelectorAll<HTMLElement>("[data-wo-cc]").forEach((el) => {
      el.style.outline = isOn ? "2px dashed #2563eb" : "";
    });
    showCommandExecutionToast(t(isOn ? "writer.developTools.designModeOnToast" : "writer.developTools.designModeOffToast"));
    return true;
  }
  if (norm === "contentcontrolsgroupmenu" || norm === "contentcontrolsgroup") {
    const target = pageEl.querySelector<HTMLElement>("p, h1, h2") ?? pageEl;
    target.dataset.woCcGroup = "1";
    target.style.border = "1px dashed #64748b";
    target.style.padding = "4px 8px";
    showCommandExecutionToast(t("writer.developTools.ccGroupedToast"));
    return true;
  }
  if (norm === "contentcontrolsungroup") {
    pageEl.querySelectorAll<HTMLElement>("[data-wo-cc-group]").forEach((el) => {
      delete el.dataset.woCcGroup;
      el.style.border = "";
    });
    showCommandExecutionToast(t("writer.developTools.ccUngroupedToast"));
    return true;
  }
  return false;
}

function handleMacroToolsCommand(norm: string): boolean {
  if (norm === "developeditorindeveloptoolstab" || norm === "viewvisualbasiccode") {
    showCommandExecutionToast(t("writer.developTools.editorOpenedToast"));
    return true;
  }
  if (norm === "recordnewmacro" || norm === "macrosindeveloptoolstab") {
    showCommandExecutionToast(t("writer.developTools.macroRecordToast"));
    return true;
  }
  if (norm === "ideexit") {
    showCommandExecutionToast(t("writer.developTools.ideExitToast"));
    return true;
  }
  if (norm === "ct_developcommand") {
    showCommandExecutionToast(t("writer.developTools.tabActiveToast"));
    return true;
  }
  return false;
}

/** 分发 CT_DevelopTools 全部命令。 */
export function applyDevelopToolsCommand(
  pageEl: HTMLElement,
  norm: string,
  onInsertHtml: (html: string) => void
): boolean {
  if (norm === "macrosecurityindeveloptoolstab") {
    openMacroSecurityDialog();
    return true;
  }
  if (handleMacroToolsCommand(norm)) return true;
  if (norm === "controlproperties") {
    openContentControlPropertiesDialog(pageEl);
    return true;
  }
  if (handleContentControlGroupAndMode(pageEl, norm)) return true;
  if (norm === "togglexmlmappingpane") {
    toggleXmlMappingSidePane(pageEl, onInsertHtml);
    showCommandExecutionToast(t("writer.developTools.xmlPaneTitle"));
    return true;
  }
  if (norm === "xmlschema" || norm === "xmlstructure") {
    openXmlSchemaDialog(pageEl);
    return true;
  }
  const ccHtml = buildContentControlHtml(norm);
  if (ccHtml) {
    onInsertHtml(ccHtml);
    return true;
  }
  const jdeHtml = buildJdeFormControlHtml(norm);
  if (jdeHtml) {
    onInsertHtml(jdeHtml);
    return true;
  }
  return false;
}
