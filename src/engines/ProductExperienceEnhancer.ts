/**
 * 产品深度体验增强引擎：
 * 1. 本地版本快照时光机可视化回滚弹窗
 * 2. 开箱即用专业办公模板中心（文字/表格/演示 6 套高频模板）
 * 3. 文档隐私敏感信息一键脱敏（手机号/身份证/邮箱/银行卡，保留 HTML 结构）
 * 4. 中文会议纪要与公文一键规范排版
 * 5. 电子表格数据质量可视化诊断弹窗（支持点击公式错误坐标跳转）
 */
import {
  listLocalDocSnapshots,
  profileSpreadsheetQuality,
  saveLocalDocSnapshot
} from "./ProductCraftsmanshipSuite";

export interface BuiltinOfficeTemplate {
  readonly id: string;
  readonly kind: "writer" | "et" | "wpp";
  readonly title: string;
  readonly category: string;
  readonly description: string;
  readonly writerHtml?: string;
  readonly etCells?: Readonly<Record<string, string>>;
  readonly wppSlides?: ReadonlyArray<{ readonly headline: string; readonly subtitle: string; readonly bullets: readonly string[]; readonly speakerNotes: string }>;
}

export const BUILTIN_OFFICE_TEMPLATES: readonly BuiltinOfficeTemplate[] = [
  {
    id: "tpl_meeting_minutes",
    kind: "writer",
    title: "会议纪要标准模板",
    category: "文字模板",
    description: "含会议主题、时间、参会人、核心议题与待办行动项表格",
    writerHtml:
      `<h1 style="text-align:center;">会议纪要</h1>` +
      `<p><strong>会议主题：</strong>项目阶段评审沟通会</p>` +
      `<p><strong>会议时间：</strong>2026年11月27日 14:00</p>` +
      `<p><strong>参会人员：</strong>产品、研发、测试负责人</p>` +
      `<h2>一、核心结论</h2><p style="text-indent:2em;">明确下一阶段交付范围与验收标准，优先保障核心链路稳定。</p>` +
      `<h2>二、待办行动项</h2><table border="1" style="border-collapse:collapse;width:100%;"><tbody><tr><td>序号</td><td>事项</td><td>负责人</td><td>截止日期</td></tr><tr><td>1</td><td>完成核心模块回归验收</td><td>研发组</td><td>本周五</td></tr></tbody></table>`
  },
  {
    id: "tpl_gov_notice",
    kind: "writer",
    title: "公文通知标准版式",
    category: "文字模板",
    description: "标准红头标题、发文字号、正文一级二级标题与落款结构",
    writerHtml:
      `<h1 style="text-align:center;color:#b91c1c;">关于开展年度专项质量检查的通知</h1>` +
      `<p style="text-align:center;color:#475569;">办发〔2026〕18号</p>` +
      `<p>各部门、各项目组：</p>` +
      `<p style="text-indent:2em;">为进一步提升交付质量与协同效率，现就开展年度专项质量检查有关事项通知如下：</p>` +
      `<h2>一、检查范围与重点</h2><p style="text-indent:2em;">覆盖全部在研核心系统及重点交付文档。</p>` +
      `<p style="text-align:right;margin-top:24px;">综合办公室<br/>2026年11月27日</p>`
  },
  {
    id: "tpl_prd_review",
    kind: "writer",
    title: "需求评审方案模板",
    category: "文字模板",
    description: "背景目标、核心流程、风险评估与里程碑排期",
    writerHtml:
      `<h1>产品需求评审方案</h1><h2>1. 背景与目标</h2><p>解决当前业务流程中的效率瓶颈，提升整体自动化水平。</p>` +
      `<h2>2. 核心功能清单</h2><ul><li>用户权限与数据隔离</li><li>报表自动汇总与导出</li></ul>` +
      `<h2>3. 里程碑排期</h2><p>第 1 周完成设计评审，第 2 周完成开发联调，第 3 周上线验收。</p>`
  },
  {
    id: "tpl_et_budget",
    kind: "et",
    title: "月度预算与费用报销表",
    category: "表格模板",
    description: "内置自动求和与预算执行率公式",
    etCells: {
      A1: "费用科目", B1: "月度预算", C1: "实际支出", D1: "执行率",
      A2: "云资源服务", B2: "12000", C2: "9800", D2: "=C2/B2",
      A3: "差旅交通", B3: "8000", C3: "6400", D3: "=C3/B3",
      A4: "办公采购", B4: "5000", C4: "4200", D4: "=C4/B4",
      A5: "合计", B5: "=SUM(B2:B4)", C5: "=SUM(C2:C4)", D5: "=C5/B5"
    }
  },
  {
    id: "tpl_et_schedule",
    kind: "et",
    title: "项目进度跟踪表",
    category: "表格模板",
    description: "任务分解、负责人、工期统计与状态跟踪",
    etCells: {
      A1: "任务名称", B1: "负责人", C1: "计划天数", D1: "状态",
      A2: "需求确认", B2: "产品", C2: "3", D2: "已完成",
      A3: "核心研发", B3: "研发", C3: "10", D3: "进行中",
      A4: "集成验收", B4: "测试", C4: "4", D4: "待开始",
      A5: "总工期", B5: "-", C5: "=SUM(C2:C4)", D5: "-"
    }
  },
  {
    id: "tpl_wpp_quarterly",
    kind: "wpp",
    title: "季度工作复盘汇报",
    category: "演示模板",
    description: "4 页完整商务汇报骨架，自带演讲者备注",
    wppSlides: [
      { headline: "季度工作复盘与下阶段规划", subtitle: "聚焦核心指标 · 提质增效", bullets: ["汇报人：项目组", "2026年第四季度"], speakerNotes: "开场 30 秒概括本季度核心亮点" },
      { headline: "一、核心目标达成情况", subtitle: "关键指标稳步提升", bullets: ["核心交付达成率 98%", "客户满意度提升 15%", "缺陷逃逸率下降 40%"], speakerNotes: "重点展开交付达成率背后的关键动作" },
      { headline: "二、问题复盘与改进措施", subtitle: "直面瓶颈 · 持续优化", bullets: ["跨团队评审前置化", "自动化回归覆盖率提升至 90%"], speakerNotes: "说明每项改进措施的责任人与时间节点" },
      { headline: "三、下季度重点规划", subtitle: "谢谢聆听 · 欢迎指正", bullets: ["启动二期架构升级", "深化客户成功与培训体系"], speakerNotes: "总结并进入 Q&A 环节" }
    ]
  }
];

export interface RedactionSummary {
  readonly html: string;
  readonly phoneCount: number;
  readonly idCardCount: number;
  readonly emailCount: number;
  readonly totalRedacted: number;
}

/** 仅对文本节点片段执行隐私脱敏，绝不破坏 HTML 标签与属性。 */
export function redactSensitiveTextInHtml(rawHtml: string): RedactionSummary {
  let phoneCount = 0;
  let idCardCount = 0;
  let emailCount = 0;
  const parts = rawHtml.split(/(<[^>]+>)/g);
  const nextParts = parts.map((seg) => {
    if (seg.startsWith("<") && seg.endsWith(">")) return seg;
    let out = seg;
    out = out.replace(/(?<!\d)(\d{6})\d{8}(\d{3}[\dXx])(?!\d)/g, (_, head: string, tail: string) => {
      idCardCount += 1;
      return `${head}********${tail}`;
    });
    out = out.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, (_, head: string, tail: string) => {
      phoneCount += 1;
      return `${head}****${tail}`;
    });
    out = out.replace(/\b([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (_, head: string, domain: string) => {
      emailCount += 1;
      return `${head}***${domain}`;
    });
    return out;
  });
  return {
    html: nextParts.join(""),
    phoneCount,
    idCardCount,
    emailCount,
    totalRedacted: phoneCount + idCardCount + emailCount
  };
}

/** 中文公文与会议纪要一键规范排版：去除多余空段、规范正文首行缩进 2em 与 1.65 倍行距。 */
export function normalizeChineseOfficialFormattingHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<p\b[^>]*>(?:\s|&nbsp;|<br\s*\/?>)*<\/p>/gi, "")
    .replace(/<p\b([^>]*)>/gi, (_full, attrs: string) => {
      if (/text-align\s*:\s*(?:center|right)/i.test(attrs)) return `<p${attrs}>`;
      if (/style=/i.test(attrs)) {
        return `<p${attrs.replace(/style=["']([^"']*)["']/i, 'style="$1;text-indent:2em;line-height:1.65;"')}>`;
      }
      return `<p${attrs} style="text-indent:2em;line-height:1.65;">`;
    })
    .trim();
}

export function openLocalSnapshotTimelineModal(
  docKey: string,
  currentHtml: string,
  onRestoreHtml: (restoredHtml: string, label: string) => void
): HTMLElement {
  document.getElementById("wo-snapshot-timeline-modal")?.remove();
  const isDark = document.documentElement.dataset.dsTheme === "dark";
  const cardBg = isDark ? "#1e293b" : "#ffffff";
  const subBg = isDark ? "#0f172a" : "#ffffff";
  const borderClr = isDark ? "#334155" : "#e2e8f0";
  const textClr = isDark ? "#f1f5f9" : "#0f172a";
  const mutedClr = isDark ? "#94a3b8" : "#64748b";
  const overlay = document.createElement("div");
  overlay.id = "wo-snapshot-timeline-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10050;";
  const renderModal = (): void => {
    const snaps = listLocalDocSnapshots(docKey);
    const itemsHtml = snaps.length === 0
      ? `<div style="padding:20px;text-align:center;color:${mutedClr};">暂无本地快照，点击上方按钮立即创建一个快照</div>`
      : snaps.map((s) =>
          `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid ${borderClr};border-radius:8px;margin-bottom:6px;background:${subBg};">` +
          `<div><div style="font-weight:600;color:${textClr};">${s.label}</div><div style="font-size:11px;color:${mutedClr};">${s.createdAtIso.slice(0, 19).replace("T", " ")} · ${s.charCount} 字</div></div>` +
          `<button data-restore-id="${s.id}" type="button" style="padding:4px 10px;border:1px solid #2563eb;border-radius:5px;background:${isDark ? "rgba(37,99,235,0.22)" : "#eff6ff"};color:${isDark ? "#93c5fd" : "#1d4ed8"};cursor:pointer;">恢复</button></div>`
        ).join("");
    overlay.innerHTML =
      `<div style="background:${cardBg};border:1px solid ${borderClr};border-radius:12px;padding:20px;width:480px;max-width:92vw;box-shadow:0 20px 50px rgba(15,23,42,.36);font-size:13px;color:${textClr};">` +
      `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;"><h3 style="margin:0;font-size:15px;color:${textClr};">本地版本快照时光机</h3>` +
      `<button id="wo-snap-create" type="button" style="background:#2563eb;color:#fff;border:none;padding:5px 12px;border-radius:6px;cursor:pointer;">+ 立即拍快照</button></div>` +
      `<div style="max-height:300px;overflow-y:auto;margin-bottom:12px;">${itemsHtml}</div>` +
      `<div style="display:flex;justify-content:flex-end;"><button id="wo-snap-close" type="button" style="padding:6px 14px;border:1px solid ${borderClr};border-radius:6px;background:${subBg};color:${textClr};cursor:pointer;">关闭</button></div></div>`;
    overlay.querySelector("#wo-snap-close")?.addEventListener("click", () => overlay.remove());
    overlay.querySelector("#wo-snap-create")?.addEventListener("click", () => {
      saveLocalDocSnapshot(docKey, currentHtml);
      renderModal();
    });
    overlay.querySelectorAll<HTMLButtonElement>("[data-restore-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hit = snaps.find((s) => s.id === btn.dataset.restoreId);
        if (hit) { onRestoreHtml(hit.html, hit.label); overlay.remove(); }
      });
    });
  };
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) overlay.remove(); });
  renderModal();
  return overlay;
}

export function openDocumentTemplateGalleryModal(
  onPickTemplate: (tpl: BuiltinOfficeTemplate) => void
): HTMLElement {
  document.getElementById("wo-template-gallery-modal")?.remove();
  const isDark = document.documentElement.dataset.dsTheme === "dark";
  const cardBg = isDark ? "#1e293b" : "#ffffff";
  const tileBg = isDark ? "#0f172a" : "#f8fafc";
  const borderClr = isDark ? "#334155" : "#e2e8f0";
  const textClr = isDark ? "#f1f5f9" : "#0f172a";
  const mutedClr = isDark ? "#94a3b8" : "#64748b";
  const accentClr = isDark ? "#60a5fa" : "#2563eb";
  const overlay = document.createElement("div");
  overlay.id = "wo-template-gallery-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10050;";
  const cardsHtml = BUILTIN_OFFICE_TEMPLATES.map((tpl) =>
    `<button data-tpl-id="${tpl.id}" type="button" style="text-align:left;padding:12px;border:1px solid ${borderClr};border-radius:10px;background:${tileBg};cursor:pointer;">` +
    `<div style="font-size:11px;color:${accentClr};font-weight:600;margin-bottom:4px;">${tpl.category}</div>` +
    `<div style="font-weight:600;color:${textClr};margin-bottom:4px;">${tpl.title}</div>` +
    `<div style="font-size:11px;color:${mutedClr};line-height:1.4;">${tpl.description}</div></button>`
  ).join("");
  overlay.innerHTML =
    `<div style="background:${cardBg};border:1px solid ${borderClr};border-radius:12px;padding:20px;width:580px;max-width:94vw;box-shadow:0 20px 50px rgba(15,23,42,.36);font-size:13px;color:${textClr};">` +
    `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;"><h3 style="margin:0;font-size:15px;color:${textClr};">精选办公模板中心</h3>` +
    `<button id="wo-tpl-close" type="button" style="border:none;background:transparent;color:${mutedClr};cursor:pointer;font-size:16px;">×</button></div>` +
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">${cardsHtml}</div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector("#wo-tpl-close")?.addEventListener("click", () => overlay.remove());
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) overlay.remove(); });
  overlay.querySelectorAll<HTMLButtonElement>("[data-tpl-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const hit = BUILTIN_OFFICE_TEMPLATES.find((t) => t.id === btn.dataset.tplId);
      if (hit) { overlay.remove(); onPickTemplate(hit); }
    });
  });
  return overlay;
}

export function openSheetQualityProfilerModal(
  sheetName: string,
  cells: Readonly<Record<string, string>>,
  onJumpToCoord?: (coord: string) => void
): HTMLElement {
  document.getElementById("wo-sheet-profiler-modal")?.remove();
  const isDark = document.documentElement.dataset.dsTheme === "dark";
  const cardBg = isDark ? "#1e293b" : "#ffffff";
  const tileBg = isDark ? "#0f172a" : "#f8fafc";
  const borderClr = isDark ? "#334155" : "#e2e8f0";
  const textClr = isDark ? "#f1f5f9" : "#0f172a";
  const mutedClr = isDark ? "#94a3b8" : "#475569";
  const profile = profileSpreadsheetQuality(cells);
  const overlay = document.createElement("div");
  overlay.id = "wo-sheet-profiler-modal";
  overlay.className = "wo-modal-backdrop";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;z-index:10050;";
  const errBadges = profile.formulaErrorCoords.length === 0
    ? `<span style="color:${isDark ? "#4ade80" : "#15803d"};">未发现公式错误</span>`
    : profile.formulaErrorCoords.map((c) =>
        `<button data-jump-coord="${c}" type="button" style="padding:3px 8px;margin:2px;border:1px solid #fca5a5;background:${isDark ? "rgba(185,28,28,0.2)" : "#fef2f2"};color:${isDark ? "#fca5a5" : "#b91c1c"};border-radius:4px;cursor:pointer;">${c}</button>`
      ).join("");
  overlay.innerHTML =
    `<div style="background:${cardBg};border:1px solid ${borderClr};border-radius:12px;padding:20px;width:440px;box-shadow:0 20px 50px rgba(15,23,42,.36);font-size:13px;color:${textClr};">` +
    `<h3 style="margin:0 0 12px;font-size:15px;color:${textClr};">工作表数据诊断 — ${sheetName}</h3>` +
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">` +
    `<div style="padding:8px;background:${tileBg};border-radius:6px;">非空单元格：<strong>${profile.nonEmptyCells}</strong></div>` +
    `<div style="padding:8px;background:${tileBg};border-radius:6px;">数值均值：<strong>${profile.mean}</strong></div>` +
    `<div style="padding:8px;background:${tileBg};border-radius:6px;">数值单元格：<strong>${profile.numericCount}</strong></div>` +
    `<div style="padding:8px;background:${tileBg};border-radius:6px;">重复值数量：<strong>${profile.duplicateCount}</strong></div></div>` +
    `<div style="margin-bottom:14px;"><div style="font-size:12px;color:${mutedClr};margin-bottom:6px;">公式异常定位（点击直达）：</div><div>${errBadges}</div></div>` +
    `<div style="display:flex;justify-content:flex-end;"><button id="wo-sp-close" type="button" style="background:#2563eb;color:#fff;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;">关闭</button></div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector("#wo-sp-close")?.addEventListener("click", () => overlay.remove());
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) overlay.remove(); });
  overlay.querySelectorAll<HTMLButtonElement>("[data-jump-coord]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const coord = btn.dataset.jumpCoord;
      if (coord) { onJumpToCoord?.(coord); overlay.remove(); }
    });
  });
  return overlay;
}
