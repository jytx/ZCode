import { z } from "zod";
import { workspaceRefSchema } from "#src/extension-host/slots.js";

// 辅助对话历史回访与原生重开（docs/plugins/extension-host.md §19）。
// 仅面向本机桌面 Host 的扩展能力；路径与归属统一由 Window Host 从本地 SQLite 权威补全。

const sessionIdSchema = z.string().min(1).max(200);

/** 单次列出历史辅助对话的最大条数。 */
export const SELECTION_SIDE_CHAT_LIST_MAX_LIMIT = 200;
/** 单次列出历史辅助对话的默认条数。 */
export const SELECTION_SIDE_CHAT_LIST_DEFAULT_LIMIT = 50;

/** 查询本地已持久化辅助对话列表的入参。 */
export const listSelectionSideChatsInputSchema = z.strictObject({
  /** 仅列出指定父会话名下的辅助对话；省略时列出本机全部未删除的辅助对话。 */
  parentSessionId: sessionIdSchema.optional(),
  /** 是否包含尚未发送过可见消息的空辅助对话；缺省为 false。 */
  includeEmpty: z.boolean().optional(),
  /** 最多返回的条数（1..200），缺省 50。 */
  limit: z.number().int().min(1).max(SELECTION_SIDE_CHAT_LIST_MAX_LIMIT).optional(),
});
export type ListSelectionSideChatsInput = z.infer<typeof listSelectionSideChatsInputSchema>;

/** 单条已持久化辅助对话的只读摘要。 */
export const selectionSideChatSummarySchema = z.strictObject({
  childSessionId: sessionIdSchema,
  parentSessionId: sessionIdSchema,
  parentTitle: z.string(),
  workspace: workspaceRefSchema,
  /** 首条可见 user 消息的纯文本摘要（剥离 # userselect 结构块；空对话为空串）。 */
  firstQuestion: z.string(),
  /** 末条可见消息的简短预览（空对话时省略）。 */
  lastMessagePreview: z.string().optional(),
  /** 非隐藏（非 model-only / 非 uiVisibility=hidden）的可见消息条数。 */
  visibleMessageCount: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type SelectionSideChatSummary = z.infer<typeof selectionSideChatSummarySchema>;

export const listSelectionSideChatsResultSchema = z.strictObject({
  items: z.array(selectionSideChatSummarySchema),
});
export type ListSelectionSideChatsResult = z.infer<typeof listSelectionSideChatsResultSchema>;

/** 请 Renderer 在右侧 Side Pane 以原生标签页重新打开已有辅助对话的入参。 */
export const workbenchOpenSelectionSideChatInputSchema = z.strictObject({
  parentSessionId: sessionIdSchema,
  childSessionId: sessionIdSchema,
});
export type WorkbenchOpenSelectionSideChatInput = z.infer<
  typeof workbenchOpenSelectionSideChatInputSchema
>;
