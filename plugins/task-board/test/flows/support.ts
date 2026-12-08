// flows 用例共用的小工具：固定的当前时刻、带改动量的配置、宿主 schema 校验、纯函数断言，以及几样常见的夹具
// （主任务信息、处于不同阶段的任务、从 mock 里取入参）。
//
// 放在 flows/ 子目录：test/ 根目录的文件数已到上限（README），而每个用例文件都要用到这里的几样东西。
// 文件名不带 .test.，vitest 只从上级的 flows.test.ts 进入本文件（否则同一条用例会跑两遍）；
// 类型检查同样经 flows.test.ts 的导入覆盖到本文件。
import { expect } from "vitest";
import type { ZodType } from "zod";
import { boardWith, sessionCallInputs, state, summaryView, taskWith } from "../helpers.js";
import { DEFAULT_PROJECT, appSessionRef } from "../helpers.js";
import type { CreateSessionInput, SendToSessionInput } from "../helpers.js";
import {
  appCreateSessionInputSchema,
  appSendToSessionInputSchema,
} from "../../../../packages/session-control/src/contract/app.js";
import type { BoardConfig } from "../../core/config.mjs";
import { defaultConfig } from "../../core/config.mjs";
import type { Board, ParentInfo, Task } from "../../core/types.mjs";
import type { RoundEvents } from "../../extension/flows/templates.mjs";

/** 宿主 createSession 的入参 schema：认领与完善说明建子会话时用。 */
export const CREATE_SESSION_SCHEMA = appCreateSessionInputSchema;

/** 宿主 sendToSession 的入参 schema：给主任务发汇报时用。 */
export const SEND_SESSION_SCHEMA = appSendToSessionInputSchema;

/** 所有用例共用的「当前时刻」：流程只用调用方传入的 now，不读系统时钟，所以时间点可以随便造。 */
export const NOW = 1_700_000_000_000;

/** 一分钟的毫秒数，用来造「几分钟前」的时间点。 */
export const MINUTE = 60_000;

/**
 * 全角冒号。实现里的文案用全角标点（与设计文档的示例逐字一致），断言里需要冒号的地方用这个常量拼，
 * 免得用例里把全角写成半角、或者反过来。
 */
export const FULL_COLON = "\uFF1A";

/** 汇报结尾的固定一句（设计文档 5.3），按码位写出，断言不受书写时全角半角的影响。 */
export const CLOSING_LINE =
  "\u4EC5\u540C\u6B65\uFF0C\u65E0\u9700\u9010\u6761\u56DE\u590D\uFF1B\u8BE6\u60C5\u7528 get_task_reports \u67E5\u8BE2\u3002";

/** 用例里当执行者的子会话 id，与夹具里的 CHILD_SESSION_ID 相同。 */
export const CHILD = "sess_child_1";

/** 用例里当主任务的会话 id，与夹具里的 PARENT_SESSION_ID 相同。 */
export const PARENT = "sess_parent_1";

/** 一轮里什么都没发生：notifyRound 只按看板上的送达标记决定发什么，events 只用来记日志。 */
export const NO_EVENTS: RoundEvents = { claimed: [], done: [], failed: [], blocked: [] };

/** 默认配置加上若干改动。 */
export function configWith(patch: Partial<BoardConfig>): BoardConfig {
  return { ...defaultConfig(), ...patch };
}

/**
 * 把 mock 收到的入参交给宿主真实的 schema 校验（设计文档 13.8）：入参的形状写错时，测出来的只是插件与假宿主的配合。
 * @param schema 宿主契约里的入参 schema
 * @param inputs mock 收到的入参
 * @param what 说明是哪种调用，写进失败信息
 */
export function expectHostAccepts(schema: ZodType, inputs: readonly unknown[], what: string): void {
  expect(inputs.length, `${what}：至少应当调用一次`).toBeGreaterThan(0);
  for (const input of inputs) {
    const parsed = schema.safeParse(input);
    expect(parsed.success, `${what}：入参应当通过宿主的 schema ${JSON.stringify(input)}`).toBe(
      true,
    );
  }
}

/**
 * 调用一个纯函数或流程函数，断言每个入参在调用前后 deeply equal，然后返回它的结果。
 * @param call 要执行的调用
 * @param inputs 需要核对没有被改动的入参
 * @returns call 的返回值
 */
export async function expectPure<T>(call: () => T, ...inputs: readonly unknown[]): Promise<T> {
  const before = inputs.map((input) => structuredClone(input));
  const result = await call();
  for (const [index, input] of inputs.entries()) {
    expect(input, "入参在调用之后应当与调用之前 deeply equal").toEqual(before[index]);
  }
  return result;
}

/**
 * 在 mock 里登记一个主任务的会话：带项目、可以读到。认领时子会话就建在它带的项目下。
 * @param sessionId 主任务的会话 id
 * @param title 主任务的标题
 */
export function registerParent(sessionId: string, title: string): void {
  state.sessionStates[sessionId] = summaryView(
    appSessionRef(sessionId, DEFAULT_PROJECT),
    "idle",
    title,
  );
}

/**
 * 一份够用的主任务信息：有标题、有带项目的会话引用、读得到、可达。
 * @param sessionId 主任务的会话 id
 * @param title 主任务的标题
 * @returns 主任务信息
 */
export function parentReady(sessionId: string, title: string): ParentInfo {
  return {
    title,
    sessionRef: appSessionRef(sessionId, DEFAULT_PROJECT),
    missing: false,
    unreachable: false,
    updatedAt: NOW,
  };
}

/** 取看板上的某条任务；没有就报错。 */
export function taskOf(board: Board, id: string): Task {
  const task = board.tasks.find((item) => item.id === id);
  if (task === undefined) throw new Error(`看板上没有任务 ${id}`);
  return task;
}

/** mock 收到的第 index 次 createSession 入参（从 0 数）；没有被调用那么多次就报错。 */
export function createInput(index: number): CreateSessionInput {
  const input = sessionCallInputs("createSession")[index];
  if (input === undefined) throw new Error(`createSession 没有被调用第 ${index + 1} 次`);
  return input as CreateSessionInput;
}

/** mock 收到的 sendToSession 入参，按发生顺序。 */
export function sentInputs(): SendToSessionInput[] {
  return sessionCallInputs("sendToSession").map((input) => input as SendToSessionInput);
}

/** 一条在途任务：已经认领，执行者是 CHILD，认领于 30 分钟前，其余字段按 patch。 */
export function activeTask(id: string, status: "running" | "blocked", patch: Partial<Task>): Task {
  return taskWith(id, { status, assigneeSessionId: CHILD, claimedAt: NOW - 30 * MINUTE, ...patch });
}

/** 一条已认领、回执还没送达的任务。 */
export function claimedTask(id: string): Task {
  return taskWith(id, {
    title: "修复登录超时",
    status: "running",
    assigneeSessionId: CHILD,
    claimedAt: NOW,
  });
}

/** 一条已完成、汇报还没送达的任务。 */
export function doneTask(id: string, parentSessionId: string): Task {
  return taskWith(id, {
    parentSessionId,
    title: "补充鉴权文档",
    status: "done",
    assigneeSessionId: CHILD,
    receiptAt: NOW - MINUTE,
    resultSummary: "已补令牌刷新一节",
    docsNote: "- docs/auth.md：补充一节",
    docsReported: true,
    doneAt: NOW,
  });
}

/** 一条已失败、汇报还没送达的任务。 */
export function failedTask(id: string): Task {
  return taskWith(id, {
    title: "修复并发崩溃",
    status: "failed",
    lastError: `认领失败${FULL_COLON}项目不可用`,
    doneAt: NOW,
  });
}

/** 一条已阻塞、还没通知过的任务（回执早已送达）。 */
export function blockedTask(id: string): Task {
  return taskWith(id, {
    title: "补充并发测试",
    status: "blocked",
    assigneeSessionId: CHILD,
    claimedAt: NOW - 30 * MINUTE,
    receiptAt: NOW - MINUTE,
    blockedSince: NOW - 20 * MINUTE,
  });
}

/**
 * 一个看板：只有 PARENT 一个主任务，它的信息齐全（带项目、可达）；
 * extra 用来给出 briefs，或覆盖 parents。
 */
export function boardWithParent(tasks: readonly Task[], extra: Partial<Board>): Board {
  return boardWith(tasks, { parents: { [PARENT]: parentReady(PARENT, "主任务标题") }, ...extra });
}
