import { t } from "../i18n/core";
import type { ChunkUploadTaskView, FolderEntry } from "./types";
import { createActionSvgIcon, formatFolderDisplayTitle } from "./uiIcons";

export interface SdkUploaderPanelOptions {
  targetFolder?: FolderEntry;
  isWritable: boolean;
  allowDirectoryUpload: boolean;
  uploadTasks: readonly ChunkUploadTaskView[];
  onPickFiles: (folderId: string) => void;
  onPickDirectory: (folderId: string) => void;
  onDropTransfer: (folderId: string, dataTransfer: DataTransfer | null) => void;
}

export function renderSdkUploaderPanel(container: HTMLElement, options: SdkUploaderPanelOptions): void {
  container.innerHTML = "";
  const shell = Object.assign(document.createElement("div"), {
    className: "ds-ext-landing-shell ds-sdk-uploader-shell"
  });
  const card = Object.assign(document.createElement("div"), {
    className: "ds-panel-section ds-ext-landing-card ds-sdk-uploader-card"
  });
  card.style.cssText = "width:min(620px,94vw);display:flex;flex-direction:column;gap:16px;";

  const headWrap = buildUploaderHeader(options.targetFolder);
  card.appendChild(headWrap);

  if (!options.targetFolder || !options.isWritable) {
    const readonlyNotice = Object.assign(document.createElement("div"), {
      className: "ds-section-empty-box",
      textContent: t("docspace.actions.emptyReadOnlyDesc")
    });
    card.appendChild(readonlyNotice);
  } else {
    card.appendChild(buildUploaderDropzone(options.targetFolder.id, options));
  }

  if (options.uploadTasks.length > 0) {
    card.appendChild(buildUploaderTasksSection(options.uploadTasks));
  }
  shell.appendChild(card);
  container.appendChild(shell);
}

function buildUploaderHeader(targetFolder?: FolderEntry): HTMLElement {
  const head = document.createElement("div");
  head.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const titleEl = Object.assign(document.createElement("h2"), {
    className: "ds-stage-title",
    textContent: t("docspace.r9.sdkUploaderTitle")
  });
  const folderSuffix = targetFolder ? ` · ${formatFolderDisplayTitle(targetFolder)}` : "";
  const hintEl = Object.assign(document.createElement("p"), {
    className: "ds-acl-sub",
    textContent: `${t("docspace.r9.sdkUploaderHint")}${folderSuffix}`
  });
  hintEl.style.margin = "0";
  head.append(titleEl, hintEl);
  return head;
}

function buildUploaderDropzone(folderId: string, options: SdkUploaderPanelOptions): HTMLElement {
  const zone = Object.assign(document.createElement("div"), {
    className: "ds-sdk-uploader-dropzone"
  });
  zone.style.cssText =
    "border:2px dashed var(--ds-rule-strong);border-radius:10px;padding:28px 20px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center;background:var(--ds-surface-subtle);";
  const dropHint = Object.assign(document.createElement("div"), {
    className: "ds-acl-sub",
    textContent: t("docspace.actions.dropUploadHint")
  });
  const btnGroup = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const pickFilesBtn = makeUploaderBtn(t("docspace.actions.uploadFiles"), "ds-btn-primary", "upload", () => {
    options.onPickFiles(folderId);
  });
  pickFilesBtn.dataset.sdkUploaderAction = "pick-files";
  btnGroup.appendChild(pickFilesBtn);

  if (options.allowDirectoryUpload) {
    const pickDirBtn = makeUploaderBtn(t("docspace.admin.uploadFolderBtn"), "ds-btn-secondary", "folder", () => {
      options.onPickDirectory(folderId);
    });
    pickDirBtn.dataset.sdkUploaderAction = "pick-folder";
    btnGroup.appendChild(pickDirBtn);
  }
  bindDropzoneEvents(zone, folderId, options.onDropTransfer);
  zone.append(dropHint, btnGroup);
  return zone;
}

function bindDropzoneEvents(
  zone: HTMLElement,
  folderId: string,
  onDropTransfer: (folderId: string, dataTransfer: DataTransfer | null) => void
): void {
  zone.addEventListener("dragover", (ev: DragEvent) => {
    ev.preventDefault();
    zone.classList.add("is-dragover");
  });
  zone.addEventListener("dragleave", (ev: DragEvent) => {
    const related = ev.relatedTarget as Node | null;
    if (!related || !zone.contains(related)) {
      zone.classList.remove("is-dragover");
    }
  });
  zone.addEventListener("drop", (ev: DragEvent) => {
    ev.preventDefault();
    zone.classList.remove("is-dragover");
    onDropTransfer(folderId, ev.dataTransfer);
  });
}

function buildUploaderTasksSection(tasks: readonly ChunkUploadTaskView[]): HTMLElement {
  const listWrap = Object.assign(document.createElement("div"), {
    className: "ds-list-stack ds-sdk-uploader-tasks"
  });
  listWrap.style.cssText = "max-height:240px;overflow-y:auto;";
  for (const task of tasks) {
    listWrap.appendChild(buildSingleUploadTaskRow(task));
  }
  return listWrap;
}

function buildSingleUploadTaskRow(task: ChunkUploadTaskView): HTMLElement {
  const row = Object.assign(document.createElement("div"), {
    className: "ds-kv-row ds-sdk-upload-task-row"
  });
  row.dataset.uploadTaskId = task.id;
  const suffix = task.status === "failed"
    ? (task.errorMessage ? `${t("docspace.r11.uploadFailed")}: ${task.errorMessage}` : t("docspace.r11.uploadFailed"))
    : task.status === "cancelled"
      ? t("docspace.r7.uploadCancelled")
      : `${Math.round(task.progressPercent)}%`;
  const infoSpan = Object.assign(document.createElement("span"), {
    textContent: `${task.fileName} (${suffix})`
  });
  row.appendChild(infoSpan);

  const rightBox = Object.assign(document.createElement("div"), { className: "ds-toolbar-group" });
  const progEl = document.createElement("progress");
  progEl.max = 100;
  progEl.value = Math.max(0, Math.min(100, Math.round(task.progressPercent)));
  rightBox.appendChild(progEl);

  if (task.status === "uploading" && task.onCancel) {
    const cancelBtn = Object.assign(document.createElement("button"), {
      type: "button" as const,
      className: "ds-btn ds-btn-ghost ds-btn-xs",
      textContent: t("docspace.actions.cancel")
    });
    cancelBtn.dataset.uploadCancel = task.id;
    cancelBtn.addEventListener("click", () => task.onCancel?.());
    rightBox.appendChild(cancelBtn);
  }
  row.appendChild(rightBox);
  return row;
}

function makeUploaderBtn(
  label: string,
  variant: string,
  iconName: "upload" | "folder",
  onClick: () => void
): HTMLButtonElement {
  const btn = Object.assign(document.createElement("button"), {
    type: "button" as const,
    className: `ds-btn ${variant}`
  });
  btn.append(createActionSvgIcon(iconName, 15), document.createTextNode(label));
  btn.addEventListener("click", onClick);
  return btn;
}
