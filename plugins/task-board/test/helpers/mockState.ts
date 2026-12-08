// mock 的共享状态：用例布置场景的地方。
//
// 每个用例在 beforeEach 里调 resetState()（见 helpers.ts），它用 createInitialState 把 state 的每个字段重置一遍；
// 新增字段只改 createInitialState 一处，不会出现「某个用例漏重置、串到下一个用例」的情况。
import type {
  CreateSessionResultView,
  ExtensionGrant,
  HostMessage,
  SendToSessionResultView,
  SessionMethodName,
  SummaryView,
  ViewDefinition,
  ViewServerFactory,
  WorkbenchSession,
} from "./hostShapes.js";

/** 一次会话能力的调用：方法名与入参。 */
export interface SessionCall {
  readonly name: SessionMethodName;
  readonly input: unknown;
}

/** 日志级别。 */
export type LogLevel = "info" | "warn" | "error";

/** 一次日志调用。 */
export interface LogCall {
  readonly level: LogLevel;
  readonly args: readonly unknown[];
}

/**
 * 用例给某个宿主调用预设的行为：正常返回某个值，或抛出某个错误（模拟 not-granted、forbidden 等宿主错误）。
 * 构造函数是 fixtures.ts 的 returns / throws。
 */
export type HostOutcome<T> = { readonly returns: T } | { readonly throws: Error };

/**
 * 跨用例共享的可变状态：用例直接改字段来布置场景。
 */
export interface MockState {
  /** 插件数据目录：每个用例一个临时目录。 */
  dataPath: string;
  /** 会话能力的调用，按发生顺序。 */
  sessionCalls: SessionCall[];
  /** 日志调用，按发生顺序。 */
  logCalls: LogCall[];
  /** 会话 id → readSession(view:"summary") 的返回值。没登记的会话，readSession 抛 unavailable。 */
  sessionStates: Record<string, SummaryView>;
  /** 会话 id → 消息列表（按时间先后）。没登记的会话当作没有消息。 */
  messagesBySession: Record<string, HostMessage[]>;
  /** readSession(view:"messages") 每页条数；调小它可以测翻页。 */
  messagePageSize: number;
  /** 默认行为下 createSession 已创建的会话数：新建的会话 id 由它递增得到。 */
  createdSessionCount: number;
  /** createSession 的预设行为；null 表示默认行为（创建成功，每调一次得到一个新的会话）。 */
  createSessionOutcome: HostOutcome<CreateSessionResultView> | null;
  /** sendToSession 的预设行为；null 表示默认行为（接受并立即开跑）。 */
  sendToSessionOutcome: HostOutcome<SendToSessionResultView> | null;
  /** 界面语言（env.get 返回它）。 */
  locale: string;
  /** 已授予的档位（grants.request 返回它）。默认两个档位都已授予，需要「未授权」的用例改成空数组。 */
  granted: ExtensionGrant[];
  /** 屏幕上的会话（workbench.visibleSessions 返回它）。 */
  visibleSessions: WorkbenchSession[];
  /** views.register 收到的视图定义，按视图 id。 */
  viewDefinitions: Record<string, ViewDefinition | ViewServerFactory>;
}

/**
 * 造一份初始状态。dataPath 由调用方给出（resetState 先建好临时目录再调它）。
 * @param dataPath 插件数据目录
 * @returns 一份全新的状态
 */
export function createInitialState(dataPath: string): MockState {
  return {
    dataPath,
    sessionCalls: [],
    logCalls: [],
    sessionStates: {},
    messagesBySession: {},
    // 协议上限是每页 200 条（common.ts 的 paginationShape）；需要翻页的用例把它调小。
    messagePageSize: 200,
    createdSessionCount: 0,
    createSessionOutcome: null,
    sendToSessionOutcome: null,
    locale: "zh-CN",
    granted: ["sessions.write", "notifications"],
    visibleSessions: [],
    viewDefinitions: {},
  };
}
