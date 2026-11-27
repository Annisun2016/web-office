/**
 * 结构化表单保护模式与受限字段输入锁定引擎（35.4）
 * 开启表单保护后物理锁定正文非表单域区域，仅允许指定可编辑表单控件输入并支持口令校验
 */

export interface IFormProtectionState {
  isFormProtected: boolean;
  passwordSaltHash?: string;
  editableFieldIds: string[];
  lockedFieldCount: number;
}

export interface IFormFieldEditCheck {
  allowed: boolean;
  reason: string;
}

export class WriterFormFieldProtectionEngine {
  private static readonly FORM_FIELD_SELECTOR =
    "[data-wo-form-field], input, textarea, select, [data-wo-sdt-editable='true']";
  private static readonly ELEMENT_NODE_TYPE = 1;

  public static computeSimpleHash(password: string): string {
    let hash = 2166136261;
    for (let index = 0; index < password.length; index += 1) {
      hash ^= password.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `fnv1a_${(hash >>> 0).toString(16)}`;
  }

  public static enableFormProtection(
    pageEl: HTMLElement,
    password?: string
  ): IFormProtectionState {
    pageEl.setAttribute("contenteditable", "false");
    pageEl.setAttribute("data-wo-form-protected", "true");
    if (password) {
      pageEl.setAttribute("data-wo-form-pwd-hash", this.computeSimpleHash(password));
    }

    const editableFieldIds: string[] = [];
    const fields = pageEl.querySelectorAll<HTMLElement>(this.FORM_FIELD_SELECTOR);
    fields.forEach((fieldEl, index) => {
      const fieldId = fieldEl.getAttribute("data-wo-form-field") || fieldEl.id || `field_${index + 1}`;
      fieldEl.setAttribute("data-wo-form-field", fieldId);
      if (fieldEl.tagName !== "INPUT" && fieldEl.tagName !== "TEXTAREA" && fieldEl.tagName !== "SELECT") {
        fieldEl.setAttribute("contenteditable", "true");
      }
      editableFieldIds.push(fieldId);
    });

    return {
      isFormProtected: true,
      passwordSaltHash: password ? this.computeSimpleHash(password) : undefined,
      editableFieldIds,
      lockedFieldCount: Math.max(0, pageEl.children.length - editableFieldIds.length)
    };
  }

  public static disableFormProtection(
    pageEl: HTMLElement,
    password?: string
  ): { unlocked: boolean; message: string } {
    const storedHash = pageEl.getAttribute("data-wo-form-pwd-hash");
    if (storedHash) {
      const candidateHash = this.computeSimpleHash(password ?? "");
      if (candidateHash !== storedHash) {
        return { unlocked: false, message: "表单保护密码错误，无法解除保护" };
      }
    }

    pageEl.setAttribute("contenteditable", "true");
    pageEl.removeAttribute("data-wo-form-protected");
    pageEl.removeAttribute("data-wo-form-pwd-hash");
    return { unlocked: true, message: "已解除结构化表单保护模式" };
  }

  public static canEditTarget(
    pageEl: HTMLElement,
    targetNode: Node | null
  ): IFormFieldEditCheck {
    if (pageEl.getAttribute("data-wo-form-protected") !== "true") {
      return { allowed: true, reason: "文档未开启表单保护" };
    }
    if (!targetNode) {
      return { allowed: false, reason: "目标节点为空" };
    }
    const element =
      targetNode.nodeType === this.ELEMENT_NODE_TYPE
        ? (targetNode as HTMLElement)
        : targetNode.parentElement;

    if (element && element.closest(this.FORM_FIELD_SELECTOR)) {
      return { allowed: true, reason: "目标位于受许可的表单字段内" };
    }
    return { allowed: false, reason: "表单保护模式已锁定非表单正文区域" };
  }
}
