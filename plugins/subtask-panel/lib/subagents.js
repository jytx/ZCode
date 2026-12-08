// 主会话派生的子智能体：数据来源与关联逻辑。
//
// 为什么单独成文件：子智能体的读取要「读父会话全部行 → 抽 subagent 行 → 关联 toolCall 输出」，
// 与会话读写（sessionApi.js）是两件事，混在一起会把两个文件都撑破行数上限。
//
// 数据链路（依据 docs/plugins/extension-host.md §17.3 与 rows.ts）：
// - 父会话的行里 `kind: "subagent"` 的行带 childSessionId、类型、状态与派活描述；
//   这是宿主行级协议里**唯一**留痕的「父 → 子」关系（workflow 的 actor 会话、「辅助对话」都不在行的维度里）。
// - `summaryText` 填的是**派活时的描述**（description ?? prompt），不是子智能体的输出。
// - 子智能体的**实际输出**在父会话的 toolCall 行里：Agent 工具调用的 `output.text`。
//   subagent 行的 `parentToolCallId` 与 toolCall 行的 `toolCallId` 对得上，用它关联。
// - 隐藏类型会话（subagent_child）不在宿主任务树里，扩展的 readSession/openSession 会被准拒绝，
//   所以只能从父会话这一侧把输出取出来——这也是"看详情"唯一不改宿主的通路。
/**
 * 扩展上下文里用到的会话能力面（只声明本模块实际使用的方法）。
 * JSDoc 的 typedef 不能跨文件 import type，所以这里本地声明一份。
 * @typedef {object} SessionCapabilityContext
 * @property {{readRows: (input: object) => Promise<object>}} sessions
 */

/** 读会话行时每页的条数：协议上限 200。 */
const ROW_PAGE_LIMIT = 200;

/**
 * 翻页读会话的行时最多读多少页：200 行/页，30 页 = 6000 行。
 * 主会话通常远小于这个量；超长的会话会触顶，此时最早的一段子智能体可能读不到（面板会提示）。
 */
const MAX_ROW_PAGES = 30;

/**
 * 一个子智能体的摘要（面板「智能体」面板的一行）。
 * @typedef {{childSessionId: string, subagentType: string, status: string, summaryText: string,
 *            startedAt: number | null, endedAt: number | null, backgrounded: boolean,
 *            outputText: string | null, outputTruncated: boolean}} SubagentSummary
 */

/**
 * 翻页读会话的行。readRows 的 beforeRowId 语义是「取 rowId 更小的行」，缺省从尾部往前，
 * 所以翻页方向是「最新 → 更早」；每页返回的行内部按 rowId 升序。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} sessionId 会话 id
 * @returns {Promise<{rows: any[], truncated: boolean}>} 全部行；truncated 表示还有更早的行没读到
 */
async function fetchSessionRows(ctx, sessionId) {
  /** @type {any[]} */
  const rows = [];
  /** @type {number | undefined} */
  let beforeRowId;
  let truncated = false;
  for (let page = 0; page < MAX_ROW_PAGES; page += 1) {
    const result = await ctx.sessions.readRows({
      sessionId,
      limit: ROW_PAGE_LIMIT,
      ...(beforeRowId === undefined ? {} : { beforeRowId }),
    });
    const pageRows = /** @type {{rows?: unknown}} */ (result).rows;
    if (Array.isArray(pageRows)) {
      for (const row of pageRows) {
        if (typeof row === "object" && row !== null) rows.push(row);
      }
      // 本页最小的 rowId 是下一页的起点。
      let oldestRowId;
      for (const row of pageRows) {
        const rowId = /** @type {{rowId?: unknown}} */ (row).rowId;
        if (typeof rowId === "number" && (oldestRowId === undefined || rowId < oldestRowId)) {
          oldestRowId = rowId;
        }
      }
      beforeRowId = oldestRowId;
    }
    if (/** @type {{hasMore?: unknown}} */ (result).hasMore !== true) break;
    if (beforeRowId === undefined) break;
    // 触顶：还有更早的行没读到，面板据此提示。
    if (page === MAX_ROW_PAGES - 1) truncated = true;
  }
  return { rows, truncated };
}

/**
 * 收集父会话里工具调用的输出，按 toolCallId 建索引。
 * 只有 Agent/Task 这类会派生子会话的工具需要，其余工具的输出不进索引。
 * @param {any[]} rows 父会话的全部行
 * @returns {Map<string, {text: string, truncated: boolean}>}
 */
function collectToolOutputs(rows) {
  /** @type {Map<string, {text: string, truncated: boolean}>} */
  const outputs = new Map();
  for (const row of rows) {
    if (/** @type {{kind?: unknown}} */ (row).kind !== "toolCall") continue;
    const toolCallId = /** @type {{toolCallId?: unknown}} */ (row).toolCallId;
    const output = /** @type {{output?: unknown}} */ (row).output;
    if (typeof toolCallId !== "string" || toolCallId === "") continue;
    if (typeof output !== "object" || output === null) continue;
    const text = /** @type {{text?: unknown}} */ (output).text;
    if (typeof text !== "string") continue;
    const truncated = /** @type {{truncated?: unknown}} */ (output).truncated;
    outputs.set(toolCallId, {
      text,
      truncated: typeof truncated === "object" && truncated !== null,
    });
  }
  return outputs;
}

/**
 * 列出主会话派生的子智能体，并带上它们的输出（子智能体的实际产出在父会话的 toolCall 行里）。
 *
 * 同一个子智能体可能有多行（状态推进），保留 rowId 最大的一条（最新状态）。
 * @param {SessionCapabilityContext} ctx 扩展上下文
 * @param {string} parentSessionId 父会话 id
 * @returns {Promise<{subagents: SubagentSummary[], truncated: boolean}>}
 */
export async function fetchSubagentSummaries(ctx, parentSessionId) {
  const { rows, truncated } = await fetchSessionRows(ctx, parentSessionId);
  const outputs = collectToolOutputs(rows);
  /** @type {Map<string, {rowId: number, summary: SubagentSummary}>} */
  const byChild = new Map();
  for (const row of rows) {
    if (/** @type {{kind?: unknown}} */ (row).kind !== "subagent") continue;
    const childSessionId = /** @type {{childSessionId?: unknown}} */ (row).childSessionId;
    if (typeof childSessionId !== "string" || childSessionId === "") continue;
    const rowId = /** @type {{rowId?: unknown}} */ (row).rowId;
    const currentRowId = typeof rowId === "number" ? rowId : 0;
    const existing = byChild.get(childSessionId);
    if (existing !== undefined && existing.rowId >= currentRowId) continue;
    const subagentType = /** @type {{subagentType?: unknown}} */ (row).subagentType;
    const status = /** @type {{status?: unknown}} */ (row).status;
    const summaryText = /** @type {{summaryText?: unknown}} */ (row).summaryText;
    const startedAt = /** @type {{startedAt?: unknown}} */ (row).startedAt;
    const endedAt = /** @type {{endedAt?: unknown}} */ (row).endedAt;
    const backgrounded = /** @type {{backgrounded?: unknown}} */ (row).backgrounded;
    // 输出靠 parentToolCallId 与 toolCall 行的 toolCallId 对上；对不上就没有输出可显示。
    const parentToolCallId = /** @type {{parentToolCallId?: unknown}} */ (row).parentToolCallId;
    const output =
      typeof parentToolCallId === "string" ? outputs.get(parentToolCallId) : undefined;
    byChild.set(childSessionId, {
      rowId: currentRowId,
      summary: {
        childSessionId,
        subagentType: typeof subagentType === "string" ? subagentType : "",
        status: typeof status === "string" ? status : "unknown",
        summaryText: typeof summaryText === "string" ? summaryText : "",
        startedAt: typeof startedAt === "number" ? startedAt : null,
        endedAt: typeof endedAt === "number" ? endedAt : null,
        backgrounded: backgrounded === true,
        outputText: output?.text ?? null,
        outputTruncated: output?.truncated ?? false,
      },
    });
  }
  return { subagents: [...byChild.values()].map((entry) => entry.summary), truncated };
}
