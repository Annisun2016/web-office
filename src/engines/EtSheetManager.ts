import { EtSparseMatrixEngine } from "./EtSparseMatrixEngine";
import { generateUniqueEtWorksheetName, validateEtWorksheetName } from "./Xml10Sanitizer";

/**
 * 电子表格 (ET) 多工作表生命周期与元数据管理器
 * 对齐电子表格核心 IBook / ISheet 规范
 * 支持增删改查、重命名、移动排序、标签颜色（tabColor）与可见性（VISIBLE / HIDDEN / VERY_HIDDEN）
 */

export type SheetVisibility = "VISIBLE" | "HIDDEN" | "VERY_HIDDEN";

export interface IEtSheetMetadata {
  id: string;
  name: string;
  tabColor?: string;
  visibility: SheetVisibility;
  matrix: EtSparseMatrixEngine;
}

export class EtSheetManager {
  private readonly sheets: IEtSheetMetadata[] = [];
  private activeSheetIndex = 0;

  constructor(initialSheetNames: readonly string[] = ["Sheet1"]) {
    for (const name of initialSheetNames) {
      this.addSheet(name);
    }
  }

  public addSheet(name: string, tabColor?: string): IEtSheetMetadata {
    const uniqueName = this.ensureUniqueName(name);
    const meta: IEtSheetMetadata = {
      id: "sheet_" + Math.random().toString(36).substring(2, 9),
      name: uniqueName,
      tabColor,
      visibility: "VISIBLE",
      matrix: new EtSparseMatrixEngine()
    };
    this.sheets.push(meta);
    return meta;
  }

  private ensureUniqueName(baseName: string): string {
    const existingNames = this.sheets.map((sheetMeta) => sheetMeta.name);
    return generateUniqueEtWorksheetName(baseName.trim() || "Sheet1", existingNames);
  }

  public removeSheet(index: number): boolean {
    if (this.sheets.length <= 1 || index < 0 || index >= this.sheets.length) {
      return false; // 必须至少保留一个工作表
    }
    this.sheets.splice(index, 1);
    if (this.activeSheetIndex >= this.sheets.length) {
      this.activeSheetIndex = this.sheets.length - 1;
    }
    return true;
  }

  public renameSheet(index: number, newName: string): boolean {
    if (index < 0 || index >= this.sheets.length) return false;
    const existingNames = this.sheets.map((sheetMeta) => sheetMeta.name);
    const validation = validateEtWorksheetName(newName, existingNames, index);
    if (!validation.valid) {
      return false;
    }
    this.sheets[index].name = validation.normalizedName;
    return true;
  }

  public setVisibility(index: number, visibility: SheetVisibility): boolean {
    if (index < 0 || index >= this.sheets.length) return false;
    if (visibility !== "VISIBLE") {
      const visibleCount = this.sheets.filter((s) => s.visibility === "VISIBLE").length;
      if (visibleCount <= 1 && this.sheets[index].visibility === "VISIBLE") {
        return false; // 不能隐藏最后一个可见工作表
      }
    }
    this.sheets[index].visibility = visibility;
    return true;
  }

  public setTabColor(index: number, color?: string): boolean {
    if (index < 0 || index >= this.sheets.length) return false;
    this.sheets[index].tabColor = color;
    return true;
  }

  public getSheetCount(): number {
    return this.sheets.length;
  }

  public getSheet(index: number): Readonly<IEtSheetMetadata> | undefined {
    return this.sheets[index];
  }

  public getSheetByName(name: string): Readonly<IEtSheetMetadata> | undefined {
    return this.sheets.find((s) => s.name.toLowerCase() === name.toLowerCase());
  }

  public getSheets(): readonly Readonly<IEtSheetMetadata>[] {
    return this.sheets;
  }
}
