// zcode-server-deploy 插件的 MCP server（stdio JSON-RPC，零第三方依赖）。
//
// 职责：协议骨架 + 分发。资源枚举/读取在 resources.mjs，部署执行委托 deploymentService
// （子进程驱动 scripts/deploy-zcode-server.sh），连接档案与版本号读取分别是
// connections.mjs / appVersion.mjs 的纯 IO 封装，工具定义与编排在 tools.mjs。
//
// 通信约定（与 MCP stdio transport 一致）：
// - stdin / stdout 每行一条 JSON-RPC 2.0 消息（UTF-8，换行分隔）；
// - stdout 只输出协议消息，绝不混入日志（调试信息只写 stderr）；
// - 支持 initialize / tools/list / tools/call / resources/list / resources/read /
//   resources/subscribe / resources/unsubscribe / ping；其余带 id 的方法回 -32601。

import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_DEFS, callTool } from "./tools.mjs";
import { listResources, readResource } from "./resources.mjs";

// ---------------------------------------------------------------------------
// 常量与类型定义（JSDoc 强类型，无构建链不引 TypeScript）
// ---------------------------------------------------------------------------

/** 插件根目录（server/index.mjs 的上一级），用 import.meta.url 定位，不依赖环境变量注入。 */
const PLUGIN_ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

/** 面板静态文件目录（插件根下的 ui/）。 */
const UI_DIR = join(PLUGIN_ROOT_DIR, "ui");

/** 握手时兜底使用的协议版本；客户端请求携带版本时优先回显，保证兼容。 */
const DEFAULT_PROTOCOL_VERSION = "2025-11-25";

/** serverInfo 与 package.json 保持一致，便于宿主侧诊断。 */
const SERVER_INFO = { name: "zcode-server-deploy", version: "0.1.0" };

/**
 * @typedef {Object} JsonRpcMessage JSON-RPC 2.0 消息的宽松形状（请求与通知共用）。
 * @property {string} [method]
 * @property {Record<string, unknown> | undefined} [params]
 * @property {number | string | null} [id] 通知没有 id。
 */

/** @typedef {number | string | null} RequestId */

// ---------------------------------------------------------------------------
// JSON-RPC 输出辅助（纯输出，不抛错；写 stdout 失败说明宿主已断开，交给进程退出兜底）
// ---------------------------------------------------------------------------

/**
 * 向 stdout 写一条 JSON-RPC 成功响应。
 * @param {RequestId} id 请求 id
 * @param {unknown} result 结果载荷
 * @returns {void}
 */
function writeResult(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

/**
 * 向 stdout 写一条 JSON-RPC 错误响应。
 * @param {RequestId} id 请求 id；无法定位请求时为 null
 * @param {number} code 标准 JSON-RPC 错误码（-32700/-32601/-32602/-32603）
 * @param {string} message 人类可读错误说明
 * @returns {void}
 */
function writeError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

// ---------------------------------------------------------------------------
// 请求分发
// ---------------------------------------------------------------------------

/**
 * 处理一条带 id 的请求，返回前必须恰好写回一条响应。
 * @param {RequestId} id 请求 id
 * @param {string} method 方法名
 * @param {Record<string, unknown> | undefined} params 参数
 * @returns {Promise<void>}
 */
async function handleRequest(id, method, params) {
  switch (method) {
    case "initialize": {
      // 回显客户端协议版本（字符串时），否则用兜底版本；能力声明 resources 与 tools。
      const requested = params !== undefined && typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
      writeResult(id, {
        protocolVersion: requested,
        // subscribe: true —— 面板资源静态不可变，接受订阅但永不推送更新；
        // listChanged: false —— 资源清单在插件更新重装前不会变化。
        capabilities: {
          resources: { subscribe: true, listChanged: false },
          tools: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
      });
      return;
    }
    case "tools/list": {
      writeResult(id, { tools: TOOL_DEFS });
      return;
    }
    case "tools/call": {
      const name = params !== undefined && typeof params.name === "string" ? params.name : "";
      const rawArgs = params !== undefined && typeof params.arguments === "object"
          && params.arguments !== null && !Array.isArray(params.arguments)
        ? /** @type {Record<string, unknown>} */ (params.arguments)
        : {};
      try {
        writeResult(id, await callTool(name, rawArgs));
      } catch (error) {
        // 工具内部未预期异常：映射为内部错误，保证请求有响应
        writeError(id, -32603, `Tool ${name} failed: ${errorMessage(error)}`);
      }
      return;
    }
    case "resources/list": {
      writeResult(id, { resources: await listResources(UI_DIR) });
      return;
    }
    case "resources/read": {
      const uri = params !== undefined && typeof params.uri === "string" ? params.uri : "";
      try {
        writeResult(id, await readResource(uri, UI_DIR));
      } catch (error) {
        // 统一映射为 invalid params：URI 非法与文件缺失对客户端都是"请求了不存在的资源"。
        writeError(id, -32602, `Failed to read resource: ${errorMessage(error)}`);
      }
      return;
    }
    case "resources/subscribe":
    case "resources/unsubscribe": {
      // 接受订阅/退订（返回空结果）。资源不可变，无需登记订阅表。
      writeResult(id, {});
      return;
    }
    case "ping": {
      writeResult(id, {});
      return;
    }
    default:
      writeError(id, -32601, `Method not found: ${method}`);
  }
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
 * 处理一行原始输入：JSON 解析 → 区分通知与请求 → 分发。
 * @param {string} line 单行原始文本（可能为空行或非法 JSON）
 * @returns {Promise<void>}
 */
async function handleLine(line) {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    writeError(null, -32700, "Parse error");
    return;
  }
  if (message === null || typeof message !== "object" || Array.isArray(message)) {
    writeError(null, -32600, "Invalid Request");
    return;
  }
  const typed = /** @type {JsonRpcMessage} */ (message);
  if (typed.id === undefined) return; // 通知（如 notifications/initialized）：本 server 无需处理
  if (typeof typed.method !== "string") {
    writeError(typed.id, -32600, "Invalid Request");
    return;
  }
  const params = typed.params !== undefined && typeof typed.params === "object"
      && !Array.isArray(typed.params)
    ? /** @type {Record<string, unknown>} */ (typed.params)
    : undefined;
  try {
    await handleRequest(typed.id, typed.method, params);
  } catch (error) {
    // 分发器自身的意外异常兜底：保证每个请求都有响应，避免宿主侧悬挂等待。
    writeError(typed.id, -32603, `Internal error: ${errorMessage(error)}`);
  }
}

// ---------------------------------------------------------------------------
// 进程生命周期：逐行读取 stdin；stdin 关闭后等在途请求清零再退出
// ---------------------------------------------------------------------------

/** 在途请求数：tools/call 等方法包含 IO，stdin 关闭时若立即 exit 会截断未写出的响应。 */
let pendingCount = 0;
/** stdin 是否已关闭（EOF）。 */
let stdinEnded = false;

/**
 * 满足条件时退出：宿主已关闭 stdin 且没有在途请求。
 * @returns {void}
 */
function maybeExit() {
  if (stdinEnded && pendingCount === 0) process.exit(0);
}

createInterface({ input: process.stdin }).on("line", (/** @type {string} */ line) => {
  pendingCount += 1;
  void handleLine(line).finally(() => {
    pendingCount -= 1;
    maybeExit();
  });
});
process.stdin.on("end", () => {
  stdinEnded = true;
  maybeExit();
});
