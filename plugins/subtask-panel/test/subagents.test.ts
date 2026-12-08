// 子任务面板扩展的运行时逻辑验证（智能体侧）：主会话派生的子智能体列表。
// 数据来源是父会话的对话行——`kind: "subagent"` 的行带 childSessionId、类型、状态与摘要，
// 这是宿主行级协议里唯一留痕的「父 → 子」关系。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupState, createCall, createContext, resetState, state } from "./helpers.js";

/** @type {any} */
let extensionModule: any;

beforeEach(async () => {
  await resetState();
  extensionModule = await import("../extension.js");
});

afterEach(async () => {
  await cleanupState();
});

describe("子任务面板扩展（智能体侧）", () => {
  it("列出子智能体：从父会话的行里抽 subagent 行", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.rows = [
      { kind: "userInput", rowId: 1 },
      {
        kind: "subagent",
        rowId: 2,
        childSessionId: "sess_sub_1",
        subagentType: "code-reviewer",
        status: "success",
        summaryText: "审出 3 处问题",
        startedAt: 1000,
        endedAt: 2000,
      },
      { kind: "assistantText", rowId: 3 },
      {
        kind: "subagent",
        rowId: 4,
        childSessionId: "sess_sub_2",
        subagentType: "tester",
        status: "running",
        summaryText: "",
        startedAt: 3000,
      },
    ];
    const result = await state.tools.listSubagents.run({}, createCall("sess_parent_1"));

    expect(result.parentSessionId).toBe("sess_parent_1");
    expect(result.subagents).toHaveLength(2);
    expect(result.subagents[0]).toMatchObject({
      childSessionId: "sess_sub_1",
      subagentType: "code-reviewer",
      status: "success",
      summaryText: "审出 3 处问题",
      endedAt: 2000,
    });
    expect(result.subagents[1].status).toBe("running");
    const readCall = state.sessionCalls.find((call) => call.name === "readRows");
    expect((readCall?.input as any).sessionId).toBe("sess_parent_1");
  });

  it("同一子智能体的多行状态取最新（rowId 最大）那条", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.rows = [
      {
        kind: "subagent",
        rowId: 5,
        childSessionId: "sess_sub_1",
        subagentType: "worker",
        status: "success",
        summaryText: "最终结论",
      },
      {
        kind: "subagent",
        rowId: 2,
        childSessionId: "sess_sub_1",
        subagentType: "worker",
        status: "running",
        summaryText: "进行中",
      },
    ];
    const result = await state.tools.listSubagents.run({}, createCall("sess_parent_1"));
    expect(result.subagents).toHaveLength(1);
    expect(result.subagents[0].status).toBe("success");
    expect(result.subagents[0].summaryText).toBe("最终结论");
  });

  it("子智能体的输出经 parentToolCallId 从 toolCall 行关联出来", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.rows = [
      {
        kind: "toolCall",
        rowId: 1,
        toolCallId: "call_agent_1",
        toolName: "Agent",
        status: "success",
        output: { text: "[Subagent hand-back] 子智能体的完整报告正文" },
      },
      {
        kind: "subagent",
        rowId: 2,
        parentToolCallId: "call_agent_1",
        childSessionId: "sess_sub_1",
        subagentType: "Explore",
        status: "success",
        summaryText: "调查某个机制",
      },
    ];
    const result = await state.tools.listSubagents.run({}, createCall("sess_parent_1"));
    expect(result.subagents).toHaveLength(1);
    expect(result.subagents[0].outputText).toContain("子智能体的完整报告正文");
    expect(result.subagents[0].outputTruncated).toBe(false);
  });

  it("对不上 toolCall 的子智能体没有输出可显示", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.rows = [
      {
        kind: "subagent",
        rowId: 2,
        parentToolCallId: "call_agent_missing",
        childSessionId: "sess_sub_1",
        subagentType: "worker",
        status: "running",
        summaryText: "还在跑",
      },
    ];
    const result = await state.tools.listSubagents.run({}, createCall("sess_parent_1"));
    expect(result.subagents[0].outputText).toBeNull();
  });

  it("没有打开会话时返回空列表而不是报错", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    const result = await state.tools.listSubagents.run({}, createCall(null));
    expect(result.parentSessionId).toBeNull();
    expect(result.subagents).toEqual([]);
  });

  it("父会话没有子智能体时返回空列表", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.rows = [{ kind: "userInput", rowId: 1 }];
    const result = await state.tools.listSubagents.run({}, createCall("sess_parent_1"));
    expect(result.subagents).toEqual([]);
    expect(result.truncated).toBe(false);
  });
});
