// 任务看板的数据模型：对看板与任务做变更的纯函数，MCP server 与扩展进程共用。
//
// 类型定义在同目录的 types.mjs，这里只有纯函数，不做任何 IO，也不依赖宿主——
// MCP server（每会话一个进程）与扩展进程都会加载它，任何一侧带进 IO 或宿主依赖，另一侧就跑不起来。
//
// 设计依据见 discuss/task-board-plugin-design.md 第 3 节（数据归属）、第 7 节（任务模型）、第 8 节（状态机）。

import { BOARD_VERSION } from "./types.mjs";

/** @typedef {import("./types.mjs").TaskStatus} TaskStatus */
/** @typedef {import("./types.mjs").Priority} Priority */
/** @typedef {import("./types.mjs").Brief} Brief */
/** @typedef {import("./types.mjs").Task} Task */
/** @typedef {import("./types.mjs").ParentInfo} ParentInfo */
/** @typedef {import("./types.mjs").Board} Board */

/** 占用并发名额的状态：这些任务背后都有一个在跑的子会话。 */
const ACTIVE_STATUSES = /** @type {TaskStatus[]} */ (["claiming", "running", "blocked"]);

/** 优先级从高到低，用于认领排序。 */
const PRIORITY_ORDER = /** @type {Priority[]} */ (["high", "medium", "low"]);

/**
 * 一条任务「尚未执行」时的执行状态字段。新建任务与重新打开任务都用它做底。
 * @typedef {Pick<Task,
 *   "status"|"assigneeSessionId"|"inheritedBrief"|"resultSummary"|"docsNote"|"docsReported"|
 *   "claimedAt"|"doneAt"|"receiptAt"|"reportedAt"|"blockedSince"|"blockedNotified"|"sawRunning"|
 *   "claimFailures"|"attemptEpoch"|"lastError"|"refine">} FreshTaskFields
 */

/** 一条任务尚未执行时的执行状态字段。 */
const INITIAL_TASK_FIELDS = /** @type {FreshTaskFields} */ ({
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
});

/**
 * 任务 id 的位数（"T-" 之后的 base36 小写位数）。36^7 ≈ 7.8×10^10，随机碰撞可以忽略，
 * 所以 id 能在发布方生成而不需要看板发号——MCP server 因此可以立刻把 id 返回给主任务。
 */
const TASK_ID_DIGITS = 7;

/** 任务 id 的格式：生成（newTaskId）与合入时的校验（apply.mjs）共用，两边不会漂移。 */
export const TASK_ID_PATTERN = new RegExp(`^T-[0-9a-z]{${TASK_ID_DIGITS}}$`);

/**
 * 生成一个新的任务 id："T-" 加 7 位 base36 小写字符。
 * random 由调用方传入而不是在这里直接取 Math.random：纯函数不做 IO，测试里可以注入确定性的序列。
 * @param {() => number} random 返回 [0, 1) 的随机数
 * @returns {string}
 */
export function newTaskId(random) {
  const space = 36 ** TASK_ID_DIGITS;
  // 夹到 space - 1：random() 贴近 1 时乘积离 space 只差几个 ulp，浮点舍入可能把它抬到 space；
  // 调用方传错（返回 1）时更是如此。不夹的话 toString(36) 会多出一位。
  const value = Math.min(Math.floor(random() * space), space - 1);
  return `T-${value.toString(36).padStart(TASK_ID_DIGITS, "0")}`;
}

/**
 * 构造一个空看板。
 * @returns {Board}
 */
export function emptyBoard() {
  return { version: BOARD_VERSION, tasks: [], briefs: {}, parents: {} };
}

/**
 * 按 id 找任务。
 * @param {Board} board 看板
 * @param {string} taskId 任务 id
 * @returns {Task|null} 找不到时为 null
 */
export function findTask(board, taskId) {
  return board.tasks.find((task) => task.id === taskId) ?? null;
}

/**
 * 构造一条新任务（todo 状态）。
 * @param {string} id 任务 id，由调用方用 newTaskId 生成
 * @param {string} parentSessionId 发布它的主任务
 * @param {{type: string, title: string, details: string, acceptance: string, priority: Priority}} input 任务内容
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Task}
 */
export function createTask(id, parentSessionId, input, now) {
  return {
    id,
    parentSessionId,
    type: input.type,
    title: input.title,
    details: input.details,
    acceptance: input.acceptance,
    priority: input.priority,
    ...INITIAL_TASK_FIELDS,
    detailsSource: input.details === "" ? "none" : "publish",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 给看板追加任务。
 * @param {Board} board 看板
 * @param {Task[]} tasks 要追加的任务
 * @returns {Board} 追加后的新看板
 */
export function appendTasks(board, tasks) {
  return { ...board, tasks: [...board.tasks, ...tasks] };
}

/**
 * 覆盖一条任务的若干字段并刷新 updatedAt。纯函数：返回新看板，不改入参。
 * @param {Board} board 看板
 * @param {string} taskId 任务 id
 * @param {Partial<Task>} patch 要覆盖的字段
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Board} 新看板；任务不存在时原样返回入参
 */
export function patchTask(board, taskId, patch, now) {
  let found = false;
  const tasks = board.tasks.map((task) => {
    if (task.id !== taskId) return task;
    found = true;
    return { ...task, ...patch, updatedAt: now };
  });
  return found ? { ...board, tasks } : board;
}

/**
 * 把一条已有任务重置回待认领（重新打开）：清掉执行痕迹，保留内容与分类。
 *
 * 尝试轮次（attemptEpoch）加一：重新打开是一次新的尝试，建子会话的 requestId 必须跟着变，
 * 否则宿主按 requestId 对账会把它当成第一次那个命令，把上一次的旧子会话拿回来（设计文档 5.2、§7）。
 * @param {Board} board 看板
 * @param {string} taskId 任务 id
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Board} 新看板；任务不存在时原样返回入参
 */
export function reopenTask(board, taskId, now) {
  const task = findTask(board, taskId);
  if (task === null) return board;
  return patchTask(
    board,
    taskId,
    {
      ...INITIAL_TASK_FIELDS,
      attemptEpoch: task.attemptEpoch + 1,
    },
    now,
  );
}

/**
 * 任务是否处于占用并发名额的状态。
 * @param {Task} task 任务
 * @returns {boolean}
 */
export function isActiveTask(task) {
  return ACTIVE_STATUSES.includes(task.status);
}

/**
 * 写入或替换某个主任务的 brief。
 * @param {Board} board 看板
 * @param {string} parentSessionId 主任务
 * @param {{premise: string, conclusions: string}} brief 新的 brief 内容
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Board} 新看板
 */
export function setBrief(board, parentSessionId, brief, now) {
  return {
    ...board,
    briefs: {
      ...board.briefs,
      [parentSessionId]: { premise: brief.premise, conclusions: brief.conclusions, updatedAt: now },
    },
  };
}

/**
 * 写入或替换某个主任务的信息。
 * @param {Board} board 看板
 * @param {string} parentSessionId 主任务
 * @param {ParentInfo} info 主任务信息
 * @returns {Board} 新看板
 */
export function setParentInfo(board, parentSessionId, info) {
  return { ...board, parents: { ...board.parents, [parentSessionId]: info } };
}

/**
 * 待认领任务的认领顺序：优先级高的先，同级按创建时间先后。
 * 正在完善说明的任务不参与认领。
 * @param {Board} board 看板
 * @returns {Task[]} 排好序的待认领任务
 */
export function sortForClaim(board) {
  return board.tasks
    .filter((task) => task.status === "todo" && task.refine === null)
    .sort((left, right) => {
      const byPriority =
        PRIORITY_ORDER.indexOf(left.priority) - PRIORITY_ORDER.indexOf(right.priority);
      return byPriority !== 0 ? byPriority : left.createdAt - right.createdAt;
    });
}
