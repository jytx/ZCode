// 汇报的投递：把一组任务发给一个主任务，并把发送结果写回看板。
//
// 为什么单独一个文件：notify.mjs 负责「这一轮该发什么」（按看板上的送达标记归类、分组），
// 这里负责「怎么发出去、发完怎么记账」。两件事的依赖方向是单向的：notify.mjs 归好组交给这里，
// 这里只认组，不看送达标记，也不关心汇报档位。
//
// 幂等：宿主按 requestId 派生命令身份（extension-host.md §17.3），同一个 requestId 就是同一条命令，
// 宿主会去重（命令收件的 settled 表按会话保留 512 条，还能从 transcript 回源），主任务不会被唤醒两次。
// 键由三段拼出来（见 reportRequestId）：区分串、这一轮里每条任务的尝试轮次、正文。
//
// 看板的每一次变更都返回新对象；本文件不改入参（设计文档 13.2）。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.3（两段式汇报）、第 6 节（触发与档位）、13.4（投递）。

import { createHash } from "node:crypto";
import { patchTask, setParentInfo } from "../../core/model.mjs";
import { sendToSession } from "../sessionApi.mjs";
import {
  buildAttentionNotification,
  buildBlockedNotification,
  buildRoundMessage,
} from "./templates.mjs";
import { describeError, parentInfoOf, typeLabelOf } from "../shared.mjs";

/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../sessionApi.mjs").SendResult} SendResult */
/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./templates.mjs").ReportGroups} ReportGroups */
/** @typedef {import("./templates.mjs").ReportTaskInput} ReportTaskInput */

/** 清单里看板视图的本地 id：点击系统通知时让宿主打开这个视图。 */
const BOARD_VIEW_ID = "board";

/**
 * 发送失败里「确定没送达」的错误码：宿主拒收、目标不在授权范围内、插件没被授权、入参不对。
 * 其余（unknown / unavailable / host-unavailable / cancelled / internal）只是这一轮没拿到结果——
 * 消息可能已经送达，重试必须用同一把幂等键，否则主任务会收到两条。
 */
const DEFINITE_SEND_FAILURES = new Set(["rejected", "forbidden", "not-granted", "invalid-input"]);

/**
 * 一个主任务这一轮要发的内容：四个分组里的任务都是「尚未送达」的。
 * @typedef {object} PendingGroup
 * @property {string} parentSessionId 主任务
 * @property {Task[]} claimed 认领回执待送达的
 * @property {Task[]} done 完成汇报待送达的
 * @property {Task[]} failed 失败汇报待送达的
 * @property {Task[]} blocked 阻塞尚未通知的
 */

/**
 * 一个主任务这一条消息的发送结果。
 * @typedef {object} Delivery
 * @property {PendingGroup} group 发送的内容
 * @property {boolean} delivered 宿主是否接受了这条消息
 * @property {boolean} forbidden 是否因为目标不在授权范围内被拒
 * @property {string} code 没送达时的原因码（送达时为空串）：确定没送达的码要换一把幂等键重试
 */

/**
 * 把一组任务变成汇报模板的入参：显示名与主任务标题在这里查好，模板不碰看板与配置。
 * @param {PendingGroup} group 一个主任务的待发内容
 * @param {Board} board 看板
 * @param {BoardConfig} config
 * @returns {ReportGroups}
 */
function toReportGroups(group, board, config) {
  /** @type {(task: Task) => ReportTaskInput} */
  const toInput = (task) => ({
    typeLabel: typeLabelOf(config, task.type),
    parentTitle: parentInfoOf(board, task.parentSessionId)?.title ?? "",
    task,
    sessionId: task.assigneeSessionId,
  });
  return {
    claimed: group.claimed.map(toInput),
    done: group.done.map(toInput),
    failed: group.failed.map(toInput),
    blocked: group.blocked.map(toInput),
  };
}

/**
 * 给「需要用户处理」的任务发系统通知，每个任务一条。发不发得出来都不影响流程：宿主有频率上限、
 * 窗口在前台时不弹，授权被撤销时会直接出错；这一条汇报已经送达，就算通知过了，不然下一轮会重发同一条。
 *
 * 两种提示（设计文档 §5.1「决策 4 的后果」）：
 * - attention：子会话刚卡住，**首次发现就发**，用户往往就在旁边；
 * - blocked：已经等了超过阈值，可能没人管，措辞更重。
 * @param {HostContext} ctx 宿主上下文
 * @param {Task[]} tasks 刚卡住的任务
 * @param {BoardConfig} config
 * @returns {Promise<void>}
 */
export async function notifyAttention(ctx, tasks, config) {
  for (const task of tasks) {
    const notice = buildAttentionNotification(task, typeLabelOf(config, task.type));
    try {
      await ctx.notifications.show({ ...notice, target: { view: BOARD_VIEW_ID } });
    } catch (error) {
      ctx.log.warn(`[task-board] 任务 ${task.id} 的待处理通知没有发出来：${describeError(error)}`);
    }
  }
}

/**
 * 给阻塞（等待超过阈值）的任务发系统通知。见 notifyAttention 的说明。
 * @param {HostContext} ctx 宿主上下文
 * @param {Task[]} tasks 阻塞的任务
 * @param {BoardConfig} config
 * @returns {Promise<void>}
 */
async function notifyBlocked(ctx, tasks, config) {
  for (const task of tasks) {
    const notice = buildBlockedNotification(task, typeLabelOf(config, task.type));
    try {
      await ctx.notifications.show({ ...notice, target: { view: BOARD_VIEW_ID } });
    } catch (error) {
      ctx.log.warn(`[task-board] 任务 ${task.id} 的阻塞通知没有发出来：${describeError(error)}`);
    }
  }
}

/**
 * 汇报的幂等键。键由三段拼出来：
 * - scope：自动汇报传空串；手动「重发汇报」带上点击时刻，每次点击都是一条新的汇报，
 *   宿主才不会把它当成重复命令而什么也不做；
 * - 每条任务的尝试轮次（attemptEpoch）：正文相同但语义不同的两轮汇报（任务被重新打开后又汇报一次）
 *   必须用不同的键，否则宿主会把第二轮当成第一条的重复命令吞掉，主任务收不到；
 * - 正文：正文变了就是新的一条汇报。
 * @param {string} message 汇报正文
 * @param {string} scope 额外的区分串
 * @param {PendingGroup} group 这一轮要发的内容
 * @returns {string}
 */
export function reportRequestId(message, scope, group) {
  const epochs = [...group.claimed, ...group.done, ...group.failed, ...group.blocked]
    .map((task) => `${task.id}:${task.attemptEpoch}`)
    .join(",");
  const digest = createHash("sha256").update(`${scope}|${epochs}|${message}`).digest("hex");
  return `task-board:report:${digest.slice(0, 32)}`;
}

/**
 * 这一组里的全部任务：四个分组合起来。
 * @param {PendingGroup} group 一个主任务的待发内容
 * @returns {Task[]}
 */
function tasksOf(group) {
  return [...group.claimed, ...group.done, ...group.failed, ...group.blocked];
}

/**
 * 给一个主任务发这一条消息。只做发送与系统通知，不改看板：结果交给 applyDelivery 写回。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 看板（用来查显示名与主任务标题）
 * @param {BoardConfig} config
 * @param {PendingGroup} group 要发的内容
 * @param {string} scope 幂等键的额外区分串（手动重发与自动汇报要分开）
 * @returns {Promise<Delivery>}
 */
async function deliverGroup(ctx, board, config, group, scope) {
  const message = buildRoundMessage(toReportGroups(group, board, config), config);
  /** @type {SendResult | null} */
  let outcome = null;
  /** @type {string} */
  let thrown = "";
  try {
    outcome = await sendToSession(
      ctx,
      group.parentSessionId,
      message,
      reportRequestId(message, scope, group),
    );
  } catch (error) {
    thrown = describeError(error);
  }
  const forbidden = outcome !== null && !outcome.ok && outcome.code === "forbidden";
  if (outcome === null || !outcome.ok) {
    const code = outcome === null ? thrown : outcome.code;
    ctx.log.warn(
      `[task-board] 给主任务 ${group.parentSessionId} 发送汇报失败（${code}）；` +
        (forbidden ? "主任务已标为不可达，不再自动重试" : "下一轮重试"),
    );
    return {
      group,
      delivered: false,
      forbidden,
      code: outcome === null ? "unknown" : outcome.code,
    };
  }
  ctx.log.info(
    `[task-board] 已向主任务 ${group.parentSessionId} 发送 ${message.length} 字的进度同步` +
      `（认领 ${group.claimed.length}、完成 ${group.done.length}、失败 ${group.failed.length}、阻塞 ${group.blocked.length}）`,
  );
  await notifyBlocked(ctx, group.blocked, config);
  return { group, delivered: true, forbidden: false, code: "" };
}

/**
 * 把一次发送的结果写回看板：送达了的打上送达标记；主任务的可达性按结果更新。
 * @param {Board} board 看板
 * @param {Delivery} delivery 一次发送的结果
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Board}
 */
function applyDelivery(board, delivery, now) {
  const { group, delivered, forbidden, code } = delivery;
  let next = board;
  // forbidden 说明主任务已经不在了：标为不可达。送达了说明它又可达了（手动补发成功时）。
  const parent = parentInfoOf(board, group.parentSessionId);
  const wasUnreachable = parent !== null && parent.unreachable;
  if (forbidden || (delivered && wasUnreachable)) {
    next = setParentInfo(
      next,
      group.parentSessionId,
      parent === null
        ? { title: "", sessionRef: null, missing: false, unreachable: forbidden, updatedAt: now }
        : { ...parent, unreachable: forbidden, updatedAt: now },
    );
  }
  if (!delivered) {
    // 确定没送达：下一轮换一把幂等键再试。宿主把失败的命令记在 settled 表里（还能从 transcript 回源），
    // 同一把键此后再发也只会回放那次失败，汇报就永远送不出去了。
    if (DEFINITE_SEND_FAILURES.has(code)) {
      for (const task of tasksOf(group)) {
        next = patchTask(next, task.id, { attemptEpoch: task.attemptEpoch + 1 }, now);
      }
    }
    return next;
  }
  for (const task of group.claimed) next = patchTask(next, task.id, { receiptAt: now }, now);
  for (const task of [...group.done, ...group.failed]) {
    next = patchTask(next, task.id, { reportedAt: now }, now);
  }
  for (const task of group.blocked) next = patchTask(next, task.id, { blockedNotified: true }, now);
  return next;
}

/**
 * 把各组消息发出去并写回。各主任务之间互不依赖，所以并发发送；全部返回后按分组顺序写回，先后不影响结果。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 看板
 * @param {BoardConfig} config
 * @param {number} now 当前时刻（毫秒时间戳）
 * @param {PendingGroup[]} groups 每个主任务要发的内容
 * @param {string} scope 幂等键的额外区分串
 * @returns {Promise<Board>}
 */
export async function deliver(ctx, board, config, now, groups, scope) {
  const deliveries = await Promise.all(
    groups.map((group) => deliverGroup(ctx, board, config, group, scope)),
  );
  let next = board;
  for (const delivery of deliveries) next = applyDelivery(next, delivery, now);
  return next;
}
