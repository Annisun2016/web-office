import {
  REL_TYPE_CUSTOM_XML_PROPS,
  type DocxCustomXmlPart,
  type LiteElement
} from "./DocxTypes";
import { escapeXml, parseXmlDocument } from "./DocxXmlDom";

export interface XPathStep {
  readonly tag: string;
  readonly index: number;
}

export function parseXPathSteps(xpath: string): XPathStep[] {
  const normalized = xpath.replace(/^\/+/, "").trim();
  if (!normalized) return [];
  const segments = normalized.split("/");
  const steps: XPathStep[] = [];
  for (const seg of segments) {
    const withoutNs = seg.includes(":") ? seg.slice(seg.indexOf(":") + 1) : seg;
    const match = withoutNs.match(/^([a-zA-Z0-9_\-.]+)(?:\[(\d+)\])?$/);
    if (!match) continue;
    const tag = match[1];
    const index = match[2] ? Math.max(0, Number.parseInt(match[2], 10) - 1) : 0;
    steps.push({ tag, index });
  }
  return steps;
}

function findXmlDescendant(el: LiteElement, step: XPathStep): LiteElement | null {
  const matches: LiteElement[] = [];
  for (const child of el.children) {
    const loc = child.localName.toLowerCase();
    if (loc === step.tag.toLowerCase()) {
      matches.push(child);
    }
  }
  return matches[step.index] ?? null;
}

export function evaluateSimpleXPath(xmlText: string, xpath: string): string | null {
  if (!xmlText.trim() || !xpath.trim()) return null;
  const steps = parseXPathSteps(xpath);
  if (steps.length === 0) return null;
  try {
    const root = parseXmlDocument(xmlText);
    const rootTag = root.localName.toLowerCase();
    let current: LiteElement | null = null;
    if (rootTag === steps[0].tag.toLowerCase()) {
      current = root;
    } else {
      current = findXmlDescendant(root, steps[0]);
    }
    if (!current) return null;
    for (let i = 1; i < steps.length; i++) {
      current = findXmlDescendant(current, steps[i]);
      if (!current) return null;
    }
    return current.textContent;
  } catch {
    return null;
  }
}

export function updateXmlByXPath(xmlText: string, xpath: string, newValue: string): string {
  if (!xmlText.trim() || !xpath.trim()) return xmlText;
  const steps = parseXPathSteps(xpath);
  if (steps.length === 0) return xmlText;
  const lastStep = steps[steps.length - 1];
  const targetTag = lastStep.tag;
  const tagPattern = new RegExp(`(<(?:[a-zA-Z0-9_]+:)?${targetTag}[^>]*>)([\\s\\S]*?)(<\\/(?:[a-zA-Z0-9_]+:)?${targetTag}>)`, "gi");
  let matchIndex = 0;
  return xmlText.replace(tagPattern, (full, openTag, _oldContent, closeTag) => {
    if (matchIndex === lastStep.index) {
      matchIndex++;
      return `${openTag}${escapeXml(newValue)}${closeTag}`;
    }
    matchIndex++;
    return full;
  });
}

export function parseCustomXmlPartsFromArchive(files: ReadonlyMap<string, Uint8Array>): DocxCustomXmlPart[] {
  const decoder = new TextDecoder("utf-8");
  const parts: DocxCustomXmlPart[] = [];
  const itemNames = Array.from(files.keys())
    .filter((k) => /^customXml\/item\d+\.xml$/i.test(k))
    .sort();
  for (const itemPartName of itemNames) {
    const xmlBytes = files.get(itemPartName);
    if (!xmlBytes) continue;
    const xmlContent = decoder.decode(xmlBytes);
    const numMatch = itemPartName.match(/item(\d+)\.xml/i);
    const num = numMatch ? numMatch[1] : "1";
    const propsPartName = `customXml/itemProps${num}.xml`;
    const propsBytes = files.get(propsPartName);
    let itemId = `{${num.padStart(8, "0")}-0000-0000-0000-000000000000}`;
    if (propsBytes) {
      const propsStr = decoder.decode(propsBytes);
      const idMatch = propsStr.match(/ds:itemID="([^"]+)"/i) ?? propsStr.match(/itemID="([^"]+)"/i);
      if (idMatch) itemId = idMatch[1];
    }
    parts.push({ itemId, xmlContent, partName: itemPartName, propsPartName });
  }
  return parts;
}

export function buildCustomXmlPropsXml(itemId: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<ds:datastoreItem ds:itemID="${escapeXml(itemId)}" ` +
    `xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>`
  );
}

export function buildCustomXmlRelsXml(propsPartName: string): string {
  const target = propsPartName.replace(/^customXml\//, "");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${REL_TYPE_CUSTOM_XML_PROPS}" Target="${escapeXml(target)}"/>` +
    `</Relationships>`
  );
}

export function generateCustomXmlZipEntries(
  parts: readonly DocxCustomXmlPart[]
): Array<{ fileName: string; content: Uint8Array }> {
  const encoder = new TextEncoder();
  const entries: Array<{ fileName: string; content: Uint8Array }> = [];
  for (let idx = 0; idx < parts.length; idx++) {
    const part = parts[idx];
    const seq = idx + 1;
    const partName = part.partName || `customXml/item${seq}.xml`;
    const propsPartName = part.propsPartName || `customXml/itemProps${seq}.xml`;
    const relsPartName = `customXml/_rels/item${seq}.xml.rels`;
    entries.push({ fileName: partName, content: encoder.encode(part.xmlContent) });
    entries.push({ fileName: propsPartName, content: encoder.encode(buildCustomXmlPropsXml(part.itemId)) });
    entries.push({ fileName: relsPartName, content: encoder.encode(buildCustomXmlRelsXml(propsPartName)) });
  }
  return entries;
}

export function syncCustomXmlFromElement(el: LiteElement, parts: DocxCustomXmlPart[]): void {
  const xpath = el.getAttribute("data-wo-binding-xpath");
  const storeId = el.getAttribute("data-wo-binding-store-id");
  if (!xpath) return;
  const targetPart = storeId
    ? parts.find((p) => p.itemId.toUpperCase() === storeId.toUpperCase())
    : parts[0];
  if (!targetPart) return;
  const newText = el.textContent.trim();
  targetPart.xmlContent = updateXmlByXPath(targetPart.xmlContent, xpath, newText);
}
