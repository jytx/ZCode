// 宿主上下文里各成员的形状：只有 JSDoc 类型与类型对应的枚举常量，没有别的运行时代码（与 core/types.mjs 同一做法）。
//
// 从 sessionApi.mjs 拆出来的原因：HostContext 要完整声明本扩展用到的每个成员（视图、插槽、环境、授权、通知、
// 工作台、会话能力），加上六个封装函数之后超出单文件 300 行的上限。形状是「宿主长什么样」，封装函数是
// 「本扩展怎么用它」，本来就是两件事。
//
// 业务代码不需要直接导入这里：sessionApi.mjs 把这些名字原样再导出，宿主的形状仍从那里取。
//
// 每个类型都注明出处，对照的是仓库里的源码而不是转述：docs/plugins/extension-host.md §7.1、§7.2（workbench）、
// §17.3（sessions）、§17.12（createSession 的 mode）、§18.1 的 H8（通知）与 H12（请求授权），
// 以及 packages/shared/src/extension-host/ 与 packages/session-control/src/contract/ 下对应的 schema。
// 宿主改了形状时按出处逐个核对。

/**
 * 一次性句柄：注册与监听都返回它，挂在扩展生命周期上，停用时宿主自动回收。
 * @typedef {object} Disposable
 * @property {() => void} dispose
 */

/**
 * 宿主工作区引用（slots.ts 的 workspaceRefSchema）。
 * @typedef {object} WorkspaceRef
 * @property {string} workspacePath
 * @property {string} [workspaceIdentity]
 */

/**
 * 扩展传入的作用域：传 sessionId 即可，宿主补全工作区；省略时宿主按 "app" 处理（slots.ts 的 scopeInputSchema）。
 * @typedef {"app" | {workspace: WorkspaceRef} | {sessionId: string}} ScopeInput
 */

/**
 * 宿主传给扩展的作用域，一律是补全后的形式（slots.ts 的 resolvedScopeSchema）。
 * @typedef {{kind: "app"} | {kind: "workspace", workspace: WorkspaceRef} |
 *           {kind: "session", workspace: WorkspaceRef, sessionId: string}} ResolvedScope
 */

/**
 * slots.update 的补丁（slots.ts 的 slotItemPatchSchema）：字段为 null 表示清除。
 * @typedef {object} SlotPatch
 * @property {string | null} [text]
 * @property {string | null} [tooltip]
 * @property {boolean | null} [visible]
 * @property {number | "dot" | null} [badge] 正整数是未读数，"dot" 只表示有新内容
 */

/**
 * 打开中的视图实例（extension-host.md §8 的 ViewInstance）。只列本扩展用得到的成员。
 * @typedef {object} ViewInstance
 * @property {string} id 实例 id，每次打开唯一
 * @property {string} viewId 清单里声明的视图 id
 * @property {ResolvedScope} scope
 * @property {string} [sessionId] scope 是会话时的简写
 * @property {(uri: string) => void} notify 只发给订阅了该 uri 的页面
 * @property {(listener: () => void) => Disposable} onDidClose
 */

/**
 * 视图工具与视图资源被调用时收到的上下文。
 * @typedef {object} ViewCall
 * @property {ViewInstance} view
 */

/**
 * 视图工具（写法一「宿主帮手」）：宿主原样放进 tools/list，不替插件校验入参。
 * @typedef {object} ViewTool
 * @property {string} [description]
 * @property {{type: "object"} & Record<string, unknown>} [inputSchema] 普通 JSON Schema
 * @property {(input: unknown, call: ViewCall) => unknown | Promise<unknown>} run
 */

/**
 * 视图资源（写法一）。
 * @typedef {object} ViewResource
 * @property {string} [mimeType]
 * @property {(call: ViewCall) => string | Promise<string>} read
 */

/**
 * 视图定义（写法一「宿主帮手」，views.ts 的 ViewDefinition）。本扩展的两个视图都用它。
 * @typedef {object} ViewDefinition
 * @property {string} entry 页面 HTML，相对插件根目录
 * @property {(view: ViewInstance) => void | Promise<void>} [onDidOpen] 实例打开时调用
 * @property {Record<string, ViewTool>} [tools]
 * @property {Record<string, ViewResource>} [resources]
 */

/**
 * 视图定义（写法二）：返回插件自己的 MCP server。本扩展不用，这里只为与宿主 register 的签名一致。
 * @typedef {(view: ViewInstance) => unknown | Promise<unknown>} ViewServerFactory
 */

/**
 * 界面环境（env.ts 的 extensionEnvSchema）：locale 是 BCP 47 语言标签。
 * @typedef {object} ExtensionEnv
 * @property {string} locale
 */

/**
 * 权限档位（grants.ts 的 EXTENSION_GRANTS）。会话档位是一条链：fullAccess 包含 write，write 包含 read。
 * @typedef {"sessions.read" | "sessions.write" | "sessions.fullAccess" | "notifications"} ExtensionGrant
 */

/**
 * notifications.show 的入参（notifications.ts，extension-host.md §18.1 H8）：标题 ≤64、正文 ≤240 字符。
 * @typedef {object} NotificationsShowInput
 * @property {string} title
 * @property {string} body
 * @property {{view: string}} [target] 点击通知后打开的本插件视图；没有时只聚焦窗口
 */

/**
 * notifications.show 没有弹出的原因（notifications.ts 的 notificationSkipReasonSchema）；不弹不是错误。
 * @typedef {"muted" | "rate-limited" | "disabled" | "focused" | "unsupported"} NotificationSkipReason
 */

/**
 * notifications.show 的返回（notifications.ts 的 notificationsShowResultSchema）。
 * @typedef {object} NotificationsShowResult
 * @property {boolean} shown
 * @property {NotificationSkipReason} [reason]
 */

/**
 * 屏幕上的会话（workbench.ts 的 workbenchSessionSchema）。
 * @typedef {object} WorkbenchSession
 * @property {string} sessionId
 * @property {WorkspaceRef} workspace
 * @property {boolean} isDraft
 * @property {boolean} focused
 */

/**
 * 宿主的项目引用（session-control common.ts 的 appProjectRefSchema）。建子会话时要原样传回宿主，
 * 所以建会话前只在它完全合法时保留（core/normalize.mjs 的 normalizeHostSessionRef）。
 * @typedef {object} HostProjectRef
 * @property {"app"} kind
 * @property {string} projectId
 * @property {string} [sourceServerId]
 */

/**
 * 发消息带回的投递方式（session-control results.ts 的 deliverySchema）：start_now 立即开跑，
 * queued 排在会话的输入队列里；none 是没接受，unknown 是宿主也说不准。
 * @typedef {"start_now" | "queued" | "none" | "unknown"} Delivery
 */

/** 投递方式的全集；判形回执里的 delivery 时用它判断取值是否认识。 */
export const DELIVERIES = /** @type {readonly Delivery[]} */ ([
  "start_now",
  "queued",
  "none",
  "unknown",
]);

/**
 * 本扩展用到的会话能力（能力表 sessions.* 的一部分，extension-host.md §17.3）。
 * 返回值一律 unknown：宿主经 RPC 传来的数据不可信，由 sessionApi.mjs 的函数判形后才交给业务代码。
 * 入参只声明本扩展与视图工具会发出的形状，与宿主的端口 schema 相容；目标会话一律只传 sessionId。
 * @typedef {object} HostSessions
 * @property {(input: {sessionId: string, view: "summary" | "messages", cursor?: string, limit?: number}) => Promise<unknown>} readSession
 * @property {(input: {project: {kind: "app", projectId: string, sourceServerId?: string}, prompt: string, requestId: string}) => Promise<unknown>} createSession
 * @property {(input: {sessionId: string, prompt: string, requestId: string}) => Promise<unknown>} sendToSession
 * @property {(input: {sessionId: string, title: string, requestId: string}) => Promise<unknown>} renameSession
 * @property {(input: {sessionId: string, archived: boolean, requestId: string}) => Promise<unknown>} setSessionArchived
 * @property {(input: {sessionId: string}) => Promise<unknown>} openSession
 */

/**
 * 宿主上下文中本扩展用到的成员（设计文档 13.4）。成员的形状对照 docs/plugins/extension-host.md §7.1、§7.2（workbench）、
 * §17.3（sessions）、§18.1 的 H8（通知）与 H12（请求授权）。
 * 会话能力的返回值是 unknown，由 sessionApi.mjs 的函数判形；其余成员本扩展直接使用，按宿主给出的形状声明。
 * @typedef {object} HostContext
 * @property {{id: string, version: string, path: string, dataPath: string}} extension
 * @property {{info(...args: unknown[]): void, warn(...args: unknown[]): void, error(...args: unknown[]): void}} log
 * @property {{update(itemId: string, patch: SlotPatch, scope?: ScopeInput): void}} slots
 * @property {{register(id: string, definition: ViewDefinition | ViewServerFactory): Disposable,
 *             open(id: string, scope?: ScopeInput): Promise<void>}} views
 * @property {{get(): Promise<ExtensionEnv>, onDidChange(listener: (event: ExtensionEnv) => void): Disposable}} env
 * @property {{request(): Promise<{granted: ExtensionGrant[]}>}} grants
 * @property {{show(input: NotificationsShowInput): Promise<NotificationsShowResult>}} notifications
 * @property {{visibleSessions(): Promise<WorkbenchSession[]>}} workbench
 * @property {HostSessions} sessions
 */
