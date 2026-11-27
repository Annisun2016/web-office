export interface BookletImpositionOptions {
  paperThicknessMm?: number; // 纸张厚度，默认 0.1mm (约 80g 纸)
  creepCompensation?: boolean; // 是否启用装订线爬移补偿
}

export interface ImposedSheet {
  sheetIndex: number; // 从 1 开始
  frontSide: { leftPage: number | null; rightPage: number | null };
  backSide: { leftPage: number | null; rightPage: number | null };
  innerCreepOffsetMm: number; // 爬移内缩偏移量
}

export interface BookletImpositionResult {
  totalInputPages: number;
  totalImposedPages: number;
  blankPagesAdded: number;
  sheetCount: number;
  sheets: ImposedSheet[];
}

export class WriterBookletImpositionEngine {
  public static calculateImposition(
    totalPages: number,
    options?: BookletImpositionOptions
  ): BookletImpositionResult {
    const paperThickness = options?.paperThicknessMm ?? 0.1;
    const enableCreep = options?.creepCompensation ?? true;

    // 骑马订总页数必须为 4 的倍数
    const remainder = totalPages % 4;
    const blankPagesAdded = remainder === 0 ? 0 : 4 - remainder;
    const totalImposedPages = totalPages + blankPagesAdded;
    const sheetCount = totalImposedPages / 4;

    const sheets: ImposedSheet[] = [];

    for (let s = 0; s < sheetCount; s++) {
      // s = 0 是最外层印张，s = sheetCount - 1 是最内层印张
      const leftFront = totalImposedPages - (s * 2);
      const rightFront = (s * 2) + 1;
      const leftBack = (s * 2) + 2;
      const rightBack = totalImposedPages - (s * 2) - 1;

      // 最内层挤出最多，故内层需要最大的内缩补偿 (内层 s 越大偏移越大)
      const innerCreepOffsetMm = enableCreep
        ? Number((s * paperThickness).toFixed(2))
        : 0;

      sheets.push({
        sheetIndex: s + 1,
        frontSide: {
          leftPage: leftFront <= totalPages ? leftFront : null,
          rightPage: rightFront <= totalPages ? rightFront : null
        },
        backSide: {
          leftPage: leftBack <= totalPages ? leftBack : null,
          rightPage: rightBack <= totalPages ? rightBack : null
        },
        innerCreepOffsetMm
      });
    }

    return {
      totalInputPages: totalPages,
      totalImposedPages,
      blankPagesAdded,
      sheetCount,
      sheets
    };
  }
}
