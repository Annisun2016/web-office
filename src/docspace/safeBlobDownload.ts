/**
 * 安全触发浏览器本地文件下载并延迟回收临时 blob: URL，
 * 避免紧接 anchor.click() 后立即同步 revokeObjectURL 导致大容量文件或 Safari/Firefox 异步接管下载失败。
 * 同时对定时器句柄调用 .unref?.() 以避免阻塞 Vitest / Node 进程退出。
 */

export const BLOB_DOWNLOAD_REVOKE_DELAY_MS = 30_000;

interface UnrefableTimerHandle {
  unref?: () => void;
}

export function scheduleSafeBlobUrlRevoke(
  blobUrl: string,
  delayMs = BLOB_DOWNLOAD_REVOKE_DELAY_MS
): void {
  if (!blobUrl || !blobUrl.startsWith("blob:")) return;
  const timerHandle = globalThis.setTimeout(() => {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(blobUrl);
    }
  }, delayMs) as unknown as UnrefableTimerHandle;
  if (timerHandle && typeof timerHandle.unref === "function") {
    timerHandle.unref();
  }
}

export function triggerSafeBlobDownload(
  blob: Blob,
  fileName: string,
  configureAnchor?: (anchor: HTMLAnchorElement) => void,
  revokeDelayMs = BLOB_DOWNLOAD_REVOKE_DELAY_MS
): string {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return "";
  }
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = fileName;
  configureAnchor?.(anchor);
  document.body?.appendChild(anchor);
  anchor.click();
  anchor.remove();
  scheduleSafeBlobUrlRevoke(blobUrl, revokeDelayMs);
  return blobUrl;
}
