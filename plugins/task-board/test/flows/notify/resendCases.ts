// 补发汇报（resendReports）的用例：清掉标记后手动补发、只补发指定的、不可达的主任务补发成功后清掉、失败留给下一轮。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyRound, resendReports } from "../../../extension/flows/notify.mjs";
import {
  PARENT_SESSION_ID,
  boardWith,
  cleanupState,
  createContext,
  hostError,
  resetState,
  sessionCallInputs,
  state,
  throws,
} from "../../helpers.js";
import {
  FULL_COLON,
  MINUTE,
  NO_EVENTS,
  NOW,
  PARENT,
  SEND_SESSION_SCHEMA,
  boardWithParent,
  configWith,
  doneTask,
  expectHostAccepts,
  failedTask,
  parentReady,
  taskOf,
} from "../support.js";
import { sentLines, sentPrompts } from "./support.js";

describe("补发汇报（resendReports）", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("清掉指定任务的 reportedAt 后给主任务补发一条，送达了再写上", async () => {
    const board = boardWithParent(
      [{ ...doneTask("T-0000001", PARENT_SESSION_ID), reportedAt: NOW - MINUTE }],
      {},
    );
    const result = await resendReports(createContext(), board, ["T-0000001"], configWith({}), NOW);
    expect(sentPrompts()[0]).toContain("补充鉴权文档");
    expect(taskOf(result, "T-0000001")).toMatchObject({ reportedAt: NOW });
    expectHostAccepts(SEND_SESSION_SCHEMA, sessionCallInputs("sendToSession"), "补发汇报");
  });

  it("只补发指定的任务，silent 档位下也能补发", async () => {
    const tasks = [
      { ...doneTask("T-0000001", PARENT_SESSION_ID), reportedAt: NOW },
      { ...doneTask("T-0000002", PARENT_SESSION_ID), reportedAt: NOW },
      { ...failedTask("T-0000003"), reportedAt: NOW },
    ];
    const result = await resendReports(
      createContext(),
      boardWithParent(tasks, {}),
      ["T-0000002", "T-0000003"],
      configWith({ reportMode: "silent" }),
      NOW,
    );
    expect(sentPrompts()).toHaveLength(1);
    expect(sentPrompts()[0]).toContain("T-0000002");
    expect(sentPrompts()[0]).toContain("T-0000003");
    expect(sentPrompts()[0]).not.toContain("T-0000001");
    expect(sentLines()).toContain(`已完成 1${FULL_COLON}`);
    expect(sentLines()).toContain(`失败 1${FULL_COLON}`);
    expect(taskOf(result, "T-0000001").reportedAt).toBe(NOW);
    expect(taskOf(result, "T-0000002")).toMatchObject({ reportedAt: NOW });
  });

  it("不可达的主任务：手动补发成功后清掉不可达", async () => {
    const parents = { [PARENT]: { ...parentReady(PARENT, "标题"), unreachable: true } };
    const board = boardWith([{ ...doneTask("T-0000001", PARENT_SESSION_ID), reportedAt: NOW }], {
      parents,
    });
    const result = await resendReports(createContext(), board, ["T-0000001"], configWith({}), NOW);
    expect(result.parents[PARENT]?.unreachable).toBe(false);
    expect(taskOf(result, "T-0000001")).toMatchObject({ reportedAt: NOW });
  });

  it("补发失败时 reportedAt 保持为空，留给下一轮自动重试", async () => {
    state.sendToSessionOutcome = throws(hostError("unavailable", "目标不可写"));
    const ctx = createContext();
    const board = boardWithParent(
      [{ ...doneTask("T-0000001", PARENT_SESSION_ID), reportedAt: NOW - MINUTE }],
      {},
    );
    const result = await resendReports(ctx, board, ["T-0000001"], configWith({}), NOW);
    expect(taskOf(result, "T-0000001").reportedAt).toBeNull();
    state.sendToSessionOutcome = null;
    const next = await notifyRound(ctx, result, NO_EVENTS, configWith({}), NOW + MINUTE);
    expect(taskOf(next, "T-0000001")).toMatchObject({ reportedAt: NOW + MINUTE });
  });
});
