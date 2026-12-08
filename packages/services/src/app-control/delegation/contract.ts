import type {
  AppOperationRef,
  AppSessionRef,
  AppTrustedContext,
  OperationSnapshot,
} from "@zcode/session-control/contracts";
import type { DelegationReport, DelegationReportStatus } from "@zcode/session-control/app";
import type { IProjectService } from "#src/project/contract.js";
import type { IZCodeAgentService } from "#src/zcode-agent/zcodeAgent.js";

/**
 * 派发回报（规格 0.16）在 Host 侧的共用类型。只放类型与常量，不被同目录的任何文件反向依赖：
 * tracker（上级目录的 delegation.ts）、delivery.ts 与 tracking.ts 都只依赖这里，方向单一、无环。
 */

/** 回报以客户端类调用方投递；clientId 跨 Host 生命周期不变，是幂等键的一部分。 */
export const DELEGATION_REPORT_CLIENT_ID = "delegation-report";

/** 一次派发的回执里与回报有关的部分，由 facade 包装层从 create / send 的回执里取出。 */
export interface AppDelegationReceipt {
  /** 模型没有传 reportBack:false。 */
  reportBack: boolean;
  session?: AppSessionRef;
  operation?: { sessionId: string; commandId: string };
  /** 首条输入或这条消息确实被 owner 接纳；未接纳的操作没有可观察的回合。 */
  accepted: boolean;
}

export interface AppDelegationTracker {
  /** 不抛错：登记是派发的附带行为，不能让已经成功的回执失败。 */
  track(context: AppTrustedContext, receipt: AppDelegationReceipt): void;
  /** wait 的状态流每出现一个终态快照就调用；只对派发会话自己的等待生效。 */
  noteObserved(context: AppTrustedContext, snapshot: OperationSnapshot<AppSessionRef>): void;
}

export interface AppDelegationTrackerDependencies {
  sourceServerId: string;
  agent: IZCodeAgentService;
  projects: Pick<IProjectService, "readTree">;
  /** 以客户端类调用方把回报送回派发会话；失败只记日志，不重试。 */
  deliver(report: DelegationReport, dispatcherSessionId: string): Promise<void>;
}

/** 一条登记：谁派发了哪个会话的哪一回合，以及它到终态后的结论。 */
export interface DelegationEntry {
  dispatcherSessionId: string;
  /** 派发会话的地址，用来观察它是否空闲；commandId 只是占位，不对应任何命令。 */
  dispatcher: AppOperationRef;
  /** 被派发的操作：子会话与命令身份。 */
  target: AppOperationRef;
  /** 到达终态的先后序号；合并回报按它排序，最先到达的会话作为这条输入的来源。 */
  settledOrder: number;
  /** 终态结论；缺省表示仍在观察。 */
  outcome?: { status: DelegationReportStatus; reason?: string; excerpt?: string };
}
