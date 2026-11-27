import { detectForbiddenMacroSyntax, MAX_MACRO_OPS } from "./MacroDrawer";
import { isCfbfSignature, parseCfbfArchive } from "./Ole2CfbfCodec";

export type MacroSecurityLevel = "disable_all" | "prompt_untrusted" | "trust_signed";

export interface MacroSecurityDecision {
  readonly allowed: boolean;
  readonly requiresPrompt: boolean;
  readonly reason: string;
}

export interface EtJsMacroSheetData {
  readonly name: string;
  readonly cells: Record<string, string>;
}

export interface EtJsMacroRunResult {
  readonly success: boolean;
  readonly logs: readonly string[];
  readonly error?: string;
  readonly sheets: readonly EtJsMacroSheetData[];
  readonly changesCount: number;
}

export interface WppJsMacroSlideData {
  readonly title: string;
  readonly shapes: Array<{ name: string; text: string }>;
}

export interface WppJsMacroRunResult {
  readonly success: boolean;
  readonly logs: readonly string[];
  readonly error?: string;
  readonly slides: readonly WppJsMacroSlideData[];
  readonly changesCount: number;
}

export interface VbaExtractedModule {
  readonly name: string;
  readonly streamPath: string;
  readonly sourceCode: string;
}

export interface OleEmbeddedPackageInfo {
  readonly isCfbf: boolean;
  readonly detectedType: "word" | "excel" | "powerpoint" | "ole10native" | "package" | "unknown";
  readonly streamNames: readonly string[];
  readonly nativeFileName?: string;
  readonly payloadByteLength: number;
}

/** M-03: 宏安全三级策略门禁（对齐办公宏安全设置）。 */
export function evaluateMacroSecurityPolicy(
  level: MacroSecurityLevel,
  isDigitallySigned: boolean,
  isUserConfirmed: boolean
): MacroSecurityDecision {
  if (level === "disable_all") {
    return { allowed: false, requiresPrompt: false, reason: "当前安全策略已禁用全部宏执行" };
  }
  if (level === "trust_signed" && isDigitallySigned) {
    return { allowed: true, requiresPrompt: false, reason: "已通过受信任数字签名放行" };
  }
  if (isUserConfirmed) {
    return { allowed: true, requiresPrompt: false, reason: "用户已显式确认放行本次宏执行" };
  }
  return { allowed: false, requiresPrompt: true, reason: "未签名宏需经用户显式确认后方可在沙箱中执行" };
}

function indexToColLetters(colIndex: number): string {
  let num = Math.max(1, colIndex);
  let out = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    num = Math.floor((num - 1) / 26);
  }
  return out;
}

function createEtSheetProxy(
  sheet: EtJsMacroSheetData,
  bumpOp: () => void,
  onMutate: () => void
) {
  return {
    Name: sheet.name,
    Range: (coord: string) => {
      const key = coord.trim().toUpperCase();
      return {
        get Value2(): string { bumpOp(); return sheet.cells[key] ?? ""; },
        set Value2(val: string | number) { bumpOp(); sheet.cells[key] = String(val); onMutate(); },
        get Value(): string { bumpOp(); return sheet.cells[key] ?? ""; },
        set Value(val: string | number) { bumpOp(); sheet.cells[key] = String(val); onMutate(); }
      };
    },
    Cells: (row: number, col: number) => {
      const key = `${indexToColLetters(col)}${Math.max(1, Math.trunc(row))}`;
      return {
        get Value2(): string { bumpOp(); return sheet.cells[key] ?? ""; },
        set Value2(val: string | number) { bumpOp(); sheet.cells[key] = String(val); onMutate(); }
      };
    }
  };
}

/** M-01: ET 电子表格 JS 宏安全沙箱运行时（对齐 jsetapi.framework 对象模型）。 */
export function runEtJsMacroInSandbox(
  code: string,
  initialSheets: readonly EtJsMacroSheetData[],
  activeSheetIndex = 0
): EtJsMacroRunResult {
  const sheets: EtJsMacroSheetData[] = initialSheets.map((sh) => ({ name: sh.name, cells: { ...sh.cells } }));
  const logs: string[] = [];
  const forbidden = detectForbiddenMacroSyntax(code);
  if (forbidden) return { success: false, logs, error: `宏安全拦截：禁止使用 ${forbidden}`, sheets, changesCount: 0 };
  let ops = 0;
  let changesCount = 0;
  const bumpOp = (): void => {
    ops += 1;
    if (ops > MAX_MACRO_OPS) throw new Error(`宏执行超过最大操作步数上限 (${MAX_MACRO_OPS})`);
  };
  const onMutate = (): void => { changesCount += 1; };
  const activeSheet = createEtSheetProxy(sheets[Math.max(0, Math.min(activeSheetIndex, sheets.length - 1))] ?? { name: "Sheet1", cells: {} }, bumpOp, onMutate);
  const app = {
    ActiveSheet: activeSheet,
    ActiveWorkbook: {
      ActiveSheet: activeSheet,
      Worksheets: (idxOrName: number | string) => {
        const found = typeof idxOrName === "number" ? sheets[idxOrName - 1] : sheets.find((s) => s.name === idxOrName);
        return createEtSheetProxy(found ?? sheets[0], bumpOp, onMutate);
      }
    }
  };
  try {
    const fn = new Function("Application", "console", `"use strict";\n${code}`);
    fn(app, { log: (...args: unknown[]) => logs.push(args.map(String).join(" ")) });
    return { success: true, logs, sheets, changesCount };
  } catch (err: unknown) {
    return { success: false, logs, error: err instanceof Error ? err.message : String(err), sheets, changesCount };
  }
}

function createWppSlideProxy(slide: WppJsMacroSlideData, onMutate: () => void) {
  return {
    Shapes: {
      get Count(): number { return slide.shapes.length; },
      Item: (sIdx: number) => {
        const sp = slide.shapes[sIdx - 1];
        if (!sp) throw new Error(`形状索引越界: ${sIdx}`);
        return {
          Name: sp.name,
          TextFrame: {
            TextRange: {
              get Text(): string { return sp.text; },
              set Text(val: string) { sp.text = String(val); onMutate(); }
            }
          }
        };
      }
    }
  };
}

/** M-01: WPP 演示文稿 JS 宏安全沙箱运行时（对齐 jswppapi.framework 对象模型）。 */
export function runWppJsMacroInSandbox(
  code: string,
  initialSlides: readonly WppJsMacroSlideData[]
): WppJsMacroRunResult {
  const slides: WppJsMacroSlideData[] = initialSlides.map((sl) => ({
    title: sl.title,
    shapes: sl.shapes.map((sp) => ({ ...sp }))
  }));
  const logs: string[] = [];
  const forbidden = detectForbiddenMacroSyntax(code);
  if (forbidden) return { success: false, logs, error: `宏安全拦截：禁止使用 ${forbidden}`, slides, changesCount: 0 };
  let changesCount = 0;
  const app = {
    ActivePresentation: {
      Slides: {
        get Count(): number { return slides.length; },
        Item: (idx: number) => {
          const sl = slides[idx - 1];
          if (!sl) throw new Error(`幻灯片索引越界: ${idx}`);
          return createWppSlideProxy(sl, () => { changesCount += 1; });
        }
      }
    }
  };
  try {
    const fn = new Function("Application", "console", `"use strict";\n${code}`);
    fn(app, { log: (...args: unknown[]) => logs.push(args.map(String).join(" ")) });
    return { success: true, logs, slides, changesCount };
  } catch (err: unknown) {
    return { success: false, logs, error: err instanceof Error ? err.message : String(err), slides, changesCount };
  }
}

/** M-02: MS-OVBA 标准 LZNT1 压缩容器解压（vbaProject.bin 模块源码解压）。 */
export function decompressVbaContainer(compressed: Uint8Array, startOffset = 0): Uint8Array {
  if (startOffset >= compressed.length || compressed[startOffset] !== 0x01) {
    return compressed.subarray(startOffset);
  }
  const out: number[] = [];
  let pos = startOffset + 1;
  while (pos + 2 <= compressed.length) {
    const header = compressed[pos] | (compressed[pos + 1] << 8);
    pos += 2;
    const chunkSize = (header & 0x0fff) + 1;
    const isCompressed = (header & 0x8000) !== 0;
    const chunkEnd = Math.min(compressed.length, pos + chunkSize);
    if (!isCompressed) {
      for (let i = pos; i < chunkEnd; i += 1) out.push(compressed[i]);
      pos = chunkEnd;
      continue;
    }
    const chunkOutStart = out.length;
    while (pos < chunkEnd) {
      const flagByte = compressed[pos++];
      for (let bit = 0; bit < 8 && pos < chunkEnd; bit += 1) {
        if ((flagByte & (1 << bit)) === 0) {
          out.push(compressed[pos++]);
          continue;
        }
        if (pos + 2 > chunkEnd) break;
        const token = compressed[pos] | (compressed[pos + 1] << 8);
        pos += 2;
        const decompDelta = Math.max(1, out.length - chunkOutStart);
        let bitCount = 4;
        while ((1 << bitCount) < decompDelta && bitCount < 12) bitCount += 1;
        const lenMask = 0xffff >>> bitCount;
        const length = (token & lenMask) + 3;
        const offset = (token >>> (16 - bitCount)) + 1;
        for (let k = 0; k < length; k += 1) {
          out.push(out[out.length - offset] ?? 0);
        }
      }
    }
  }
  return Uint8Array.from(out);
}

/** M-02: 从 vbaProject.bin 中提取所有 VBA 模块源码（只读审计视图）。 */
export function extractVbaModulesFromProjectBin(vbaProjectBin: Uint8Array): VbaExtractedModule[] {
  if (!isCfbfSignature(vbaProjectBin)) return [];
  const archive = parseCfbfArchive(vbaProjectBin);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const modules: VbaExtractedModule[] = [];
  for (const [streamPath, data] of archive.streams.entries()) {
    const lower = streamPath.toLowerCase();
    if (lower === "project" || lower === "projectwm" || lower.endsWith("/dir") || lower.includes("_vba_project")) {
      continue;
    }
    const sigIdx = data.indexOf(0x01);
    const decodedBytes = sigIdx >= 0 ? decompressVbaContainer(data, sigIdx) : data;
    const text = decoder.decode(decodedBytes).replace(/\0/g, "").trim();
    if (/Attribute\s+VB_Name|Sub\s+\w+|Function\s+\w+/i.test(text)) {
      const nameMatch = text.match(/Attribute\s+VB_Name\s*=\s*"([^"]+)"/i);
      modules.push({
        name: nameMatch ? nameMatch[1] : streamPath.split("/").pop() ?? streamPath,
        streamPath,
        sourceCode: text
      });
    }
  }
  return modules;
}

function convertVbaExprCondition(rawCond: string): string {
  return rawCond
    .replace(/\bAnd\b/gi, "&&")
    .replace(/\bOr\b/gi, "||")
    .replace(/\bNot\b/gi, "!")
    .replace(/<>/g, "!==")
    .replace(/(?<![<>!=])=(?!=)/g, "===");
}

function transpileSingleVbaStatement(line: string): string | null {
  const dimMatch = line.match(/^Dim\s+([A-Za-z_]\w*)(?:\s+As\s+[A-Za-z_]\w*)?$/i);
  if (dimMatch) return `let ${dimMatch[1]} = 0;`;
  const forMatch = line.match(/^For\s+([A-Za-z_]\w*)\s*=\s*(.+?)\s+To\s+(.+?)(?:\s+Step\s+(.+))?$/i);
  if (forMatch) {
    const step = forMatch[4]?.trim() || "1";
    return `for (let ${forMatch[1]} = ${forMatch[2].trim()}; ${forMatch[1]} <= ${forMatch[3].trim()}; ${forMatch[1]} += ${step}) {`;
  }
  if (/^Next(?:\s+[A-Za-z_]\w*)?$/i.test(line)) return "}";
  const ifMatch = line.match(/^If\s+(.+?)\s+Then$/i);
  if (ifMatch) return `if (${convertVbaExprCondition(ifMatch[1])}) {`;
  if (/^Else$/i.test(line)) return "} else {";
  if (/^End\s+If$/i.test(line)) return "}";
  const rangeAssign = line.match(/^Range\(\s*"([A-Za-z]+\d+)"\s*\)\.(?:Value|Value2)\s*=\s*(.+)$/i);
  if (rangeAssign) return `Application.ActiveSheet.Range("${rangeAssign[1]}").Value2 = ${rangeAssign[2].trim()};`;
  const cellsAssign = line.match(/^Cells\(\s*(.+?)\s*,\s*(.+?)\s*\)\.(?:Value|Value2)\s*=\s*(.+)$/i);
  if (cellsAssign) return `Application.ActiveSheet.Cells(${cellsAssign[1].trim()}, ${cellsAssign[2].trim()}).Value2 = ${cellsAssign[3].trim()};`;
  const msgMatch = line.match(/^(?:MsgBox|Debug\.Print)\s+(.+)$/i);
  if (msgMatch) return `console.log(${msgMatch[1].trim()});`;
  const varAssign = line.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
  if (varAssign) return `${varAssign[1]} = ${varAssign[2].trim()};`;
  return null;
}

/** M-02 / I-06: 将安全 VBA 脚本（含变量、For循环、If分支、Range/Cells与日志）转译为受控 JS 宏代码。 */
export function transpileSafeVbaToJsMacro(vbaSource: string): string {
  const jsLines: string[] = [];
  for (const rawLine of vbaSource.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("'") || /^(?:Option|Attribute|Sub|End Sub)\b/i.test(line)) continue;
    const translated = transpileSingleVbaStatement(line);
    if (translated) jsLines.push(translated);
  }
  return jsLines.join("\n");
}

/** M-04: 解析嵌入 OLE / ActiveX 二进制包元数据并保留载荷完整性。 */
export function inspectOleEmbeddedPackage(bytes: Uint8Array): OleEmbeddedPackageInfo {
  if (!isCfbfSignature(bytes)) {
    return { isCfbf: false, detectedType: "unknown", streamNames: [], payloadByteLength: bytes.length };
  }
  const archive = parseCfbfArchive(bytes);
  const streamNames = Array.from(archive.streams.keys());
  const lowerSet = new Set(streamNames.map((n) => n.toLowerCase()));
  let detectedType: OleEmbeddedPackageInfo["detectedType"] = "unknown";
  let nativeFileName: string | undefined;
  if (lowerSet.has("worddocument")) detectedType = "word";
  else if (lowerSet.has("workbook") || lowerSet.has("book")) detectedType = "excel";
  else if (lowerSet.has("powerpoint document")) detectedType = "powerpoint";
  else if (lowerSet.has("package")) detectedType = "package";
  else if (streamNames.some((n) => n.toLowerCase().includes("ole10native"))) {
    detectedType = "ole10native";
    const nativeStream = archive.streams.get(streamNames.find((n) => n.toLowerCase().includes("ole10native"))!)!;
    if (nativeStream.length > 8) {
      let end = 6;
      while (end < nativeStream.length && nativeStream[end] !== 0) end += 1;
      nativeFileName = new TextDecoder().decode(nativeStream.subarray(6, end)) || undefined;
    }
  }
  return { isCfbf: true, detectedType, streamNames, nativeFileName, payloadByteLength: bytes.length };
}
