export interface ProtectedRegion {
  id: string;
  name: string;
  isLocked: boolean;
  passwordHash?: string;
  salt?: string;
  allowEveryone?: boolean;
}

export class WriterRegionProtectionEngine {
  private regions = new Map<string, ProtectedRegion>();
  private globalEnforced = false;

  private static simpleHash(str: string, salt = "wo_salt_2026"): string {
    let hash = 0;
    const combined = `${salt}:${str}`;
    for (let i = 0; i < combined.length; i++) {
      hash = (hash << 5) - hash + combined.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash).toString(16).padStart(8, "0");
  }

  public setGlobalEnforcement(enforce: boolean): void {
    this.globalEnforced = enforce;
  }

  public isGlobalEnforced(): boolean {
    return this.globalEnforced;
  }

  public addRegion(id: string, name: string, password?: string, allowEveryone = false): void {
    const salt = "wo_region_" + id;
    const passwordHash = password ? WriterRegionProtectionEngine.simpleHash(password, salt) : undefined;
    this.regions.set(id, {
      id,
      name,
      isLocked: Boolean(password),
      passwordHash,
      salt,
      allowEveryone
    });
  }

  public unlockRegion(id: string, password: string): boolean {
    const reg = this.regions.get(id);
    if (!reg) return false;
    if (!reg.passwordHash) {
      reg.isLocked = false;
      return true;
    }
    const computed = WriterRegionProtectionEngine.simpleHash(password, reg.salt);
    if (computed === reg.passwordHash) {
      reg.isLocked = false;
      return true;
    }
    return false;
  }

  public lockRegion(id: string): void {
    const reg = this.regions.get(id);
    if (reg && reg.passwordHash) {
      reg.isLocked = true;
    }
  }

  public isRegionEditable(id: string): boolean {
    if (!this.globalEnforced) return true;
    const reg = this.regions.get(id);
    if (!reg) return false; // 未授权区域默认只读
    if (reg.allowEveryone) return true;
    return !reg.isLocked;
  }

  public getRegionsCount(): number {
    return this.regions.size;
  }

  public exportOpenXmlProtection(globalPassword?: string): string {
    const globalHash = globalPassword
      ? `w:cryptProviderType="rsaFull" w:hash="${WriterRegionProtectionEngine.simpleHash(globalPassword)}"`
      : "";

    const docProt = `<w:documentProtection w:edit="readOnly" w:enforcement="${this.globalEnforced ? "1" : "0"}" ${globalHash}/>`;

    const permTags = Array.from(this.regions.values()).map((r) => {
      const ed = r.allowEveryone ? "w:edGrp=\"everyone\"" : `w:ed="${r.name}"`;
      return `<w:permStart w:id="${r.id}" ${ed}/><w:permEnd w:id="${r.id}"/>`;
    }).join("");

    return `${docProt}${permTags}`;
  }
}
