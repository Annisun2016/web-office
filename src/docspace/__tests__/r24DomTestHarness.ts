import { vi } from "vitest";

type TestEventListener = (ev: Event) => void;

interface ListenerEntry {
  fn: TestEventListener;
  capture: boolean;
}

function camelToKebabAttr(camelKey: string): string {
  return `data-${camelKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

function matchesSingleCompoundSelector(node: LiteTestElement, rawPart: string): boolean {
  const part = rawPart.trim();
  if (!part) return false;
  let rest = part;
  const attrRegex = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  let attrMatch = attrRegex.exec(part);
  while (attrMatch !== null) {
    const attrName = attrMatch[1] ?? "";
    const expectedVal = attrMatch[2];
    const actualVal = node.getAttribute(attrName);
    if (actualVal === null) return false;
    if (expectedVal !== undefined && actualVal !== expectedVal) return false;
    attrMatch = attrRegex.exec(part);
  }
  rest = rest.replace(/\[[^\]]+\]/g, "").trim();
  if (!rest) return true;
  if (rest.startsWith("#")) return node.id === rest.slice(1);
  if (rest.startsWith(".")) return node.classList.contains(rest.slice(1));
  const dotParts = rest.split(".");
  const tagOrId = dotParts[0] ?? "";
  if (tagOrId && tagOrId !== "*" && node.tagName !== tagOrId.toUpperCase()) {
    return false;
  }
  for (let i = 1; i < dotParts.length; i += 1) {
    const cls = dotParts[i] ?? "";
    if (cls && !node.classList.contains(cls)) return false;
  }
  return true;
}

function matchesSelectorList(node: LiteTestElement, selectorGroup: string): boolean {
  const branches = selectorGroup.split(",");
  for (const branch of branches) {
    if (matchesSingleCompoundSelector(node, branch)) return true;
  }
  return false;
}

function invokeListenersOnTarget(
  map: Map<string, ListenerEntry[]>,
  ev: Event,
  phaseCapture: boolean | null
): void {
  const list = map.get(ev.type);
  if (!list) return;
  for (const entry of [...list]) {
    if (phaseCapture !== null && entry.capture !== phaseCapture) continue;
    entry.fn(ev);
  }
}

export class LiteTestKeyboardEvent extends Event {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  private preventedFlag = false;

  constructor(type: string, init?: KeyboardEventInit) {
    super(type, init);
    this.key = init?.key ?? "";
    this.ctrlKey = Boolean(init?.ctrlKey);
    this.metaKey = Boolean(init?.metaKey);
    this.shiftKey = Boolean(init?.shiftKey);
    this.altKey = Boolean(init?.altKey);
  }

  override get defaultPrevented(): boolean {
    return this.preventedFlag;
  }

  override preventDefault(): void {
    if (this.cancelable) {
      this.preventedFlag = true;
    }
    super.preventDefault();
  }
}

export class LiteTestElement {
  nodeType = 1;
  readonly tagName: string;
  id = "";
  className = "";
  title = "";
  type = "";
  value = "";
  src = "";
  width = 0;
  height = 0;
  contentWindow: Window | null = null;
  textContent = "";
  parentNode: LiteTestElement | null = null;
  readonly children: LiteTestElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string>;
  readonly listeners = new Map<string, ListenerEntry[]>();
  ownerDocRef: LiteTestDocument | null = null;
  private htmlRaw = "";
  private readonly styleBag: Record<string, unknown>;

  readonly classList = {
    add: (...tokens: string[]) => {
      const merged = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const tok of tokens) if (tok) merged.add(tok);
      this.className = [...merged].join(" ");
    },
    remove: (...tokens: string[]) => {
      const drop = new Set(tokens);
      this.className = this.className.split(/\s+/).filter((tok) => tok && !drop.has(tok)).join(" ");
    },
    contains: (tok: string) => this.className.split(/\s+/).includes(tok),
    toggle: (tok: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classList.contains(tok);
      if (next) this.classList.add(tok);
      else this.classList.remove(tok);
      return next;
    }
  };

  constructor(tag: string, ownerDoc: LiteTestDocument | null = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocRef = ownerDoc;
    const rawData: Record<string, string> = {};
    this.dataset = new Proxy(rawData, {
      set: (targetObj, propKey, val) => {
        if (typeof propKey === "string") {
          const strVal = String(val);
          targetObj[propKey] = strVal;
          this.attrs.set(camelToKebabAttr(propKey), strVal);
        }
        return true;
      },
      deleteProperty: (targetObj, propKey) => {
        if (typeof propKey === "string") {
          delete targetObj[propKey];
          this.attrs.delete(camelToKebabAttr(propKey));
        }
        return true;
      }
    });
    this.styleBag = {
      cssText: "",
      display: "",
      width: "",
      height: "",
      border: "",
      setProperty: (propName: string, propVal: string) => {
        this.styleBag[propName] = propVal;
      },
      removeProperty: (propName: string) => {
        delete this.styleBag[propName];
      },
      getPropertyValue: (propName: string) => String(this.styleBag[propName] ?? "")
    };
  }

  get style(): Record<string, unknown> {
    return this.styleBag;
  }

  set style(cssVal: unknown) {
    if (typeof cssVal === "string") this.styleBag.cssText = cssVal;
  }

  get innerHTML(): string {
    return this.htmlRaw;
  }

  set innerHTML(nextHtml: string) {
    this.htmlRaw = String(nextHtml);
    if (nextHtml === "") {
      for (const child of [...this.children]) child.parentNode = null;
      this.children.length = 0;
      this.textContent = "";
    }
  }

  get parentElement(): LiteTestElement | null {
    return this.parentNode;
  }

  get firstChild(): LiteTestElement | null {
    return this.children[0] ?? null;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get isConnected(): boolean {
    return Boolean(this.parentNode || this.tagName === "HTML");
  }

  setAttribute(attrKey: string, attrVal: string): void {
    const cleanVal = String(attrVal);
    this.attrs.set(attrKey, cleanVal);
    if (attrKey === "id") this.id = cleanVal;
    if (attrKey === "class") this.className = cleanVal;
    if (attrKey === "src") this.src = cleanVal;
  }

  getAttribute(attrKey: string): string | null {
    if (attrKey === "id" && this.id) return this.id;
    if (attrKey === "src" && this.src) return this.src;
    return this.attrs.get(attrKey) ?? null;
  }

  removeAttribute(attrKey: string): void {
    this.attrs.delete(attrKey);
  }

  appendChild<TChild extends LiteTestElement>(child: TChild): TChild {
    child.remove();
    child.parentNode = this;
    child.ownerDocRef = this.ownerDocRef;
    this.children.push(child);
    return child;
  }

  prepend(...items: LiteTestElement[]): void {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      item.remove();
      item.parentNode = this;
      item.ownerDocRef = this.ownerDocRef;
      this.children.unshift(item);
    }
  }

  insertBefore<TChild extends LiteTestElement>(newNode: TChild, refNode: LiteTestElement | null): TChild {
    if (!refNode) return this.appendChild(newNode);
    newNode.remove();
    const idx = this.children.indexOf(refNode);
    newNode.parentNode = this;
    newNode.ownerDocRef = this.ownerDocRef;
    if (idx >= 0) this.children.splice(idx, 0, newNode);
    else this.children.push(newNode);
    return newNode;
  }

  replaceWith(freshNode: LiteTestElement): void {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    freshNode.remove();
    freshNode.parentNode = parent;
    freshNode.ownerDocRef = parent.ownerDocRef;
    parent.children.splice(idx, 1, freshNode);
    this.parentNode = null;
  }

  append(...items: Array<LiteTestElement | string>): void {
    for (const item of items) {
      if (typeof item === "string") this.textContent += item;
      else this.appendChild(item);
    }
  }

  replaceChildren(...items: LiteTestElement[]): void {
    for (const oldChild of [...this.children]) oldChild.parentNode = null;
    this.children.length = 0;
    this.append(...items);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(type: string, fn: TestEventListener, opts?: boolean | AddEventListenerOptions): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: TestEventListener, opts?: boolean | EventListenerOptions): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry.fn !== fn || entry.capture !== capture)
    );
  }

  dispatchEvent(ev: Event): boolean {
    Object.defineProperty(ev, "target", { value: this, configurable: true });
    const chain: LiteTestElement[] = [];
    let cur: LiteTestElement | null = this;
    while (cur) {
      chain.push(cur);
      cur = cur.parentNode;
    }
    const doc = this.ownerDocRef;
    if (doc) {
      if (doc.winRef) invokeListenersOnTarget(doc.winRef.listeners, ev, true);
      invokeListenersOnTarget(doc.listeners, ev, true);
    }
    for (let i = chain.length - 1; i >= 1; i -= 1) {
      invokeListenersOnTarget(chain[i]!.listeners, ev, true);
    }
    invokeListenersOnTarget(this.listeners, ev, null);
    if (ev.bubbles) {
      for (let i = 1; i < chain.length; i += 1) {
        invokeListenersOnTarget(chain[i]!.listeners, ev, false);
      }
      if (doc) {
        invokeListenersOnTarget(doc.listeners, ev, false);
        if (doc.winRef) invokeListenersOnTarget(doc.winRef.listeners, ev, false);
      }
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
  }

  focus(): void {}
  blur(): void {}

  closest(sel: string): LiteTestElement | null {
    let cur: LiteTestElement | null = this;
    while (cur) {
      if (matchesSelectorList(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  getBoundingClientRect(): DOMRect {
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) };
  }

  getContext(): Record<string, unknown> {
    return {
      font: "",
      fillStyle: "",
      textAlign: "center",
      textBaseline: "middle",
      measureText: (txt: string) => ({ width: txt.length * 8 }),
      clearRect: () => undefined,
      fillRect: () => undefined,
      fillText: () => undefined,
      translate: () => undefined,
      rotate: () => undefined,
      save: () => undefined,
      restore: () => undefined,
      scale: () => undefined
    };
  }

  toDataURL(): string {
    return "data:image/png;base64,AA==";
  }

  querySelector(sel: string): LiteTestElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }

  querySelectorAll(sel: string): LiteTestElement[] {
    const out: LiteTestElement[] = [];
    const walk = (parentEl: LiteTestElement): void => {
      for (const child of parentEl.children) {
        if (matchesSelectorList(child, sel)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

interface LiteTestWindow {
  document: LiteTestDocument;
  self: unknown;
  parent: unknown;
  top: unknown;
  location: {
    protocol: string;
    host: string;
    hostname: string;
    port: string;
    origin: string;
    pathname: string;
    search: string;
    href: string;
  };
  history: {
    replaceState: (_stateObj: unknown, _unusedTitle: string, nextUrl?: string | URL | null) => void;
  };
  listeners: Map<string, ListenerEntry[]>;
  addEventListener: (type: string, fn: TestEventListener, opts?: boolean | AddEventListenerOptions) => void;
  removeEventListener: (type: string, fn: TestEventListener, opts?: boolean | EventListenerOptions) => void;
  dispatchEvent: (ev: Event) => boolean;
  matchMedia: () => { matches: boolean; addEventListener: () => void; removeEventListener: () => void };
  alert: (msg?: string) => void;
  print: () => void;
  getSelection: () => { rangeCount: number; removeAllRanges: () => void };
  getComputedStyle: () => Record<string, unknown>;
  requestAnimationFrame: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame: () => void;
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
  setInterval: typeof globalThis.setInterval;
  clearInterval: typeof globalThis.clearInterval;
}

class LiteTestDocument {
  readonly documentElement: LiteTestElement;
  readonly head: LiteTestElement;
  readonly body: LiteTestElement;
  activeElement: LiteTestElement;
  fullscreenElement: LiteTestElement | null = null;
  winRef: LiteTestWindow | null = null;
  readonly listeners = new Map<string, ListenerEntry[]>();
  readonly fonts = { add: () => undefined, delete: () => undefined, check: () => true, ready: Promise.resolve() };

  constructor() {
    this.documentElement = new LiteTestElement("html", this);
    this.head = this.documentElement.appendChild(new LiteTestElement("head", this));
    this.body = this.documentElement.appendChild(new LiteTestElement("body", this));
    this.activeElement = this.body;
  }

  createElement(tag: string): LiteTestElement {
    return new LiteTestElement(tag, this);
  }

  createElementNS(_ns: string, tag: string): LiteTestElement {
    return new LiteTestElement(tag, this);
  }

  createTextNode(txt: string): LiteTestElement {
    const node = new LiteTestElement("#text", this);
    node.nodeType = 3;
    node.textContent = txt;
    return node;
  }

  createDocumentFragment(): LiteTestElement {
    return new LiteTestElement("fragment", this);
  }

  getElementById(idVal: string): LiteTestElement | null {
    return this.documentElement.querySelector(`#${idVal}`);
  }

  querySelector(sel: string): LiteTestElement | null {
    return this.documentElement.querySelector(sel);
  }

  querySelectorAll(sel: string): LiteTestElement[] {
    return this.documentElement.querySelectorAll(sel);
  }

  addEventListener(type: string, fn: TestEventListener, opts?: boolean | AddEventListenerOptions): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: TestEventListener, opts?: boolean | EventListenerOptions): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((entry) => entry.fn !== fn || entry.capture !== capture)
    );
  }

  dispatchEvent(ev: Event): boolean {
    invokeListenersOnTarget(this.listeners, ev, null);
    return !ev.defaultPrevented;
  }
}

class StubMutationObserver {
  observe(): void {}
  disconnect(): void {}
  takeRecords(): MutationRecord[] {
    return [];
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (keyName: string) => store.get(keyName) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (keyName: string) => {
      store.delete(keyName);
    },
    setItem: (keyName: string, val: string) => {
      store.set(keyName, String(val));
    }
  };
}

export class LiteTestMessageEvent<TPayload = unknown> extends Event {
  readonly data: TPayload;
  readonly origin: string;
  readonly source: unknown;

  constructor(type: string, init?: { data?: TPayload; origin?: string; source?: unknown }) {
    super(type);
    this.data = init?.data as TPayload;
    this.origin = init?.origin ?? "";
    this.source = init?.source ?? null;
  }
}

function createStubLocationAndHistory(): Pick<LiteTestWindow, "location" | "history"> {
  const loc = {
    protocol: "http:",
    host: "localhost:8080",
    hostname: "localhost",
    port: "8080",
    origin: "http://localhost:8080",
    pathname: "/",
    search: "",
    href: "http://localhost:8080/"
  };
  return {
    location: loc,
    history: {
      replaceState: (_stateObj, _unusedTitle, nextUrl) => {
        if (!nextUrl) return;
        const parsed = new URL(String(nextUrl), loc.origin);
        loc.pathname = parsed.pathname;
        loc.search = parsed.search;
        loc.href = parsed.href;
      }
    }
  };
}

function createWindowListenerBus(): Pick<LiteTestWindow, "listeners" | "addEventListener" | "removeEventListener" | "dispatchEvent"> {
  const listeners = new Map<string, ListenerEntry[]>();
  return {
    listeners,
    addEventListener: (type, fn, opts) => {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = listeners.get(type) ?? [];
      list.push({ fn, capture });
      listeners.set(type, list);
    },
    removeEventListener: (type, fn, opts) => {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn || entry.capture !== capture)
      );
    },
    dispatchEvent: (ev: Event) => {
      invokeListenersOnTarget(listeners, ev, null);
      return !ev.defaultPrevented;
    }
  };
}

function createStubWindow(doc: LiteTestDocument): LiteTestWindow {
  const nav = createStubLocationAndHistory();
  const bus = createWindowListenerBus();
  const winObj: LiteTestWindow = {
    document: doc,
    self: null,
    parent: null,
    top: null,
    ...nav,
    ...bus,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    alert: () => undefined,
    print: () => undefined,
    getSelection: () => ({ rangeCount: 0, removeAllRanges: () => undefined }),
    getComputedStyle: () => ({ display: "block", getPropertyValue: () => "" }),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(16);
      return 1;
    },
    cancelAnimationFrame: () => undefined,
    setTimeout: ((handler: TimerHandler, timeout?: number) =>
      globalThis.setTimeout(handler, timeout)) as typeof globalThis.setTimeout,
    clearTimeout: ((handle?: number) => globalThis.clearTimeout(handle)) as typeof globalThis.clearTimeout,
    setInterval: ((handler: TimerHandler, timeout?: number) =>
      globalThis.setInterval(handler, timeout)) as typeof globalThis.setInterval,
    clearInterval: ((handle?: number) => globalThis.clearInterval(handle)) as typeof globalThis.clearInterval
  };
  winObj.self = winObj;
  winObj.parent = winObj;
  winObj.top = winObj;
  doc.winRef = winObj;
  return winObj;
}

export function installR24HostDomStub(): void {
  const doc = new LiteTestDocument();
  const win = createStubWindow(doc);
  const localStore = createMemoryStorage();
  const sessionStore = createMemoryStorage();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("HTMLElement", LiteTestElement);
  vi.stubGlobal("HTMLButtonElement", LiteTestElement);
  vi.stubGlobal("HTMLIFrameElement", LiteTestElement);
  vi.stubGlobal("Element", LiteTestElement);
  vi.stubGlobal("Node", LiteTestElement);
  vi.stubGlobal("KeyboardEvent", LiteTestKeyboardEvent);
  vi.stubGlobal("MessageEvent", LiteTestMessageEvent);
  vi.stubGlobal("MutationObserver", StubMutationObserver);
  vi.stubGlobal("localStorage", localStore);
  vi.stubGlobal("sessionStorage", sessionStore);
}
