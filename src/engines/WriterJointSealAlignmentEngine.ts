export interface JointAuthority {
  name: string;
  sealColor?: string;
}

export interface JointSealLayoutConfig {
  authorities: JointAuthority[];
  containerWidthPx?: number;
  sealSizePx?: number;
  dateText: string;
}

export interface JointSealPosition {
  index: number;
  authorityName: string;
  x: number;
  y: number;
  size: number;
}

export interface JointSealLayoutOutcome {
  rowsCount: number;
  seals: JointSealPosition[];
  datePos: { x: number; y: number; text: string };
  html: string;
}

export class WriterJointSealAlignmentEngine {
  public static calculateRowDistribution(totalSeals: number): number[] {
    if (totalSeals <= 1) return [1];
    if (totalSeals === 2) return [2];
    if (totalSeals === 3) return [2, 1]; // 第一排2个，第二排1个居中
    if (totalSeals === 4) return [2, 2]; // 2行，每行2个
    if (totalSeals === 5) return [3, 2]; // 第一行3个，第二行2个居中
    // 6家及以上：每行最多3个
    const rows: number[] = [];
    let rem = totalSeals;
    while (rem > 0) {
      const take = rem >= 3 ? 3 : rem;
      rows.push(take);
      rem -= take;
    }
    return rows;
  }

  public static layoutJointSeals(config: JointSealLayoutConfig): JointSealLayoutOutcome {
    const list = config.authorities;
    const w = config.containerWidthPx ?? 560; // 约156mm
    const s = config.sealSizePx ?? 110;
    const rowGap = 30;
    const colGap = 20;

    const rowDist = WriterJointSealAlignmentEngine.calculateRowDistribution(list.length);
    const seals: JointSealPosition[] = [];
    let globalIdx = 0;
    let curY = 10;

    for (let r = 0; r < rowDist.length; r++) {
      const count = rowDist[r];
      const totalRowW = count * s + (count - 1) * colGap;
      const startX = Math.round((w - totalRowW) / 2);

      for (let c = 0; c < count; c++) {
        const item = list[globalIdx];
        seals.push({
          index: globalIdx,
          authorityName: item.name,
          x: startX + c * (s + colGap),
          y: curY,
          size: s
        });
        globalIdx++;
      }
      curY += s + rowGap;
    }

    const lastSeal = seals[seals.length - 1];
    const datePos = {
      x: lastSeal ? lastSeal.x + Math.round(s * 0.1) : w - 160,
      y: lastSeal ? lastSeal.y + Math.round(s * 0.75) : curY,
      text: config.dateText
    };

    const html = WriterJointSealAlignmentEngine.renderHtml(seals, datePos, w, curY + 20);
    return { rowsCount: rowDist.length, seals, datePos, html };
  }

  private static renderHtml(
    seals: JointSealPosition[],
    datePos: { x: number; y: number; text: string },
    containerW: number,
    totalH: number
  ): string {
    const sealsHtml = seals.map((s) => {
      return `<div class="wo-joint-seal-slot" style="position:absolute;left:${s.x}px;top:${s.y}px;width:${s.size}px;height:${s.size}px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;">
        <span style="font-size:14px;font-family:SimSun,serif;font-weight:bold;margin-bottom:4px;z-index:2;">${s.authorityName}</span>
        <div style="width:${s.size - 10}px;height:${s.size - 10}px;border:2px dashed #dc2626;border-radius:50%;position:absolute;top:5px;pointer-events:none;opacity:0.85;"></div>
      </div>`;
    }).join("");

    const dateHtml = `<div class="wo-joint-date" style="position:absolute;left:${datePos.x}px;top:${datePos.y}px;font-size:15px;font-family:SimSun,serif;font-weight:700;z-index:1;">${datePos.text}</div>`;

    return `<div class="wo-joint-seals-container" style="position:relative;width:${containerW}px;height:${totalH}px;color:#0f172a;user-select:none;">${sealsHtml}${dateHtml}</div>`;
  }
}
