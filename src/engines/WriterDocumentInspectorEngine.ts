import { isEnglishLocale } from "../i18n";

export type InspectionCategory =
  | "comments_and_revisions"
  | "personal_info"
  | "hidden_text"
  | "custom_xml"
  | "headers_footers_watermarks"
  | "invisible_characters";

export interface InspectionItem {
  category: InspectionCategory;
  title: string;
  description: string;
  hasIssues: boolean;
  itemCount: number;
  details: string[];
  canRemove: boolean;
}

export interface DocumentInspectionReport {
  totalIssues: number;
  items: InspectionItem[];
  timestamp: string;
}

export interface DocumentMetadata {
  author?: string;
  lastModifiedBy?: string;
  company?: string;
  manager?: string;
  revision?: string;
}

const ZERO_WIDTH_REGEX = /[\u200B\u200C\u200D\uFEFF]/g;

export function inspectCommentsAndRevisions(container: Element): InspectionItem {
  const isEn = isEnglishLocale();
  const comments = container.querySelectorAll("[data-wo-comment]");
  const insList = container.querySelectorAll("ins.wo-rev-ins");
  const delList = container.querySelectorAll("del.wo-rev-del");
  const count = comments.length + insList.length + delList.length;
  const details: string[] = [];
  if (comments.length > 0) details.push(isEn ? `Comments: ${comments.length}` : `批注: ${comments.length} 处`);
  if (insList.length > 0) details.push(isEn ? `Insertions: ${insList.length}` : `插入修订: ${insList.length} 处`);
  if (delList.length > 0) details.push(isEn ? `Deletions: ${delList.length}` : `删除修订: ${delList.length} 处`);

  return {
    category: "comments_and_revisions",
    title: isEn ? "Comments and Revisions" : "批注、修订与批注主题",
    description: isEn ? "Check for unresolved comments and unaccepted tracked changes" : "检查文档中遗留的未解决批注、未合并修订痕迹",
    hasIssues: count > 0,
    itemCount: count,
    details,
    canRemove: true
  };
}

export function inspectPersonalInfo(container: Element, metadata?: DocumentMetadata): InspectionItem {
  const isEn = isEnglishLocale();
  const details: string[] = [];
  if (metadata?.author) details.push(isEn ? `Author: ${metadata.author}` : `作者: ${metadata.author}`);
  if (metadata?.lastModifiedBy) details.push(isEn ? `Last Modified By: ${metadata.lastModifiedBy}` : `最后保存者: ${metadata.lastModifiedBy}`);
  if (metadata?.company) details.push(isEn ? `Company: ${metadata.company}` : `单位/公司: ${metadata.company}`);

  const authorNodes = container.querySelectorAll("[data-rev-author], [data-comment-author]");
  const authorsSet = new Set<string>();
  authorNodes.forEach((node) => {
    const authorVal = (node.getAttribute("data-rev-author") || node.getAttribute("data-comment-author") || "").trim();
    if (authorVal) authorsSet.add(authorVal);
  });
  if (authorsSet.size > 0) {
    const joined = Array.from(authorsSet).join(", ");
    details.push(isEn ? `Revision Authors: ${joined}` : `修订作者身份: ${joined}`);
  }

  const count = details.length;
  return {
    category: "personal_info",
    title: isEn ? "Document Properties and Personal Information" : "文档属性与个人隐私信息",
    description: isEn ? "Check for author names, company details, and revision history identities" : "检查作者姓名、单位名称、最后修改者身份与操作历史记录",
    hasIssues: count > 0,
    itemCount: count,
    details,
    canRemove: true
  };
}

export function inspectHiddenText(container: Element): InspectionItem {
  const isEn = isEnglishLocale();
  const hiddenElements = container.querySelectorAll<HTMLElement>(
    "[data-wo-hidden='1'], [style*='display: none'], [style*='display:none']"
  );
  const count = hiddenElements.length;
  const details = count > 0 ? [isEn ? `Detected ${count} hidden content nodes` : `检测到 ${count} 处隐藏内容节点`] : [];
  return {
    category: "hidden_text",
    title: isEn ? "Hidden Text and Invisible Elements" : "隐藏文字与不可见元素",
    description: isEn ? "Check for text blocks or paragraphs formatted as hidden" : "检查格式化为隐藏文字的文本块或隐藏样式的段落",
    hasIssues: count > 0,
    itemCount: count,
    details,
    canRemove: true
  };
}

export function inspectCustomXml(container: Element): InspectionItem {
  const isEn = isEnglishLocale();
  const customNodes = container.querySelectorAll("[data-custom-xml-id], [data-databound='1']");
  const count = customNodes.length;
  const details = count > 0 ? [isEn ? `Contains ${count} custom XML bound controls` : `包含 ${count} 处自定义 XML 绑定的数据控件`] : [];
  return {
    category: "custom_xml",
    title: isEn ? "Custom XML Data" : "自定义 XML 数据部件",
    description: isEn ? "Check for embedded custom XML metadata and bound controls" : "检查文档内嵌的自定义 XML 元数据结构与数据控件绑定",
    hasIssues: count > 0,
    itemCount: count,
    details,
    canRemove: true
  };
}

export function inspectHeadersFootersWatermarks(container: Element): InspectionItem {
  const isEn = isEnglishLocale();
  const watermarks = container.querySelectorAll(
    "[data-wo-watermark], [data-wo-security-watermark-layer], [data-wo-security-watermark]"
  );
  const count = watermarks.length;
  const details = count > 0 ? [isEn ? `Contains ${count} watermarks or security layers` : `包含 ${count} 处水印装饰或安全防截屏图层`] : [];
  return {
    category: "headers_footers_watermarks",
    title: isEn ? "Watermarks and Page Decorations" : "水印与页面装饰层",
    description: isEn ? "Check for background watermarks and anti-capture overlays" : "检查文档背景中平铺或居中的水印、防截屏层",
    hasIssues: count > 0,
    itemCount: count,
    details,
    canRemove: true
  };
}

export function inspectInvisibleCharacters(container: Element): InspectionItem {
  const isEn = isEnglishLocale();
  const text = container.textContent || "";
  const matches = text.match(ZERO_WIDTH_REGEX);
  const count = matches ? matches.length : 0;
  const details = count > 0 ? [isEn ? `Detected ${count} zero-width characters` : `检测到 ${count} 个零宽隐藏字符`] : [];
  return {
    category: "invisible_characters",
    title: isEn ? "Zero-Width and Control Characters" : "零宽隐藏字符与控制符",
    description: isEn ? "Check for invisible zero-width joiners or non-joiners in text" : "检查文档正文中潜在的不可见零宽连字/断字符号",
    hasIssues: count > 0,
    itemCount: count,
    details,
    canRemove: true
  };
}

export function inspectDocumentDom(
  container: Element,
  metadata?: DocumentMetadata
): DocumentInspectionReport {
  const items: InspectionItem[] = [
    inspectCommentsAndRevisions(container),
    inspectPersonalInfo(container, metadata),
    inspectHiddenText(container),
    inspectCustomXml(container),
    inspectHeadersFootersWatermarks(container),
    inspectInvisibleCharacters(container)
  ];
  const totalIssues = items.reduce((sum, it) => sum + (it.hasIssues ? it.itemCount : 0), 0);
  return {
    totalIssues,
    items,
    timestamp: new Date().toISOString()
  };
}

export function sanitizeCommentsAndRevisions(container: Element): number {
  let cleaned = 0;
  container.querySelectorAll("[data-wo-comment]").forEach((el) => {
    el.removeAttribute("data-wo-comment");
    el.removeAttribute("data-wo-comment-id");
    el.removeAttribute("data-comment-author");
    cleaned++;
  });
  container.querySelectorAll("ins.wo-rev-ins").forEach((ins) => {
    const parent = ins.parentNode;
    if (parent) {
      while (ins.firstChild) parent.insertBefore(ins.firstChild, ins);
      ins.remove();
      cleaned++;
    }
  });
  container.querySelectorAll("del.wo-rev-del").forEach((del) => {
    del.remove();
    cleaned++;
  });
  return cleaned;
}

export function sanitizePersonalInfo(container: Element, metadata?: DocumentMetadata): number {
  let cleaned = 0;
  if (metadata) {
    if (metadata.author) { metadata.author = ""; cleaned++; }
    if (metadata.lastModifiedBy) { metadata.lastModifiedBy = ""; cleaned++; }
    if (metadata.company) { metadata.company = ""; cleaned++; }
    if (metadata.manager) { metadata.manager = ""; cleaned++; }
  }
  container.querySelectorAll("[data-rev-author], [data-comment-author]").forEach((el) => {
    el.removeAttribute("data-rev-author");
    el.removeAttribute("data-comment-author");
    cleaned++;
  });
  return cleaned;
}

export function sanitizeHiddenText(container: Element): number {
  let cleaned = 0;
  const nodes = container.querySelectorAll<HTMLElement>(
    "[data-wo-hidden='1'], [style*='display: none'], [style*='display:none']"
  );
  nodes.forEach((el) => {
    el.remove();
    cleaned++;
  });
  return cleaned;
}

export function sanitizeCustomXml(container: Element): number {
  let cleaned = 0;
  const nodes = container.querySelectorAll("[data-custom-xml-id], [data-databound='1']");
  nodes.forEach((el) => {
    el.removeAttribute("data-custom-xml-id");
    el.removeAttribute("data-databound");
    cleaned++;
  });
  return cleaned;
}

export function sanitizeHeadersFootersWatermarks(container: Element): number {
  let cleaned = 0;
  const nodes = container.querySelectorAll(
    "[data-wo-watermark], [data-wo-security-watermark-layer], [data-wo-security-watermark]"
  );
  nodes.forEach((el) => {
    el.remove();
    cleaned++;
  });
  return cleaned;
}

export function sanitizeInvisibleCharacters(container: Element): number {
  let cleaned = 0;
  const walker = (node: Node): void => {
    if (node.nodeType === 3 && node.nodeValue) {
      if (ZERO_WIDTH_REGEX.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue.replace(ZERO_WIDTH_REGEX, "");
        cleaned++;
      }
    } else {
      node.childNodes.forEach(walker);
    }
  };
  walker(container);
  return cleaned;
}

export function sanitizeDocumentCategory(
  container: Element,
  category: InspectionCategory,
  metadata?: DocumentMetadata
): number {
  switch (category) {
    case "comments_and_revisions":
      return sanitizeCommentsAndRevisions(container);
    case "personal_info":
      return sanitizePersonalInfo(container, metadata);
    case "hidden_text":
      return sanitizeHiddenText(container);
    case "custom_xml":
      return sanitizeCustomXml(container);
    case "headers_footers_watermarks":
      return sanitizeHeadersFootersWatermarks(container);
    case "invisible_characters":
      return sanitizeInvisibleCharacters(container);
  }
}

export function sanitizeAllDocumentData(
  container: Element,
  metadata?: DocumentMetadata,
  selectedCategories?: readonly InspectionCategory[]
): { totalCleaned: number } {
  const allCategories: InspectionCategory[] = [
    "comments_and_revisions",
    "personal_info",
    "hidden_text",
    "custom_xml",
    "headers_footers_watermarks",
    "invisible_characters"
  ];
  const targetCategories = selectedCategories || allCategories;
  let totalCleaned = 0;
  for (const cat of targetCategories) {
    totalCleaned += sanitizeDocumentCategory(container, cat, metadata);
  }
  return { totalCleaned };
}

export function sanitizeCorePropertiesXml(coreXml: string): string {
  let res = coreXml;
  res = res.replace(/<dc:creator>[\s\S]*?<\/dc:creator>/gi, "<dc:creator></dc:creator>");
  res = res.replace(/<cp:lastModifiedBy>[\s\S]*?<\/cp:lastModifiedBy>/gi, "<cp:lastModifiedBy></cp:lastModifiedBy>");
  res = res.replace(/<cp:revision>[\s\S]*?<\/cp:revision>/gi, "<cp:revision>1</cp:revision>");
  return res;
}

export function sanitizeAppPropertiesXml(appXml: string): string {
  let res = appXml;
  res = res.replace(/<Company>[\s\S]*?<\/Company>/gi, "<Company></Company>");
  res = res.replace(/<Manager>[\s\S]*?<\/Manager>/gi, "<Manager></Manager>");
  return res;
}
