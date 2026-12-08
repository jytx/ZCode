// MCP 工具的入口：数据目录的读取、按工具名分派、把结果包装成 MCP 的 tools/call 结果。
//
// 工具的实现按读写分在两个文件：toolReads.mjs（list_tasks、get_task_reports，只读看板）与
// toolWrites.mjs（publish_tasks、update_task、cancel_tasks，校验后写 inbox）。它们只产出「载荷或中文错误」
// （ArgsResult），不关心结果怎么传输；MCP 结果的形状只在本文件定义一处，改传输形状不用动各个工具。
//
// 边界（设计文档第 3 节、第 4 节第 2 条）：看板只有扩展进程一个写者，本入口分派的写类工具只往 inbox 投递请求，
// 没有任何一条路径写 board.json。
//
// 本文件不碰 stdin / stdout：tools/call 的参数由 index.mjs 判形后传入，环境变量 ZCODE_PLUGIN_DATA 的原值也由它传入。

import { isAbsolute } from "node:path";
import { listTasks, taskReports } from "./toolReads.mjs";
import { cancelTasks, publishTasks, updateTask } from "./toolWrites.mjs";

/**
 * 本文件里对 ArgsResult 的称呼；类型本体定义在 toolArgs.mjs。
 * @template T
 * @typedef {import("./toolArgs.mjs").ArgsResult<T>} ArgsResult
 */

/**
 * 一次 tools/call。index.mjs 已确认 name 是已声明的工具、arguments 是对象；_meta 原样带过来，由各工具自己判形。
 * @typedef {object} ToolCall
 * @property {string} name 工具名
 * @property {Record<string, unknown>} arguments 入参；没给时是空对象
 * @property {unknown} meta tools/call 的 _meta 原值
 */

/**
 * MCP 的 tools/call 结果。成功与失败都只有一个 text 块：成功的 text 是 JSON，失败的 text 是给模型看的中文说明。
 * 宿主把 content 原样交给模型，并按 isError 区分成败。
 * @typedef {object} ToolResult
 * @property {boolean} [isError] 仅失败时为 true
 * @property {{type: "text", text: string}[]} content
 */

const NO_DATA_PATH =
  "未设置环境变量 ZCODE_PLUGIN_DATA（插件数据目录），看板工具无法读写数据。" +
  "它由 ZCode 启动插件 MCP server 时注入，本工具不能脱离 ZCode 单独运行。";

/**
 * 从环境变量 ZCODE_PLUGIN_DATA 读插件数据目录（设计文档第 2 节：它与扩展的 ctx.extension.dataPath 是同一个目录）。
 * 必须是非空的绝对路径：相对路径会相对进程的工作目录解析，而工作目录由启动方决定，读写会落到不可预期的位置。
 * @param {unknown} raw 环境变量的原值
 * @returns {string | null} 取不到或不合法时为 null
 */
export function readDataPath(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  return text !== "" && isAbsolute(text) ? text : null;
}

/**
 * 执行一次工具调用。本函数自己不抛错：数据目录缺失、入参不合法、读写失败都以 isError 的结果返回，
 * 让模型立刻看到原因。
 * @param {ToolCall} call 工具名、入参与 _meta
 * @param {unknown} rawDataPath 环境变量 ZCODE_PLUGIN_DATA 的原值
 * @returns {Promise<ToolResult>}
 */
export async function callTool(call, rawDataPath) {
  const dataPath = readDataPath(rawDataPath);
  if (dataPath === null) return failure(NO_DATA_PATH);
  try {
    const outcome = await runTool(call, dataPath);
    return outcome.ok ? success(outcome.value) : failure(outcome.error);
  } catch (error) {
    // 读配置、读看板、写 inbox 时的 IO 错误（权限、磁盘满等）。原因原样带给模型，它才能判断是该重试还是该找用户。
    return failure(`读写看板数据失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * 执行一个工具，产出「载荷或中文错误」。
 * @param {ToolCall} call
 * @param {string} dataPath 插件数据目录（已判形）
 * @returns {Promise<ArgsResult<unknown>>}
 */
async function runTool(call, dataPath) {
  switch (call.name) {
    case "publish_tasks":
      return publishTasks(call.arguments, call.meta, dataPath);
    case "list_tasks":
      return listTasks(call.arguments, dataPath);
    case "get_task_reports":
      return taskReports(call.arguments, dataPath);
    case "update_task":
      return updateTask(call.arguments, call.meta, dataPath);
    case "cancel_tasks":
      return cancelTasks(call.arguments, call.meta, dataPath);
    default:
      // index.mjs 已经按工具清单拦过未知的工具名；这里只是让分派对任何输入都有返回。
      return { ok: false, error: `未知的工具：${call.name}` };
  }
}

/**
 * 构造成功的工具结果：载荷序列化成一段 JSON 文本。
 * 只给 content，不给 structuredContent：参照实现（zcode-server-deploy）只给 content，已在本机客户端验证可用；
 * 宿主会把 structuredContent 另外转成文本，两份都给时模型看到什么没有验证过，不冒险让同一段内容进两次上下文。
 * @param {unknown} payload 返回载荷
 * @returns {ToolResult}
 */
function success(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/**
 * 构造失败的工具结果：isError 为 true，正文是给模型看的中文说明。
 * 用工具结果而不是 JSON-RPC 错误：MCP 规定工具执行中的问题这样报告，宿主会把正文原样交给模型。
 * @param {string} message
 * @returns {ToolResult}
 */
function failure(message) {
  return { isError: true, content: [{ type: "text", text: message }] };
}
