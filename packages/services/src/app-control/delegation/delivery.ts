import type { DelegationReport, DelegationReportItem } from "@zcode/session-control/app";
import {
  DELEGATION_MERGE_MAX_ITEMS,
  buildDelegationReport,
  selectDelegationReports,
} from "@zcode/session-control/app";
import type { IProjectService } from "#src/project/contract.js";
import type { IZCodeAgentService } from "#src/zcode-agent/zcodeAgent.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { DelegationEntry } from "#src/app-control/delegation/contract.js";
import {
  DELEGATION_DISPATCHER_IDLE_WINDOW_MS,
  observeDelegationDispatcherUntilIdle,
} from "#src/app-control/delegation/observation.js";

/**
 * 派发回报的投递（规格 0.16）：等派发会话空闲、裁决哪些登记要投递、合并成一条并送出。
 * 登记表的增删只属于 tracker；这里只读登记，把「该了结的」与「该投递的」交回去。
 */

export interface DelegationBatch {
  /** 要合并成一条回报的登记，按到达终态的先后排列，最多 DELEGATION_MERGE_MAX_ITEMS 条。 */
  reports: DelegationEntry[];
  /** 已被派发会话的 WaitSessions 看到终态的登记：它已经知道结果，调用方应把它们了结。 */
  seenByWait: DelegationEntry[];
}

export interface DelegationDeliveryDependencies {
  agent: IZCodeAgentService;
  projects: Pick<IProjectService, "readTree">;
  logger: ServiceLogger;
  connectionId: string;
  /** 以客户端类调用方把回报送回派发会话；失败只记日志，不重试。 */
  deliver(report: DelegationReport, dispatcherSessionId: string): Promise<void>;
}

export interface DelegationDelivery {
  /**
   * 取一批待投递的登记。pending 与 observedKeys 都在等派发会话空闲**之后**才求值：
   * 等待期间可能又有终态到达，也可能又有 wait 观察到终态——后者是去重的事实来源，
   * 提前求值拿到的是空集合，等到的结果会被重复回报一次。
   * 没有待回报的登记时不等，直接返回空批。
   */
  collectBatch(input: {
    pending: () => DelegationEntry[];
    /** 已投递会话通过 WaitSessions 看到终态的操作身份键。 */
    observedKeys: () => ReadonlySet<string>;
  }): Promise<DelegationBatch>;
  /** 投递一批；不修改登记表，由调用方在返回后把这批移出。 */
  deliverBatch(batch: readonly DelegationEntry[]): Promise<void>;
}

/**
 * 等派发会话当前回合结束。
 *
 * 观察窗口覆盖 WaitSessions 的最长等待：父会话还在 wait 时它正占着回合，投递必须等它这一轮
 * 结束——那时 wait 一定已经观察到终态，回报也就不会与它重复。观察不到（断连、重启）时不猜它
 * 空闲：照常投递，目标由 facade 复验，忙则由 CLI 排队。
 */
async function waitForDispatcherIdle(
  deps: DelegationDeliveryDependencies,
  dispatcher: DelegationEntry["dispatcher"],
): Promise<void> {
  await observeDelegationDispatcherUntilIdle(
    deps.agent,
    dispatcher,
    deps.connectionId,
    DELEGATION_DISPATCHER_IDLE_WINDOW_MS,
  );
}

/** 标题取投递时的当前值：派发到回报之间用户可能改过名。读不到目录时正文回落为会话 ID。 */
async function readTitles(
  deps: DelegationDeliveryDependencies,
  sessions: readonly string[],
): Promise<Map<string, string>> {
  const wanted = new Set(sessions);
  return deps.projects
    .readTree()
    .then(
      (tree) =>
        new Map(
          tree.tasks
            .filter((task) => wanted.has(task.taskId))
            .map((task) => [task.taskId, task.title]),
        ),
    )
    .catch(() => new Map<string, string>());
}

export function createDelegationDelivery(deps: DelegationDeliveryDependencies): DelegationDelivery {
  return {
    async collectBatch({ pending, observedKeys }) {
      // 没有待回报的登记就不去订阅派发会话。
      const before = pending();
      if (before.length === 0) return { reports: [], seenByWait: [] };
      // 投递一律推迟到派发会话当前回合结束之后：它若正守着 WaitSessions，终态那一帧可能还在路上。
      await waitForDispatcherIdle(deps, before[0]!.dispatcher);
      // 等待期间可能又有终态到达，也可能 wait 刚观察到某个操作的终态；所以等完再取。
      // 裁决按操作身份做，再按对象身份映射回登记。
      const waiting = pending();
      const unobserved = new Set(
        selectDelegationReports(
          waiting.map((entry) => entry.target),
          observedKeys(),
        ),
      );
      return {
        reports: waiting
          .filter((entry) => unobserved.has(entry.target))
          .slice(0, DELEGATION_MERGE_MAX_ITEMS),
        // 超出单批上限的登记既不投递也不了结，留给冲刷循环的下一批。
        seenByWait: waiting.filter((entry) => !unobserved.has(entry.target)),
      };
    },
    async deliverBatch(batch) {
      const dispatcherSessionId = batch[0]!.dispatcherSessionId;
      const titles = await readTitles(
        deps,
        batch.map((entry) => entry.target.sessionId),
      );
      const items: DelegationReportItem[] = [];
      for (const entry of batch) {
        const outcome = entry.outcome;
        if (!outcome) continue;
        items.push({
          sessionId: entry.target.sessionId,
          commandId: entry.target.commandId,
          title: titles.get(entry.target.sessionId) ?? "",
          status: outcome.status,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
          ...(outcome.excerpt ? { excerpt: outcome.excerpt } : {}),
        });
      }
      const report = buildDelegationReport(items);
      if (!report) return;
      // 日志只记身份与状态：节选与标题是用户数据，不进日志。
      const summary = {
        dispatcherSessionId,
        operations: items.map((item) => [item.sessionId, item.status]),
      };
      try {
        await deps.deliver(report, dispatcherSessionId);
        deps.logger.info(undefined, "派发回报已投递", summary);
      } catch (error) {
        // Host 不重试投递：失败即丢弃；同一身份的重试由 CommandInbox 按 duplicate 吸收。
        deps.logger.warn(undefined, "派发回报投递失败，已丢弃", {
          ...summary,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    },
  };
}
