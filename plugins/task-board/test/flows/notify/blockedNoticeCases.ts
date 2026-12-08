// 汇报 · 阻塞系统通知的用例：阻塞另发一条系统通知，宿主出错不影响流程，silent 下不发，通知过不重复。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyRound } from "../../../extension/flows/notify.mjs";
import {
  cleanupState,
  createContext,
  logArgs,
  resetState,
  sessionCallInputs,
} from "../../helpers.js";
import { NO_EVENTS, NOW, blockedTask, boardWithParent, configWith, taskOf } from "../support.js";

describe("汇报 · 阻塞的系统通知", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("阻塞的任务另发一条系统通知，点击后打开看板", async () => {
    const ctx = createContext();
    await notifyRound(
      ctx,
      boardWithParent([blockedTask("T-0000003")], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    expect(ctx.notifications.show).toHaveBeenCalledTimes(1);
    expect(ctx.notifications.show.mock.calls[0]?.[0]).toMatchObject({
      title: expect.stringContaining("T-0000003"),
      target: { view: "board" },
    });
  });

  it("通知发不出来（宿主出错）不影响流程：阻塞照样算通知过，记一条 warn", async () => {
    const ctx = createContext();
    ctx.notifications.show.mockRejectedValue(new Error("宿主断开"));
    const result = await notifyRound(
      ctx,
      boardWithParent([blockedTask("T-0000003")], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    expect(taskOf(result, "T-0000003").blockedNotified).toBe(true);
    expect(logArgs("warn")).toHaveLength(1);
  });

  it("silent 下阻塞的任务既不汇报也不发系统通知", async () => {
    const ctx = createContext();
    const result = await notifyRound(
      ctx,
      boardWithParent([blockedTask("T-0000003")], {}),
      NO_EVENTS,
      configWith({ reportMode: "silent" }),
      NOW,
    );
    expect(ctx.notifications.show).not.toHaveBeenCalled();
    expect(taskOf(result, "T-0000003").blockedNotified).toBe(false);
  });

  it("已经通知过的阻塞不再重复通知，也不再汇报", async () => {
    const ctx = createContext();
    await notifyRound(
      ctx,
      boardWithParent([{ ...blockedTask("T-0000003"), blockedNotified: true, receiptAt: NOW }], {}),
      NO_EVENTS,
      configWith({}),
      NOW,
    );
    expect(ctx.notifications.show).not.toHaveBeenCalled();
    expect(sessionCallInputs("sendToSession")).toEqual([]);
  });
});
