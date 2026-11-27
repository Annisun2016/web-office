import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

export interface StableBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function sameBox(a: StableBox, b: StableBox): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * 等待元素的盒模型稳定后返回：连续两次读到相同的坐标才算稳定。
 * 页面视图的字形是 line-height:0 的绝对定位元素，高度为 0；排版完成后位置仍可能变化（字体加载后重排），
 * 所以不能在 data-ready 之后立即取坐标，也不能用 toBeVisible 判断字形（空盒子会被判为不可见）。
 */
export async function stableBox(locator: Locator, timeout = 10_000): Promise<StableBox> {
  let prev: StableBox | null = null;
  let stable: StableBox | null = null;
  await expect
    .poll(
      async () => {
        const box = await locator.first().boundingBox();
        stable = box && prev && sameBox(box, prev) ? box : null;
        prev = box;
        return stable !== null;
      },
      { timeout, intervals: [50, 100, 200] }
    )
    .toBe(true);
  return stable as unknown as StableBox;
}

/**
 * 根目录 Fonts/ 存放从 Windows 拷贝的授权字体 (SimSun、Calibri 等)，不随仓库分发。
 * 依赖原版字体的断言与截图基线只在这些字体存在时执行。
 */
export const HAS_LICENSED_FONTS =
  existsSync(resolve(process.cwd(), "Fonts/simsun.ttc")) && existsSync(resolve(process.cwd(), "Fonts/calibri.ttf"));

/** 打开实验页并等待排版完成，返回页面写入 #typo-report 的 JSON。 */
export async function openLabReport<T>(page: Page, path: string): Promise<T> {
  await page.goto(path);
  await page.waitForSelector('body[data-typo-lab-ready="1"]');
  const text = await page.locator("#typo-report").textContent();
  if (!text) throw new Error(`${path} 没有输出 #typo-report`);
  return JSON.parse(text) as T;
}
