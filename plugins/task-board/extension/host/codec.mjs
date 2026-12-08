// 宿主回执的判形：把 sessionApi.mjs 收到的 unknown 变成业务代码能直接用的类型。全部是纯函数。
//
// 为什么单独成文件：判形是「拿到一份不可信的数据，读出其中可信的部分」，不调宿主、不写日志、不生成随机数，
// 规则集中在一处才看得全；sessionApi.mjs 则只负责构造入参、调用、兜住异常。混在一起时两件事都会被对方的细节淹没，
// 文件也超出了单文件 300 行的上限。
//
// 规则（设计文档 13.2：宿主返回的一切按不可信数据处理，先判形再用）：
// - 整体形状不对就是失败，不猜：视图不对、该是对象的地方不是对象，一律返回 null 或 ok:false。
// - 个别坏掉的元素只丢那一个：一页消息里坏掉的一条不影响其余消息。
// - 该有的字段缺失时才回默认值，例如宿主给了不认识的状态，归为 unknown。
// 业务代码不直接用这里：经 sessionApi.mjs 的函数间接使用。

import {
  describeValue,
  isRecord,
  normalizeHostSessionRef,
  readChoice,
  readString,
} from "../../core/normalize.mjs";
import { DELIVERIES } from "./shapes.mjs";

/** @typedef {import("../../core/types.mjs").HostSessionRef} HostSessionRef */
/** @typedef {import("./shapes.mjs").HostProjectRef} HostProjectRef */
/** @typedef {import("./shapes.mjs").Delivery} Delivery */

// ---------------------------------------------------------------------------
// 判形的结果类型
// ---------------------------------------------------------------------------

/**
 * 子会话的运行状态：宿主给的 idle / running / needs_attention（results.ts 的 sessionSummarySchema），
 * 加上归并出的 unknown（宿主自己给了 unknown，或给了不认识的值）。
 * @typedef {"idle" | "running" | "needs_attention" | "unknown"} SessionStatus
 */

/**
 * 一次读到的会话快照。
 * @typedef {object} SessionSnapshot
 * @property {SessionStatus} status
 * @property {string} title
 * @property {HostSessionRef} sessionRef 会话引用（含项目归属）；建子会话时从这里取 project
 */

/**
 * 一页消息正文：本页的助手回复（按时间先后）与下一页的游标。
 * @typedef {object} MessagesPage
 * @property {string[]} texts
 * @property {string | null} nextCursor 已经是最后一页时为 null
 */

/**
 * 新建子会话的入参。
 * @typedef {object} CreateChildSessionInput
 * @property {HostProjectRef} projectRef 子会话所在项目（主任务所在项目）
 * @property {string} prompt
 * @property {string} requestId 幂等键：同一次认领重试时传同一个值，宿主不会重复建会话
 */

/**
 * 新建子会话的结果；reason 是给用户看的一句话。
 *
 * uncertain 说的是「结果是否确定」，两种结局要分开：
 * - ok 为 true：会话已经建出来（sessionId 就是它的 id）。uncertain 为 true 表示宿主没拿到首条输入的回执，
 *   但回执里带着这个会话——会话确实存在。这时绝不能再建一次，否则同一个任务会有两个子会话。
 * - ok 为 false：没建出来。uncertain 为 true 表示「结果不明」（宿主断开、换代、创建回执丢了），
 *   下一次重试必须用同一个 requestId，宿主才会把上一次建出来的会话找回来；
 *   uncertain 为 false 表示宿主明确拒绝了（forbidden / not-granted 等），下一次重试是一个新请求。
 * @typedef {{ok: true, sessionId: string, uncertain: boolean}
 *   | {ok: false, reason: string, uncertain: boolean}} CreateChildSessionResult
 */

/**
 * 宿主 createSession 的入参：端口 schema 的字段（project 必填、requestId 必填）。
 * @typedef {object} HostCreateSessionInput
 * @property {HostProjectRef} project
 * @property {string} prompt
 * @property {string} requestId
 */

/**
 * 发消息的结果。失败时 code 的来源有三处：宿主抛错时是宿主错误码（读不到时记 unknown）；
 * 宿主没有接受这条输入时是 admission 的值（rejected / unknown）；回执形状不对时是 unknown。
 * @typedef {{ok: true, delivery: Delivery} | {ok: false, code: string}} SendResult
 */

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** 宿主会话状态里本扩展认识的三个值。 */
const KNOWN_STATUSES = /** @type {readonly Exclude<SessionStatus, "unknown">[]} */ ([
  "idle",
  "running",
  "needs_attention",
]);

// ---------------------------------------------------------------------------
// 错误与基础判形
// ---------------------------------------------------------------------------

/**
 * 读一个抛出的值上的 code：宿主错误跨 RPC 后类实例会丢失，只剩 name 与 code，所以按 code 判断
 * （extension-host.md §7.1）。不是字符串或是空串时记 unknown。
 * @param {unknown} error
 * @returns {string}
 */
export function readCode(error) {
  const code = isRecord(error) ? readString(error.code) : null;
  return code !== null && code !== "" ? code : "unknown";
}

/**
 * 把一次抛错写成一句话：「宿主拒绝:」加 code 与 message（设计文档 13.4 对 createChildSession 的要求）。
 * 抛出的不是 Error（例如一段被 reject 的文字）时直接取它的字符串形式；没有 message 时只写 code。
 * @param {unknown} error
 * @returns {string}
 */
export function describeThrown(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? `宿主拒绝:${readCode(error)}` : `宿主拒绝:${readCode(error)} ${message}`;
}

/**
 * 从会话引用形状的对象里读会话 id；不是对象，或 id 不是非空字符串时为 null。
 * @param {unknown} ref
 * @returns {string | null}
 */
export function readSessionIdOf(ref) {
  if (!isRecord(ref)) return null;
  const sessionId = readString(ref.sessionId);
  return sessionId !== null && sessionId !== "" ? sessionId : null;
}

/**
 * 项目引用是否可以传回宿主：kind 是 app 且 projectId 是非空字符串。
 * 它来自看板文件（读盘时已归一化），这里再判一次，是为了在调宿主之前就给出看得懂的原因，
 * 而不是让宿主用一段 schema 错误文字来拒绝。
 * @param {HostProjectRef} projectRef
 * @returns {boolean}
 */
export function isUsableProjectRef(projectRef) {
  if (!isRecord(projectRef) || projectRef.kind !== "app") return false;
  const projectId = readString(projectRef.projectId);
  return projectId !== null && projectId !== "";
}

// ---------------------------------------------------------------------------
// 读：summary 与 messages 两种视图的回执
// ---------------------------------------------------------------------------

/**
 * 把 summary 视图的回执判形成快照。视图不对、摘要不是对象、标题不是字符串、会话引用不合法，
 * 或者引用指向的不是本次要读的会话，都算判形失败（null）。
 *
 * 为什么要核对会话 id：这份引用随后会被写进看板，并用来决定子会话建在哪个项目下。
 * 宿主按原身份精确查找，返回别的会话的引用只会是数据错乱，那时宁可不推进。
 *
 * @param {unknown} result readSession(view:"summary") 的返回
 * @param {string} sessionId 本次要读的会话
 * @returns {SessionSnapshot | null}
 */
export function toSnapshot(result, sessionId) {
  if (!isRecord(result) || result.view !== "summary") return null;
  const summary = result.summary;
  if (!isRecord(summary)) return null;
  const title = readString(summary.title);
  const sessionRef = normalizeHostSessionRef(summary.session);
  if (title === null || sessionRef === null || sessionRef.sessionId !== sessionId) return null;
  return { status: readChoice(summary.status, KNOWN_STATUSES) ?? "unknown", title, sessionRef };
}

/**
 * 判形一页消息正文。视图不对、messages 不是数组、nextCursor 有值但不是非空字符串，都算形状不对（null）。
 * 单条消息坏掉只跳过那一条，不让一条坏数据毁掉整页；其余消息是不是最近的、顺序如何，都不受影响。
 *
 * 只留 role 为 assistant 且 text 非空的消息，保持原有顺序。空串与纯空白都不算回复：
 * 一条只有空白的助手消息不能证明「产生了助手回复」（设计文档第 4 节第 4 条的完成判定）。
 *
 * @param {unknown} result readSession(view:"messages") 的返回
 * @returns {MessagesPage | null}
 */
export function readMessagesPage(result) {
  if (!isRecord(result) || result.view !== "messages" || !Array.isArray(result.messages))
    return null;
  /** @type {string[]} */
  const texts = [];
  for (const message of /** @type {unknown[]} */ (result.messages)) {
    if (!isRecord(message) || message.role !== "assistant") continue;
    const text = readString(message.text);
    if (text !== null && text.trim() !== "") texts.push(text);
  }
  // 没有 nextCursor 就是最后一页；有却不是非空字符串，说明回执坏了，交给调用方按没读全处理。
  if (!("nextCursor" in result) || result.nextCursor === undefined)
    return { texts, nextCursor: null };
  const nextCursor = readString(result.nextCursor);
  return nextCursor !== null && nextCursor !== "" ? { texts, nextCursor } : null;
}

// ---------------------------------------------------------------------------
// 写：入参的构造与回执的判形
// ---------------------------------------------------------------------------

/**
 * 造宿主 createSession 的入参：严格只有 project、prompt、requestId 三个字段
 * （端口 schema 是严格对象，多一个字段都会被拒）。project 只带本扩展认识的字段：
 * projectRef 来自看板，不让里面可能多出来的字段传到宿主。
 *
 * 为什么不带 mode：宿主只允许给「插件自己项目里」的会话指定权限模式
 * （capabilityGateway.ts 的 sessions.createSession：带 mode 且项目不在插件项目里就报 forbidden）。
 * 本插件的子会话建在主任务所在的用户项目下，带 mode 每次都会被拒，认领根本走不通。
 * 宿主缺省用 build 模式（改文件前先问用户），子会话因此不会被静默地放到完全访问。
 * @param {CreateChildSessionInput} input
 * @returns {HostCreateSessionInput}
 */
export function toCreateInput(input) {
  const sourceServerId = readString(input.projectRef.sourceServerId);
  return {
    project: {
      kind: "app",
      projectId: input.projectRef.projectId,
      ...(sourceServerId !== null && sourceServerId !== "" ? { sourceServerId } : {}),
    },
    prompt: input.prompt,
    requestId: input.requestId,
  };
}

/**
 * 把建会话的回执判形成结果。
 *
 * 三种 creation 的含义（execution.ts）：
 * - created：宿主明确说建成了，回执里带会话；
 * - unknown：宿主没拿到 ACK，但回执里有会话——会话已经建出来了（这时绝不能再建一次）；
 * - rejected：宿主明确拒绝，没有建出会话。
 *
 * 只有 rejected 是「确定没建出来」；其余（含回执形状不对）都按结果不明处理：重试时用同一个 requestId，
 * 宿主会把上一次的会话找回来，不会多出一个子会话。
 * @param {unknown} result createSession 的返回
 * @returns {CreateChildSessionResult}
 */
export function toCreateResult(result) {
  if (isRecord(result)) {
    const creation = readString(result.creation);
    const sessionId = readSessionIdOf(result.session);
    if (creation === "created" && sessionId !== null)
      return { ok: true, sessionId, uncertain: false };
    if (creation === "unknown" && sessionId !== null)
      return { ok: true, sessionId, uncertain: true };
    const uncertain = creation !== "rejected";
    const reason = readString(result.reason);
    if (reason !== null && reason !== "") return { ok: false, reason, uncertain };
    return {
      ok: false,
      reason: `宿主没有返回可用的子会话（creation=${describeValue(result.creation)}）`,
      uncertain,
    };
  }
  return { ok: false, reason: "宿主的回执不是一个对象", uncertain: true };
}

/**
 * 改名、归档这类变更的回执（common.ts 的 mutationResultSchema）有没有生效。
 * 已生效返回 null；没有生效返回一句原因，供调用方写日志。
 * @param {unknown} result renameSession / setSessionArchived 的返回
 * @returns {string | null}
 */
export function describeUnapplied(result) {
  if (!isRecord(result)) return "回执不是一个对象";
  const status = readString(result.status);
  if (status === "applied") return null;
  const reason = readString(result.reason);
  const detail = status === null ? "回执里没有 status" : `status=${describeValue(status)}`;
  return `${detail}${reason === null || reason === "" ? "" : `（${reason}）`}`;
}

/**
 * 判形发消息的回执。accepted 才算成功；delivery 也必须认识的值，否则与「没接受」同样按 unknown 处理——
 * 调用方据 delivery 判断消息是立即开跑还是排队，猜错比不猜更糟。
 * @param {unknown} result sendToSession 的返回
 * @returns {SendResult}
 */
export function toSendResult(result) {
  if (!isRecord(result)) return { ok: false, code: "unknown" };
  const admission = readString(result.admission);
  if (admission !== "accepted") {
    return { ok: false, code: admission !== null && admission !== "" ? admission : "unknown" };
  }
  const delivery = readChoice(result.delivery, DELIVERIES);
  return delivery === null ? { ok: false, code: "unknown" } : { ok: true, delivery };
}
