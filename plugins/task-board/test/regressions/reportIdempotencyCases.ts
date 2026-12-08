// 回归：汇报投递的幂等键（评审发现 4，中）。
//
// 修复前：发消息的 requestId 每次都是新生成的，宿主没法去重。
// - 发送结果不明（消息可能已经入队）时被当成发送失败，下一轮又发一遍同一条汇报 → 主任务被反复唤醒；
// - 发送成功但送达标记还没落盘时进程退出，下一轮同样重发。
//
// 修复后：汇报的 requestId 取自汇报正文（同样的正文 → 同一把幂等键），重发是同一个命令，宿主去重。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyRound, resendReports } from "../../extension/flows/notify.mjs";
import { reopenTask } from "../../core/model.mjs";
import {
  DEFAULT_PROJECT,
  PARENT_SESSION_ID,
  appSessionRef,
  boardWith,
  cleanupState,
  createContext,
  resetState,
  returns,
  sessionCallInputs,
  state,
  taskWith,
} from "../helpers.js";
import type { ParentInfo, Task } from "../../core/types.mjs";
import { NOW, configWith } from "../flows/support.js";

/** mock 收到的 sendToSession 入参里的 requestId。 */
function requestIds(): string[] {
  return sessionCallInputs("sendToSession").map(
    (input) => (input as { requestId: string }).requestId,
  );
}

/** 一条已完成、汇报还没送达的任务与它的主任务。 */
function boardWithDoneTask(): { board: ReturnType<typeof boardWith>; task: Task } {
  const parent: ParentInfo = {
    title: "主任务标题",
    sessionRef: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
    missing: false,
    unreachable: false,
    updatedAt: NOW,
  };
  const task = taskWith("T-0000001", {
    status: "done",
    assigneeSessionId: "sess_child_1",
    title: "修复登录超时",
    receiptAt: NOW,
    resultSummary: "已修好",
    doneAt: NOW,
  });
  return { board: boardWith([task], { parents: { [PARENT_SESSION_ID]: parent } }), task };
}

/** 一轮里什么都没发生：notifyRound 只按看板上的送达标记决定发什么。 */
const NO_EVENTS = { claimed: [], done: [], failed: [], blocked: [] };

describe("回归 · 汇报投递的幂等键", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("发送结果不明时重发用同一个请求身份：主任务不会被唤醒两次", async () => {
    const ctx = createContext();
    const { board } = boardWithDoneTask();
    // 宿主说不准有没有接受（消息可能已经入队）。
    state.sendToSessionOutcome = returns({
      requestId: "req-1",
      session: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
      operation: {
        session: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
        sessionId: PARENT_SESSION_ID,
        commandId: "cmd-1",
      },
      admission: "unknown",
      delivery: "unknown",
    });
    await notifyRound(ctx, board, NO_EVENTS, configWith({}), NOW);
    // 送达标记没有写上（发送结果不明），下一轮又发同一条汇报。
    await notifyRound(ctx, board, NO_EVENTS, configWith({}), NOW);
    expect(sessionCallInputs("sendToSession")).toHaveLength(2);
    expect(requestIds()[0]).toBe(requestIds()[1]);
    expect(requestIds()[0]).toMatch(/^task-board:report:/);
  });

  it("手动「重发汇报」用新的请求身份：宿主不会把它当成重复命令而什么也不发", async () => {
    const ctx = createContext();
    const { board } = boardWithDoneTask();
    await notifyRound(ctx, board, NO_EVENTS, configWith({}), NOW);
    await resendReports(ctx, board, ["T-0000001"], configWith({}), NOW + 1000);
    expect(sessionCallInputs("sendToSession")).toHaveLength(2);
    expect(requestIds()[0]).not.toBe(requestIds()[1]);
  });

  it("内容不同的两条汇报用不同的请求身份", async () => {
    const ctx = createContext();
    const { board, task } = boardWithDoneTask();
    await notifyRound(ctx, board, NO_EVENTS, configWith({}), NOW);
    const other = { ...task, title: "换了标题" };
    await notifyRound(ctx, boardWith([other], board.parents), NO_EVENTS, configWith({}), NOW);
    expect(requestIds()[0]).not.toBe(requestIds()[1]);
  });
});

describe("回归 · 汇报的幂等键要认得出轮次", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("正文相同但语义不同的两轮汇报（任务被重新打开后）用不同的请求身份", async () => {
    const ctx = createContext();
    const { board, task } = boardWithDoneTask();
    await notifyRound(ctx, board, NO_EVENTS, configWith({}), NOW);
    // 重新打开后又完成了一次，结果文字与上一次一样：正文逐字节相同，但这是另一轮汇报。
    const reopened = reopenTask(board, task.id, NOW);
    const again = reopened.tasks.map((item) => ({
      ...item,
      status: "done" as const,
      reportedAt: null,
      resultSummary: task.resultSummary,
      docsNote: task.docsNote,
      docsReported: task.docsReported,
      doneAt: NOW + 1000,
    }));
    await notifyRound(ctx, boardWith(again, board.parents), NO_EVENTS, configWith({}), NOW + 1000);
    expect(sessionCallInputs("sendToSession")).toHaveLength(2);
    expect(requestIds()[0]).not.toBe(requestIds()[1]);
  });

  it("投递确定失败后换一把请求身份重试：宿主记住的那次失败不会把汇报永远挡住", async () => {
    const ctx = createContext();
    const { board } = boardWithDoneTask();
    // 宿主拒收：确定没送达，宿主会把这次失败记在 settled 表里，同一把键此后再发也只会回放那次失败。
    state.sendToSessionOutcome = returns({
      requestId: "req-1",
      session: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
      operation: {
        session: appSessionRef(PARENT_SESSION_ID, DEFAULT_PROJECT),
        sessionId: PARENT_SESSION_ID,
        commandId: "cmd-1",
      },
      admission: "rejected",
      delivery: "none",
      reason: "目标不可写",
    });
    const failed = await notifyRound(ctx, board, NO_EVENTS, configWith({}), NOW);
    expect(failed.tasks[0]?.attemptEpoch).toBe(1);
    expect(failed.tasks[0]?.reportedAt).toBeNull();
    // 下一轮换了一把键，宿主不会再回放那次失败。
    state.sendToSessionOutcome = null;
    await notifyRound(ctx, failed, NO_EVENTS, configWith({}), NOW + 1000);
    expect(requestIds()[0]).not.toBe(requestIds()[1]);
  });
});
