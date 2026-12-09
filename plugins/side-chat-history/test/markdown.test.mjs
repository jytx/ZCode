// 行内 Markdown 解析器的单元测试（extension/markdown.mjs）。
//
// 覆盖：加粗/斜体/删除线/行内代码/链接的解析、未闭合标记的降级、片段还原成纯文本。
// 解析器同时被内联进页面（见 scripts/build-panel.mjs），页面侧的渲染由 page.test.mjs
// 跑构建产物覆盖；这里只测纯函数本身。
import { describe, expect, it } from "vitest";
import { parseInlineMarkdown, segmentsToPlainText } from "../extension/markdown.mjs";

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
    // 摘要可能被截断在半个标记里；这时按字面文本显示，不能把后面的内容一起吃掉。
    expect(parseInlineMarkdown("**未闭合")).toEqual([{ kind: "text", text: "**未闭合" }]);
    expect(parseInlineMarkdown("`未闭合")).toEqual([{ kind: "text", text: "`未闭合" }]);
    expect(parseInlineMarkdown("前面 **未闭合 后面")).toEqual([
      { kind: "text", text: "前面 **未闭合 后面" },
    ]);
  });

  it("行内代码里的标记字符不被二次解析", () => {
    expect(parseInlineMarkdown("`**不是加粗**`")).toEqual([{ kind: "code", text: "**不是加粗**" }]);
  });

  it("空串与纯文本", () => {
    expect(parseInlineMarkdown("")).toEqual([]);
    expect(parseInlineMarkdown("没有标记的文字")).toEqual([
      { kind: "text", text: "没有标记的文字" },
    ]);
  });

  it("片段能还原成纯文本，供搜索匹配使用", () => {
    const segments = parseInlineMarkdown("**粗体** 与 `代码` 和 [链接](https://a.b)");
    expect(segmentsToPlainText(segments)).toBe("粗体 与 代码 和 链接");
  });
});
