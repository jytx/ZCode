// inbox 记录 → 看板：applyInboxRecord 与三种记录的合入规则（纯函数）。
//
// 记录来自 inbox 文件，也就是来自 MCP server 进程和模型给的入参，一律按不可信处理：先判形，再校验业务规则；
// 任何一步不合格就拒绝这条记录并给出中文说明，看板原样不动（纯函数：入参不改，变更一律返回新看板）。
//
// 三种记录的规则（设计文档 13.3）：
// - publish 整批要么全部合入、要么整条拒绝：一批任务是一个整体，只合入一半会让主任务以为整批都排上了。
//   任务 id 由发布方生成（model.mjs 的 newTaskId），这里只校验格式与唯一性——与看板里已有的任务、
//   或与同一批里的另一个任务重复，都拒绝整条记录；
// - update：todo / blocked / 终态的任务可改全部字段；running / claiming 的任务正被执行者使用，
//   中途改标题或说明会让它读到一半新一半旧，所以只能改优先级（优先级只影响认领顺序，与执行无关）；
// - cancel：只取消 todo；其余的（正在执行、已经结束、不存在）逐条列在 error 里，能取消的照常取消。
//
// 输入的校验在同目录的 validate.mjs；对外的入口是上级的 apply.mjs，别的模块只从那里导入。

import { parseInboxRecord } from "../inbox.mjs";
import { appendTasks, createTask, findTask, patchTask, setBrief } from "../model.mjs";
import { describeValue, isRecord, readString } from "../normalize.mjs";
import { attempt, validateBriefInput, validateTaskInput, validateTaskPatch } from "./validate.mjs";

/** @typedef {import("../types.mjs").Task} Task */
/** @typedef {import("../types.mjs").TaskStatus} TaskStatus */
/** @typedef {import("../types.mjs").Board} Board */
/** @typedef {import("../config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("../inbox.mjs").TaskPatch} TaskPatch */
/** @typedef {import("../inbox.mjs").ParsedInboxRecord} ParsedInboxRecord */

/**
 * 合入一条记录的结果。error 为 null 表示整条记录已合入。
 * 只有 cancel 可能「部分合入」：取消不了的条目列在 error 里，能取消的已经取消，所以 error 非空时 board 也可能已变。
 * @typedef {{board: Board, error: string | null}} ApplyResult
 */

/** 错误说明里状态的中文名。 */
const STATUS_LABELS = /** @satisfies {Record<TaskStatus, string>} */ ({
  todo: "待认领",
  claiming: "正在认领",
  running: "执行中",
  blocked: "阻塞中",
  done: "已完成",
  failed: "已失败",
  canceled: "已取消",
});

/**
 * 把一条 inbox 记录合入看板。纯函数：不改入参，任何变更都返回新看板；自己不抛错。
 * @param {Board} board 当前看板
 * @param {unknown} record inbox 记录；任何来源都行，先判形再用
 * @param {BoardConfig} config 当前配置（用它的分类表校验任务分类）
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {ApplyResult}
 */
export function applyInboxRecord(board, record, config, now) {
  const parsed = parseInboxRecord(record);
  if (parsed === null) {
    return rejected(
      board,
      "不是一条格式完整的 inbox 记录（需要 v: 1、kind、fromSessionId、at 与 payload）",
    );
  }
  switch (parsed.kind) {
    case "publish":
      return applyPublish(board, parsed, config, now);
    case "update":
      return applyUpdate(board, parsed, config, now);
    case "cancel":
      return applyCancel(board, parsed, now);
  }
}

/**
 * 发布一批任务：全部校验通过后才构造新看板，所以被拒绝时不会有半个任务进来。
 * @param {Board} board
 * @param {ParsedInboxRecord} record kind 为 publish 的记录
 * @param {BoardConfig} config
 * @param {number} now
 * @returns {ApplyResult}
 */
function applyPublish(board, record, config, now) {
  const payload = record.payload;
  const rawTasks = Array.isArray(payload.tasks) ? /** @type {unknown[]} */ (payload.tasks) : null;
  if (rawTasks === null || rawTasks.length === 0) {
    return rejected(
      board,
      `发布记录的 tasks 必须是非空数组，收到的是 ${describeValue(payload.tasks)}`,
    );
  }
  /** @type {Task[]} */
  const tasks = [];
  // 已经占用的 id：看板里已有的，加上本批前面已校验过的。
  const usedIds = new Set(board.tasks.map((task) => task.id));
  for (const raw of rawTasks) {
    const checked = attempt(() => validateTaskInput(raw, config.taskTypes));
    if (!checked.ok) return rejected(board, checked.error);
    const { id } = checked.value;
    if (usedIds.has(id)) {
      const where = findTask(board, id) === null ? "与同一批里的另一个任务" : "与看板里已有的任务";
      return rejected(board, `任务 ${id} ${where}重复`);
    }
    usedIds.add(id);
    tasks.push(createTask(id, record.fromSessionId, checked.value, now));
  }
  const appended = appendTasks(board, tasks);
  // brief 没给（null 或缺失）表示不动该主任务的 brief。
  if (payload.brief === null || payload.brief === undefined)
    return { board: appended, error: null };
  const brief = attempt(() => validateBriefInput(payload.brief));
  return brief.ok
    ? { board: setBrief(appended, record.fromSessionId, brief.value, now), error: null }
    : rejected(board, brief.error);
}

/**
 * 修改一条任务。
 * @param {Board} board
 * @param {ParsedInboxRecord} record kind 为 update 的记录
 * @param {BoardConfig} config
 * @param {number} now
 * @returns {ApplyResult}
 */
function applyUpdate(board, record, config, now) {
  const { taskId, patch } = record.payload;
  const id = readString(taskId);
  const task = id === null ? null : findTask(board, id);
  if (task === null) return rejected(board, `要修改的任务不存在：${describeValue(taskId)}`);
  const keys = isRecord(patch) ? Object.keys(patch) : null;
  if (keys === null) return rejected(board, `任务 ${task.id} 要修改的字段必须是对象`);
  if (keys.length === 0) return rejected(board, `任务 ${task.id} 没有要修改的字段`);
  if (task.status === "running" || task.status === "claiming") {
    const forbidden = keys.filter((key) => key !== "priority");
    if (forbidden.length > 0) {
      return rejected(
        board,
        `任务 ${task.id} ${STATUS_LABELS[task.status]}，只能改优先级，不能改：${forbidden.join("、")}`,
      );
    }
  }
  const checked = attempt(() => validateTaskPatch(patch, config.taskTypes));
  return checked.ok
    ? { board: patchTask(board, task.id, withDetailsSource(checked.value), now), error: null }
    : rejected(board, `任务 ${task.id} ${checked.error}`);
}

/**
 * 通过 update 改了详细说明时，把来源标成手动：不改的话来源仍显示「完善说明」，内容却是人工写的。
 * @param {TaskPatch} fields 已校验的要修改字段
 * @returns {Partial<Task>}
 */
function withDetailsSource(fields) {
  if (fields.details === undefined) return fields;
  return { ...fields, detailsSource: fields.details === "" ? "none" : "manual" };
}

/**
 * 取消一批任务：能取消的（todo）逐个取消，取消不了的逐条列出。重复的 id 只算一次。
 * @param {Board} board
 * @param {ParsedInboxRecord} record kind 为 cancel 的记录
 * @param {number} now
 * @returns {ApplyResult}
 */
function applyCancel(board, record, now) {
  const payload = record.payload;
  const rawIds = Array.isArray(payload.taskIds) ? /** @type {unknown[]} */ (payload.taskIds) : null;
  if (rawIds === null || rawIds.length === 0) {
    return rejected(
      board,
      `取消记录的 taskIds 必须是非空数组，收到的是 ${describeValue(payload.taskIds)}`,
    );
  }
  let next = board;
  /** @type {string[]} */
  const refused = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const raw of rawIds) {
    const id = readString(raw);
    if (id === null) {
      refused.push(`${describeValue(raw)}（不是任务 id）`);
      continue;
    }
    // 同一个 id 写了两遍只算一次：第二遍再去查，查到的是刚被取消的状态，会被误报成「不能取消」。
    if (seen.has(id)) continue;
    seen.add(id);
    const task = findTask(board, id);
    if (task === null) {
      refused.push(`${id}（不存在）`);
    } else if (task.status !== "todo") {
      refused.push(`${id}（${STATUS_LABELS[task.status]}，不能取消）`);
    } else {
      next = patchTask(next, id, { status: "canceled", doneAt: now }, now);
    }
  }
  return { board: next, error: refused.length === 0 ? null : `未能取消：${refused.join("；")}` };
}

/**
 * 拒绝一条记录：看板原样返回。
 * @param {Board} board
 * @param {string} error
 * @returns {ApplyResult}
 */
function rejected(board, error) {
  return { board, error };
}
