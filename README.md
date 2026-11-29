<div align="center">

# Web Office

**现代化、离线优先、全栈可协作的开源浏览器办公套件**

文字处理 · 电子表格 · 演示文稿 · PDF 光栅渲染与批注 · 团队文档协作空间

<p>
  <strong>简体中文</strong> | <a href="./README_EN.md">English</a> •
  <a href="https://annisun2016.github.io/web-office/">在线体验 (Live Demo)</a>
</p>

<p>
  <a href="https://github.com/Annisun2016/web-office/actions/workflows/ci.yml"><img src="https://github.com/Annisun2016/web-office/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://annisun2016.github.io/web-office/"><img src="https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0EA5E9?style=flat-square&logo=githubpages&logoColor=white" alt="Live Demo" /></a>
  <img src="https://img.shields.io/badge/TypeScript-5.6%20Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-5.4-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/Go-Backend%20Collab-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Go" />
  <img src="https://img.shields.io/badge/Vitest-265%20Suites%20%7C%201405%20Passed-16A34A?style=flat-square&logo=vitest&logoColor=white" alt="Tests" />
  <img src="https://img.shields.io/badge/PDF.js-Raster%20Engine-DC2626?style=flat-square" alt="PDF.js" />
  <img src="https://img.shields.io/badge/i18n-简体中文%20%7C%20English-F59E0B?style=flat-square" alt="i18n" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-7C3AED?style=flat-square" alt="License" /></a>
</p>

<p>
  <a href="#核心亮点">核心亮点</a> •
  <a href="#四大办公组件">四大组件</a> •
  <a href="#文档协作空间">协作空间</a> •
  <a href="#格式兼容矩阵">格式兼容</a> •
  <a href="#系统架构">系统架构</a> •
  <a href="#快速开始">快速开始</a> •
  <a href="#质量与测试">质量与测试</a> •
  <a href="#开源协议">开源协议</a>
</p>

</div>

---

## 核心亮点

| 特性 | 说明 |
| :--- | :--- |
| **四大核心组件一体** | 浏览器内原生运行 **文字（Writer）**、**电子表格（ET）**、**演示文稿（WPP）** 与 **PDF 阅读批注**，支持多文档标签页并行编辑。 |
| **自研中文排版内核** | 内置 twips 物理度量与分页引擎（`TypoLib`），原生支持中文避头尾、标点挤压、中西文混排间距、竖排、多栏、脚注与公文版式。 |
| **全格式双向保真** | 完整覆盖 `.docx` / `.xlsx` / `.pptx` / `.pdf` 与旧版 `.doc` / `.xls` / `.ppt` 编解码，支持标准 OOXML 图表、修订、动画、动态数组与原生 PDF 大纲/批注。 |
| **离线优先 + 实时协作** | 支持纯本地 IndexedDB 持久化与增量 Diff/Patch 撤销栈；内置 Go 协作后端，提供 WebSocket + CRDT 并发收敛、OpLog 断线重放与细粒度权限管控。 |

---

## 四大办公组件

### 1. 文字处理（Writer & TypoLib）
- **所见即所得物理分页**：基于 `Normal.dotm` 版心与文档网格逐字排版，支持页面视图、Web 版式、大纲视图、阅读模式、护眼绿与深色主题。
- **深度排版与表格**：中文避头尾（Kinsoku）、孤行/寡行控制、图文环绕、长表格跨页拆行与重复表头、跨页接缝边框、合并/拆分单元格及表格安全递归公式（`SUM` / `PRODUCT` / `AVERAGE` / `MAX` / `MIN` / `COUNT` / `ABS` / `ROUND` / `INT` 与四向快算）。
- **审阅与长文档**：字符级 `<w:rPrChange>` 与段落级 `<w:pPrChange>` 格式修订、插入/删除修订追踪、批注、自动目录（TOC 跨页续排 + 大纲编号联动）、脚注/尾注、`<m:oMath>` 数学公式、SmartArt 与通配符/按格式查找替换。

### 2. 电子表格（Spreadsheets / ET）
- **高性能计算引擎**：AST 公式求值、450+ 内置函数、动态数组溢出（`#SPILL!`）、`LET` / `LAMBDA`、Gauss-Seidel 循环迭代求解、易失函数 `F9` 强制刷新与跨表引用重写。
- **高效网格交互**：支持 10,000 行动态容量、冻结窗格、`Shift+Click` 与 `Ctrl/Cmd+Click` 离散多选区（支持名称框多区域直达与全量批处理）、3 关键字自定义排序、单行合并格随行排序、条件格式优先级与 `stopIfTrue`、数据验证与数据透视表（`SUM` / `COUNT` / `AVERAGE` / `MAX` / `MIN` / `PRODUCT`）。
- **打印与互通**：打印区域与顶端重复标题行、多页物理打印预览、`.xlsx`（含动态数组 `xl/metadata.xml`）与 `.xls`（BIFF8 多表、UTF-16LE 中文表名、合并格、列宽、长 SST `CONTINUE` 分片）双向读写。

### 3. 演示文稿（Presentation / WPP）
- **母版与画布编排**：幻灯片母版视图与样式继承链、16:9 ↔ 4:3 等比缩放重排、8 方向逆变换缩放手柄、组合对象整体缩放与绕中心旋转、框选多选、智能对齐吸附参考线、点阵网格线与中心参考线、图层格式刷（`Ctrl/Cmd+Shift+C/V`）。
- **动效与放映体验**：支持淡出、推入、擦除、劈裂、缩放、立方体与 `Morph` 平滑切换过渡；支持单击/同时/之后多步动画编排；全屏放映、演讲者视图（含计时器、备注与下一张微缩布局预览）、激光笔、荧光笔涂鸦与排练计时。
- **结构化管理**：左侧缩略图图层微缩预览、分节（Section）折叠/计数与双击内联重命名、多系列簇状柱状图与折线图、`.pptx` 主题/占位符/动画/过渡双向读写。

### 4. PDF 阅读、光栅渲染与批注
- **双引擎高保真渲染**：集成 `pdfjs-dist` 异步光栅化渲染引擎（自动独立 Worker 分包），精准还原嵌入字体、CMYK 色彩、矢量图形与扫描件；无 Worker 或新建文档场景自动平滑回退自研 Canvas 2D 矢量渲染层。
- **原生标准批注与大纲**：支持高亮、下划线、删除线、便签、自由文本、印章、手写签名与墨迹批注，双向读写 ISO 32000 标准 `/Annots` 批注字典与 `/Outlines` 书签大纲树。
- **实用 PDF 工具箱**：AcroForm 表单域按 `/Rect` 定位填写、全文查找高亮与 `Ctrl/Cmd+G` 跳页、单页/双页视图、加密 PDF 密码解锁、页面拆分/合并/旋转/水印、离线 OCR 与一键转为文字/表格/演示文档。

---

## 文档协作空间

内置企业级全栈协作模块（`src/docspace/` + `server/`）：

- **实时协同与离线容错**：WebSocket 双向通信 + 前端 LWW 单元格 CRDT 冲突收敛与远端光标存在感（Presence）追踪；Go 后端持久化 `collab_ops_log` 并自动补齐权威 CRDT 时间戳与站点元数据，支持断线重连增量重放。
- **房间与细粒度权限**：支持个人空间、协作房间、表单收集、虚拟数据室（VDR）与外链分享；细粒度角色门禁覆盖 **完全编辑 / 仅审阅 / 仅批注 / 仅填表 / 仅自定义筛选 / 只读**，配合动态防泄密水印与下载/打印拦截。
- **版本与安全**：历史版本快照预览与回滚、并发保存版本冲突保护弹窗、IndexedDB 多窗口并发写入保护。

---

## 格式兼容矩阵

| 格式 | 导入解析 | 在线编辑 | 导出保存 | 核心保真能力 |
| :--- | :---: | :---: | :---: | :--- |
| **`.docx`** | ✅ | ✅ | ✅ | 样式/分页/表格/公式/DrawingML 图表/页眉页脚/字符与段落格式修订 |
| **`.xlsx`** | ✅ | ✅ | ✅ | 多表/公式/样式/合并格/条件格式/数据验证/批注/透视表/动态数组 `metadata.xml` |
| **`.pptx`** | ✅ | ✅ | ✅ | 多版式母版占位符/主题色/形状组合/备注/标准 `<p:timing>` 动画与 `Morph` 过渡 |
| **`.pdf`** | ✅ | ✅ | ✅ | PDF.js 光栅渲染/原生 `/Outlines` 书签与 `/Annots` 批注双向读写/增量保存/表单 |
| **`.doc` / `.xls` / `.ppt`** | ✅ | ✅ | ✅ | OLE2/CFBF 复合文档、BIFF8 多表与长 SST 分片、内嵌图片与 `SlideListWithText` |

---

## 系统架构

```mermaid
flowchart TB
    subgraph Client["前端浏览器引擎 (TypeScript Strict + Vite)"]
        Shell["多标签主壳层 & 中英双语 Ribbon / 命令面板"]
        Writer["Writer & TypoLib\n物理分页排版内核"]
        ET["ET 表格引擎\nAST 公式 + 透视表"]
        WPP["WPP 演示引擎\n母版/图层/动画放映"]
        PDF["PDF 引擎\nPDF.js 光栅 + 原生对象图"]
        Codec["文档编解码层\nDOCX / XLSX / PPTX / PDF / OLE2"]
        Persist["增量 Diff/Patch 撤销栈 & IndexedDB 多窗同步"]
        CRDT["前端 CRDT 冲突收敛 & Presence 追踪"]
    end

    subgraph Server["Go 协作后端 (server/)"]
        API["HTTP REST API\nVFS / 房间 / 权限 / 版本"]
        Hub["WebSocket CollabHub\nCRDT 元数据注入 & OpLog 重放"]
        DB["PostgreSQL / 本地存储\nfiles / versions / collab_ops_log"]
    end

    Shell --> Writer & ET & WPP & PDF
    Writer & ET & WPP & PDF --> Codec
    Shell --> Persist
    Shell <--> CRDT
    CRDT <--> Hub
    Shell <--> API
    API & Hub --> DB
```

---

## 快速开始

### 环境要求
- **Node.js**：推荐 `22.x`（`>= 18.20` 可运行构建与开发）
- **Go**（可选，仅全栈协作模式需要）：`1.22+`
- **Docker**（可选，容器化一键部署）

### 1. 本地纯前端模式（离线办公）

```bash
# 安装依赖（国内网络推荐使用 npmmirror 加速）
npm install --registry=https://registry.npmmirror.com

# 启动开发服务器 -> http://localhost:8080/
npm run dev
```

### 2. 全栈协作模式（前端 + Go 协作后端）

```bash
# 一键启动前端 (8080) 与 Go DocSpace 协作后端 (8090)
npm run start:all
```

### 3. 生产构建与 Docker 部署

```bash
# 类型检查与生产分包构建（输出至 dist/web/）
npm run build

# 本地预览生产构建产物
npm run preview

# Docker Compose 容器化构建与部署 (端口 8080)
docker compose up --build

# 含 PostgreSQL 持久化数据库的完整容器栈
docker compose -f docker-compose.postgres.yml up --build
```

---

## 高频快捷键

| 快捷键 | 作用域 | 功能说明 |
| :--- | :--- | :--- |
| `⌘/Ctrl + Shift + P` | 全局 | 打开全局快捷命令面板 |
| `F1` | 全局 | 打开双语快捷键速查面板 |
| `⌘/Ctrl + S` / `Shift + S` | 全局 | 快速保存 / 另存为 |
| `Ctrl + Tab` / `⌘/Ctrl + W` | 全局 | 循环切换 / 关闭文档标签页 |
| `⌘/Ctrl + K` | 文字 / 表格 / 演示 | 插入超链接 |
| `⌘/Ctrl + Shift + V` | 文字 / 演示 | 格式刷粘贴 / 无格式纯文本粘贴 |
| `F4` / `F9` / `Ctrl + ;` | 表格 | 切换绝对引用 / 刷新易失公式 / 插入当前日期 |
| `Ctrl/Cmd + Click` | 表格 | 追加离散多选区 |
| `F5` / `Shift + F5` | 演示 | 从头 / 从当前页开始全屏放映 |
| `⌘/Ctrl + G` / `Space` | PDF | 跳转到指定页码 / 翻页 |

---

## 质量与测试

本项目实行严格的工程质量门禁（静态 AST 扫描强制要求：单函数有效代码 ≤ 40 行、零 `any`、零空 `catch`、零占位省略）：

```bash
npm run typecheck          # TypeScript strict 全量静态类型检查
npm test                   # 运行全部 265 个 Vitest 测试套件 (1,405 项用例 + AST 质量门禁)
npx playwright test        # 运行 Playwright 浏览器端到端回归测试
cd server && go test ./... # 运行 Go 后端单元测试、质量门禁与全栈集成测试
```

---

## 项目目录结构

```text
web-office/
├── src/
│   ├── main.ts                # 主应用入口、多标签生命周期与全局快捷键调度
│   ├── components/            # Ribbon 菜单、命令面板、悬浮工具条与主题交互套件
│   ├── engines/               # 四大核心引擎 (Writer / ET / WPP / PDF) 与全格式编解码器
│   │   ├── docx/              # OOXML WordprocessingML 双向导入导出内核
│   │   ├── typo/              # 自研 twips 物理分页与中文排版内核
│   │   ├── et-functions/      # 450+ 电子表格函数库
│   │   └── __tests__/         # 265 个 Vitest 自动化测试与 AST 质量门禁套件
│   ├── docspace/              # 文档协作空间前端、权限门禁与 CRDT 协作桥
│   ├── i18n/                  # 简体中文 / English 双语国际化词条
│   └── styles/                # 浅色 / 护眼绿 / 深色主题样式系统
├── server/                    # Go 协作空间后端 (HTTP API、WebSocket CollabHub、SQL 迁移)
├── e2e/                       # Playwright 端到端浏览器自动化测试
├── scripts/                   # 本地全栈启动与构建脚本
├── Dockerfile                 # 多阶段生产容器镜像配置
└── docker-compose.yml         # 一键部署编排文件
```

---

## 参与贡献

欢迎提交 Issue 与 Pull Request！详见 [贡献指南 (CONTRIBUTING.md)](./CONTRIBUTING.md) 与 [安全策略 (SECURITY.md)](./SECURITY.md)。提交前请确保本地通过以下检查：

1. `npm run build` 零 TypeScript 与打包错误；
2. `npm test` 全部 265 套件绿灯通过（含 AST 质量门禁）；
3. 如涉及 Go 后端修改，请同时确保 `cd server && go test ./...` 通过。

---

## 开源协议

本项目采用 **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)** 开源协议发布：

- **允许**：个人与企业自由使用、学习、修改与私有部署。
- **要求**：若您对本项目进行修改并通过网络对外提供服务（如 Web / SaaS），须依据 AGPL-3.0 协议以相同协议开源全部修改后的源代码，并保留原始版权与许可声明。
- **商业授权**：如需闭源集成、去除 AGPL 传染条款或进行商业产品二次封装分发，请联系项目作者获取独立商业授权。
