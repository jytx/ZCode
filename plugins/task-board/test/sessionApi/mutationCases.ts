// renameSession 与 archiveSession 的用例：这两个动作都是「尽力而为」——失败只记一条 warn，不向上抛。
//
// 成功时要核对发给宿主的入参（会话 id、标题 / archived、本文件生成的 requestId）；失败分两种：宿主抛错，
// 宿主正常回执但没有生效（status 不是 applied）或回执根本不是对象。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archiveSession, renameSession } from "../../extension/sessionApi.mjs";
import {
  DEFAULT_PROJECT,
  appSessionRef,
  createContext,
  lastSessionInput,
  logArgs,
  resetState,
  state,
  summaryView,
} from "../helpers.js";
import type { MockHostContext, MutationResult, RenameSessionInput } from "../helpers.js";
import { recordCall, teardownAndCheckHostInputs } from "./caseUtils.js";

/** 被改名、被归档的会话。 */
const SESSION_ID = "sess_child_1";

/** 它的会话引用。 */
const REF = appSessionRef(SESSION_ID, DEFAULT_PROJECT);

/** 登记这个会话（标题「子任务」，正在运行），让 mock 认得它。 */
function seed(): void {
  state.sessionStates[SESSION_ID] = summaryView(REF, "running", "子任务");
}

/** 每条 warn 日志的第一项参数转成字符串。 */
function warnTexts(): string[] {
  return logArgs("warn").map((args) => String(args[0]));
}

/**
 * 让 mock 的 renameSession 的下一次调用返回给定回执，并照 mock 的做法记下入参。
 * mock 默认总是「已生效」；「没有生效」「回执不是对象」只能在这里造。
 * @param ctx mock 上下文
 * @param outcome 这一次调用返回的值（可以是不合规的）
 */
function answerRenameOnceWith(ctx: MockHostContext, outcome: unknown): void {
  ctx.sessions.renameSession.mockImplementationOnce(
    async (input: RenameSessionInput): Promise<MutationResult> => {
      recordCall("renameSession", input);
      return outcome as MutationResult;
    },
  );
}

describe("sessionApi · renameSession / archiveSession", () => {
  beforeEach(resetState);
  afterEach(teardownAndCheckHostInputs);

  it("改名：入参带会话 id、新标题与 requestId；成功时不记日志", async () => {
    seed();
    await renameSession(createContext(), SESSION_ID, "T-3 修复登录");
    expect(lastSessionInput("renameSession")).toStrictEqual({
      sessionId: SESSION_ID,
      title: "T-3 修复登录",
      requestId: expect.any(String),
    });
    expect(state.sessionStates[SESSION_ID]?.summary.title).toBe("T-3 修复登录");
    expect(logArgs("warn")).toEqual([]);
  });

  it("归档：入参把 archived 设为 true 并带 requestId；成功时不记日志", async () => {
    seed();
    await archiveSession(createContext(), SESSION_ID);
    expect(lastSessionInput("setSessionArchived")).toStrictEqual({
      sessionId: SESSION_ID,
      archived: true,
      requestId: expect.any(String),
    });
    expect(state.sessionStates[SESSION_ID]?.summary.archived).toBe(true);
    expect(logArgs("warn")).toEqual([]);
  });

  it("宿主抛错（会话已不存在）时只各记一条 warn，不向上抛", async () => {
    // 没登记过的会话，mock 的改名与归档都抛 forbidden（宿主对读不到的目标就是这个码）。
    const ctx = createContext();
    await expect(renameSession(ctx, SESSION_ID, "T-3 修复登录")).resolves.toBeUndefined();
    await expect(archiveSession(ctx, SESSION_ID)).resolves.toBeUndefined();
    expect(warnTexts()).toHaveLength(2);
    for (const text of warnTexts()) expect(text).toContain("宿主拒绝:forbidden");
  });

  it("宿主正常回执但没有生效时记一条 warn，写明宿主给的原因", async () => {
    seed();
    const ctx = createContext();
    answerRenameOnceWith(ctx, { status: "rejected", requestId: "req-1", reason: "目标不可写" });
    await expect(renameSession(ctx, SESSION_ID, "T-3 修复登录")).resolves.toBeUndefined();
    expect(warnTexts()).toHaveLength(1);
    expect(warnTexts()[0]).toContain("目标不可写");
  });

  it("回执不是一个对象时也只记一条 warn", async () => {
    seed();
    const ctx = createContext();
    answerRenameOnceWith(ctx, null);
    await expect(renameSession(ctx, SESSION_ID, "T-3 修复登录")).resolves.toBeUndefined();
    expect(warnTexts()).toHaveLength(1);
    expect(warnTexts()[0]).toContain("回执不是一个对象");
  });
});
