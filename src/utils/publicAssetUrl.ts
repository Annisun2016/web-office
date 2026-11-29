/**
 * 将位于 public/ 下的静态资源文件名解析为兼容任意部署子路径（如 GitHub Pages /web-office/）的请求 URL。
 * - Vite dev / Vitest 环境下 BASE_URL 为 "/"，返回 "/<name>"；
 * - 相对基准路径构建（base: "./"）下返回 "./<name>"；
 * - 固定子路径构建（如 base: "/web-office/"）下返回 "/web-office/<name>"。
 */
export function resolvePublicAssetUrl(assetFileName: string): string {
  const cleanName = assetFileName.replace(/^\/+/, "");
  const rawBase =
    typeof import.meta !== "undefined" &&
    import.meta.env &&
    typeof import.meta.env.BASE_URL === "string" &&
    import.meta.env.BASE_URL.length > 0
      ? import.meta.env.BASE_URL
      : "/";
  const normalizedBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  return `${normalizedBase}${cleanName}`;
}
