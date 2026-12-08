// task-board 插件的 MCP server（stdio JSON-RPC，零第三方依赖）：协议骨架与分发。
//
// 职责只有三件事：按行读 stdin 上的 JSON-RPC 消息、把请求分发给工具实现、把响应写回 stdout。
// 工具的名称、描述与入参形状在 toolDefs.mjs；校验与看板读写在 tools.mjs。这里不含任何业务规则：
// 连「数据目录有没有设置」都只负责把环境变量的原值传给 tools.mjs 判断。
//
// 通信约定（与 MCP stdio transport 一致）：
// - stdin / stdout 每行一条 JSON-RPC 2.0 消息（UTF-8，换行分隔）；
// - stdout 只输出协议消息，绝不混入日志（调试信息只写 stderr）；
// - 支持 initialize / tools/list / tools/call / ping；其余带 id 的方法回 -32601；
// - 没有 id 的消息是通知（如 notifications/initialized），不回响应。
//
// 错误的分工（MCP 规范）：协议层面的问题（解析不了、方法不存在、未知的工具）用 JSON-RPC 错误；
// 工具执行中的问题（入参不合法、读写失败）由 tools.mjs 以 isError 的工具结果返回，正文原样交给模型。
//
// 设计依据见 discuss/task-board-plugin-design.md 第 2 节（插件自带 MCP server）、13.6（MCP 工具）、13.7（清单）。

import { createInterface } from "node:readline";
import { describeValue, isRecord } from "../core/normalize.mjs";
import { TOOL_DEFS } from "./toolDefs.mjs";
import { callTool } from "./tools.mjs";

/** @typedef {import("./tools.mjs").ToolCall} ToolCall */

/** 本 server 支持的最新协议版本；下面的支持列表以它打头。 */
const LATEST_PROTOCOL_VERSION = "2025-11-25";

/**
 * 本 server 实现的协议版本。按 MCP 规范：请求的版本在列表里就原样回显，否则回支持的最新版本。
 * 不无条件回显：那等于声称支持一个没按它的规范实现过的版本。客户端会校验返回值在它自己的支持列表里，
 * 回一个较旧但它在列表里的版本，它同样接受。
 */
const SUPPORTED_PROTOCOL_VERSIONS = [LATEST_PROTOCOL_VERSION, "2025-06-18", "2025-03-26"];

/** 与 package.json 保持一致，便于宿主侧诊断。 */
const SERVER_INFO = { name: "task-board", version: "0.1.0" };

/** JSON-RPC 2.0 的标准错误码。 */
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** 已声明的工具名。tools/list 列出的就是能调用的，两处取同一份清单。 */
const TOOL_NAMES = new Set(TOOL_DEFS.map((tool) => tool.name));

/** @typedef {number | string | null} RequestId */

/**
 * 值是不是合法的 JSON-RPC 请求 id。规范只允许字符串、数字或 null（null 不建议用，但合法）。
 * @param {unknown} value
 * @returns {value is RequestId}
 */
function isRequestId(value) {
  return typeof value === "string" || typeof value === "number" || value === null;
}

/**
 * 向 stdout 写一条 JSON-RPC 成功响应。
 * @param {RequestId} id 请求 id
 * @param {unknown} result 结果载荷
 * @returns {void}
 */
function writeResult(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

/**
 * 向 stdout 写一条 JSON-RPC 错误响应。
 * @param {RequestId} id 请求 id；无法定位请求时为 null
 * @param {number} code 标准错误码
 * @param {string} message 中文说明
 * @returns {void}
 */
function writeError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

/**
 * 从未知异常提取可读消息。
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 处理一条带 id 的请求，返回前必须恰好写回一条响应。
 * @param {RequestId} id 请求 id
 * @param {string} method 方法名
 * @param {Record<string, unknown> | undefined} params 参数；没给或不是对象时为 undefined
 * @returns {Promise<void>}
 */
async function handleRequest(id, method, params) {
  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      const version =
        typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : LATEST_PROTOCOL_VERSION;
      writeResult(id, {
        protocolVersion: version,
        // listChanged: false：工具清单写死在 toolDefs.mjs，插件更新重装前不会变。
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
      return;
    }
    case "tools/list": {
      writeResult(id, { tools: TOOL_DEFS });
      return;
    }
    case "tools/call": {
      const name = params?.name;
      // 未知的工具是协议错误（MCP 规范），不是工具执行失败：调用方引用了一个这里没有的东西。
      if (typeof name !== "string" || !TOOL_NAMES.has(name)) {
        writeError(id, INVALID_PARAMS, `未知的工具：${describeValue(name)}`);
        return;
      }
      const rawArgs = params?.arguments;
      if (rawArgs !== undefined && rawArgs !== null && !isRecord(rawArgs)) {
        writeError(
          id,
          INVALID_PARAMS,
          `工具 ${name} 的 arguments 必须是对象，收到的是 ${describeValue(rawArgs)}`,
        );
        return;
      }
      /** @type {ToolCall} */
      const call = {
        name,
        arguments: isRecord(rawArgs) ? rawArgs : {},
        meta: params?._meta,
      };
      // 数据目录的环境变量每次调用时读：它是启动时注入的，但不在模块加载时读，免得导入本文件就有副作用。
      writeResult(id, await callTool(call, process.env.ZCODE_PLUGIN_DATA ?? null));
      return;
    }
    case "ping": {
      writeResult(id, {});
      return;
    }
    default:
      writeError(id, METHOD_NOT_FOUND, `不支持的方法：${method}`);
  }
}

/**
 * 处理一行原始输入：JSON 解析 → 区分通知与请求 → 分发。
 * @param {string} line 单行原始文本（可能是空行或非法 JSON）
 * @returns {Promise<void>}
 */
async function handleLine(line) {
  const text = line.trim();
  // 空行直接忽略：按行分帧时行尾多出空行是常事，不值得回一条解析错误。
  if (text === "") return;
  /** @type {unknown} */
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    writeError(null, PARSE_ERROR, "消息不是合法的 JSON");
    return;
  }
  if (!isRecord(message)) {
    writeError(null, INVALID_REQUEST, "消息必须是一个 JSON 对象");
    return;
  }
  const id = message.id;
  // 没有 id 的是通知（notifications/initialized 等），规范规定不回响应；本 server 没有需要处理的通知。
  if (id === undefined) return;
  if (!isRequestId(id) || typeof message.method !== "string") {
    writeError(
      isRequestId(id) ? id : null,
      INVALID_REQUEST,
      "请求需要有字符串的 method，id 只能是字符串、数字或 null",
    );
    return;
  }
  const params = isRecord(message.params) ? message.params : undefined;
  try {
    await handleRequest(id, message.method, params);
  } catch (error) {
    // 分发器自身的意外异常：堆栈只进 stderr（调试信息不进协议通道），给调用方的是一句说明。
    const detail =
      error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
    process.stderr.write(`[task-board] 处理 ${message.method} 时出错：${detail}\n`);
    writeError(id, INTERNAL_ERROR, `处理 ${message.method} 时服务器内部出错`);
  }
}

// ---------------------------------------------------------------------------
// 进程生命周期
// ---------------------------------------------------------------------------

createInterface({ input: process.stdin }).on("line", (/** @type {string} */ line) => {
  // 每条请求各自处理、不排队：工具只做短暂的文件读写，后到的 ping 不必等前面的调用写完盘。
  // 响应因此可能与请求不同序，JSON-RPC 靠 id 对应，允许乱序。
  void handleLine(line);
});

// stdin 关闭（宿主断开）后不再有输入，进程自行退出。这里刻意不调用 process.exit：stdout 在 macOS 与 Windows 上
// 是异步写的，process.exit 会在最后一条响应写完之前结束进程（Node 文档的明确警告）。在途的文件读写与 stdout 的
// 写请求会让事件循环一直跑到它们完成，之后事件循环为空，进程以 0 退出。

// stdout 写不出去（宿主已经关闭管道）时无事可做：记一条 stderr 后退出，不让它变成未捕获的异常。
process.stdout.on("error", (error) => {
  process.stderr.write(`[task-board] stdout 写入失败，server 退出：${errorMessage(error)}\n`);
  process.exit(0);
});
