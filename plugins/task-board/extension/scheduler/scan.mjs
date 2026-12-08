// 一轮扫描的编排：合入 inbox → 对账 → 认领 → 汇报（设计文档 13.4 的单轮顺序）。
//
// 为什么单独一个文件：调度器本身（extension/scheduler.mjs）已经接近单文件 300 行的上限，
// 而「一轮扫描怎么走」与「队列、状态、落盘怎么管」是两件事。前者只管这一步做的是什么，
// 后者只管什么时候做、做完写不写盘。
//
// 每一步都兜住异常：一步失败只记进 lastError 与日志，后面的步骤照常进行
// （设计文档第 9 节第 7 条）。看板的每一次变更都来自 flows 的纯函数，返回新对象，本文件只负责接上。

import { claimTasks } from "../flows/claim.mjs";
import { ingestInbox, removeProcessedFiles } from "../flows/ingest.mjs";
import { notifyRound } from "../flows/notify.mjs";
import { trackBoard } from "../flows/track.mjs";
import { describeError } from "../shared.mjs";

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../flows/templates.mjs").RoundEvents} RoundEvents */

/**
 * 一轮扫描要用的东西。调度器给，扫描按它走。
 * @typedef {object} ScanContext
 * @property {HostContext} ctx 宿主上下文
 * @property {Board} board 这一轮开始时的看板
 * @property {BoardConfig} config 当前配置
 * @property {number} now 这一轮的时刻（毫秒时间戳）
 * @property {(message: string) => void} recordError 记一条错误：写进 lastError 与日志
 * @property {(board: Board) => Promise<void>} commit 看板变了：写盘并通知调用方
 */

/**
 * 这一轮里新失败的任务的原因。宿主没授权时会话读不到，在途任务会被判失败——
 * 那些原因记在任务自己的 lastError 上，这里把它提到调度状态里，面板顶部的提示条才说得清。
 * @param {Board} board 这一轮之后的看板
 * @param {Set<string>} failedBefore 这一轮开始前就已经失败的任务 id
 * @returns {string | null} 没有新失败的任务时为 null
 */
export function newlyFailedReason(board, failedBefore) {
  for (const task of board.tasks) {
    if (task.status !== "failed" || task.lastError === "") continue;
    if (failedBefore.has(task.id)) continue;
    return task.lastError;
  }
  return null;
}

/**
 * 跑一轮扫描。四个步骤依次做，一步失败不影响后面的步骤；每一步改动了看板就立刻写盘。
 * @param {ScanContext} scan 这一轮要用的东西
 * @returns {Promise<Board>} 这一轮之后的看板
 */
export async function runScanRound(scan) {
  let board = scan.board;

  // ① 合入 inbox：把 MCP server 投递的发布与变更请求并进看板。
  try {
    const ingested = await ingestInbox(scan.ctx, board, scan.config, scan.now);
    board = ingested.board;
    await scan.commit(board);
    // 看板落盘之后才删 inbox 文件。顺序反过来的话，扩展进程在「已合入、看板还没写盘」之间退出，
    // 这批任务就永远丢了：文件没了，看板上也没有。落盘失败时这里不会执行，下一轮重新读到这些记录。
    await removeProcessedFiles(scan.ctx, ingested.files);
  } catch (error) {
    scan.recordError(`合入 inbox失败：${describeError(error)}`);
  }

  // ② 对账：读在途任务的子会话状态，推进它们；顺便收回「完善说明」的结果。
  /** @type {RoundEvents} */
  let events = { claimed: [], done: [], failed: [], blocked: [], attention: [] };
  try {
    const tracked = await trackBoard(scan.ctx, board, scan.config, scan.now);
    board = tracked.board;
    events = { ...events, ...tracked.events };
    await scan.commit(board);
  } catch (error) {
    scan.recordError(`对账失败：${describeError(error)}`);
  }

  // ③ 认领：把待认领的任务派给子会话。认领失败的任务算失败，也要汇报给主任务。
  /** @type {Task[]} */
  let claimed = [];
  try {
    const result = await claimTasks(scan.ctx, board, scan.config, scan.now, null, scan.commit);
    board = result.board;
    claimed = result.claimed;
    events.failed = [...events.failed, ...result.failed];
    await scan.commit(board);
  } catch (error) {
    scan.recordError(`认领失败：${describeError(error)}`);
  }

  // ④ 汇报：把看板上尚未送达的内容按主任务发出去（送没送达由看板上的标记决定，不由本轮事件决定）。
  try {
    board = await notifyRound(scan.ctx, board, { ...events, claimed }, scan.config, scan.now);
    await scan.commit(board);
  } catch (error) {
    scan.recordError(`汇报失败：${describeError(error)}`);
  }

  return board;
}
