// 会话能力封装：把扩展的 ctx.sessions.* 能力包成面板可以直接调用的语义。
//
// 依据 docs/plugins/extension-host.md §17.3（能力表）与 §17.6（会话投影 v1）：
// - 扩展侧的动作入参可以只传 sessionId（端口 schema 的 session / sessionId 二选一），
//   不需要构造完整引用，扩展拿不到也没有必要构造 project 归属。
// - fork 的稳定边界是「ReadSession(view=messages) 里某条助手消息的 id」，没有「最新边界」的快捷方式。
//   宿主的解析（packages/services/src/app-control/execution.ts resolveAppForkBoundary）只接受
//   kind=assistantText 且 owner 标了 canFork 的轮尾段，所以边界必须取**助手消息**，
//   取用户消息会解析失败（Stable fork message was not found）。
// - listSessions 只列根会话（CLI 侧 listStored 固定 roots:true），子会话取不到，
//   所以子会话状态按 id 逐个 readSession(view:"summary") 读。
// - 写动作的 requestId 可不传：扩展进程会补 randomUUID()（§17.3 P3c-1）。

/** 读取会话消息时每页的条数：协议上限 200。 */
const MESSAGE_PAGE_LIMIT = 200;

/** 翻页上限：防御性兜底，避免异常数据导致无限翻页（协议本身也有页上限）。 */
const MAX_MESSAGE_PAGES = 50;

/** fork 时最多尝试几个候选边界：通常第一个就命中，兜底防止边界不可分叉时直接失败。 */
const MAX_FORK_CANDIDATES = 5;

/**
 * 扩展上下文里用到的会话能力面（只声明本模块实际使用的方法）。
 * @typedef {object} SessionCapabilityContext
 * @property {{listSessions: (input: object) => Promise<object>,
 *            readSession: (input: object) => Promise<object>,
 *            readRows: (input: object) => Promise<object>,
 *            forkSession: (input: object) => Promise<object>,
 *            sendToSession: (input: object) => Promise<object>,
 *            openSession: (input: object) => Promise<object>}} sessions
 */

/**
 * 一条子会话的展示状态（面板列表项）。
 * @typedef {{sessionId: string, title: string, status: string, updatedAt: string | null}} ChildState
 */

/**
 * 从会话引用里取 sessionId：引用有 cli / app 两种形状，都带 sessionId。
 * @param {unknown} ref 会话引用
 * @returns {string | null}
 */
export function readSessionId(ref) {
  if (typeof ref !== "object" || ref === null) return null;
  const sessionId = /** @type {{sessionId?: unknown}} */ (ref).sessionId;
  return typeof sessionId === "string" && sessionId !== "" ? sessionId : null;
}

/**
 * 翻页收集会话里的助手消息 id，作为 fork 的候选边界，最近的排在最前。
 * 只有助手消息能当边界：宿主的解析只匹配 assistantText 行。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} sessionId 父会话 id
 * @returns {Promise<string[]>} 候选边界 id（最近的在前）
 */
export async function fetchAssistantMessageIds(ctx, sessionId) {
  /** @type {string[]} */
  const ids = [];
  /** @type {string | undefined} */
  let cursor;
  for (let page = 0; page < MAX_MESSAGE_PAGES; page += 1) {
    const result = await ctx.sessions.readSession({
      sessionId,
      view: "messages",
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    });
    const messages = /** @type {{messages?: unknown}} */ (result).messages;
    if (Array.isArray(messages)) {
      for (const message of messages) {
        const { id, role } = /** @type {{id?: unknown, role?: unknown}} */ (message);
        if (role === "assistant" && typeof id === "string" && id !== "") ids.push(id);
      }
    }
    const next = /** @type {{nextCursor?: unknown}} */ (result).nextCursor;
    if (typeof next !== "string" || next === "") break;
    cursor = next;
  }
  return ids.reverse();
}

/**
 * fork 当前会话，得到一个带完整父上下文的子会话。
 * 依次尝试候选边界（最近的几条助手消息），第一个可分叉的即采用。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} parentSessionId 父会话 id
 * @returns {Promise<{childSessionId: string}>} 子会话 id
 * @throws 会话没有助手回复、fork 被拒或结果缺会话时抛出可读错误
 */
export async function forkChildSession(ctx, parentSessionId) {
  const candidates = await fetchAssistantMessageIds(ctx, parentSessionId);
  if (candidates.length === 0) {
    throw new Error("当前会话还没有助手回复，无法创建子任务");
  }
  /** @type {Error | null} */
  let lastError = null;
  for (const atMessage of candidates.slice(0, MAX_FORK_CANDIDATES)) {
    try {
      const result = await ctx.sessions.forkSession({ sessionId: parentSessionId, atMessage });
      const status = /** @type {{status?: unknown}} */ (result).status;
      if (status === "created") {
        const childSessionId = readSessionId(/** @type {{session?: unknown}} */ (result).session);
        if (childSessionId !== null) return { childSessionId };
      }
      const reason = /** @type {{reason?: unknown}} */ (result).reason;
      lastError = new Error(
        typeof reason === "string" && reason !== ""
          ? `创建子任务被拒绝：${reason}`
          : "创建子任务失败，宿主没有返回新会话",
      );
    } catch (error) {
      // 该边界不是稳定分叉点时宿主报 unavailable，换下一个候选继续试。
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError ?? new Error("创建子任务失败");
}

/**
 * 批量取子会话的最新状态（标题 / 运行状态 / 更新时间）。
 * listSessions 只列根会话，子会话取不到，所以按 id 逐个 readSession 读摘要。
 * 读不到的（子会话已被删除）不进结果，列表里自然消失。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string[]} sessionIds 子会话 id 列表
 * @returns {Promise<Map<string, ChildState>>} sessionId → 状态（只含读成功的）
 */
export async function fetchChildStates(ctx, sessionIds) {
  /** @type {Map<string, ChildState>} */
  const states = new Map();
  await Promise.all(
    sessionIds.map(async (sessionId) => {
      try {
        const result = await ctx.sessions.readSession({ sessionId, view: "summary" });
        const summary = /** @type {{summary?: unknown}} */ (result).summary;
        if (typeof summary !== "object" || summary === null) return;
        const title = /** @type {{title?: unknown}} */ (summary).title;
        const status = /** @type {{status?: unknown}} */ (summary).status;
        const updatedAt = /** @type {{updatedAt?: unknown}} */ (summary).updatedAt;
        states.set(sessionId, {
          sessionId,
          title: typeof title === "string" ? title : "",
          status: typeof status === "string" ? status : "unknown",
          updatedAt: typeof updatedAt === "string" ? updatedAt : null,
        });
      } catch {
        // 子会话已被删除或不可读：跳过，面板不显示这一条。
      }
    }),
  );
  return states;
}

/**
 * 给子会话发消息：子任务在后台独立继续跑，父会话不受影响。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} sessionId 子会话 id
 * @param {string} prompt 消息内容
 * @returns {Promise<void>}
 */
export async function sendToChildSession(ctx, sessionId, prompt) {
  await ctx.sessions.sendToSession({ sessionId, prompt });
}

/**
 * 在主窗口打开子会话：面板点到条目时用，用户可切过去看完整对话。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} sessionId 子会话 id
 * @returns {Promise<void>}
 */
export async function openChildSession(ctx, sessionId) {
  await ctx.sessions.openSession({ sessionId });
}

/**
 * 给子会话发消息：子任务在后台独立继续跑，父会话不受影响。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} sessionId 子会话 id
 * @param {string} prompt 消息内容
 * @returns {Promise<void>}
 */
