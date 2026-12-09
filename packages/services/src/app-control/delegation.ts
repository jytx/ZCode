import type {
  AppSessionRef,
  AppTrustedContext,
  OperationSnapshot,
} from "@zcode/session-control/contracts";
import {
  delegationOperationKey,
  delegationRetryDelayMs,
  resolveDelegationObservationOutcome,
} from "@zcode/session-control/app";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  DELEGATION_REPORT_CLIENT_ID,
  type AppDelegationReceipt,
  type AppDelegationTracker,
  type AppDelegationTrackerDependencies,
  type DelegationEntry,
} from "#src/app-control/delegation/contract.js";
import { createDelegationDelivery } from "#src/app-control/delegation/delivery.js";
import {
  readDelegationExcerpt,
  readDelegationTerminalStatus,
  sleep,
  DELEGATION_TERMINAL_WINDOW_MS,
} from "#src/app-control/delegation/observation.js";

/**
 * 派发回报（规格 0.16）的 Host 接线：登记表与冲刷。
 *
 * 会话类调用方的 createSession / sendToSession 回执通过输出复验后登记；observeAppOperation 订阅被派发
 * 的回合；终态后等派发会话空闲，合并成一条，以客户端类调用方经同一个 facade 的 sendToSession 送回。
 * 终态判定、投递裁决与正文构造是 @zcode/session-control 里的纯函数，这里不做判定。
 *
 * 登记表只存在于 Host 进程内存：Host 退出即丢弃，不落盘、不补发。观察与投递在同目录的
 * observation.ts 与 delivery.ts；facade 上的拦截点在 tracking.ts；共用类型在 contract.ts。
 * 这里的文件都只依赖 contract.ts，彼此不互相引用，依赖方向单一。
 */

export { DELEGATION_REPORT_CLIENT_ID };

export function createAppDelegationTracker(
  deps: AppDelegationTrackerDependencies,
): AppDelegationTracker {
  const logger = createServiceLogger("app-control-delegation");
  const connectionId = `${DELEGATION_REPORT_CLIENT_ID}:${deps.sourceServerId}`;
  const delivery = createDelegationDelivery({
    agent: deps.agent,
    projects: deps.projects,
    logger,
    connectionId,
    deliver: deps.deliver,
  });
  const entries = new Map<string, DelegationEntry>();
  /** 每个派发会话已经通过 WaitSessions 看到终态的操作身份键；对应的登记了结时一并清掉。 */
  const observed = new Map<string, Set<string>>();
  /** 正在冲刷的派发会话：同一派发会话的投递串行，后到的终态由冲刷结束前的最后一遍带走。 */
  const flushing = new Set<string>();
  let settledCounter = 0;

  /** 某个派发会话已到终态的登记，按到达终态的先后排列。 */
  const pendingFor = (dispatcherSessionId: string): DelegationEntry[] =>
    [...entries.values()]
      .filter(
        (entry) => entry.dispatcherSessionId === dispatcherSessionId && entry.outcome !== undefined,
      )
      .sort((left, right) => left.settledOrder - right.settledOrder);

  function markSettled(
    entry: DelegationEntry,
    outcome: NonNullable<DelegationEntry["outcome"]>,
  ): void {
    entry.outcome = outcome;
    entry.settledOrder = ++settledCounter;
    if (flushing.has(entry.dispatcherSessionId)) return;
    flushing.add(entry.dispatcherSessionId);
    void flush(entry.dispatcherSessionId);
  }

  /** 退避用尽仍观察不到终态：子会话还在就回报「状态未知」，不猜完成；已被删除则丢弃。 */
  async function resolveUnobservable(key: string): Promise<void> {
    const entry = entries.get(key);
    if (!entry) return;
    const sessionId = entry.target.sessionId;
    const exists = await deps.projects
      .readTree()
      .then((tree) =>
        tree.tasks.some((task) => task.taskId === sessionId && task.hostId === deps.sourceServerId),
      )
      .catch(() => false);
    const outcome = resolveDelegationObservationOutcome(exists);
    if (outcome.kind === "drop") {
      entries.delete(key);
      logger.info(undefined, "派发回报丢弃：观察不到终态，子会话已不存在", { sessionId });
      return;
    }
    markSettled(entry, { status: outcome.status });
  }

  async function observeEntry(key: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const entry = entries.get(key);
      if (!entry) return;
      const observation = await readDelegationTerminalStatus(
        deps.agent,
        entry.target,
        connectionId,
        DELEGATION_TERMINAL_WINDOW_MS,
      );
      if (observation.kind === "terminal") {
        // 只有 completed 带节选：中断或失败的回合没有可用的最终回复。
        const excerpt =
          observation.terminal.status === "completed"
            ? await readDelegationExcerpt(deps.agent, entry.target.session)
            : undefined;
        if (entries.has(key))
          markSettled(entry, {
            status: observation.terminal.status,
            ...(observation.terminal.reason ? { reason: observation.terminal.reason } : {}),
            ...(excerpt ? { excerpt } : {}),
          });
        return;
      }
      if (observation.kind === "timeout") {
        // 窗口到期仍没有终态：子会话可能只是慢，也不能说它完成了。按「状态未知」回报。
        if (entries.has(key)) markSettled(entry, { status: "unknown" });
        return;
      }
      // 观察流失效（owner 重启、断连、序列缺口）：有界退避重订阅。
      const delay = delegationRetryDelayMs(attempt);
      if (delay === undefined) return resolveUnobservable(key);
      await sleep(delay);
    }
  }

  async function flush(dispatcherSessionId: string): Promise<void> {
    try {
      for (;;) {
        const batch = await delivery.collectBatch({
          pending: () => pendingFor(dispatcherSessionId),
          // 去重事实同样要等派发会话空闲之后再读：冲刷开始时它通常还没被 wait 观察到，
          // 提前取到的是空集合，等待期间 wait 的打标会落进另一份集合而这里看不到，
          // 于是派发会话已经用 WaitSessions 等到的结果仍会被回报一次。
          observedKeys: () => observed.get(dispatcherSessionId) ?? new Set<string>(),
        });
        // 已被 wait 看到的登记就此了结：派发会话已经知道结果，永远不会再投递。
        const observedKeys = observed.get(dispatcherSessionId);
        for (const entry of batch.seenByWait) {
          const key = delegationOperationKey(entry.target);
          entries.delete(key);
          observedKeys?.delete(key);
        }
        if (observedKeys && observedKeys.size === 0) observed.delete(dispatcherSessionId);
        if (batch.reports.length === 0) return;
        await delivery.deliverBatch(batch.reports);
        // 无论成败都移出登记表：Host 不重试投递。
        for (const entry of batch.reports) entries.delete(delegationOperationKey(entry.target));
      }
    } catch (error) {
      logger.warn(undefined, "派发回报冲刷失败", {
        dispatcherSessionId,
        error: error instanceof Error ? error.name : typeof error,
      });
    } finally {
      // 必须与循环结束处在同一段同步代码里清除标记：此后到达的终态一定能重新触发冲刷。
      flushing.delete(dispatcherSessionId);
    }
  }

  function track(context: AppTrustedContext, receipt: AppDelegationReceipt): void {
    try {
      // 只对会话类调用方生效：客户端类（扩展、回报自身）没有可回报的派发会话，也不会自我循环。
      if (context.caller === "client" || !receipt.reportBack || !receipt.accepted) return;
      if (!receipt.session || !receipt.operation) return;
      const dispatcher = context.rootSession;
      // 目标就是派发会话自己时没有可回报的闭环；重试同一请求命中同一条登记。
      if (receipt.session.sessionId === dispatcher.sessionId) return;
      const key = delegationOperationKey(receipt.operation);
      if (entries.has(key)) return;
      entries.set(key, {
        dispatcherSessionId: dispatcher.sessionId,
        dispatcher: { session: dispatcher, sessionId: dispatcher.sessionId, commandId: "inspect" },
        target: {
          session: receipt.session,
          sessionId: receipt.operation.sessionId,
          commandId: receipt.operation.commandId,
        },
        settledOrder: 0,
      });
      void observeEntry(key).catch((error: unknown) => {
        // 观察循环本身出错（不是流失效，流失效已有有界退避）：了结这条登记，不留一条永远不会回报的登记。
        entries.delete(key);
        logger.warn(context.traceId, "派发回报观察失败，已丢弃", {
          error: error instanceof Error ? error.name : typeof error,
        });
      });
    } catch (error) {
      logger.warn(context.traceId, "派发回报登记失败", {
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  function noteObserved(
    context: AppTrustedContext,
    snapshot: OperationSnapshot<AppSessionRef>,
  ): void {
    // 只有派发会话自己的等待算数：别的会话等到这个操作，不代表派发会话已经知道结果。
    if (context.caller === "client") return;
    const key = delegationOperationKey({
      sessionId: snapshot.operation.sessionId,
      commandId: snapshot.operation.commandId,
    });
    const entry = entries.get(key);
    if (!entry || entry.dispatcherSessionId !== context.rootSession.sessionId) return;
    const keys = observed.get(entry.dispatcherSessionId) ?? new Set<string>();
    keys.add(key);
    observed.set(entry.dispatcherSessionId, keys);
  }

  return { track, noteObserved };
}
