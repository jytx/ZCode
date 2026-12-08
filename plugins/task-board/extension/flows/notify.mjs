// 汇报：把认领回执、完成汇报、失败与阻塞发给主任务，每个主任务每轮最多一条消息；阻塞的任务另发一条系统通知。
//
// 「尚未送达」按看板上的标记判断，而不是按本轮事件：上一轮发送失败的项不在本轮事件里，但必须在这一轮重试
// （设计文档 13.4：其他失败留给下一轮重试）。本轮事件对应的任务都已经带上这些标记（刚认领的 receiptAt 为空等），
// 所以按看板筛已经包含它们；events 只用来记一条本轮摘要的日志。
//
// 什么时候发（设计文档第 6 节）：all 每轮同步；attention_only 只在失败或阻塞时发，认领与完成仍然留在这块看板上；
// silent 不自动发，主任务用 list_tasks 自己查。
// 发送报 forbidden（多半是主任务被删除）的主任务标成 unreachable，之后不再自动重试；面板的「重发汇报」是用户主动
// 发起的，不受这个限制，送达了就把标记清掉。
//
// 怎么发出去在同目录的 delivery.mjs（幂等键、发送、写回送达标记）；本文件只决定「这一轮该发什么」。
//
// 看板的每一次变更都返回新对象；本函数不改入参（设计文档 13.2）。
// 汇报文案在 report.mjs。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.3（两段式汇报）、第 6 节（触发与档位）、第 8 节（阻塞）、13.4（notify）。

import { deliver, notifyAttention } from "./delivery.mjs";
import { parentInfoOf } from "../shared.mjs";

/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./templates.mjs").RoundEvents} RoundEvents */
/** @typedef {import("./delivery.mjs").PendingGroup} PendingGroup */

/** 汇报里的四个分组。 @typedef {"claimed" | "done" | "failed" | "blocked"} ReportKind */

/** 把一条任务归入哪些分组；不属于任何分组的返回空数组。 @typedef {(task: Task) => ReportKind[]} Classifier */

/**
 * 认领回执还没送达：在途任务（执行中或阻塞中）的 receiptAt 为空。结束的任务不再单独补回执。
 * @param {Task} task
 * @returns {boolean}
 */
function needsReceipt(task) {
  return (task.status === "running" || task.status === "blocked") && task.receiptAt === null;
}

/**
 * 自动汇报的归类规则（设计文档第 6 节）。失败与阻塞在两个会自动发的档位下都要发；
 * 认领回执与完成汇报只在 all 档位下发，认领回执还受 claimReceipt 开关控制。
 * @param {BoardConfig} config
 * @returns {Classifier}
 */
function autoClassifier(config) {
  const attentionOnly = config.reportMode === "attention_only";
  return (task) => {
    /** @type {ReportKind[]} */
    const kinds = [];
    if (task.status === "failed" && task.reportedAt === null) kinds.push("failed");
    if (task.status === "blocked" && task.blockedNotified === false) kinds.push("blocked");
    if (attentionOnly) return kinds;
    if (config.claimReceipt && needsReceipt(task)) kinds.push("claimed");
    if (task.status === "done" && task.reportedAt === null) kinds.push("done");
    return kinds;
  };
}

/**
 * 按归类规则把看板上的任务收拢成「每个主任务一组」，主任务按它在看板里第一次出现的先后排。
 * @param {Board} board 看板
 * @param {Classifier} classify 归类规则
 * @returns {PendingGroup[]}
 */
function collectGroups(board, classify) {
  /** @type {PendingGroup[]} */
  const groups = [];
  for (const task of board.tasks) {
    const kinds = classify(task);
    if (kinds.length === 0) continue;
    let group = groups.find((item) => item.parentSessionId === task.parentSessionId);
    if (group === undefined) {
      group = {
        parentSessionId: task.parentSessionId,
        claimed: [],
        done: [],
        failed: [],
        blocked: [],
      };
      groups.push(group);
    }
    for (const kind of kinds) group[kind].push(task);
  }
  return groups;
}

/**
 * 每轮扫描的最后一步：把看板上所有尚未送达的内容按主任务发出去。events 是本轮发生的事件，只用来记日志。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 看板
 * @param {RoundEvents} events 本轮事件
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<Board>} 打上送达标记之后的新看板；silent 档位下原样返回
 */
export async function notifyRound(ctx, board, events, config, now) {
  const attention = events.attention ?? [];
  ctx.log.info(
    `[task-board] 本轮事件：认领 ${events.claimed.length}、完成 ${events.done.length}、` +
      `失败 ${events.failed.length}、阻塞 ${events.blocked.length}、待处理 ${attention.length}`,
  );
  // 待处理（子会话刚卡在审批或提问上）不进汇报分组：汇报是给主任务看的，
  // 而这件事要的是用户立刻知道，所以只发系统通知，点通知打开看板（设计文档 §5.1）。
  await notifyAttention(ctx, attention, config);
  if (config.reportMode === "silent") return board;
  const groups = collectGroups(board, autoClassifier(config)).filter(
    (group) => parentInfoOf(board, group.parentSessionId)?.unreachable !== true,
  );
  return deliver(ctx, board, config, now, groups, "");
}

/**
 * 手动补发（面板的「重发汇报」）：清掉指定任务的 reportedAt，给它们的主任务各补发一条。
 * 不受 reportMode 与 unreachable 限制；补发失败时 reportedAt 仍是空的，下一轮会接着重试。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 看板
 * @param {string[]} taskIds 要补发的任务
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<Board>}
 */
export async function resendReports(ctx, board, taskIds, config, now) {
  const ids = new Set(taskIds);
  const cleared = {
    ...board,
    tasks: board.tasks.map((task) =>
      ids.has(task.id) && task.reportedAt !== null
        ? { ...task, reportedAt: null, updatedAt: now }
        : task,
    ),
  };
  const groups = collectGroups(cleared, (task) => {
    if (!ids.has(task.id)) return [];
    if (task.status === "done") return ["done"];
    return task.status === "failed" ? ["failed"] : [];
  });
  // 手动补发是一次新的汇报：幂等键带上点击时刻，宿主才不会把它当成上一次那条命令而什么也不发。
  return deliver(ctx, cleared, config, now, groups, `resend:${now}`);
}
