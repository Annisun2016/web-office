import { t } from "../i18n/core";
import { bindAsyncModalSubmit, createStandardModalShell, runWithButtonBusy } from "./adminModals";
import { formatConnectionStatus } from "./adminTypesAndApi";
import { buildAiTaskAndWebSearchCard } from "./aiAgentAndThemeExt";
import type { DocSpaceApiClient } from "./apiClient";
import { openConfirmDangerModal } from "./fileDialogs";
import { notifyRequestError, showDocSpaceToast } from "./floatingProgress";
import { notifyPortalOrProfileUpdated } from "./workspaceApp";

export interface AiGatewaySettingsDto {
  isEnabled: boolean;
  providerName: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMask: string;
  chatModel: string;
  visionModel: string;
  imageModel: string;
  audioModel: string;
}

export interface McpServerDto {
  id: string;
  name: string;
  transport: "streamable_http" | "sse";
  serverUrl: string;
  hasAuthHeader: boolean;
  description: string;
  isEnabled: boolean;
  tools: Array<{ name: string; description: string }>;
  lastStatus: string;
}

export async function renderAiAndMcpSettingsSection(
  container: HTMLElement,
  api: DocSpaceApiClient
): Promise<void> {
  const hostWrap = document.createElement("div");
  hostWrap.className = "ds-admin-stack";
  container.appendChild(hostWrap);
  await fillAiAndMcpHost(hostWrap, api);
}

export function openQuickAiGatewayModal(api: DocSpaceApiClient): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.aiMcp.gatewayTitle"), { widthPx: 540 });
  const body = document.createElement("div");
  body.className = "ds-modal-form-stack";
  const reload = (): void => {
    body.innerHTML = "";
    void api.request<AiGatewaySettingsDto>("GET", "/api/v1/ai/settings").then((cfg) => {
      body.appendChild(buildAiGatewayFormBody(api, cfg, reload));
    }).catch(notifyRequestError);
  };
  reload();
  const bar = document.createElement("div");
  bar.className = "ds-modal-actions";
  bar.appendChild(makeBtn(t("docspace.actions.confirm"), "ds-btn-ghost", () => backdrop.remove()));
  modal.append(body, bar);
}

async function fillAiAndMcpHost(hostWrap: HTMLElement, api: DocSpaceApiClient): Promise<void> {
  hostWrap.innerHTML = "";
  const refresh = (): void => {
    void fillAiAndMcpHost(hostWrap, api);
  };
  const [aiCfg, rawMcpList] = await Promise.all([
    api.request<AiGatewaySettingsDto>("GET", "/api/v1/ai/settings").catch(() => null),
    api.request<McpServerDto[]>("GET", "/api/v1/mcp/servers").catch(() => [] as McpServerDto[])
  ]);
  const mcpList = Array.isArray(rawMcpList) ? rawMcpList : [];
  if (aiCfg) {
    hostWrap.appendChild(buildAiGatewayConfigCard(api, aiCfg, refresh));
  }
  hostWrap.appendChild(await buildAiTaskAndWebSearchCard(api));
  hostWrap.appendChild(buildMcpServersCard(api, mcpList, refresh));
}

function buildAiGatewayConfigCard(
  api: DocSpaceApiClient,
  cfg: AiGatewaySettingsDto,
  onMutated: () => void
): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const h3 = Object.assign(document.createElement("h3"), { textContent: t("docspace.aiMcp.gatewayTitle") });
  sec.append(h3, buildAiGatewayFormBody(api, cfg, onMutated));
  return sec;
}

function buildAiGatewayFormBody(
  api: DocSpaceApiClient,
  cfg: AiGatewaySettingsDto,
  onMutated: () => void
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ds-modal-form-stack";
  const enableRow = makeCheckField(t("docspace.aiMcp.enableAiLabel"), cfg.isEnabled);
  const providerIn = makeTextField(t("docspace.aiMcp.providerLabel"), cfg.providerName);
  const baseUrlIn = makeTextField(t("docspace.aiMcp.baseUrlLabel"), cfg.baseUrl);
  const keyPlaceholder = cfg.hasApiKey ? `${t("docspace.aiMcp.keyConfiguredHint")} (${cfg.apiKeyMask})` : "sk-xxxx";
  const apiKeyIn = makeTextField(t("docspace.aiMcp.apiKeyLabel"), "", "password", keyPlaceholder);
  const chatIn = makeTextField(t("docspace.aiMcp.chatModelLabel"), cfg.chatModel);
  const visionIn = makeTextField(t("docspace.aiMcp.visionModelLabel"), cfg.visionModel);
  const imageIn = makeTextField(t("docspace.aiMcp.imageModelLabel"), cfg.imageModel);
  const audioIn = makeTextField(t("docspace.aiMcp.audioModelLabel"), cfg.audioModel);
  const statusEl = Object.assign(document.createElement("div"), { className: "ds-acl-sub" });
  const bar = buildAiGatewayActionsBar(api, statusEl, () => ({
    isEnabled: enableRow.input.checked,
    providerName: providerIn.input.value.trim(),
    baseUrl: baseUrlIn.input.value.trim(),
    apiKey: apiKeyIn.input.value.trim(),
    chatModel: chatIn.input.value.trim(),
    visionModel: visionIn.input.value.trim(),
    imageModel: imageIn.input.value.trim(),
    audioModel: audioIn.input.value.trim()
  }), onMutated);
  const fieldsGrid = Object.assign(document.createElement("div"), { className: "ds-form-grid-2" });
  fieldsGrid.append(providerIn.wrap, baseUrlIn.wrap, apiKeyIn.wrap, chatIn.wrap, visionIn.wrap, imageIn.wrap, audioIn.wrap);
  wrap.append(enableRow.wrap, fieldsGrid, bar, statusEl);
  return wrap;
}

function buildAiGatewayActionsBar(
  api: DocSpaceApiClient,
  statusEl: HTMLElement,
  readPayload: () => Record<string, unknown>,
  onMutated: () => void
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "ds-toolbar-group";
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => {
    statusEl.textContent = "";
    runWithButtonBusy(saveBtn, async () => {
      await api.request("PATCH", "/api/v1/ai/settings", readPayload());
      showDocSpaceToast(t("docspace.admin.settingsSavedToast"), false);
      notifyPortalOrProfileUpdated();
      onMutated();
    }, (err: unknown) => {
      statusEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    });
  });
  const testBtn = makeBtn(t("docspace.aiMcp.testConnBtn"), "ds-btn-secondary", () => {
    statusEl.textContent = t("docspace.aiMcp.testingHint");
    runWithButtonBusy(testBtn, async () => {
      const res = await api.request<{ ok: boolean; detail: string }>("POST", "/api/v1/ai/test");
      statusEl.textContent = `${t("docspace.aiMcp.testSuccessPrefix")}: ${res.detail}`;
    }, (err: unknown) => {
      statusEl.textContent = err instanceof Error ? err.message : t("docspace.admin.operationFailed");
    });
  });
  bar.append(saveBtn, testBtn);
  return bar;
}

function buildMcpServersCard(
  api: DocSpaceApiClient,
  servers: readonly McpServerDto[],
  onMutated: () => void
): HTMLElement {
  const sec = document.createElement("section");
  sec.className = "ds-panel-section";
  const head = document.createElement("div");
  head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;";
  const titleWrap = document.createElement("div");
  const h3 = Object.assign(document.createElement("h3"), {
    textContent: `${t("docspace.aiMcp.mcpTitle")} (${servers.length})`
  });
  h3.style.margin = "0";
  const desc = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: t("docspace.aiMcp.mcpDesc")
  });
  desc.style.margin = "4px 0 0";
  titleWrap.append(h3, desc);

  const actions = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  actions.append(
    makeBtn(t("docspace.aiMcp.addMcpBtn"), "ds-btn-primary", () => openAddMcpServerModal(api, onMutated)),
    makeBtn(t("docspace.aiMcp.importMcpJsonBtn"), "ds-btn-secondary", () => openBatchImportMcpModal(api, onMutated))
  );
  head.append(titleWrap, actions);
  sec.appendChild(head);

  if (servers.length === 0) {
    sec.appendChild(Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.aiMcp.mcpEmptyListHint")
    }));
    return sec;
  }
  for (const srv of servers) {
    sec.appendChild(buildMcpServerRow(api, srv, onMutated));
  }
  return sec;
}

export function validateMcpServerDraft(rawName: string, rawUrl: string): string {
  const cleanName = rawName.trim();
  const cleanUrl = rawUrl.trim();
  if (!cleanName || !cleanUrl) {
    return t("docspace.r9.requiredFieldError");
  }
  try {
    const parsed = new URL(cleanUrl);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return t("docspace.r11.invalidHttpUrlError");
    }
  } catch (urlErr: unknown) {
    return urlErr instanceof Error ? t("docspace.r11.invalidHttpUrlError") : t("docspace.r11.invalidHttpUrlError");
  }
  return "";
}

function openAddMcpServerModal(api: DocSpaceApiClient, onMutated: () => void): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.aiMcp.addMcpBtn"), { widthPx: 520 });
  const nameIn = makeTextField(t("docspace.aiMcp.mcpNameLabel"), "", "text", "feishu-mcp");
  const transportField = buildMcpTransportField();
  const urlIn = makeTextField(t("docspace.aiMcp.mcpUrlLabel"), "", "text", "https://mcp.example.com/mcp");
  const authIn = makeTextField(t("docspace.aiMcp.mcpAuthLabel"), "", "password", "Bearer token");
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const bar = document.createElement("div");
  bar.className = "ds-modal-actions";
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => {
    if (backdrop.dataset.modalBusy !== "1") backdrop.remove();
  });
  const saveBtn = makeBtn(t("docspace.actions.save"), "ds-btn-primary", () => undefined);
  bar.append(cancelBtn, saveBtn);
  modal.append(nameIn.wrap, transportField.wrap, urlIn.wrap, authIn.wrap, errEl, bar);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: saveBtn,
    errEl,
    onSubmit: async () => {
      const validationErr = validateMcpServerDraft(nameIn.input.value, urlIn.input.value);
      if (validationErr) {
        errEl.textContent = validationErr;
        return false;
      }
      await api.request("POST", "/api/v1/mcp/servers", {
        name: nameIn.input.value.trim(),
        transport: transportField.select.value,
        serverUrl: urlIn.input.value.trim(),
        authHeader: authIn.input.value.trim(),
        isEnabled: true
      });
      onMutated();
      return true;
    }
  });
}

function openBatchImportMcpModal(api: DocSpaceApiClient, onMutated: () => void): void {
  const { backdrop, modal } = createStandardModalShell(t("docspace.aiMcp.importMcpJsonBtn"), { widthPx: 540 });
  const area = document.createElement("textarea");
  area.className = "ds-textarea";
  area.rows = 8;
  area.placeholder = '{"mcpServers":{"docs":{"url":"https://mcp.example.com/mcp","transport":"streamable_http"}}}';
  const errEl = Object.assign(document.createElement("div"), { className: "ds-auth-error" });
  const bar = document.createElement("div");
  bar.className = "ds-modal-actions";
  const cancelBtn = makeBtn(t("docspace.actions.cancel"), "ds-btn-ghost", () => backdrop.remove());
  const confirmBtn = makeBtn(t("docspace.actions.confirm"), "ds-btn-primary", () => undefined);
  bar.append(cancelBtn, confirmBtn);
  modal.append(area, errEl, bar);

  bindAsyncModalSubmit({
    modal,
    backdrop,
    submitBtn: confirmBtn,
    errEl,
    onSubmit: () => executeBatchImportMcpJson(api, area.value, errEl, onMutated)
  });
}

async function executeBatchImportMcpJson(
  api: DocSpaceApiClient,
  rawJson: string,
  errEl: HTMLElement,
  onDone: () => void
): Promise<boolean> {
  errEl.textContent = "";
  let parsed: { mcpServers?: Record<string, { url?: string; transport?: string; headers?: Record<string, string> }> };
  try {
    parsed = JSON.parse(rawJson) as { mcpServers?: Record<string, { url?: string; transport?: string; headers?: Record<string, string> }> };
  } catch (parseErr: unknown) {
    errEl.textContent = parseErr instanceof Error ? t("docspace.aiMcp.importMcpInvalidJson") : t("docspace.aiMcp.importMcpInvalidJson");
    return false;
  }
  const entries = Object.entries(parsed.mcpServers ?? {});
  if (entries.length === 0) {
    errEl.textContent = t("docspace.aiMcp.importMcpInvalidJson");
    return false;
  }
  let validCount = 0;
  for (const [name, cfg] of entries) {
    const validationErr = validateMcpServerDraft(name, cfg?.url ?? "");
    if (validationErr) {
      errEl.textContent = validationErr;
      return false;
    }
    validCount += 1;
    await api.request("POST", "/api/v1/mcp/servers", {
      name: name.trim(),
      transport: cfg.transport === "sse" ? "sse" : "streamable_http",
      serverUrl: (cfg.url ?? "").trim(),
      authHeader: cfg.headers?.Authorization ?? "",
      isEnabled: true
    });
  }
  if (validCount === 0) {
    errEl.textContent = t("docspace.aiMcp.importMcpInvalidJson");
    return false;
  }
  onDone();
  return true;
}

function buildMcpTransportField(): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = Object.assign(document.createElement("label"), { className: "ds-field" });
  const span = Object.assign(document.createElement("span"), { textContent: t("docspace.aiMcp.mcpTransportLabel") });
  const transportSel = document.createElement("select");
  transportSel.className = "ds-select";
  for (const tr of ["streamable_http", "sse"] as const) {
    const opt = document.createElement("option");
    opt.value = tr;
    opt.textContent = tr === "streamable_http" ? "Streamable HTTP" : "SSE";
    transportSel.appendChild(opt);
  }
  wrap.append(span, transportSel);
  return { wrap, select: transportSel };
}

function buildMcpServerRow(api: DocSpaceApiClient, srv: McpServerDto, onMutated: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "ds-kv-row";
  const info = document.createElement("div");
  const title = Object.assign(document.createElement("strong"), {
    textContent: `${srv.name} (${srv.transport === "sse" ? "SSE" : "Streamable HTTP"})`
  });
  const sub = document.createElement("div");
  sub.className = "ds-acl-sub";
  const statusTag = srv.isEnabled ? t("docspace.admin.statusEnabled") : t("docspace.admin.statusDisabled");
  const connLabel = formatConnectionStatus(srv.lastStatus);
  const toolsCount = Array.isArray(srv.tools) ? srv.tools.length : 0;
  sub.textContent = `${statusTag} · ${srv.serverUrl} · ${connLabel} · ${t("docspace.aiMcp.mcpToolsCountFmt", { count: toolsCount })}`;
  info.append(title, sub);

  const actions = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const probeBtn = makeBtn(t("docspace.aiMcp.probeToolsBtn"), "ds-btn-secondary", () => {
    runWithButtonBusy(probeBtn, async () => {
      await api.request("POST", `/api/v1/mcp/servers/${encodeURIComponent(srv.id)}/probe`);
      onMutated();
    });
  });
  const toggleBtn = makeBtn(srv.isEnabled ? t("docspace.devtools.disableBtn") : t("docspace.devtools.enableBtn"), "ds-btn-ghost", () => {
    runWithButtonBusy(toggleBtn, async () => {
      await api.request("PATCH", `/api/v1/mcp/servers/${encodeURIComponent(srv.id)}`, { isEnabled: !srv.isEnabled });
      onMutated();
    }, notifyRequestError);
  });
  actions.append(
    probeBtn,
    toggleBtn,
    makeBtn(t("docspace.actions.deleteItem"), "ds-btn-danger", () => {
      openConfirmDangerModal(t("docspace.actions.deleteItem"), t("docspace.actions.purgeConfirmDesc", { name: srv.name }), t("docspace.actions.deleteItem"), async () => {
        await api.request("DELETE", `/api/v1/mcp/servers/${encodeURIComponent(srv.id)}`);
        onMutated();
      });
    })
  );
  row.append(info, actions);
  return row;
}

function makeTextField(
  labelText: string,
  value: string,
  type = "text",
  placeholder = ""
): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-field";
  const span = document.createElement("span");
  span.textContent = labelText;
  const input = document.createElement("input");
  input.type = type;
  input.className = "ds-input";
  input.value = value;
  input.placeholder = placeholder;
  wrap.append(span, input);
  return { wrap, input };
}

function makeCheckField(labelText: string, checked: boolean): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = document.createElement("label");
  wrap.className = "ds-checkbox-row";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  const span = document.createElement("span");
  span.textContent = labelText;
  wrap.append(input, span);
  return { wrap, input };
}

function makeBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `ds-btn ${variant}`;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}
