/**
 * 电子表格 (ET) 深度对齐综合调度门面引擎
 * 对齐电子表格核心 架构，统一调度稀疏矩阵、公式图拓扑、动态数组、透视表与多表引用
 */

import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import { EtFormulaRpnCompiler, IRpnToken } from "./EtFormulaRpnCompiler";
import { EtFormulaDependencyDag } from "./EtFormulaDependencyDag";
import { EtCalcBreakManager } from "./EtCalcBreakManager";
import { EtHugeSheetDependencyMode } from "./EtHugeSheetDependencyMode";
import { EtSpillRangeEngine } from "./EtSpillRangeEngine";
import { EtRmbCapitalEngine } from "./EtRmbCapitalEngine";
import { EtIdCardVerificationEngine, IEtIdCardInfo } from "./EtIdCardVerificationEngine";
import { EtCrossTableVerification, LookupValue, ICrossTableDiff } from "./EtCrossTableVerification";
import { EtPivotCache } from "./EtPivotCache";
import { EtPivotTableEngine } from "./EtPivotTableEngine";
import { EtPivotSlicerEngine } from "./EtPivotSlicerEngine";
import { EtConditionalFormatEngine, IEtConditionRule } from "./EtConditionalFormatEngine";
import { EtSheetManager } from "./EtSheetManager";
import { Et3DReferenceResolver } from "./Et3DReferenceResolver";
import { EtSheetProtectionEngine } from "./EtSheetProtectionEngine";
import { EtStylesCascadeResolver } from "./EtStylesCascadeResolver";
import { EtSharedStringsCodec } from "./EtSharedStringsCodec";
import { EtXlsxWorkbookCodec } from "./EtXlsxWorkbookCodec";

export class EtDeepParityDispatch {
  public readonly sheetManager: EtSheetManager;
  public readonly rpnCompiler = new EtFormulaRpnCompiler();
  public readonly formulaDag = new EtFormulaDependencyDag();
  public readonly calcBreakManager = new EtCalcBreakManager();
  public readonly hugeModeSwitcher = new EtHugeSheetDependencyMode();
  public readonly stylesResolver = new EtStylesCascadeResolver();
  public readonly sstCodec = new EtSharedStringsCodec();
  public readonly protectionEngine = new EtSheetProtectionEngine();
  public readonly reference3DResolver: Et3DReferenceResolver;

  constructor(initialSheetNames: readonly string[] = ["Sheet1"]) {
    this.sheetManager = new EtSheetManager(initialSheetNames);
    this.reference3DResolver = new Et3DReferenceResolver(this.sheetManager);
  }

  public getActiveSheetMatrix(index = 0): EtSparseMatrixEngine | undefined {
    return this.sheetManager.getSheet(index)?.matrix;
  }

  public compileAndRegisterFormula(cellKey: string, formulaText: string, deps: readonly string[]): IRpnToken[] {
    const tokens = this.rpnCompiler.compileToRpn(formulaText);
    this.formulaDag.setDependencies(cellKey, deps);
    return tokens;
  }

  public createSpillManager(matrix: EtSparseMatrixEngine): EtSpillRangeEngine {
    return new EtSpillRangeEngine(matrix);
  }

  public convertRmbCapital(amount: number): string {
    return EtRmbCapitalEngine.convertToCapital(amount);
  }

  public verifyIdCard(idCard: string): IEtIdCardInfo {
    return EtIdCardVerificationEngine.verifyAndExtract(idCard);
  }

  public crossTableCompare(
    source: Record<string, LookupValue>[],
    target: Record<string, LookupValue>[],
    primaryKey: string,
    compareFields: string[]
  ): ICrossTableDiff[] {
    return EtCrossTableVerification.compareTables(source, target, primaryKey, compareFields);
  }

  public buildPivotEngine(records: readonly Record<string, LookupValue>[]): {
    tableEngine: EtPivotTableEngine;
    slicerEngine: EtPivotSlicerEngine;
  } {
    const cache = new EtPivotCache(records);
    return {
      tableEngine: new EtPivotTableEngine(cache),
      slicerEngine: new EtPivotSlicerEngine(cache)
    };
  }

  public evaluateConditionalFormatting(
    cellValue: number | string | null,
    rule: IEtConditionRule,
    allValues: (number | string | null)[]
  ): boolean {
    return EtConditionalFormatEngine.evaluateRule(cellValue, rule, allValues);
  }

  public exportWorkbookXml(): string {
    return EtXlsxWorkbookCodec.encodeWorkbookXml(this.sheetManager);
  }
}
