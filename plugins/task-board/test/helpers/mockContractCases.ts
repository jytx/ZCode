// 测试辅助的自检：mock 的行为——回执、摘要与入参的形状，交给宿主真实的 schema 校验。
//
// 为什么单独一个文件：先前对整个插件跑 oxfmt，长行被拆成多行，mockContract.test.ts 涨过 300 行门禁，
// 拆成「入口 + 用例」两个文件——本文件装「mock 的行为」的全部用例，入口留 fixtures 用例与编译期断言。
// 文件名不带 .test.：vitest 的 include 是 test/**/*.test.ts，不带后缀就不会被单独收集，只从入口进入
// （否则同一条用例会跑两遍）；仓库根的工程门禁配置 include 是登记表，只登记入口，本文件经入口的导入被带上。
//
// 为什么需要：后面所有阶段都用 helpers 的 mock。mock 的形状若与宿主不一致，那些测试测的只是插件与一份错误的假宿主的配合。
// 返回值的类型（helpers/hostShapes.ts）直接取宿主导出的类型，能挡住字段名与类型的漂移；但 schema 里的约束类型表达不了
// （created 必须带 session、admission 与 delivery 不能自相矛盾、identifier 不能带首尾空白），所以运行时再跑一遍 schema。
//
// 契约用相对路径导入，不用 "#session-control/contract/…" 子路径：后者只有本插件的 vitest 配置配了别名，
// 仓库根的工程门禁配置没有那个别名，用相对路径才能让入口登记进 scripts/engineering-test-files.json，
// 让 pnpm test:engineering 与 verify:pre-push 也跑到这里（设计文档 13.8）。
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import * as commonContract from "../../../../packages/session-control/src/contract/common.js";
import * as resultsContract from "../../../../packages/session-control/src/contract/results.js";
import {
  DEFAULT_PROJECT,
  appSessionRef,
  assistantTexts,
  cleanupState,
  createContext,
  hostError,
  rejectedCreateResult,
  resetState,
  returns,
  sessionCallInputs,
  setSessionStatus,
  state,
  summaryView,
  throws,
} from "../helpers.js";
import type { CreateSessionInput } from "../helpers.js";

/** 子会话引用：入口的 fixtures 用例与本文件的 mock 用例都用它，故导出。 */
export const REF = appSessionRef("sess_child_1", DEFAULT_PROJECT);

/** 断言一个值通过宿主 schema；入口的 fixtures 用例也用它，故导出。 */
export function passes(schema: z.ZodType, value: unknown): void {
  const parsed = schema.safeParse(value);
  expect(parsed.success, JSON.stringify(value)).toBe(true);
}

describe("测试辅助 · mock 的行为", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("createSession 默认创建成功：回执通过 schema，requestId 等于入参给的，会话建在入参给的项目下", async () => {
    const ctx = createContext();
    const input: CreateSessionInput = {
      project: DEFAULT_PROJECT,
      prompt: "修复登录",
      requestId: "req-1",
      mode: "guarded",
    };
    const first = await ctx.sessions.createSession(input);
    passes(resultsContract.createSessionResultSchema, first);
    expect(first).toMatchObject({
      requestId: "req-1",
      creation: "created",
      session: { sessionId: "sess_child_1", project: DEFAULT_PROJECT },
    });
    // 没给 requestId 时宿主会补一个；没给项目时建在默认项目下；每调一次得到一个新的会话。
    const second = await ctx.sessions.createSession({ prompt: "x" });
    passes(resultsContract.createSessionResultSchema, second);
    expect(second.session?.sessionId).toBe("sess_child_2");
    expect(second.session?.project?.projectId).toBe(DEFAULT_PROJECT.projectId);
    expect(second.operation?.sessionId).toBe("sess_child_2");
    expect(second.requestId).not.toBe(first.requestId);
    expect(sessionCallInputs("createSession")).toEqual([input, { prompt: "x" }]);
  });

  it("sendToSession 默认接受并立即开跑：回执通过 schema，requestId 等于入参给的", async () => {
    const result = await createContext().sessions.sendToSession({
      sessionId: "sess_parent_1",
      prompt: "进度同步",
      requestId: "req-2",
    });
    passes(resultsContract.sendToSessionResultSchema, result);
    expect(result).toMatchObject({
      requestId: "req-2",
      admission: "accepted",
      delivery: "start_now",
      session: { sessionId: "sess_parent_1" },
      operation: { sessionId: "sess_parent_1" },
    });
  });

  it("readSession 的 summary 视图返回登记的值；messages 视图按 cursor 分页，拼起来是全部消息", async () => {
    setSessionStatus("sess_child_1", "running");
    state.messagesBySession["sess_child_1"] = assistantTexts("一", "二", "三", "四", "五");
    state.messagePageSize = 2;
    const ctx = createContext();
    const summary = await ctx.sessions.readSession({ sessionId: "sess_child_1", view: "summary" });
    passes(resultsContract.readSessionResultSchema, summary);
    expect(summary).toEqual(
      summaryView(appSessionRef("sess_child_1", null), "running", "sess_child_1"),
    );

    const read = (cursor: string | undefined, limit: number | undefined) =>
      ctx.sessions.readSession({ sessionId: "sess_child_1", view: "messages", cursor, limit });
    const first = await read(undefined, undefined);
    passes(resultsContract.readSessionResultSchema, first);
    expect(first).toMatchObject({
      view: "messages",
      messages: [{ text: "一" }, { text: "二" }],
      nextCursor: "2",
    });
    const second = await read("2", undefined);
    expect(second).toMatchObject({ messages: [{ text: "三" }, { text: "四" }], nextCursor: "4" });
    const last = await read("4", undefined);
    expect(last).toMatchObject({ messages: [{ text: "五" }] });
    expect("nextCursor" in last).toBe(false);
    // limit 入参覆盖页大小；没登记消息的会话返回空列表；游标不是下标是入参错误。
    expect(await read(undefined, 3)).toMatchObject({
      messages: [{ text: "一" }, { text: "二" }, { text: "三" }],
      nextCursor: "3",
    });
    setSessionStatus("sess_child_2", "idle");
    expect(
      await ctx.sessions.readSession({ sessionId: "sess_child_2", view: "messages" }),
    ).toMatchObject({ messages: [] });
    await expect(read("abc", undefined)).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("setSessionStatus 保留已登记引用的项目归属与标题", () => {
    state.sessionStates["sess_child_1"] = summaryView(REF, "running", "T-3 修复登录");
    setSessionStatus("sess_child_1", "idle");
    expect(state.sessionStates["sess_child_1"]).toEqual(summaryView(REF, "idle", "T-3 修复登录"));
  });

  it("renameSession / setSessionArchived / openSession：回执通过 schema，随后读到的摘要就是新值", async () => {
    state.sessionStates["sess_child_1"] = summaryView(REF, "running", "子任务");
    const ctx = createContext();
    const renamed = await ctx.sessions.renameSession({
      sessionId: "sess_child_1",
      title: "T-3 修复登录",
      requestId: "req-3",
    });
    passes(commonContract.mutationResultSchema, renamed);
    expect(renamed.requestId).toBe("req-3");
    expect(
      await ctx.sessions.readSession({ sessionId: "sess_child_1", view: "summary" }),
    ).toMatchObject({
      summary: { title: "T-3 修复登录", status: "running", session: { project: DEFAULT_PROJECT } },
    });
    const archived = await ctx.sessions.setSessionArchived({
      sessionId: "sess_child_1",
      archived: true,
    });
    passes(commonContract.mutationResultSchema, archived);
    expect(
      await ctx.sessions.readSession({ sessionId: "sess_child_1", view: "summary" }),
    ).toMatchObject({
      summary: { archived: true },
    });
    const opened = await ctx.sessions.openSession({ sessionId: "sess_child_1" });
    passes(commonContract.openSessionResultSchema, opened);
    expect(opened).toEqual({ status: "opened" });
  });

  it("预设行为：returns / throws 生效，调用照常被记录", async () => {
    const ctx = createContext();
    state.createSessionOutcome = throws(hostError("not-granted", "尚未授权"));
    await expect(ctx.sessions.createSession({ prompt: "x" })).rejects.toMatchObject({
      code: "not-granted",
      name: "ExtensionError",
    });
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    expect(await ctx.sessions.createSession({ prompt: "x" })).toMatchObject({
      creation: "rejected",
      delivery: "none",
    });
    state.sendToSessionOutcome = throws(new Error("宿主断开"));
    await expect(
      ctx.sessions.sendToSession({ sessionId: "sess_parent_1", prompt: "x" }),
    ).rejects.toThrow("宿主断开");
    expect(state.sessionCalls.map((call) => call.name)).toEqual([
      "createSession",
      "createSession",
      "sendToSession",
    ]);
  });

  it("没登记的会话读不到（forbidden，与宿主一致）；没给目标会话是入参错误（invalid-input）", async () => {
    const ctx = createContext();
    const missing = { sessionId: "sess_nobody" };
    await expect(ctx.sessions.readSession({ ...missing, view: "summary" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(ctx.sessions.readSession({ ...missing, view: "messages" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(ctx.sessions.renameSession({ ...missing, title: "x" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(ctx.sessions.readSession({ view: "summary" })).rejects.toMatchObject({
      code: "invalid-input",
    });
    // 没登记的会话打得不开，但那不是错误。
    expect(await ctx.sessions.openSession(missing)).toMatchObject({ status: "unavailable" });
  });

  it("其余成员：日志、界面语言、授权档位、视图注册、通知", async () => {
    const ctx = createContext();
    ctx.log.warn("一条", 1);
    expect(state.logCalls).toEqual([{ level: "warn", args: ["一条", 1] }]);
    expect(await ctx.env.get()).toEqual({ locale: "zh-CN" });
    expect(await ctx.grants.request()).toEqual({ granted: ["sessions.write", "notifications"] });
    state.granted = [];
    expect(await ctx.grants.request()).toEqual({ granted: [] });
    const definition = { entry: "./ui/board.html" };
    ctx.views.register("board", definition);
    expect(state.viewDefinitions.board).toBe(definition);
    expect(await ctx.views.open("board", "app")).toBeUndefined();
    const shown = await ctx.notifications.show({ title: "阻塞", body: "T-3 卡在审批上" });
    expect(shown).toEqual({ shown: true });
    expect(await ctx.workbench.visibleSessions()).toEqual([]);
  });

  it("resetState / cleanupState：每个用例一个新的临时目录，字段全部重置；重复清理没有影响", async () => {
    const before = state.dataPath;
    state.createdSessionCount = 9;
    state.sessionCalls.push({ name: "readSession", input: {} });
    await resetState();
    expect(state.dataPath).not.toBe(before);
    expect(state.createdSessionCount).toBe(0);
    expect(state.sessionCalls).toEqual([]);
    await cleanupState();
    expect(state.dataPath).toBe("");
    await cleanupState();
  });
});
