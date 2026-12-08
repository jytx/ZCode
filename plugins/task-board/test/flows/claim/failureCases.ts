// 认领 · 失败的用例：建会话被拒与宿主抛错怎么落、连续失败到上限转终态、重试的请求身份怎么走。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_CLAIM_FAILURES, claimTasks } from "../../../extension/flows/claim.mjs";
import {
  boardWith,
  cleanupState,
  createContext,
  hostError,
  rejectedCreateResult,
  resetState,
  returns,
  sessionCallInputs,
  state,
  taskWith,
  throws,
} from "../../helpers.js";
import { FULL_COLON, NOW, configWith, createInput, taskOf } from "../support.js";
import { commit, readyBoard } from "./support.js";

describe("认领 · 失败", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("建会话被拒：退回待认领，累加连续失败次数并写明原因；没满上限时放进 retrying", async () => {
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    const result = await claimTasks(
      createContext(),
      readyBoard([taskWith("T-0000001", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(result.claimed).toEqual([]);
    expect(result.failed).toEqual([]);
    // retrying 是「没认成但下一轮还会再试」：调用方据此告诉用户没认成，而不是当成判失败。
    expect(result.retrying.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(taskOf(result.board, "T-0000001")).toMatchObject({
      status: "todo",
      claimFailures: 1,
      lastError: `认领失败${FULL_COLON}项目不可用`,
    });
    // retrying 里带的必须是变更之后的任务：claimedAt 要与看板上同一条任务一致（认领时刻），
    // 用认领前的原对象会是 null，调用方就没法判断这条任务是什么时候开始认领的。
    expect(result.retrying[0]?.claimedAt).toBe(taskOf(result.board, "T-0000001").claimedAt);
    expect(result.retrying[0]?.claimedAt).toBe(NOW);
  });

  it("主任务信息这一轮读不到：整条跳过，不算失败也不写原因", async () => {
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
    expect(result.retrying).toEqual([]);
    // 跳过不等于失败：任务仍是待认领，且什么都没写（下一轮读到主任务信息再认领）。
    expect(result.skipped.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(taskOf(result.board, "T-0000001")).toMatchObject({
      status: "todo",
      claimFailures: 0,
      lastError: "",
    });
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it("宿主抛错也算认领失败，不中断这一轮", async () => {
    state.createSessionOutcome = throws(hostError("not-granted", "尚未授权"));
    const result = await claimTasks(
      createContext(),
      readyBoard([taskWith("T-0000001", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    const lastError = taskOf(result.board, "T-0000001").lastError;
    expect(taskOf(result.board, "T-0000001")).toMatchObject({ status: "todo", claimFailures: 1 });
    expect(lastError).toContain(`认领失败${FULL_COLON}`);
    expect(lastError).toContain("not-granted");
    expect(lastError).toContain("尚未授权");
  });

  it("连续认领失败 3 次转失败：进入终态，写明原因与时刻，并放进返回的 failed", async () => {
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    const ctx = createContext();
    expect(MAX_CLAIM_FAILURES).toBe(3);
    let board = readyBoard([taskWith("T-0000001", {})], {});
    for (let attempt = 1; attempt < MAX_CLAIM_FAILURES; attempt += 1) {
      const round = await claimTasks(ctx, board, configWith({}), NOW, null, commit);
      expect(round.failed, `第 ${attempt} 次`).toEqual([]);
      expect(taskOf(round.board, "T-0000001"), `第 ${attempt} 次`).toMatchObject({
        status: "todo",
        claimFailures: attempt,
      });
      board = round.board;
    }
    const last = await claimTasks(ctx, board, configWith({}), NOW, null, commit);
    expect(taskOf(last.board, "T-0000001")).toMatchObject({
      status: "failed",
      claimFailures: 3,
      lastError: `认领失败${FULL_COLON}项目不可用`,
      doneAt: NOW,
    });
    expect(last.failed.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(last.claimed).toEqual([]);
  });

  it("失败过的任务认领成功后连续失败次数清零", async () => {
    const ctx = createContext();
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    const first = await claimTasks(
      ctx,
      readyBoard([taskWith("T-0000001", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    state.createSessionOutcome = null;
    const second = await claimTasks(ctx, first.board, configWith({}), NOW, null, commit);
    expect(taskOf(second.board, "T-0000001")).toMatchObject({
      status: "running",
      claimFailures: 0,
    });
  });

  it("下一次尝试用新的请求身份：序号跟着连续失败次数走", async () => {
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    const ctx = createContext();
    const first = await claimTasks(
      ctx,
      readyBoard([taskWith("T-0000001", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    await claimTasks(ctx, first.board, configWith({}), NOW, null, commit);
    const requestIds = sessionCallInputs("createSession").map(
      (_input, index) => createInput(index).requestId,
    );
    expect(requestIds).toEqual([
      "task-board:claim:T-0000001:0:1",
      "task-board:claim:T-0000001:0:2",
    ]);
  });
});
