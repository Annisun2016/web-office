export interface OutlineItem {
  id: string;
  type: "heading" | "paragraph";
  level?: number; // 1-6 for heading
  text: string;
}

export interface HeadingCollapseState {
  collapsedHeadings: Set<string>;
  hiddenElementIds: Set<string>;
}

export class WriterHeadingCollapseEngine {
  public static calculateHiddenElements(
    items: OutlineItem[],
    collapsedHeadings: Set<string>
  ): Set<string> {
    const hiddenSet = new Set<string>();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type === "heading" && collapsedHeadings.has(item.id)) {
        const currentLevel = item.level ?? 1;
        // 隐藏其后直到相同或更高层级的标题之间的所有内容
        for (let j = i + 1; j < items.length; j++) {
          const next = items[j];
          if (next.type === "heading" && (next.level ?? 1) <= currentLevel) {
            break;
          }
          hiddenSet.add(next.id);
        }
      }
    }

    return hiddenSet;
  }

  public static toggleHeadingCollapse(
    items: OutlineItem[],
    headingId: string,
    currentCollapsed: Set<string>
  ): HeadingCollapseState {
    const nextCollapsed = new Set(currentCollapsed);
    if (nextCollapsed.has(headingId)) {
      nextCollapsed.delete(headingId);
    } else {
      nextCollapsed.add(headingId);
    }

    const hiddenElementIds = this.calculateHiddenElements(items, nextCollapsed);
    return {
      collapsedHeadings: nextCollapsed,
      hiddenElementIds
    };
  }

  public static renderHeadingIndicator(isCollapsed: boolean): string {
    const angle = isCollapsed ? "0deg" : "90deg";
    return `<span class="wo-heading-collapse-indicator" style="display:inline-block;cursor:pointer;margin-right:6px;transform:rotate(${angle});transition:transform 0.15s ease-in-out;user-select:none;">▶</span>`;
  }
}
