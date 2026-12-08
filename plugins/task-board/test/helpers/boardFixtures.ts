// 造看板数据的手写字面量夹具：任务、看板、inbox 记录。
//
// 故意不调用 core 里的函数（createTask、newTaskId 等）来造数据：夹具若依赖被测代码，被测代码错了夹具也跟着错，
// 测试就发现不了问题。字段照 core/types.mjs 与 core/inbox.mjs 的类型定义逐个写出来，类型标注直接取那边的定义，
// 定义变了这里编译不过。类型是纯导入，运行时擦除，所以这个文件不依赖任何被测模块。
//
// 「坏数据」不在这里造：各用例在合法夹具上用展开语法改坏一个字段，坏在哪里一眼可见。
import type { Board, Brief, ParentInfo, Task } from "../../core/types.mjs";
import type {
  BriefInput,
  InboxRecord,
  PublishPayload,
  TaskInput,
  TaskPatch,
} from "../../core/inbox.mjs";

/** 发布记录、更新记录、取消记录三种成员（InboxRecord 是按 kind 区分的联合类型）。 */
export type PublishRecord = Extract<InboxRecord, { kind: "publish" }>;
export type UpdateRecord = Extract<InboxRecord, { kind: "update" }>;
export type CancelRecord = Extract<InboxRecord, { kind: "cancel" }>;

/** 第一个主任务（多数用例用它）。 */
export const PARENT_SESSION_ID = "sess_parent_1";

/** 第二个主任务（需要区分「不同主任务」的用例用它）。 */
export const OTHER_PARENT_SESSION_ID = "sess_parent_2";

/** 第一个子会话（执行者或扩写会话）。 */
export const CHILD_SESSION_ID = "sess_child_1";

/** 夹具造的 inbox 记录的写入时刻。 */
export const RECORD_AT = 100;

/** 一条合法的任务输入，作为改动的底。 */
const BASE_INPUT: TaskInput = {
  id: "T-0000001",
  type: "feature",
  title: "修复登录超时",
  details: "",
  acceptance: "",
  priority: "medium",
};

/**
 * 造一条 todo 状态的任务：内容字段取常见的值，执行状态字段都是「尚未执行」。
 * @param id 任务 id
 * @returns 任务
 */
export function makeTask(id: string): Task {
  return {
    id,
    type: "feature",
    title: `任务 ${id}`,
    details: "",
    detailsSource: "none",
    acceptance: "",
    priority: "medium",
    parentSessionId: PARENT_SESSION_ID,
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
    createdAt: 0,
    updatedAt: 0,
  };
}

/**
 * 在 makeTask 的底上改若干字段。
 * @param id 任务 id
 * @param patch 要覆盖的字段
 * @returns 任务
 */
export function taskWith(id: string, patch: Partial<Task>): Task {
  return { ...makeTask(id), ...patch };
}

/**
 * 造一个只有任务的看板（briefs 与 parents 为空）。
 * @param tasks 任务列表
 * @returns 看板
 */
export function makeBoard(tasks: readonly Task[]): Board {
  return { version: 1, tasks: [...tasks], briefs: {}, parents: {} };
}

/**
 * 在 makeBoard 的底上改若干字段（多数时候是为了给出 briefs 或 parents）。
 * @param tasks 任务列表
 * @param patch 要覆盖的字段
 * @returns 看板
 */
export function boardWith(tasks: readonly Task[], patch: Partial<Board>): Board {
  return { ...makeBoard(tasks), ...patch };
}

/**
 * 造一个主任务的 brief（已落盘的形状，带写入时刻）。
 * @param premise 大前提
 * @param conclusions 方案结论
 * @returns brief
 */
export function makeBrief(premise: string, conclusions: string): Brief {
  return { premise, conclusions, updatedAt: RECORD_AT };
}

/**
 * 造一条主任务信息：会话引用为空、既没有失联也没有不可达。
 * @param title 主任务标题
 * @returns 主任务信息
 */
export function makeParentInfo(title: string): ParentInfo {
  return { title, sessionRef: null, missing: false, unreachable: false, updatedAt: RECORD_AT };
}

/**
 * 在合法的任务输入上改若干字段。
 * @param id 任务 id
 * @param patch 要覆盖的字段
 * @returns 任务输入
 */
export function taskInput(id: string, patch: Partial<TaskInput>): TaskInput {
  return { ...BASE_INPUT, id, ...patch };
}

/**
 * 造一条发布记录。
 * @param fromSessionId 发起的主任务
 * @param tasks 要发布的任务
 * @param brief 该主任务的 brief；null 表示不动它
 * @returns 记录
 */
export function publishRecord(
  fromSessionId: string,
  tasks: readonly TaskInput[],
  brief: BriefInput | null,
): PublishRecord {
  return {
    v: 1,
    kind: "publish",
    fromSessionId,
    at: RECORD_AT,
    payload: { tasks: [...tasks], brief },
  };
}

/**
 * 造一条更新记录。
 * @param fromSessionId 发起的主任务
 * @param taskId 要修改的任务
 * @param patch 要修改的字段
 * @returns 记录
 */
export function updateRecord(
  fromSessionId: string,
  taskId: string,
  patch: TaskPatch,
): UpdateRecord {
  return { v: 1, kind: "update", fromSessionId, at: RECORD_AT, payload: { taskId, patch } };
}

/**
 * 造一条取消记录。
 * @param fromSessionId 发起的主任务
 * @param taskIds 要取消的任务
 * @returns 记录
 */
export function cancelRecord(fromSessionId: string, taskIds: readonly string[]): CancelRecord {
  return { v: 1, kind: "cancel", fromSessionId, at: RECORD_AT, payload: { taskIds: [...taskIds] } };
}

/**
 * 造一个不合法的发布记录：payload 整个替换掉，用来测「tasks 不是数组」「brief 缺字段」这类情况。
 * @param payload 任意的 payload
 * @returns 记录（类型上是 publish 成员，运行时内容不保证合法）
 */
export function publishRecordWithPayload(payload: unknown): PublishRecord {
  return {
    v: 1,
    kind: "publish",
    fromSessionId: PARENT_SESSION_ID,
    at: RECORD_AT,
    payload: payload as PublishPayload,
  };
}

/**
 * 造一个不合法的更新记录：patch 整个替换掉。
 * @param patch 任意的 patch
 * @returns 记录（类型上是 update 成员，运行时内容不保证合法）
 */
export function updateRecordWithPatch(patch: unknown): UpdateRecord {
  return {
    v: 1,
    kind: "update",
    fromSessionId: PARENT_SESSION_ID,
    at: RECORD_AT,
    payload: { taskId: "T-0000001", patch: patch as TaskPatch },
  };
}

/**
 * 造一个不合法的取消记录：taskIds 整个替换掉。
 * @param taskIds 任意的 taskIds
 * @returns 记录（类型上是 cancel 成员，运行时内容不保证合法）
 */
export function cancelRecordWithIds(taskIds: unknown): CancelRecord {
  return {
    v: 1,
    kind: "cancel",
    fromSessionId: PARENT_SESSION_ID,
    at: RECORD_AT,
    payload: { taskIds: taskIds as string[] },
  };
}
