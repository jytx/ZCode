import { describe, expect, it } from "vitest";
import { extractSelectionSideChatPreview } from "@zcode/services/node";

// 辅助对话摘要提取（docs/plugins/extension-host.md §19）：宿主从本地 SQLite 读到助手回复原文后，
// 摘要要能安全地展示在扩展列表里——剥离划词结构块，且截断不能把 Markdown 标记切成半截
// （半截标记会让界面出现孤立的 ** 或反引号）。

describe("辅助对话摘要提取", () => {
  it("剥离末尾的划词结构块，保留正文", () => {
    const text = [
      "这里为什么报错？",
      "# userselect:",
      "```userselect",
      '[{"text":"EADDRINUSE"}]',
      "```",
    ].join("\n");
    expect(extractSelectionSideChatPreview(text)).toBe("这里为什么报错？");
  });

  it("只有划词时提炼首条选区文本", () => {
    const text = ["# userselect:", "```userselect", '[{"text":"EADDRINUSE"}]', "```"].join("\n");
    expect(extractSelectionSideChatPreview(text)).toBe("[划词] EADDRINUSE");
  });

  it("划词带评论时优先显示评论", () => {
    const text = [
      "# userselect:",
      "```userselect",
      '[{"text":"EADDRINUSE","comment":"这个端口谁占的"}]',
      "```",
    ].join("\n");
    expect(extractSelectionSideChatPreview(text)).toBe("[注释] 这个端口谁占的");
  });

  it("截断落在加粗标记中间时不留下孤立的标记符", () => {
    const preview = extractSelectionSideChatPreview(`**${"长".repeat(200)}**`);
    expect(preview).not.toContain("**");
    expect(preview.endsWith("…")).toBe(true);
  });

  it("截断落在行内代码中间时不留下悬空反引号", () => {
    const preview = extractSelectionSideChatPreview(`前面的文字 \`${"代码".repeat(200)}\``);
    expect(preview).not.toContain("`");
  });

  it("标识符里的下划线与星号不被当成标记删掉", () => {
    const preview = extractSelectionSideChatPreview("调用 snake_case_name 与 a*b 的返回值");
    expect(preview).toContain("snake_case_name");
    expect(preview).toContain("a*b");
  });

  it("成对的标记完整保留", () => {
    expect(extractSelectionSideChatPreview("**加粗** 与 `代码` 都在")).toBe(
      "**加粗** 与 `代码` 都在",
    );
  });
});
