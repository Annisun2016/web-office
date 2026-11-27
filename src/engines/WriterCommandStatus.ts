import { tUnavailableReason } from "../i18n";
import statusData from "./writer-command-status.json";

/**
 * 功能区与下拉菜单控件过滤及可用性表：
 * 不需要的硬件扫描仪、外部插件加载项、外部录屏器、在线素材商城与增值发票服务直接移除不渲染。
 */

const UNAVAILABLE: Readonly<Record<string, string>> = statusData.unavailable;
const EXCLUDED_LOWER_IDS = new Set((statusData.excluded ?? []).map((id) => id.toLowerCase()));
const EXCLUDED_SANDBOX_PATTERN =
  /(?:fromscan|^rb_(?:js|template)?addins(?:_tooltab)?$|^loadmacro(?:_tooltab|indeveloptooltab)$|^screengrab(?:ocr)?hide$|^screengrabshortcutsetting$|^importfromdevice$|^screenrecord(?:er|ing)$|^moredesign$|^kbill|^specialfunc_pdfzz_(?:electronicinvoice|cad2pdfv2$)|^batchprint_invoicetab$|^pdfproofreadquickmenucmd$|^insertonline|^onlinetypequickchart|^menuinsertonline|^menuinseronline|^changeonlineicon|^onlinechart$|^ornamentation$|^jumptotemplateininserttab$|^knowledgecard(?:ex)?$|^beautifyassistant$|^styleclone$|^fulltextbeautifyslide$|^proxywppproofreadcmd$|^rnewwindow$|^flashpicture$|^photokitbridgeautoloadentry$|^edit_edittextinimage_curpage$|^scannedbeautify_clear$|^pictureedit_kpdfscannededitpro_|^orgpage_kpdfscannededitpro_deskew$|^page_pdfimportpagesfromsmartlayout$|^toolbatchrename$|^start_tools_screenshot_area$)/i;

/** 判断控件或子菜单项是否属于不需要展示的硬件驱动、外部客户端、在线商城或插件项。 */
export function isExcludedHardwareOrPluginId(controlId: string): boolean {
  const trimmed = controlId.trim();
  if (!trimmed) return false;
  const low = trimmed.toLowerCase();
  if (low === "onlinedocumenttheme" || low === "onlinedocumentthemeeffect") return false;
  return EXCLUDED_LOWER_IDS.has(low) || EXCLUDED_SANDBOX_PATTERN.test(trimmed);
}

/** 控件静态不可用原因（目前已统一直接移除不需要的项，始终返回空串）。 */
export function getUnavailableReason(controlId: string): string {
  if (!(controlId in UNAVAILABLE)) return "";
  return tUnavailableReason(controlId) ?? UNAVAILABLE[controlId] ?? "";
}
