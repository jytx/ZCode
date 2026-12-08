// 宿主会话能力的唯一封装：业务代码（flows/*、scheduler、tools）只调这里导出的函数，不直接碰 ctx.sessions.*。
//
// 宿主经 RPC 传回来的一切都按不可信数据处理（设计文档 13.2）：HostContext 里会话方法的返回值声明成 unknown，
// 由本文件判形后才变成业务代码能直接用的类型。判形不过时给出的是「明确的读不到 / 失败」，不是猜出来的值——
// 看板的每一次推进都建立在这些返回值上，宁可这一轮不动，也不能按坏数据把任务推到错误的状态。
//
// 本文件分四层，依赖是单向的（sessionApi → host/messages、host/codec → core，类型都在 host/shapes）：
// - host/shapes.mjs  宿主上下文各成员的形状（纯类型）。拆出去是因为它们加上六个函数超出了单文件 300 行的上限；
// - host/codec.mjs   回执的判形（纯函数，不调宿主、不写日志）。规则集中在一处才看得全；
// - host/messages.mjs 读会话正文（messages 视图）的翻页与「读不全」判定；
// - 本文件           构造入参、调用宿主、兜住异常、记日志，并在这里定义 HostContext（设计文档 13.4）。
//
// 几个取舍的依据：
// - 读状态用 readSession(view:"summary") 轮询，不用订阅或 waitSessions（设计文档第 4 节第 3 条）。
// - messages 视图只能从第一页向后翻（common.ts 的 paginationShape），取「最近几条」要翻到最后一页。
// - 带请求身份的写动作，端口 schema 里 requestId 必填；宿主的扩展进程在插件没传时会补一个（extension-host.md
//   §17.3）。需要幂等重试的写动作由调用方给 requestId（建子会话、汇报）；其余写动作由本文件生成。
//
// 读失败分两种，这是「在途任务不能因为一次读不到就判失败」的关键：
// - 目标确实不在了（会话被删除或不再属于本机）：宿主报 forbidden，这时读不到是结论，调用方据此推进任务；
// - 暂时读不到（宿主断开、授权被撤销、换代）：这些错误码不代表会话没了，本文件把它们原样抛出去，
//   调用方这一轮不动任务，下一轮再读。
//
// 设计依据见 discuss/task-board-plugin-design.md 第 3 节（事件顺序）、13.4（本文件的接口）。

import { randomUUID } from "node:crypto";
import {
  describeThrown,
  describeUnapplied,
  isUsableProjectRef,
  readCode,
  toCreateInput,
  toCreateResult,
  toSendResult,
  toSnapshot,
} from "./host/codec.mjs";
import { readRecentAssistantTexts } from "./host/messages.mjs";

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

// 宿主上下文各成员的形状：定义在 host/shapes.mjs，这里原样再导出，宿主的形状统一从本文件取。
/** @typedef {import("./host/shapes.mjs").Disposable} Disposable */
/** @typedef {import("./host/shapes.mjs").WorkspaceRef} WorkspaceRef */
/** @typedef {import("./host/shapes.mjs").ScopeInput} ScopeInput */
/** @typedef {import("./host/shapes.mjs").ResolvedScope} ResolvedScope */
/** @typedef {import("./host/shapes.mjs").SlotPatch} SlotPatch */
/** @typedef {import("./host/shapes.mjs").ViewInstance} ViewInstance */
/** @typedef {import("./host/shapes.mjs").ViewCall} ViewCall */
/** @typedef {import("./host/shapes.mjs").ViewTool} ViewTool */
/** @typedef {import("./host/shapes.mjs").ViewResource} ViewResource */
/** @typedef {import("./host/shapes.mjs").ViewDefinition} ViewDefinition */
/** @typedef {import("./host/shapes.mjs").ViewServerFactory} ViewServerFactory */
/** @typedef {import("./host/shapes.mjs").ExtensionEnv} ExtensionEnv */
/** @typedef {import("./host/shapes.mjs").ExtensionGrant} ExtensionGrant */
/** @typedef {import("./host/shapes.mjs").NotificationsShowInput} NotificationsShowInput */
/** @typedef {import("./host/shapes.mjs").NotificationSkipReason} NotificationSkipReason */
/** @typedef {import("./host/shapes.mjs").NotificationsShowResult} NotificationsShowResult */
/** @typedef {import("./host/shapes.mjs").WorkbenchSession} WorkbenchSession */
/** @typedef {import("./host/shapes.mjs").HostProjectRef} HostProjectRef */
/** @typedef {import("./host/shapes.mjs").HostContext} HostContext */
/** @typedef {import("./host/shapes.mjs").Delivery} Delivery */

// 函数的入参与返回类型：定义在 host/codec.mjs（与判形规则放在一起），这里原样再导出。
/** @typedef {import("./host/codec.mjs").SessionStatus} SessionStatus */
/** @typedef {import("./host/codec.mjs").SessionSnapshot} SessionSnapshot */
/** @typedef {import("./host/codec.mjs").CreateChildSessionInput} CreateChildSessionInput */
/** @typedef {import("./host/codec.mjs").CreateChildSessionResult} CreateChildSessionResult */
/** @typedef {import("./host/codec.mjs").SendResult} SendResult */

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/**
 * 宿主明确拒绝的错误码：这些错误说明请求没有走到「建出会话」那一步，重试要换一个 requestId。
 * 其余错误码（unknown / unavailable / cancelled / host-unavailable / internal）都可能发生在请求已经发出之后，
 * 一律按「结果不明」处理：重试用同一个 requestId，宿主才会把上一次的会话找回来。
 */
const REJECTION_CODES = new Set([
  "forbidden",
  "not-declared",
  "not-granted",
  "invalid-input",
  "invalid_input",
  "conflict",
]);

/**
 * 宿主报「这个目标不在了」的错误码：会话被删除或不再属于本机。
 * 宿主解析会话引用失败时报 forbidden（app-control 的 taskFromSnapshot：「Product session is not in the
 * authorized source」）；其余错误码都只是「这一轮读不到」，不代表会话没了。
 */
const GONE_CODES = new Set(["forbidden"]);

/**
 * 给不需要幂等重试的写动作（改名、归档）生成请求身份。
 * 宿主的扩展进程在插件没传 requestId 时也会补一个 randomUUID（extension-host.md §17.3）；这里自己生成，
 * 是为了让发出去的入参本身就是一份合法的端口入参——测试据此把它原样交给宿主 schema 校验。
 * @returns {string}
 */
function newRequestId() {
  return randomUUID();
}

// ---------------------------------------------------------------------------
// 读
// ---------------------------------------------------------------------------

/**
 * 读一个会话的运行状态、标题与会话引用（设计文档第 2 节「扫描任务状态」）。
 *
 * 三种结果：
 * - 返回快照：读到了；
 * - 返回 null：宿主说这个目标不在了（会话被删除或不再属于本机）——这是结论，调用方据此推进任务；
 * - 抛错：这一轮读不到（宿主断开、授权被撤销、换代，或回执的形状判形不过），调用方这一轮不动任务，下一轮再读。
 *
 * 两种「读不到」必须分开。以前这里把异常一律吞成 null，调用方据此把在途任务判成终态失败：
 * 一次宿主抖动就毁掉一条正在执行的任务，而且子会话的结果再也收不回来。
 * 回执形状不对（视图不对、标题不是字符串、引用指向别的会话）同样不是「会话不在了」的结论，
 * 也不能当成结论——它只说明这一轮的回复没法用。
 * @param {HostContext} ctx
 * @param {string} sessionId
 * @returns {Promise<SessionSnapshot | null>}
 */
export async function readSessionSnapshot(ctx, sessionId) {
  /** @type {unknown} */
  let result;
  try {
    result = await ctx.sessions.readSession({ sessionId, view: "summary" });
  } catch (error) {
    if (GONE_CODES.has(readCode(error))) return null;
    throw error;
  }
  const snapshot = toSnapshot(result, sessionId);
  if (snapshot === null) {
    // 回执的形状判形不过：这不是「会话不在了」，这一轮不能据此推进任务。
    throw new Error(`读会话 ${sessionId} 的回执形状不对，按这一轮读不到处理`);
  }
  return snapshot;
}

// 读会话正文这一半在 host/messages.mjs，这里原样再导出：业务代码仍只从本文件取宿主能力。
export { readRecentAssistantTexts };

// ---------------------------------------------------------------------------
// 写
// ---------------------------------------------------------------------------

/**
 * 在指定项目下新建一个子会话，并让它开始执行 prompt（设计文档第 2 节「自动认领」）。
 * 不抛错：失败以 ok:false 返回，reason 是给用户看的一句话。
 * uncertain 说明这次的结果是否确定（见 CreateChildSessionResult）：调用方据此决定重试用不用同一个 requestId。
 * @param {HostContext} ctx
 * @param {CreateChildSessionInput} input
 * @returns {Promise<CreateChildSessionResult>}
 */
export async function createChildSession(ctx, input) {
  if (!isUsableProjectRef(input.projectRef)) {
    return { ok: false, reason: "主任务所在项目的引用不合法，无法新建子会话", uncertain: false };
  }
  try {
    const result = await ctx.sessions.createSession(toCreateInput(input));
    return toCreateResult(result);
  } catch (error) {
    return {
      ok: false,
      reason: describeThrown(error),
      uncertain: !REJECTION_CODES.has(readCode(error)),
    };
  }
}

/**
 * 给一个会话发一条消息（认领回执与完成汇报）。
 * 不抛错：admission 为 accepted 才算成功并带回投递方式；其余情况以 ok:false 返回，code 的来源见 SendResult。
 *
 * requestId 是幂等键：同一条汇报重发时传同一个值，宿主才不会把主任务唤醒两次
 * （extension-host.md §17.3：插件要靠幂等重试就自己传 requestId，重试时传同一个）。
 * @param {HostContext} ctx
 * @param {string} sessionId 目标会话（主任务）
 * @param {string} prompt 消息正文
 * @param {string} requestId 幂等键
 * @returns {Promise<SendResult>}
 */
export async function sendToSession(ctx, sessionId, prompt, requestId) {
  try {
    const result = await ctx.sessions.sendToSession({ sessionId, prompt, requestId });
    return toSendResult(result);
  } catch (error) {
    return { ok: false, code: readCode(error) };
  }
}

/**
 * 改名一个会话（认领成功后把子会话改成「T-3 标题」）。尽力而为：失败只记 warn，不影响认领结果，也不抛。
 * @param {HostContext} ctx
 * @param {string} sessionId
 * @param {string} title 新标题
 * @returns {Promise<void>}
 */
export function renameSession(ctx, sessionId, title) {
  return runBestEffort(ctx, `给会话 ${sessionId} 改名`, () =>
    ctx.sessions.renameSession({ sessionId, title, requestId: newRequestId() }),
  );
}

/**
 * 归档一个会话（扩写会话用完后收起，不让它留在左侧栏）。尽力而为：失败只记 warn，不抛。
 * @param {HostContext} ctx
 * @param {string} sessionId
 * @returns {Promise<void>}
 */
export function archiveSession(ctx, sessionId) {
  return runBestEffort(ctx, `归档会话 ${sessionId}`, () =>
    ctx.sessions.setSessionArchived({ sessionId, archived: true, requestId: newRequestId() }),
  );
}

/**
 * 执行一个「尽力而为」的变更：抛错，或宿主正常回执但没有生效（status 不是 applied），都只记一条 warn。
 * 调用方传入要调的宿主方法，这里不按动作种类分支。
 * @param {HostContext} ctx
 * @param {string} label 日志里说明是哪个动作、哪个会话
 * @param {() => Promise<unknown>} call 实际的宿主调用
 * @returns {Promise<void>}
 */
async function runBestEffort(ctx, label, call) {
  try {
    const problem = describeUnapplied(await call());
    if (problem !== null) ctx.log.warn(`${label} 没有生效：${problem}`);
  } catch (error) {
    ctx.log.warn(`${label} 失败：${describeThrown(error)}`);
  }
}
