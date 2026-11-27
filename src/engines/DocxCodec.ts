import { exportWriterDocToDocxBytes } from "./docx/DocxBlockExporter";
import { importDocxBytesToWriterDoc } from "./docx/DocxBlockImporter";
import { evaluateSimpleXPath, updateXmlByXPath } from "./docx/DocxCustomXmlBindingEngine";
import {
  buildSignatureBannerHtml,
  computeSha1Base64,
  parseSignaturesFromArchive
} from "./docx/DocxDigitalSignatureEngine";
import "./docx/DocxThemeAndSymbolCodec";
import type {
  DocxCustomXmlPart,
  DocxDigitalSignatureSummary,
  DocxDocGridSetup,
  DocxDocumentProtection,
  DocxEmbeddingEntry,
  DocxExportOptions,
  DocxHeaderFooterData,
  DocxImportedDocument,
  DocxNotesSettings,
  DocxPageBordersSpec,
  DocxProtectionEditMode,
  DocxSectionSetup,
  DocxSignatureFileEntry,
  DocxSignatureReference,
  DocxWatermarkSpec
} from "./docx/DocxTypes";

export {
  exportWriterDocToDocxBytes,
  importDocxBytesToWriterDoc,
  evaluateSimpleXPath,
  updateXmlByXPath,
  computeSha1Base64,
  parseSignaturesFromArchive,
  buildSignatureBannerHtml
};
export type {
  DocxCustomXmlPart,
  DocxDigitalSignatureSummary,
  DocxDocGridSetup,
  DocxDocumentProtection,
  DocxEmbeddingEntry,
  DocxExportOptions,
  DocxHeaderFooterData,
  DocxImportedDocument,
  DocxNotesSettings,
  DocxPageBordersSpec,
  DocxProtectionEditMode,
  DocxSectionSetup,
  DocxSignatureFileEntry,
  DocxSignatureReference,
  DocxWatermarkSpec
};

export function exportHtmlToDocxBytes(htmlContent: string, options?: DocxExportOptions): Uint8Array {
  return exportWriterDocToDocxBytes(htmlContent, options);
}

export async function importDocxBytesToHtml(docxBytes: Uint8Array): Promise<string> {
  const imported = await importDocxBytesToWriterDoc(docxBytes);
  return imported.html;
}
