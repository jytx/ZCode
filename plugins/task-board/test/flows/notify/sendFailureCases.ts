// 汇报 · 发送失败的用例：forbidden 标主任务不可达并不再重试，unavailable / rejected 留给下一轮，一个主任务不可达不影响别的。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyRound } from "../../../extension/flows/notify.mjs";
import {
  OTHER_PARENT_SESSION_ID,
  PARENT_SESSION_ID,
  appSessionRef,
  boardWith,
  cleanupState,
  createContext,
  hostError,
  logArgs,
  rejectedSendResult,
  resetState,
  returns,
  sessionCallInputs,
  state,
  throws,
} from "../../helpers.js";
import type { ParentInfo } from "../../../core/types.mjs";
import {
  MINUTE,
  NO_EVENTS,
  NOW,
  PARENT,
  boardWithParent,
  configWith,
  doneTask,
  parentReady,
  sentInputs,
  taskOf,
} from "../support.js";

describe("汇报 · 发送失败", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("报 forbidden：主任务标为不可达，任务不打标记，记 warn", async () => {
    state.sendToSessionOutcome = throws(hostError("forbidden", "目标不在授权范围内"));
    const result = await notifyRound(
      createContext(),
      boardWithParent([doneTask("T-0000001", PARENT_SESSION_ID)], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    expect(result.parents[PARENT]).toMatchObject({ title: "主任务标题", unreachable: true });
    expect(taskOf(result, "T-0000001").reportedAt).toBeNull();
    expect(logArgs("warn")).toHaveLength(1);
  });

  it("主任务不可达之后不再自动重试", async () => {
    const ctx = createContext();
    state.sendToSessionOutcome = throws(hostError("forbidden", "目标不在授权范围内"));
    const first = await notifyRound(
      ctx,
      boardWithParent([doneTask("T-0000001", PARENT_SESSION_ID)], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    state.sendToSessionOutcome = null;
    await notifyRound(ctx, first, NO_EVENTS, configWith({}), NOW + MINUTE);
    expect(sessionCallInputs("sendToSession")).toHaveLength(1);
  });

  it.each(["unavailable", "rejected"] as const)(
    "宿主报 %s：只记日志，不标不可达，留给下一轮重试",
    async (outcome) => {
      state.sendToSessionOutcome =
        outcome === "unavailable"
          ? throws(hostError("unavailable", "目标不可写"))
          : returns(rejectedSendResult(appSessionRef(PARENT, null), "目标不可写"));
      const ctx = createContext();
      const first = await notifyRound(
        ctx,
        boardWithParent([doneTask("T-0000001", PARENT_SESSION_ID)], {}),
        NO_EVENTS,
        configWith({}),
        NOW,
      );
      expect(taskOf(first, "T-0000001").reportedAt, outcome).toBeNull();
      expect(first.parents[PARENT]?.unreachable, outcome).toBe(false);
      expect(logArgs("warn"), outcome).toHaveLength(1);
      state.sendToSessionOutcome = null;
      const second = await notifyRound(ctx, first, NO_EVENTS, configWith({}), NOW + MINUTE);
      expect(sessionCallInputs("sendToSession"), outcome).toHaveLength(2);
      expect(taskOf(second, "T-0000001"), outcome).toMatchObject({ reportedAt: NOW + MINUTE });
    },
  );

  it("一个主任务不可达不影响别的任务照常汇报", async () => {
    const parents: Record<string, ParentInfo> = {
      [PARENT]: { ...parentReady(PARENT, "一"), unreachable: true },
      [OTHER_PARENT_SESSION_ID]: parentReady(OTHER_PARENT_SESSION_ID, "二"),
    };
    const board = boardWith(
      [doneTask("T-0000001", PARENT_SESSION_ID), doneTask("T-0000002", OTHER_PARENT_SESSION_ID)],
      { parents },
    );
    const result = await notifyRound(createContext(), board, NO_EVENTS, configWith({}), NOW);
    expect(sentInputs().map((input) => input.sessionId)).toEqual([OTHER_PARENT_SESSION_ID]);
    expect(taskOf(result, "T-0000001").reportedAt).toBeNull();
    expect(taskOf(result, "T-0000002")).toMatchObject({ reportedAt: NOW });
  });
});
