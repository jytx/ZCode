import type {
  AppCreateSessionInput,
  AppSessionControl,
  AppTrustedContext,
  CreateSessionResult,
  OperationFeed,
  OperationSnapshot,
  SendToSessionResult,
} from "@zcode/session-control/contracts";
import type { AppSessionRef } from "@zcode/session-control/contracts";
import { isDelegationTerminal } from "@zcode/session-control/app";
import type {
  AppDelegationReceipt,
  AppDelegationTracker,
} from "#src/app-control/delegation/contract.js";

/**
 * 派发回报在 facade 上的两个拦截点（规格 0.16）。都只是打标与登记，不改变 facade 的输入、
 * 输出与顺序；回报自身以客户端类调用方经过同一个 facade，不会被再次登记。
 */

/** wait 的状态流每出现一个终态快照就给对应登记打标；流本身的内容与顺序不变。 */
export function markDelegationObserved(
  context: AppTrustedContext,
  feed: OperationFeed<AppSessionRef>,
  tracker: AppDelegationTracker,
): OperationFeed<AppSessionRef> {
  const mark = (snapshot: OperationSnapshot<AppSessionRef>) => {
    if (isDelegationTerminal(snapshot.status)) tracker.noteObserved(context, snapshot);
  };
  mark(feed.initial);
  return {
    initial: feed.initial,
    updates: {
      async *[Symbol.asyncIterator]() {
        for await (const update of feed.updates) {
          if (update.type === "snapshot") mark(update.snapshot);
          yield update;
        }
      },
    },
    close: () => feed.close(),
  };
}

function receiptOf(
  reportBack: boolean | undefined,
  result: CreateSessionResult<AppSessionRef> | SendToSessionResult<AppSessionRef>,
  accepted: boolean,
): AppDelegationReceipt {
  return {
    reportBack: reportBack !== false,
    session: result.session,
    operation: result.operation,
    accepted,
  };
}

/** 把 facade 的 createSession / sendToSession 包一层：回执通过核心的输出复验之后才登记回报。 */
export function withAppDelegationTracking(
  control: AppSessionControl,
  tracker: AppDelegationTracker,
): AppSessionControl {
  return {
    ...control,
    async createSession(context, input: AppCreateSessionInput) {
      const result = await control.createSession(context, input);
      tracker.track(
        context,
        receiptOf(
          input.reportBack,
          result,
          result.creation === "created" && result.firstInput === "accepted",
        ),
      );
      return result;
    },
    async sendToSession(context, input) {
      const result = await control.sendToSession(context, input);
      tracker.track(context, receiptOf(input.reportBack, result, result.admission === "accepted"));
      return result;
    },
  };
}
