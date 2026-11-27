/**
 * 电子表格 (ET) 高级数据核对与两表多维查找引擎
 * 支持 XLOOKUP 容错与精确/通配符查找，以及两表结构化数据行级交叉比对提取差异
 */

export type LookupValue = string | number | boolean | null;

export interface ICrossTableDiff {
  key: string;
  type: "ONLY_IN_SOURCE" | "ONLY_IN_TARGET" | "VALUE_MISMATCH";
  sourceRow?: Record<string, LookupValue>;
  targetRow?: Record<string, LookupValue>;
  diffColumns?: string[];
}

export class EtCrossTableVerification {
  public static xlookup(
    lookupValue: LookupValue,
    lookupArray: LookupValue[],
    returnArray: LookupValue[],
    ifNotFound: LookupValue = "#N/A",
    matchMode: "exact" | "wildcard" = "exact"
  ): LookupValue {
    if (lookupArray.length !== returnArray.length) {
      return "#VALUE!";
    }

    for (let idx = 0; idx < lookupArray.length; idx += 1) {
      const candidate = lookupArray[idx];
      if (this.isMatch(lookupValue, candidate, matchMode)) {
        return returnArray[idx];
      }
    }
    return ifNotFound;
  }

  private static isMatch(
    lookup: LookupValue,
    candidate: LookupValue,
    matchMode: "exact" | "wildcard"
  ): boolean {
    if (matchMode === "exact") {
      return lookup === candidate;
    }
    if (typeof lookup !== "string" || typeof candidate !== "string") {
      return lookup === candidate;
    }
    const regexPattern = "^" + lookup.replace(/\*/g, ".*").replace(/\?/g, ".") + "$";
    return new RegExp(regexPattern, "i").test(candidate);
  }

  public static compareTables(
    sourceRows: Record<string, LookupValue>[],
    targetRows: Record<string, LookupValue>[],
    primaryKey: string,
    compareFields: string[]
  ): ICrossTableDiff[] {
    const diffs: ICrossTableDiff[] = [];
    const targetMap = new Map<string, Record<string, LookupValue>>();

    for (const tr of targetRows) {
      targetMap.set(String(tr[primaryKey]), tr);
    }

    const matchedTargetKeys = new Set<string>();

    for (const sr of sourceRows) {
      const pKey = String(sr[primaryKey]);
      const tr = targetMap.get(pKey);

      if (!tr) {
        diffs.push({ key: pKey, type: "ONLY_IN_SOURCE", sourceRow: sr });
      } else {
        matchedTargetKeys.add(pKey);
        const mismatches: string[] = [];
        for (const f of compareFields) {
          if (sr[f] !== tr[f]) mismatches.push(f);
        }
        if (mismatches.length > 0) {
          diffs.push({
            key: pKey,
            type: "VALUE_MISMATCH",
            sourceRow: sr,
            targetRow: tr,
            diffColumns: mismatches
          });
        }
      }
    }

    for (const tr of targetRows) {
      const pKey = String(tr[primaryKey]);
      if (!matchedTargetKeys.has(pKey)) {
        diffs.push({ key: pKey, type: "ONLY_IN_TARGET", targetRow: tr });
      }
    }

    return diffs;
  }
}
