import type {
  AppOperationRef,
  AppSessionRef,
  OperationFeed,
  OperationSnapshot,
} from "@zcode/session-control/contracts";
import {
  DELEGATION_EXCERPT_MAX_LENGTH,
  isDelegationDispatcherBusy,
  isDelegationTerminal,
  truncateDelegationExcerpt,
  type DelegationTerminalStatus,
} from "@zcode/session-control/app";
import type { IZCodeAgentService } from "#src/zcode-agent/zcodeAgent.js";
import {
  observeAppConversation,
  observeAppOperation,
  type AppConversationObservation,
} from "#src/app-control/observation.js";

/**
 * 派发回报用到的三个只读观察原语（规格 0.16）。都用独立连接订阅或走持久只读接口，不替换桌面的
 * continuous 与手机的 replayable 订阅；终态与忙碌的判定本身是 @zcode/session-control 的纯函数。
 */

/**
 * 观察窗口上限（毫秒）。
 *
 * 子会话的终态窗口要容得下一条长回合；派发会话的空闲窗口必须覆盖 WaitSessions 的最长等待
 * （300 秒），否则父会话还在 wait 时投递就会与 wait 观察到同一终态，造成重复回报。
 */
export const DELEGATION_TERMINAL_WINDOW_MS = 30 * 60_000;
export const DELEGATION_DISPATCHER_IDLE_WINDOW_MS = 300_000;

export interface DelegationTerminal {
  status: DelegationTerminalStatus;
  reason?: string;
}

/**
 * 一次终态观察的结果。
 *
 * - terminal：观察到终态。
 * - invalidated：观察流失效（owner 重启、断连、序列缺口）——可以退避重订阅。
 * - timeout：窗口到期仍无终态——子会话可能只是慢，不能当成失效，也不猜完成。
 */
export type DelegationTerminalObservation =
  | { kind: "terminal"; terminal: DelegationTerminal }
  | { kind: "invalidated" }
  | { kind: "timeout" };

type SessionMessage = Awaited<ReturnType<IZCodeAgentService["readSessionMessages"]>>[number];

/** 退避重订阅之间的等待；调用方已先用 delegationRetryDelayMs 判过次数上限。 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 读节选时取最近几条消息：回合尾部通常是「工具结果 + 最终回复」一到两条。 */
const EXCERPT_MESSAGE_WINDOW = 6;

function hasAssistantText(message: SessionMessage): boolean {
  return (
    message.info.role === "assistant" &&
    message.parts.some((part) => part.type === "text" && part.text.trim())
  );
}

function terminalOf(snapshot: OperationSnapshot<AppSessionRef>): DelegationTerminal {
  // 调用方已用 isDelegationTerminal 判过；这里只把收窄后的状态与原因码整理成一个对象。
  const status = snapshot.status;
  if (!isDelegationTerminal(status)) throw new Error("Snapshot is not terminal");
  return { status, ...(snapshot.reason ? { reason: snapshot.reason } : {}) };
}

/** 到期即中止的信号：观察窗口不是靠时间猜测，而是真的停掉这次订阅。 */
function windowSignal(windowMs: number): { signal: AbortSignal; close: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), windowMs);
  return { signal: controller.signal, close: () => clearTimeout(timer) };
}

/**
 * 读被派发回合的终态。
 *
 * 首帧常是 unknown（回合还没落进尾窗、或 ACK 只证明曾被接纳），这不是失败：继续读后续帧，
 * 终态会随回合收口出现。只有观察流失效才允许退避重订阅；窗口到期则如实报告「还没观察到终态」。
 */
export async function readDelegationTerminalStatus(
  agent: IZCodeAgentService,
  operation: AppOperationRef,
  connectionId: string,
  windowMs: number,
): Promise<DelegationTerminalObservation> {
  const window = windowSignal(windowMs);
  let feed: OperationFeed<AppSessionRef>;
  try {
    feed = await observeAppOperation(agent, operation, window.signal, connectionId);
  } catch {
    window.close();
    return { kind: "invalidated" };
  }
  try {
    if (isDelegationTerminal(feed.initial.status)) {
      return { kind: "terminal", terminal: terminalOf(feed.initial) };
    }
    for await (const update of feed.updates) {
      if (update.type === "invalidated") return { kind: "invalidated" };
      if (isDelegationTerminal(update.snapshot.status)) {
        return { kind: "terminal", terminal: terminalOf(update.snapshot) };
      }
    }
    // 流正常结束却没等到终态：与失效同样处理，可以退避重订阅。
    return { kind: "invalidated" };
  } finally {
    window.close();
    await feed.close().catch(() => undefined);
  }
}

/**
 * 等派发会话当前回合结束：空闲时返回 true，观察到它从忙碌变为空闲也返回 true；观察流失效、
 * 断连或窗口到期时返回 false——此时不能猜它空闲，照常投递，由 CLI 排队兜底。
 */
export async function observeDelegationDispatcherUntilIdle(
  agent: IZCodeAgentService,
  dispatcher: AppOperationRef,
  connectionId: string,
  windowMs: number,
): Promise<boolean> {
  const window = windowSignal(windowMs);
  let feed: AppConversationObservation;
  try {
    feed = await observeAppConversation(agent, dispatcher, window.signal, connectionId);
  } catch {
    window.close();
    return false;
  }
  try {
    if (!isDelegationDispatcherBusy(feed.initial.control.phase)) return true;
    for await (const next of feed.updates) {
      if ("invalidated" in next) return false;
      if (!isDelegationDispatcherBusy(next.control.phase)) return true;
    }
    return false;
  } finally {
    window.close();
    await feed.close().catch(() => undefined);
  }
}

/** 子会话最后一条有正文的助手回复。读取失败或没有正文只丢节选，不丢回报。 */
export async function readDelegationExcerpt(
  agent: Pick<IZCodeAgentService, "readSessionMessages">,
  session: AppSessionRef,
): Promise<string | undefined> {
  try {
    // 默认方向返回最近的历史窗口（时间顺序），要求会话仍有活跃 owner；终态刚到时它一定在。
    const messages = await agent.readSessionMessages({
      workspacePath: session.workspacePath,
      ...(session.workspaceIdentity ? { workspaceIdentity: session.workspaceIdentity } : {}),
      sessionId: session.sessionId,
      direction: "backward",
      limit: EXCERPT_MESSAGE_WINDOW,
    });
    const text = messages
      .findLast(hasAssistantText)
      ?.parts.filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      .trim();
    return text ? truncateDelegationExcerpt(text, DELEGATION_EXCERPT_MAX_LENGTH) : undefined;
  } catch {
    return undefined;
  }
}
