// 回归：面板上的几处接线（评审发现 16、17，以及设置页的文案缺键）。
//
// 页面脚本跑在宿主沙箱里（一个内联脚本的 HTML 文件），插件没有 DOM 测试环境，
// 所以这里锁住关键的几行接线：源文件里必须还有那一句，改错了会立刻失败。
// 产物（ui/board.html、ui/settings.html）由 scripts/build-panels.mjs 从这些源文件生成，改了源文件要重新构建。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TEXTS } from "../../extension/texts.mjs";
import { cleanupState, resetState } from "../helpers.js";

/** 插件根目录（本文件在 test/regressions/ 下，往上两层）。 */
const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * 读插件里的一个源文件。
 * @param relativePath 相对插件根目录的路径
 * @returns 文件内容
 */
async function readSource(relativePath: string): Promise<string> {
  return readFile(join(PLUGIN_ROOT, relativePath), "utf8");
}

describe("回归 · 面板的接线", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("主任务会话读不到时也有重试按钮：能清掉这个标记的工具本来就在（评审发现 16）", async () => {
    const source = await readSource("ui/scripts/board-view.mjs");
    // 「汇报无法送达」与「会话读不到」两种情况都要给重试入口。
    expect(source).toContain("if (parent.unreachable || parent.missing)");
    expect(source).toContain('actionButton("retry-parent"');
  });

  it("面板上有「授权」按钮，调的是 requestGrant 工具（评审发现 17）", async () => {
    const template = await readSource("ui/board.template.html");
    expect(template).toContain('id="grant"');
    const core = await readSource("ui/scripts/board-core.mjs");
    expect(core).toContain('call("requestGrant"');
    const chrome = await readSource("ui/scripts/board-chrome.mjs");
    expect(chrome).toContain("base.requestGrant()");
  });

  it("设置页的空态文案在设置文案包里，而且有兜底：首帧取不到文案时不会把键名当文案显示", async () => {
    expect(TEXTS.zh.settings.noTypes).toBeTruthy();
    expect(TEXTS.en.settings.noTypes).toBeTruthy();
    // 兜底文案表（页面在文案包到达之前就用它）：少了这条，首帧会把键名「noTypes」显示出来。
    const shared = await readSource("ui/scripts/common/shared.mjs");
    const fallback = /FALLBACK_TEXTS\s*=\s*\{([\s\S]*?)\n\s*\}/.exec(shared);
    expect(fallback, "页面里要有 FALLBACK_TEXTS 兜底文案表").not.toBeNull();
    expect(fallback?.[1]).toContain("noTypes");
  });
});
