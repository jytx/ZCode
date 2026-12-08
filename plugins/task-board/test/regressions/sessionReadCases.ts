// 回归：读会话的两种失败（评审发现 3、8、9，中）。
//
// 修复前：sessionApi 把读不到一律归成 null，调用方据此把在途任务判成终态 failed。
// - 宿主暂时连不上、授权被撤销、换代：一次抖动就毁掉一条正在执行的任务，子会话的结果再也收不回来；
// - 读最后一条回复时「读不全」得到的也是空数组，与「确实没有回复」分不开，跑完的子任务会被误判为失败。
//
// 修复后：只有宿主明确说「这个目标不在了」（forbidden）才推进任务；暂时读不到与读不全都只是「这一轮没读到」。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ingestInbox } from "../../extension/flows/ingest.mjs";
import { trackBoard } from "../../extension/flows/track.mjs";
import {
  CHILD_SESSION_ID,
  OTHER_PARENT_SESSION_ID,
  PARENT_SESSION_ID,
  assistantTexts,
  boardWith,
  cleanupState,
  createContext,
  hostError,
  resetState,
  state,
  summaryView,
  taskWith,
} from "../helpers.js";
import type { ReadSessionInput, ReadSessionResult, AppSessionRef } from "../helpers.js";
import { CHILD, NOW, activeTask, configWith } from "../flows/support.js";

describe("回归 · 读会话的失败分两种", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("宿主暂时读不到子会话时这一轮不动任务，不判失败", async () => {
    const ctx = createContext();
    ctx.sessions.readSession.mockImplementation(
      async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
        if (input.view === "summary" && input.sessionId === CHILD) {
          throw hostError("host-unavailable", "no Window Host is connected");
        }
        return summaryView(
          { kind: "app", workspacePath: "/Users/me/project", sessionId: String(input.sessionId) },
          "idle",
          "子任务",
        );
      },
    );
    const board = boardWith([activeTask("T-0000001", "running", { sawRunning: true })], {});
    const result = await trackBoard(ctx, board, configWith({}), NOW);
    expect(result.board.tasks[0]).toMatchObject({ status: "running" });
    expect(result.events.failed).toEqual([]);
    expect(result.events.done).toEqual([]);
  });

  it("子会话的回复读不全时不当成没有回复，不判失败", async () => {
    const ctx = createContext();
    // 第一页读得到，第二页抛错：正文没读全。
    ctx.sessions.readSession.mockImplementation(
      async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
        if (input.view === "messages") throw hostError("unavailable", "会话正文读不到");
        return summaryView(
          { kind: "app", workspacePath: "/Users/me/project", sessionId: String(input.sessionId) },
          "idle",
          "子任务",
        );
      },
    );
    state.messagesBySession[CHILD] = assistantTexts("做完的部分");
    const board = boardWith([activeTask("T-0000001", "running", { sawRunning: true })], {});
    const result = await trackBoard(ctx, board, configWith({}), NOW);
    expect(result.board.tasks[0]).toMatchObject({ status: "running" });
    expect(result.events.failed).toEqual([]);
  });

  it("回执形状判形不过时不动任务：形状不合不是「会话被删除」", async () => {
    const ctx = createContext();
    // 宿主回了形状不对的摘要（summary 不是对象）：这不是「会话不在了」的结论。
    ctx.sessions.readSession.mockImplementation(
      async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
        if (input.view === "summary") {
          return {
            view: "summary",
            summary: "不是对象",
          } as unknown as ReadSessionResult<AppSessionRef>;
        }
        return summaryView(
          { kind: "app", workspacePath: "/Users/me/project", sessionId: String(input.sessionId) },
          "idle",
          "子任务",
        );
      },
    );
    const board = boardWith([activeTask("T-0000001", "running", { sawRunning: true })], {});
    const result = await trackBoard(ctx, board, configWith({}), NOW);
    // 修复前：这里拿到 null，任务被判成终态失败（子会话已被删除或不再可访问）。
    expect(result.board.tasks[0]).toMatchObject({ status: "running" });
    expect(result.events.failed).toEqual([]);
  });

  it("主任务暂时读不到时不标成失联：它的任务不会被判成「主任务读不到」", async () => {
    const ctx = createContext();
    ctx.sessions.readSession.mockImplementation(
      async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
        if (input.sessionId === OTHER_PARENT_SESSION_ID)
          throw hostError("not-granted", "授权被撤销");
        return summaryView(
          { kind: "app", workspacePath: "/Users/me/project", sessionId: String(input.sessionId) },
          "idle",
          "主任务",
        );
      },
    );
    const board = boardWith([taskWith("T-0000001", { parentSessionId: OTHER_PARENT_SESSION_ID })], {
      parents: {},
    });
    const result = await ingestInbox(ctx, board, configWith({}), NOW);
    expect(result.board.parents[OTHER_PARENT_SESSION_ID]).toBeUndefined();
    expect(result.board.parents[PARENT_SESSION_ID]).toBeUndefined();
  });

  it("宿主说主任务不在了时才标成失联", async () => {
    const ctx = createContext();
    // 没登记过的会话，mock 抛 forbidden（宿主对「目标不在了」就是这个码）。
    const board = boardWith([taskWith("T-0000001", { parentSessionId: CHILD_SESSION_ID })], {
      parents: {},
    });
    const result = await ingestInbox(ctx, board, configWith({}), NOW);
    expect(result.board.parents[CHILD_SESSION_ID]).toMatchObject({
      missing: true,
      sessionRef: null,
    });
    expect(result.board.parents[PARENT_SESSION_ID]).toBeUndefined();
  });
});
