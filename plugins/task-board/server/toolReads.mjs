// MCP 的读类工具：list_tasks 与 get_task_reports。只读 board.json，不写任何文件。
//
// 两个工具都只返回主任务此刻需要的东西（设计文档第 6 节：主任务只收索引，不收内容）：
// - list_tasks 给全貌：每条任务一条索引，不带详细说明与执行结果；
// - get_task_reports 给详情：只在主任务主动来拉时，才返回完整的执行结果与文档更新。
// 返回里固定带一句提示：看板是按扫描间隔合入的，刚发布或刚完成的任务要等一轮才读得到（设计文档 13.6）。
//
// 看板只有扩展进程一个写者（设计文档第 4 节第 2 条），所以这里只经 core/store.mjs 的 readBoard 读：
// 文件不存在、损坏或是旧版本时它返回空看板，读出来的内容也已经归一化，可以当 Board 直接用。
//
// 每个工具从「读入参」到「投影返回」都在本文件里，改一个工具只动一个文件；
// 共用的判形读取器（ArgsResult、枚举与任务 id 的数组读取）在 toolArgs.mjs。

import { readBoard } from "../core/store.mjs";
import { TASK_STATUSES } from "../core/types.mjs";
import { asToolArgs, labelled, readChoiceList, readTaskIdList, readTextList } from "./toolArgs.mjs";

/**
 * 本文件里对 ArgsResult 的称呼；类型本体定义在 toolArgs.mjs。
 * @template T
 * @typedef {import("./toolArgs.mjs").ArgsResult<T>} ArgsResult
 */

/** @typedef {import("../core/types.mjs").Priority} Priority */
/** @typedef {import("../core/types.mjs").Task} Task */
/** @typedef {import("../core/types.mjs").TaskStatus} TaskStatus */

/**
 * list_tasks 返回里的一条任务（设计文档 13.6）。
 * @typedef {object} TaskListItem
 * @property {string} id
 * @property {string} type 分类 key
 * @property {string} title
 * @property {TaskStatus} status
 * @property {Priority} priority
 * @property {string} parentSessionId 发布它的主任务
 * @property {string | null} assigneeSessionId 执行它的子会话；还没认领时为 null
 * @property {boolean} hasDetails 有没有详细说明（内容不在这里，详情走 get_task_reports）
 * @property {boolean} docsReported 子任务是否报告了文档更新
 */

/** list_tasks 的过滤条件。null 表示该项不过滤。 */
/** @typedef {{statuses: string[] | null, types: string[] | null}} ListArgs */
/** @typedef {{tasks: TaskListItem[], note: string}} TaskListPayload */

/**
 * get_task_reports 的过滤条件：taskIds 与 statuses 至少一个不为 null。
 * @typedef {{taskIds: string[] | null, statuses: string[] | null}} ReportsArgs
 */

/**
 * get_task_reports 返回里的一条汇报（设计文档 13.6）。
 * @typedef {object} TaskReport
 * @property {string} id
 * @property {string} title
 * @property {TaskStatus} status
 * @property {string} resultSummary 子任务最后一条回复里的「执行结果」
 * @property {string} docsNote 子任务最后一条回复里的「文档更新」
 * @property {boolean} docsReported
 * @property {string | null} assigneeSessionId
 * @property {string} lastError 最近一次失败的说明
 */

/** @typedef {{reports: TaskReport[], note: string}} TaskReportsPayload */

/** 读类工具的共同提示（设计文档 13.6：返回里注明刚发布的任务要等一个扫描间隔）。 */
const BOARD_LAG_NOTE = "看板按固定间隔扫描：刚发布的任务最长一个扫描间隔后才出现在看板上。";
const REPORT_LAG_NOTE = "看板按固定间隔扫描：刚完成的任务最长一个扫描间隔后才写入结果。";

/**
 * list_tasks：读看板，按状态与分类过滤，只返回索引字段。
 * @param {unknown} rawArgs arguments 原值
 * @param {string} dataPath 插件数据目录（已判形）
 * @returns {Promise<ArgsResult<TaskListPayload>>}
 */
export async function listTasks(rawArgs, dataPath) {
  const args = readListArgs(rawArgs);
  if (!args.ok) return args;
  const { statuses, types } = args.value;
  const board = await readBoard(dataPath);
  const tasks = board.tasks
    .filter((task) => within(task.status, statuses) && within(task.type, types))
    .map(toListItem);
  return { ok: true, value: { tasks, note: BOARD_LAG_NOTE } };
}

/**
 * 读 list_tasks 的入参：status、type 都可选，是可选的字符串数组，status 还必须是合法的任务状态。
 * @param {unknown} raw
 * @returns {ArgsResult<ListArgs>}
 */
function readListArgs(raw) {
  const args = asToolArgs("list_tasks", raw, ["status", "type"]);
  if (!args.ok) return args;
  const statuses = readChoiceList(args.value.status, "status", TASK_STATUSES, "任务状态");
  if (!statuses.ok) return labelled("list_tasks", statuses);
  const types = readTextList(args.value.type, "type");
  if (!types.ok) return labelled("list_tasks", types);
  return { ok: true, value: { statuses: statuses.value, types: types.value } };
}

/**
 * get_task_reports：读看板，按任务 id 与状态取交集，返回执行详情。
 * @param {unknown} rawArgs
 * @param {string} dataPath
 * @returns {Promise<ArgsResult<TaskReportsPayload>>}
 */
export async function taskReports(rawArgs, dataPath) {
  const args = readReportsArgs(rawArgs);
  if (!args.ok) return args;
  const { taskIds, statuses } = args.value;
  const board = await readBoard(dataPath);
  const reports = board.tasks
    .filter((task) => within(task.id, taskIds) && within(task.status, statuses))
    .map(toReport);
  return { ok: true, value: { reports, note: REPORT_LAG_NOTE } };
}

/**
 * 读 get_task_reports 的入参：taskIds、status 至少给一个。
 * @param {unknown} raw
 * @returns {ArgsResult<ReportsArgs>}
 */
function readReportsArgs(raw) {
  const args = asToolArgs("get_task_reports", raw, ["taskIds", "status"]);
  if (!args.ok) return args;
  const taskIds = readTaskIdList(args.value.taskIds);
  if (!taskIds.ok) return labelled("get_task_reports", taskIds);
  const statuses = readChoiceList(args.value.status, "status", TASK_STATUSES, "任务状态");
  if (!statuses.ok) return labelled("get_task_reports", statuses);
  if (taskIds.value === null && statuses.value === null) {
    return { ok: false, error: "get_task_reports：taskIds 与 status 至少要给一个" };
  }
  return { ok: true, value: { taskIds: taskIds.value, statuses: statuses.value } };
}

/**
 * 值是否落在过滤集合里；集合为 null 表示这一项不过滤。
 * @param {string} value
 * @param {string[] | null} choices
 * @returns {boolean}
 */
function within(value, choices) {
  return choices === null || choices.includes(value);
}

/**
 * 看板上的一条任务投影成 list_tasks 返回里的索引项。
 * @param {Task} task
 * @returns {TaskListItem}
 */
function toListItem(task) {
  return {
    id: task.id,
    type: task.type,
    title: task.title,
    status: task.status,
    priority: task.priority,
    parentSessionId: task.parentSessionId,
    assigneeSessionId: task.assigneeSessionId,
    hasDetails: task.details !== "",
    docsReported: task.docsReported,
  };
}

/**
 * 看板上的一条任务投影成 get_task_reports 返回里的汇报。
 * @param {Task} task
 * @returns {TaskReport}
 */
function toReport(task) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    resultSummary: task.resultSummary,
    docsNote: task.docsNote,
    docsReported: task.docsReported,
    assigneeSessionId: task.assigneeSessionId,
    lastError: task.lastError,
  };
}
