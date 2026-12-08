// tools 用例共用的东西：夹具（看板、配置、主任务与子会话）、激活扩展、取工具表、调工具。
//
// 放在 tools/ 子目录：test/ 根目录的文件数已到上限（README），而每个用例文件都要用到这里的几样东西。
// 文件名不带 .test.，vitest 只从上级的 tools.test.ts 进入本文件（否则同一条用例会跑两遍）；
// 类型检查同样经 tools.test.ts 的导入覆盖到本文件。
//
// 夹具手写任务的全部字段，不调用 core 的函数造：夹具若依赖被测代码，被测代码错了夹具也跟着错，
// 测试就发现不了问题。

import { activate } from "../../extension/index.mjs";
import { isRecord } from "../../core/normalize.mjs";
import {
  DEFAULT_PROJECT,
  appSessionRef,
  createContext,
  createViewCall,
  state,
  summaryView,
  writeDataFile,
} from "../helpers.js";
import type { Board, Task } from "../../core/types.mjs";
import type { MockHostContext, ViewTool } from "../helpers.js";

/** 主任务会话 id：多数用例用它。 */
export const PARENT = "sess_parent_1";

/** 执行中的子会话 id。 */
export const CHILD = "sess_child_1";

/** 阻塞中的子会话 id。 */
export const BLOCKED_CHILD = "sess_child_2";

/** 执行中的任务 id。 */
export const RUNNING_TASK = "T-0000001";

/** 待认领的任务 id。 */
export const TODO_TASK = "T-0000002";

/** 已完成的任务 id。 */
export const DONE_TASK = "T-0000003";

/** 阻塞中的任务 id。 */
export const BLOCKED_TASK = "T-0000004";

/**
 * 造一条任务：字段全部写出来，再由 patch 覆盖几个。
 * @param id 任务 id
 * @param patch 要覆盖的字段
 * @returns 任务
 */
export function makeTask(id: string, patch: Partial<Task>): Task {
  const now = Date.now();
  return {
    id,
    type: "feature",
    title: `任务 ${id}`,
    details: "",
    detailsSource: "none",
    acceptance: "",
    priority: "medium",
    parentSessionId: PARENT,
    status: "todo",
    assigneeSessionId: null,
    inheritedBrief: null,
    resultSummary: "",
    docsNote: "",
    docsReported: false,
    claimedAt: null,
    doneAt: null,
    receiptAt: null,
    reportedAt: null,
    blockedSince: null,
    blockedNotified: false,
    sawRunning: false,
    claimFailures: 0,
    attemptEpoch: 0,
    lastError: "",
    refine: null,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

/**
 * 默认的看板：一条执行中的、一条待认领的、一条已完成的。
 *
 * 执行中的那条回执已送达、已完成的那条汇报已送达：初始扫描不会给它们发消息，
 * 用例断言「发了几条消息」时才不受初始扫描干扰。
 * @param extra 额外的任务
 * @returns 看板
 */
export function defaultBoard(extra: Task[]): Board {
  const now = Date.now();
  return {
    version: 1,
    tasks: [
      makeTask(RUNNING_TASK, {
        title: "修复登录超时",
        status: "running",
        assigneeSessionId: CHILD,
        claimedAt: now,
        receiptAt: now,
        sawRunning: true,
      }),
      makeTask(TODO_TASK, { title: "补充刷新令牌的测试" }),
      makeTask(DONE_TASK, {
        title: "补充鉴权文档",
        status: "done",
        assigneeSessionId: CHILD,
        doneAt: now,
        reportedAt: now,
        resultSummary: "已补令牌刷新一节",
        docsReported: true,
      }),
      ...extra,
    ],
    briefs: {},
    parents: {
      [PARENT]: {
        title: "主任务标题",
        sessionRef: appSessionRef(PARENT, DEFAULT_PROJECT),
        missing: false,
        unreachable: false,
        updatedAt: now,
      },
    },
  };
}

/**
 * 一条阻塞中的任务：子会话在等审批，超过了阈值。
 * @returns 任务
 */
export function blockedTask(): Task {
  const now = Date.now();
  return makeTask(BLOCKED_TASK, {
    title: "补充并发测试",
    status: "blocked",
    assigneeSessionId: BLOCKED_CHILD,
    claimedAt: now - 30 * 60_000,
    receiptAt: now - 30 * 60_000,
    blockedSince: now - 20 * 60_000,
    blockedNotified: true,
  });
}

/**
 * 写一份看板到数据目录：扩展启动时读的就是它。
 * @param board 看板
 * @returns Promise
 */
export function writeBoardFile(board: Board): Promise<string> {
  return writeDataFile("board.json", JSON.stringify(board));
}

/**
 * 写一份配置：最大并发数是 1，而看板上已经有一条在执行的任务，
 * 所以初始扫描不会去认领别的任务（认领由用例自己触发，顺序才确定）。
 * @returns Promise
 */
export function writeConfigFile(): Promise<string> {
  return writeDataFile("config.json", JSON.stringify({ maxConcurrent: 1 }));
}

/**
 * 在 mock 里登记主任务与子会话：主任务带项目（子会话要建在它下面），子会话一个在跑、一个在等审批。
 * @returns void
 */
export function seedSessions(): void {
  state.sessionStates[PARENT] = summaryView(
    appSessionRef(PARENT, DEFAULT_PROJECT),
    "idle",
    "主任务标题",
  );
  state.sessionStates[CHILD] = summaryView(
    appSessionRef(CHILD, DEFAULT_PROJECT),
    "running",
    "T-0000001 修复登录超时",
  );
  state.sessionStates[BLOCKED_CHILD] = summaryView(
    appSessionRef(BLOCKED_CHILD, DEFAULT_PROJECT),
    "needs_attention",
    "T-0000004 补充并发测试",
  );
}

/** 激活扩展之后拿到的东西。 */
export interface Activated {
  /** mock 的宿主上下文：断言角标、授权之类要看它。 */
  readonly ctx: MockHostContext;
  /** 视图注册的工具表。 */
  readonly tools: Record<string, ViewTool>;
}

/**
 * 取某个视图注册的工具表。
 * @param viewId 视图 id
 * @returns 工具表
 */
export function toolsOf(viewId: string): Record<string, ViewTool> {
  const definition = state.viewDefinitions[viewId];
  if (definition === undefined || typeof definition === "function") {
    throw new Error(`视图 ${viewId} 没有注册成宿主帮手视图`);
  }
  return definition.tools ?? {};
}

/**
 * 激活扩展并取回工具表。
 * @returns 激活结果
 */
export async function activateExtension(): Promise<Activated> {
  return activateWith(() => undefined);
}

/**
 * 激活扩展并取回工具表。prepare 在激活之前跑，用来改 mock（例如模拟「尚未授权」）。
 * @param prepare 激活前的准备
 * @returns 激活结果
 */
export async function activateWith(prepare: (ctx: MockHostContext) => void): Promise<Activated> {
  const ctx = createContext();
  prepare(ctx);
  await activate(ctx);
  return { ctx, tools: toolsOf("board") };
}

/**
 * 调一个视图工具，返回它的结构化返回。
 * @param tools 工具表
 * @param name 工具名
 * @param input 入参
 * @returns 工具返回的结构化数据
 */
export async function callTool(
  tools: Record<string, ViewTool>,
  name: string,
  input: unknown,
): Promise<Record<string, unknown>> {
  const tool = tools[name];
  if (tool === undefined) throw new Error(`没有工具 ${name}`);
  const result = await tool.run(input, createViewCall("board"));
  if (!isRecord(result)) throw new Error(`工具 ${name} 的返回不是一个对象`);
  return result;
}

/**
 * 从看板快照里取一条任务。
 * @param board getBoard 的返回
 * @param id 任务 id
 * @returns 任务
 */
export function taskOf(board: Record<string, unknown>, id: string): Task {
  const tasks = board.tasks;
  if (!Array.isArray(tasks)) throw new Error("看板上没有任务列表");
  const found = tasks.find((item) => isRecord(item) && item.id === id);
  if (!isRecord(found)) throw new Error(`看板上没有任务 ${id}`);
  return found as unknown as Task;
}

/**
 * 等队列排空：排一轮扫描，它返回时排在它前面的步骤都做完了。
 * @param tools 工具表
 * @returns Promise
 */
export async function settle(tools: Record<string, ViewTool>): Promise<void> {
  await callTool(tools, "scanNow", {});
}
