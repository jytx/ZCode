// 完善说明：为一条任务发起「扩写会话」，让它把任务写成可以直接执行的详细说明（设计文档 5.2）。
//
// 这是一次性的动作（面板上点「完善说明」），不在每轮扫描里。本函数只负责发起；扩写会话跑完之后，
// 由 track.mjs 把结果写回任务的 details 并归档该会话。发起之后任务带着 refine，这期间不参与认领（core 的 sortForClaim）。
//
// 只有待认领、且没有进行中的完善说明的任务才能发起；主任务信息不够用时也不发起——扩写会话同样要建在主任务
// 所在的项目下。任何一步不满足都原样返回看板并给出原因，不留下半个状态。
//
// 看板的每一次变更都返回新对象；本函数不改入参（设计文档 13.2）。
// prompt 在 templates.mjs。
//
// 设计依据另见 discuss/task-board-plugin-design.md 5.2（完善说明）、13.4（startRefine）。

import { findTask, patchTask } from "../../core/model.mjs";
import { renameSession } from "../sessionApi.mjs";
import { buildRefinePrompt } from "./templates.mjs";
import {
  createChildSafely,
  parentInfoOf,
  parentProblem,
  projectOf,
  readTaskContext,
  statusLabelOf,
  typeLabelOf,
} from "../shared.mjs";

/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").RefineJob} RefineJob */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/**
 * startRefine 的结果：error 为 null 表示已经发起，board 里这条任务带上了 refine。
 * @typedef {{board: Board, error: string | null}} RefineResult
 */

/**
 * 为一条任务发起完善说明。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 当前看板
 * @param {string} taskId 任务 id
 * @param {BoardConfig} config 当前配置
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<RefineResult>}
 */
export async function startRefine(ctx, board, taskId, config, now) {
  const task = findTask(board, taskId);
  if (task === null) return { board, error: `任务不存在：${taskId}` };
  if (task.status !== "todo") {
    return {
      board,
      error: `任务 ${taskId} 当前是「${statusLabelOf(task.status)}」，只有待认领的任务可以完善说明`,
    };
  }
  if (task.refine !== null) return { board, error: `任务 ${taskId} 的完善说明正在进行中` };
  // 扩写会话要建在主任务所在的项目下，所以主任务信息不够用时不能发起。
  const parent = parentInfoOf(board, task.parentSessionId);
  const project = projectOf(parent);
  if (parent === null || project === null) {
    return {
      board,
      error: `无法发起完善说明：${parentProblem(parent) ?? "主任务信息缺失"}`,
    };
  }
  const context = await readTaskContext(ctx, board, task);
  const prompt = buildRefinePrompt({
    typeLabel: typeLabelOf(config, task.type),
    parentTitle: parent.title,
    task,
    brief: context.brief,
    excerpt: context.excerpt,
  });
  // 同一个任务可以多次完善说明（每点一次建一个新会话），所以幂等身份里带上发起时刻。
  // 不带权限模式：宿主只允许给插件自己项目里的会话指定模式（见 codec 的 toCreateInput）。
  const created = await createChildSafely(ctx, {
    projectRef: project,
    prompt,
    requestId: `task-board:refine:${task.id}:${now}`,
  });
  if (!created.ok) {
    // 结果不明时要说清楚：宿主可能已经建出了会话，再点一次会多出一个扩写会话。
    const hint = created.uncertain
      ? "（结果不明：宿主可能已经建出了会话，请先看看板，勿重复发起）"
      : "";
    return { board, error: `无法启动完善说明的会话：${created.reason}${hint}` };
  }
  /** @type {RefineJob} */
  const refine = { sessionId: created.sessionId, startedAt: now, sawRunning: false };
  // 改名失败只影响侧栏里的显示，不影响扩写本身。
  await renameSession(ctx, created.sessionId, `${task.id} 完善说明`);
  return { board: patchTask(board, task.id, { refine }, now), error: null };
}
