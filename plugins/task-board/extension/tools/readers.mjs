// 只读的视图工具：getBoard 与 getTexts。
//
// getBoard 不改任何状态：它读调度器当前的看板与配置，把页面要用的东西装配好下发（设计文档 13.5）。
// 返回里有几处是页面直接用的：
// - typeLabels：分类 key 到显示名的映射，页面按它显示任务的分类；
// - limits：core/config.mjs 的 CONFIG_LIMITS，页面用它显示每个配置项的合法范围；
// - focusSession：宿主工作台里 focused 且不是草稿的会话，添加任务时它是主任务的默认值（设计文档 5.1）。
//   读不到（宿主没给、没有焦点会话）时为 null，页面据此不预填主任务。
//
// getTexts 给页面下发文案：common 与该视图的变体合并后一起给，语言按宿主当前语言选（extension/texts.mjs）。
//
// 宿主传来的东西一律按不可信处理（设计文档 13.2）：焦点会话从宿主拿，要先判形再用。

import { CONFIG_LIMITS } from "../../core/config.mjs";
import { TEXTS } from "../texts.mjs";
import { asRecord } from "./inputs.mjs";

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../scheduler.mjs").Scheduler} Scheduler */

/**
 * 读宿主当前的界面语言；读不到时按中文兜底。
 * @param {HostContext} ctx
 * @returns {Promise<string>}
 */
export async function readLocale(ctx) {
  try {
    const env = await ctx.env.get();
    return typeof env.locale === "string" && env.locale !== "" ? env.locale : "zh-CN";
  } catch {
    return "zh-CN";
  }
}

/**
 * 主任务的标题：看板上存的那份。读不到时为空串。
 * 用 hasOwn 判断：主任务 id 来自任务数据，直接按下标读会在 id 恰好是 "toString" 这类键名时读到继承来的成员。
 * @param {Board} board
 * @param {string} sessionId 主任务会话 id
 * @returns {string}
 */
function parentTitleOf(board, sessionId) {
  const info = Object.hasOwn(board.parents, sessionId) ? board.parents[sessionId] : null;
  return info === null ? "" : info.title;
}

/**
 * 当前焦点会话：宿主工作台里 focused 且不是草稿的那一个。读不到时为 null。
 * @param {HostContext} ctx
 * @param {Board} board
 * @returns {Promise<{sessionId: string, title: string} | null>}
 */
export async function readFocusSession(ctx, board) {
  try {
    const sessions = await ctx.workbench.visibleSessions();
    const focused = sessions.find((session) => session.focused && !session.isDraft);
    if (focused === undefined) return null;
    return { sessionId: focused.sessionId, title: parentTitleOf(board, focused.sessionId) };
  } catch {
    // 工作台读不到（宿主断开、没给这个能力）时没有焦点会话，页面不预填主任务。
    return null;
  }
}

/**
 * 分类 key 到显示名的映射。分类表在配置里，页面按这个映射显示任务的分类。
 * @param {BoardConfig} config
 * @returns {Record<string, string>}
 */
function typeLabelsOf(config) {
  return Object.fromEntries(config.taskTypes.map((type) => [type.key, type.label]));
}

/**
 * 读一份看板快照。页面每 5 秒调一次（设计文档 13.5）。
 * @param {HostContext} ctx
 * @param {Scheduler} scheduler
 * @returns {Promise<Record<string, unknown>>}
 */
export async function getBoard(ctx, scheduler) {
  const board = scheduler.getBoard();
  const config = scheduler.getConfig();
  return {
    locale: await readLocale(ctx),
    config,
    tasks: board.tasks,
    briefs: board.briefs,
    parents: board.parents,
    scheduler: scheduler.getState(),
    focusSession: await readFocusSession(ctx, board),
    typeLabels: typeLabelsOf(config),
    // CONFIG_LIMITS 本身是常量，这里直接交出去：它经 JSON 传给页面，页面拿到的是一份拷贝。
    limits: CONFIG_LIMITS,
  };
}

/**
 * 取面板文案：common 与该视图的变体合并后下发。
 * @param {HostContext} ctx
 * @param {unknown} input 入参：{ view: "board" | "settings" }
 * @returns {Promise<{locale: string, texts: Record<string, string>}>}
 */
export async function getTexts(ctx, input) {
  const record = asRecord(input);
  const view = record.view === "settings" ? "settings" : "board";
  const locale = await readLocale(ctx);
  const bundle = locale.toLowerCase().startsWith("zh") ? TEXTS.zh : TEXTS.en;
  return { locale, texts: { ...bundle.common, ...bundle[view] } };
}
