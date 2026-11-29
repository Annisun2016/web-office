# 参与贡献指南 (Contributing)

感谢您关注并参与 **Web Office** 的开发！无论是修复缺陷、完善文档格式兼容性、优化排版引擎，还是改进文档与翻译，我们都非常欢迎。

## 开发环境准备

- **Node.js**：推荐 `22.x`（`>= 18.20`）
- **Go**（涉及协作后端时）：`1.22+`

```bash
# 安装依赖（国内网络推荐使用 npmmirror 加速）
npm install --registry=https://registry.npmmirror.com

# 启动纯前端开发服务 (http://localhost:8080)
npm run dev

# 或一键启动全栈协作服务 (前端 8080 + Go 后端 8090)
npm run start:all
```

## 代码规范与质量门禁

本项目通过静态 AST 测试强制执行以下工程规范：

1. **TypeScript 严格模式**：`strict: true`，禁止使用 `any`。
2. **函数粒度控制**：单个函数有效代码行数不超过 40 行，超出时请拆分为职责单一的辅助函数。
3. **显式错误处理**：禁止空 `catch {}`，所有 I/O 与网络操作需具备清晰错误上下文。
4. **Go 后端规范**：穷尽 `error` 处理，所有并发逻辑必须通过 `go test -race ./...`。

## 提交前验证

发起 Pull Request 前，请确保在本地通过以下全部校验：

```bash
npm run build              # TypeScript 类型检查 + Vite 生产分包构建
npm test                   # 运行全部 Vitest 单元测试与 AST 质量门禁
cd server && go test -race ./...  # 涉及后端改动时运行 Go 竞态测试
```

## 开源许可说明

向本仓库提交的代码贡献将依据项目根目录的 [AGPL-3.0](./LICENSE) 协议发布。
