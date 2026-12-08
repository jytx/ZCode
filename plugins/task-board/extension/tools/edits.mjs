// 改看板的视图工具：saveConfig、saveBrief、addTask、updateTask、cancelTasks、reopenTasks。
//
// 共同点：都经 scheduler.update 改看板——那是看板的唯一入口（设计文档 13.4）。它保证改动排在队列上
// （不与扫描抢）、改完立刻写盘、失败不会留下半个状态。
//
// 本文件不直接碰磁盘，也不就地改看板对象：看板的每次变更都来自 core 的纯函数，返回新对象。
//
// 入参校验分两层：形状（是字符串吗、是数组吗）在本文件与 inputs.mjs；业务规则（分类是否存在、
// 任务处在什么状态能不能改）用 core 的校验函数与看板当前的状态判断。
//
// 时间：流程里的时刻都用真实时钟。面板改看板是用户触发的一次性动作，不需要注入时间。

import { validateTaskInput, validateTaskPatch } from "../../core/apply.mjs";
import { validateConfigPatch } from "../../core/config.mjs";
import {
  appendTasks,
  createTask,
  findTask,
  newTaskId,
  patchTask,
  reopenTask,
  setBrief,
} from "../../core/model.mjs";
import { PRIORITIES, readChoice } from "../../core/normalize.mjs";
import { statusLabelOf } from "../shared.mjs";
import {
  asRecord,
  optionalString,
  requireString,
  requireStringArray,
  requireText,
} from "./inputs.mjs";

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/types.mjs").Priority} Priority */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("../scheduler.mjs").Scheduler} Scheduler */

/**
 * 保存配置。增量里的每个字段都要合法（core 的 validateConfigPatch 逐字段判），
 * 不合法时抛中文错误，配置保持原样。
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ patch }
 * @returns {Promise<{ok: true, config: BoardConfig}>}
 */
export async function saveConfig(scheduler, input) {
  const record = asRecord(input);
  await scheduler.update(async (board, config) => {
    const checked = validateConfigPatch(record.patch, config);
    if (!checked.ok) throw new Error(checked.error);
    return { board, config: checked.config };
  });
  return { ok: true, config: scheduler.getConfig() };
}

/**
 * 保存主任务的 brief（轻量继承的两条：设计文档 5.1）。
 * 两段都允许为空串：面板上把某一段清空就是「这一段暂时没有」，不是错误。
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ parentSessionId, premise, conclusions }
 * @returns {Promise<{ok: true}>}
 */
export async function saveBrief(scheduler, input) {
  const record = asRecord(input);
  const parentSessionId = requireString(record, "parentSessionId", "主任务");
  const premise = requireText(record, "premise", "大前提");
  const conclusions = requireText(record, "conclusions", "方案结论");
  await scheduler.update(async (board, config) => ({
    board: setBrief(board, parentSessionId, { premise, conclusions }, Date.now()),
    config,
  }));
  return { ok: true };
}

/**
 * 生成一个还没被用过的任务 id。碰撞的概率可以忽略，但面板加的任务与主任务发布的任务共用同一个
 * id 空间（core/model.mjs 的 TASK_ID_PATTERN），撞上了要换一个。
 * @param {Board} board
 * @returns {string}
 */
function newTaskIdFor(board) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = newTaskId(Math.random);
    if (findTask(board, id) === null) return id;
  }
  throw new Error("生成任务编号失败：连续几次都与已有任务重号");
}

/**
 * 读优先级：没给是 medium，给了必须是三档之一。
 * @param {Record<string, unknown>} input
 * @returns {Priority}
 */
function readPriority(input) {
  const value = input.priority;
  if (value === undefined || value === null) return "medium";
  const priority = readChoice(value, PRIORITIES);
  if (priority === null) throw new Error(`优先级（priority）必须是 ${PRIORITIES.join("、")} 之一`);
  return priority;
}

/**
 * 面板手动添加一条任务（设计文档 13.5 的 addTask）。
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ parentSessionId, type, title, details?, acceptance?, priority? }
 * @returns {Promise<{ok: true, task: Task | null}>}
 */
export async function addTask(scheduler, input) {
  const record = asRecord(input);
  const parentSessionId = requireString(record, "parentSessionId", "主任务");
  const type = requireString(record, "type", "分类");
  const title = requireString(record, "title", "标题");
  const details = optionalString(record, "details", "详细说明") ?? "";
  const acceptance = optionalString(record, "acceptance", "验收标准") ?? "";
  const priority = readPriority(record);
  // 新任务的 id 在队列里生成（分类表要以那一刻的为准），出来后用它在改完的看板上取回这条任务。
  /** @type {{id: string}} */
  const added = { id: "" };
  await scheduler.update(async (board, config) => {
    // 校验放在队列里做：分类表要以那一刻的为准，不能用调用方读到的那份旧配置。
    const id = newTaskIdFor(board);
    const taskInput = validateTaskInput(
      { id, type, title, details, acceptance, priority },
      config.taskTypes,
    );
    added.id = id;
    return {
      board: appendTasks(board, [createTask(id, parentSessionId, taskInput, Date.now())]),
      config,
    };
  });
  return { ok: true, task: findTask(scheduler.getBoard(), added.id) };
}

/**
 * 改一条任务的字段。执行中与认领中的任务只能改优先级（core/apply.mjs 的同一条规则，
 * 设计文档 13.3）：它们正被执行者使用，中途改说明会让它读到一半新一半旧。
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ taskId, patch }
 * @returns {Promise<{ok: true, task: Task | null}>}
 */
export async function updateTask(scheduler, input) {
  const record = asRecord(input);
  const taskId = requireString(record, "taskId", "任务 id");
  await scheduler.update(async (board, config) => {
    const task = findTask(board, taskId);
    if (task === null) throw new Error(`任务不存在：${taskId}`);
    const patch = validateTaskPatch(asRecord(record.patch), config.taskTypes);
    if (Object.keys(patch).length === 0) throw new Error(`任务 ${taskId} 没有要修改的字段`);
    if (task.status === "running" || task.status === "claiming") {
      const forbidden = Object.keys(patch).filter((key) => key !== "priority");
      if (forbidden.length > 0) {
        throw new Error(
          `任务 ${taskId} 当前是「${statusLabelOf(task.status)}」，只能改优先级，不能改：${forbidden.join("、")}`,
        );
      }
    }
    return { board: patchTask(board, taskId, withDetailsSource(patch), Date.now()), config };
  });
  return { ok: true, task: findTask(scheduler.getBoard(), taskId) };
}

/**
 * 通过面板改了详细说明时，把来源标成「手动」：不改的话来源仍显示「完善说明」，内容却是人工写的。
 * @param {Record<string, unknown>} patch 已校验的要修改字段
 * @returns {Record<string, unknown>}
 */
function withDetailsSource(patch) {
  if (patch.details === undefined) return patch;
  return { ...patch, detailsSource: patch.details === "" ? "none" : "manual" };
}

/**
 * 取消一批任务。只有待认领的能取消（core/apply.mjs 的同一条规则）：已经在执行的取消不掉。
 * 先全部校验再改：一条不行就整体不改，免得用户以为取消了三条。
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ taskIds }
 * @returns {Promise<{ok: true, changed: number}>}
 */
export async function cancelTasks(scheduler, input) {
  const record = asRecord(input);
  const taskIds = requireStringArray(record, "taskIds", "任务 id 列表");
  /** @type {string[]} */
  const changed = [];
  await scheduler.update(async (board, config) => {
    const refused = [];
    for (const id of taskIds) {
      const task = findTask(board, id);
      if (task === null) refused.push(`${id}（不存在）`);
      else if (task.status !== "todo")
        refused.push(`${id}（${statusLabelOf(task.status)}，不能取消）`);
    }
    if (refused.length > 0) throw new Error(`未能取消：${refused.join("；")}`);
    const now = Date.now();
    let next = board;
    for (const id of taskIds) {
      next = patchTask(next, id, { status: "canceled", doneAt: now }, now);
      changed.push(id);
    }
    return { board: next, config };
  });
  return { ok: true, changed: changed.length };
}

/**
 * 重新打开一批任务：终态（已完成、已失败、已取消）的任务回到待认领，执行痕迹清掉（core/model.mjs）。
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ taskIds }
 * @returns {Promise<{ok: true, changed: number}>}
 */
export async function reopenTasks(scheduler, input) {
  const record = asRecord(input);
  const taskIds = requireStringArray(record, "taskIds", "任务 id 列表");
  /** @type {string[]} */
  const changed = [];
  await scheduler.update(async (board, config) => {
    const refused = [];
    for (const id of taskIds) {
      const task = findTask(board, id);
      if (task === null) refused.push(`${id}（不存在）`);
      else if (task.status !== "done" && task.status !== "failed" && task.status !== "canceled") {
        refused.push(`${id}（${statusLabelOf(task.status)}，不能重新打开）`);
      }
    }
    if (refused.length > 0) throw new Error(`未能重新打开：${refused.join("；")}`);
    const now = Date.now();
    let next = board;
    for (const id of taskIds) {
      next = reopenTask(next, id, now);
      changed.push(id);
    }
    return { board: next, config };
  });
  return { ok: true, changed: changed.length };
}
