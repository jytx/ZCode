// 面板文案：中文与英文两套，随宿主语言切换。放在扩展进程而不是页面里——
// 沙箱页面是单文件（宿主只提供 entry 一个资源），行数预算紧张，不背着两套语言表。
//
// 分三段：common 是两个面板共用的，subtasks / subagents 是各面板自己的变体
// （标题与「刷新」按钮）。工具 getTexts 会把 common 与对应变体合并后下发给页面。
/**
 * @type {{
 *   zh: {common: Record<string, string>, subtasks: Record<string, string>, subagents: Record<string, string>},
 *   en: {common: Record<string, string>, subtasks: Record<string, string>, subagents: Record<string, string>}
 * }}
 */
export const TEXTS = {
  zh: {
    common: {
      create: "新建子任务",
      creating: "创建中…",
      loading: "加载中…",
      emptyTitle: "还没有子任务",
      emptyHint: "把主会话分析后的后续工作分叉成独立子任务，在这里统一回访。",
      noSession: "先在左侧打开一个会话，再回来创建子任务。",
      untitled: "未命名子任务",
      talk: "继续对话",
      send: "发送",
      sending: "发送中…",
      running: "运行中",
      needsAttention: "待处理",
      idle: "空闲",
      unknown: "未知",
      justNow: "刚刚",
      taskPlaceholder: "这个子任务要做什么？留空则让子任务先总结当前进展并给出下一步",
      defaultPrompt:
        "请基于以上对话上下文继续推进主会话中尚未完成的部分。若没有明确待办，请先总结当前进展并给出下一步建议。",
      dispatchFailed: "子任务已创建，但派活失败：",
      emptySubagents: "主会话还没有派出子智能体。",
      agentSuccess: "已完成",
      agentFailed: "失败",
      agentCancelled: "已取消",
      readOnly: "只读",
    },
    subtasks: { title: "子任务" },
    subagents: { title: "智能体", refresh: "刷新" },
  },
  en: {
    common: {
      create: "New subtask",
      creating: "Creating…",
      loading: "Loading…",
      emptyTitle: "No subtasks yet",
      emptyHint: "Fork follow-up work from the main conversation and revisit it here.",
      noSession: "Open a conversation on the left first, then come back to create subtasks.",
      untitled: "Untitled subtask",
      talk: "Continue",
      send: "Send",
      sending: "Sending…",
      running: "Running",
      needsAttention: "Needs attention",
      idle: "Idle",
      unknown: "Unknown",
      justNow: "just now",
      taskPlaceholder: "What should this subtask do? Leave empty to have it summarize progress first",
      defaultPrompt:
        "Continue from the conversation context above and finish what the main conversation has not completed yet. If there is no clear pending work, summarize the current progress and propose the next step.",
      dispatchFailed: "Subtask created, but dispatching the instruction failed: ",
      emptySubagents: "No subagents yet.",
      agentSuccess: "Done",
      agentFailed: "Failed",
      agentCancelled: "Cancelled",
      readOnly: "read-only",
    },
    subtasks: { title: "Subtasks" },
    subagents: { title: "Subagents", refresh: "Refresh" },
  },
};
