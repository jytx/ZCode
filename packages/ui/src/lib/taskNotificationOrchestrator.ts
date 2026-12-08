import type { TaskNotificationPayload } from "@zcode/shared";
import type {
  ConversationSnapshot,
  PendingInteraction,
  SessionPhase,
  SessionSummary,
  UserInputRequestPayload,
} from "@zcode/shared/zcode-protocol-v4";
import type { IntlInstance } from "@/i18n/index.js";

type FormatMessage = IntlInstance["formatMessage"];

function terminalStatusForPhase(
  phase: SessionPhase,
): Extract<TaskNotificationPayload["status"], "completed" | "failed"> | null {
  if (phase === "completedSuccess" || phase === "completedInterrupted") {
    return "completed";
  }
  if (phase === "error") {
    return "failed";
  }
  return null;
}

function taskTitleBody(
  title: string,
  fallbackMessageId: string,
  formatMessage: FormatMessage,
): string {
  const trimmedTitle = title.trim();
  if (trimmedTitle) {
    return formatMessage({ id: "notification.taskWithTitle" }, { title: trimmedTitle });
  }
  return formatMessage({ id: fallbackMessageId });
}

function terminalPayloadForSession(
  session: SessionSummary,
  status: Extract<TaskNotificationPayload["status"], "completed" | "failed">,
  formatMessage: FormatMessage,
): TaskNotificationPayload {
  if (status === "completed") {
    return {
      taskId: session.sessionId,
      status,
      title: formatMessage({ id: "notification.completed" }),
      body: taskTitleBody(session.title, "notification.completedBody", formatMessage),
    };
  }

  return {
    taskId: session.sessionId,
    status,
    title: formatMessage({ id: "notification.error" }),
    body: taskTitleBody(session.title, "notification.error", formatMessage),
  };
}

export function collectTerminalTaskNotificationPayloads(params: {
  previousBySessionId: ReadonlyMap<string, SessionSummary>;
  sessions: readonly SessionSummary[];
  formatMessage: FormatMessage;
}): TaskNotificationPayload[] {
  const payloads: TaskNotificationPayload[] = [];
  for (const session of params.sessions) {
    const status = terminalStatusForPhase(session.phase);
    if (!status) continue;

    const previous = params.previousBySessionId.get(session.sessionId);
    if (!previous) continue;

    const previousStatus = terminalStatusForPhase(previous.phase);
    if (previousStatus === status) continue;

    payloads.push(terminalPayloadForSession(session, status, params.formatMessage));
  }
  return payloads;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlanApprovalInteraction(payload: UserInputRequestPayload): boolean {
  if (payload.toolName === "ExitPlanMode") {
    return true;
  }
  if (!isPlainRecord(payload.schema)) {
    return false;
  }
  return (
    payload.schema.interaction === "plan_approval" || payload.schema.toolName === "ExitPlanMode"
  );
}

function pendingInteractionPayload(params: {
  snapshot: ConversationSnapshot;
  interaction: PendingInteraction;
  formatMessage: FormatMessage;
}): TaskNotificationPayload | null {
  const { snapshot, interaction, formatMessage } = params;
  const requestId = interaction.interactionId;
  const taskId = snapshot.sessionId;
  const taskTitle = snapshot.meta.title;

  // workspace Hook review 的唯一入口是 Settings；不得把它伪装成
  // permission/elicitation 系统通知。
  if (interaction.payload.kind === "workspaceHookReview") {
    return null;
  }
  if (interaction.payload.kind === "pluginInstall") {
    return {
      taskId,
      status: "elicitation_request",
      requestId,
      title: formatMessage({ id: "plugin.discovery.confirmTitle" }),
      body: interaction.payload.reason,
    };
  }

  if (interaction.payload.kind === "permission") {
    return {
      taskId,
      status: "permission_request",
      requestId,
      title: formatMessage({ id: "notification.permissionRequired" }),
      body:
        interaction.payload.summary.trim() ||
        taskTitleBody(taskTitle, "notification.permissionRequired", formatMessage),
    };
  }

  if (isPlanApprovalInteraction(interaction.payload)) {
    return {
      taskId,
      status: "elicitation_request",
      requestId,
      title: formatMessage({ id: "notification.planApprovalRequired" }),
      body: formatMessage({ id: "notification.planApprovalBody" }),
    };
  }

  return {
    taskId,
    status: "elicitation_request",
    requestId,
    title: formatMessage({ id: "notification.inputRequired" }),
    body:
      interaction.payload.prompt.trim() ||
      taskTitleBody(taskTitle, "notification.inputRequired", formatMessage),
  };
}

export function collectPendingInteractionNotificationPayloads(params: {
  snapshot: ConversationSnapshot;
  seenRequestIds: ReadonlySet<string>;
  formatMessage: FormatMessage;
}): TaskNotificationPayload[] {
  return params.snapshot.pendingInteractions
    .filter((interaction) => !params.seenRequestIds.has(interaction.interactionId))
    .flatMap((interaction) => {
      const payload = pendingInteractionPayload({
        snapshot: params.snapshot,
        interaction,
        formatMessage: params.formatMessage,
      });
      return payload ? [payload] : [];
    });
}

/** 会话索引里代表一次阻塞请求的最小事实：种类、可点的请求身份与轻量工具名。 */
interface SessionAttention {
  kind: "permission" | "userInput";
  requestId?: string;
  toolName?: string;
}

/**
 * 索引只带计数与一个代表交互（快照顺序里第一个 permission / userInput / pluginInstall），
 * 和用户点进去后弹窗先显示的是同一个。workspaceHookReview 不计入索引，不会到这里。
 */
function sessionAttentionOf(session: SessionSummary): SessionAttention | null {
  if (session.pendingInteraction) {
    const { interactionId, kind, toolName } = session.pendingInteraction;
    return {
      kind,
      ...(interactionId ? { requestId: interactionId } : {}),
      ...(toolName ? { toolName } : {}),
    };
  }
  const summary = session.pendingInteractionSummary;
  if (!summary || summary.permissionCount + summary.userInputCount === 0) return null;
  return { kind: summary.userInputCount > 0 ? "userInput" : "permission" };
}

function indexPendingPayloadForSession(
  session: SessionSummary,
  attention: SessionAttention,
  formatMessage: FormatMessage,
): TaskNotificationPayload {
  const base = {
    taskId: session.sessionId,
    ...(attention.requestId ? { requestId: attention.requestId } : {}),
  };
  if (attention.kind === "permission")
    return {
      ...base,
      status: "permission_request",
      title: formatMessage({ id: "notification.permissionRequired" }),
      // 索引不带权限摘要或问题原文，正文只能落到任务标题；详情点进会话后由弹窗承接。
      body: taskTitleBody(session.title, "notification.permissionRequired", formatMessage),
    };
  if (attention.toolName === "ExitPlanMode")
    return {
      ...base,
      status: "elicitation_request",
      title: formatMessage({ id: "notification.planApprovalRequired" }),
      body: formatMessage({ id: "notification.planApprovalBody" }),
    };
  return {
    ...base,
    status: "elicitation_request",
    title: formatMessage({ id: "notification.inputRequired" }),
    body: taskTitleBody(session.title, "notification.inputRequired", formatMessage),
  };
}

/**
 * 后台会话的阻塞请求：只看「从无到有」这条边沿。已打开的会话由会话快照那条链路负责（带权限摘要
 * 或问题原文），调用方用 isCoveredBySnapshot 把它们排除在外，两条链路不会对同一个请求各发一次。
 */
export function collectPendingInteractionTaskNotificationPayloads(params: {
  previousBySessionId: ReadonlyMap<string, SessionSummary>;
  sessions: readonly SessionSummary[];
  isCoveredBySnapshot: (sessionId: string) => boolean;
  formatMessage: FormatMessage;
}): TaskNotificationPayload[] {
  const payloads: TaskNotificationPayload[] = [];
  for (const session of params.sessions) {
    const attention = sessionAttentionOf(session);
    const previous = params.previousBySessionId.get(session.sessionId);
    // 首次出现的会话只作基线：启动、重连或新出现的会话不补发存量的阻塞请求。
    if (!attention || !previous || sessionAttentionOf(previous)) continue;
    if (params.isCoveredBySnapshot(session.sessionId)) continue;
    payloads.push(indexPendingPayloadForSession(session, attention, params.formatMessage));
  }
  return payloads;
}
