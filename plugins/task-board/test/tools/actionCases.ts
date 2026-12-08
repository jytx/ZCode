// 视图工具 · 触发流程的那几条：refineTask、claimNow、resendReport、retryParent、openSession、
// requestGrant，以及「尚未授权时扩展照常激活」。
//
// 这些工具除了改看板还要调宿主（建会话、发消息、读会话），所以用例除了看看板上的结果，
// 还要看 mock 收到了什么入参。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deactivate } from "../../extension/index.mjs";
import { cleanupState, hostError, resetState, sessionCallInputs } from "../helpers.js";
import {
  DONE_TASK,
  PARENT,
  RUNNING_TASK,
  TODO_TASK,
  activateWith,
  callTool,
  defaultBoard,
  seedSessions,
  settle,
  taskOf,
  writeBoardFile,
  writeConfigFile,
} from "./support.js";

beforeEach(async () => {
  await resetState();
  await writeBoardFile(defaultBoard([]));
  await writeConfigFile();
  seedSessions();
});

afterEach(async () => {
  await deactivate();
  await cleanupState();
});

describe("视图工具 · 触发流程", () => {
  it("refineTask：派一个扩写会话，任务上带上进行中的完善说明", async () => {
    const { tools } = await activateWith(() => undefined);
    const ok = await callTool(tools, "refineTask", { taskId: TODO_TASK });
    expect(ok.ok).toBe(true);
    const board = await callTool(tools, "getBoard", {});
    const task = taskOf(board, TODO_TASK);
    expect(task.refine).not.toBeNull();
    expect(task.status).toBe("todo");
    // 扩写会话建在主任务所在的项目下；入参不带权限模式（宿主只允许给插件自己项目里的会话指定模式）。
    const created = sessionCallInputs("createSession");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ project: { kind: "app", projectId: "proj-1" } });
    expect(created[0]).not.toHaveProperty("mode");
  });

  it("refineTask：任务不存在、状态不允许、已在完善说明中时给出中文错误", async () => {
    const { tools } = await activateWith(() => undefined);
    await expect(callTool(tools, "refineTask", { taskId: "T-9999999" })).rejects.toThrow(/不存在/);
    await expect(callTool(tools, "refineTask", { taskId: RUNNING_TASK })).rejects.toThrow(/待认领/);
    await callTool(tools, "refineTask", { taskId: TODO_TASK });
    await expect(callTool(tools, "refineTask", { taskId: TODO_TASK })).rejects.toThrow(
      /正在进行中/,
    );
  });

  it("claimNow：认领指定的任务，它进入执行中并记下执行者", async () => {
    const { tools } = await activateWith(() => undefined);
    const ok = await callTool(tools, "claimNow", { taskId: TODO_TASK });
    expect(ok.ok).toBe(true);
    expect(ok.claimed).toBe(1);
    const board = await callTool(tools, "getBoard", {});
    const task = taskOf(board, TODO_TASK);
    expect(task.status).toBe("running");
    expect(task.assigneeSessionId).not.toBeNull();
  });

  it("claimNow：任务不存在或状态不允许时给出中文错误", async () => {
    const { tools } = await activateWith(() => undefined);
    await expect(callTool(tools, "claimNow", { taskId: "T-9999999" })).rejects.toThrow(/不存在/);
    await expect(callTool(tools, "claimNow", { taskId: RUNNING_TASK })).rejects.toThrow(/不能认领/);
  });

  it("resendReport：补发汇报，并给出发出的条数", async () => {
    const { tools } = await activateWith(() => undefined);
    const before = sessionCallInputs("sendToSession").length;
    const ok = await callTool(tools, "resendReport", { taskIds: [DONE_TASK] });
    expect(ok.ok).toBe(true);
    expect(ok.sent).toBe(1);
    expect(sessionCallInputs("sendToSession").length).toBe(before + 1);
  });

  it("resendReport：任务 id 不是非空数组时给出中文错误", async () => {
    const { tools } = await activateWith(() => undefined);
    await expect(callTool(tools, "resendReport", { taskIds: [] })).rejects.toThrow(/非空数组/);
  });

  it("retryParent：清掉失联与不可达标记，并重新读主任务的信息", async () => {
    const board = defaultBoard([]);
    board.parents[PARENT] = { ...board.parents[PARENT], missing: true, unreachable: true };
    await writeBoardFile(board);
    const { tools } = await activateWith(() => undefined);
    const ok = await callTool(tools, "retryParent", { parentSessionId: PARENT });
    expect(ok.ok).toBe(true);
    const after = await callTool(tools, "getBoard", {});
    const parents = after.parents as Record<
      string,
      { missing: boolean; unreachable: boolean; title: string }
    >;
    expect(parents[PARENT].missing).toBe(false);
    expect(parents[PARENT].unreachable).toBe(false);
    expect(parents[PARENT].title).toBe("主任务标题");
  });

  it("openSession：打开会话；打不开时给出中文错误", async () => {
    const { tools } = await activateWith(() => undefined);
    const ok = await callTool(tools, "openSession", { sessionId: PARENT });
    expect(ok.ok).toBe(true);
    await expect(callTool(tools, "openSession", { sessionId: "sess_nobody" })).rejects.toThrow(
      /打不开/,
    );
  });

  it("requestGrant：请宿主弹授权对话框，返回生效的档位", async () => {
    const { tools } = await activateWith(() => undefined);
    const ok = await callTool(tools, "requestGrant", {});
    expect(ok.granted).toEqual(["sessions.write", "notifications"]);
  });
});

describe("视图工具 · 尚未授权", () => {
  it("宿主报 not-granted 时扩展照常激活：视图照样注册，任务不会被判失败（授权被撤销不是任务的错）", async () => {
    const { ctx, tools } = await activateWith((context) => {
      vi.spyOn(context.sessions, "readSession").mockRejectedValue(
        hostError("not-granted", "尚未授权"),
      );
    });
    expect(Object.keys(tools).length).toBeGreaterThan(0);
    expect(ctx.views.register).toHaveBeenCalledTimes(2);
    await settle(tools);
    const board = await callTool(tools, "getBoard", {});
    // 读不到会话只是这一轮读不到：任务留在待认领，不会被判失败。
    expect((board.tasks as { status: string }[]).every((task) => task.status !== "failed")).toBe(
      true,
    );
  });
});
