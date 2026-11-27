import { defineConfig } from "vitest/config";

/** 单元测试只覆盖与 DOM 无关的排版规则 (固定度量)，在 Node 环境运行。 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    setupFiles: ["./vitest.setup.ts"]
  }
});
