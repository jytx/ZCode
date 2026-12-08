// MCP 工具共用的判形读取器：把不可信的未知形状变成类型完整的数据或一句中文说明。
//
// 两类来源都按不可信处理：模型给的 arguments（可能缺字段、类型不对、多带字段），宿主给的 _meta（主任务归属从这里取）。
// 这里只做「不依赖看板数据」的判形：形状、枚举、id 格式、主任务归属。没有任何 IO，也不读分类表——
// 需要分类表的校验（分类是否存在）在 toolWrites.mjs，读分类表是 IO，不放在纯判形的文件里。
//
// 约定与 core 一致：不合法不是抛错，而是返回带中文说明的失败结果（ArgsResult）；说明里写清是哪个工具、哪个参数、
// 收到了什么，模型据此一次改对。各个工具自己的入参读取（readListArgs 等）放在工具文件里，这里只放被复用的部分。
//
// 设计依据见 discuss/task-board-plugin-design.md 13.6（MCP 工具的入参与主任务归属规则）。

import { TASK_ID_PATTERN } from "../core/model.mjs";
import { describeValue, isRecord } from "../core/normalize.mjs";

/**
 * 一次读取或校验的结果：成功带值，失败带给模型看的中文说明。
 * 整个 server 共用这一种形状（工具实现也用它返回「载荷或错误」），所以定义在这个最底层的文件里。
 * @template T
 * @typedef {{ok: true, value: T} | {ok: false, error: string}} ArgsResult
 */

/** 任务 id 的样例，用在给模型的错误说明里。 */
const TASK_ID_EXAMPLE = "T-1a2b3c4";

/** 无法识别主任务时的说明。 */
const NO_SESSION =
  "无法识别发起调用的会话，请求已拒绝：tools/call 的 _meta 里没有 session_id" +
  "（命名空间 com.zcode/request-context 下也没有）。任务归属哪个主任务由宿主在调用时自动带上，不能用参数指定；" +
  "请在 ZCode 的会话里调用。";

/**
 * 执行一个会抛错的 core 校验，把结果收成「成功带值 / 失败带说明」。
 * core/apply/validate.mjs 里有一个同构的 attempt，但契约 13.3 没有把它列进 core/apply.mjs 的转出，
 * 而别的模块不应直接导入 apply/ 下的文件，所以这里保留一份几行的实现。
 * @template T
 * @param {() => T} validate
 * @returns {ArgsResult<T>}
 */
export function attempt(validate) {
  try {
    return { ok: true, value: validate() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 从 tools/call 的 _meta 里取发起调用的会话 id，也就是任务归属的主任务（设计文档 13.6）。
 * 宿主把它写了两份：扁平的 session_id，以及命名空间 com.zcode/request-context 下的 session_id；先读扁平的。
 * 只要求是非空白字符串，不做 trim：会话身份原样记录，改写它可能把任务记到另一个会话名下。
 * @param {unknown} meta tools/call 的 params._meta 原值
 * @returns {string | null} 取不到时为 null
 */
export function readSessionId(meta) {
  if (!isRecord(meta)) return null;
  const flat = nonBlankString(meta.session_id);
  if (flat !== null) return flat;
  const context = meta["com.zcode/request-context"];
  return isRecord(context) ? nonBlankString(context.session_id) : null;
}

/**
 * 写类工具的共同前提：从 _meta 取发起调用的主任务。取不到就拒绝——inbox 记录的 fromSessionId 是必填的，
 * 没有它，任务不知道归属哪个会话，扩展也无从汇报。
 * @param {unknown} meta tools/call 的 params._meta 原值
 * @returns {ArgsResult<string>}
 */
export function requireSessionId(meta) {
  const sessionId = readSessionId(meta);
  return sessionId === null ? { ok: false, error: NO_SESSION } : { ok: true, value: sessionId };
}

/**
 * 工具入参的整体判形：必须是对象，且不含已知参数之外的键。
 * 不认识的键直接拒绝而不是忽略：模型多传一个以为有效的参数（比如想指定任务归属的会话）时，悄悄忽略比报错更糟。
 * @param {string} toolName 工具名，用在错误说明里
 * @param {unknown} raw arguments 原值
 * @param {readonly string[]} knownKeys 该工具接受的参数名
 * @returns {ArgsResult<Record<string, unknown>>}
 */
export function asToolArgs(toolName, raw, knownKeys) {
  if (!isRecord(raw)) {
    return { ok: false, error: `${toolName}：入参必须是对象，收到的是 ${describeValue(raw)}` };
  }
  for (const key of Object.keys(raw)) {
    if (!knownKeys.includes(key)) {
      return {
        ok: false,
        error: `${toolName}：不认识的参数 ${JSON.stringify(key)}；可用的参数：${knownKeys.join("、")}`,
      };
    }
  }
  return { ok: true, value: raw };
}

/**
 * 给读取失败的说明加上工具名前缀，成功的结果原样通过。
 * @template T
 * @param {string} toolName
 * @param {ArgsResult<T>} result
 * @returns {ArgsResult<T>}
 */
export function labelled(toolName, result) {
  return result.ok ? result : { ok: false, error: `${toolName}：${result.error}` };
}

/**
 * 读一个任务 id：去掉首尾空白后必须符合任务 id 的格式。
 * @param {unknown} value
 * @returns {string | null}
 */
export function readTaskId(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return TASK_ID_PATTERN.test(text) ? text : null;
}

/**
 * 读一个可选的字符串数组：没给（缺失或 null）就是 null。空数组算错误：它与「不过滤」只该有一种含义，不留歧义。
 * @param {unknown} value
 * @param {string} key 参数名，用在错误说明里
 * @returns {ArgsResult<string[] | null>}
 */
export function readTextList(value, key) {
  if (value === undefined || value === null) return { ok: true, value: null };
  const items = Array.isArray(value) ? /** @type {unknown[]} */ (value) : null;
  if (items === null || items.length === 0 || !items.every((item) => typeof item === "string")) {
    return { ok: false, error: `${key} 必须是非空的字符串数组，收到的是 ${describeValue(value)}` };
  }
  return { ok: true, value: /** @type {string[]} */ (items) };
}

/**
 * 读一个可选的枚举数组。枚举是封闭集合（任务状态只有七种），写错一个词会过滤出空列表，
 * 模型可能误以为没有任务，所以逐项校验，并把不认识的取值与合法取值都列出来。
 * @param {unknown} value
 * @param {string} key 参数名
 * @param {readonly string[]} choices 合法取值
 * @param {string} label 取值的中文名，用在错误说明里
 * @returns {ArgsResult<string[] | null>}
 */
export function readChoiceList(value, key, choices, label) {
  const list = readTextList(value, key);
  if (!list.ok || list.value === null) return list;
  const unknown = list.value.filter((item) => !choices.includes(item));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `${key} 里只能是${label} ${choices.join("、")} 之一，不认识的有：${describeList(unknown)}`,
    };
  }
  return list;
}

/**
 * 读一个可选的任务 id 数组：给了就必须非空，且每项是格式正确的任务 id。
 * @param {unknown} value
 * @returns {ArgsResult<string[] | null>}
 */
export function readTaskIdList(value) {
  const list = readTextList(value, "taskIds");
  if (!list.ok || list.value === null) return list;
  /** @type {(string | null)[]} */
  const ids = list.value.map(readTaskId);
  if (ids.includes(null)) {
    const invalid = list.value.filter((item) => readTaskId(item) === null);
    return {
      ok: false,
      error: `taskIds 里只能放任务 id（形如 ${TASK_ID_EXAMPLE}），不合法的有：${describeList(invalid)}`,
    };
  }
  return { ok: true, value: /** @type {string[]} */ (ids) };
}

/**
 * 读一个非空白的字符串；不是字符串或是空白时为 null。
 * @param {unknown} value
 * @returns {string | null}
 */
function nonBlankString(value) {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * 把几个短字符串列成带引号、顿号分隔的一项，用在错误说明里。
 * @param {readonly string[]} items
 * @returns {string}
 */
function describeList(items) {
  return items.map((item) => JSON.stringify(item)).join("、");
}
