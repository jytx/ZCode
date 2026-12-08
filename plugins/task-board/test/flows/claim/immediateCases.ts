// 认领 · 立即认领（onlyTaskId）的用例：只认领指定任务、不受名额限制，指定对象不合格时什么都不认领。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimTasks } from "../../../extension/flows/claim.mjs";
import {
  cleanupState,
  createContext,
  resetState,
  sessionCallInputs,
  taskWith,
} from "../../helpers.js";
import {
  CHILD,
  CREATE_SESSION_SCHEMA,
  NOW,
  configWith,
  expectHostAccepts,
  taskOf,
} from "../support.js";
import { busy, commit, readyBoard } from "./support.js";

describe("认领 · 立即认领（onlyTaskId）", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("只认领指定的那一个，不受并发名额限制，也不动别的待认领任务", async () => {
    const tasks = [
      busy("T-0000001", "sess_child_8", "running"),
      taskWith("T-0000004", { priority: "high" }),
      taskWith("T-0000003", { priority: "low" }),
    ];
    const result = await claimTasks(
      createContext(),
      readyBoard(tasks, {}),
      configWith({ maxConcurrent: 1 }),
      NOW,
      "T-0000003",
      commit,
    );
    expect(result.claimed.map((task) => task.id)).toEqual(["T-0000003"]);
    expect(taskOf(result.board, "T-0000004").status).toBe("todo");
    expectHostAccepts(
      CREATE_SESSION_SCHEMA,
      sessionCallInputs("createSession"),
      "立即认领时建子会话",
    );
  });

  it("指定的任务不是待认领（执行中、已取消、不存在）时什么都不认领", async () => {
    const board = readyBoard(
      [busy("T-0000001", CHILD, "running"), taskWith("T-0000002", { status: "canceled" })],
      {},
    );
    for (const id of ["T-0000001", "T-0000002", "T-0000009"]) {
      expect(await claimTasks(createContext(), board, configWith({}), NOW, id, commit), id).toEqual(
        { board, claimed: [], failed: [], retrying: [], skipped: [] },
      );
    }
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it("指定的任务正在完善说明时不认领", async () => {
    const board = readyBoard(
      [taskWith("T-0000001", { refine: { sessionId: CHILD, startedAt: NOW, sawRunning: false } })],
      {},
    );
    expect(
      await claimTasks(createContext(), board, configWith({}), NOW, "T-0000001", commit),
    ).toEqual({ board, claimed: [], failed: [], retrying: [], skipped: [] });
  });
});
