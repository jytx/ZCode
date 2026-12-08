// 对账 · 在途任务的用例：子会话状态推进（运行、阻塞、完成、失败）、阻塞阈值、非在途任务不读会话、多任务并发。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trackBoard } from "../../../extension/flows/track.mjs";
import {
  assistantTexts,
  cleanupState,
  createContext,
  makeBoard,
  resetState,
  sessionCallInputs,
  setSessionStatus,
  state,
  taskWith,
} from "../../helpers.js";
import { CHILD, MINUTE, NOW, activeTask, configWith } from "../support.js";
import { FINAL_REPLY, only } from "./support.js";

describe("对账 · 在途任务", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("宿主说子会话不在了：判失败，lastError 写「子会话已被删除或不再可访问」，记进本轮的失败", async () => {
    const board = makeBoard([activeTask("T-0000001", "running", { sawRunning: true })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "failed",
      lastError: "子会话已被删除或不再可访问",
      doneAt: NOW,
    });
    expect(result.events.failed.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(result.events.done).toEqual([]);
    expect(result.events.blocked).toEqual([]);
  });

  it("子会话在运行：记下见过它运行", async () => {
    setSessionStatus(CHILD, "running");
    const board = makeBoard([activeTask("T-0000001", "running", { sawRunning: false })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({ status: "running", sawRunning: true });
    expect(result.events).toEqual({ done: [], failed: [], blocked: [], attention: [] });
  });

  it("子会话刚卡在审批上：当轮就报待处理，不等阈值", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const board = makeBoard([activeTask("T-0000001", "running", { sawRunning: true })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    // 记下等待时刻，并当轮产出 attention 事件——系统通知靠它立刻提示用户（设计文档 §5.1）。
    expect(only(result.board)).toMatchObject({ status: "running", blockedSince: NOW });
    expect(result.events.attention.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(result.events.blocked).toEqual([]);
  });

  it("等待超过阈值才判阻塞：那之前只报待处理", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const board = makeBoard([
      activeTask("T-0000001", "running", { sawRunning: true, blockedSince: NOW - 9 * MINUTE }),
    ]);
    const result = await trackBoard(
      createContext(),
      board,
      configWith({ blockedAfterMinutes: 10 }),
      NOW,
    );
    expect(result.events.blocked).toEqual([]);
    expect(result.events.attention).toEqual([]);
  });

  it("等待超过阈值：判阻塞并产出 blocked 事件", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const board = makeBoard([
      activeTask("T-0000001", "running", { sawRunning: true, blockedSince: NOW - 11 * MINUTE }),
    ]);
    const result = await trackBoard(
      createContext(),
      board,
      configWith({ blockedAfterMinutes: 10 }),
      NOW,
    );
    expect(only(result.board)).toMatchObject({ status: "blocked" });
    expect(result.events.blocked.map((task) => task.id)).toEqual(["T-0000001"]);
    // 已经是阻塞的保持不动，不再重复报待处理。
    expect(result.events.attention).toEqual([]);
  });

  it("阻塞中的任务恢复运行：改回执行中，清掉这次的阻塞计时与通知标记", async () => {
    setSessionStatus(CHILD, "running");
    const board = makeBoard([
      activeTask("T-0000001", "blocked", {
        sawRunning: true,
        blockedSince: NOW - 20 * MINUTE,
        blockedNotified: true,
      }),
    ]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "running",
      sawRunning: true,
      blockedSince: null,
      blockedNotified: false,
    });
  });

  it("子会话在等待处理：第一次遇到只记下时刻，不改状态，也不算阻塞", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const board = makeBoard([activeTask("T-0000001", "running", { sawRunning: true })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({ status: "running", blockedSince: NOW });
    expect(result.events.blocked).toEqual([]);
  });

  it("等待还没超过阈值：什么都不改", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const task = activeTask("T-0000001", "running", {
      sawRunning: true,
      blockedSince: NOW - 9 * MINUTE,
    });
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
  });

  it("等待超过阈值：判为阻塞，并记进本轮的阻塞", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const board = makeBoard([
      activeTask("T-0000001", "running", { sawRunning: true, blockedSince: NOW - 11 * MINUTE }),
    ]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "blocked",
      blockedSince: NOW - 11 * MINUTE,
    });
    expect(result.events.blocked.map((task) => task.id)).toEqual(["T-0000001"]);
  });

  it("阈值取自配置的 blockedAfterMinutes", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const board = makeBoard([
      activeTask("T-0000001", "running", { sawRunning: true, blockedSince: NOW - 6 * MINUTE }),
    ]);
    const result = await trackBoard(
      createContext(),
      board,
      configWith({ blockedAfterMinutes: 5 }),
      NOW,
    );
    expect(only(result.board)).toMatchObject({ status: "blocked" });
  });

  it("已经是阻塞的继续等待：不动它（连 updatedAt 也不刷新）", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const task = activeTask("T-0000001", "blocked", {
      sawRunning: true,
      blockedSince: NOW - 20 * MINUTE,
      blockedNotified: true,
    });
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
    expect(result.events.blocked).toEqual([]);
  });

  it("见过它运行之后回到空闲：判完成，最后一条回复按小节写进结果，记进本轮的完成", async () => {
    setSessionStatus(CHILD, "idle");
    state.messagesBySession[CHILD] = assistantTexts("中间的一条回复", FINAL_REPLY);
    const board = makeBoard([activeTask("T-0000001", "running", { sawRunning: true })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "done",
      resultSummary: "先说了几句\n已补令牌刷新一节",
      docsNote: "- docs/auth.md：补充一节",
      docsReported: true,
      doneAt: NOW,
    });
    expect(result.events.done.map((task) => task.id)).toEqual(["T-0000001"]);
  });

  it("阻塞中的任务做完也一样判完成", async () => {
    setSessionStatus(CHILD, "idle");
    state.messagesBySession[CHILD] = assistantTexts(FINAL_REPLY);
    const board = makeBoard([
      activeTask("T-0000001", "blocked", { sawRunning: true, blockedSince: NOW - 30 * MINUTE }),
    ]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({ status: "done", docsReported: true });
  });

  it("完成判定必须先见过运行：没见过运行时，即使已经有回复也不是完成", async () => {
    setSessionStatus(CHILD, "idle");
    state.messagesBySession[CHILD] = assistantTexts(FINAL_REPLY);
    const task = activeTask("T-0000001", "running", {
      sawRunning: false,
      claimedAt: NOW - 5 * MINUTE,
    });
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
    expect(result.events.done).toEqual([]);
  });

  it("没见过运行、离认领超过阈值仍是空闲：判失败「子会话一直没有开始运行」", async () => {
    setSessionStatus(CHILD, "idle");
    const board = makeBoard([
      activeTask("T-0000001", "running", { sawRunning: false, claimedAt: NOW - 11 * MINUTE }),
    ]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "failed",
      lastError: "子会话一直没有开始运行",
      doneAt: NOW,
    });
    expect(result.events.failed.map((task) => task.id)).toEqual(["T-0000001"]);
  });

  it("见过运行但没有任何助手回复：判失败，说明没有产生回复", async () => {
    setSessionStatus(CHILD, "idle");
    state.messagesBySession[CHILD] = [{ id: "msg-1", role: "user", text: "只有一条用户消息" }];
    const board = makeBoard([activeTask("T-0000001", "running", { sawRunning: true })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "failed",
      lastError: "子任务结束时没有产生助手回复",
    });
  });

  it("宿主给不出状态（unknown）：不动", async () => {
    setSessionStatus(CHILD, "unknown");
    const task = activeTask("T-0000001", "running", { sawRunning: true });
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
  });

  it("待认领、已完成、已取消的任务不去读会话", async () => {
    const board = makeBoard([
      taskWith("T-0000001", {}),
      taskWith("T-0000002", { status: "done" }),
      taskWith("T-0000003", { status: "canceled" }),
    ]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(sessionCallInputs("readSession")).toEqual([]);
    expect(result.board).toBe(board);
  });

  it("多个任务并发对账：各按各的子会话推进，事件按看板里的任务顺序", async () => {
    setSessionStatus("sess_child_1", "idle");
    setSessionStatus("sess_child_2", "running");
    state.messagesBySession["sess_child_1"] = assistantTexts(FINAL_REPLY);
    const doneTask = taskWith("T-0000001", {
      status: "running",
      assigneeSessionId: "sess_child_1",
      sawRunning: true,
      claimedAt: NOW - 30 * MINUTE,
    });
    const runningTask = taskWith("T-0000002", {
      status: "running",
      assigneeSessionId: "sess_child_2",
      sawRunning: true,
      claimedAt: NOW - 30 * MINUTE,
    });
    const result = await trackBoard(
      createContext(),
      makeBoard([runningTask, doneTask]),
      configWith({}),
      NOW,
    );
    expect(result.board.tasks.map((task) => task.status)).toEqual(["running", "done"]);
    expect(result.events.done.map((task) => task.id)).toEqual(["T-0000001"]);
  });

  it("调用前后看板与配置不变", async () => {
    setSessionStatus(CHILD, "running");
    const board = makeBoard([activeTask("T-0000001", "running", {})]);
    const before = structuredClone(board);
    const config = configWith({});
    await trackBoard(createContext(), board, config, NOW);
    expect(board).toEqual(before);
    expect(config).toEqual(configWith({}));
  });
});
