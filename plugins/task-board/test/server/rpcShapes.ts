// JSON-RPC 响应与 MCP 工具清单的判形读取：把 server 写到 stdout 的文本变成类型完整的数据。
//
// server 的输出对测试同样是不可信数据——用例要验证的恰恰是它（比如「stdout 只输出协议消息」）。
// 所以这里不假设任何形状：逐项判形，不是响应的行返回 null，交给用例去断言。
// 这些是纯函数，不碰进程；起进程、收发行在 rpcClient.ts。

/** JSON-RPC 的请求 id。 */
export type RequestId = number | string | null;

/** JSON-RPC 错误对象。 */
export interface RpcError {
  readonly code: number;
  readonly message: string;
}

/** 一条 JSON-RPC 响应。成功与失败用可选成员区分，与线上的形状一致。 */
export interface RpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: RequestId;
  readonly result?: unknown;
  readonly error?: RpcError;
}

/** tools/list 返回里的一个工具（用例用得到的字段）。 */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

/**
 * 值是不是一个普通对象（不是 null、不是数组）。
 * @param value
 * @returns 是普通对象时为 true
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 把 stdout 的一行解析成响应。不是 JSON、不是对象、没有 id、error 的形状不对，都算「不是一条响应」，
 * 由用例当作混入 stdout 的杂项去断言（stdout 只允许出现协议消息）。
 * @param line 原始行
 * @returns 解析出的响应；不是响应时为 null
 */
export function parseResponse(line: string): RpcResponse | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.jsonrpc !== "2.0" || !("id" in parsed)) return null;
  const id = parsed.id;
  if (typeof id !== "number" && typeof id !== "string" && id !== null) return null;
  const error = parsed.error;
  if (error !== undefined) {
    if (!isRecord(error) || typeof error.code !== "number" || typeof error.message !== "string")
      return null;
    return { jsonrpc: "2.0", id, error: { code: error.code, message: error.message } };
  }
  return { jsonrpc: "2.0", id, result: parsed.result };
}

/**
 * 从 tools/list 的结果里读出工具清单。结果不是「带 tools 数组的对象」、或有一项的形状不对时抛错：
 * 那本身就是 server 的缺陷，没有继续断言的意义。
 * @param result tools/list 的 result
 * @returns 工具清单，顺序与线上一致
 */
export function readTools(result: unknown): ToolDefinition[] {
  if (!isRecord(result) || !Array.isArray(result.tools)) {
    throw new Error(`tools/list 的结果里没有 tools 数组：${JSON.stringify(result)}`);
  }
  return result.tools.map((tool) => {
    if (
      !isRecord(tool) ||
      typeof tool.name !== "string" ||
      typeof tool.description !== "string" ||
      !isRecord(tool.inputSchema)
    ) {
      throw new Error(`tools/list 里有一项的形状不对：${JSON.stringify(tool)}`);
    }
    return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
  });
}
