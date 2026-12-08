import { isPlainRecord } from "@/ToolCallBlocks/fileSummaryTypes.js";
import type { AssistantWorkRow } from "@/v4/conversationTurnRenderUnits.js";

/**
 * 子会话气泡的数据解析（会话工具设计 0.16）。
 *
 * 气泡挂在本轮回复的尾部，数据来自本轮 CreateSession / ForkSession 的成功回执。运行状态与
 * 最新回复预览不在这里取：那是目录树的实时事实，由气泡组件自己订阅。
 */

/** 本轮派发出去的那个会话；标题与状态不在卡上，渲染时按 sessionId 读目录树。 */
export interface DelegatedSessionCard {
  rowId: number;
  toolCallId: string;
  sessionId: string;
  /** 回执自带的工作区路径；解析目录树时用来核对身份，缺省时只按会话 ID 匹配。 */
  workspacePath?: string;
  /** 目录树解析不到会话时的标题：提示词首行，再回落为短 ID。 */
  fallbackTitle: string;
}

const DELEGATED_SESSION_TOOL_NAMES = new Set(["CreateSession", "ForkSession"]);
const FALLBACK_TITLE_MAX_LENGTH = 80;

/** 派发出新会话的两个工具；结果由回合尾部的子会话气泡呈现。 */
export function isDelegatedSessionToolName(name: string): boolean {
  return DELEGATED_SESSION_TOOL_NAMES.has(name);
}

/**
 * 解析工具结果里的回执 JSON。
 *
 * Anthropic 投影会把紧随工具结果的提醒折叠进最后一个 tool_result
 * （apps/zcode-cli/docs/design/v2/loop/meta-user-context.md），所以正文后面可能跟着
 * "\n\n<system-reminder>"。只剥离这一段尾部，不改写回执本身。
 */
function parseJsonRecord(value: unknown): Record<string, unknown> | undefined {
  const candidate = typeof value === "string" ? parseJsonText(value) : value;
  return isPlainRecord(candidate) ? candidate : undefined;
}

/** 输出预算把大结果转成保存提示或截断文本时解析会失败；失败按「没有回执」处理，不猜。 */
function parseJsonText(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return undefined;
  const reminderIndex = trimmed.indexOf("\n\n<system-reminder>");
  const json = reminderIndex < 0 ? trimmed : trimmed.slice(0, reminderIndex);
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

function readText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readDelegatedSessionReceipt(
  value: unknown,
): { sessionId: string; workspacePath?: string } | undefined {
  const output = parseJsonRecord(value);
  // create 回执的字段是 creation，fork 回执是 status；两者都以 created 表示会话确实建出来了。
  if (!output || (output.creation !== "created" && output.status !== "created")) return undefined;
  const session = isPlainRecord(output.session) ? output.session : undefined;
  const sessionId = readText(session?.sessionId);
  if (!session || !sessionId) return undefined;
  const workspacePath = readText(session.workspacePath);
  return { sessionId, ...(workspacePath ? { workspacePath } : {}) };
}

function shortSessionId(sessionId: string): string {
  return sessionId.length > 20 ? `${sessionId.slice(0, 12)}…${sessionId.slice(-6)}` : sessionId;
}

/** 新会话的默认标题就是首条提示词，所以目录树解析不到时用它回落，与侧栏的默认标题保持一致。 */
function readFallbackTitle(row: AssistantWorkRow, sessionId: string): string {
  const input = row.kind === "toolCall" ? (row.input ?? parseJsonRecord(row.inputText)) : undefined;
  const prompt = readText(isPlainRecord(input) ? input.prompt : undefined);
  const firstLine = prompt
    ?.split(/\r?\n/u)
    .find((line) => line.trim())
    ?.trim();
  if (!firstLine) return shortSessionId(sessionId);
  const codePoints = Array.from(firstLine);
  return codePoints.length > FALLBACK_TITLE_MAX_LENGTH
    ? `${codePoints.slice(0, FALLBACK_TITLE_MAX_LENGTH).join("")}…`
    : firstLine;
}

/** 只收本轮 status==="success" 的 CreateSession / ForkSession；同一会话重复出现时保留最新一次回执。 */
export function resolveDelegatedSessionCards(
  rows: readonly AssistantWorkRow[],
): DelegatedSessionCard[] {
  const cards: DelegatedSessionCard[] = [];
  for (const row of rows) {
    // 失败或被拒绝的调用没有派发出会话，不能凭输入里的提示词捏造一张气泡。
    if (row.kind !== "toolCall" || row.status !== "success") continue;
    if (!isDelegatedSessionToolName(row.toolName)) continue;
    const receipt = readDelegatedSessionReceipt(row.output?.text);
    if (!receipt) continue;
    const previousIndex = cards.findIndex((card) => card.sessionId === receipt.sessionId);
    if (previousIndex >= 0) cards.splice(previousIndex, 1);
    cards.push({
      rowId: row.rowId,
      toolCallId: row.toolCallId,
      ...receipt,
      fallbackTitle: readFallbackTitle(row, receipt.sessionId),
    });
  }
  return cards;
}
