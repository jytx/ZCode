// MCP server 用例的夹具：启动进程要用的环境变量、宿主写的 _meta、读写数据目录里的文件。
//
// 这些值都照宿主的真实形状造，不随手编：
// - _meta 的两份 session_id（扁平的与 com.zcode/request-context 下的）对应 CLI 的 mcpRequestMeta
//   （apps/zcode-cli/packages/adapters/src/mcp/index.ts），server 的主任务归属规则正建立在它上面；
// - board.json 的内容用 test/helpers/boardFixtures.ts 的手写字面量夹具，不调用被测的 core 函数来造。
import { INBOX_DIR } from "../../core/inbox.mjs";
import type { Board, Task } from "../../core/types.mjs";
import { readDataDir, readDataFile, state, writeDataFile } from "../helpers.js";
import { makeBoard } from "../helpers/boardFixtures.js";
import { isRecord } from "./rpcShapes.js";

/** 环境变量的覆盖值：值为 undefined 的键会从子进程环境里删掉。 */
export type EnvOverrides = Readonly<Record<string, string | undefined>>;

/** 用当前用例的临时数据目录启动 server：宿主启动插件 MCP server 时注入的就是这个变量。 */
export function dataEnv(): EnvOverrides {
  return { ZCODE_PLUGIN_DATA: state.dataPath };
}

/** 不注入数据目录：模拟工具被单独运行、脱离了 ZCode。 */
export const NO_DATA_ENV: EnvOverrides = { ZCODE_PLUGIN_DATA: undefined };

/**
 * 把数据目录指向一个普通文件：读配置、读看板都会在这里出错，而且不依赖文件权限（用权限制造失败在 root 下会失效）。
 * 文件建在临时数据目录里，随用例一起清掉。
 * @returns 启动 server 用的环境变量
 */
export async function fileAsDataEnv(): Promise<EnvOverrides> {
  const filePath = await writeDataFile("not-a-directory", "这是一个普通文件，不是目录");
  return { ZCODE_PLUGIN_DATA: filePath };
}

/**
 * 从「带 id 的对象数组」里按顺序取出 id；形状不对时抛错，不让坏数据悄悄混进断言。
 * @param value 要么是 null，要么是每一项都带字符串 id 的数组
 * @returns id 列表
 */
export function readIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error(`不是一个数组：${JSON.stringify(value)}`);
  return value.map((item) => {
    if (
      typeof item !== "object" ||
      item === null ||
      !("id" in item) ||
      typeof item.id !== "string"
    ) {
      throw new Error(`数组里有一项不带字符串 id：${JSON.stringify(item)}`);
    }
    return item.id;
  });
}

/**
 * 宿主真实写入的 _meta：扁平字段与命名空间 com.zcode/request-context 下各一份，另带几个无关的追踪字段。
 * @param sessionId 发起调用的会话
 * @returns tools/call 的 _meta
 */
export function hostMeta(sessionId: string): Record<string, unknown> {
  return {
    session_id: sessionId,
    trace_id: "trace-1",
    runtime_scope: "main",
    "com.zcode/request-context": {
      session_id: sessionId,
      trace_id: "trace-1",
      runtime_scope: "main",
    },
  };
}

/**
 * 只在命名空间下带 session_id 的 _meta：验证扁平字段缺失时的回退路径。
 * @param sessionId 发起调用的会话
 * @returns tools/call 的 _meta
 */
export function contextOnlyMeta(sessionId: string): Record<string, unknown> {
  return { "com.zcode/request-context": { session_id: sessionId } };
}

/**
 * 把一份看板写成数据目录下的 board.json（扩展进程落盘后的状态）。
 * @param tasks 看板上的任务
 * @returns 数据目录下 board.json 的绝对路径
 */
export function writeBoardFile(tasks: readonly Task[]): Promise<string> {
  const board: Board = makeBoard(tasks);
  return writeDataFile("board.json", JSON.stringify(board));
}

/**
 * 读出 inbox 目录下的全部记录，按文件名升序（先写入的在前）。目录不存在时为空数组。
 * 每条都判形：读出来的不是对象时抛错，不让坏数据悄悄混进断言。
 * @returns inbox 记录
 */
export async function readInboxRecords(): Promise<Record<string, unknown>[]> {
  const records: Record<string, unknown>[] = [];
  for (const name of await readDataDir(INBOX_DIR)) {
    const parsed: unknown = JSON.parse(await readDataFile(`${INBOX_DIR}/${name}`));
    if (!isRecord(parsed)) throw new Error(`inbox/${name} 不是一个 JSON 对象`);
    records.push(parsed);
  }
  return records;
}
