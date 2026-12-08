// 触发流程的视图工具：refineTask、claimNow、resendReport、retryParent、scanNow、openSession、requestGrant。
//
// 这些工具除了改看板还要做别的事（建会话、发消息、读会话），所以它们不只是「改一下看板」：
// 每一件都排在 scheduler.update 的队列上执行，与扫描互斥（设计文档 13.4 的要求）。
// 排在队列上的原因很实在：认领要建子会话、对账要读会话状态，面板同时点两个按钮时，
// 两个动作的先后必须确定，否则「认领」与「重新打开」可能同时作用在一条任务上。
//
// 流程本身在 flows/ 下（设计文档 13.4），本文件只负责：读入参、判断能不能做、调用流程、把结果整成页面要的形状。

import { isRecord, readString } from "../../core/normalize.mjs";
import { findTask, setParentInfo } from "../../core/model.mjs";
import { claimTasks } from "../flows/claim.mjs";
import { ingestInbox } from "../flows/ingest.mjs";
import { describeError, parentInfoOf, statusLabelOf } from "../shared.mjs";
import { resendReports } from "../flows/notify.mjs";
import { startRefine } from "../flows/refine.mjs";
import { readSessionSnapshot } from "../sessionApi.mjs";
import { asRecord, optionalString, requireString, requireStringArray } from "./inputs.mjs";

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../scheduler.mjs").Scheduler} Scheduler */
/** @typedef {import("../scheduler.mjs").SchedulerState} SchedulerState */

/**
 * 发起「完善说明」：建一个扩写会话，让它把任务写成可以直接执行的详细说明（设计文档 5.2）。
 * 只有待认领、且没有进行中的完善说明的任务才能发起——规则在 flows/refine.mjs 里判。
 * @param {HostContext} ctx
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ taskId }
 * @returns {Promise<{ok: true, task: Task | null}>}
 */
export async function refineTask(ctx, scheduler, input) {
  const record = asRecord(input);
  const taskId = requireString(record, "taskId", "任务 id");
  await scheduler.update(async (board, config, commit) => {
    // 与「立即认领」同理：先补读主任务信息（含刚发布还没扫到的任务），再发起扩写。
    const ingested = await ingestInbox(ctx, board, config, Date.now());
    const result = await startRefine(ctx, ingested.board, taskId, config, Date.now());
    if (result.error !== null) throw new Error(result.error);
    await commit(result.board);
    return { board: result.board, config };
  });
  return { ok: true, task: findTask(scheduler.getBoard(), taskId) };
}

/**
 * 立即认领：指定任务 id 时只认领它（不占并发名额），没指定时按名额认领待认领的任务（设计文档 13.4）。
 *
 * 认领失败时看板照样交回去：认领流程已经把任务退回「待认领」（失败次数与原因都记在任务上），
 * 在这里抛错会让调度器不替换看板，任务就停在「认领中」——那个中间态要 5 分钟后才被退回，
 * 期间还占着并发名额，而且失败原因也没落盘。
 * 失败信息通过 update 的 error 字段交给调度器：它记进「最近一次错误」并写一条日志（面板顶栏显示它）。
 * @param {HostContext} ctx 宿主上下文
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ taskId? }
 * @returns {Promise<{ok: true, claimed: number, failed: number}>}
 */
export async function claimNow(ctx, scheduler, input) {
  const record = asRecord(input);
  const taskId = optionalString(record, "taskId", "任务 id");
  /** @type {number} */
  let claimed = 0;
  /** @type {number} */
  let failed = 0;
  /** @type {string | null} */
  let failure = null;
  await scheduler.update(async (board, config, commit) => {
    if (taskId !== null) {
      const task = findTask(board, taskId);
      if (task === null) throw new Error(`任务不存在：${taskId}`);
      if (task.status !== "todo") {
        throw new Error(`任务 ${taskId} 当前是「${statusLabelOf(task.status)}」，不能认领`);
      }
      if (task.refine !== null)
        throw new Error(`任务 ${taskId} 的完善说明正在进行中，暂时不能认领`);
    }
    // 「立即认领」的「立即」包含补读主任务信息：刚发布的任务可能还没被本轮扫描扫到，
    // 那时 parents 里没有它的主任务，直接认领只能报「稍后再试」，用户点了个按钮却什么也没发生。
    // 所以这里先补一次（与扫描的第一步同一个函数），再认领。
    const ingested = await ingestInbox(ctx, board, config, Date.now());
    board = ingested.board;
    await commit(board);
    const result = await claimTasks(ctx, board, config, Date.now(), taskId, commit);
    claimed = result.claimed.length;
    // 认不成分三种：判失败的（终态）、还要再试的（下一轮会再试）、压根没试的（主任务信息没读到）。
    // 调用方要能分清「没有空闲名额」与「认领失败」，所以前两个数都报出去。
    failed = result.failed.length + result.retrying.length;
    if (taskId !== null && claimed === 0) {
      // 没认成时给用户的一句话。必须分清「试了没成」与「这一轮没试」：
      // 后者任务上什么原因都没写，读它的 lastError 只会读到上一轮留下的陈旧原因，
      // 用户会看到一个跟本次操作无关的理由，它还会被写进面板顶栏的「最近一次错误」。
      const skipped = result.skipped.some((task) => task.id === taskId);
      failure = skipped
        ? `任务 ${taskId} 暂时认领不了：主任务信息还没读到，稍后会再试`
        : describeClaimFailure(result.board, taskId);
    } else if (failed > 0) {
      failure = `有 ${failed} 个任务没能认领`;
    }
    return { board: result.board, config, error: failure };
  });
  // 指定任务却没认成：抛给调用方（面板上显示这句话）。看板上的状态已经落盘，失败信息也记进了「最近一次错误」。
  if (failure !== null && taskId !== null) throw new Error(failure);
  return { ok: true, claimed, failed };
}

/**
 * 手动认领失败时给用户看的一句话。失败原因记在任务自己的 lastError 上（认领流程写的），
 * 这里把它取出来；取不到就说「没能认领」。
 * @param {Board} board 认领之后的看板
 * @param {string} taskId 任务 id
 * @returns {string}
 */
function describeClaimFailure(board, taskId) {
  const reason = findTask(board, taskId)?.lastError ?? "";
  return reason === "" ? `任务 ${taskId} 没能认领` : `任务 ${taskId} 没能认领：${reason}`;
}

/**
 * 重发汇报：把指定任务的完成（或失败）汇报补发给它们的主任务（设计文档 13.5）。
 * 不受汇报档位与「主任务不可达」的限制：这是用户主动发起的。
 * @param {HostContext} ctx
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ taskIds }
 * @returns {Promise<{ok: true, sent: number}>}
 */
export async function resendReport(ctx, scheduler, input) {
  const record = asRecord(input);
  const taskIds = requireStringArray(record, "taskIds", "任务 id 列表");
  /** @type {number} */
  let sent = 0;
  await scheduler.update(async (board, config) => {
    const before = new Map(taskIds.map((id) => [id, reportedAtOf(board, id)]));
    const next = await resendReports(ctx, board, taskIds, config, Date.now());
    // 送达的时刻变了才算真的发出去了：补发一条已经汇报过的任务，汇报时刻会刷新；
    // 发送失败时那个时刻是空的，不算发出。
    sent = taskIds.filter((id) => {
      const after = reportedAtOf(next, id);
      return after !== null && after !== (before.get(id) ?? null);
    }).length;
    return { board: next, config };
  });
  return { ok: true, sent };
}

/**
 * 一条任务最近一次汇报送达的时刻；没有汇报过是 null。
 * @param {Board} board
 * @param {string} taskId
 * @returns {number | null}
 */
function reportedAtOf(board, taskId) {
  const task = findTask(board, taskId);
  return task === null ? null : task.reportedAt;
}

/**
 * 重试向某个主任务汇报：清掉「不可达」与「失联」标记，并重新读一次它的会话信息
 * （设计文档第 9 节第 5 条：主任务被删除后汇报报 forbidden，面板把它标为失联）。
 * 会话暂时读不到时（宿主断开、授权被撤销）不把它标成失联——那只是这一轮读不到，报给用户重试即可。
 * @param {HostContext} ctx 宿主上下文
 * @param {Scheduler} scheduler
 * @param {unknown} input 入参：{ parentSessionId }
 * @returns {Promise<{ok: true}>}
 */
export async function retryParent(ctx, scheduler, input) {
  const record = asRecord(input);
  const parentSessionId = requireString(record, "parentSessionId", "主任务");
  await scheduler.update(async (board, config) => {
    /** @type {import("../sessionApi.mjs").SessionSnapshot | null} */
    let snapshot = null;
    try {
      snapshot = await readSessionSnapshot(ctx, parentSessionId);
    } catch (error) {
      throw new Error(`读不到主任务 ${parentSessionId} 的会话：${describeError(error)}`);
    }
    const previous = parentInfoOf(board, parentSessionId);
    const now = Date.now();
    const info =
      snapshot === null
        ? {
            title: previous?.title ?? "",
            sessionRef: null,
            missing: true,
            unreachable: false,
            updatedAt: now,
          }
        : {
            title: snapshot.title,
            sessionRef: snapshot.sessionRef,
            missing: false,
            unreachable: false,
            updatedAt: now,
          };
    return { board: setParentInfo(board, parentSessionId, info), config };
  });
  return { ok: true };
}

/**
 * 让扩展立即扫描一轮（合入、对账、认领、汇报），然后给出调度状态。
 * @param {Scheduler} scheduler
 * @returns {Promise<{ok: true, scheduler: SchedulerState}>}
 */
export async function scanNow(scheduler) {
  await scheduler.scanNow();
  return { ok: true, scheduler: scheduler.getState() };
}

/**
 * 在主窗口打开一个会话（主任务或执行者的子会话）。
 * @param {HostContext} ctx
 * @param {unknown} input 入参：{ sessionId }
 * @returns {Promise<{ok: true}>}
 */
export async function openSession(ctx, input) {
  const record = asRecord(input);
  const sessionId = requireString(record, "sessionId", "会话 id");
  const result = await ctx.sessions.openSession({ sessionId });
  const status = isRecord(result) ? readString(result.status) : null;
  if (status !== "opened") {
    const reason = isRecord(result) ? readString(result.reason) : null;
    throw new Error(reason === null ? `会话打不开：${sessionId}` : `会话打不开：${reason}`);
  }
  return { ok: true };
}

/**
 * 请宿主弹出授权对话框，返回结束时生效的档位（extension-host.md §18.1 H12）。
 * 面板上的「授权」按钮调它：未授权时扩展照常激活，只是调用会话能力会报 not-granted。
 * @param {HostContext} ctx
 * @returns {Promise<{granted: string[]}>}
 */
export async function requestGrant(ctx) {
  const result = await ctx.grants.request();
  const granted =
    isRecord(result) && Array.isArray(result.granted)
      ? result.granted.filter((item) => typeof item === "string").map((item) => String(item))
      : [];
  return { granted };
}
