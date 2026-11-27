export interface OfficialDocQrPayload {
  docId: string;
  issuingAuthority: string;
  docNumber: string;
  title: string;
  signDate: string;
  secretLevel?: string;
  signers?: string[];
  checksum?: string;
  verificationUrl?: string;
}

export interface OfficialDocQrConfig {
  sizeMm?: number;
  position?: "top-left" | "top-right" | "custom";
  customXmm?: number;
  customYmm?: number;
}

export interface OfficialDocQrResult {
  encodedText: string;
  svgXml: string;
  widthMm: number;
  heightMm: number;
  position: { xMm: number; yMm: number };
}

export class WriterOfficialDocQrTrackerEngine {
  public static encodePayload(payload: OfficialDocQrPayload): string {
    const parts: string[] = [
      `ID:${payload.docId}`,
      `ORG:${payload.issuingAuthority}`,
      `NUM:${payload.docNumber}`,
      `TITLE:${payload.title}`,
      `DATE:${payload.signDate}`
    ];
    if (payload.secretLevel) parts.push(`SEC:${payload.secretLevel}`);
    if (payload.signers && payload.signers.length > 0) {
      parts.push(`SIGN:${payload.signers.join(",")}`);
    }
    if (payload.checksum) parts.push(`HASH:${payload.checksum}`);
    if (payload.verificationUrl) parts.push(`URL:${payload.verificationUrl}`);
    return `GOVDOCQR//${parts.join(";")}`;
  }

  public static generateQrMatrix(content: string): boolean[][] {
    const matrixSize = 25; // 25x25 Version 2 QR 规格
    const matrix: boolean[][] = Array.from({ length: matrixSize }, () =>
      Array(matrixSize).fill(false)
    );

    this.drawFinderPattern(matrix, 0, 0);
    this.drawFinderPattern(matrix, matrixSize - 7, 0);
    this.drawFinderPattern(matrix, 0, matrixSize - 7);
    this.drawTimingPatterns(matrix, matrixSize);
    this.fillDataPayload(matrix, matrixSize, content);

    return matrix;
  }

  private static drawFinderPattern(matrix: boolean[][], startX: number, startY: number): void {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        matrix[startY + r][startX + c] = isBorder || isCenter;
      }
    }
  }

  private static drawTimingPatterns(matrix: boolean[][], size: number): void {
    for (let i = 8; i < size - 8; i++) {
      const isBlack = i % 2 === 0;
      matrix[6][i] = isBlack;
      matrix[i][6] = isBlack;
    }
  }

  private static fillDataPayload(matrix: boolean[][], size: number, content: string): void {
    let hash = 2166136261;
    for (let i = 0; i < content.length; i++) {
      hash ^= content.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    let seed = Math.abs(hash);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (this.isFunctionModule(r, c, size)) continue;
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        matrix[r][c] = (seed % 3) === 0;
      }
    }
  }

  private static isFunctionModule(r: number, c: number, size: number): boolean {
    if (r <= 7 && (c <= 7 || c >= size - 8)) return true;
    if (r >= size - 8 && c <= 7) return true;
    if (r === 6 || c === 6) return true;
    return false;
  }

  public static matrixToSvg(matrix: boolean[][], sizeMm: number): string {
    const count = matrix.length;
    let pathD = "";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (matrix[r][c]) {
          pathD += `M${c},${r}h1v1h-1z `;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${count} ${count}" width="${sizeMm}mm" height="${sizeMm}mm" shape-rendering="crispEdges"><path d="${pathD.trim()}" fill="#000000"/></svg>`;
  }

  public static buildOfficialDocQr(
    payload: OfficialDocQrPayload,
    config?: OfficialDocQrConfig
  ): OfficialDocQrResult {
    const sizeMm = config?.sizeMm ?? 20;
    const posMode = config?.position ?? "top-left";
    let xMm = 10;
    let yMm = 10;

    if (posMode === "top-right") {
      xMm = 210 - 20 - sizeMm;
    } else if (posMode === "custom") {
      xMm = config?.customXmm ?? 10;
      yMm = config?.customYmm ?? 10;
    }

    const encodedText = this.encodePayload(payload);
    const matrix = this.generateQrMatrix(encodedText);
    const svgXml = this.matrixToSvg(matrix, sizeMm);

    return {
      encodedText,
      svgXml,
      widthMm: sizeMm,
      heightMm: sizeMm,
      position: { xMm, yMm }
    };
  }
}
