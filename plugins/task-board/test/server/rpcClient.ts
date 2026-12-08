// 真实启动 MCP server 子进程并经 stdin / stdout 跑 JSON-RPC 的客户端（设计文档 13.8）。
//
// 为什么要真实起进程而不是直接 import 工具函数来调：协议骨架（按行分帧、id 对应、错误码、stdout 不混入别的输出、
// stdin 关闭后退出）只有真的走一遍 stdio 才测得到。所以这里不 mock 任何东西，只是把「起进程、发请求、等响应、收尾」
// 做成可靠的工具，用例里一行一个动作。响应的判形解析在 rpcShapes.ts。
//
// 可靠性上刻意处理的三件事：
// - 每条响应靠 id 对应，不依赖到达顺序：server 并发处理请求，响应可以乱序；
// - 进程一旦退出或启动失败，所有等着的请求立刻失败并带上 stderr，不让用例挂到超时才知道出了什么事；
// - close() 先关 stdin 等进程自己退出，超时才强杀，用例不会留下孤儿进程。
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { isRecord, parseResponse } from "./rpcShapes.js";
import type { RequestId, RpcResponse } from "./rpcShapes.js";

/** server 入口脚本的绝对路径（清单里 MCP server 的启动脚本）。 */
export const SERVER_SCRIPT = fileURLToPath(new URL("../../server/index.mjs", import.meta.url));

/** 等一条响应的上限（毫秒）。工具只做文件读写，正常几十毫秒内就有响应；给到 10 秒是为了机器负载高时不误报。 */
const REQUEST_TIMEOUT_MS = 10_000;

/** close() 里等进程自己退出的上限（毫秒），超过就强杀。 */
const CLOSE_TIMEOUT_MS = 5_000;

/** 进程的结束状态：正常退出时 code 有值，被信号结束时 signal 有值。 */
export interface ExitState {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** 一个跑着的 server 进程。 */
export interface ServerProcess {
  /** 发一条带 id 的请求并等它的响应；等不到（超时、进程退出）时 reject。 */
  callWithId(id: RequestId, method: string, params: Record<string, unknown>): Promise<RpcResponse>;
  /** 发一条带自增数字 id 的请求。 */
  call(method: string, params: Record<string, unknown>): Promise<RpcResponse>;
  /** 发一条通知（没有 id），不等待响应。 */
  notify(method: string, params: Record<string, unknown>): void;
  /** 往 stdin 写一段原始文本（用来发不合法的消息）。 */
  writeRaw(text: string): void;
  /** 调一个工具，断言它成功，返回解析后的载荷（不是 JSON 对象时抛错）。 */
  toolPayload(name: string, args: unknown, meta: unknown): Promise<Record<string, unknown>>;
  /** 调一个工具，断言它以 isError 失败，返回给模型的中文说明。 */
  toolFailure(name: string, args: unknown, meta: unknown): Promise<string>;
  /** stdout 到目前为止收到的全部行（原样）。 */
  stdoutLines(): readonly string[];
  /** stderr 到目前为止收到的全部文本。 */
  stderrText(): string;
  /** 进程的结束状态；还在运行时为 null。 */
  exitState(): ExitState | null;
  /** 关闭进程：结束 stdin，等它退出；已经退出时直接返回结束状态。 */
  close(): Promise<ExitState>;
}

/** 一个用例作用域：一个用例只启动一个 server 进程，用例结束统一关闭。 */
export interface ServerScope {
  /** 启动本用例的 server 进程；已经启动过时抛错（一个用例一个进程）。 */
  start(env: Readonly<Record<string, string | undefined>>): ServerProcess;
  /** 关闭本用例的进程。没启动过或已经关闭时没有影响。 */
  close(): Promise<void>;
}

/** 等待中的请求：收到响应或失败时用它结算。 */
interface Waiter {
  readonly resolve: (response: RpcResponse) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/**
 * 从工具结果里取出成败与正文。server 的结果只有一个 text 块；形状不对时抛错，因为那本身就是缺陷。
 * @param result tools/call 的 result
 * @param name 工具名，用在错误信息里
 * @returns 成败与正文
 */
function readOutcome(result: unknown, name: string): { isError: boolean; text: string } {
  const content = isRecord(result) ? result.content : undefined;
  const first = Array.isArray(content) ? content[0] : undefined;
  const isError = isRecord(result) && result.isError === true;
  const text =
    isRecord(first) && first.type === "text" && typeof first.text === "string" ? first.text : "";
  if (text === "") throw new Error(`${name} 的结果里没有 text 块：${JSON.stringify(result)}`);
  return { isError, text };
}

/**
 * 把进程包成 ServerProcess：读 stdout、按 id 路由响应、处理退出与关闭。
 * @param child 已启动的子进程
 * @returns 进程句柄
 */
function attach(child: ChildProcessWithoutNullStreams): ServerProcess {
  // 键是请求 id 的 JSON 文本：数字 1 与字符串 "1" 是两个不同的 id。
  const pending = new Map<string, Waiter>();
  const lines: string[] = [];
  let stderr = "";
  let exited: ExitState | null = null;
  let nextId = 1;

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  // 往 stdin 写失败多半是进程已经退出（EPIPE）。等着的请求会在 exit / error 事件里失败，这里只需不让它变成未捕获的异常。
  child.stdin.on("error", () => undefined);

  /** 让所有等着的请求立刻失败：进程退出或启动失败了，它们等不到响应。 */
  const failPending = (reason: string): void => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${reason}\nserver 的 stderr：${stderr}`));
    }
    pending.clear();
  };

  createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(line);
    const response = parseResponse(line);
    if (response === null) return;
    const key = JSON.stringify(response.id);
    const waiter = pending.get(key);
    if (waiter === undefined) return;
    pending.delete(key);
    clearTimeout(waiter.timer);
    waiter.resolve(response);
  });

  child.on("exit", (code, signal) => {
    exited = { code, signal };
    failPending(`server 进程已退出（code=${String(code)} signal=${String(signal)}）`);
  });
  child.on("error", (error) => {
    // 启动失败（比如找不到可执行文件）不会有 exit 事件，等着的请求在这里失败。
    if (exited === null) exited = { code: null, signal: null };
    failPending(`server 进程出错：${error.message}`);
  });

  const callWithId = (
    id: RequestId,
    method: string,
    params: Record<string, unknown>,
  ): Promise<RpcResponse> => {
    if (exited !== null) {
      return Promise.reject(
        new Error(
          `server 进程已经结束（${JSON.stringify(exited)}），不能再发请求\nserver 的 stderr：${stderr}`,
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const key = JSON.stringify(id);
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(
          new Error(
            `等待 ${method}（id ${key}）的响应超过 ${String(REQUEST_TIMEOUT_MS)} 毫秒\nserver 的 stderr：${stderr}`,
          ),
        );
      }, REQUEST_TIMEOUT_MS);
      pending.set(key, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };

  /** 调一个工具：必须是工具结果（不是 JSON-RPC 错误），返回成败与正文。 */
  const toolOutcome = async (name: string, args: unknown, meta: unknown) => {
    // meta 为 undefined 时 _meta 这个键整个不出现——这正是「调用没带 _meta」的线上形状。
    const response = await callWithId(nextId++, "tools/call", {
      name,
      arguments: args,
      _meta: meta,
    });
    if (response.error !== undefined) {
      throw new Error(
        `${name} 返回了 JSON-RPC 错误而不是工具结果：${JSON.stringify(response.error)}`,
      );
    }
    return readOutcome(response.result, name);
  };

  return {
    callWithId,
    call(method, params) {
      return callWithId(nextId++, method, params);
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    writeRaw(text) {
      child.stdin.write(text);
    },
    async toolPayload(name, args, meta) {
      const outcome = await toolOutcome(name, args, meta);
      if (outcome.isError) throw new Error(`${name} 本应成功，却返回了错误：${outcome.text}`);
      const payload: unknown = JSON.parse(outcome.text);
      if (!isRecord(payload)) throw new Error(`${name} 的返回不是一个 JSON 对象：${outcome.text}`);
      return payload;
    },
    async toolFailure(name, args, meta) {
      const outcome = await toolOutcome(name, args, meta);
      if (!outcome.isError) throw new Error(`${name} 本应失败，却返回了：${outcome.text}`);
      return outcome.text;
    },
    stdoutLines: () => [...lines],
    stderrText: () => stderr,
    exitState: () => exited,
    close(): Promise<ExitState> {
      if (exited !== null) return Promise.resolve(exited);
      return new Promise((resolve) => {
        const timer = setTimeout(() => child.kill("SIGKILL"), CLOSE_TIMEOUT_MS);
        child.stdin.end();
        child.once("close", () => {
          clearTimeout(timer);
          resolve(exited ?? { code: null, signal: null });
        });
      });
    },
  };
}

/**
 * 启动一个 server 进程。环境变量在测试进程的基础上按 env 覆盖；值为 undefined 的键会被删掉（用来测「宿主没注入数据目录」）。
 * @param env 要覆盖的环境变量
 * @returns 进程句柄
 */
export function startServer(env: Readonly<Record<string, string | undefined>>): ServerProcess {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  // 工作目录定在系统临时目录：被测的「数据目录不是绝对路径」场景若因实现退化而被放行，相对路径也只会落到临时目录里，
  // 不会在仓库里留下目录。
  const child = spawn(process.execPath, [SERVER_SCRIPT], {
    cwd: tmpdir(),
    env: childEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return attach(child);
}

/**
 * 创建一个用例作用域。每个用例文件建一个，在 afterEach 里调它的 close：
 * 用例在断言处失败或超时时 afterEach 照样执行，进程不会留下来变成孤儿。
 * @returns 作用域
 */
export function createServerScope(): ServerScope {
  let current: ServerProcess | null = null;
  return {
    start(env) {
      if (current !== null) throw new Error("一个用例只启动一个 server 进程；上一个还没有关闭");
      current = startServer(env);
      return current;
    },
    async close() {
      const proc = current;
      current = null;
      if (proc !== null) await proc.close();
    },
  };
}
