// sendToSession 的用例：发消息给主任务时发给宿主的入参长什么样，回执怎样变成成功或失败。
//
// 两点最容易错：端口 schema 里 requestId 必填（宿主端口不替插件补，扩展进程的包装才补），所以入参里必须带上；
// 只有 admission 为 accepted 才算成功。抛错不向上冒，改用 code 返回，调用方据 code（如 forbidden）决定后续。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sendToSession } from "../../extension/sessionApi.mjs";
import {
  DEFAULT_PROJECT,
  appSessionRef,
  createContext,
  hostError,
  lastSessionInput,
  rejectedSendResult,
  resetState,
  returns,
  sessionCallInputs,
  state,
  throws,
} from "../helpers.js";
import type { SendToSessionInput, SendToSessionResultView } from "../helpers.js";
import { recordCall, teardownAndCheckHostInputs } from "./caseUtils.js";

/** 收消息的会话（主任务）。 */
const SESSION_ID = "sess_parent_1";

/** 它的会话引用。 */
const REF = appSessionRef(SESSION_ID, DEFAULT_PROJECT);

/** 一次汇报的消息正文。 */
const PROMPT = "[任务看板] 进度同步 1 项";

/** 一次汇报的幂等键：由调用方给，重发时传同一个。 */
const REQUEST_ID = "req-report-1";

/** 一份合法的 sendToSession 回执，下面的变体在它上面改一个字段。 */
const ACCEPTED: SendToSessionResultView = {
  requestId: "req-fixture",
  session: REF,
  operation: { session: REF, sessionId: SESSION_ID, commandId: "cmd-1" },
  admission: "accepted",
  delivery: "start_now",
};

/** 从入参里取出 requestId。 */
function requestIdOf(input: unknown): unknown {
  return (input as { requestId?: unknown }).requestId;
}

describe("sessionApi · sendToSession", () => {
  beforeEach(resetState);
  afterEach(teardownAndCheckHostInputs);

  it("宿主接受并立即开跑：成功并带回投递方式；入参带会话 id、正文与 requestId", async () => {
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: true,
      delivery: "start_now",
    });
    expect(lastSessionInput("sendToSession")).toStrictEqual({
      sessionId: SESSION_ID,
      prompt: PROMPT,
      requestId: expect.any(String),
    });
  });

  it("宿主接受但排进了输入队列：成功，投递方式是 queued", async () => {
    state.sendToSessionOutcome = returns({ ...ACCEPTED, delivery: "queued" });
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: true,
      delivery: "queued",
    });
  });

  it("宿主接受但说不准怎么投递：仍算成功，投递方式原样带回 unknown", async () => {
    // 宿主的回执 schema 允许 accepted 与 unknown 同时出现（results.ts 的 validDelivery）。
    state.sendToSessionOutcome = returns({ ...ACCEPTED, delivery: "unknown" });
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: true,
      delivery: "unknown",
    });
  });

  it("requestId 由调用方给：同一把幂等键原样传给宿主（重发时宿主据此去重）", async () => {
    const ctx = createContext();
    await sendToSession(ctx, SESSION_ID, "第一条", "req-1");
    await sendToSession(ctx, SESSION_ID, "第一条", "req-1");
    const ids = sessionCallInputs("sendToSession").map(requestIdOf);
    expect(ids).toEqual(["req-1", "req-1"]);
  });

  it("宿主没有接受这条输入（admission 为 rejected）：失败，code 就是 admission 的值", async () => {
    state.sendToSessionOutcome = returns(rejectedSendResult(REF, "目标不可写"));
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: false,
      code: "rejected",
    });
  });

  it("宿主说不准有没有接受（admission 为 unknown）：失败，code 是 unknown", async () => {
    state.sendToSessionOutcome = returns({
      requestId: "req-fixture",
      session: REF,
      operation: { session: REF, sessionId: SESSION_ID, commandId: "cmd-1" },
      admission: "unknown",
      delivery: "unknown",
    });
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: false,
      code: "unknown",
    });
  });

  it("回执判形不过时算失败，code 是 unknown：不是对象、缺 admission、投递方式不认识", async () => {
    const bad: readonly unknown[] = [
      null,
      "accepted",
      { requestId: "req-fixture" },
      { ...ACCEPTED, delivery: "later" },
    ];
    for (const outcome of bad) {
      state.sendToSessionOutcome = returns(outcome as SendToSessionResultView);
      expect(
        await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID),
        JSON.stringify(outcome),
      ).toEqual({
        ok: false,
        code: "unknown",
      });
    }
  });

  it("宿主抛错：失败且 code 是宿主错误码（按它判断，例如 forbidden 表示主任务已不可达），不向上抛", async () => {
    state.sendToSessionOutcome = throws(hostError("forbidden", "target is out of scope"));
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: false,
      code: "forbidden",
    });
    state.sendToSessionOutcome = throws(new Error("宿主断开"));
    expect(await sendToSession(createContext(), SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: false,
      code: "unknown",
    });
  });

  it("抛出的不是 Error 时 code 记 unknown", async () => {
    const rejected: unknown = "宿主断开";
    const ctx = createContext();
    ctx.sessions.sendToSession.mockImplementationOnce(
      async (input: SendToSessionInput): Promise<SendToSessionResultView> => {
        recordCall("sendToSession", input);
        throw rejected;
      },
    );
    expect(await sendToSession(ctx, SESSION_ID, PROMPT, REQUEST_ID)).toEqual({
      ok: false,
      code: "unknown",
    });
  });
});
