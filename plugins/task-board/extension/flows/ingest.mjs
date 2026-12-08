// 合入 inbox 与补全主任务信息：每轮扫描的第一步。
//
// 为什么每轮先做这两件事：
// - inbox 是 MCP server（每会话一个进程）与扩展进程之间唯一的通道（设计文档第 3 节、第 4 节第 2 条）。
//   看板只有扩展进程一个写者，别的进程只能往 <dataPath>/inbox/ 新增文件；这里读出来合入看板。
//   处理失败的记录也删：它每轮都会以同样的方式失败，留着只会每轮刷一条日志（解析不了、被改名为 .invalid 的
//   文件不在 readInboxRecords 的结果里，留在磁盘上给人看）。
//   删除的时机由调用方决定（见 ingestInbox 的返回值）：必须等看板落盘之后才删，否则扩展进程在
//   「已合入、看板还没写盘」之间退出，这批任务就永远丢了——文件没了，看板上也没有。
// - 认领时要把子会话建在主任务所在的项目下，所以每个主任务的会话引用必须在认领之前读到。任务只记主任务的
//   会话 id；标题与会话引用在 parents 里按主任务存一份，看板上首次出现时读一次，之后复用。
//
// 看板的每一次变更都返回新对象；本函数只做 IO（读 inbox 文件、读会话），不改入参（设计文档 13.2）。
// 读 inbox 目录本身失败时把错误抛给调度器：那多半是权限或路径被占，当作「没有记录」会让发布出去的任务永远不被处理。
//
// 设计依据见 discuss/task-board-plugin-design.md 第 3 节（数据归属）、13.4（ingestInbox）。

import { applyInboxRecord } from "../../core/apply.mjs";
import { readInboxRecords, removeInboxFiles } from "../../core/inbox.mjs";
import { readSessionSnapshot } from "../sessionApi.mjs";
import { describeError, parentInfoOf } from "../shared.mjs";

/** @typedef {import("../sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("../sessionApi.mjs").SessionSnapshot} SessionSnapshot */
/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/types.mjs").ParentInfo} ParentInfo */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/** 主任务被标记为读不到之后，隔多久再探测一次（毫秒）。 */
export const MISSING_PARENT_RECHECK_MS = 10 * 60_000;

/**
 * 一条记录合入的结果：与 applyInboxRecord 的返回值同形，外加「合入时抛错」这一种失败。
 * @typedef {{board: Board, error: string | null}} ApplyOutcome
 */

/**
 * 合入一条记录。applyInboxRecord 自己不抛错，但记录来自不可信的文件，这里仍然兜住异常：
 * 一条坏记录不该让整轮扫描中断，后面的记录与主任务补全照常进行。
 * @param {unknown} record 读出来的一条记录
 * @param {BoardConfig} config 当前配置
 * @param {Board} board 当前看板
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {ApplyOutcome}
 */
function applyRecord(record, config, board, now) {
  try {
    return applyInboxRecord(board, record, config, now);
  } catch (error) {
    return { board, error: `合入时出错：${describeError(error)}` };
  }
}

/**
 * 删除已经处理过的记录文件。删除失败只记日志：文件还在，下一轮会重新读到。
 * 重复合入是安全的——发布时任务 id 重复会被整条拒绝，修改与取消重复执行结果不变——所以不值得为它中断这一轮。
 *
 * 调用时机：看板落盘之后。落盘之前删文件，扩展进程在这之间退出就会把这批任务丢掉（文件没了、看板也没有）。
 * @param {HostContext} ctx 宿主上下文
 * @param {string[]} files readInboxRecords 返回的文件名
 * @returns {Promise<void>}
 */
export async function removeProcessedFiles(ctx, files) {
  if (files.length === 0) return;
  try {
    await removeInboxFiles(ctx.extension.dataPath, files);
  } catch (error) {
    ctx.log.warn(
      `[task-board] 删除已处理的 inbox 文件失败，下一轮会重新读到它们：${describeError(error)}`,
    );
  }
}

/**
 * 看板上出现过的全部主任务：任务的发布者，加上写有 brief 的主任务（面板可以给还没有任务的主任务先写 brief）。
 * @param {Board} board 看板
 * @returns {Set<string>} 主任务会话 id
 */
function parentSessionIds(board) {
  const ids = new Set(board.tasks.map((task) => task.parentSessionId));
  for (const sessionId of Object.keys(board.briefs)) ids.add(sessionId);
  return ids;
}

/**
 * 这个主任务要不要读一次会话：看板上还没有它的信息，或者上次读不到、已经过了再探测的间隔。
 * 读到过的不再重读（标题变了也沿用），每轮给几十个主任务各读一次会话没有意义。
 * @param {Board} board 看板
 * @param {string} sessionId 主任务会话 id
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {boolean}
 */
function needsProbe(board, sessionId, now) {
  const info = parentInfoOf(board, sessionId);
  if (info === null) return true;
  return info.missing && now - info.updatedAt >= MISSING_PARENT_RECHECK_MS;
}

/**
 * 读一个主任务的会话，得到它的信息。读不到分两种（sessionApi 的 readSessionSnapshot）：
 * - 宿主说这个目标不在了（会话被删除或不再属于本机）：标成 missing，这是结论；
 * - 暂时读不到（宿主断开、授权被撤销、换代）：这一轮不补全它，原来的信息留着，下一轮再读。
 *   以前这两种都归成 missing，宿主抖一下就会让主任务被判「读不到」，它的任务随即被判失败。
 *
 * 返回 null 表示「这一轮不动这个主任务」。
 * @param {HostContext} ctx 宿主上下文
 * @param {string} sessionId 主任务会话 id
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<[string, ParentInfo] | null>} 主任务 id 与它的信息；这一轮读不到时为 null
 */
async function probeParent(ctx, sessionId, now) {
  /** @type {SessionSnapshot | null} */
  let snapshot = null;
  try {
    snapshot = await readSessionSnapshot(ctx, sessionId);
  } catch (error) {
    ctx.log.warn(
      `[task-board] 读取主任务 ${sessionId} 失败，这一轮不补全它：${describeError(error)}`,
    );
    return null;
  }
  if (snapshot === null) {
    return [
      sessionId,
      { title: "", sessionRef: null, missing: true, unreachable: false, updatedAt: now },
    ];
  }
  // 宿主给的标题按不可信处理：不是字符串就当没有标题。
  const title = typeof snapshot.title === "string" ? snapshot.title : "";
  return [
    sessionId,
    { title, sessionRef: snapshot.sessionRef, missing: false, unreachable: false, updatedAt: now },
  ];
}

/**
 * 为看板上出现、但还没有信息（或上次读不到）的主任务补全信息。各主任务之间互不依赖，所以并发读取；
 * 全部读完后再一次性写回 parents，完成的先后不影响结果。读不到的那几个这一轮不动，保留原来的信息。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 合入 inbox 之后的看板
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<Board>}
 */
async function completeParents(ctx, board, now) {
  const pending = [...parentSessionIds(board)].filter((sessionId) =>
    needsProbe(board, sessionId, now),
  );
  if (pending.length === 0) return board;
  const probed = await Promise.all(pending.map((sessionId) => probeParent(ctx, sessionId, now)));
  const entries = probed.filter((entry) => entry !== null);
  return { ...board, parents: { ...board.parents, ...Object.fromEntries(entries) } };
}

/**
 * 每轮扫描的第一步：合入 inbox、补全主任务信息。
 * 一条记录被拒绝时计入 failed，看板里能合入的部分照常保留（取消记录可能只取消了一部分，13.3）。
 *
 * 本函数不删 inbox 文件：删文件的时机在调用方（看板落盘之后），原因见 removeProcessedFiles 的说明。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 当前看板
 * @param {BoardConfig} config 当前配置（用它的分类表校验任务）
 * @param {number} now 当前时刻（毫秒时间戳）
 * @returns {Promise<{board: Board, applied: number, failed: number, files: string[]}>} 新看板、合入与被拒绝的记录数，以及已处理的文件名
 */
export async function ingestInbox(ctx, board, config, now) {
  const { records, files } = await readInboxRecords(ctx.extension.dataPath);
  let merged = board;
  let applied = 0;
  let failed = 0;
  for (const [index, record] of records.entries()) {
    const outcome = applyRecord(record, config, merged, now);
    merged = outcome.board;
    if (outcome.error === null) {
      applied += 1;
    } else {
      failed += 1;
      ctx.log.warn(`[task-board] inbox 记录 ${files[index]} 未能合入：${outcome.error}`);
    }
  }
  return { board: await completeParents(ctx, merged, now), applied, failed, files };
}
