// mock 宿主上下文的行为：会话能力按共享状态返回，其余成员只做记录。
//
// mock 只复刻插件依赖的那部分宿主行为：
// - 会话能力的每个方法都是 vi.fn，入参按发生顺序记进 state.sessionCalls。用例据它断言「以什么入参调了宿主」，
//   也可以把这些入参交给宿主真实的 schema 再校验一遍（设计文档 13.8）。
// - readSession：summary 视图返回 state.sessionStates 里的值；messages 视图按 cursor 分页返回
//   state.messagesBySession。没登记的会话抛 forbidden，与宿主对读不到的目标一致（目标不在了）。
// - createSession / sendToSession 默认成功；用例在 state 上预设后，改为返回指定回执或抛错。
// - renameSession / setSessionArchived 成功后顺手更新摘要里的标题与归档标记，用例随后读到的就是新值。
//
// 宿主的入参校验这里不复刻（那是 host-contract.test.ts 用真实 schema 做的事），只在「没给目标会话」时报
// invalid-input，免得入参明显不对时 mock 还给出一个看似正常的回执。

import { vi, type Mock } from "vitest";
import {
  DEFAULT_PROJECT,
  appSessionRef,
  appliedResult,
  createdResult,
  hostError,
} from "./fixtures.js";
import type {
  AppSessionRef,
  CreateSessionInput,
  CreateSessionResultView,
  Disposable,
  ExtensionEnv,
  MessagesView,
  MockHostContext,
  MutationResult,
  NotificationsShowInput,
  NotificationsShowResult,
  OpenSessionInput,
  OpenSessionResult,
  ReadSessionInput,
  ReadSessionResult,
  RenameSessionInput,
  ScopeInput,
  SendToSessionInput,
  SendToSessionResultView,
  SessionMethodName,
  SessionTargetInput,
  SetSessionArchivedInput,
  SlotItemPatch,
  SummaryView,
  ViewDefinition,
  ViewServerFactory,
} from "./hostShapes.js";
import type { HostOutcome, LogLevel, MockState } from "./mockState.js";

/** 按预设行为执行；没有预设（null）时走默认行为。 */
function settle<T>(outcome: HostOutcome<T> | null, fallback: () => T): T {
  if (outcome === null) return fallback();
  if ("throws" in outcome) throw outcome.throws;
  return outcome.returns;
}

/** 从入参里取目标会话 id：宿主要求完整引用与 sessionId 二选一（common.ts 的 withSessionTarget）。 */
function targetId(input: SessionTargetInput): string {
  const sessionId = input.sessionId ?? input.session?.sessionId;
  if (sessionId === undefined || sessionId === "") {
    throw hostError("invalid-input", "Provide exactly one of session or sessionId");
  }
  return sessionId;
}

/** 摘要视图：只认用例登记的会话。用 hasOwn 判断，免得 "toString" 这类键名撞上对象原型。 */
function registeredView(state: MockState, sessionId: string): SummaryView | undefined {
  return Object.hasOwn(state.sessionStates, sessionId) ? state.sessionStates[sessionId] : undefined;
}

/** 用例有没有登记过这个会话（给了摘要，或给了消息列表）。 */
function isKnownSession(state: MockState, sessionId: string): boolean {
  return (
    registeredView(state, sessionId) !== undefined ||
    Object.hasOwn(state.messagesBySession, sessionId)
  );
}

/** 会话引用：优先用用例登记的（保留它的项目归属），否则造一个不带项目的。 */
function refOf(state: MockState, sessionId: string): AppSessionRef {
  return registeredView(state, sessionId)?.summary.session ?? appSessionRef(sessionId, null);
}

/** 宿主在调用方没给 requestId 时补一个：这里用调用序号，保证每次不同。 */
function nextRequestId(state: MockState, prefix: string): string {
  return `${prefix}-${state.sessionCalls.length}`;
}

/**
 * 读不到的会话：宿主报 forbidden。
 * 宿主解析会话引用失败时报的就是 forbidden（app-control 的 taskFromSnapshot：「Product session is not in
 * the authorized source」）——会话被删除或不再属于本机。插件靠这个码区分「目标不在了」与「这一轮读不到」，
 * 所以 mock 必须与宿主一致，不能拿 unavailable 代替（unavailable 在宿主那边是「暂时不可用」）。
 */
function gone(sessionId: string): never {
  throw hostError("forbidden", `Product session is not in the authorized source: ${sessionId}`);
}

function readSummary(state: MockState, input: ReadSessionInput): SummaryView {
  const sessionId = targetId(input);
  // 登记过的会话原样返回（哪怕登记的值是 null：那正是「回执形状不对」的场景，插件要能分辨它与「目标不在了」）；
  // 没登记过的才是「目标不在了」。
  return Object.hasOwn(state.sessionStates, sessionId)
    ? state.sessionStates[sessionId]
    : gone(sessionId);
}

/**
 * 正文视图：一页从 cursor 起取 limit 条，后面还有时给出下一页的 cursor（这里是下一页起点的下标）。
 * 顺序与宿主一致：按时间先后，从旧到新。
 */
function readMessages(state: MockState, input: ReadSessionInput): MessagesView {
  const sessionId = targetId(input);
  if (!isKnownSession(state, sessionId)) gone(sessionId);
  const start = input.cursor === undefined ? 0 : Number(input.cursor);
  if (input.cursor === "" || !Number.isInteger(start) || start < 0) {
    throw hostError("invalid-input", `bad cursor: ${String(input.cursor)}`);
  }
  const messages = Object.hasOwn(state.messagesBySession, sessionId)
    ? state.messagesBySession[sessionId]
    : [];
  const end = start + (input.limit ?? state.messagePageSize);
  return {
    view: "messages",
    session: refOf(state, sessionId),
    messages: messages.slice(start, end),
    ...(end < messages.length ? { nextCursor: String(end) } : {}),
  };
}

/** 默认行为：在入参给的项目（没给就是默认项目）下新建一个会话，首条输入立即开跑。 */
function createSessionByDefault(
  state: MockState,
  input: CreateSessionInput,
): CreateSessionResultView {
  state.createdSessionCount += 1;
  const session = appSessionRef(
    `sess_child_${state.createdSessionCount}`,
    input.project ?? DEFAULT_PROJECT,
  );
  return {
    ...createdResult(session),
    requestId: input.requestId ?? nextRequestId(state, "req-create"),
  };
}

/** 默认行为：主任务接受这条输入并立即开跑。 */
function sendByDefault(state: MockState, input: SendToSessionInput): SendToSessionResultView {
  const sessionId = targetId(input);
  const session = refOf(state, sessionId);
  const requestId = input.requestId ?? nextRequestId(state, "req-send");
  return {
    requestId,
    session,
    operation: { session, sessionId, commandId: `cmd-${requestId}` },
    admission: "accepted",
    delivery: "start_now",
  };
}

/** 改名：更新摘要里的标题，让用例随后读到的就是新名字。 */
function renameByDefault(state: MockState, input: RenameSessionInput): MutationResult {
  const sessionId = targetId(input);
  const view = registeredView(state, sessionId);
  if (view === undefined) gone(sessionId);
  state.sessionStates[sessionId] = {
    ...view,
    summary: { ...view.summary, title: input.title },
  };
  return appliedResult(input.requestId ?? nextRequestId(state, "req-rename"));
}

/** 归档或取消归档：更新摘要里的 archived 标记。 */
function archiveByDefault(state: MockState, input: SetSessionArchivedInput): MutationResult {
  const sessionId = targetId(input);
  const view = registeredView(state, sessionId);
  if (view === undefined) gone(sessionId);
  state.sessionStates[sessionId] = {
    ...view,
    summary: { ...view.summary, archived: input.archived },
  };
  return appliedResult(input.requestId ?? nextRequestId(state, "req-archive"));
}

/** 在主窗口打开会话：没登记的会话宿主打不开，但那不是错误，返回 unavailable。 */
function openByDefault(state: MockState, input: OpenSessionInput): OpenSessionResult {
  const sessionId = targetId(input);
  return isKnownSession(state, sessionId)
    ? { status: "opened" }
    : { status: "unavailable", reason: `session not found: ${sessionId}` };
}

/**
 * 造一个会记录调用的会话方法 mock：先把入参记进 state.sessionCalls，再执行 impl。
 * @param state 共享状态
 * @param name 方法名
 * @param impl 实际行为
 * @returns vi.fn
 */
function recorded<I, R>(
  state: MockState,
  name: SessionMethodName,
  impl: (input: I) => R,
): Mock<(input: I) => R> {
  return vi.fn((input: I): R => {
    state.sessionCalls.push({ name, input });
    return impl(input);
  });
}

/** 会话能力的六个方法。 */
function createSessionMocks(state: MockState): MockHostContext["sessions"] {
  return {
    readSession: recorded(
      state,
      "readSession",
      async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> =>
        input.view === "messages" ? readMessages(state, input) : readSummary(state, input),
    ),
    createSession: recorded(
      state,
      "createSession",
      async (input: CreateSessionInput): Promise<CreateSessionResultView> =>
        settle(state.createSessionOutcome, () => createSessionByDefault(state, input)),
    ),
    sendToSession: recorded(
      state,
      "sendToSession",
      async (input: SendToSessionInput): Promise<SendToSessionResultView> =>
        settle(state.sendToSessionOutcome, () => sendByDefault(state, input)),
    ),
    renameSession: recorded(state, "renameSession", async (input: RenameSessionInput) =>
      renameByDefault(state, input),
    ),
    setSessionArchived: recorded(
      state,
      "setSessionArchived",
      async (input: SetSessionArchivedInput) => archiveByDefault(state, input),
    ),
    openSession: recorded(state, "openSession", async (input: OpenSessionInput) =>
      openByDefault(state, input),
    ),
  };
}

/** 造一个可释放的句柄。 */
function disposable(): Disposable {
  return { dispose: vi.fn<() => void>() };
}

/** 造一个记日志的 mock。 */
function logMethod(state: MockState, level: LogLevel): Mock<(...args: unknown[]) => void> {
  return vi.fn((...args: unknown[]): void => {
    state.logCalls.push({ level, args });
  });
}

/**
 * 造一个满足 HostContext 的 mock 上下文。行为读的是传入的 state，所以用例在 createContext 之后改 state 也生效。
 * @param state 共享状态
 * @returns mock 上下文：每个函数都是 vi.fn
 */
export function createMockContext(state: MockState): MockHostContext {
  return {
    extension: { id: "task-board", version: "0.1.0", path: ".", dataPath: state.dataPath },
    log: {
      info: logMethod(state, "info"),
      warn: logMethod(state, "warn"),
      error: logMethod(state, "error"),
    },
    slots: { update: vi.fn<(itemId: string, patch: SlotItemPatch, scope?: ScopeInput) => void>() },
    views: {
      register: vi.fn((id: string, definition: ViewDefinition | ViewServerFactory): Disposable => {
        state.viewDefinitions[id] = definition;
        return disposable();
      }),
      open: vi.fn<(id: string, scope?: ScopeInput) => Promise<void>>(),
    },
    env: {
      get: vi.fn(async (): Promise<ExtensionEnv> => ({ locale: state.locale })),
      onDidChange: vi.fn((_listener: (event: ExtensionEnv) => void): Disposable => disposable()),
    },
    grants: { request: vi.fn(async () => ({ granted: [...state.granted] })) },
    notifications: {
      show: vi.fn(
        async (_input: NotificationsShowInput): Promise<NotificationsShowResult> => ({
          shown: true,
        }),
      ),
    },
    workbench: {
      visibleSessions: vi.fn(async () => state.visibleSessions.map((session) => ({ ...session }))),
    },
    sessions: createSessionMocks(state),
  };
}
