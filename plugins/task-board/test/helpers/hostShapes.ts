// 宿主真实形状的类型：mock 的入参与返回值都照它们造，后面阶段的用例也拿它们标注变量。
//
// 为什么要有这个文件：用例要把 mock 收到的入参交给宿主真实的 schema 校验（设计文档 13.8），mock 自己的返回值
// 也要经得起同一套 schema。形状写错，测出来的只是插件与一份错误的假宿主之间的配合。
//
// 两类来源：
// - 会话动作的返回值：直接取宿主契约导出的类型（#session-control/contract/…），不手写第二份，宿主改了这里自动跟上。
//   它们是纯类型导入，运行时整体擦除，不依赖 vitest 的别名；类型检查经 package.json 的 imports 走类型桥接。
// - 会话动作的入参与其余宿主上下文成员（日志、视图、插槽、环境、授权、通知、工作台）：测试接不进扩展宿主协议的源码，
//   照 packages/session-control/src/contract/app.ts 与 packages/shared/src/extension-host/ 的 schema 写
//   （文档见 docs/plugins/extension-host.md §7.1、§8、§18.1）。入参是 ctx 上的形状：目标会话用 sessionId 即可。
import type { Mock } from "vitest";
import type {
  AppProjectRef,
  AppSessionRef,
  MutationResult,
  OpenSessionResult,
} from "#session-control/contract/common";
import type { OperationRef } from "#session-control/contract/observation";
import type {
  CreateSessionResult,
  ReadSessionResult,
  SendToSessionResult,
  SessionSummary,
} from "#session-control/contract/results";

// ---------------------------------------------------------------------------
// 会话引用与返回值（来自宿主契约）
// ---------------------------------------------------------------------------

export type { AppProjectRef, AppSessionRef, MutationResult, OpenSessionResult, ReadSessionResult };

/** 宿主的 App 会话引用（common.ts 的 appSessionRefSchema）：读出来就能原样传回写动作。 */
export type HostSessionRef = AppSessionRef;

/** readSession(view:"summary") 里的一条摘要（results.ts 的 sessionSummarySchema）。 */
export type HostSessionSummary = SessionSummary<AppSessionRef>;

/** 会话状态：idle / running / needs_attention，另有宿主在状态未知时给的 unknown。 */
export type SessionStatus = HostSessionSummary["status"];

/** readSession 的 summary 视图返回值。 */
export type SummaryView = Extract<ReadSessionResult<AppSessionRef>, { view: "summary" }>;

/** readSession 的 messages 视图返回值。 */
export type MessagesView = Extract<ReadSessionResult<AppSessionRef>, { view: "messages" }>;

/** 会话里的一条消息（common.ts 的 messageSchema）：正文投影 v1 只有 id、role、text。 */
export type HostMessage = MessagesView["messages"][number];

/** 消息角色。 */
export type HostMessageRole = HostMessage["role"];

/** 回执里的操作引用（observation.ts 的 operationRefSchema）。 */
export type HostOperationRef = OperationRef<AppSessionRef>;

/** createSession 的回执（results.ts 的 createSessionResultSchema）。 */
export type CreateSessionResultView = CreateSessionResult<AppSessionRef>;

/** sendToSession 的回执（results.ts 的 sendToSessionResultSchema）。 */
export type SendToSessionResultView = SendToSessionResult<AppSessionRef>;

/** 投递方式：start_now 立即开跑，queued 排在会话的输入队列里。 */
export type Delivery = SendToSessionResultView["delivery"];

// ---------------------------------------------------------------------------
// 会话动作的入参（ctx 上的形状：照 app.ts 的 schema；宿主不替插件校验，mock 只做最少的判形）
// ---------------------------------------------------------------------------

/** 目标会话：完整引用与 sessionId 二选一（common.ts 的 withSessionTarget）。 */
export interface SessionTargetInput {
  readonly session?: AppSessionRef;
  readonly sessionId?: string;
}

/** readSession 的入参：view 选摘要或正文；正文按 cursor 分页，limit 取 1–200。 */
export interface ReadSessionInput extends SessionTargetInput {
  readonly view: "summary" | "messages";
  readonly cursor?: string;
  readonly limit?: number;
}

/** createSession 的入参：project 省略时宿主放进插件自己的项目；mode 只对客户端类调用方开放。 */
export interface CreateSessionInput {
  readonly project?: AppProjectRef;
  readonly prompt: string;
  readonly model?: string;
  readonly requestId?: string;
  readonly mode?: "build" | "guarded" | "yolo";
}

/** sendToSession 的入参。 */
export interface SendToSessionInput extends SessionTargetInput {
  readonly prompt: string;
  readonly requestId?: string;
  readonly model?: string;
}

/** renameSession 的入参。 */
export interface RenameSessionInput extends SessionTargetInput {
  readonly title: string;
  readonly requestId?: string;
}

/** setSessionArchived 的入参。 */
export interface SetSessionArchivedInput extends SessionTargetInput {
  readonly archived: boolean;
  readonly requestId?: string;
}

/** openSession 的入参。 */
export type OpenSessionInput = SessionTargetInput;

/** 本扩展用到的会话动作（能力表 sessions.* 里的一部分）。 */
export interface HostSessions {
  readSession(input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>>;
  createSession(input: CreateSessionInput): Promise<CreateSessionResultView>;
  sendToSession(input: SendToSessionInput): Promise<SendToSessionResultView>;
  renameSession(input: RenameSessionInput): Promise<MutationResult>;
  setSessionArchived(input: SetSessionArchivedInput): Promise<MutationResult>;
  openSession(input: OpenSessionInput): Promise<OpenSessionResult>;
}

/** 会话动作名：state.sessionCalls 里每条记录的 name。 */
export type SessionMethodName = keyof HostSessions;

// ---------------------------------------------------------------------------
// 其余宿主上下文成员（来自扩展宿主协议）
// ---------------------------------------------------------------------------

/** 宿主错误：跨 RPC 后类实例会丢失，只剩 name 与 code，所以按 code 判断（errors.ts 的 isExtensionError）。 */
export interface HostError extends Error {
  readonly code: string;
}

/** 宿主工作区引用（slots.ts 的 workspaceRefSchema）。 */
export interface WorkspaceRef {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
}

/** 扩展传入的作用域：省略时宿主按 "app" 处理（slots.ts 的 scopeInputSchema）。 */
export type ScopeInput =
  | "app"
  | { readonly workspace: WorkspaceRef }
  | { readonly sessionId: string };

/** 宿主传给扩展的作用域，一律是补全后的形式（slots.ts 的 resolvedScopeSchema）。 */
export type ResolvedScope =
  | { readonly kind: "app" }
  | { readonly kind: "workspace"; readonly workspace: WorkspaceRef }
  | { readonly kind: "session"; readonly workspace: WorkspaceRef; readonly sessionId: string };

/** 注册与监听返回的一次性句柄。 */
export interface Disposable {
  dispose(): void;
}

/** slots.update 的补丁（slots.ts 的 slotItemPatchSchema）：字段为 null 表示清除。 */
export interface SlotItemPatch {
  readonly text?: string | null;
  readonly tooltip?: string | null;
  readonly visible?: boolean | null;
  readonly badge?: number | "dot" | null;
}

/** 打开中的视图实例（extension-host.md §8）。 */
export interface ViewInstance {
  readonly id: string;
  readonly viewId: string;
  readonly scope: ResolvedScope;
  readonly sessionId?: string;
  notify(uri: string): void;
  onDidClose(listener: () => void): Disposable;
}

/** 视图工具与视图资源被调用时收到的上下文。 */
export interface ViewCall {
  readonly view: ViewInstance;
}

/** 视图工具（写法一）：宿主原样放进 tools/list，不替插件校验入参。 */
export interface ViewTool {
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  run(input: unknown, call: ViewCall): unknown | Promise<unknown>;
}

/** 视图资源（写法一）。 */
export interface ViewResource {
  readonly mimeType?: string;
  read(call: ViewCall): string | Promise<string>;
}

/** 视图定义（写法一「宿主帮手」）。 */
export interface ViewDefinition {
  readonly entry: string;
  readonly onDidOpen?: (view: ViewInstance) => void | Promise<void>;
  readonly tools?: Record<string, ViewTool>;
  readonly resources?: Record<string, ViewResource>;
}

/** 视图定义（写法二）：返回插件自己的 MCP server。本扩展用写法一，这里只为与宿主的 register 签名一致。 */
export type ViewServerFactory = (view: ViewInstance) => unknown | Promise<unknown>;

/** 界面环境（env.ts 的 extensionEnvSchema）。 */
export interface ExtensionEnv {
  readonly locale: string;
}

/** 权限档位（grants.ts 的 EXTENSION_GRANTS）。 */
export type ExtensionGrant =
  | "sessions.read"
  | "sessions.write"
  | "sessions.fullAccess"
  | "notifications";

/** notifications.show 的入参（notifications.ts）：标题 ≤64、正文 ≤240 字符。 */
export interface NotificationsShowInput {
  readonly title: string;
  readonly body: string;
  readonly target?: { readonly view: string };
}

/** 不弹通知的原因。 */
export type NotificationSkipReason =
  | "muted"
  | "rate-limited"
  | "disabled"
  | "focused"
  | "unsupported";

/** notifications.show 的返回：不弹不是错误。 */
export interface NotificationsShowResult {
  readonly shown: boolean;
  readonly reason?: NotificationSkipReason;
}

/** 屏幕上的会话（workbench.ts 的 workbenchSessionSchema）。 */
export interface WorkbenchSession {
  readonly sessionId: string;
  readonly workspace: WorkspaceRef;
  readonly isDraft: boolean;
  readonly focused: boolean;
}

/**
 * 本扩展用到的宿主上下文成员（设计文档 13.4 的 HostContext）。
 * extension/sessionApi.mjs 用 JSDoc 声明同一形状；这里是与它等价的 TS 版，供测试标注。
 */
export interface HostContext {
  readonly extension: {
    readonly id: string;
    readonly version: string;
    readonly path: string;
    readonly dataPath: string;
  };
  readonly log: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
  readonly slots: {
    update(itemId: string, patch: SlotItemPatch, scope?: ScopeInput): void;
  };
  readonly views: {
    register(id: string, definition: ViewDefinition | ViewServerFactory): Disposable;
    open(id: string, scope?: ScopeInput): Promise<void>;
  };
  readonly env: {
    get(): Promise<ExtensionEnv>;
    onDidChange(listener: (event: ExtensionEnv) => void): Disposable;
  };
  readonly grants: {
    request(): Promise<{ readonly granted: ExtensionGrant[] }>;
  };
  readonly notifications: {
    show(input: NotificationsShowInput): Promise<NotificationsShowResult>;
  };
  readonly workbench: {
    visibleSessions(): Promise<WorkbenchSession[]>;
  };
  readonly sessions: HostSessions;
}

/**
 * 把宿主上下文里的每个函数位置换成 vitest 的 Mock：createContext 返回它，用例可以直接读 .mock.calls。
 * Mock 的调用签名与原函数一致，所以它仍能传给要求 HostContext 的函数。
 */
export type MockHostContext = DeepMock<HostContext>;

type Procedure = (...args: never[]) => unknown;

type DeepMock<T> = T extends Procedure ? Mock<T> : { readonly [K in keyof T]: DeepMock<T[K]> };
