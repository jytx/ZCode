// 测试辅助的入口：所有用例只从这里导入。实现拆在 helpers/ 子目录（test/ 根目录的文件数有上限，见 README）：
//   helpers/hostShapes.ts    宿主真实形状的类型
//   helpers/mockState.ts     共享状态的类型与初始状态
//   helpers/fixtures.ts      造宿主数据的纯函数（会话引用、回执、宿主错误）
//   helpers/sessionMock.ts   mock 宿主上下文的行为
//   helpers/boardFixtures.ts 造看板数据的手写字面量夹具（任务、看板、inbox 记录）
//
// 用法：
//   beforeEach(resetState); afterEach(cleanupState);
//   const ctx = createContext();                                  // 满足 HostContext，每个函数都是 vi.fn
//   state.sessionStates["sess_child_1"] = summaryView(appSessionRef("sess_child_1", null), "running", "子任务");
//   state.createSessionOutcome = throws(hostError("not-granted", "尚未授权"));
//   expect(sessionCallInputs("createSession")).toHaveLength(1);    // mock 收到的入参，可再交给宿主 schema 校验

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { vi } from "vitest";
import { appSessionRef, summaryView } from "./helpers/fixtures.js";
import { createInitialState } from "./helpers/mockState.js";
import { createMockContext } from "./helpers/sessionMock.js";
import type {
  HostSessionRef,
  MockHostContext,
  SessionMethodName,
  SessionStatus,
  ViewCall,
} from "./helpers/hostShapes.js";
import type { LogLevel, MockState } from "./helpers/mockState.js";

export type * from "./helpers/hostShapes.js";
export type * from "./helpers/mockState.js";
export * from "./helpers/fixtures.js";
export * from "./helpers/boardFixtures.js";

/** 跨用例共享的状态。dataPath 为空串表示当前没有用例在用（还没调 resetState）。 */
export const state: MockState = createInitialState("");

/**
 * 为当前用例重置状态，并新建一个临时数据目录。
 * 上一个用例的目录若还在（没有调 cleanupState），先清掉，不留在系统临时目录里。
 * @returns Promise
 */
export async function resetState(): Promise<void> {
  await cleanupState();
  Object.assign(state, createInitialState(await mkdtemp(join(tmpdir(), "task-board-"))));
}

/**
 * 清理当前用例的临时数据目录。已经清理过的再调一次没有影响。
 * @returns Promise
 */
export async function cleanupState(): Promise<void> {
  if (state.dataPath === "") return;
  await rm(state.dataPath, { recursive: true, force: true });
  state.dataPath = "";
}

/**
 * 造一个满足 HostContext 的 mock 上下文。行为读的是共享的 state，所以构造之后再改 state 也生效。
 * @returns mock 上下文：每个函数都是 vi.fn
 */
export function createContext(): MockHostContext {
  return createMockContext(state);
}

/**
 * 登记或更新一个会话的状态（最常用的布置：把子会话置为 running / idle）。
 * 没登记过的会话，引用不带项目，标题就是会话 id；需要指定项目或标题时用 fixtures 的 appSessionRef + summaryView。
 * @param sessionId 会话 id
 * @param status 会话状态
 */
export function setSessionStatus(sessionId: string, status: SessionStatus): void {
  const current = Object.hasOwn(state.sessionStates, sessionId)
    ? state.sessionStates[sessionId]
    : undefined;
  const session: HostSessionRef = current?.summary.session ?? appSessionRef(sessionId, null);
  state.sessionStates[sessionId] = summaryView(
    session,
    status,
    current?.summary.title ?? sessionId,
  );
}

/**
 * 某个会话能力每次被调用时收到的入参，按发生顺序。
 * @param name 方法名
 * @returns 入参列表
 */
export function sessionCallInputs(name: SessionMethodName): readonly unknown[] {
  return state.sessionCalls.filter((call) => call.name === name).map((call) => call.input);
}

/**
 * 某个会话能力最近一次被调用时收到的入参。
 * @param name 方法名
 * @returns 入参；没被调用过时为 undefined
 */
export function lastSessionInput(name: SessionMethodName): unknown | undefined {
  return sessionCallInputs(name).at(-1);
}

/**
 * 某个级别的每条日志的参数，按发生顺序。
 * @param level 日志级别
 * @returns 每次调用的参数列表
 */
export function logArgs(level: LogLevel): readonly (readonly unknown[])[] {
  return state.logCalls.filter((call) => call.level === level).map((call) => call.args);
}

/**
 * 造视图工具被调用时收到的上下文。本扩展的两个视图都是 App 作用域（设计文档 13.5），所以作用域固定为 app。
 * @param viewId 视图 id
 * @returns 视图调用上下文
 */
export function createViewCall(viewId: string): ViewCall {
  return {
    view: {
      id: "instance-1",
      viewId,
      scope: { kind: "app" },
      notify: vi.fn(),
      onDidClose: vi.fn(() => ({ dispose: vi.fn() })),
    },
  };
}

/**
 * 数据目录下某个文件或目录的绝对路径。
 * @param segments 相对数据目录的路径片段
 * @returns 绝对路径
 */
export function dataPathOf(...segments: string[]): string {
  return join(state.dataPath, ...segments);
}

/**
 * 往数据目录写一个文件（父目录不存在就建）。
 * @param relativePath 相对数据目录的路径
 * @param contents 文件内容
 * @returns 文件的绝对路径
 */
export async function writeDataFile(relativePath: string, contents: string): Promise<string> {
  const target = dataPathOf(relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
  return target;
}

/**
 * 读数据目录下的一个文本文件。
 * @param relativePath 相对数据目录的路径
 * @returns 文件内容
 */
export function readDataFile(relativePath: string): Promise<string> {
  return readFile(dataPathOf(relativePath), "utf8");
}

/**
 * 列出数据目录下的全部文件：路径相对数据目录、用 / 分隔、升序。用于断言「目录里剩了哪些文件」。
 * @returns 相对路径列表
 */
export async function listDataPaths(): Promise<string[]> {
  return state.dataPath === "" ? [] : listFiles(state.dataPath, "");
}

/**
 * 列出数据目录下某个子目录里的条目名（文件与目录都算，不递归），升序。
 * @param relativeDirectory 相对数据目录的目录
 * @returns 条目名列表
 */
export async function readDataDir(relativeDirectory: string): Promise<string[]> {
  return (await readdir(dataPathOf(relativeDirectory))).sort();
}

/** 递归列出 directory 下的文件，拼出相对路径。 */
async function listFiles(directory: string, prefix: string): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory())
      paths.push(...(await listFiles(join(directory, entry.name), relative)));
    else paths.push(relative);
  }
  return paths.sort();
}
