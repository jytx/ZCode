// 汇报 · all（默认）档位的用例：四类内容合成一条消息、送达标记怎么打、已送达不重发、本轮事件的日志。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyRound } from "../../../extension/flows/notify.mjs";
import {
  OTHER_PARENT_SESSION_ID,
  PARENT_SESSION_ID,
  boardWith,
  cleanupState,
  createContext,
  logArgs,
  resetState,
  sessionCallInputs,
} from "../../helpers.js";
import type { ParentInfo } from "../../../core/types.mjs";
import {
  CHILD,
  FULL_COLON,
  MINUTE,
  NO_EVENTS,
  NOW,
  PARENT,
  SEND_SESSION_SCHEMA,
  blockedTask,
  boardWithParent,
  claimedTask,
  configWith,
  doneTask,
  expectHostAccepts,
  parentReady,
  sentInputs,
  taskOf,
} from "../support.js";
import { fourTasks, sentLines, sentPrompts } from "./support.js";

describe("汇报 · all（默认）", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("同一主任务的认领、完成、失败、阻塞合成一条消息；送达后分别打上送达标记", async () => {
    const result = await notifyRound(
      createContext(),
      boardWithParent(fourTasks(), {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    expect(sentPrompts()).toHaveLength(1);
    const lines = sentLines();
    expect(lines[0]).toBe("[任务看板] 进度同步 4 项");
    expect(lines).toContain(`已认领 1${FULL_COLON}`);
    expect(lines).toContain(`已完成 1${FULL_COLON}`);
    expect(lines).toContain(`失败 1${FULL_COLON}`);
    expect(lines).toContain(`阻塞 1${FULL_COLON}`);
    expect(taskOf(result, "T-0000004")).toMatchObject({
      status: "running",
      receiptAt: NOW,
      reportedAt: null,
    });
    expect(taskOf(result, "T-0000001")).toMatchObject({ status: "done", reportedAt: NOW });
    expect(taskOf(result, "T-0000002")).toMatchObject({ status: "failed", reportedAt: NOW });
    // 阻塞的任务回执早已送达（夹具里 receiptAt 不为空），这次只打「阻塞已通知」的标记。
    expect(taskOf(result, "T-0000003")).toMatchObject({
      status: "blocked",
      blockedNotified: true,
      receiptAt: NOW - MINUTE,
    });
  });

  it("消息发给主任务的会话；认领的任务带执行者的会话链接；入参通过宿主的 schema", async () => {
    await notifyRound(
      createContext(),
      boardWithParent([claimedTask("T-0000004")], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    expect(sentInputs()[0]?.sessionId).toBe(PARENT);
    expect(sentPrompts()[0]).toContain(`执行者 [子任务](zcode-session:${CHILD})`);
    expectHostAccepts(SEND_SESSION_SCHEMA, sessionCallInputs("sendToSession"), "给主任务发汇报");
  });

  it("两个主任务各发一条，各打各的标记", async () => {
    const parents: Record<string, ParentInfo> = {
      [PARENT]: parentReady(PARENT, "一"),
      [OTHER_PARENT_SESSION_ID]: parentReady(OTHER_PARENT_SESSION_ID, "二"),
    };
    const board = boardWith(
      [doneTask("T-0000001", PARENT_SESSION_ID), doneTask("T-0000002", OTHER_PARENT_SESSION_ID)],
      { parents },
    );
    const result = await notifyRound(createContext(), board, NO_EVENTS, configWith({}), NOW);
    expect(sentInputs().map((input) => input.sessionId)).toEqual([PARENT, OTHER_PARENT_SESSION_ID]);
    expect(result.tasks.map((task) => task.reportedAt)).toEqual([NOW, NOW]);
  });

  it("阻塞但回执还没送达的任务：同一条消息里既出现在已认领、也出现在阻塞，两个标记都打上", async () => {
    const task = { ...blockedTask("T-0000003"), receiptAt: null };
    const result = await notifyRound(
      createContext(),
      boardWithParent([task], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    const lines = sentLines();
    expect(lines[0]).toBe("[任务看板] 进度同步 2 项");
    expect(lines).toContain(`已认领 1${FULL_COLON}`);
    expect(lines).toContain(`阻塞 1${FULL_COLON}`);
    expect(taskOf(result, "T-0000003")).toMatchObject({ receiptAt: NOW, blockedNotified: true });
  });

  it("已经送达过的不再重发", async () => {
    const ctx = createContext();
    const first = await notifyRound(
      ctx,
      boardWithParent([doneTask("T-0000001", PARENT_SESSION_ID)], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    const second = await notifyRound(ctx, first, NO_EVENTS, configWith({}), NOW + MINUTE);
    expect(sentPrompts()).toHaveLength(1);
    expect(second).toBe(first);
  });

  it("有待发内容时记一条本轮事件的日志；调用前后看板与配置不变", async () => {
    const board = boardWithParent([doneTask("T-0000001", PARENT_SESSION_ID)], {});
    const before = structuredClone(board);
    const config = configWith({});
    const ctx = createContext();
    await notifyRound(
      ctx,
      board,
      { ...NO_EVENTS, done: [taskOf(board, "T-0000001")] },
      config,
      NOW,
    );
    expect(String(logArgs("info")[0]?.[0])).toContain("完成 1");
    expect(board).toEqual(before);
    expect(config).toEqual(configWith({}));
  });
});
