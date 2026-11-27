{
  const REFRESH_LEAD_SEC = 60;
  const DEFAULT_RPC_TIMEOUT_MS = 30000;
  const UPLOAD_RPC_TIMEOUT_MS = 120000;
  const SAFE_CONFIG_KEYS = ["locale", "theme", "folderId", "viewMode"];
  const activeSlotInstances = typeof WeakMap === "function" ? new WeakMap() : null;

  const sanitizeConfigPatch = (rawPatch) => {
    const out = {};
    if (!rawPatch || typeof rawPatch !== "object") return out;
    for (let i = 0; i < SAFE_CONFIG_KEYS.length; i += 1) {
      const key = SAFE_CONFIG_KEYS[i];
      if (typeof rawPatch[key] === "string") {
        out[key] = rawPatch[key];
      }
    }
    return out;
  };

  const resolveHostOrigin = (cfg) => {
    if (cfg && cfg.parentOrigin) return String(cfg.parentOrigin);
    if (typeof window !== "undefined" && window.location && window.location.origin && window.location.origin !== "null") {
      return window.location.origin;
    }
    return "";
  };

  const buildEmbedUrl = (cfg) => {
    const mode = cfg.mode || "manager";
    const params = new URLSearchParams({
      app: "docspace",
      sdkMode: mode,
      frameId: cfg.frameId || "docspace-frame",
      lang: cfg.locale || "zh-CN"
    });
    const hostOrigin = resolveHostOrigin(cfg);
    if (hostOrigin) params.set("parentOrigin", hostOrigin);
    const isFileMode = mode === "editor" || mode === "viewer" || mode === "forms";
    if (cfg.id) {
      params.set(isFileMode ? "fileId" : "folderId", cfg.id);
    }
    if (cfg.folderId && !params.has("folderId")) {
      params.set("folderId", cfg.folderId);
    }
    if (cfg.theme) params.set("theme", cfg.theme);
    if (cfg.viewMode) params.set("viewMode", cfg.viewMode);
    if (cfg.requestToken) params.set("linkToken", cfg.requestToken);
    return String(cfg.src || window.location.origin).replace(/\/+$/, "") + "/?" + params.toString();
  };

  const isPlainHttpOnHttpsHost = (baseSrc) => {
    if (typeof window === "undefined" || !window.location || window.location.protocol !== "https:") return false;
    const cleanSrc = String(baseSrc || "").trim();
    if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(cleanSrc)) return false;
    return /^http:\/\//i.test(cleanSrc);
  };

  const runOptionalCspPreflight = (cfg, baseSrc, onAllowed, onBlocked) => {
    if (isPlainHttpOnHttpsHost(baseSrc)) {
      onBlocked(new Error("Blocked insecure plain-HTTP SDK embed src on HTTPS host: " + baseSrc));
      return;
    }
    if (cfg.checkCsp === false || typeof fetch !== "function") {
      onAllowed();
      return;
    }
    const hostOrigin = resolveHostOrigin(cfg);
    if (!hostOrigin) {
      onAllowed();
      return;
    }
    const checkUrl = baseSrc.replace(/\/+$/, "") + "/api/v1/portal/csp-check?origin=" + encodeURIComponent(hostOrigin);
    fetch(checkUrl, { method: "GET" })
      .then((resp) => {
        if (resp.status === 403) return { data: { isAllowed: false } };
        return resp.ok ? resp.json() : null;
      })
      .then((parsed) => {
        if (parsed && parsed.data && parsed.data.isAllowed === false) {
          onBlocked(new Error("CSP frame-ancestors blocked host origin: " + hostOrigin));
          return;
        }
        onAllowed();
      })
      .catch((preflightErr) => {
        if (preflightErr && typeof cfg.onPreflightWarning === "function") {
          cfg.onPreflightWarning(preflightErr);
        }
        onAllowed();
      });
  };

  const resolveRpcTimeoutMs = (cfg, method) => {
    if (method === "uploadArrayBuffer") {
      return typeof cfg.uploadTimeoutMs === "number" && cfg.uploadTimeoutMs > 0 ? cfg.uploadTimeoutMs : UPLOAD_RPC_TIMEOUT_MS;
    }
    return typeof cfg.rpcTimeoutMs === "number" && cfg.rpcTimeoutMs > 0 ? cfg.rpcTimeoutMs : DEFAULT_RPC_TIMEOUT_MS;
  };

  const postTokenToChildFrame = (state, token, ttlSec) => {
    if (state.isDestroyed || !state.isMounted || !state.iframe.contentWindow) return;
    state.iframe.contentWindow.postMessage(
      { type: "docspace:oauth-token", frameId: state.cfg.frameId, accessToken: token, expiresInSec: ttlSec },
      state.targetOrigin
    );
  };

  const buildRpcRejectedError = (data) => {
    const errObj = new Error(data.error);
    if (typeof data.statusCode === "number" && data.statusCode > 0) errObj.statusCode = data.statusCode;
    if (typeof data.errorCode === "string" && data.errorCode) errObj.errorCode = data.errorCode;
    return errObj;
  };

  const createFrameMessageHandler = (state) => (ev) => {
    const iframe = state.iframe;
    const cfg = state.cfg;
    if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
    if (ev.origin !== state.targetOrigin || !ev.data) return;
    if (ev.data.frameId && cfg.frameId && ev.data.frameId !== cfg.frameId) return;
    if (ev.data.type === "docspace:ready") {
      if (state.activeAccessToken) postTokenToChildFrame(state, state.activeAccessToken, state.activeTokenTtlSec);
      if (typeof cfg.onReady === "function") cfg.onReady();
      return;
    }
    if (ev.data.type === "docspace:selection" && typeof cfg.onSelect === "function") {
      cfg.onSelect(Array.isArray(ev.data.items) ? ev.data.items : []);
      return;
    }
    if (ev.data.type === "docspace:rpc-result" && state.pending[ev.data.reqId]) {
      const entry = state.pending[ev.data.reqId];
      delete state.pending[ev.data.reqId];
      if (entry.timerId) clearTimeout(entry.timerId);
      if (ev.data.error) entry.reject(buildRpcRejectedError(ev.data));
      else entry.resolve(ev.data.result);
    }
  };

  const invokeFrameRpc = (state, method, args, transfer) =>
    new Promise((resolve, reject) => {
      if (state.isDestroyed || !state.iframe.contentWindow) {
        reject(new Error("DocSpace SDK iframe is not active"));
        return;
      }
      state.seq += 1;
      const reqId = (state.cfg.frameId || "ds") + "-" + state.seq;
      const timerId = setTimeout(() => {
        if (!state.pending[reqId]) return;
        delete state.pending[reqId];
        reject(new Error("DocSpace SDK RPC timeout (" + method + ")"));
      }, resolveRpcTimeoutMs(state.cfg, method));
      state.pending[reqId] = { resolve: resolve, reject: reject, timerId: timerId };
      const payload = { type: "docspace:rpc", frameId: state.cfg.frameId, reqId: reqId, method: method, args: args || {} };
      try {
        if (transfer && transfer.length) state.iframe.contentWindow.postMessage(payload, state.targetOrigin, transfer);
        else state.iframe.contentWindow.postMessage(payload, state.targetOrigin);
      } catch (postErr) {
        clearTimeout(timerId);
        delete state.pending[reqId];
        reject(postErr instanceof Error ? postErr : new Error(String(postErr)));
      }
    });

  const scheduleTokenRefresh = (state, instance, ttlSec) => {
    if (state.refreshTimer) clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(() => {
      if (typeof state.cfg.onTokenRefreshRequired !== "function" || state.isDestroyed) return;
      Promise.resolve()
        .then(() => state.cfg.onTokenRefreshRequired())
        .then((res) => {
          if (!state.isDestroyed && res && res.accessToken) {
            instance.setAccessToken(res.accessToken, res.expiresInSec || 3600);
          }
        })
        .catch((refreshErr) => {
          if (typeof state.cfg.onError === "function") {
            state.cfg.onError(refreshErr instanceof Error ? refreshErr : new Error(String(refreshErr)));
          }
        });
    }, Math.max(1, ttlSec - REFRESH_LEAD_SEC) * 1000);
  };

  const teardownSdkFrame = (state, onMsg) => {
    state.isDestroyed = true;
    state.isMounted = false;
    window.removeEventListener("message", onMsg);
    if (state.refreshTimer) {
      clearTimeout(state.refreshTimer);
      state.refreshTimer = null;
    }
    state.iframe.remove();
    const reqIds = Object.keys(state.pending);
    for (let i = 0; i < reqIds.length; i += 1) {
      const key = reqIds[i];
      const item = state.pending[key];
      delete state.pending[key];
      if (item) {
        if (item.timerId) clearTimeout(item.timerId);
        item.reject(new Error("DocSpace SDK frame destroyed"));
      }
    }
  };

  const normalizeUploadBuffer = (rawBuf) => {
    if (rawBuf instanceof ArrayBuffer) return rawBuf;
    if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(rawBuf)) {
      return rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);
    }
    return rawBuf;
  };

  const applyInstanceAccessToken = (state, instance, token, expiresInSec) => {
    if (state.isDestroyed) return;
    const cleanTok = String(token || "").trim();
    const ttl = typeof expiresInSec === "number" && Number.isFinite(expiresInSec) && expiresInSec > 0
      ? Math.floor(expiresInSec)
      : 3600;
    state.activeAccessToken = cleanTok;
    state.activeTokenTtlSec = ttl;
    state.cfg.accessToken = cleanTok;
    state.cfg.tokenExpiresInSec = ttl;
    postTokenToChildFrame(state, cleanTok, ttl);
    if (!cleanTok) {
      if (state.refreshTimer) {
        clearTimeout(state.refreshTimer);
        state.refreshTimer = null;
      }
      return;
    }
    scheduleTokenRefresh(state, instance, ttl);
  };

  const buildSdkInstanceApi = (state, onMsg) => {
    const instance = {
      setAccessToken: (token, expiresInSec) => applyInstanceAccessToken(state, instance, token, expiresInSec),
      getFolderInfo: (folderId) => invokeFrameRpc(state, "getFolderInfo", folderId ? { folderId: folderId } : {}),
      getSelection: () => invokeFrameRpc(state, "getSelection"),
      getRooms: () => invokeFrameRpc(state, "getRooms"),
      getFiles: (folderId) => invokeFrameRpc(state, "getFiles", folderId ? { folderId: folderId } : {}),
      getUserInfo: () => invokeFrameRpc(state, "getUserInfo"),
      createFolder: (parentId, title) => invokeFrameRpc(state, "createFolder", { parentId: parentId, title: title }),
      createFile: (folderId, fileName) => invokeFrameRpc(state, "createFile", { folderId: folderId, fileName: fileName }),
      createRoom: (title, roomType) => invokeFrameRpc(state, "createRoom", { title: title, roomType: roomType }),
      openFile: (fileId, mode) =>
        invokeFrameRpc(state, "openFile", mode !== undefined ? { fileId: fileId, mode: mode } : { fileId: fileId }),
      setConfig: (patch) => {
        const safePatch = sanitizeConfigPatch(patch);
        return invokeFrameRpc(state, "setConfig", { patch: safePatch }).then((res) => {
          state.cfg = Object.assign({}, state.cfg, safePatch);
          return res;
        });
      },
      uploadArrayBuffer: (folderId, fileName, buf) => {
        const safeBuf = normalizeUploadBuffer(buf);
        const transfers = safeBuf instanceof ArrayBuffer ? [safeBuf] : [];
        return invokeFrameRpc(state, "uploadArrayBuffer", { folderId: folderId, fileName: fileName, buffer: safeBuf }, transfers);
      },
      destroyFrame: () => teardownSdkFrame(state, onMsg)
    };
    return instance;
  };

  const attachApprovedIframeToSlot = (slot, state, instance) => {
    const cfg = state.cfg;
    if (state.isDestroyed || (activeSlotInstances && activeSlotInstances.get(slot) !== instance)) return;
    state.iframe.src = buildEmbedUrl(cfg);
    slot.innerHTML = "";
    slot.appendChild(state.iframe);
    state.isMounted = true;
    if (!state.isDestroyed && cfg.accessToken && !state.activeAccessToken) {
      instance.setAccessToken(cfg.accessToken, cfg.tokenExpiresInSec || 3600);
    } else if (!state.isDestroyed && state.activeAccessToken) {
      instance.setAccessToken(state.activeAccessToken, state.activeTokenTtlSec || 3600);
    }
  };

  const createInitialFrameState = (cfg, targetOrigin) => {
    const iframe = document.createElement("iframe");
    iframe.style.width = cfg.width || "100%";
    iframe.style.height = cfg.height || "640px";
    iframe.style.border = "0";
    return {
      cfg: cfg,
      iframe: iframe,
      targetOrigin: targetOrigin,
      seq: 0,
      pending: {},
      refreshTimer: null,
      isDestroyed: false,
      isMounted: false,
      activeAccessToken: "",
      activeTokenTtlSec: cfg.tokenExpiresInSec || 3600
    };
  };

  const createSdkFrame = (cfg) => {
    const baseSrc = String(cfg.src || window.location.origin);
    const targetOrigin = new URL(baseSrc, window.location.origin).origin;
    const slot = document.getElementById(cfg.frameId);
    if (!slot) throw new Error("DocSpace SDK container not found: " + cfg.frameId);
    if (activeSlotInstances && activeSlotInstances.has(slot)) {
      const prevInst = activeSlotInstances.get(slot);
      if (prevInst && typeof prevInst.destroyFrame === "function") prevInst.destroyFrame();
    }
    const state = createInitialFrameState(cfg, targetOrigin);
    const onMsg = createFrameMessageHandler(state);
    window.addEventListener("message", onMsg);
    const instance = buildSdkInstanceApi(state, onMsg);
    if (activeSlotInstances) activeSlotInstances.set(slot, instance);
    runOptionalCspPreflight(
      cfg,
      baseSrc,
      () => attachApprovedIframeToSlot(slot, state, instance),
      (cspError) => {
        if (activeSlotInstances && activeSlotInstances.get(slot) === instance) {
          activeSlotInstances.delete(slot);
        }
        instance.destroyFrame();
        if (typeof cfg.onError === "function") cfg.onError(cspError);
      }
    );
    return instance;
  };

  const withMode = (mode) => (cfg) => createSdkFrame(Object.assign({}, cfg, { mode: mode }));

  const globalTarget = typeof window !== "undefined" ? window : globalThis;
  globalTarget.DocSpace = globalTarget.DocSpace || {};
  globalTarget.DocSpace.SDK = {
    initFrame: (cfg) => createSdkFrame(cfg),
    initManager: withMode("manager"),
    initRoomSelector: withMode("room-selector"),
    initFileSelector: withMode("file-selector"),
    initPublicRoom: withMode("public-room"),
    initEditor: withMode("editor"),
    initViewer: withMode("viewer"),
    initUploader: withMode("uploader"),
    initForms: withMode("forms"),
    initPersonal: withMode("personal"),
    initSystem: withMode("system")
  };
}
