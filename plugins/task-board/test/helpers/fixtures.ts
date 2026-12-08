// 造宿主数据的纯函数：会话引用、摘要视图、各种回执、宿主错误。
//
// 返回值都按宿主的真实形状造（类型来自 hostShapes.ts，根源是宿主契约），并满足宿主回执 schema 的自洽约束
// （packages/session-control/src/contract/results.ts）：creation 为 created 必须带 session；firstInput 为 accepted
// 必须 created 且带 operation；admission 与 delivery 不能自相矛盾。用例需要特殊回执（被拒、排队）时用这里的变体，
// 不要手写对象——手写的回执可能恰恰是不自洽的，测出来的通过没有意义。
import type {
  AppProjectRef,
  AppSessionRef,
  CreateSessionResultView,
  Delivery,
  HostError,
  HostMessage,
  MutationResult,
  SendToSessionResultView,
  SessionStatus,
  SummaryView,
} from "./hostShapes.js";
import type { HostOutcome } from "./mockState.js";

/** mock 用的默认项目：主任务与子会话都建在它下面。 */
export const DEFAULT_PROJECT_ID = "proj-1";

/** mock 用的默认工作区路径：宿主要求绝对路径（common.ts 的 workspacePathSchema）。 */
export const DEFAULT_WORKSPACE_PATH = "/Users/me/project";

/** 默认项目的引用。 */
export const DEFAULT_PROJECT: AppProjectRef = { kind: "app", projectId: DEFAULT_PROJECT_ID };

/** 静态回执里的请求 id：宿主回执的 requestId 等于这次实际用的值，mock 的默认行为会照做；手造回执时它不影响插件逻辑。 */
const FIXTURE_REQUEST_ID = "req-fixture";

/**
 * 造一个 App 会话引用。
 * @param sessionId 会话 id
 * @param project 所属项目；null 表示引用不带项目（例如列表投影给出的引用，extension-host.md §17.5）
 * @returns 会话引用
 */
export function appSessionRef(sessionId: string, project: AppProjectRef | null): AppSessionRef {
  return {
    kind: "app",
    workspacePath: DEFAULT_WORKSPACE_PATH,
    sessionId,
    ...(project === null ? {} : { project }),
  };
}

/**
 * 造 readSession(view:"summary") 的返回值。
 * @param session 会话引用
 * @param status 会话状态
 * @param title 会话标题
 * @returns summary 视图的返回值
 */
export function summaryView(
  session: AppSessionRef,
  status: SessionStatus,
  title: string,
): SummaryView {
  return {
    view: "summary",
    summary: { session, title, status, availableActions: ["readSession", "sendToSession"] },
  };
}

/**
 * 造 createSession 的成功回执：会话已创建，首条输入被接受并立即开跑。
 * @param session 新建的会话
 * @returns 回执
 */
export function createdResult(session: AppSessionRef): CreateSessionResultView {
  return {
    requestId: FIXTURE_REQUEST_ID,
    creation: "created",
    firstInput: "accepted",
    delivery: "start_now",
    session,
    operation: { session, sessionId: session.sessionId, commandId: `cmd-${session.sessionId}` },
  };
}

/**
 * 造 createSession 的被拒回执（例如项目不可用）：没有会话，也没有操作。
 * @param reason 宿主给的拒绝原因
 * @returns 回执
 */
export function rejectedCreateResult(reason: string): CreateSessionResultView {
  return {
    requestId: FIXTURE_REQUEST_ID,
    creation: "rejected",
    firstInput: "rejected",
    delivery: "none",
    reason,
  };
}

/**
 * 造 createSession 的「结果不明」回执：宿主没拿到 ACK，但回执里带着已经建出来的会话
 * （execution.ts 的 ACK 丢失分支：creation 为 unknown，session 仍在回执里）。会话确实存在，
 * 插件必须认下它，不能再发一次创建。
 * @param session 已经建出来的会话
 * @returns 回执
 */
export function unknownCreateResult(session: AppSessionRef): CreateSessionResultView {
  return {
    requestId: FIXTURE_REQUEST_ID,
    creation: "unknown",
    firstInput: "unknown",
    delivery: "unknown",
    session,
    operation: { session, sessionId: session.sessionId, commandId: `cmd-${session.sessionId}` },
    reason: "Creation result unavailable",
  };
}

/**
 * 造 sendToSession 的接受回执。
 * @param session 目标会话
 * @param delivery 投递方式：start_now 或 queued
 * @returns 回执
 */
export function sentResult(session: AppSessionRef, delivery: Delivery): SendToSessionResultView {
  return {
    requestId: FIXTURE_REQUEST_ID,
    session,
    operation: {
      session,
      sessionId: session.sessionId,
      commandId: `cmd-send-${session.sessionId}`,
    },
    admission: "accepted",
    delivery,
  };
}

/**
 * 造 sendToSession 的被拒回执（例如目标不可写）：被拒时投递方式只能是 none。
 * @param session 目标会话
 * @param reason 宿主给的拒绝原因
 * @returns 回执
 */
export function rejectedSendResult(
  session: AppSessionRef,
  reason: string,
): SendToSessionResultView {
  return {
    requestId: FIXTURE_REQUEST_ID,
    session,
    operation: {
      session,
      sessionId: session.sessionId,
      commandId: `cmd-send-${session.sessionId}`,
    },
    admission: "rejected",
    delivery: "none",
    reason,
  };
}

/**
 * 造 renameSession / setSessionArchived 的成功回执。
 * @param requestId 这次调用实际用的请求 id
 * @returns 回执
 */
export function appliedResult(requestId: string): MutationResult {
  return { status: "applied", requestId };
}

/**
 * 造一条宿主错误。宿主的 ExtensionError 跨 RPC 后类实例会丢失，只剩 name 与 code，
 * 插件按 code 判断（errors.ts 的 isExtensionError），所以 mock 抛出的错误也只保证这两项。
 * @param code 宿主错误码（extension-host.md §7.1 的表）
 * @param message 说明
 * @returns 错误对象
 */
export function hostError(code: string, message: string): HostError {
  return Object.assign(new Error(message), { name: "ExtensionError", code });
}

/**
 * 预设某个宿主调用正常返回。
 * @param value 返回值
 * @returns 预设行为
 */
export function returns<T>(value: T): HostOutcome<T> {
  return { returns: value };
}

/**
 * 预设某个宿主调用抛错。
 * @param error 抛出的错误
 * @returns 预设行为
 */
export function throws<T>(error: Error): HostOutcome<T> {
  return { throws: error };
}

/**
 * 造若干条助手消息，id 按顺序编号。最常用的是「子任务最后一条回复」「主任务最近的助手回复」。
 * @param texts 每条消息的正文，按时间先后
 * @returns 消息列表
 */
export function assistantTexts(...texts: string[]): HostMessage[] {
  return texts.map(
    (text, index): HostMessage => ({ id: `msg-${index + 1}`, role: "assistant", text }),
  );
}
