// 回归：认领的幂等（评审发现 2 与 10，高）。
//
// 修复前有两种多出一个子会话的路径：
// - 宿主回执是 creation:"unknown"（ACK 丢了，但回执里带着已经建出来的会话）时，插件把它当成认领失败，
//   换一个 requestId 重试 → 同一个任务建出第二个子会话，第一个没人跟踪、既不归档也不取消；
// - 宿主断开（结果不明）时同样是「失败 → 换 requestId 重试」→ 同样会多出一个子会话。
//
// 修复后：结果不明时要么认下回执里那个已经建出来的会话，要么用同一个 requestId 重试，
// 宿主按 requestId 对账（extension-host.md §17.3），不会建出第二个。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBoard } from "../../core/store.mjs";
import { reopenTask } from "../../core/model.mjs";
import { CLAIMING_STALE_MS, claimTasks } from "../../extension/flows/claim.mjs";
import { createScheduler } from "../../extension/scheduler.mjs";
import { claimNow } from "../../extension/tools/runs.mjs";
import {
  DEFAULT_PROJECT,
  PARENT_SESSION_ID,
  appSessionRef,
  boardWith,
  cleanupState,
  createContext,
  hostError,
  resetState,
  returns,
  sessionCallInputs,
  state,
  taskWith,
  throws,
  unknownCreateResult,
} from "../helpers.js";
import type { Board, ParentInfo, Task } from "../../core/types.mjs";
import { MINUTE, NOW, configWith } from "../flows/support.js";

/** 落盘回调的替身：用例只关心看板的最终状态。 */
const commit = async (): Promise<void> => {};

/** 一个主任务信息齐全的看板（会话引用带项目，子会话就建在它下面）。 */
function boardWithTask(tasks: readonly Task[]): Board {
  const parent: ParentInfo = {
    title: "主任务标题",
    sessionRef: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
    missing: false,
    unreachable: false,
    updatedAt: NOW,
  };
  return boardWith(tasks, { parents: { [PARENT_SESSION_ID]: parent } });
}

/** mock 收到的 createSession 入参里的 requestId。 */
function requestIds(): string[] {
  return sessionCallInputs("createSession").map(
    (input) => (input as { requestId: string }).requestId,
  );
}

describe("回归 · 认领的幂等", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("回执是 unknown 但带着会话：认下那个已经建出来的会话，不再建第二个", async () => {
    state.createSessionOutcome = returns(
      unknownCreateResult(appSessionRef("sess_child_1", DEFAULT_PROJECT)),
    );
    const result = await claimTasks(
      createContext(),
      boardWithTask([taskWith("T-0000001", {})]),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(sessionCallInputs("createSession")).toHaveLength(1);
    const task = result.board.tasks[0];
    expect(task?.status).toBe("running");
    expect(task?.assigneeSessionId).toBe("sess_child_1");
  });

  it("宿主断开（结果不明）：退回待认领，连续失败次数不变，下一次用同一个请求身份", async () => {
    const ctx = createContext();
    state.createSessionOutcome = throws(
      hostError("host-unavailable", "no Window Host is connected"),
    );
    const first = await claimTasks(
      ctx,
      boardWithTask([taskWith("T-0000001", {})]),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(first.board.tasks[0]).toMatchObject({ status: "todo", claimFailures: 0 });
    expect(first.claimed).toEqual([]);
    // 第二次还是同一个请求身份：宿主按它对账，不会建出第二个子会话。
    const second = await claimTasks(ctx, first.board, configWith({}), NOW, null, commit);
    expect(second.board.tasks[0]).toMatchObject({ status: "todo", claimFailures: 0 });
    expect(requestIds()).toEqual([
      "task-board:claim:T-0000001:0:1",
      "task-board:claim:T-0000001:0:1",
    ]);
  });

  it("建子会话的入参不带权限模式：宿主只允许给插件自己项目里的会话指定模式，带上会被 forbidden 拒绝", async () => {
    await claimTasks(
      createContext(),
      boardWithTask([taskWith("T-0000001", {})]),
      configWith({}),
      NOW,
      null,
      commit,
    );
    const input = sessionCallInputs("createSession")[0] as Record<string, unknown>;
    expect(input).not.toHaveProperty("mode");
    expect(input).toMatchObject({ project: { kind: "app", projectId: DEFAULT_PROJECT.projectId } });
  });
});

describe("回归 · 认领中断的恢复", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("停在 claiming 超过 5 分钟的任务退回待认领；连续失败次数不变（下一次仍用同一个请求身份）", async () => {
    const stale = taskWith("T-0000001", {
      status: "claiming",
      claimedAt: NOW - 6 * MINUTE,
      priority: "low",
    });
    const next = taskWith("T-0000002", { priority: "high" });
    const result = await claimTasks(
      createContext(),
      boardWithTask([stale, next]),
      configWith({ maxConcurrent: 1 }),
      NOW,
      null,
      commit,
    );
    expect(result.board.tasks[0]).toMatchObject({ status: "todo", claimFailures: 0 });
    expect(result.board.tasks[1]).toMatchObject({
      status: "running",
      assigneeSessionId: "sess_child_1",
    });
    expect(CLAIMING_STALE_MS).toBe(5 * MINUTE);
  });

  it("停在 claiming 不到 5 分钟的任务不动，仍然占着名额，也不去建会话", async () => {
    const claiming = taskWith("T-0000001", { status: "claiming", claimedAt: NOW - 4 * MINUTE });
    const result = await claimTasks(
      createContext(),
      boardWithTask([claiming, taskWith("T-0000002", {})]),
      configWith({ maxConcurrent: 1 }),
      NOW,
      null,
      commit,
    );
    expect(result.board.tasks[0]).toEqual(claiming);
    expect(result.board.tasks[1]?.status).toBe("todo");
    expect(sessionCallInputs("createSession")).toEqual([]);
  });
});

describe("回归 · 手动认领失败不留在「认领中」", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("认领失败：任务退回待认领，失败次数与原因都落盘，不再停在「认领中」占名额", async () => {
    const ctx = createContext();
    // 宿主明确拒绝：这是「确定拒绝」，失败次数要加一，下一轮换一个请求身份再试。
    state.createSessionOutcome = throws(hostError("forbidden", "目标不在授权范围内"));
    const scheduler = createScheduler(
      ctx,
      { board: boardWithTask([taskWith("T-0000001", {})]), config: configWith({}) },
      () => {},
    );
    await expect(claimNow(ctx, scheduler, { taskId: "T-0000001" })).rejects.toThrow(/没能认领/);
    const disk = await readBoard(state.dataPath);
    // 修复前：任务停在「认领中」，失败次数与原因都没落盘，5 分钟内不能再认领，还占着并发名额。
    expect(disk.tasks[0]).toMatchObject({ status: "todo", claimFailures: 1 });
    expect(disk.tasks[0].lastError).toContain("forbidden");
  });

  it("认领失败：失败信息记进「最近一次错误」，面板顶栏显示得出来", async () => {
    const ctx = createContext();
    state.createSessionOutcome = throws(hostError("forbidden", "目标不在授权范围内"));
    const scheduler = createScheduler(
      ctx,
      { board: boardWithTask([taskWith("T-0000001", {})]), config: configWith({}) },
      () => {},
    );
    await expect(claimNow(ctx, scheduler, { taskId: "T-0000001" })).rejects.toThrow(/没能认领/);
    // 修复前：错误在 update 之外抛出，绕开了调度器的错误记录，这里是空的。
    expect(scheduler.getState().lastError).toContain("没能认领");
  });

  it("不带 taskId 的按名额认领：认领全失败时返回值里有失败数，与「没有空闲名额」分得开", async () => {
    const ctx = createContext();
    state.createSessionOutcome = throws(hostError("forbidden", "目标不在授权范围内"));
    const scheduler = createScheduler(
      ctx,
      { board: boardWithTask([taskWith("T-0000001", {})]), config: configWith({}) },
      () => {},
    );
    // 修复前：只返回 { ok: true, claimed: 0 }，调用方分不清「没有空闲名额」与「认领全部失败」。
    expect(await claimNow(ctx, scheduler, {})).toEqual({ ok: true, claimed: 0, failed: 1 });
    // 没有可认领的任务时：失败数是 0。
    const idle = createScheduler(
      ctx,
      {
        board: boardWithTask([taskWith("T-0000001", { status: "running" })]),
        config: configWith({}),
      },
      () => {},
    );
    state.createSessionOutcome = null;
    expect(await claimNow(ctx, idle, {})).toEqual({ ok: true, claimed: 0, failed: 0 });
  });
});

describe("回归 · 重新打开后要建新的子会话", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("重新打开后再次认领：请求身份变了，宿主不会把上一次的子会话拿回来", async () => {
    const ctx = createContext();
    const first = await claimTasks(
      ctx,
      boardWithTask([taskWith("T-0000001", {})]),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(first.board.tasks[0]?.assigneeSessionId).toBe("sess_child_1");
    // 重新打开：任务回到待认领，尝试轮次加一（新一轮必须是新的身份）。
    const reopened = reopenTask(first.board, "T-0000001", NOW);
    expect(reopened.tasks[0]).toMatchObject({ status: "todo", attemptEpoch: 1 });
    const second = await claimTasks(ctx, reopened, configWith({}), NOW, null, commit);
    expect(requestIds()[0]).not.toBe(requestIds()[1]);
    expect(second.board.tasks[0]?.assigneeSessionId).toBe("sess_child_2");
  });
});
