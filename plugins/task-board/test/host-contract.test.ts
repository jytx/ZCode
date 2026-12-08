// 宿主契约可达性验证：确认测试能拿到宿主真实的会话契约（discuss/task-board-plugin-design.md 13.8）。
//
// 后续用例把 mock 收到的 createSession / sendToSession 入参交给这些 schema 校验，整条路才可靠，所以这里验证：
// 1. 经 vitest 别名导入的是契约源码本身：字段、严格性与宿主一致，不是替身；
// 2. 测试文件与契约源码用的是同一个 zod 实例，result.error instanceof z.ZodError 这类断言才成立；
// 3. 契约目录下每个文件都接得进来（别名与 test/host-contract/ 的类型桥接一一对应）。
//
// 契约用相对路径导入，不用 "#session-control/contract/…" 子路径：后者只有本插件的 vitest 配置配了别名，
// 仓库根的工程门禁配置没有那个别名，用相对路径才能把本文件登记进 scripts/engineering-test-files.json，
// 让 pnpm test:engineering 与 verify:pre-push 也跑到它（设计文档 13.8）。
import { z } from "zod";
import { describe, expect, it } from "vitest";
import * as appContract from "../../../packages/session-control/src/contract/app.js";
import * as cliContract from "../../../packages/session-control/src/contract/cli.js";
import * as commonContract from "../../../packages/session-control/src/contract/common.js";
import * as observationContract from "../../../packages/session-control/src/contract/observation.js";
import * as resultsContract from "../../../packages/session-control/src/contract/results.js";

/** 本扩展新建子会话时真实会发出的入参形状（设计文档 13.4 的 createChildSession）。 */
interface CreateSessionInput {
  project: { kind: "app"; projectId: string };
  prompt: string;
  requestId: string;
  mode: "guarded" | "build" | "yolo";
}

/** 宿主的 App 会话引用（common.ts 的 appSessionRefSchema）：子会话建在主任务所在项目下。 */
interface AppSessionRef {
  kind: "app";
  workspacePath: string;
  sessionId: string;
  project: { kind: "app"; projectId: string };
}

/** 契约目录下的五个文件与它们的模块对象：别名与类型桥接要一一对应，逐个验证接得进来。 */
const CONTRACT_FILES: ReadonlyArray<readonly [string, object]> = [
  ["app", appContract],
  ["cli", cliContract],
  ["common", commonContract],
  ["observation", observationContract],
  ["results", resultsContract],
];

/** 主任务所在项目的引用：建子会话、读会话都用它。 */
const PROJECT: CreateSessionInput["project"] = { kind: "app", projectId: "proj-1" };

/** 子会话的引用：回执与读会话都带它。 */
const CHILD_SESSION: AppSessionRef = {
  kind: "app",
  workspacePath: "/Users/me/project",
  sessionId: "sess_child_1",
  project: PROJECT,
};

/** 一条合法的 createSession 入参：下面的被拒入参在它上面逐项改坏一个字段。 */
const VALID_CREATE: CreateSessionInput = {
  project: PROJECT,
  prompt: "修复登录超时",
  requestId: "req-claim-1",
  mode: "guarded",
};

/**
 * 断言一组入参都被宿主 schema 拒绝，且拒绝原因是 zod 的校验错误。
 * 校验 instanceof 是为了确认本文件与契约源码加载的是同一个 zod，后续用例才能这样判断失败类型。
 * @param schema 待校验的宿主 schema
 * @param inputs 预期被拒绝的入参（形状不固定，按不可信数据处理）
 */
function expectAllRejected(schema: z.ZodType, inputs: ReadonlyArray<unknown>): void {
  for (const input of inputs) {
    const result = schema.safeParse(input);
    expect(result.success, JSON.stringify(input)).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(z.ZodError);
  }
}

describe("宿主会话契约", () => {
  it("契约目录下的每个文件都接得进来，且不是空模块", (): void => {
    for (const [name, contract] of CONTRACT_FILES) {
      expect(Object.keys(contract).length, `#session-control/contract/${name}`).toBeGreaterThan(0);
    }
  });

  it("createSession：扩展真实发出的入参通过，解析结果与入参一致", (): void => {
    const result = appContract.appCreateSessionInputSchema.safeParse(VALID_CREATE);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(VALID_CREATE);
  });

  it("createSession：缺项目、模式不开放、多出字段、项目种类不对、空白提示词都被拒", (): void => {
    const rejectedInputs: ReadonlyArray<unknown> = [
      { prompt: VALID_CREATE.prompt, requestId: VALID_CREATE.requestId, mode: VALID_CREATE.mode },
      { ...VALID_CREATE, mode: "plan" },
      { ...VALID_CREATE, extra: true },
      { ...VALID_CREATE, project: { kind: "cli", workspacePath: "/Users/me/project" } },
      { ...VALID_CREATE, prompt: "   " },
    ];
    expectAllRejected(appContract.appCreateSessionInputSchema, rejectedInputs);
  });

  it("sendToSession 与 readSession：按会话 id 调用通过，缺目标或视图名不对被拒", (): void => {
    const sent: Record<string, unknown> = {
      sessionId: CHILD_SESSION.sessionId,
      prompt: "进度同步 1 项",
      requestId: "req-notify-1",
    };
    const read: Record<string, unknown> = { sessionId: CHILD_SESSION.sessionId, view: "summary" };
    expect(appContract.appSendToSessionInputSchema.safeParse(sent).success).toBe(true);
    expect(appContract.appReadSessionInputSchema.safeParse(read).success).toBe(true);

    const rejectedSendInputs: ReadonlyArray<unknown> = [
      { prompt: "进度同步", requestId: "req-notify-2" },
      { sessionId: "child-1", prompt: "进度同步", requestId: "req-notify-2" },
    ];
    expectAllRejected(appContract.appSendToSessionInputSchema, rejectedSendInputs);
    expectAllRejected(appContract.appReadSessionInputSchema, [
      { sessionId: CHILD_SESSION.sessionId, view: "rows" },
    ]);
  });

  it("回执 schema：接受宿主真实形状，拒绝自相矛盾的回执（mock 造回执时可据此自检）", (): void => {
    const operation: Record<string, unknown> = {
      session: CHILD_SESSION,
      sessionId: CHILD_SESSION.sessionId,
      commandId: "cmd-1",
    };
    const created: Record<string, unknown> = {
      requestId: "req-claim-1",
      creation: "created",
      firstInput: "accepted",
      delivery: "start_now",
      session: CHILD_SESSION,
      operation,
    };
    const sent: Record<string, unknown> = {
      requestId: "req-notify-1",
      session: CHILD_SESSION,
      operation,
      admission: "accepted",
      delivery: "queued",
    };
    expect(resultsContract.createSessionResultSchema.safeParse(created).success).toBe(true);
    expect(resultsContract.sendToSessionResultSchema.safeParse(sent).success).toBe(true);

    const createdWithoutSession: Record<string, unknown> = { ...created, session: undefined };
    const contradictory: Record<string, unknown> = { ...sent, admission: "rejected" };
    expectAllRejected(resultsContract.createSessionResultSchema, [createdWithoutSession]);
    expectAllRejected(resultsContract.sendToSessionResultSchema, [contradictory]);
  });
});
