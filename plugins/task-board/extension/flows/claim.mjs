// 认领：把待开始的任务派给子会话。每轮扫描的第三步。
//
// 顺序与理由：
// 1. 先把停在 claiming 超过 5 分钟的任务退回待认领（设计文档第 4 节第 5 条）：建会话是一步外部调用，
//    中途中断后任务不能永远停在「不知道建没建」的状态。
// 2. 按并发名额取任务：优先级高的先，同级按创建时间（core 的 sortForClaim）。面板点「立即认领」时只认领那一个，
//    不占名额。
// 3. 一个一个串行认领：扩展进程单线程，串行不会出现两个子任务抢到同一个任务，先取的任务也先成立。
//    每个任务都是「先标 claiming 并落盘 → 建会话 → 成功置 running / 失败退回」，claiming 这一步落盘是
//    崩溃恢复的前提（见 markClaiming）。
//
// 幂等：同一个任务在「结果不明」时的重试必须用同一个 requestId，宿主才不会建出第二个子会话
// （extension-host.md §17.3）。claimFailures 只数「宿主明确拒绝」——那种情况下换一个 requestId 才是新请求；
// 结果不明（宿主断开、换代、回执丢了）时它不变，requestId 因此也不变（见 claimRequestId）。
//
// 子会话建在主任务所在的项目下，背景只带 brief（或自动摘录），不带完整对话历史（设计文档 5.1）；
// prompt 在 templates.mjs。认领时把当时的 brief 固化到任务上，之后主任务更新 brief 不影响已认领的任务。
// 看板的每一次变更都返回新对象；本函数不改入参（设计文档 13.2）。
//
// 设计依据另见 discuss/task-board-plugin-design.md 第 7 节（认领顺序）、第 8 节（状态机）、13.4（claimTasks）。

import { findTask, isActiveTask, patchTask, sortForClaim } from "../../core/model.mjs";
import { renameSession } from "../sessionApi.mjs";
import { buildClaimPrompt } from "./templates.mjs";
import {
  createChildSafely,
  parentInfoOf,
  parentProblem,
  projectOf,
  readTaskContext,
  typeLabelOf,
} from "../shared.mjs";

/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/** 任务停在 claiming 超过这个时长，就认为这次认领中断了（毫秒）。 */
export const CLAIMING_STALE_MS = 5 * 60_000;

/** 连续认领失败达到这个次数就判失败，不再重试（设计文档第 8 节）。 */
export const MAX_CLAIM_FAILURES = 3;

/** 子会话标题的长度上限：宿主 titleSchema 的上限是 1024，超过会被拒绝。 */
const SESSION_TITLE_MAX_CHARS = 1024;

/**
 * 认领一个任务的四种结局。
 * - claimed：子会话已建立，任务进入执行中；
 * - retry：建会话失败，退回待认领，下一轮再试；
 * - skipped：这一轮不认领（主任务的信息这一轮还没读到），任务留在待认领，不算失败；
 * - failed：连续失败满上限，或主任务信息不够用，任务判失败。
 * @typedef {"claimed" | "retry" | "skipped" | "failed"} ClaimResultKind
 */

/**
 * 认领一个任务的结果。四种结局都带 task：
 * claimed / failed / retry 时它是**变更之后**的任务（调用方据此生成回执、汇报，或告诉用户没认成），
 * skipped 时它是原任务（这一轮没有改它，只是没认领）。
 * @typedef {object} ClaimResult
 * @property {Board} board
 * @property {ClaimResultKind} kind
 * @property {Task} task
 */

/**
 * 取变更之后的任务。认领过程中 markClaiming 已经把 claimedAt 改成认领时刻，
 * 若仍用认领前的原对象当「变更之后的任务」，它和看板上的同一条任务会对不上
 * （claimedAt 一个是 null、一个是认领时刻），调用方就没法据此判断这条任务是什么时候开始的。
 * @param {Board} board 变更之后的看板
 * @param {Task} fallback 取不到时的兜底（任务不可能不在看板上，这里只为满足类型）
 * @returns {Task}
 */
function taskAfter(board, fallback) {
  return findTask(board, fallback.id) ?? fallback;
}

/**
 * 把任务置为 claiming 的看板。「先标再建」是为了让后面的每一步都建立在同一个中间状态上。
 *
 * 这一步必须落盘：建会话是一步外部调用，扩展进程在调用途中退出时，磁盘上留下的是 claiming，
 * 下一轮（超过 5 分钟）按设计文档第 4 节第 5 条把它退回待认领；没有落盘的话磁盘上仍是 todo，
 * 崩溃恢复就只能靠「磁盘状态没变 + requestId 没变」让宿主自己去重，没有可观察的中间态。
 * @param {Board} board 看板
 * @param {Task} task 要认领的任务
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Board}
 */
function markClaiming(board, task, now) {
  return patchTask(board, task.id, { status: "claiming", claimedAt: now }, now);
}

/**
 * 认领失败、任务进入终态的结果。
 * @param {Board} board 看板（任务已标 claiming，或尚未标）
 * @param {Task} task 任务
 * @param {string} lastError 失败原因
 * @param {number} claimFailures 记入的连续失败次数
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {ClaimResult}
 */
function claimFailed(board, task, lastError, claimFailures, now) {
  /** @type {Partial<Task>} */
  const patch = { status: "failed", claimFailures, lastError, doneAt: now };
  const next = patchTask(board, task.id, patch, now);
  return { board: next, kind: "failed", task: taskAfter(next, task) };
}

/**
 * 建会话请求的幂等身份。宿主按它对账（extension-host.md §17.2、§17.3）：同一个任务的同一次尝试
 * 永远用同一个身份，所以「请求已发出、回执没收到」之后的重试拿回的是上一次的结果，不会再建一个重复的子会话；
 * 而被宿主明确拒绝之后的下一次尝试 n 加一，是一个新请求。
 *
 * 身份由两段组成：
 * - n = claimFailures + 1，而 claimFailures 只在「宿主明确拒绝」时加一（结果不明时不变），
 *   所以两种情况自动分开：结果不明 → 同一个 requestId；明确拒绝 → 新的 requestId；
 * - 尝试轮次 attemptEpoch：重新打开时加一。重新打开是一次新的执行，宿主若按同一个 requestId 对账，
 *   会把上一次的旧子会话拿回来（那条会话早已跑完），这条任务就再也建不出新会话。
 * @param {Task} task 任务
 * @returns {string}
 */
function claimRequestId(task) {
  return `task-board:claim:${task.id}:${task.attemptEpoch}:${task.claimFailures + 1}`;
}

/**
 * 把停留在 claiming 的任务退回待认领。
 * 判定用的是严格的「超过」：停留恰好等于阈值不算中断。认领时刻缺失（数据被改坏）的 claiming 一律当作中断。
 *
 * 中断不是「宿主明确拒绝」，所以不累加 claimFailures：下一次尝试仍用同一个 requestId，
 * 宿主会把中断前已经建出来的那个子会话找回来，不会多出一个。
 * @param {Board} board 看板
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Board}
 */
function releaseStaleClaiming(board, now) {
  let next = board;
  for (const task of board.tasks) {
    if (task.status !== "claiming") continue;
    const claimedAt = task.claimedAt ?? task.createdAt;
    if (now - claimedAt > CLAIMING_STALE_MS) {
      next = patchTask(next, task.id, { status: "todo" }, now);
    }
  }
  return next;
}

/**
 * 本轮要认领的任务。手动指定（onlyTaskId）时只认它：它必须是待认领、且没有在完善说明的任务，否则什么都不认领；
 * 自动认领时，名额是「最大并发数减去在途任务数」，按 sortForClaim 的顺序取前几个。
 * @param {Board} board 已经退回超时 claiming 之后的看板
 * @param {number} maxConcurrent 最大并发数
 * @param {string | null} onlyTaskId 手动指定要认领的任务；自动认领时为 null
 * @returns {Task[]}
 */
function pickCandidates(board, maxConcurrent, onlyTaskId) {
  if (onlyTaskId !== null) {
    const task = findTask(board, onlyTaskId);
    return task !== null && task.status === "todo" && task.refine === null ? [task] : [];
  }
  const slots = maxConcurrent - board.tasks.filter((task) => isActiveTask(task)).length;
  return slots <= 0 ? [] : sortForClaim(board).slice(0, slots);
}

/**
 * 认领一个任务：主任务信息够用才建会话；成功置 running 并给子会话改名，失败按「确定拒绝 / 结果不明」分别处理。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 当前看板
 * @param {Task} task 待认领的任务
 * @param {BoardConfig} config 当前配置
 * @param {number} now 当前时刻（毫秒时间戳）
 * @param {(board: Board) => Promise<void>} commit 把看板落盘（claiming 这一步要先落盘）
 * @returns {Promise<ClaimResult>}
 */
async function claimOne(ctx, board, task, config, now, commit) {
  // 建子会话要知道建在哪个项目下，所以主任务信息不够用的任务直接判失败，不进入认领。
  const parent = parentInfoOf(board, task.parentSessionId);
  // 主任务的信息这一轮还没读到（读会话失败）：这一轮不认领，下一轮再试，不算失败。
  if (parent === null) {
    return { board, kind: "skipped", task };
  }
  const project = projectOf(parent);
  if (project === null) {
    return claimFailed(
      board,
      task,
      `无法认领：${parentProblem(parent) ?? "主任务信息缺失"}`,
      task.claimFailures,
      now,
    );
  }
  const marking = markClaiming(board, task, now);
  // 先把 claiming 落盘，再去建会话：建会话途中崩溃时，磁盘上留下可观察的中间态。
  await commit(marking);
  const context = await readTaskContext(ctx, board, task);
  const prompt = buildClaimPrompt({
    typeLabel: typeLabelOf(config, task.type),
    parentTitle: parent.title,
    task,
    brief: context.brief,
    excerpt: context.excerpt,
  });
  const created = await createChildSafely(ctx, {
    projectRef: project,
    prompt,
    requestId: claimRequestId(task),
  });
  if (created.ok) {
    // 改名失败只影响侧栏里的显示，不影响任务本身，所以放在置 running 之前也不必回滚。
    await renameSession(
      ctx,
      created.sessionId,
      `${task.id} ${task.title}`.slice(0, SESSION_TITLE_MAX_CHARS),
    );
    /** @type {Partial<Task>} */
    const patch = {
      status: "running",
      assigneeSessionId: created.sessionId,
      inheritedBrief: context.brief,
      sawRunning: false,
      claimFailures: 0,
    };
    const running = patchTask(marking, task.id, patch, now);
    return { board: running, kind: "claimed", task: taskAfter(running, task) };
  }
  const lastError = `认领失败：${created.reason}`;
  // 结果不明：宿主可能已经建出会话（只是回执没拿到）。这时不能换一个 requestId 重试，
  // 否则同一个任务会多出一个子会话；claimFailures 也不加一，下一轮仍用同一个 requestId，
  // 宿主会把上一次建出来的会话找回来。
  if (created.uncertain) {
    /** @type {Partial<Task>} */
    const uncertain = { status: "todo", lastError };
    const retryingBoard = patchTask(marking, task.id, uncertain, now);
    return { board: retryingBoard, kind: "retry", task: taskAfter(retryingBoard, task) };
  }
  // 宿主明确拒绝：这是一个新请求，失败次数加一；连续满上限才判失败，没满的退回待认领。
  const claimFailures = task.claimFailures + 1;
  if (claimFailures >= MAX_CLAIM_FAILURES) {
    return claimFailed(marking, task, lastError, claimFailures, now);
  }
  /** @type {Partial<Task>} */
  const patch = { status: "todo", claimFailures, lastError };
  const retryBoard = patchTask(marking, task.id, patch, now);
  return { board: retryBoard, kind: "retry", task: taskAfter(retryBoard, task) };
}

/**
 * 认领任务。四组任务都是变更之后的：
 * claimed 是本轮认领成功的；failed 是本轮因此判失败（终态）的；
 * retrying 是没认成但下一轮还会再试的（宿主明确拒绝或结果不明）；
 * skipped 是这一轮压根没尝试的（主任务信息还没读到），任务仍是待认领，不算失败。
 * 调用方要把 skipped 和 retrying 分开：对用户说「没能认领」之前，得先知道是不是根本没试。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 当前看板
 * @param {BoardConfig} config 当前配置
 * @param {number} now 当前时刻（毫秒时间戳）
 * @param {string | null} onlyTaskId 手动指定要认领的任务；自动认领时为 null
 * @param {(board: Board) => Promise<void>} commit 把看板落盘（claiming 这一步要先落盘）
 * @returns {Promise<{board: Board, claimed: Task[], failed: Task[], retrying: Task[], skipped: Task[]}>}
 */
export async function claimTasks(ctx, board, config, now, onlyTaskId, commit) {
  const released = releaseStaleClaiming(board, now);
  /** @type {Task[]} */
  const claimed = [];
  /** @type {Task[]} */
  const failed = [];
  /** @type {Task[]} */
  const retrying = [];
  /** @type {Task[]} */
  const skipped = [];
  let next = released;
  for (const task of pickCandidates(released, config.maxConcurrent, onlyTaskId)) {
    const result = await claimOne(ctx, next, task, config, now, commit);
    next = result.board;
    if (result.kind === "claimed") claimed.push(result.task);
    else if (result.kind === "failed") failed.push(result.task);
    else if (result.kind === "retry") retrying.push(result.task);
    else skipped.push(result.task);
  }
  return { board: next, claimed, failed, retrying, skipped };
}
