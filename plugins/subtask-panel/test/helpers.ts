// 测试用的扩展上下文 mock：两个测试文件共用。
// 抽出来是因为 mock 部分本身就有百行，重复两份既冗余又让两个测试文件都超出行数上限。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

/** 跨用例共享的可变状态（每个用例在 resetState 里重建）。 */
export const state = {
  /** 扩展的数据目录（父子映射文件落在这里）。 */
  dataPath: "",
  /** 会话能力的调用记录：{ name, input }。 */
  sessionCalls: [] as { name: string; input: unknown }[],
  /** 视图工具表（扩展注册视图时写入）。 */
  tools: {} as Record<string, any>,
  /** 会话摘要表：sessionId → summary（readSession(view:summary) 的数据源）。 */
  sessionStates: {} as Record<string, any>,
  /** 会话消息（readSession(view:messages) 的数据源）。 */
  messages: [] as any[],
  /** 会话行（readRows 的数据源）。 */
  rows: [] as any[],
  /** 已注册的视图 id。 */
  registeredViews: [] as string[],
};

/** 重置共享状态，并新建一个临时数据目录。 */
export async function resetState(): Promise<void> {
  state.dataPath = await mkdtemp(join(tmpdir(), "subtask-panel-"));
  state.sessionCalls = [];
  state.tools = {};
  state.sessionStates = {};
  state.messages = [];
  state.rows = [];
  state.registeredViews = [];
}

/** 清理临时数据目录。 */
export async function cleanupState(): Promise<void> {
  await rm(state.dataPath, { recursive: true, force: true });
}

/**
 * 造一个会记录调用名的会话方法 mock。
 * @param {string} name 调用名
 * @param {(input: any) => Promise<any>} impl 实际行为
 */
function record(name: string, impl: (input: any) => Promise<any>): any {
  return vi.fn(async (input: any) => {
    state.sessionCalls.push({ name, input });
    return impl(input);
  });
}

/** 构造一个最小可用的扩展上下文 mock。 */
export function createContext(): any {
  return {
    extension: { id: "subtask-panel", version: "0.3.0", path: ".", dataPath: state.dataPath },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    commands: { register: vi.fn() },
    slots: { update: vi.fn() },
    env: { get: vi.fn(async () => ({ locale: "zh-CN" })) },
    views: {
      register: vi.fn((viewId: string, definition: any) => {
        state.registeredViews.push(viewId);
        state.tools = definition.tools ?? {};
      }),
      open: vi.fn(),
    },
    sessions: {
      listSessions: record("listSessions", async () => ({
        sessions: Object.values(state.sessionStates),
      })),
      readSession: record("readSession", async (input) => {
        if (input.view === "messages") {
          return { session: { sessionId: input.sessionId }, messages: state.messages };
        }
        const summary = state.sessionStates[input.sessionId];
        if (!summary) throw new Error(`session not found: ${input.sessionId}`);
        return { view: "summary", summary };
      }),
      readRows: record("readRows", async () => ({
        logEpoch: "e1",
        revision: 1,
        rows: state.rows,
        hasMore: false,
      })),
      forkSession: record("forkSession", async () => ({
        status: "created",
        session: { sessionId: "sess_child_1" },
        requestId: "req-1",
      })),
      sendToSession: record("sendToSession", async () => ({
        status: "accepted",
        requestId: "req-2",
      })),
      openSession: record("openSession", async () => ({})),
    },
  };
}

/**
 * 构造一个视图调用上下文。
 * @param {string | null} sessionId 父会话 id；null 表示当前没有打开会话（工作区作用域）
 */
export function createCall(sessionId: string | null): any {
  return {
    view: {
      id: "instance-1",
      viewId: "subtasks",
      scope:
        sessionId === null
          ? { kind: "workspace", workspace: { kind: "app" } }
          : { kind: "session", workspace: { kind: "app" }, sessionId },
    },
  };
}
