# web-office

纯本地离线运行的 Web 版 Office 办公套件，包含 **文字（Writer）**、**电子表格（ET）**、**演示文稿（WPP）** 与 **PDF 阅读批注** 四大组件，全部在浏览器内基于严格模式 TypeScript 实现，不依赖云端文档服务。

## 四大组件核心能力

- **文字（Writer & Typo）**：对齐中文 `Normal.dotm` 版心与 44 行文档网格的逐字度量与物理分页引擎（`src/engines/typo/`），默认进入纸张页面视图原位编辑；支持避头尾、标点挤压、中西文间距、多栏、竖排、长表格跨页拆行重复表头、图文环绕、修订批注、公文版式、`<m:oMath>` 公式、SmartArt、通用域代码、`.docx` 高保真双向读写与原生矢量 `%PDF-1.4` 导出。
- **电子表格（ET）**：稀疏矩阵存储、RPN 逆波兰公式编译与 DAG 依赖求值、450+ 内置函数、动态数组溢出区（`#SPILL!`）、数据透视表与切片器、条件格式数据条/色阶、冻结窗格、单变量求解、打印区域与顶端重复标题行、多页物理打印预览、`.xlsx` 双向读写与原生矢量 `%PDF-1.4` 导出。
- **演示文稿（WPP）**：多版式幻灯片与母版配置、舞台自由图层编排与对齐分布、6 种 CSS3/3D 物理转场动画、全屏放映排练计时器、演讲者激光笔与荧光笔涂鸦、`.pptx` 双向读写与多页横向原生矢量 `%PDF-1.4` 导出。
- **PDF 阅读与转换**：单页/双页/连续视图、文本检索高亮、高亮/下划线/图章/签名/自由文字填写批注、斜向页面水印、批注汇总报告导出、按页码范围拆分提取与本地合并、页面转图片及一键转文字/表格/演示文档。

## 开发、验证与构建

```bash
npm install
npm run dev            # 启动本地开发服务器 (http://localhost:8080/)
npm run typecheck      # TypeScript strict 全量类型检查
npm test               # 运行全量 Vitest 单元测试
npx playwright test    # 运行全量 Playwright 浏览器端到端测试 (需 Node 22 与本机 Chrome)
npm run build          # 生产无环分包构建，输出至 dist/web/
npm run preview        # 本地预览生产分包产物 (http://localhost:8080/)
docker compose up --build  # 容器化构建与 Nginx 静态部署 (端口 8080)
```

## 仓库不包含的本机目录

以下本机资源与生成产物已配置在 `.gitignore` 中，不纳入 Git 仓库：

- `reverse/`：本机离线界面图标、随包字体与词典等静态资源目录；
- `tools/`：生成外壳数据包等用途的本机辅助脚本；
- `dist/`：编译生成的外壳数据包 `dist/shell_bundle.json` 与生产构建产物 `dist/web/`；
- `Fonts/`：本机可选授权字体目录（仅开发/预览模式按需加载，不打入构建产物与镜像）。
