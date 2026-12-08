// createChildSession 的用例：建子会话时发给宿主的入参长什么样，宿主的各种回执怎样变成成功或失败。
//
// 三组：成功（入参严格三个字段、requestId 由调用方给、项目引用原样传回）；宿主正常回执但没有创建（rejected、
// unknown、created 却没有会话引用）；宿主抛错（原因写成「宿主拒绝:」加 code 与 message）。
// 入参里没有权限模式：宿主只允许给插件自己项目里的会话指定模式，带上就建不成（capabilityGateway）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChildSession } from "../../extension/sessionApi.mjs";
import type {
  CreateChildSessionInput,
  CreateChildSessionResult,
  HostProjectRef,
} from "../../extension/sessionApi.mjs";
import {
  DEFAULT_PROJECT,
  DEFAULT_PROJECT_ID,
  appSessionRef,
  createContext,
  hostError,
  lastSessionInput,
  rejectedCreateResult,
  resetState,
  returns,
  sessionCallInputs,
  state,
  throws,
  unknownCreateResult,
} from "../helpers.js";
import type { CreateSessionInput, CreateSessionResultView } from "../helpers.js";
import { recordCall, teardownAndCheckHostInputs } from "./caseUtils.js";

/** 一次认领要建的子会话。 */
const INPUT: CreateChildSessionInput = {
  projectRef: DEFAULT_PROJECT,
  prompt: "修复登录超时",
  requestId: "req-claim-1",
};

/** 它对应发给宿主的入参：项目引用的字段名是 project，不是 projectRef。 */
const HOST_INPUT = {
  project: { kind: "app", projectId: DEFAULT_PROJECT_ID },
  prompt: "修复登录超时",
  requestId: "req-claim-1",
};

/** 等价的调用结果，便于下面把入参换掉再调。 */
async function create(input: CreateChildSessionInput): Promise<CreateChildSessionResult> {
  return createChildSession(createContext(), input);
}

describe("sessionApi · createChildSession", () => {
  beforeEach(resetState);
  afterEach(teardownAndCheckHostInputs);

  it("创建成功：入参严格是 project、prompt、requestId 三个字段，带回新会话的 id", async () => {
    expect(await create(INPUT)).toEqual({ ok: true, sessionId: "sess_child_1", uncertain: false });
    // toStrictEqual：多出一个值 undefined 的键、少一个键、类型不同都算不相等。
    expect(lastSessionInput("createSession")).toStrictEqual(HOST_INPUT);
  });

  it("入参不带权限模式：宿主只允许给插件自己项目里的会话指定模式，带上会被 forbidden 拒绝", async () => {
    await create(INPUT);
    expect("mode" in (lastSessionInput("createSession") as Record<string, unknown>)).toBe(false);
  });

  it("重试时调用方给的 requestId 原样传给宿主，不会被换掉（它是幂等键）", async () => {
    const ctx = createContext();
    await createChildSession(ctx, INPUT);
    state.createSessionOutcome = throws(
      hostError("host-unavailable", "no Window Host is connected"),
    );
    expect(await createChildSession(ctx, INPUT)).toEqual({
      ok: false,
      reason: "宿主拒绝:host-unavailable no Window Host is connected",
      uncertain: true,
    });
    expect(sessionCallInputs("createSession")).toStrictEqual([HOST_INPUT, HOST_INPUT]);
  });

  it("项目引用原样传回宿主：带 sourceServerId 时传过去；没有或是空串时没有这个键；多出来的字段不传", async () => {
    const dirty: HostProjectRef & { note: string } = {
      ...DEFAULT_PROJECT,
      sourceServerId: "server-1",
      note: "看板数据里多出来的字段",
    };
    await create({ ...INPUT, projectRef: dirty });
    expect(lastSessionInput("createSession")).toStrictEqual({
      ...HOST_INPUT,
      project: { kind: "app", projectId: DEFAULT_PROJECT_ID, sourceServerId: "server-1" },
    });

    await create({ ...INPUT, projectRef: { ...DEFAULT_PROJECT, sourceServerId: "" } });
    expect(lastSessionInput("createSession")).toStrictEqual(HOST_INPUT);
  });

  it("宿主没有创建（creation 为 rejected）就算失败，原因用宿主给的 reason；这是确定拒绝", async () => {
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    expect(await create(INPUT)).toEqual({ ok: false, reason: "项目不可用", uncertain: false });
  });

  it("creation 是 unknown 但回执里带着会话：会话已经建出来了，认下它（uncertain）", async () => {
    state.createSessionOutcome = returns(
      unknownCreateResult(appSessionRef("sess_child_9", DEFAULT_PROJECT)),
    );
    expect(await create(INPUT)).toEqual({ ok: true, sessionId: "sess_child_9", uncertain: true });
  });

  it("creation 不是 created、回执里又没有 reason 时，原因里说明 creation 的值", async () => {
    const outcomes: readonly CreateSessionResultView[] = [
      { requestId: "req-claim-1", creation: "unknown", firstInput: "unknown", delivery: "unknown" },
      {
        requestId: "req-claim-1",
        creation: "rejected",
        firstInput: "rejected",
        delivery: "none",
        reason: "",
      },
    ];
    for (const outcome of outcomes) {
      state.createSessionOutcome = returns(outcome);
      expect(await create(INPUT), outcome.creation).toEqual({
        ok: false,
        reason: `宿主没有返回可用的子会话（creation="${outcome.creation}"）`,
        uncertain: outcome.creation !== "rejected",
      });
    }
  });

  it("creation 是 created、回执里却没有可用的会话引用时，同样算失败", async () => {
    const outcomes: readonly CreateSessionResultView[] = [
      { requestId: "req-claim-1", creation: "created", firstInput: "rejected", delivery: "none" },
      {
        requestId: "req-claim-1",
        creation: "created",
        firstInput: "rejected",
        delivery: "none",
        session: appSessionRef("", DEFAULT_PROJECT),
      },
    ];
    for (const outcome of outcomes) {
      state.createSessionOutcome = returns(outcome);
      expect(await create(INPUT)).toEqual({
        ok: false,
        reason: '宿主没有返回可用的子会话（creation="created"）',
        uncertain: true,
      });
    }
  });

  it("回执不是一个对象时算失败", async () => {
    state.createSessionOutcome = returns(null as unknown as CreateSessionResultView);
    expect(await create(INPUT)).toEqual({
      ok: false,
      reason: "宿主的回执不是一个对象",
      uncertain: true,
    });
  });

  it("宿主抛错：原因是「宿主拒绝:」加错误的 code 与 message，不向上抛", async () => {
    state.createSessionOutcome = throws(hostError("not-granted", "尚未授权"));
    expect(await create(INPUT)).toEqual({
      ok: false,
      reason: "宿主拒绝:not-granted 尚未授权",
      uncertain: false,
    });
  });

  it("抛出的东西上没有可用的 code 或 message 时也不出错", async () => {
    const cases: readonly (readonly [Error, string])[] = [
      [new Error("宿主断开"), "宿主拒绝:unknown 宿主断开"],
      [new Error(""), "宿主拒绝:unknown"],
      [Object.assign(new Error("会话换代了"), { code: 42 }), "宿主拒绝:unknown 会话换代了"],
    ];
    for (const [error, reason] of cases) {
      state.createSessionOutcome = throws(error);
      expect(await create(INPUT), reason).toEqual({ ok: false, reason, uncertain: true });
    }
    // 抛出的不是 Error（例如被 reject 的一段文字）：取它的字符串形式当 message。
    const rejected: unknown = "宿主断开";
    const ctx = createContext();
    ctx.sessions.createSession.mockImplementationOnce(
      async (input: CreateSessionInput): Promise<CreateSessionResultView> => {
        recordCall("createSession", input);
        throw rejected;
      },
    );
    expect(await createChildSession(ctx, INPUT)).toEqual({
      ok: false,
      reason: "宿主拒绝:unknown 宿主断开",
      uncertain: true,
    });
  });

  it("项目引用不合法时不调宿主，直接算失败并说明原因", async () => {
    const bad: readonly HostProjectRef[] = [
      { kind: "app", projectId: "" },
      { kind: "cli", workspacePath: "/Users/me/project" } as unknown as HostProjectRef,
    ];
    for (const projectRef of bad) {
      expect(await create({ ...INPUT, projectRef })).toEqual({
        ok: false,
        reason: "主任务所在项目的引用不合法，无法新建子会话",
        uncertain: false,
      });
    }
    expect(sessionCallInputs("createSession")).toEqual([]);
  });
});
