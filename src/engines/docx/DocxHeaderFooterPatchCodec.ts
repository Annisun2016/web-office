import type { TextDirectionMode } from "../TextDirectionSettings";
import type { DocxRawHfPartBundle, DocxWatermarkSpec } from "./DocxTypes";
import { escapeXml, findDescendantsByLocal, getAttrByLocal, parseXmlDocument } from "./DocxXmlDom";

export function mapOpenXmlTextDirectionToMode(rawVal: string | undefined): TextDirectionMode | undefined {
  if (!rawVal) return undefined;
  const trimmed = rawVal.trim();
  if (trimmed === "tbRl" || trimmed === "tbRlV") return "verticalRl";
  if (trimmed === "btLr") return "rotate270";
  if (trimmed === "lrTbV") return "asianRotate270";
  if (trimmed === "tbLrV") return "verticalLr";
  if (trimmed === "lrTb") return "horizontal";
  return undefined;
}

export function mapModeToOpenXmlTextDirection(mode: TextDirectionMode | string | undefined): string | undefined {
  if (!mode || mode === "horizontal") return undefined;
  if (mode === "verticalRl" || mode === "rotate90") return "tbRl";
  if (mode === "rotate270") return "btLr";
  if (mode === "asianRotate270") return "lrTbV";
  if (mode === "verticalLr") return "tbLrV";
  if (mode === "tbRl" || mode === "btLr" || mode === "lrTbV" || mode === "tbLrV") return mode;
  return undefined;
}

export function detectCellTextDirectionForExport(cellAttr: string | undefined, inlineCss: Map<string, string>): string | undefined {
  const fromAttr = mapModeToOpenXmlTextDirection(cellAttr);
  if (fromAttr) return fromAttr;
  const writingMode = (inlineCss.get("writing-mode") ?? "").toLowerCase();
  const transformVal = (inlineCss.get("transform") ?? "").toLowerCase();
  if (writingMode === "sideways-lr" || (writingMode.startsWith("vertical") && transformVal.includes("180deg"))) {
    return "btLr";
  }
  if (writingMode === "vertical-rl") {
    const orient = (inlineCss.get("text-orientation") ?? "").toLowerCase();
    return orient === "sideways" ? "lrTbV" : "tbRl";
  }
  if (writingMode === "vertical-lr") return "tbLrV";
  return undefined;
}

export function hasRichObjectsInHeaderFooterXml(xmlText: string): boolean {
  const root = parseXmlDocument(xmlText);
  if (findDescendantsByLocal(root, "tbl").length > 0) return true;
  if (findDescendantsByLocal(root, "drawing").length > 0) return true;
  for (const pictEl of findDescendantsByLocal(root, "pict")) {
    const isWatermark = findDescendantsByLocal(pictEl, "shape").some((shapeNode) =>
      Boolean((getAttrByLocal(shapeNode, "id") ?? "").includes("PowerPlusWaterMarkObject") || findDescendantsByLocal(shapeNode, "textpath").length > 0)
    );
    if (!isWatermark) return true;
  }
  return false;
}

function buildHeaderFooterRunsForTemplate(templateText: string): string {
  const tokenRe = /\{(PAGE|NUMPAGES|SECTIONPAGES)\}/gi;
  let lastIndex = 0;
  let runsXml = "";
  let tokenMatch = tokenRe.exec(templateText);
  while (tokenMatch !== null) {
    if (tokenMatch.index > lastIndex) {
      const chunk = templateText.slice(lastIndex, tokenMatch.index);
      runsXml += `<w:r><w:t xml:space="preserve">${escapeXml(chunk)}</w:t></w:r>`;
    }
    const fieldName = (tokenMatch[1] ?? "PAGE").toUpperCase();
    runsXml += `<w:fldSimple w:instr=" ${fieldName} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
    lastIndex = tokenMatch.index + tokenMatch[0].length;
    tokenMatch = tokenRe.exec(templateText);
  }
  if (lastIndex < templateText.length) {
    const tail = templateText.slice(lastIndex);
    runsXml += `<w:r><w:t xml:space="preserve">${escapeXml(tail)}</w:t></w:r>`;
  }
  return runsXml;
}

function ensureVmlNamespacesOnRootTag(xmlText: string): string {
  return xmlText.replace(/<(w:(?:hdr|ftr)\b[^>]*)>/, (_fullMatch, openTagInner: string) => {
    let nextTag = openTagInner;
    if (!/\bxmlns:v=/.test(nextTag)) {
      nextTag += ` xmlns:v="urn:schemas-microsoft-com:vml"`;
    }
    if (!/\bxmlns:o=/.test(nextTag)) {
      nextTag += ` xmlns:o="urn:schemas-microsoft-com:office:office"`;
    }
    return `<${nextTag}>`;
  });
}

function stripExistingWatermarkRuns(xmlText: string): string {
  return xmlText.replace(/<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?PowerPlusWaterMarkObject[\s\S]*?<\/w:r>/g, "");
}

export function injectWatermarkIntoHeaderXml(
  xmlText: string,
  watermark: DocxWatermarkSpec | undefined,
  buildWatermarkPictRunXml: (spec: DocxWatermarkSpec) => string
): string {
  const withoutOld = stripExistingWatermarkRuns(xmlText);
  if (!watermark || !watermark.text.trim()) return withoutOld;
  const withNs = ensureVmlNamespacesOnRootTag(withoutOld);
  const wmRunXml = buildWatermarkPictRunXml(watermark);
  let injected = false;
  const updated = withNs.replace(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/, (fullPara, innerXml: string) => {
    injected = true;
    const pPrMatch = innerXml.match(/^\s*<w:pPr\b[\s\S]*?<\/w:pPr>/);
    if (pPrMatch) {
      const pPrXml = pPrMatch[0];
      return fullPara.replace(innerXml, `${pPrXml}${wmRunXml}${innerXml.slice(pPrXml.length)}`);
    }
    return fullPara.replace(innerXml, `${wmRunXml}${innerXml}`);
  });
  if (injected) return updated;
  return withNs.replace(/<\/w:(?:hdr|ftr)>/, `<w:p>${wmRunXml}</w:p>$&`);
}

function replaceTextInsideSingleParagraphXml(paraXml: string, replacementRunsXml: string): string {
  const strippedFld = paraXml.replace(/<w:fldSimple\b[^>]*>[\s\S]*?<\/w:fldSimple>/g, "");
  const cleanedRuns = strippedFld.replace(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g, (runXml, runInner: string) => {
    if (/<w:(?:drawing|pict|object|tab|br|cr|ptab)\b/.test(runInner)) {
      return runXml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, "");
    }
    return "";
  });
  if (!replacementRunsXml) return cleanedRuns;
  return cleanedRuns.replace(/<\/w:p>$/, `${replacementRunsXml}</w:p>`);
}

export function patchRichHeaderFooterXmlInPlace(
  bundle: DocxRawHfPartBundle,
  trimmedCurrentText: string,
  includeWatermark: boolean,
  watermark: DocxWatermarkSpec | undefined,
  buildWatermarkPictRunXml: (spec: DocxWatermarkSpec) => string
): string {
  let workingXml = stripExistingWatermarkRuns(bundle.xmlText);
  const lines = trimmedCurrentText.length > 0 ? trimmedCurrentText.split(/\r?\n/) : [];
  let lineIndex = 0;
  let hasPatchedAny = false;
  workingXml = workingXml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (paraXml) => {
    const hasExistingTextOrFld = /<w:(?:t|fldSimple|instrText)\b/.test(paraXml);
    if (!hasExistingTextOrFld && hasPatchedAny && lineIndex >= lines.length) {
      return paraXml;
    }
    if (hasExistingTextOrFld || (!hasPatchedAny && lineIndex < lines.length)) {
      const nextLine = lineIndex < lines.length ? lines[lineIndex]! : "";
      lineIndex += 1;
      hasPatchedAny = true;
      return replaceTextInsideSingleParagraphXml(paraXml, buildHeaderFooterRunsForTemplate(nextLine));
    }
    return paraXml;
  });
  if (lineIndex < lines.length) {
    const extraParas = lines
      .slice(lineIndex)
      .map((extraLine) => `<w:p>${buildHeaderFooterRunsForTemplate(extraLine)}</w:p>`)
      .join("");
    workingXml = workingXml.replace(/<\/w:(?:hdr|ftr)>/, `${extraParas}$&`);
  }
  if (includeWatermark && watermark?.text) {
    workingXml = injectWatermarkIntoHeaderXml(workingXml, watermark, buildWatermarkPictRunXml);
  }
  return workingXml;
}
