const VOID_TAGS = new Set(["img", "input", "br", "hr", "col", "meta", "link", "source"]);

function camelToDataAttr(propName: string): string {
  return `data-${propName.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function createDatasetProxy(attrs: Map<string, string>): Record<string, string | undefined> {
  return new Proxy<Record<string, string | undefined>>(
    {},
    {
      get(_target, propName: string) {
        return typeof propName === "string" ? attrs.get(camelToDataAttr(propName)) : undefined;
      },
      set(_target, propName: string, nextVal: string | undefined) {
        const attrKey = camelToDataAttr(propName);
        if (nextVal === undefined) attrs.delete(attrKey);
        else attrs.set(attrKey, String(nextVal));
        return true;
      },
      deleteProperty(_target, propName: string) {
        attrs.delete(camelToDataAttr(propName));
        return true;
      }
    }
  );
}

function createStyleProxy(store: Map<string, string>): Record<string, unknown> {
  return new Proxy(store, {
    get(target, propName: string) {
      if (propName === "setProperty") return (keyName: string, valStr: string) => target.set(keyName, valStr);
      if (propName === "getPropertyValue") return (keyName: string) => target.get(keyName) ?? "";
      if (propName === "removeProperty") return (keyName: string) => target.delete(keyName);
      if (propName === "cssText") {
        return Array.from(target.entries()).map(([keyName, valStr]) => `${keyName}:${valStr}`).join(";");
      }
      const kebab = String(propName).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      return target.get(kebab) ?? target.get(String(propName)) ?? "";
    },
    set(target, propName: string, valStr: string) {
      if (propName === "cssText") {
        target.clear();
        for (const chunk of String(valStr).split(";")) {
          const colonIdx = chunk.indexOf(":");
          if (colonIdx > 0) target.set(chunk.slice(0, colonIdx).trim(), chunk.slice(colonIdx + 1).trim());
        }
        return true;
      }
      const kebab = String(propName).replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      if (valStr === "") target.delete(kebab);
      else target.set(kebab, String(valStr));
      return true;
    }
  }) as unknown as Record<string, unknown>;
}

function matchesSimpleSelector(node: WriterLiteNode, rawSel: string): boolean {
  let clean = rawSel.replace(/:scope\s*>?\s*/g, "").replace(/:last-child/g, "").replace(/\\(.)/g, "$1").trim();
  if (!clean || node.nodeType !== 1) return false;
  if (clean === "*") return true;
  const tagMatch = clean.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch && node.tagName.toLowerCase() !== tagMatch[0]!.toLowerCase()) return false;
  for (const idMatch of clean.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (node.id !== idMatch[1]) return false;
  }
  for (const clsMatch of clean.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!node.classList.contains(clsMatch[1]!)) return false;
  }
  for (const attrMatch of clean.matchAll(/\[([a-zA-Z0-9_:-]+)(?:(\^=|=)['"]?([^'"\]]*)['"]?)?\]/g)) {
    const actualVal = node.getAttribute(attrMatch[1]!);
    if (actualVal === null) return false;
    if (attrMatch[2] === "=" && actualVal !== attrMatch[3]) return false;
    if (attrMatch[2] === "^=" && !actualVal.startsWith(attrMatch[3] ?? "")) return false;
  }
  clean = "";
  void clean;
  return true;
}

function matchesSelectorChain(node: WriterLiteNode, chainText: string): boolean {
  const trimmedChain = chainText.replace(/^:scope\s*>\s*/, "").trim();
  const segments = trimmedChain.split(/\s+/).filter((seg) => seg && seg !== ">");
  if (segments.length === 0 || !matchesSimpleSelector(node, segments[segments.length - 1]!)) return false;
  if (rawHasLastChild(chainText) && node.parentElement) {
    const elemSibs = node.parentElement.children;
    if (elemSibs[elemSibs.length - 1] !== node) return false;
  }
  let ancCursor = node.parentElement;
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    while (ancCursor && !matchesSimpleSelector(ancCursor, segments[i]!)) {
      ancCursor = ancCursor.parentElement;
    }
    if (!ancCursor) return false;
    ancCursor = ancCursor.parentElement;
  }
  return true;
}

function rawHasLastChild(sel: string): boolean {
  return sel.trim().endsWith(":last-child");
}

function decodeEntities(raw: string): string {
  return raw.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function parseAttrsIntoLiteNode(target: WriterLiteNode, attrStr: string): void {
  const pattern = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let matchRes = pattern.exec(attrStr); matchRes !== null; matchRes = pattern.exec(attrStr)) {
    target.setAttribute(matchRes[1]!, decodeEntities(matchRes[2] ?? matchRes[3] ?? matchRes[4] ?? ""));
  }
}

export function parseHtmlIntoLiteNode(rootNode: WriterLiteNode, htmlText: string): void {
  const stack: WriterLiteNode[] = [rootNode];
  const regex = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:\s+(?:"[^"]*"|'[^']*'|[^>"'/])+)*)\s*(\/?)>|([^<]+)/g;
  for (let tok = regex.exec(htmlText); tok !== null; tok = regex.exec(htmlText)) {
    const top = stack[stack.length - 1] ?? rootNode;
    if (tok[1]) {
      const closingTag = tok[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i]!.tagName === closingTag) {
          stack.length = i;
          break;
        }
      }
    } else if (tok[2]) {
      const lowerTag = tok[2].toLowerCase();
      const el = new WriterLiteNode(lowerTag);
      if (tok[3]) parseAttrsIntoLiteNode(el, tok[3]);
      top.appendChild(el);
      if (!tok[4] && !VOID_TAGS.has(lowerTag)) stack.push(el);
    } else if (tok[5]) {
      const txtNode = new WriterLiteNode("#text");
      txtNode.nodeType = 3;
      txtNode.data = decodeEntities(tok[5]);
      top.appendChild(txtNode);
    }
  }
}

function serializeLiteNode(node: WriterLiteNode): string {
  if (node.nodeType === 3) {
    return node.data.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  if (node.nodeType === 11) {
    return node.childNodes.map((ch) => serializeLiteNode(ch)).join("");
  }
  const tag = node.tagName.toLowerCase();
  const attrList = node.serializeAttrs();
  const suffix = attrList.length > 0 ? ` ${attrList.join(" ")}` : "";
  if (VOID_TAGS.has(tag)) return `<${tag}${suffix}>`;
  return `<${tag}${suffix}>${node.childNodes.map((ch) => serializeLiteNode(ch)).join("")}</${tag}>`;
}

export class WriterTestDomBase {
  public static readonly ELEMENT_NODE = 1;
  public static readonly TEXT_NODE = 3;
  public static readonly DOCUMENT_POSITION_PRECEDING = 2;
  public static readonly DOCUMENT_POSITION_FOLLOWING = 4;
}

export class WriterLiteNode extends WriterTestDomBase {
  public tagName: string;
  public nodeType = 1;
  public id = "";
  public className = "";
  public data = "";
  public value = "";
  public type = "";
  public name = "";
  public accept = "";
  public checked = false;
  public selected = false;
  public disabled = false;
  public isConnected = true;
  public contentEditable = "inherit";
  public scrollHeight = 1123;
  public clientWidth = 794;
  public clientHeight = 1123;
  public offsetTop = 0;
  public offsetLeft = 0;
  public offsetWidth = 794;
  public offsetHeight = 1123;
  public parentNode: WriterLiteNode | null = null;
  public parentElement: WriterLiteNode | null = null;
  public childNodes: WriterLiteNode[] = [];
  public readonly attrs = new Map<string, string>();
  public readonly styleMap = new Map<string, string>();
  private readonly styleProxy: Record<string, unknown>;
  public readonly dataset: Record<string, string | undefined>;
  private readonly listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();

  public readonly classList = {
    add: (...tokens: string[]): void => {
      const setObj = new Set(this.className.split(/\s+/).filter(Boolean));
      tokens.forEach((tok) => setObj.add(tok));
      this.className = Array.from(setObj).join(" ");
    },
    remove: (...tokens: string[]): void => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((tok) => tok && !drop.has(tok)).join(" ");
    },
    contains: (tok: string): boolean => this.className.split(/\s+/).includes(tok),
    toggle: (tok: string, force?: boolean): boolean => {
      const next = force ?? !this.classList.contains(tok);
      if (next) this.classList.add(tok);
      else this.classList.remove(tok);
      return next;
    }
  };

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.styleProxy = createStyleProxy(this.styleMap);
    this.dataset = createDatasetProxy(this.attrs);
  }

  public get style(): Record<string, unknown> { return this.styleProxy; }
  public set style(rawStyle: unknown) {
    if (typeof rawStyle === "string") (this.styleProxy as { cssText: string }).cssText = rawStyle;
  }
  public get children(): WriterLiteNode[] { return this.childNodes.filter((ch) => ch.nodeType === 1); }
  public get firstChild(): WriterLiteNode | null { return this.childNodes[0] ?? null; }
  public get lastChild(): WriterLiteNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
  public get firstElementChild(): WriterLiteNode | null { return this.children[0] ?? null; }
  public get previousSibling(): WriterLiteNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
  }
  public get nextSibling(): WriterLiteNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  public get nodeValue(): string | null { return this.nodeType === 3 ? this.data : null; }
  public set nodeValue(val: string | null) { if (this.nodeType === 3) this.data = val ?? ""; }
  public get textContent(): string {
    return this.nodeType === 3 ? this.data : this.childNodes.map((ch) => ch.textContent).join("");
  }
  public set textContent(val: string) {
    if (this.nodeType === 3) { this.data = val; return; }
    this.childNodes = [];
    if (val) {
      const txt = new WriterLiteNode("#text");
      txt.nodeType = 3;
      txt.data = val;
      this.appendChild(txt);
    }
  }
  public get innerText(): string { return this.textContent; }
  public get innerHTML(): string { return this.childNodes.map((ch) => serializeLiteNode(ch)).join(""); }
  public set innerHTML(htmlStr: string) {
    this.childNodes = [];
    if (htmlStr) parseHtmlIntoLiteNode(this, htmlStr);
  }
  public get outerHTML(): string { return serializeLiteNode(this); }
  public get content(): WriterLiteNode { return this; }
  public get rows(): WriterLiteNode[] { return this.querySelectorAll("tr"); }
  public get cells(): WriterLiteNode[] {
    return this.children.filter((ch) => ch.tagName === "TD" || ch.tagName === "TH");
  }
  public get colSpan(): number { return Math.max(1, Number.parseInt(this.getAttribute("colspan") || "1", 10) || 1); }
  public set colSpan(val: number) { this.setAttribute("colspan", String(Math.max(1, val))); }
  public get rowSpan(): number { return Math.max(1, Number.parseInt(this.getAttribute("rowspan") || "1", 10) || 1); }
  public set rowSpan(val: number) { this.setAttribute("rowspan", String(Math.max(1, val))); }

  public insertRow(): WriterLiteNode {
    const tbody = this.children.find((ch) => ch.tagName === "TBODY") ?? this;
    return tbody.appendChild(new WriterLiteNode("tr"));
  }
  public insertCell(): WriterLiteNode { return this.appendChild(new WriterLiteNode("td")); }

  public setAttribute(attrName: string, attrVal: string): void {
    const lower = attrName.toLowerCase();
    this.attrs.set(lower === attrName ? attrName : lower, attrVal);
    this.attrs.set(attrName, attrVal);
    if (lower === "id") this.id = attrVal;
    else if (lower === "class") this.className = attrVal;
    else if (lower === "style") (this.style as { cssText: string }).cssText = attrVal;
    else if (lower === "contenteditable") this.contentEditable = attrVal;
    else if (lower === "accept") this.accept = attrVal;
  }

  public getAttribute(attrName: string): string | null {
    if (attrName === "id" && this.id) return this.id;
    if (attrName === "class" && this.className) return this.className;
    if (attrName === "style" && this.styleMap.size > 0) return String(this.style.cssText);
    return this.attrs.get(attrName) ?? this.attrs.get(attrName.toLowerCase()) ?? null;
  }

  public hasAttribute(attrName: string): boolean { return this.getAttribute(attrName) !== null; }
  public removeAttribute(attrName: string): void {
    this.attrs.delete(attrName);
    this.attrs.delete(attrName.toLowerCase());
    if (attrName === "id") this.id = "";
    if (attrName === "class") this.className = "";
  }

  public getAttributeNames(): string[] {
    const names = new Set<string>(this.attrs.keys());
    if (this.id) names.add("id");
    if (this.className) names.add("class");
    if (this.styleMap.size > 0) names.add("style");
    return Array.from(names);
  }

  public serializeAttrs(): string[] {
    const out: string[] = [];
    if (this.id) out.push(`id="${this.id}"`);
    if (this.className) out.push(`class="${this.className}"`);
    const seenLower = new Set(["id", "class", "style"]);
    for (const [keyName, valStr] of this.attrs.entries()) {
      const lower = keyName.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      out.push(`${keyName}="${valStr.replace(/"/g, "&quot;")}"`);
    }
    const cssStr = String(this.style.cssText ?? "");
    if (cssStr) out.push(`style="${cssStr}"`);
    return out;
  }

  public appendChild<T extends WriterLiteNode>(child: T): T {
    if (child.nodeType === 11) {
      for (const sub of [...child.childNodes]) this.appendChild(sub);
      return child;
    }
    child.remove();
    child.parentNode = this;
    child.parentElement = this.nodeType === 1 ? this : null;
    this.childNodes.push(child);
    return child;
  }

  public append(...items: Array<WriterLiteNode | string>): void {
    for (const item of items) {
      if (typeof item === "string") {
        const txt = new WriterLiteNode("#text");
        txt.nodeType = 3;
        txt.data = item;
        this.appendChild(txt);
      } else {
        this.appendChild(item);
      }
    }
  }

  public insertBefore<T extends WriterLiteNode>(newNode: T, refNode: WriterLiteNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.nodeType === 11) {
      for (const sub of [...newNode.childNodes]) this.insertBefore(sub, refNode);
      return newNode;
    }
    newNode.remove();
    const refIdx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    newNode.parentElement = this.nodeType === 1 ? this : null;
    if (refIdx < 0) this.childNodes.push(newNode);
    else this.childNodes.splice(refIdx, 0, newNode);
    return newNode;
  }

  public insertAdjacentHTML(position: string, htmlStr: string): void {
    const temp = new WriterLiteNode("#fragment");
    temp.nodeType = 11;
    parseHtmlIntoLiteNode(temp, htmlStr);
    const posLower = position.toLowerCase();
    if (posLower === "afterbegin") this.insertBefore(temp, this.firstChild);
    else if (posLower === "beforeend") this.appendChild(temp);
    else if (posLower === "beforebegin" && this.parentNode) this.parentNode.insertBefore(temp, this);
    else if (posLower === "afterend" && this.parentNode) this.parentNode.insertBefore(temp, this.nextSibling);
  }

  public replaceWith(...nodes: WriterLiteNode[]): void {
    const parent = this.parentNode;
    if (!parent) return;
    for (const item of nodes) parent.insertBefore(item, this);
    this.remove();
  }

  public after(...nodes: WriterLiteNode[]): void {
    const parent = this.parentNode;
    if (!parent) return;
    const refSib = this.nextSibling;
    for (const item of nodes) parent.insertBefore(item, refSib);
  }

  public replaceChildren(...nodes: WriterLiteNode[]): void {
    this.childNodes = [];
    this.append(...nodes);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
    this.parentElement = null;
  }

  public removeChild<T extends WriterLiteNode>(child: T): T {
    if (child.parentNode === this) child.remove();
    return child;
  }

  public normalize(): void {}

  public splitText(offset: number): WriterLiteNode {
    const tail = new WriterLiteNode("#text");
    tail.nodeType = 3;
    tail.data = this.data.slice(offset);
    this.data = this.data.slice(0, offset);
    if (this.parentNode) this.parentNode.insertBefore(tail, this.nextSibling);
    return tail;
  }

  public deleteData(offset: number, count: number): void {
    this.data = this.data.slice(0, offset) + this.data.slice(offset + count);
  }

  public cloneNode(deep = false): WriterLiteNode {
    const copy = new WriterLiteNode(this.tagName.toLowerCase());
    copy.nodeType = this.nodeType;
    copy.id = this.id;
    copy.className = this.className;
    copy.data = this.data;
    for (const [attrKey, attrVal] of this.attrs.entries()) copy.attrs.set(attrKey, attrVal);
    for (const [stKey, stVal] of this.styleMap.entries()) copy.styleMap.set(stKey, stVal);
    if (deep) {
      for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
  }

  public contains(other: WriterLiteNode | null): boolean {
    for (let cur = other; cur !== null; cur = cur.parentNode) {
      if (cur === this) return true;
    }
    return false;
  }

  public compareDocumentPosition(other: WriterLiteNode): number {
    let root: WriterLiteNode = this;
    while (root.parentNode) root = root.parentNode;
    const order: WriterLiteNode[] = [];
    const walk = (cur: WriterLiteNode): void => {
      order.push(cur);
      cur.childNodes.forEach(walk);
    };
    walk(root);
    return order.indexOf(other) > order.indexOf(this) ? 4 : 2;
  }

  public matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesSelectorChain(this, part));
  }

  public closest<T = WriterLiteNode>(selector: string): T | null {
    for (let cur: WriterLiteNode | null = this; cur !== null; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur as unknown as T;
    }
    return null;
  }

  public querySelectorAll<T = WriterLiteNode>(selector: string): T[] {
    const out: T[] = [];
    const isDirectScope = selector.trim().startsWith(":scope >");
    if (isDirectScope) {
      const cleanSub = selector.replace(/^:scope\s*>\s*/, "");
      for (const ch of this.children) {
        if (ch.matches(cleanSub)) out.push(ch as unknown as T);
      }
      return out;
    }
    const walk = (cur: WriterLiteNode): void => {
      for (const ch of cur.childNodes) {
        if (ch.nodeType === 1) {
          if (ch.matches(selector)) out.push(ch as unknown as T);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }

  public querySelector<T = WriterLiteNode>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  public addEventListener(evType: string, listener: (ev: Record<string, unknown>) => void): void {
    const list = this.listeners.get(evType) ?? [];
    list.push(listener);
    this.listeners.set(evType, list);
  }

  public removeEventListener(evType: string, listener: (ev: Record<string, unknown>) => void): void {
    const list = this.listeners.get(evType) ?? [];
    this.listeners.set(evType, list.filter((fn) => fn !== listener));
  }

  public dispatchEvent(evObj: Record<string, unknown>): boolean {
    for (const fn of this.listeners.get(String(evObj.type ?? "")) ?? []) fn(evObj);
    return true;
  }

  public click(): void {
    this.dispatchEvent({ type: "click", target: this, preventDefault: () => undefined, stopPropagation: () => undefined });
  }

  public focus(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public getBoundingClientRect(): DOMRect {
    const floatSide = String(this.styleMap.get("float") ?? "");
    if (this.tagName === "IMG") {
      const leftVal = floatSide === "right" ? 480 : 0;
      return new WriterDomRect(leftVal, 0, 120, 120) as unknown as DOMRect;
    }
    if (this.tagName === "TABLE") {
      const trCount = Math.max(1, this.rows.length);
      return new WriterDomRect(0, 0, 560, trCount * 32) as unknown as DOMRect;
    }
    if (this.tagName === "TR" || this.tagName === "TD" || this.tagName === "TH") {
      return new WriterDomRect(0, 0, 280, 32) as unknown as DOMRect;
    }
    return new WriterDomRect(0, 0, 620, 900) as unknown as DOMRect;
  }
}

export class WriterDomRect {
  public readonly x: number;
  public readonly y: number;
  public readonly left: number;
  public readonly top: number;
  public readonly width: number;
  public readonly height: number;
  public readonly right: number;
  public readonly bottom: number;

  public constructor(posX = 0, posY = 0, widthVal = 0, heightVal = 0) {
    this.x = posX;
    this.y = posY;
    this.left = posX;
    this.top = posY;
    this.width = widthVal;
    this.height = heightVal;
    this.right = posX + widthVal;
    this.bottom = posY + heightVal;
  }

  public toJSON(): Record<string, number> {
    return { x: this.x, y: this.y, width: this.width, height: this.height };
  }
}

function collectOrderedTextNodes(rootNode: WriterLiteNode): WriterLiteNode[] {
  const allTexts: WriterLiteNode[] = [];
  const walk = (cur: WriterLiteNode): void => {
    if (cur.nodeType === 3) allTexts.push(cur);
    cur.childNodes.forEach(walk);
  };
  walk(rootNode);
  return allTexts;
}

export class WriterLiteRange {
  public static readonly START_TO_START = 0;
  public static readonly END_TO_END = 2;
  public startContainer: WriterLiteNode;
  public startOffset = 0;
  public endContainer: WriterLiteNode;
  public endOffset = 0;

  public constructor(defaultNode: WriterLiteNode) {
    this.startContainer = defaultNode;
    this.endContainer = defaultNode;
  }

  public get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  public get commonAncestorContainer(): WriterLiteNode {
    const startAncestors = new Set<WriterLiteNode>();
    for (let cur: WriterLiteNode | null = this.startContainer; cur; cur = cur.parentNode) startAncestors.add(cur);
    for (let cur: WriterLiteNode | null = this.endContainer; cur; cur = cur.parentNode) {
      if (startAncestors.has(cur)) return cur;
    }
    return this.startContainer;
  }

  public setStart(node: WriterLiteNode, offset: number): void { this.startContainer = node; this.startOffset = offset; }
  public setEnd(node: WriterLiteNode, offset: number): void { this.endContainer = node; this.endOffset = offset; }
  public setStartBefore(node: WriterLiteNode): void {
    const parent = node.parentNode ?? node;
    this.setStart(parent, Math.max(0, parent.childNodes.indexOf(node)));
  }
  public setStartAfter(node: WriterLiteNode): void {
    const parent = node.parentNode ?? node;
    const idx = parent.childNodes.indexOf(node);
    this.setStart(parent, idx >= 0 ? idx + 1 : parent.childNodes.length);
  }
  public setEndAfter(node: WriterLiteNode): void {
    const parent = node.parentNode ?? node;
    const idx = parent.childNodes.indexOf(node);
    this.setEnd(parent, idx >= 0 ? idx + 1 : parent.childNodes.length);
  }
  public selectNodeContents(node: WriterLiteNode): void {
    this.startContainer = node;
    this.startOffset = 0;
    this.endContainer = node;
    this.endOffset = node.nodeType === 3 ? node.data.length : node.childNodes.length;
  }
  public collapse(toStart = false): void {
    if (toStart) { this.endContainer = this.startContainer; this.endOffset = this.startOffset; }
    else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; }
  }
  public cloneRange(): WriterLiteRange {
    const cloned = new WriterLiteRange(this.startContainer);
    cloned.setStart(this.startContainer, this.startOffset);
    cloned.setEnd(this.endContainer, this.endOffset);
    return cloned;
  }

  public intersectsNode(target: WriterLiteNode): boolean {
    if (target === this.startContainer || target === this.endContainer) return true;
    const allTexts = collectOrderedTextNodes(this.commonAncestorContainer);
    const sIdx = allTexts.indexOf(this.startContainer);
    const eIdx = allTexts.indexOf(this.endContainer);
    const tIdx = allTexts.indexOf(target);
    return sIdx >= 0 && eIdx >= 0 && tIdx >= sIdx && tIdx <= eIdx;
  }

  public toString(): string {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      return this.startContainer.data.slice(this.startOffset, this.endOffset);
    }
    const allTexts = collectOrderedTextNodes(this.commonAncestorContainer);
    const sIdx = allTexts.indexOf(this.startContainer);
    const eIdx = allTexts.indexOf(this.endContainer);
    if (sIdx < 0 || eIdx < 0) return "";
    const parts: string[] = [];
    for (let i = sIdx; i <= eIdx; i += 1) {
      const node = allTexts[i]!;
      const from = i === sIdx ? this.startOffset : 0;
      const to = i === eIdx ? this.endOffset : node.data.length;
      parts.push(node.data.slice(from, to));
    }
    return parts.join("");
  }

  public deleteContents(): void {
    void this.extractContents();
  }

  public getClientRects(): DOMRect[] {
    return [];
  }

  public getBoundingClientRect(): DOMRect {
    return new WriterDomRect(0, 0, 40, 18) as unknown as DOMRect;
  }

  public extractContents(): WriterLiteNode {
    const frag = Object.assign(new WriterLiteNode("#fragment"), { nodeType: 11 });
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      const sliceTxt = this.startContainer.data.slice(this.startOffset, this.endOffset);
      this.startContainer.deleteData(this.startOffset, this.endOffset - this.startOffset);
      this.endOffset = this.startOffset;
      frag.append(sliceTxt);
      return frag;
    }
    const root = this.commonAncestorContainer;
    const allTexts = collectOrderedTextNodes(root);
    const sIdx = allTexts.indexOf(this.startContainer);
    const eIdx = allTexts.indexOf(this.endContainer);
    if (sIdx < 0 || eIdx < 0) return frag;
    for (let i = sIdx; i <= eIdx; i += 1) {
      const txtNode = allTexts[i]!;
      const from = i === sIdx ? this.startOffset : 0;
      const to = i === eIdx ? this.endOffset : txtNode.data.length;
      const piece = txtNode.data.slice(from, to);
      txtNode.deleteData(from, to - from);
      const directHost = txtNode.parentElement;
      if (directHost && directHost !== root) {
        const clonedHost = directHost.cloneNode(false);
        clonedHost.textContent = piece;
        frag.appendChild(clonedHost);
        if (txtNode.data.length === 0 && directHost.textContent.length === 0) {
          if (i === sIdx) this.setStartBefore(directHost);
          directHost.remove();
        }
      } else if (piece) {
        frag.append(piece);
      }
    }
    this.collapse(true);
    return frag;
  }

  public insertNode(newNode: WriterLiteNode): void {
    if (this.startContainer.nodeType === 3) {
      const tail = this.startContainer.splitText(this.startOffset);
      this.startContainer.parentNode?.insertBefore(newNode, tail);
      return;
    }
    const refChild = this.startContainer.childNodes[this.startOffset] ?? null;
    this.startContainer.insertBefore(newNode, refChild);
  }
}

function buildSelectionObject(): Record<string, unknown> {
  let activeRange: WriterLiteRange | null = null;
  return {
    get rangeCount() { return activeRange ? 1 : 0; },
    get isCollapsed() { return activeRange ? activeRange.collapsed : true; },
    get anchorNode() { return activeRange?.startContainer ?? null; },
    get anchorOffset() { return activeRange?.startOffset ?? 0; },
    get focusNode() { return activeRange?.endContainer ?? null; },
    get focusOffset() { return activeRange?.endOffset ?? 0; },
    getRangeAt: () => activeRange,
    removeAllRanges: () => { activeRange = null; },
    addRange: (rng: WriterLiteRange) => { activeRange = rng; },
    toString: () => activeRange?.toString() ?? ""
  };
}

function buildDocAndWinStubs(head: WriterLiteNode, body: WriterLiteNode, htmlRoot: WriterLiteNode): {
  docStub: Record<string, unknown>;
  winStub: Record<string, unknown>;
} {
  const selectionObj = buildSelectionObject();
  const docStub = {
    head, body, documentElement: htmlRoot, activeElement: body,
    createElement: (tag: string) => new WriterLiteNode(tag),
    createTextNode: (txt: string) => Object.assign(new WriterLiteNode("#text"), { nodeType: 3, data: txt }),
    createDocumentFragment: () => Object.assign(new WriterLiteNode("#fragment"), { nodeType: 11 }),
    createRange: () => new WriterLiteRange(body),
    createTreeWalker: (rootNode: WriterLiteNode) => {
      const nodes = collectOrderedTextNodes(rootNode);
      let cursor = 0;
      return { nextNode: () => (cursor < nodes.length ? nodes[cursor++]! : null) };
    },
    getElementById: (idVal: string) => htmlRoot.querySelector(`#${idVal}`),
    querySelector: (sel: string) => htmlRoot.querySelector(sel),
    querySelectorAll: (sel: string) => htmlRoot.querySelectorAll(sel),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
  const winStub = buildWinStub(docStub, selectionObj);
  return { docStub, winStub };
}

function createComputedStyleProxy(el: WriterLiteNode): Record<string, unknown> {
  const defaults: Record<string, string> = {
    display: String(el.styleMap.get("display") || "block"),
    visibility: "visible",
    float: String(el.styleMap.get("float") || "none"),
    whiteSpace: String(el.styleMap.get("white-space") || "normal"),
    fontFamily: String(el.styleMap.get("font-family") || "SimSun"),
    fontWeight: String(el.styleMap.get("font-weight") || "400"),
    fontStyle: String(el.styleMap.get("font-style") || "normal"),
    textDecorationLine: "none",
    backgroundColor: "transparent",
    backgroundImage: "none",
    textShadow: "none",
    verticalAlign: "baseline",
    color: "#000000",
    fontSize: String(el.styleMap.get("font-size") || "14px"),
    textAlign: String(el.styleMap.get("text-align") || "left"),
    lineHeight: "20px",
    letterSpacing: "normal",
    marginTop: "0px", marginBottom: "0px", marginLeft: "0px", marginRight: "0px",
    paddingTop: "0px", paddingBottom: "0px", paddingLeft: "0px", paddingRight: "0px",
    borderLeftWidth: "0px", borderRightWidth: "0px", borderTopWidth: "0px", borderBottomWidth: "0px",
    textIndent: "0px"
  };
  return new Proxy(defaults, {
    get(target, propKey: string) {
      if (propKey === "getPropertyValue") {
        return (kebabKey: string) => String(el.styleMap.get(kebabKey) ?? target[kebabKey] ?? "");
      }
      if (typeof propKey !== "string") return undefined;
      const kebab = propKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      return el.styleMap.get(kebab) ?? target[propKey] ?? "";
    }
  });
}

function buildWinStub(docStub: Record<string, unknown>, selectionObj: Record<string, unknown>): Record<string, unknown> {
  return {
    document: docStub, innerWidth: 1280, innerHeight: 800,
    localStorage: { getItem: () => "web", setItem: () => undefined },
    getSelection: () => selectionObj,
    getComputedStyle: (el: WriterLiteNode) => createComputedStyleProxy(el),
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    cancelAnimationFrame: () => undefined,
    setTimeout: (cb: () => void) => { cb(); return 1; },
    clearTimeout: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  };
}

function makeTagClass(expectedTag: string): unknown {
  return class R23TagGuard {
    public static [Symbol.hasInstance](candidate: unknown): boolean {
      return candidate instanceof WriterLiteNode && candidate.nodeType === 1 && candidate.tagName === expectedTag;
    }
  };
}

export function installWriterTestDom(stubGlobal: (keyName: string, val: unknown) => void): { body: WriterLiteNode } {
  const head = new WriterLiteNode("head");
  const body = new WriterLiteNode("body");
  const htmlRoot = new WriterLiteNode("html");
  htmlRoot.append(head, body);
  const { docStub, winStub } = buildDocAndWinStubs(head, body, htmlRoot);
  stubGlobal("Node", WriterTestDomBase);
  stubGlobal("NodeFilter", { SHOW_TEXT: 4, SHOW_ELEMENT: 1 });
  stubGlobal("DOMRect", WriterDomRect);
  stubGlobal("HTMLElement", WriterLiteNode);
  stubGlobal("HTMLBRElement", makeTagClass("BR"));
  stubGlobal("HTMLImageElement", makeTagClass("IMG"));
  stubGlobal("HTMLInputElement", WriterLiteNode);
  stubGlobal("HTMLButtonElement", WriterLiteNode);
  stubGlobal("HTMLTableElement", makeTagClass("TABLE"));
  stubGlobal("HTMLTableRowElement", makeTagClass("TR"));
  stubGlobal("HTMLTableCellElement", WriterLiteNode);
  stubGlobal("Element", WriterLiteNode);
  stubGlobal("Range", WriterLiteRange);
  stubGlobal("CSS", { escape: (raw: string) => raw });
  stubGlobal("Event", class { public constructor(public type: string) {} });
  stubGlobal("document", docStub);
  stubGlobal("window", winStub);
  return { body };
}
