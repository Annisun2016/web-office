/**
 * 电子表格 (ET) 中国 18 位身份证号码校验与信息提取引擎
 * 符合 GB 11643-1999 规范，基于 ISO 7064:1983.MOD 11-2 校验码
 * 支持提取出生日期、性别（男/女）、周岁年龄计算
 */

export interface IEtIdCardInfo {
  isValid: boolean;
  birthDate?: string; // YYYY-MM-DD
  gender?: "男" | "女";
  age?: number;
  errorMessage?: string;
}

export class EtIdCardVerificationEngine {
  private static readonly WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  private static readonly CHECK_CODES = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"];

  public static verifyAndExtract(idCard: string, baseYear = new Date().getFullYear()): IEtIdCardInfo {
    const cleanId = idCard.trim().toUpperCase();
    if (!/^\d{17}[\dX]$/.test(cleanId)) {
      return { isValid: false, errorMessage: "身份证格式必须为18位数字或末位为X" };
    }

    let sum = 0;
    for (let i = 0; i < 17; i += 1) {
      sum += parseInt(cleanId[i], 10) * this.WEIGHTS[i];
    }
    const expectedCheckCode = this.CHECK_CODES[sum % 11];
    if (cleanId[17] !== expectedCheckCode) {
      return { isValid: false, errorMessage: `校验码不匹配，应为 ${expectedCheckCode}` };
    }

    const yearStr = cleanId.substring(6, 10);
    const monthStr = cleanId.substring(10, 12);
    const dayStr = cleanId.substring(12, 14);
    const birthDate = `${yearStr}-${monthStr}-${dayStr}`;

    const birthYear = parseInt(yearStr, 10);
    const age = Math.max(0, baseYear - birthYear);

    const genderCode = parseInt(cleanId.substring(16, 17), 10);
    const gender: "男" | "女" = genderCode % 2 === 1 ? "男" : "女";

    return {
      isValid: true,
      birthDate,
      gender,
      age
    };
  }
}
