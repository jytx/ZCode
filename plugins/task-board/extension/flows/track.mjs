// 对账：读每个在途任务的子会话状态并推进任务，同时收回「完善说明」的结果。每轮扫描的第二步。
//
// 完成判定以会话状态为准，不依赖子任务自觉报告（设计文档第 4 节第 4 条、第 8 节）：
// - 先被观察到 running，之后回到 idle 并且有助手回复，才算完成；结果取最后一条助手回复，按小节切分（5.4）。
//   必须先见过 running：刚认领、还没开始跑的子会话也是 idle，没有这个前提会把没执行的任务判成完成。
// - needs_attention（等审批、等回答提问）持续超过阈值才算阻塞：短暂的等待很常见，立刻报阻塞只会打扰人。
// - 从没见过 running、离认领又过了阈值仍是 idle，说明它根本没有启动，也判失败。
// - 读不到子会话分两种（sessionApi 的 readSessionSnapshot）：
//   宿主说这个目标不在了（会话被删除）→ 任务判失败，它不会再有结果；
//   暂时读不到（宿主断开、授权被撤销、换代）→ 这一轮不动任务，下一轮再读。
//   以前两种都归成「读不到」并判失败，一次宿主抖动就毁掉一条正在执行的任务，子会话的结果再也收不回来。
// - 读最后一条回复时同理：读不全与确实没有回复分不开（sessionApi 给 null / 空串两种结果），
//   读不全时这一轮不动任务，确实没有回复才判失败。
//
// 各任务之间互不依赖，所以并发读取；每个任务得出「要改哪些字段」，全部返回后按任务写回新看板，
// 完成的先后不影响结果。本函数不改入参（设计文档 13.2）。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.2（完善说明）、第 8 节（状态机）、13.4（trackBoard）。

import { parseFinalReply } from "../../core/reply.mjs";
import { findTask, patchTask } from "../../core/model.mjs";
import { archiveSession, readRecentAssistantTexts, readSessionSnapshot } from "../sessionApi.mjs";
import { describeError } from "../shared.mjs";

/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../sessionApi.mjs").SessionSnapshot} SessionSnapshot */
/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/types.mjs").RefineJob} RefineJob */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/** 本轮对账产生的事件种类。 */
/** @typedef {"done" | "failed" | "blocked" | "attention"} TrackEvent */

/**
 * 本轮对账产生的事件：里面是变更之后的任务对象，notify.mjs 直接拿去生成汇报。
 * @typedef {{done: Task[], failed: Task[], blocked: Task[], attention: Task[]}} TrackEvents
 */

/**
 * 一个对账单元的结论：把 patch 写到 taskId 这条任务上；patch 为 null 表示这一轮不动它。
 * event 非空时，写回之后把这条任务记进本轮事件。
 * @typedef {object} TrackOutcome
 * @property {string} taskId 任务 id
 * @property {Partial<Task> | null} patch 要覆盖的字段；不动时为 null
 * @property {TrackEvent | null} event 本轮事件；没有时为 null
 */

/**
 * 阻塞阈值（毫秒）：子会话等待处理超过这个时长才算阻塞。
 * @param {BoardConfig} config
 * @returns {number}
 */
function blockedAfterMs(config) {
  return config.blockedAfterMinutes * 60_000;
}

/**
 * 构造一个对账结论。
 * @param {string} taskId 任务 id
 * @param {Partial<Task> | null} patch 要覆盖的字段
 * @param {TrackEvent | null} event 本轮事件
 * @returns {TrackOutcome}
 */
function outcome(taskId, patch, event) {
  return { taskId, patch, event };
}

/**
 * 判为失败的结论：进入终态，记下原因与时刻。
 * @param {string} taskId 任务 id
 * @param {string} lastError 失败原因
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {TrackOutcome}
 */
function failed(taskId, lastError, now) {
  return outcome(taskId, { status: "failed", lastError, doneAt: now }, "failed");
}

/**
 * 「这一轮不动」的结论：不写回，任务的 updatedAt 也不刷新。
 * @param {string} taskId 任务 id
 * @returns {TrackOutcome}
 */
function untouched(taskId) {
  return outcome(taskId, null, null);
}

/**
 * 读会话的最后一条助手回复。三种结果：正文；空串（确实没有任何助手回复，sessionApi 已经过滤掉空白的消息）；
 * null（没读全或读取本身出错）——null 的意思是「这一轮没读到」，调用方不能拿它下终态结论。
 * @param {HostContext} ctx 宿主上下文
 * @param {string} sessionId 会话 id
 * @returns {Promise<string | null>}
 */
async function readLastReply(ctx, sessionId) {
  try {
    const texts = await readRecentAssistantTexts(ctx, sessionId, 1);
    // null 是「没读全」：分不清「确实没有回复」与「读不全」，这一轮不下结论，下一轮再读。
    if (texts === null) return null;
    return texts.at(-1) ?? "";
  } catch (error) {
    ctx.log.warn(
      `[task-board] 读取会话 ${sessionId} 的回复失败，这一轮不动它：${describeError(error)}`,
    );
    return null;
  }
}

/**
 * 子会话在等待处理（等审批、等回答提问）。
 *
 * 两种提示时机（设计文档 §5.1「决策 4 的后果」）：
 * - **首次遇到就提示**（`attention` 事件）：子会话卡在第一个写操作时，用户往往就在旁边，
 *   等一个阈值（默认 10 分钟）才通知会让人干等。所以见到 `needs_attention` 当轮就发系统通知。
 * - **超过阈值才判 `blocked`**（`blocked` 事件）：阈值用于统计与汇报文案，不用于提示时机。
 *
 * 去重靠 `blockedSince`：同一段等待只提示一次（`blockedSince` 变了才是新的一段），
 * 所以不需要额外的「已提示」字段。已经是阻塞的保持不动，免得每轮都刷新它的 updatedAt。
 * @param {Task} task 在途任务
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {TrackOutcome}
 */
function trackWaiting(task, config, now) {
  if (task.status === "blocked") return untouched(task.id);
  // 首次遇到：记下时刻就当轮提示，不等到阈值。
  if (task.blockedSince === null) return outcome(task.id, { blockedSince: now }, "attention");
  if (now - task.blockedSince > blockedAfterMs(config)) {
    return outcome(task.id, { status: "blocked" }, "blocked");
  }
  return untouched(task.id);
}

/**
 * 子会话空闲：见过它运行的，这是执行结束，读结果；没见过的，它可能还没开始，离认领太久都没开始才算失败。
 * @param {HostContext} ctx 宿主上下文
 * @param {Task} task 在途任务
 * @param {string} sessionId 子会话 id
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<TrackOutcome>}
 */
async function trackIdle(ctx, task, sessionId, config, now) {
  if (task.sawRunning) {
    const reply = await readLastReply(ctx, sessionId);
    if (reply === null) return untouched(task.id);
    // 设计文档第 8 节：始终没有助手回复的判失败。跑完了却什么都没留下，主任务无从知道发生了什么。
    if (reply === "") return failed(task.id, "子任务结束时没有产生助手回复", now);
    const parsed = parseFinalReply(reply);
    return outcome(
      task.id,
      {
        status: "done",
        resultSummary: parsed.result,
        docsNote: parsed.docsNote,
        docsReported: parsed.docsReported,
        doneAt: now,
      },
      "done",
    );
  }
  // 认领时刻缺失（数据被改坏）时退回创建时刻：宁可早点判失败让人看见，也不要让一条坏数据永远占着名额。
  const startedAt = task.claimedAt ?? task.createdAt;
  if (now - startedAt > blockedAfterMs(config))
    return failed(task.id, "子会话一直没有开始运行", now);
  return untouched(task.id);
}

/**
 * 对账一个在途任务（running 或 blocked）。
 * @param {HostContext} ctx 宿主上下文
 * @param {Task} task 在途任务
 * @param {string} sessionId 它的子会话
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<TrackOutcome>}
 */
async function trackActive(ctx, task, sessionId, config, now) {
  /** @type {SessionSnapshot | null} */
  let snapshot;
  try {
    // sessionApi 把「目标不在了」归成 null，把「暂时读不到」（宿主断开、授权被撤销、换代）原样抛出来。
    snapshot = await readSessionSnapshot(ctx, sessionId);
  } catch (error) {
    ctx.log.warn(
      `[task-board] 读取子会话 ${sessionId} 的状态出错，这一轮不动任务 ${task.id}：${describeError(error)}`,
    );
    return untouched(task.id);
  }
  if (snapshot === null) return failed(task.id, "子会话已被删除或不再可访问", now);
  switch (snapshot.status) {
    case "running":
      // 等待过后恢复运行：已被判为阻塞的要恢复成执行中，并把这次阻塞的计时与通知标记清掉，下次再阻塞重新计。
      return task.status === "blocked"
        ? outcome(
            task.id,
            { sawRunning: true, status: "running", blockedSince: null, blockedNotified: false },
            null,
          )
        : outcome(task.id, { sawRunning: true }, null);
    case "needs_attention":
      return trackWaiting(task, config, now);
    case "idle":
      return trackIdle(ctx, task, sessionId, config, now);
    default:
      // unknown，以及任何意料之外的取值：宿主自己都说不上来，这一轮不动。
      return untouched(task.id);
  }
}

/**
 * 对账一次完善说明：扩写会话跑完就把结果写进任务的详细说明并归档该会话（设计文档 5.2）。
 * 判定规则与在途任务一致——先见过运行、再回到空闲才算跑完；从没运行且过了阈值算没启动。
 * 任务本身保持待认领，失败只清掉这次扩写并写明原因，用户可以再点一次。
 * @param {HostContext} ctx 宿主上下文
 * @param {Task} task 任务
 * @param {RefineJob} job 进行中的扩写
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<TrackOutcome>}
 */
async function trackRefine(ctx, task, job, config, now) {
  /** @type {SessionSnapshot | null} */
  let snapshot;
  try {
    snapshot = await readSessionSnapshot(ctx, job.sessionId);
  } catch (error) {
    ctx.log.warn(
      `[task-board] 读取扩写会话 ${job.sessionId} 的状态出错，这一轮不动任务 ${task.id}：${describeError(error)}`,
    );
    return untouched(task.id);
  }
  if (snapshot === null) {
    return outcome(
      task.id,
      { refine: null, lastError: "完善说明的会话已被删除或不再可访问" },
      null,
    );
  }
  if (snapshot.status === "running") {
    return job.sawRunning
      ? untouched(task.id)
      : outcome(task.id, { refine: { ...job, sawRunning: true } }, null);
  }
  if (snapshot.status !== "idle") return untouched(task.id);
  if (!job.sawRunning) {
    if (now - job.startedAt > blockedAfterMs(config)) {
      return outcome(task.id, { refine: null, lastError: "完善说明的会话没有启动" }, null);
    }
    return untouched(task.id);
  }
  const reply = await readLastReply(ctx, job.sessionId);
  // 回读失败或还没有正文：这一轮不动，下一轮再读。
  if (reply === null || reply === "") return untouched(task.id);
  await archiveSession(ctx, job.sessionId);
  return outcome(
    task.id,
    { details: reply, detailsSource: "refined", refine: null, lastError: "" },
    null,
  );
}

/**
 * 对账整个看板：每个 running 或 blocked 的任务读一次子会话，每个进行中的完善说明读一次扩写会话，全部并发；
 * 结论按任务写回新看板。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 当前看板
 * @param {BoardConfig} config 当前配置（用它的阻塞阈值）
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<{board: Board, events: TrackEvents}>} 新看板，以及本轮判定完成、失败、阻塞的任务
 */
export async function trackBoard(ctx, board, config, now) {
  /** @type {Promise<TrackOutcome>[]} */
  const jobs = [];
  for (const task of board.tasks) {
    // 两类对账各走各的；同一条任务正常情况下只会落在其中一类里（完善说明只对待认领的任务发起）。
    if (
      (task.status === "running" || task.status === "blocked") &&
      task.assigneeSessionId !== null
    ) {
      jobs.push(trackActive(ctx, task, task.assigneeSessionId, config, now));
    }
    if (task.refine !== null) jobs.push(trackRefine(ctx, task, task.refine, config, now));
  }
  const outcomes = await Promise.all(jobs);
  let next = board;
  /** @type {TrackEvents} */
  const events = { done: [], failed: [], blocked: [], attention: [] };
  // Promise.all 保持发起顺序，所以这里按看板里的任务顺序写回，结果与各会话读取的快慢无关。
  for (const { taskId, patch, event } of outcomes) {
    if (patch === null) continue;
    next = patchTask(next, taskId, patch, now);
    if (event === null) continue;
    const tracked = findTask(next, taskId);
    if (tracked !== null) events[event].push(tracked);
  }
  return { board: next, events };
}
