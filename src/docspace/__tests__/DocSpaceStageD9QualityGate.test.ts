import { describe, expect, it } from "vitest";
import ts from "typescript";

interface FsLike {
  readdirSync: (dirPath: string, opts: { withFileTypes: boolean }) => Array<{ name: string; isDirectory: () => boolean }>;
  readFileSync: (filePath: string, encoding: string) => string;
}

interface PathLike {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
}

const MAX_TS_FUNC_EFFECTIVE_LINES = 40;

async function loadNodeModules(): Promise<{ fsMod: FsLike; pathMod: PathLike }> {
  const fsSpec = "node:fs";
  const pathSpec = "node:path";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as unknown as FsLike;
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as unknown as PathLike;
  return { fsMod, pathMod };
}

function collectTsFiles(fsMod: FsLike, pathMod: PathLike, rootDir: string): string[] {
  const results: string[] = [];
  for (const entry of fsMod.readdirSync(rootDir, { withFileTypes: true })) {
    const full = pathMod.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fsMod, pathMod, full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      results.push(full);
    }
  }
  return results;
}

function countNonEmptyNonCommentLines(lines: readonly string[], startLine: number, endLine: number): number {
  let count = 0;
  for (let lineIdx = startLine + 1; lineIdx < endLine; lineIdx++) {
    const trimmed = (lines[lineIdx] ?? "").trim();
    if (trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) {
      count += 1;
    }
  }
  return count;
}

function auditFileWithTypeScriptAST(filePath: string, sourceText: string): string[] {
  const violations: string[] = [];
  if (/\/\/\s*\.\.\.|\/\*\s*省略\s*\*\/|\bTODO\b|\bFIXME\b/.test(sourceText)) {
    violations.push(`${filePath}: forbidden placeholder or TODO comment`);
  }
  const lines = sourceText.split(/\r?\n/);
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);

  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push(`${filePath}:${pos.line + 1} forbidden 'any' type`);
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      violations.push(`${filePath}:${pos.line + 1} forbidden empty catch clause`);
    }
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)) &&
      node.body
    ) {
      const startPos = sf.getLineAndCharacterOfPosition(node.body.getStart(sf));
      const endPos = sf.getLineAndCharacterOfPosition(node.body.getEnd());
      const eff = countNonEmptyNonCommentLines(lines, startPos.line, endPos.line);
      if (eff > MAX_TS_FUNC_EFFECTIVE_LINES) {
        const fnName = node.name ? node.name.getText(sf) : "constructor";
        violations.push(`${filePath}:${startPos.line + 1} function '${fnName}' has ${eff} effective lines (max ${MAX_TS_FUNC_EFFECTIVE_LINES})`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

describe("Stage D9: DocSpace & SDK 全量 TypeScript AST 静态质量门禁", () => {
  it("src/docspace 与 src/sdk 生产源码满足零 any、零空 catch、零占位符且单函数有效代码 <= 40 行", async () => {
    const { fsMod, pathMod } = await loadNodeModules();
    const targets = [
      ...collectTsFiles(fsMod, pathMod, pathMod.resolve("src/docspace")),
      ...collectTsFiles(fsMod, pathMod, pathMod.resolve("src/sdk"))
    ];
    expect(targets.length).toBeGreaterThanOrEqual(13);

    const allViolations: string[] = [];
    for (const file of targets) {
      const content = fsMod.readFileSync(file, "utf8");
      allViolations.push(...auditFileWithTypeScriptAST(file, content));
    }
    expect(allViolations).toEqual([]);
  });
});
