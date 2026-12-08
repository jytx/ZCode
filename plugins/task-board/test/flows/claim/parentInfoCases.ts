// 认领 · 主任务信息不够用的用例：读不到会话、引用里没有项目时直接判失败，一条任务失败不影响后面的任务。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimTasks } from "../../../extension/flows/claim.mjs";
import {
  boardWith,
  cleanupState,
  createContext,
  resetState,
  sessionCallInputs,
  taskWith,
} from "../../helpers.js";
import type { ParentInfo } from "../../../core/types.mjs";
import { NOW, PARENT, configWith, parentReady, taskOf } from "../support.js";
import { commit } from "./support.js";

describe("认领 · 主任务信息不够用", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  /** 两种不够用的主任务信息，以及错误说明里应当出现的原因。 */
  const CASES: readonly [string, ParentInfo, string][] = [
    ["会话读不到", { ...parentReady(PARENT, "标题"), sessionRef: null, missing: true }, "读不到"],
    [
      "引用里没有项目",
      {
        ...parentReady(PARENT, "标题"),
        sessionRef: { sessionId: PARENT, workspacePath: "/Users/me/project" },
      },
      "没有项目信息",
    ],
  ];

  it.each(CASES)("%s：直接判失败并写明原因，不去建会话", async (_name, parent, reason) => {
    const parents: Record<string, ParentInfo> = { [PARENT]: parent };
    const result = await claimTasks(
      createContext(),
      boardWith([taskWith("T-0000001", {})], { parents }),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(result.claimed).toEqual([]);
    expect(result.failed.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(taskOf(result.board, "T-0000001")).toMatchObject({ status: "failed", doneAt: NOW });
    expect(taskOf(result.board, "T-0000001").lastError).toContain(reason);
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it("看板上还没有主任务的信息：这一轮不认领也不算失败，等信息读到再说", async () => {
    const result = await claimTasks(
      createContext(),
      boardWith([taskWith("T-0000001", {})], { parents: {} }),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(result.claimed).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(taskOf(result.board, "T-0000001")).toMatchObject({ status: "todo", claimFailures: 0 });
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it("一个任务因此失败不影响后面的任务认领", async () => {
    const tasks = [
      taskWith("T-0000001", { parentSessionId: "sess_orphan", priority: "high" }),
      taskWith("T-0000002", {}),
    ];
    const orphan: ParentInfo = {
      ...parentReady("sess_orphan", "标题"),
      sessionRef: null,
      missing: true,
    };
    const board = boardWith(tasks, {
      parents: { [PARENT]: parentReady(PARENT, "主任务标题"), sess_orphan: orphan },
    });
    const result = await claimTasks(createContext(), board, configWith({}), NOW, null, commit);
    expect(result.failed.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(result.claimed.map((task) => task.id)).toEqual(["T-0000002"]);
  });
});
