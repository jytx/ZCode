// 子任务面板扩展的运行时逻辑验证（子任务侧）：用 mock 的扩展上下文跑通
// 「新建 → 列表 → 派活 → 打开」链路。
// 验证对象是插件自身（插件不参与宿主构建，测试用独立 vitest 配置跑：
// `npx vitest run --config plugins/subtask-panel/vitest.config.ts`）。
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("子任务面板扩展（子任务侧）", () => {
  it("激活时注册子任务与智能体两个视图", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    expect(ctx.views.register).toHaveBeenCalledTimes(2);
    expect(state.registeredViews).toEqual(["subtasks", "subagents"]);
    expect(Object.keys(state.tools).sort()).toEqual([
      "forkChildSession",
      "getTexts",
      "listChildSessions",
      "listSubagents",
      "openChildSession",
      "sendToChildSession",
    ]);
  });

  it("文案按宿主语言与视图下发", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    const subtasks = await state.tools.getTexts.run(
      { view: "subtasks" },
      createCall("sess_parent_1"),
    );
    expect(subtasks.language).toBe("zh");
    expect(subtasks.texts.title).toBe("子任务");
    expect(subtasks.texts.loading).toBe("加载中…");

    const subagents = await state.tools.getTexts.run(
      { view: "subagents" },
      createCall("sess_parent_1"),
    );
    expect(subagents.texts.title).toBe("智能体");
    expect(subagents.texts.refresh).toBe("刷新");
  });

  it("新建子任务：以当前会话为边界 fork，附带派活指令，并记录父子关系", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.messages = [
      { id: "msg-1", role: "user", text: "先分析" },
      { id: "msg-2", role: "assistant", text: "分析结论" },
    ];
    const result = await state.tools.forkChildSession.run(
      { prompt: "去做数据清洗" },
      createCall("sess_parent_1"),
    );

    expect(result.childSessionId).toBe("sess_child_1");
    // fork 出来的子会话只是空壳，必须同时派活才有后续
    expect(result.dispatched).toBe(true);
    const forkCall = state.sessionCalls.find((call) => call.name === "forkSession");
    expect((forkCall?.input as any).sessionId).toBe("sess_parent_1");
    // 边界必须是助手消息：宿主只匹配 assistantText 行
    expect((forkCall?.input as any).atMessage).toBe("msg-2");
    const sent = state.sessionCalls.find((call) => call.name === "sendToSession");
    expect(sent?.input).toMatchObject({ sessionId: "sess_child_1", prompt: "去做数据清洗" });

    const stored = JSON.parse(
      await readFile(join(state.dataPath, "child-sessions.json"), "utf8"),
    );
    expect(stored.parents["sess_parent_1"][0].childSessionId).toBe("sess_child_1");
  });

  it("派活失败时子任务仍然创建，并把原因带回面板", async () => {
    const ctx = createContext();
    ctx.sessions.sendToSession = vi.fn(async () => {
      throw new Error("agent 尚未接受该会话");
    });
    await extensionModule.activate(ctx);
    state.messages = [{ id: "msg-1", role: "assistant", text: "结论" }];
    const result = await state.tools.forkChildSession.run(
      { prompt: "去做数据清洗" },
      createCall("sess_parent_1"),
    );

    expect(result.childSessionId).toBe("sess_child_1");
    expect(result.dispatched).toBe(false);
    expect(result.dispatchError).toContain("尚未接受");
  });

  it("最后一条是用户消息时，边界仍取最近一条助手消息", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.messages = [
      { id: "msg-1", role: "assistant", text: "第一轮结论" },
      { id: "msg-2", role: "user", text: "继续" },
    ];
    await state.tools.forkChildSession.run({}, createCall("sess_parent_1"));
    const forkCall = state.sessionCalls.find((call) => call.name === "forkSession");
    expect((forkCall?.input as any).atMessage).toBe("msg-1");
  });

  it("会话还没有助手回复时给出可读错误", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.messages = [{ id: "msg-1", role: "user", text: "只有用户消息" }];
    await expect(
      state.tools.forkChildSession.run({}, createCall("sess_parent_1")),
    ).rejects.toThrow(/还没有助手回复/);
  });

  it("列出子任务：只列当前父会话的，并合并宿主里的最新状态", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.messages = [{ id: "msg-1", role: "assistant", text: "结论" }];
    await state.tools.forkChildSession.run({}, createCall("sess_parent_1"));

    state.sessionStates = {
      sess_child_1: {
        session: { sessionId: "sess_child_1" },
        title: "子任务标题",
        status: "running",
        updatedAt: "2026-11-25T10:00:00.000Z",
      },
      sess_other: {
        session: { sessionId: "sess_other" },
        title: "别的会话",
        status: "idle",
      },
    };
    const result = await state.tools.listChildSessions.run({}, createCall("sess_parent_1"));

    expect(result.parentSessionId).toBe("sess_parent_1");
    expect(result.children).toHaveLength(1);
    expect(result.children[0]).toMatchObject({
      sessionId: "sess_child_1",
      title: "子任务标题",
      status: "running",
    });
  });

  it("子会话被删除后不再出现在列表里", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    state.messages = [{ id: "msg-1", role: "assistant", text: "结论" }];
    await state.tools.forkChildSession.run({}, createCall("sess_parent_1"));

    // sessionStates 为空：readSession(summary) 读不到，子会话视为已删除
    const result = await state.tools.listChildSessions.run({}, createCall("sess_parent_1"));
    expect(result.children).toEqual([]);
  });

  it("没有打开会话时返回空列表而不是报错", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    const result = await state.tools.listChildSessions.run({}, createCall(null));
    expect(result.parentSessionId).toBeNull();
    expect(result.children).toEqual([]);
  });

  it("派活与打开子任务走会话能力", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    await state.tools.sendToChildSession.run(
      { childSessionId: "sess_child_1", prompt: "去做数据清洗" },
      createCall("sess_parent_1"),
    );
    await state.tools.openChildSession.run(
      { childSessionId: "sess_child_1" },
      createCall("sess_parent_1"),
    );

    const sent = state.sessionCalls.find((call) => call.name === "sendToSession");
    expect(sent?.input).toMatchObject({ sessionId: "sess_child_1", prompt: "去做数据清洗" });
    expect(state.sessionCalls.some((call) => call.name === "openSession")).toBe(true);
  });

  it("入参缺失时给出可读错误", async () => {
    const ctx = createContext();
    await extensionModule.activate(ctx);
    await expect(
      state.tools.sendToChildSession.run({ prompt: "没有会话 id" }, createCall("sess_parent_1")),
    ).rejects.toThrow(/缺少子任务标识/);
    await expect(
      state.tools.sendToChildSession.run(
        { childSessionId: "sess_child_1" },
        createCall("sess_parent_1"),
      ),
    ).rejects.toThrow(/消息内容不能为空/);
  });
});
