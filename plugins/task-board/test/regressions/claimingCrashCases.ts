// 回归：认领中的中间态要落盘（评审发现 5 与 11）。
//
// 修复前：claiming 只活在本轮内存里，从不落盘（claimTasks 返回前就把它改成了 running 或 todo）。
// 扩展进程在建会话途中退出时，磁盘上的任务仍是 todo，「停 claiming 超过 5 分钟退回 todo」这条恢复路径
// 在生产上永远不会触发——它只是看起来存在的死代码。
//
// 修复后：先标 claiming 并落盘，再去建会话。崩溃后磁盘上留下可观察的中间态，下一轮按它恢复。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBoard } from "../../core/store.mjs";
import { claimTasks } from "../../extension/flows/claim.mjs";
import { createScheduler } from "../../extension/scheduler.mjs";
import {
  DEFAULT_PROJECT,
  PARENT_SESSION_ID,
  appSessionRef,
  boardWith,
  cleanupState,
  createContext,
  createdResult,
  resetState,
  state,
  taskWith,
} from "../helpers.js";
import type { ParentInfo } from "../../core/types.mjs";
import { NOW, configWith } from "../flows/support.js";

/** 一个主任务信息齐全的看板（子会话要建在它所在的项目下）。 */
function boardWithTask() {
  const parent: ParentInfo = {
    title: "主任务标题",
    sessionRef: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
    missing: false,
    unreachable: false,
    updatedAt: NOW,
  };
  return boardWith([taskWith("T-0000001", {})], { parents: { [PARENT_SESSION_ID]: parent } });
}

/** 等到条件成立或超时（毫秒）。 */
async function waitFor(check: () => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

describe("回归 · 认领中的中间态落盘", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("建会话卡住时磁盘上的看板停在「认领中」：崩溃后能按它恢复", async () => {
    const ctx = createContext();
    // 建会话永不返回：模拟扩展进程在建会话途中卡住或退出。
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    ctx.sessions.createSession.mockImplementation(async () => {
      await gate;
      return createdResult(appSessionRef("sess_child_1", DEFAULT_PROJECT));
    });
    const scheduler = createScheduler(
      ctx,
      { board: boardWithTask(), config: configWith({}) },
      () => {},
    );
    const pending = scheduler.update(async (board, config, commit) => {
      const result = await claimTasks(ctx, board, config, NOW, null, commit);
      return { board: result.board, config };
    });
    // 等它把「认领中」写进 board.json。
    const written = await waitFor(async () => {
      const disk = await readBoard(state.dataPath);
      return disk.tasks.some((task) => task.status === "claiming");
    });
    expect(written).toBe(true);
    const disk = await readBoard(state.dataPath);
    expect(disk.tasks[0]?.status).toBe("claiming");
    release();
    await pending;
  });
});
