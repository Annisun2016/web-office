/**
 * 文档瘦身（OOXML 内嵌媒体压缩重打包）与批量文档处理任务引擎。
 */
import { decodeZipArchive, encodeZipStoreArchive, type ZipFileEntryInput } from "./ZipArchiveCodec";

export interface DocumentSlimResult {
  readonly originalBytes: number;
  readonly slimmedBytes: number;
  readonly savedBytes: number;
  readonly compressedMediaCount: number;
  readonly outputBytes: Uint8Array;
}

export type MediaCompressorFn = (
  entryPath: string,
  rawBytes: Uint8Array
) => Promise<Uint8Array> | Uint8Array;

function isCompressibleMediaPath(path: string): boolean {
  return /(?:^|\/)media\/.+\.(?:png|jpe?g|webp|bmp)$/i.test(path);
}

/** E4-01: 扫描并压缩 OOXML (.docx/.xlsx/.pptx) 包内嵌图片，返回瘦身后的归档与体积统计。 */
export async function slimOfficeZipDocumentImages(
  zipBytes: Uint8Array,
  compressor?: MediaCompressorFn
): Promise<DocumentSlimResult> {
  const entries = await decodeZipArchive(zipBytes);
  const nextEntries: ZipFileEntryInput[] = [];
  let compressedMediaCount = 0;

  for (const [path, data] of entries.entries()) {
    let finalData = data;
    if (isCompressibleMediaPath(path) && compressor) {
      try {
        const candidate = await compressor(path, data);
        if (candidate.length > 0 && candidate.length < data.length) {
          finalData = candidate;
          compressedMediaCount += 1;
        }
      } catch (err) {
        console.warn(`跳过无法压缩的媒体文件 (${path}):`, err);
      }
    }
    nextEntries.push({ fileName: path, content: finalData });
  }
  const outputBytes = encodeZipStoreArchive(nextEntries);
  return {
    originalBytes: zipBytes.length,
    slimmedBytes: outputBytes.length,
    savedBytes: Math.max(0, zipBytes.length - outputBytes.length),
    compressedMediaCount,
    outputBytes
  };
}

export interface BatchDocumentJobInput {
  readonly id: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

export interface BatchDocumentJobItemResult {
  readonly id: string;
  readonly fileName: string;
  readonly ok: boolean;
  readonly outputBytes?: Uint8Array;
  readonly errorMessage?: string;
}

/** E4-01: 批量文档处理调度器（支持批量转 PDF、批量加水印、批量合并与单文件错误隔离）。 */
export async function runBatchDocumentJobs(
  inputs: readonly BatchDocumentJobInput[],
  processor: (item: BatchDocumentJobInput) => Promise<Uint8Array> | Uint8Array,
  onProgress?: (completed: number, total: number) => void
): Promise<BatchDocumentJobItemResult[]> {
  const results: BatchDocumentJobItemResult[] = [];
  const total = inputs.length;
  for (let i = 0; i < total; i += 1) {
    const item = inputs[i]!;
    try {
      const outputBytes = await processor(item);
      results.push({ id: item.id, fileName: item.fileName, ok: true, outputBytes });
    } catch (err) {
      results.push({
        id: item.id,
        fileName: item.fileName,
        ok: false,
        errorMessage: err instanceof Error ? err.message : String(err)
      });
    }
    onProgress?.(i + 1, total);
  }
  return results;
}
