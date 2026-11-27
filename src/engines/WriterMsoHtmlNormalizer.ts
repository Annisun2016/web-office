const ALLOWED_INLINE_STYLE_PROPS = new Set([
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "color",
  "background-color",
  "background",
  "text-align",
  "text-indent",
  "line-height",
  "margin-top",
  "margin-bottom",
  "margin-left",
  "margin-right",
  "letter-spacing",
  "text-decoration",
  "text-decoration-line"
]);

const BULLET_GLYPH_CHARS = new Set(["•", "·", "◦", "▪", "◆", "◇", "■", "□", "", "Ø", "ü", "", "o", "*"]);

interface MsoStyleMap {
  readonly classDecls: Map<string, string>;
  readonly bulletListIds: Set<string>;
}

function filterAllowedCssDecls(rawDeclBlock: string): string {
  const kept: string[] = [];
  for (const item of rawDeclBlock.split(";")) {
    const colonIdx = item.indexOf(":");
    if (colonIdx <= 0) continue;
    const prop = item.slice(0, colonIdx).trim().toLowerCase();
    const val = item.slice(colonIdx + 1).trim();
    if (!val || prop.startsWith("mso-")) continue;
    if (ALLOWED_INLINE_STYLE_PROPS.has(prop)) {
      kept.push(`${prop}: ${val}`);
    }
  }
  return kept.join("; ");
}

function extractMsoStyleSheetRules(rawHtml: string): MsoStyleMap {
  const classDecls = new Map<string, string>();
  const bulletListIds = new Set<string>();
  const styleBlockRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let blockMatch = styleBlockRe.exec(rawHtml);
  while (blockMatch !== null) {
    const cssText = blockMatch[1].replace(/<!--|-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const listRe = /@list\s+l(\d+):level\d+\s*\{([^}]*)\}/gi;
    let listMatch = listRe.exec(cssText);
    while (listMatch !== null) {
      if (/mso-level-number-format\s*:\s*bullet/i.test(listMatch[2])) {
        bulletListIds.add(`l${listMatch[1]}`);
      }
      listMatch = listRe.exec(cssText);
    }
    const ruleRe = /([^{}@]+)\{([^}]*)\}/g;
    let ruleMatch = ruleRe.exec(cssText);
    while (ruleMatch !== null) {
      const filtered = filterAllowedCssDecls(ruleMatch[2]);
      if (filtered) {
        for (const rawSel of ruleMatch[1].split(",")) {
          const sel = rawSel.trim();
          if (/^(?:[a-z0-9]+)?\.[a-zA-Z0-9_-]+$/i.test(sel) || /^(?:p|span|h[1-6]|li|td|th)$/i.test(sel)) {
            const prev = classDecls.get(sel.toLowerCase());
            classDecls.set(sel.toLowerCase(), prev ? `${prev}; ${filtered}` : filtered);
          }
        }
      }
      ruleMatch = ruleRe.exec(cssText);
    }
    blockMatch = styleBlockRe.exec(rawHtml);
  }
  return { classDecls, bulletListIds };
}

function stripMsoPseudoMarkerAndDetectBullet(paraHtml: string): { cleanedHtml: string; looksLikeBullet: boolean } {
  let looksLikeBullet = false;
  const condMatch = paraHtml.match(/<!--\[if !supportLists\]-->([\s\S]*?)<!--\[endif\]-->/i);
  if (condMatch) {
    const plainMarker = condMatch[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ").trim();
    const firstGlyph = Array.from(plainMarker)[0] ?? "";
    if (BULLET_GLYPH_CHARS.has(firstGlyph)) looksLikeBullet = true;
  }
  const cleaned = paraHtml
    .replace(/<!--\[if !supportLists\]-->[\s\S]*?<!--\[endif\]-->/gi, "")
    .replace(/<!--\[if [^\]]*\]>[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<\/?o:p\b[^>]*>/gi, "");
  return { cleanedHtml: cleaned, looksLikeBullet };
}

function applyInlinedStylesToDom(bodyEl: HTMLElement, classDecls: ReadonlyMap<string, string>): void {
  if (classDecls.size === 0) return;
  bodyEl.querySelectorAll<HTMLElement>("*").forEach((el) => {
    const tagLower = el.tagName.toLowerCase();
    const matchedRules: string[] = [];
    const tagRule = classDecls.get(tagLower);
    if (tagRule) matchedRules.push(tagRule);
    const clsTokens = (el.className || "").split(/\s+/).filter(Boolean);
    for (const cls of clsTokens) {
      const clsLower = cls.toLowerCase();
      const genericCls = classDecls.get(`.${clsLower}`);
      const tagCls = classDecls.get(`${tagLower}.${clsLower}`);
      if (genericCls) matchedRules.push(genericCls);
      if (tagCls) matchedRules.push(tagCls);
    }
    if (matchedRules.length === 0) return;
    const existingInline = el.getAttribute("style") ?? "";
    el.setAttribute("style", existingInline ? `${matchedRules.join("; ")}; ${existingInline}` : matchedRules.join("; "));
  });
}

function removeMsoIgnoreSpansAndCleanStyle(el: HTMLElement): boolean {
  let foundBulletGlyph = false;
  el.querySelectorAll<HTMLElement>("span").forEach((sp) => {
    const st = sp.getAttribute("style") ?? "";
    if (/mso-list\s*:\s*Ignore/i.test(st)) {
      const txt = (sp.textContent ?? "").trim();
      const lead = Array.from(txt)[0] ?? "";
      if (BULLET_GLYPH_CHARS.has(lead)) foundBulletGlyph = true;
      sp.remove();
    }
  });
  el.querySelectorAll<HTMLElement>("[style]").forEach((styledEl) => {
    const raw = styledEl.getAttribute("style") ?? "";
    if (!/mso-/i.test(raw)) return;
    const kept = raw
      .split(";")
      .map((decl) => decl.trim())
      .filter((decl) => decl.length > 0 && !/^mso-/i.test(decl));
    if (kept.length > 0) styledEl.setAttribute("style", kept.join("; "));
    else styledEl.removeAttribute("style");
  });
  return foundBulletGlyph;
}

function convertMsoListParagraphsInDom(bodyEl: HTMLElement, bulletListIds: ReadonlySet<string>): void {
  const children = Array.from(bodyEl.children) as HTMLElement[];
  let activeListEl: HTMLOListElement | HTMLUListElement | null = null;
  let activeKey = "";

  for (const child of children) {
    const rawStyle = child.getAttribute("style") ?? "";
    const msoMatch = rawStyle.match(/mso-list\s*:\s*(l\d+)(?:\s+level(\d+))?/i);
    if (child.tagName !== "P" || !msoMatch) {
      activeListEl = null;
      activeKey = "";
      continue;
    }
    const listId = msoMatch[1].toLowerCase();
    const levelNum = Math.max(1, Number.parseInt(msoMatch[2] ?? "1", 10) || 1);
    const ignoreBullet = removeMsoIgnoreSpansAndCleanStyle(child);
    const preMarkedBullet = child.getAttribute("data-wo-mso-bullet") === "1";
    const isBullet = bulletListIds.has(listId) || ignoreBullet || preMarkedBullet;
    const listTag = isBullet ? "ul" : "ol";
    const groupKey = `${listTag}:${listId}`;
    if (!activeListEl || activeKey !== groupKey) {
      activeListEl = document.createElement(listTag);
      activeKey = groupKey;
      bodyEl.insertBefore(activeListEl, child);
    }
    const li = document.createElement("li");
    const keptStyle = filterAllowedCssDecls(rawStyle);
    if (keptStyle) li.setAttribute("style", keptStyle);
    if (levelNum > 1) li.setAttribute("data-wo-list-level", String(levelNum - 1));
    while (child.firstChild) li.appendChild(child.firstChild);
    activeListEl.appendChild(li);
    child.remove();
  }
}

export function normalizeMsoClipboardHtml(rawHtml: string): string {
  if (!rawHtml) return "";
  const hasMsoSignals = /mso-|class\s*=\s*["']?[^"']*Mso|<o:p\b|urn:schemas-microsoft-com|!supportLists/i.test(rawHtml);
  if (!hasMsoSignals) return rawHtml;

  const { classDecls, bulletListIds } = extractMsoStyleSheetRules(rawHtml);
  const preCleaned = rawHtml.replace(/<p(\b[^>]*)>([\s\S]*?)<\/p>/gi, (_fullPara, attrs: string, inner: string) => {
    if (!/mso-list/i.test(attrs)) {
      return `<p${attrs}>${inner.replace(/<\/?o:p\b[^>]*>/gi, "")}</p>`;
    }
    const { cleanedHtml, looksLikeBullet } = stripMsoPseudoMarkerAndDetectBullet(inner);
    const bulletAttr = looksLikeBullet ? ' data-wo-mso-bullet="1"' : "";
    return `<p${attrs}${bulletAttr}>${cleanedHtml}</p>`;
  }).replace(/<\/?o:p\b[^>]*>/gi, "");

  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(preCleaned, "text/html");
    if (doc?.body && typeof doc.body.querySelectorAll === "function") {
      applyInlinedStylesToDom(doc.body, classDecls);
      convertMsoListParagraphsInDom(doc.body, bulletListIds);
      doc.body.querySelectorAll("[data-wo-mso-bullet]").forEach((el) => el.removeAttribute("data-wo-mso-bullet"));
      return doc.body.innerHTML;
    }
  }
  if (typeof document !== "undefined") {
    const container = document.createElement("div");
    container.innerHTML = preCleaned.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
    applyInlinedStylesToDom(container, classDecls);
    convertMsoListParagraphsInDom(container, bulletListIds);
    container.querySelectorAll("[data-wo-mso-bullet]").forEach((el) => el.removeAttribute("data-wo-mso-bullet"));
    return container.innerHTML;
  }
  return preCleaned;
}
