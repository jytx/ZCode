// 认领 · 名额与顺序的用例：并发名额怎么算、按什么顺序认领、建会话与改名是否串行、完善说明中的任务是否参与。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimTasks } from "../../../extension/flows/claim.mjs";
import {
  cleanupState,
  createContext,
  resetState,
  sessionCallInputs,
  taskWith,
} from "../../helpers.js";
import { CHILD, FULL_COLON, NOW, configWith, taskOf } from "../support.js";
import { busy, claimedTitles, commit, readyBoard, writeCallSequence } from "./support.js";

describe("认领 · 名额与顺序", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("名额是最大并发数减去在途任务数（执行中、阻塞中都算）", async () => {
    const tasks = [
      busy("T-0000001", "sess_child_8", "running"),
      busy("T-0000002", "sess_child_9", "blocked"),
      taskWith("T-0000003", { priority: "low" }),
      taskWith("T-0000004", { priority: "high" }),
    ];
    const result = await claimTasks(
      createContext(),
      readyBoard(tasks, {}),
      configWith({ maxConcurrent: 3 }),
      NOW,
      null,
      commit,
    );
    expect(result.claimed.map((task) => task.id)).toEqual(["T-0000004"]);
    expect(taskOf(result.board, "T-0000003").status).toBe("todo");
  });

  it("在途任务已满时不认领，看板原样返回", async () => {
    const board = readyBoard(
      [
        busy("T-0000001", "sess_child_8", "running"),
        busy("T-0000002", "sess_child_9", "running"),
        taskWith("T-0000003", {}),
      ],
      {},
    );
    // 2 是恰好满；1 是在途数超过上限（用户调小了并发）。两种情况都一个也不认领。
    for (const maxConcurrent of [2, 1]) {
      const result = await claimTasks(
        createContext(),
        board,
        configWith({ maxConcurrent }),
        NOW,
        null,
        commit,
      );
      expect(result, `最大并发 ${maxConcurrent}`).toEqual({
        board,
        claimed: [],
        failed: [],
        retrying: [],
        skipped: [],
      });
    }
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it("按优先级从高到低、同级按创建时间依次认领；每个任务建完会话、改完名才轮到下一个", async () => {
    const tasks = [
      taskWith("T-0000001", { priority: "low", createdAt: 1 }),
      taskWith("T-0000002", { priority: "medium", createdAt: 30 }),
      taskWith("T-0000003", { priority: "high", createdAt: 20 }),
      taskWith("T-0000004", { priority: "medium", createdAt: 10 }),
    ];
    await claimTasks(createContext(), readyBoard(tasks, {}), configWith({}), NOW, null, commit);
    expect(claimedTitles()).toEqual([
      `标题${FULL_COLON}任务 T-0000003`,
      `标题${FULL_COLON}任务 T-0000004`,
      `标题${FULL_COLON}任务 T-0000002`,
    ]);
    expect(writeCallSequence()).toEqual([
      "createSession",
      "renameSession",
      "createSession",
      "renameSession",
      "createSession",
      "renameSession",
    ]);
  });

  it("正在完善说明的任务不参与认领", async () => {
    const refining = taskWith("T-0000001", {
      priority: "high",
      refine: { sessionId: CHILD, startedAt: NOW, sawRunning: false },
    });
    const result = await claimTasks(
      createContext(),
      readyBoard([refining, taskWith("T-0000002", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(result.claimed.map((task) => task.id)).toEqual(["T-0000002"]);
    expect(taskOf(result.board, "T-0000001").status).toBe("todo");
  });
});
