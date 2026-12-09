// 辅助对话历史扩展的行内 Markdown 解析与视图模型片段产出。
//
// 覆盖：加粗/斜体/删除线/行内代码/链接的解析、未闭合标记的降级、视图模型里的片段产出。
import { describe, expect, it } from "vitest";
import { parseInlineMarkdown, segmentsToPlainText } from "../extension/markdown.mjs";
import { buildSideChatViewModel } from "../extension/viewModel.mjs";

describe("行内 Markdown 解析", () => {
  it("解析加粗、斜体、删除线与行内代码", () => {
    expect(parseInlineMarkdown("**粗体**")).toEqual([{ kind: "strong", text: "粗体" }]);
    expect(parseInlineMarkdown("*斜体*")).toEqual([{ kind: "em", text: "斜体" }]);
    expect(parseInlineMarkdown("~~删除~~")).toEqual([{ kind: "strike", text: "删除" }]);
    expect(parseInlineMarkdown("`代码`")).toEqual([{ kind: "code", text: "代码" }]);
  });

  it("混合正文与多种标记时保持顺序", () => {
    expect(parseInlineMarkdown("前面 **粗体** 后面 `代码`")).toEqual([
      { kind: "text", text: "前面 " },
      { kind: "strong", text: "粗体" },
      { kind: "text", text: " 后面 " },
      { kind: "code", text: "代码" },
    ]);
  });

  it("链接只保留可见文字，不带地址", () => {
    expect(parseInlineMarkdown("看 [文档](https://example.com) 吧")).toEqual([
      { kind: "text", text: "看 " },
      { kind: "link", text: "文档" },
      { kind: "text", text: " 吧" },
    ]);
  });

  it("未闭合的标记按普通文本处理，不吞掉后续正文", () => {
    // 预览被截断时可能只剩半个标记；这时按字面文本显示，不能把后面的内容一起吃掉。
    expect(parseInlineMarkdown("**未闭合")).toEqual([{ kind: "text", text: "**未闭合" }]);
    expect(parseInlineMarkdown("`未闭合")).toEqual([{ kind: "text", text: "`未闭合" }]);
  });

  it("行内代码里的标记字符不被二次解析", () => {
    expect(parseInlineMarkdown("`**不是加粗**`")).toEqual([{ kind: "code", text: "**不是加粗**" }]);
  });

  it("片段能还原成纯文本，供搜索匹配使用", () => {
    const segments = parseInlineMarkdown("**粗体** 与 `代码`");
    expect(segmentsToPlainText(segments)).toBe("粗体 与 代码");
  });
});

describe("视图模型的 Markdown 片段产出", () => {
  const now = 1_750_000_000_000;
  const rawItems = [
    {
      childSessionId: "child_1",
      parentSessionId: "parent_1",
      parentTitle: "主会话 A",
      workspace: { workspacePath: "/Users/dev/project-a" },
      firstQuestion: "**这个端口**是谁跑起来的？",
      lastMessagePreview: "由项目脚本 `scripts/devlocal-vite.sh` 启动。",
      visibleMessageCount: 4,
      createdAt: now - 300_000,
      updatedAt: now - 120_000,
    },
  ];

  it("标题与预览都产出片段，原文仍保留供搜索", () => {
    const model = buildSideChatViewModel({
      locale: "zh-CN",
      focusedSessionId: "parent_1",
      includeEmpty: true,
      phase: "ready",
      errorCode: null,
      nowMs: now,
      rawItems,
    });
    const item = model.items[0];
    expect(item.titleSegments).toEqual([
      { kind: "strong", text: "这个端口" },
      { kind: "text", text: "是谁跑起来的？" },
    ]);
    expect(item.previewSegments).toEqual([
      { kind: "text", text: "由项目脚本 " },
      { kind: "code", text: "scripts/devlocal-vite.sh" },
      { kind: "text", text: " 启动。" },
    ]);
    // 原文保留：搜索按纯文本匹配，不该被标记符干扰。
    expect(item.title).toBe("**这个端口**是谁跑起来的？");
    expect(item.preview).toBe("由项目脚本 `scripts/devlocal-vite.sh` 启动。");
  });

  it("空预览不产出片段", () => {
    const model = buildSideChatViewModel({
      locale: "zh-CN",
      focusedSessionId: null,
      includeEmpty: true,
      phase: "ready",
      errorCode: null,
      nowMs: now,
      rawItems: [{ ...rawItems[0], lastMessagePreview: undefined }],
    });
    expect(model.items[0].previewSegments).toEqual([]);
  });
});
