/**
 * 二进制文档导入/导出、VBA/ActiveX 提取与加密 PDF 解锁的按需懒加载桥接模块。
 * 通过动态 import() 将低频重型编解码器从首屏主包拆离。
 */

export async function inspectZipVbaAndActiveXAssetsLazy(
  zipBytes: Uint8Array,
  onPreloadMacroScript: (code: string) => void
): Promise<{ vbaCount: number; activeXHtml: string }> {
  try {
    const [{ decodeZipArchive }, { extractVbaModulesFromProjectBin }, { parseActiveXControlXml, renderInteractiveActiveXControlHtml }] =
      await Promise.all([
        import("./ZipArchiveCodec"),
        import("./OfficeMacroRuntimeAndVbaCodec"),
        import("./Win32ComActiveXSandboxEngine")
      ]);
    const entries = await decodeZipArchive(zipBytes);
    let vbaCount = 0;
    const activeXParts: string[] = [];
    for (const [entryPath, entryBytes] of entries.entries()) {
      const lowerPath = entryPath.toLowerCase();
      if (lowerPath.endsWith("vbaproject.bin")) {
        const mods = extractVbaModulesFromProjectBin(entryBytes);
        vbaCount += mods.length;
        const mergedCode = mods.map((m) => `' --- Module: ${m.name} ---\n${m.sourceCode}`).join("\n\n");
        if (mergedCode) onPreloadMacroScript(mergedCode);
      } else if (lowerPath.includes("activex/activex") && lowerPath.endsWith(".xml")) {
        const spec = parseActiveXControlXml(new TextDecoder("utf-8").decode(entryBytes), entryPath);
        activeXParts.push(renderInteractiveActiveXControlHtml(spec));
      }
    }
    return { vbaCount, activeXHtml: activeXParts.join("") };
  } catch (zipErr) {
    console.warn("解析文档内置宏或 ActiveX 资源失败，已跳过:", zipErr);
    return { vbaCount: 0, activeXHtml: "" };
  }
}

export async function decryptPdfBytesByPasswordLazy(
  pdfBytes: Uint8Array,
  algorithm: string,
  password: string
): Promise<Uint8Array> {
  const {
    decryptPdfObjectStream,
    derivePdfR5R6FileEncryptionKey,
    derivePdfStandardEncryptionKey
  } = await import("./PdfFrontierSecurityColorOcrEngine");
  const fileKey = algorithm === "AES-256"
    ? await derivePdfR5R6FileEncryptionKey(password, new Uint8Array(48), new Uint8Array(32), true)
    : derivePdfStandardEncryptionKey(password, new Uint8Array(32), -4, new Uint8Array(16), 16, 4);
  const isAes = algorithm.startsWith("AES") && pdfBytes.length >= 32;
  return decryptPdfObjectStream(fileKey, 1, 0, pdfBytes, isAes);
}

export async function buildLegacyDocFromHtmlLazy(writerHtml: string): Promise<Uint8Array> {
  const { buildLegacyDocBytes } = await import("./LegacyOfficeBinaryCodecs");
  const plainLines = writerHtml
    .replace(/<\/(?:p|div|h[1-6]|li|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return buildLegacyDocBytes(plainLines.length > 0 ? plainLines : [""]);
}

export async function buildLegacyXlsFromCellsLazy(
  sheetName: string,
  cells: Readonly<Record<string, string>>
): Promise<Uint8Array> {
  const { buildLegacyXlsBiff8Bytes } = await import("./LegacyOfficeBinaryCodecs");
  return buildLegacyXlsBiff8Bytes(sheetName || "Sheet1", cells);
}

export async function buildLegacyXlsFromSheetsLazy(
  sheets: ReadonlyArray<{
    readonly sheetName: string;
    readonly cells: Readonly<Record<string, string>>;
    readonly merges?: Readonly<Record<string, { readonly rowSpan: number; readonly colSpan: number }>>;
    readonly colWidths?: Readonly<Record<number, number>>;
  }>
): Promise<Uint8Array> {
  const { buildLegacyXlsMultiSheetBiff8Bytes } = await import("./LegacyOfficeBinaryCodecs");
  return buildLegacyXlsMultiSheetBiff8Bytes(sheets);
}

export async function buildLegacyPptFromSlidesLazy(
  slides: ReadonlyArray<{ readonly headline: string; readonly subtitle: string; readonly bullets: readonly string[]; readonly speakerNotes: string }>
): Promise<Uint8Array> {
  const { buildLegacyPptBytes } = await import("./LegacyOfficeBinaryCodecs");
  return buildLegacyPptBytes(
    slides.map((sl) => ({
      texts: [sl.headline, sl.subtitle, ...sl.bullets].filter((t) => t.trim().length > 0),
      notes: sl.speakerNotes || undefined
    }))
  );
}
