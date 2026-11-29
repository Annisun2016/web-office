## 变更说明 / Summary

- 说明本次 PR 解决的问题或新增的能力。
- 关联 Issue：`Closes #`（如有）

## 变更类型 / Type of Change

- [ ] Bug 修复 (Bug fix)
- [ ] 新功能 (New feature)
- [ ] 重构或性能优化 (Refactor / Performance)
- [ ] 文档或配置更新 (Docs / Chore)

## 自检清单 / Checklist

- [ ] `npm run build` 零错误通过
- [ ] `npm test` 全部套件与 AST 质量门禁通过（单函数 ≤ 40 行、零 `any`、零空 `catch`）
- [ ] 如涉及 Go 后端，已通过 `cd server && go test -race ./...`
- [ ] 已为关键改动补充对应的单元测试或回归测试
