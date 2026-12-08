import { CircleAlertIcon, CircleXIcon, LoaderCircle, MessageCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { memo, useCallback } from "react";
import { TID_DELEGATED_SESSION_BUBBLE } from "@zcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import { requestTaskNavigation } from "@/store/zcodeSessionStoreNavigation.js";
import {
  getTaskListAttention,
  getTaskListRowActivity,
  isTaskListRowRunning,
} from "@/v4/taskListRowActivity.js";
import type { ProjectTask } from "@/project-sidebar/contract.js";
import { useOptionalProjectDirectory } from "@/project-sidebar/ProjectDirectoryProvider.js";
import { findProjectTaskById } from "@/project-sidebar/view.js";
import type { DelegatedSessionCard } from "./cards.js";

/**
 * 子会话气泡（会话工具设计 0.16）：挂在派发那一轮回复的尾部，一回合尾结果卡的形式呈现
 * 本轮派发出去的会话。图标即状态，第二行是最新回复预览，整卡可点，跳到子会话。
 *
 * 状态与预览是目录树（侧栏的跨项目权威任务列表）的实时事实，所以这里按 sessionId 订阅目录树，
 * 不往会话行里另存一份；父会话不动，子会话跑完，气泡自己从转圈变成静态气泡。
 */

/** 图标即状态。等处理优先于运行中：子会话停在审批或提问上时回合仍在跑，但用户能做的是去处理它。 */
type DelegatedSessionState =
  | "unresolved"
  | "idle"
  | "running"
  | "permission"
  | "userInput"
  | "failed";

interface DelegatedSessionVisual {
  icon: LucideIcon;
  iconClassName: string;
  spinning: boolean;
  /** 该状态的状态词；idle 与 unresolved 没有状态词，只靠图标。 */
  labelId: string | undefined;
}

const STATE_VISUALS: Record<DelegatedSessionState, DelegatedSessionVisual> = {
  // 解析不到会话时不猜状态（已删除、嵌入 pane 没有目录 owner），只保留静态气泡。
  unresolved: {
    icon: MessageCircle,
    iconClassName: "text-foreground-subtlest",
    spinning: false,
    labelId: undefined,
  },
  idle: {
    icon: MessageCircle,
    iconClassName: "text-foreground-subtle",
    spinning: false,
    labelId: undefined,
  },
  running: {
    icon: LoaderCircle,
    iconClassName: "text-foreground-subtle",
    spinning: true,
    labelId: "conversation.delegatedSession.running",
  },
  permission: {
    icon: CircleAlertIcon,
    iconClassName: "text-warning",
    spinning: false,
    labelId: "conversation.delegatedSession.awaitingApproval",
  },
  userInput: {
    icon: CircleAlertIcon,
    iconClassName: "text-warning",
    spinning: false,
    labelId: "conversation.delegatedSession.awaitingInput",
  },
  failed: {
    icon: CircleXIcon,
    iconClassName: "text-destructive",
    spinning: false,
    labelId: "conversation.delegatedSession.failed",
  },
};

/** 与定时任务、闲时任务两张回合尾结果卡同一层级的卡面。 */
const BUBBLE_SURFACE_CLASS =
  "my-1 flex w-full items-center gap-3 rounded-xl border border-border/70 bg-card/70 px-3 py-2.5 shadow-sm backdrop-blur-sm";

function resolveDelegatedSessionState(task: ProjectTask | undefined): DelegatedSessionState {
  if (!task) return "unresolved";
  const attention = getTaskListAttention(task);
  if (attention) return attention.kind;
  if (isTaskListRowRunning(task)) return "running";
  return task.status === "error" ? "failed" : "idle";
}

/**
 * 第二行文字。等处理与失败时状态词优先：此时的预览多半停在提问或报错之前的旧回复，状态才是
 * 用户要看的；运行中与已结束时优先显示最新回复预览，没有预览才退回状态词。
 *
 * 导出是为了让浏览器验收夹具复用同一份判定与同一份文案，而不是在夹具里另写一套。
 */
export function resolveDelegatedSessionDetail(
  state: DelegatedSessionState,
  preview: string | undefined,
  intl: IntlInstance,
): { text: string; className: string } | undefined {
  const labelId = STATE_VISUALS[state].labelId;
  const label = labelId ? intl.formatMessage({ id: labelId }) : undefined;
  const statusFirst = state === "permission" || state === "userInput" || state === "failed";
  const previewText = preview?.trim();
  if (!statusFirst && previewText)
    return { text: previewText, className: "text-foreground-subtle" };
  if (!label) return undefined;
  const className =
    state === "permission" || state === "userInput"
      ? "text-warning"
      : state === "failed"
        ? "text-destructive"
        : "text-foreground-subtle";
  return { text: label, className };
}

/**
 * 气泡的纯展示层：状态决定图标与第二行文字，标题与预览由调用方给。
 *
 * 与目录树无关，所以浏览器验收夹具可以直接渲染它来核对各状态的形态；生产路径由
 * DelegatedSessionBubble 从目录树取事实后交给这里。
 */
export const DelegatedSessionBubbleView = memo(function DelegatedSessionBubbleView({
  sessionId,
  title,
  state,
  detail,
  onOpen,
}: {
  sessionId: string;
  title: string;
  state: DelegatedSessionState;
  /** 第二行文字；缺省时不渲染第二行。 */
  detail?: { text: string; className: string };
  /** 缺省表示不可点击（目录树解析不到会话时）。 */
  onOpen?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const visual = STATE_VISUALS[state];
  const Icon = visual.icon;
  const content = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface">
        <Icon className={cn("size-4", visual.iconClassName, visual.spinning && "animate-spin")} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui-base font-medium text-foreground">{title}</span>
        {detail ? (
          <span className={cn("mt-0.5 block truncate text-ui-base", detail.className)}>
            {detail.text}
          </span>
        ) : null}
      </span>
    </>
  );

  if (!onOpen) {
    return (
      <div
        className={BUBBLE_SURFACE_CLASS}
        title={title}
        data-testid={TID_DELEGATED_SESSION_BUBBLE}
        data-delegated-session-state={state}
      >
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      title={intl.formatMessage({ id: "conversation.delegatedSession.open" }, { title })}
      data-testid={TID_DELEGATED_SESSION_BUBBLE}
      data-delegated-session-id={sessionId}
      data-delegated-session-state={state}
      className={cn(
        BUBBLE_SURFACE_CLASS,
        "cursor-pointer text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
      )}
    >
      {content}
    </button>
  );
});

export const DelegatedSessionBubble = memo(function DelegatedSessionBubble({
  card,
}: {
  card: DelegatedSessionCard;
}) {
  const { intl } = useZCodeIntl();
  const directory = useOptionalProjectDirectory();
  const matched = directory ? findProjectTaskById(directory.tree.tasks, card.sessionId) : undefined;
  // 回执带了工作区路径时必须与目录树一致：同一个 id 落在别处就不是这个会话。宁可不可点，
  // 也不把「打不开」变成了「打开了别的会话」。
  const task =
    matched && (!card.workspacePath || matched.workspacePath === card.workspacePath)
      ? matched
      : undefined;
  const state = resolveDelegatedSessionState(task);
  const detail = resolveDelegatedSessionDetail(
    state,
    task ? getTaskListRowActivity(task)?.lastAssistantPreview : undefined,
    intl,
  );
  const workspacePath = task?.workspacePath;
  const workspaceIdentity = task?.workspaceIdentity;
  const handleOpen = useCallback(() => {
    if (!workspacePath) return;
    requestTaskNavigation({
      taskId: card.sessionId,
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    });
  }, [card.sessionId, workspaceIdentity, workspacePath]);

  return (
    <DelegatedSessionBubbleView
      sessionId={card.sessionId}
      title={task?.title || card.fallbackTitle}
      state={state}
      {...(detail ? { detail } : {})}
      {...(task ? { onOpen: handleOpen } : {})}
    />
  );
});

/** 回合尾的子会话气泡列表；只要本轮出现成功的 CreateSession/ForkSession 回执就立即渲染，不等父会话回复结束，空列表不占位。 */
export function DelegatedSessionTurnCards({ cards }: { cards: readonly DelegatedSessionCard[] }) {
  if (cards.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {cards.map((card) => (
        <DelegatedSessionBubble key={`${card.rowId}:${card.toolCallId}`} card={card} />
      ))}
    </div>
  );
}
