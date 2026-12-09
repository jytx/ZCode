// 辅助对话历史视图模型与文案（纯函数模块，无 IO 与副作用）。

import { parseInlineMarkdown, segmentsToPlainText } from "./markdown.mjs";

/**
 * @typedef {{ workspacePath: string, workspaceIdentity?: string }} WorkspaceRef
 * @typedef {import("./markdown.mjs").InlineSegment} InlineSegment
 * @typedef {{
 *   childSessionId: string,
 *   parentSessionId: string,
 *   parentTitle: string,
 *   workspace: WorkspaceRef,
 *   firstQuestion: string,
 *   lastMessagePreview?: string,
 *   visibleMessageCount: number,
 *   createdAt: number,
 *   updatedAt: number,
 * }} RawSideChatSummary
 * @typedef {{
 *   childSessionId: string,
 *   parentSessionId: string,
 *   parentTitle: string,
 *   workspaceLabel: string,
 *   title: string,
 *   titleSegments: InlineSegment[],
 *   preview: string,
 *   previewSegments: InlineSegment[],
 *   visibleMessageCount: number,
 *   timeText: string,
 *   updatedAt: number,
 *   isCurrentParent: boolean,
 * }} SideChatViewItem
 * @typedef {{
 *   locale: string,
 *   strings: Record<string, string>,
 *   focusedSessionId: string | null,
 *   includeEmpty: boolean,
 *   phase: "loading" | "ready" | "error",
 *   errorCode: string | null,
 *   items: SideChatViewItem[],
 *   counts: { total: number, current: number },
 * }} SideChatViewModel
 */

const STRINGS = {
  zh: {
    title: "辅助对话历史",
    tabCurrent: "当前对话",
    tabAll: "全部对话",
    search: "搜索提问内容、父会话或目录",
    includeEmpty: "显示空对话",
    refresh: "刷新",
    open: "打开",
    opening: "打开中…",
    count: "{n} 条辅助对话",
    msgCount: "{n} 条消息",
    emptyQuestion: "未发送消息的辅助对话",
    loading: "正在读取辅助对话历史…",
    emptyCurrentTitle: "当前对话暂无辅助对话",
    emptyCurrentHint: "在本对话划词提问、使用 /side 或从右侧新建辅助对话后会出现在这里。",
    emptyAllTitle: "还没有保存的辅助对话",
    emptyAllHint: "打开任意主会话发起辅助对话后，这里会自动汇总并支持一键重开。",
    noDraftSession: "当前处于新建草稿页，可切换到「全部对话」查看历史辅助对话。",
    noMatch: "没有匹配的辅助对话",
    needGrant: "需要授予会话权限后才能读取和重开辅助对话。",
    grant: "去授权",
    loadFailed: "读取辅助对话历史失败（{code}）。",
    openFailed: "无法打开该辅助对话：{detail}",
    openParentFailed: "切换到所属主会话失败：{detail}",
    retry: "重试",
    justNow: "刚刚",
    minutesAgo: "{n} 分钟前",
    hoursAgo: "{n} 小时前",
    daysAgo: "{n} 天前",
  },
  en: {
    title: "Side Chat History",
    tabCurrent: "Current chat",
    tabAll: "All chats",
    search: "Search question, parent chat, or folder",
    includeEmpty: "Show empty",
    refresh: "Refresh",
    open: "Open",
    opening: "Opening…",
    count: "{n} side chats",
    msgCount: "{n} messages",
    emptyQuestion: "Empty side chat",
    loading: "Loading side chat history…",
    emptyCurrentTitle: "No side chats in this conversation",
    emptyCurrentHint:
      "Side chats started from selection, /side, or the side pane will appear here.",
    emptyAllTitle: "No saved side chats yet",
    emptyAllHint: "Start a side chat from any conversation to find and reopen it here.",
    noDraftSession: "You are on a draft composer. Switch to All chats to browse saved side chats.",
    noMatch: "No matching side chats",
    needGrant: "Session permission is required to read and reopen side chats.",
    grant: "Authorize",
    loadFailed: "Failed to load side chat history ({code}).",
    openFailed: "Could not open side chat: {detail}",
    openParentFailed: "Could not switch to parent conversation: {detail}",
    retry: "Retry",
    justNow: "Just now",
    minutesAgo: "{n}m ago",
    hoursAgo: "{n}h ago",
    daysAgo: "{n}d ago",
  },
};

/**
 * 归一化语言键。
 * @param {string | null | undefined} locale
 * @returns {"zh" | "en"}
 */
export function resolveLang(locale) {
  return typeof locale === "string" && locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

/**
 * 提取路径末段作为紧凑工作区名。
 * @param {string} workspacePath
 * @returns {string}
 */
export function extractWorkspaceLabel(workspacePath) {
  const normalized = workspacePath.replace(/[\\/]+$/u, "");
  if (!normalized) return workspacePath;
  const parts = normalized.split(/[\\/]/u);
  return parts[parts.length - 1] || normalized;
}

/**
 * 格式化相对时间文案。
 * @param {number} timestampMs
 * @param {number} nowMs
 * @param {Record<string, string>} strings
 * @returns {string}
 */
export function formatRelativeTime(timestampMs, nowMs, strings) {
  const diffMs = Math.max(0, nowMs - timestampMs);
  const minuteMs = 60 * 1000;
  const hourMs = 60 * minuteMs;
  const dayMs = 24 * hourMs;
  if (diffMs < minuteMs) return strings.justNow;
  if (diffMs < hourMs) {
    return strings.minutesAgo.replace("{n}", String(Math.floor(diffMs / minuteMs)));
  }
  if (diffMs < dayMs) {
    return strings.hoursAgo.replace("{n}", String(Math.floor(diffMs / hourMs)));
  }
  const days = Math.floor(diffMs / dayMs);
  if (days <= 30) {
    return strings.daysAgo.replace("{n}", String(days));
  }
  const date = new Date(timestampMs);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 将宿主返回的原始辅助对话摘要组装为页面可直接渲染的视图模型。
 * @param {{
 *   locale: string,
 *   focusedSessionId: string | null,
 *   includeEmpty: boolean,
 *   phase: "loading" | "ready" | "error",
 *   errorCode: string | null,
 *   rawItems: readonly RawSideChatSummary[],
 *   nowMs: number,
 * }} input
 * @returns {SideChatViewModel}
 */
export function buildSideChatViewModel(input) {
  const lang = resolveLang(input.locale);
  const strings = STRINGS[lang];
  const items = input.rawItems.map((raw) => {
    const title = raw.firstQuestion.trim() || strings.emptyQuestion;
    const rawPreview = raw.lastMessagePreview?.trim() || "";
    const preview = rawPreview && rawPreview !== title ? rawPreview : "";
    return {
      childSessionId: raw.childSessionId,
      parentSessionId: raw.parentSessionId,
      parentTitle: raw.parentTitle || raw.parentSessionId,
      workspaceLabel: extractWorkspaceLabel(raw.workspace.workspacePath),
      title,
      // 标题与预览都按行内 Markdown 渲染：助手的回答里常带加粗与行内代码，
      // 直接显示原文会让界面出现 ** 与反引号。片段在扩展进程算好，页面只映射成 DOM。
      titleSegments: parseInlineMarkdown(title),
      preview,
      previewSegments: preview ? parseInlineMarkdown(preview) : [],
      visibleMessageCount: raw.visibleMessageCount,
      timeText: formatRelativeTime(raw.updatedAt, input.nowMs, strings),
      updatedAt: raw.updatedAt,
      isCurrentParent:
        input.focusedSessionId !== null && raw.parentSessionId === input.focusedSessionId,
    };
  });
  const currentCount = items.reduce((count, item) => count + (item.isCurrentParent ? 1 : 0), 0);
  return {
    locale: input.locale,
    strings,
    focusedSessionId: input.focusedSessionId,
    includeEmpty: input.includeEmpty,
    phase: input.phase,
    errorCode: input.errorCode,
    items,
    counts: {
      total: items.length,
      current: currentCount,
    },
  };
}

/**
 * 把片段还原成纯文本（搜索过滤用；搜索要匹配正文，不该被标记符影响）。
 * @param {readonly InlineSegment[]} segments
 * @returns {string}
 */
export { segmentsToPlainText };
