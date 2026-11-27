import { webcrypto } from "node:crypto";

/**
 * 为 Node 18/20 单元测试环境补齐缺失的标准浏览器全局 API（CustomEvent / File / WebCrypto）。
 */
if (typeof globalThis.CustomEvent === "undefined") {
  class NodeCustomEvent<T = unknown> extends Event {
    readonly detail: T | null;

    constructor(type: string, eventInitDict?: CustomEventInit<T>) {
      super(type, eventInitDict);
      this.detail = eventInitDict?.detail ?? null;
    }
  }
  Object.defineProperty(globalThis, "CustomEvent", {
    value: NodeCustomEvent,
    configurable: true,
    writable: true
  });
}

if (typeof globalThis.File === "undefined" && typeof Blob !== "undefined") {
  class NodeFilePolyfill extends Blob {
    readonly name: string;
    readonly lastModified: number;

    constructor(bits: BlobPart[], name: string, options?: FilePropertyBag) {
      super(bits, options);
      this.name = String(name);
      this.lastModified = options?.lastModified ?? Date.now();
    }
  }
  Object.defineProperty(globalThis, "File", {
    value: NodeFilePolyfill,
    configurable: true,
    writable: true
  });
}

if (!globalThis.crypto || !globalThis.crypto.subtle) {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
    writable: true
  });
}
