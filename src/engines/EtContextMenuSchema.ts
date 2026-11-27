/**
 * 电子表格 (ET) 六大专用右键上下文菜单定义与状态计算引擎
 * 对齐 reverse/02_kui_xml_ui_specs/res/etentries.kuip 中 Cell / Row / Column / PivotTable / ListRange / Ply (SheetTab)
 */

export type EtContextMenuCategory =
  | "cell"
  | "row"
  | "column"
  | "pivot_table"
  | "list_range"
  | "sheet_tab";

export interface IEtContextMenuItem {
  id: string;
  idPath: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  children?: readonly IEtContextMenuItem[];
}

export interface IEtContextMenuQueryState {
  hasClipboardContent: boolean;
  isSheetProtected: boolean;
  hasCommentOnSelection: boolean;
  hasHyperlinkOnSelection: boolean;
  sheetCount: number;
  hasHiddenSheets: boolean;
}

export class EtContextMenuSchema {
  public static buildMenu(
    category: EtContextMenuCategory,
    state: IEtContextMenuQueryState
  ): IEtContextMenuItem[] {
    switch (category) {
      case "cell":
        return this.buildCellMenu(state);
      case "row":
        return this.buildRowMenu(state);
      case "column":
        return this.buildColumnMenu(state);
      case "pivot_table":
        return this.buildPivotTableMenu(state);
      case "list_range":
        return this.buildListRangeMenu(state);
      case "sheet_tab":
        return this.buildSheetTabMenu(state);
    }
  }

  private static buildClipboardPrefix(
    root: string,
    state: IEtContextMenuQueryState
  ): IEtContextMenuItem[] {
    return [
      { id: "Cut", idPath: `${root}.Cut`, label: "剪切", shortcut: "Ctrl+X", disabled: state.isSheetProtected },
      { id: "Copy", idPath: `${root}.Copy`, label: "复制", shortcut: "Ctrl+C" },
      {
        id: "Paste",
        idPath: `${root}.Paste`,
        label: "粘贴",
        shortcut: "Ctrl+V",
        disabled: !state.hasClipboardContent || state.isSheetProtected
      },
      {
        id: "PasteSpecialValues",
        idPath: `${root}.PasteSpecialRangeList.PasteValues`,
        label: "选择性粘贴(仅数值)",
        disabled: !state.hasClipboardContent || state.isSheetProtected
      }
    ];
  }

  private static buildCellMenu(state: IEtContextMenuQueryState): IEtContextMenuItem[] {
    return [
      ...this.buildClipboardPrefix("Cell", state),
      { id: "InsertCellsDialog", idPath: "Cell.Insert", label: "插入...", separatorBefore: true, disabled: state.isSheetProtected },
      { id: "DeleteCmdList", idPath: "Cell.DeleteCmdList", label: "删除...", disabled: state.isSheetProtected },
      {
        id: "RbClearContents",
        idPath: "Cell.ClearContents2List.RbClearContents",
        label: "清除内容",
        disabled: state.isSheetProtected,
        children: [
          { id: "RbClearAll", idPath: "Cell.ClearContents2List.RbClearAll", label: "全部清除" },
          { id: "RbClearFormats", idPath: "Cell.ClearContents2List.RbClearFormats", label: "清除格式" },
          { id: "ClearSpace", idPath: "Cell.ClearContents2List.ClearSpecialChars.ClearSpace", label: "清除空格与不可见字符" }
        ]
      },
      { id: "AutoFilterByValue", idPath: "Cell.AutoFilterPopup.AutoFilterByValue", label: "按所选单元格的值筛选", separatorBefore: true },
      { id: "SortAscInPopup", idPath: "Cell.SortPopup.SortAsc", label: "升序排序" },
      {
        id: state.hasCommentOnSelection ? "DeleteComment" : "InsertComment",
        idPath: state.hasCommentOnSelection ? "Cell.DeleteComment" : "Cell.InsertComment",
        label: state.hasCommentOnSelection ? "删除批注" : "插入批注",
        separatorBefore: true
      },
      { id: "FormatCellsInPopup", idPath: "Cell.FormatCellsInPopup", label: "设置单元格格式...", shortcut: "Ctrl+1", separatorBefore: true },
      { id: "PickFromDropDownList", idPath: "Cell.PickFromDropDownList", label: "从下拉列表中选择" },
      {
        id: state.hasHyperlinkOnSelection ? "EditHyperlink" : "InsertHyperlinkInPopup",
        idPath: "Cell.EditHyperlink",
        label: state.hasHyperlinkOnSelection ? "编辑超链接..." : "超链接...",
        shortcut: "Ctrl+K"
      }
    ];
  }

  private static buildRowMenu(state: IEtContextMenuQueryState): IEtContextMenuItem[] {
    return [
      ...this.buildClipboardPrefix("Row", state),
      { id: "InsertRowsUp", idPath: "Row.InsertRowsUp", label: "在上方插入行", separatorBefore: true, disabled: state.isSheetProtected },
      { id: "InsertRowsDown", idPath: "Row.InsertRowsDown", label: "在下方插入行", disabled: state.isSheetProtected },
      { id: "DeleteDialogForRow", idPath: "Row.DeleteDialogForRow", label: "删除整行", disabled: state.isSheetProtected },
      { id: "RbClearContents", idPath: "Row.ClearContents2List.RbClearContents", label: "清除内容", disabled: state.isSheetProtected },
      { id: "RowHeight", idPath: "Row.RowHeight", label: "行高...", separatorBefore: true },
      { id: "RowAutoFit", idPath: "Row.RowAutoFit", label: "最适合的行高" },
      { id: "HideRow", idPath: "Row.HideRow", label: "隐藏" },
      { id: "UnhideRow", idPath: "Row.UnhideRow", label: "取消隐藏" },
      { id: "FormatCellsInPopup", idPath: "Row.FormatCellsInPopup", label: "设置单元格格式...", separatorBefore: true }
    ];
  }

  private static buildColumnMenu(state: IEtContextMenuQueryState): IEtContextMenuItem[] {
    return [
      ...this.buildClipboardPrefix("Column", state),
      { id: "InsertColumnsLeft", idPath: "Column.InsertColumnsLeft", label: "在左侧插入列", separatorBefore: true, disabled: state.isSheetProtected },
      { id: "InsertColumnsRight", idPath: "Column.InsertColumnsRight", label: "在右侧插入列", disabled: state.isSheetProtected },
      { id: "DeleteDialogForColumn", idPath: "Column.DeleteDialogForColumn", label: "删除整列", disabled: state.isSheetProtected },
      { id: "RbClearContents", idPath: "Column.ClearContents2List.RbClearContents", label: "清除内容", disabled: state.isSheetProtected },
      { id: "ColumnWidth", idPath: "Column.ColumnWidthMenu.ColumnWidth", label: "列宽...", separatorBefore: true },
      { id: "CellAutoFitSelectionInPop", idPath: "Column.ColumnWidthMenu.CellAutoFitSelectionInPop", label: "最适合的列宽" },
      { id: "HideColumn", idPath: "Column.HideColumn", label: "隐藏" },
      { id: "UnhideColumn", idPath: "Column.UnhideColumn", label: "取消隐藏" },
      { id: "FormatCellsInPopup", idPath: "Column.FormatCellsInPopup", label: "设置单元格格式...", separatorBefore: true }
    ];
  }

  private static buildPivotTableMenu(_state: IEtContextMenuQueryState): IEtContextMenuItem[] {
    return [
      { id: "Copy", idPath: "PivotTable Context Menu.Copy", label: "复制" },
      { id: "FormatCellsInPopup", idPath: "PivotTable Context Menu.FormatCellsInPopup", label: "设置单元格格式..." },
      { id: "PTRefreshDataPopup", idPath: "PivotTable Context Menu.PTRefreshDataPopup", label: "刷新", separatorBefore: true },
      { id: "PTSortPopup", idPath: "PivotTable Context Menu.PTSortPopup", label: "排序" },
      {
        id: "PTExpandCollapsePopup",
        idPath: "PivotTable Context Menu.PTExpandCollapsePopup",
        label: "展开/折叠",
        children: [
          { id: "PTExpandField", idPath: "PivotTable Context Menu.PTExpandCollapsePopup.PTExpandField", label: "展开整个字段" },
          { id: "PTCollapseField", idPath: "PivotTable Context Menu.PTExpandCollapsePopup.PTCollapseField", label: "折叠整个字段" }
        ]
      },
      { id: "PTGroupPopup", idPath: "PivotTable Context Menu.PTGroupPopup", label: "组合...", separatorBefore: true },
      { id: "PTUngroupPopup", idPath: "PivotTable Context Menu.PTUngroupPopup", label: "取消组合" },
      { id: "PTSummarizeValuesBy", idPath: "PivotTable Context Menu.PTSummarizeValuesBy", label: "值汇总依据" },
      { id: "PTFieldSettingsPopup", idPath: "PivotTable Context Menu.PTFieldSettingsPopup", label: "值字段设置...", separatorBefore: true },
      { id: "PTShowFieldListPopup", idPath: "PivotTable Context Menu.PTShowFieldListPopup", label: "显示字段列表" }
    ];
  }

  private static buildListRangeMenu(state: IEtContextMenuQueryState): IEtContextMenuItem[] {
    return [
      ...this.buildClipboardPrefix("List Range Popup", state),
      { id: "InsertTableRowsAbove", idPath: "List Range Popup.List Insert.InsertTableRowsAbove", label: "在上方插入表行", separatorBefore: true },
      { id: "InsertTableRowsBelow", idPath: "List Range Popup.List Insert.InsertTableRowsBelow", label: "在下方插入表行" },
      { id: "InsertTableColumnsLeft", idPath: "List Range Popup.List Insert.InsertTableColumnsLeft", label: "在左侧插入表列" },
      { id: "DeleteTableRows", idPath: "List Range Popup.List Delete.DeleteTableRows", label: "删除表行", separatorBefore: true },
      { id: "DeleteTableColumns", idPath: "List Range Popup.List Delete.DeleteTableColumns", label: "删除表列" },
      { id: "ToggleTableTotalRow", idPath: "List Range Popup.Table.TotalRow", label: "表格汇总行", separatorBefore: true },
      { id: "ConvertListToRange", idPath: "List Range Popup.Table.ConvertToRange", label: "转换为区域" },
      { id: "RbClearContents", idPath: "List Range Popup.ClearContents2List.RbClearContents", label: "清除内容", separatorBefore: true }
    ];
  }

  private static buildSheetTabMenu(state: IEtContextMenuQueryState): IEtContextMenuItem[] {
    return [
      { id: "InsertSheet_ShortCut_SheetTab", idPath: "Ply.InsertSheet_ShortCut_SheetTab", label: "插入工作表" },
      { id: "DeleteSheetTab", idPath: "Ply.DeleteSheetTab", label: "删除工作表", disabled: state.sheetCount <= 1 },
      { id: "RenameSheet", idPath: "Ply.RenameSheet", label: "重命名" },
      { id: "MoveCopySheet", idPath: "Ply.MoveCopySheet", label: "移动或复制工作表..." },
      { id: "DuplicateSheet", idPath: "Ply.DuplicateSheet", label: "创建副本" },
      { id: "ViewSheetCode", idPath: "Ply.ViewCode", label: "查看代码", separatorBefore: true },
      { id: "ProtectSheet", idPath: "Ply.ProtectSheet", label: state.isSheetProtected ? "撤销工作表保护" : "保护工作表..." },
      { id: "SheetTabColor", idPath: "Ply.SheetTabColor", label: "工作表标签颜色" },
      { id: "HideSheet", idPath: "Ply.HideSheet", label: "隐藏工作表", separatorBefore: true, disabled: state.sheetCount <= 1 },
      { id: "UnhideSheet", idPath: "Ply.UnhideSheet", label: "取消隐藏工作表...", disabled: !state.hasHiddenSheets },
      { id: "SelectAllSheets", idPath: "Ply.SelectAllSheets", label: "选定全部工作表", separatorBefore: true }
    ];
  }
}
