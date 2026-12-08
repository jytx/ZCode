// 读会话正文（messages 视图）：翻页取最近几条，以及「读不全」的判定。
//
// 为什么单独一个文件：sessionApi.mjs 是宿主会话能力的唯一封装，已经接近单文件 300 行的上限；
// 读正文这一半自成一体（游标、翻页、读不全），拆出来两边都短，也便于单独说明它的语义。
//
// 语义（调用方必须分清）：数组与 null 不是一回事。
// - 数组（可能为空）：读全了，里面就是全部的助手回复；空数组表示确实没有助手回复。
// - null：没读全（抛错、回执形状不对、翻满上限仍没到最后一页）。这时不能拿它给任务下终态结论——
//   「读不全」与「没有回复」分不开，调用方要当这一轮没读到，下一轮再读。
//
// 设计依据见 discuss/task-board-plugin-design.md 13.4。

import { describeThrown, readMessagesPage } from "./codec.mjs";

/** @typedef {import("./shapes.mjs").HostContext} HostContext */

/** 读消息正文时每页的条数：协议上限 200（common.ts 的 paginationShape）。 */
const MESSAGE_PAGE_LIMIT = 200;

/**
 * 翻页上限（每页 200 条，共一万条）。messages 视图只能从第一页向后翻，要取最近几条就得翻到最后一页；
 * 上限只为拦住异常数据（例如 nextCursor 不前进）。翻满仍没到最后一页时拿到的不是真正的「最近几条」，
 * 按没读到处理。
 */
const MAX_MESSAGE_PAGES = 50;

/**
 * 取一个会话最近 count 条助手回复，按时间先后排列（最近的在最后）。
 *
 * messages 视图按 cursor 从第一页向后翻、每页最多 200 条（common.ts 的 paginationShape），没有「从末尾取」的参数，
 * 所以要翻到最后一页才知道哪几条是最近的。
 *
 * 下面几种情况都返回 null（没读全），而不是「读到的一半」：任一页抛错、回执形状不对、翻满上限仍没到最后一页。
 * 半截数据的末尾几条并不是真正的最近回复，拿它判断「子任务做完没有」会得出错误结论。
 *
 * @param {HostContext} ctx 宿主上下文
 * @param {string} sessionId 会话 id
 * @param {number} count 最多取几条；不是正整数时不调宿主，直接返回空数组
 * @returns {Promise<string[] | null>} 读全了给数组（可能为空），没读全给 null
 */
export async function readRecentAssistantTexts(ctx, sessionId, count) {
  if (!Number.isInteger(count) || count <= 0) return [];
  /** @type {string[]} */
  const texts = [];
  /** @type {string | undefined} */
  let cursor;
  for (let page = 0; page < MAX_MESSAGE_PAGES; page += 1) {
    /** @type {unknown} */
    let result;
    try {
      result = await ctx.sessions.readSession({
        sessionId,
        view: "messages",
        limit: MESSAGE_PAGE_LIMIT,
        // 第一页不带 cursor：游标是「上一页的 nextCursor」，第一页没有上一页。
        ...(cursor === undefined ? {} : { cursor }),
      });
    } catch (error) {
      warnNotFullyRead(ctx, sessionId, `读取时抛错（${describeThrown(error)}）`);
      return null;
    }
    const messagesPage = readMessagesPage(result);
    if (messagesPage === null) {
      warnNotFullyRead(ctx, sessionId, "回执的形状不对");
      return null;
    }
    texts.push(...messagesPage.texts);
    if (messagesPage.nextCursor === null) return texts.slice(-count);
    cursor = messagesPage.nextCursor;
  }
  warnNotFullyRead(ctx, sessionId, `翻满 ${MAX_MESSAGE_PAGES} 页仍没到最后一页`);
  return null;
}

/**
 * 没读全时留一条 warn：返回值是 null，与「没有助手回复」分不出来，日志是唯一的区分办法。
 * 只记会话 id 与原因，不记消息正文。
 * @param {HostContext} ctx 宿主上下文
 * @param {string} sessionId 会话 id
 * @param {string} detail 没读全的原因
 */
function warnNotFullyRead(ctx, sessionId, detail) {
  ctx.log.warn(`读取会话 ${sessionId} 的最近回复没读全，按没有回复处理：${detail}`);
}
