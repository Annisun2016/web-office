import { isEnglishLocale } from "../i18n";

export interface LinkedTextBoxDef {
  id: string;
  capacityChars: number;
  nextBoxId?: string;
}

export interface BoxAllocatedContent {
  boxId: string;
  content: string;
  isFilled: boolean;
  charCount: number;
}

export interface LinkedTextBoxFlowResult {
  allocations: BoxAllocatedContent[];
  overflowText: string;
  hasOverflow: boolean;
}

export class WriterLinkedTextBoxEngine {
  public static flowTextThroughChain(
    fullText: string,
    boxes: LinkedTextBoxDef[]
  ): LinkedTextBoxFlowResult {
    const allocations: BoxAllocatedContent[] = [];
    let remaining = fullText;

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (remaining.length === 0) {
        allocations.push({
          boxId: box.id,
          content: "",
          isFilled: false,
          charCount: 0
        });
        continue;
      }

      const takeCount = Math.min(box.capacityChars, remaining.length);
      const chunk = remaining.slice(0, takeCount);
      remaining = remaining.slice(takeCount);

      allocations.push({
        boxId: box.id,
        content: chunk,
        isFilled: chunk.length >= box.capacityChars,
        charCount: chunk.length
      });
    }

    return {
      allocations,
      overflowText: remaining,
      hasOverflow: remaining.length > 0
    };
  }

  public static renderBoxHtml(boxId: string, content: string, hasOverflow: boolean): string {
    const badgeLabel = isEnglishLocale() ? "Overflow..." : "溢出...";
    const overflowIndicator = hasOverflow
      ? `<div class="wo-box-overflow-badge" style="position:absolute;bottom:2px;right:2px;background:#ef4444;color:#fff;font-size:10px;padding:1px 3px;border-radius:2px;">${badgeLabel}</div>`
      : "";

    return `<div id="${boxId}" class="wo-linked-text-box" style="position:relative;border:1px dashed #94a3b8;padding:8px;font-size:14px;box-sizing:border-box;">${content}${overflowIndicator}</div>`;
  }
}
