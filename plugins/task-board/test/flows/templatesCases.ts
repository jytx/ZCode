// 文案模板的用例：两种子会话的 prompt（templates.mjs 的 buildClaimPrompt 与 buildRefinePrompt）。
//
// prompt 是扩展与模型之间的接口，这里只核对「必须交代清楚的每一件事都在、先后次序也对」，
// 不逐字比对整篇：措辞可以调整，漏掉一条要求才是问题。
import { describe, expect, it } from "vitest";
import { buildClaimPrompt, buildRefinePrompt } from "../../extension/flows/templates.mjs";
import type { PromptInput } from "../../extension/flows/templates.mjs";
import { makeBrief, taskWith } from "../helpers.js";
import type { Task } from "../../core/types.mjs";
import { FULL_COLON, expectPure } from "./support.js";

/** 一条内容齐全的任务，作为各种改动的底。 */
const TASK: Task = taskWith("T-0000001", {
  type: "bug",
  title: "修复登录超时",
  priority: "high",
});

/** 造一个 prompt 入参：默认带 brief、没有摘录。 */
function promptInput(patch: Partial<PromptInput>): PromptInput {
  return {
    typeLabel: "缺陷",
    parentTitle: "实现登录模块",
    task: TASK,
    brief: makeBrief("大前提的文字", "方案结论的文字"),
    excerpt: "",
    ...patch,
  };
}

/** 断言这些片段在 text 里都存在，并且按给出的先后次序出现。 */
function expectInOrder(text: string, ...parts: readonly string[]): void {
  let cursor = -1;
  for (const part of parts) {
    const found = text.indexOf(part, cursor + 1);
    expect(found, `应当按顺序出现：${part}`).toBeGreaterThan(cursor);
    cursor = found;
  }
}

describe("文案模板 · 子任务的 prompt", () => {
  it("依次是身份、背景、任务、验收标准、工作要求、回复格式六段；调用前后入参不变", async () => {
    const input = promptInput({});
    const text = await expectPure(() => buildClaimPrompt(input), input);
    expectInOrder(
      text,
      "任务看板派出的执行者",
      "只负责下面这一个任务",
      "## 背景",
      "## 任务",
      "## 验收标准",
      "## 工作要求",
      "## 回复格式",
    );
  });

  it("有 brief 时背景写大前提与方案结论，不放摘录", async () => {
    const text = buildClaimPrompt(promptInput({ excerpt: "不该出现的摘录" }));
    expectInOrder(text, "## 背景", "### 大前提", "大前提的文字", "### 方案结论", "方案结论的文字");
    expect(text).not.toContain("自动摘录");
    expect(text).not.toContain("不该出现的摘录");
  });

  it("没有 brief 时背景放摘录，并注明这是从主任务自动摘录的片段", async () => {
    const text = buildClaimPrompt(promptInput({ brief: null, excerpt: "主任务最近的一条回复" }));
    expectInOrder(text, "## 背景", "自动摘录的片段", "主任务最近的一条回复", "## 任务");
    expect(text).not.toContain("### 大前提");
  });

  it("没有 brief、主任务也没有可摘录的回复时写明这一点", () => {
    const text = buildClaimPrompt(promptInput({ brief: null, excerpt: "" }));
    expect(text).toContain("主任务最近没有可摘录的回复");
  });

  it("任务小节写编号、分类、优先级、标题与所属主任务的会话链接", () => {
    const text = buildClaimPrompt(promptInput({}));
    expectInOrder(
      text,
      "## 任务",
      `编号${FULL_COLON}T-0000001`,
      `分类${FULL_COLON}缺陷`,
      `优先级${FULL_COLON}高`,
      `标题${FULL_COLON}修复登录超时`,
    );
    expect(text).toContain(`所属主任务${FULL_COLON}[实现登录模块](zcode-session:sess_parent_1)`);
  });

  it("优先级三档都写成中文", () => {
    const priorityOf = (priority: "high" | "medium" | "low"): string =>
      buildClaimPrompt(promptInput({ task: taskWith("T-0000001", { priority }) }))
        .split("\n")
        .find((line) => line.startsWith(`优先级${FULL_COLON}`)) ?? "";
    expect(priorityOf("high")).toBe(`优先级${FULL_COLON}高`);
    expect(priorityOf("medium")).toBe(`优先级${FULL_COLON}中`);
    expect(priorityOf("low")).toBe(`优先级${FULL_COLON}低`);
  });

  it("详细说明为空时写明按标题理解、可只读查看主任务，并给出指向主任务的会话链接", () => {
    const text = buildClaimPrompt(promptInput({}));
    expectInOrder(
      text,
      "详细说明",
      "暂无",
      "按标题理解",
      "只读查看",
      "(zcode-session:sess_parent_1)",
      "## 验收标准",
    );
  });

  it("详细说明有内容时原样给出，验收标准也原样给出", () => {
    const task = taskWith("T-0000001", {
      details: "第一步复现，第二步修复。",
      acceptance: "超时后 3 秒内回到登录页",
    });
    const text = buildClaimPrompt(promptInput({ task }));
    expectInOrder(
      text,
      "详细说明",
      "第一步复现，第二步修复。",
      "## 验收标准",
      "超时后 3 秒内回到登录页",
      "## 工作要求",
    );
  });

  it("验收标准为空时写明自行确定什么算完成，并要求说明怎样验证", () => {
    const text = buildClaimPrompt(promptInput({}));
    expectInOrder(text, "## 验收标准", "没有给出验收标准", "## 工作要求");
  });

  it("工作要求：在项目目录内工作并遵守 AGENTS.md、不等用户回答、无法推进时写清阻塞原因后结束、文档同步、做完自己验证", () => {
    const text = buildClaimPrompt(promptInput({}));
    const requirements = text.slice(text.indexOf("## 工作要求"), text.indexOf("## 回复格式"));
    expect(requirements).toContain("在当前项目目录内工作");
    expect(requirements).toContain("AGENTS.md");
    expect(requirements).toContain("不要停下来等用户回答");
    expect(requirements).toContain("把阻塞原因写清楚");
    expect(requirements).toContain("文档同步");
    expect(requirements).toContain("行为有变化");
    expect(requirements).toContain("没有可更新的文档");
    expect(requirements).toContain("做完要自己验证");
  });

  it("回复格式：最后一条回复必须含「执行结果」与「文档更新」两个小节，并各给一个格式示例", () => {
    const text = buildClaimPrompt(promptInput({}));
    expect(text).toContain("最后一条回复必须包含");
    expectInOrder(
      text,
      "### 执行结果",
      "<做了什么、结论如何、遗留事项>",
      "示例",
      "### 文档更新",
      "- <文档路径>",
      "示例",
      "docs/auth.md",
    );
  });

  it("主任务标题带方括号或换行时不会破坏会话链接", () => {
    const text = buildClaimPrompt(promptInput({ parentTitle: "实现[登录]\n模块" }));
    expect(text).toContain(`所属主任务${FULL_COLON}[实现登录 模块](zcode-session:sess_parent_1)`);
  });

  it("主任务标题为空时链接文字退回成「主任务」", () => {
    const text = buildClaimPrompt(promptInput({ parentTitle: "" }));
    expect(text).toContain(`所属主任务${FULL_COLON}[主任务](zcode-session:sess_parent_1)`);
  });
});

describe("文案模板 · 扩写会话的 prompt", () => {
  it("说明它只负责把任务写成可以直接执行的详细说明，不执行任务；调用前后入参不变", async () => {
    const input = promptInput({});
    const text = await expectPure(() => buildRefinePrompt(input), input);
    expect(text).toContain("唯一工作");
    expect(text).toContain("写成一份可以直接执行的详细说明");
    expect(text).toContain("不执行这个任务");
  });

  it("要求详细说明覆盖目标、范围、涉及模块与文件的线索、验收标准、注意事项", () => {
    const text = buildRefinePrompt(promptInput({}));
    expectInOrder(text, "目标", "范围", "涉及模块与文件的线索", "验收标准", "注意事项");
  });

  it("不修改任何文件，不运行会改动东西的命令", () => {
    const text = buildRefinePrompt(promptInput({}));
    expect(text).toContain("不要修改任何文件");
    expect(text).toContain("不要运行会改动东西的命令");
    expect(text).toContain("只做只读查看");
  });

  it("只输出详细说明的正文，不加「好的」「以下是」之类的前后缀", () => {
    const text = buildRefinePrompt(promptInput({}));
    expectInOrder(text, "## 输出格式", "只输出详细说明的正文", "「好的」「以下是」");
  });

  it("背景与任务小节和执行者的 prompt 一致；详细说明为空时点明这是要补全的部分", () => {
    const text = buildRefinePrompt(promptInput({}));
    expectInOrder(
      text,
      "### 大前提",
      "大前提的文字",
      "### 方案结论",
      "方案结论的文字",
      "## 任务",
      "这正是需要你补全的部分",
    );
  });

  it("不包含执行者才有的工作要求与回复格式", () => {
    const text = buildRefinePrompt(promptInput({}));
    expect(text).not.toContain("## 工作要求");
    expect(text).not.toContain("## 回复格式");
    expect(text).not.toContain("做完要自己验证");
  });
});
