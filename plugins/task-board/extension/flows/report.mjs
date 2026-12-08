// 业务流程的文案模板之二：发给主任务的进度汇报、阻塞时的系统通知。全部是纯函数。
//
// 汇报是进入主任务上下文的主要增量，所以这里做两件事（设计文档第 6 节「主任务只收索引，不收内容」）：
// - 每个主任务每轮一条消息，认领回执、完成汇报、失败、阻塞合在一起（5.3）；分组与发送在 notify.mjs;
// - 按配置的档位裁剪：minimal 只有编号，brief 每个任务一行（结果硬截断、文档只列路径），full 保留完整结果。
// 完整结果始终在看板里，主任务靠消息末尾的固定提示按需调 get_task_reports。
// 与 templates.mjs 分开是因为两个 prompt 加上汇报超过单文件 300 行；契约入口仍是 templates.mjs（它转出这里的函数）。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.3（两段式汇报）、5.4（文档同步）、第 6 节（汇报档位）、第 8 节（阻塞）。

import { clipText } from "../../core/reply.mjs";
import { extractDocPaths, indentLines, singleLine } from "../shared.mjs";

/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/**
 * 汇报里的一条任务。task 是看板上的任务；其余三项由 notify.mjs 从看板与配置里查出，模板自己不查。
 * parentTitle 是契约里的字段（设计文档 13.4）；一条消息只发给一个主任务，正文里不再重复它的标题。
 * @typedef {object} ReportTaskInput
 * @property {string} typeLabel 分类的显示名
 * @property {string} parentTitle 所属主任务的标题
 * @property {Task} task 任务
 * @property {string | null} sessionId 执行它的子会话；没有子会话时为 null
 */

/**
 * 汇报里的四个分组。空组不出段落。
 * @typedef {object} ReportGroups
 * @property {ReportTaskInput[]} claimed
 * @property {ReportTaskInput[]} done
 * @property {ReportTaskInput[]} failed
 * @property {ReportTaskInput[]} blocked
 */

/**
 * 一个分组里的每个任务怎样写成若干行；brief 与 full 两档各有一套。
 * @typedef {(item: ReportTaskInput, config: BoardConfig) => string[]} RenderSection
 */

/** 会话链接的前缀：主任务点一下就能进入执行者的会话。 */
const SESSION_LINK_PREFIX = "zcode-session:";

/** 汇报第一行的前缀，与结尾的固定提示。主任务靠前缀认出这是看板的消息，靠结尾的提示知道不必逐条回复。 */
const REPORT_HEADING_PREFIX = "[任务看板] 进度同步 ";
const REPORT_CLOSING_LINE = "仅同步，无需逐条回复；详情用 get_task_reports 查询。";

/** 完成的任务没有报告文档更新时的标注（设计文档 5.4），主任务据此追问。 */
const NO_DOCS_MARK = "未报告文档更新";

/** 阻塞任务的说明：扩展不能替用户处理主任务项目下会话的审批（设计文档第 8 节），只能让人去处理。 */
const BLOCKED_HINT = "子会话在等待审批或回答提问，需要人工处理后才会继续";

/** 系统通知的长度上限（extension-host.md §18.1 H8：标题 ≤64 字符、正文 ≤240 字符，超出宿主直接拒绝）。 */
export const NOTIFICATION_TITLE_MAX_CHARS = 64;
export const NOTIFICATION_BODY_MAX_CHARS = 240;

/**
 * 任务在一行里的开头：「- 编号 标题」。
 * @param {ReportTaskInput} item
 * @returns {string}
 */
function itemHead(item) {
  return `- ${item.task.id} ${singleLine(item.task.title)}`;
}

/**
 * 结果一句话（brief 档）：硬截断到配置的字数（设计文档第 6 节）。子任务没留结果时写明，不留一个空冒号。
 * @param {Task} task
 * @param {BoardConfig} config
 * @returns {string}
 */
function resultBrief(task, config) {
  const clipped = clipText(task.resultSummary, config.resultClipChars);
  return clipped === "" ? "（子任务没有留下结果说明）" : clipped;
}

/**
 * 文档一行（brief 档）：没报告就标注，报告了就只列路径；一个路径都提不出来时（例如写的是「无：没有行为变化」）
 * 退回为截断后的原句，不丢掉子任务给的解释。
 * @param {Task} task
 * @param {BoardConfig} config
 * @returns {string}
 */
function docsBrief(task, config) {
  if (!task.docsReported) return NO_DOCS_MARK;
  const paths = extractDocPaths(task.docsNote);
  if (paths.length > 0) return paths.join("、");
  const note = clipText(task.docsNote, config.resultClipChars);
  return note === "" ? "已更新，但没有写明路径" : note;
}

/**
 * full 档里「结果：」「文档：」这样的小节：有内容就换行并整体缩进，保留子任务写的换行与列表；没有内容就写明 emptyText。
 * @param {string} label 小节名
 * @param {string} text 子任务给的原文
 * @param {string} emptyText 没有内容时的说明
 * @returns {string}
 */
function detailBlock(label, text, emptyText) {
  const body = text.trim();
  return body === "" ? `  ${label}：${emptyText}` : `  ${label}：\n${indentLines(body, "    ")}`;
}

/**
 * 认领回执的一行，每个任务都带执行者的会话链接。
 * 没有执行者会话（数据不完整）时只留标题：空链接会把主任务引到不存在的会话。
 * @param {ReportTaskInput} item
 * @returns {string[]}
 */
function claimLines(item) {
  const head = itemHead(item);
  return [
    item.sessionId === null
      ? head
      : `${head} · 执行者 [子任务](${SESSION_LINK_PREFIX}${item.sessionId})`,
  ];
}

/**
 * 完成的一行（brief 档）。
 * @param {ReportTaskInput} item
 * @param {BoardConfig} config
 * @returns {string[]}
 */
function doneLinesBrief(item, config) {
  return [
    `${itemHead(item)} · 结果：${resultBrief(item.task, config)} · 文档：${docsBrief(item.task, config)}`,
  ];
}

/**
 * 完成的多项（full 档）：完整的结果与文档更新明细。
 * @param {ReportTaskInput} item
 * @returns {string[]}
 */
function doneLinesFull(item) {
  return [
    itemHead(item),
    detailBlock("结果", item.task.resultSummary, "（子任务没有留下结果说明）"),
    item.task.docsReported
      ? detailBlock("文档", item.task.docsNote, "已报告文档更新，但没有写明内容")
      : `  文档：${NO_DOCS_MARK}`,
  ];
}

/**
 * 失败的一行（brief 档）：原因硬截断。
 * @param {ReportTaskInput} item
 * @param {BoardConfig} config
 * @returns {string[]}
 */
function failedLinesBrief(item, config) {
  const reason = clipText(item.task.lastError, config.resultClipChars);
  return [`${itemHead(item)} · 原因：${reason === "" ? "未说明" : reason}`];
}

/**
 * 失败的多项（full 档）：完整的原因。
 * @param {ReportTaskInput} item
 * @returns {string[]}
 */
function failedLinesFull(item) {
  return [itemHead(item), detailBlock("原因", item.task.lastError, "未说明")];
}

/**
 * 阻塞的一行：brief 与 full 两档相同，没有可展开的内容。
 * @param {ReportTaskInput} item
 * @returns {string[]}
 */
function blockedLines(item) {
  return [`${itemHead(item)} · ${BLOCKED_HINT}`];
}

/**
 * 一个分组的段落：空组不出段落（连标题都不出），非空时是「标题 N：」加每个任务的行。
 * @param {string} heading 分组名
 * @param {ReportTaskInput[]} items 这个分组的任务
 * @param {RenderSection} render 每个任务怎样写成行
 * @param {BoardConfig} config
 * @returns {string[]}
 */
function sectionLines(heading, items, render, config) {
  if (items.length === 0) return [];
  return [`${heading} ${items.length}：`, ...items.flatMap((item) => render(item, config))];
}

/**
 * minimal 档里的一个分组：「分组名 编号、编号」；空组是空串。
 * @param {string} heading 分组名
 * @param {ReportTaskInput[]} items 这个分组的任务
 * @returns {string}
 */
function idList(heading, items) {
  return items.length === 0 ? "" : `${heading} ${items.map((item) => item.task.id).join("、")}`;
}

/**
 * minimal 档的一行：只有编号，分组之间用分号隔开（设计文档第 6 节：「已认领 T-4、T-5；已完成 T-1」）。
 * @param {ReportGroups} groups
 * @returns {string} 一个任务都没有时为空串
 */
function minimalLine(groups) {
  return [
    idList("已认领", groups.claimed),
    idList("已完成", groups.done),
    idList("失败", groups.failed),
    idList("阻塞", groups.blocked),
  ]
    .filter((part) => part !== "")
    .join("；");
}

/**
 * brief 与 full 两档的正文：四个段落依次是认领、完成、失败、阻塞。
 * 两档只有完成与失败不同，所以按档位各选一套写法。
 * @param {ReportGroups} groups
 * @param {BoardConfig} config
 * @returns {string[]}
 */
function detailedLines(groups, config) {
  const isFull = config.reportDetail === "full";
  return [
    ...sectionLines("已认领", groups.claimed, claimLines, config),
    ...sectionLines("已完成", groups.done, isFull ? doneLinesFull : doneLinesBrief, config),
    ...sectionLines("失败", groups.failed, isFull ? failedLinesFull : failedLinesBrief, config),
    ...sectionLines("阻塞", groups.blocked, blockedLines, config),
  ];
}

/**
 * 给一个主任务的这一条汇报：第一行是总数，正文按配置的档位裁剪，最后是固定的一句提示（格式见设计文档 5.3）。
 * @param {ReportGroups} groups 这个主任务的四个分组
 * @param {BoardConfig} config
 * @returns {string}
 */
export function buildRoundMessage(groups, config) {
  const total =
    groups.claimed.length + groups.done.length + groups.failed.length + groups.blocked.length;
  const body =
    config.reportDetail === "minimal" ? [minimalLine(groups)] : detailedLines(groups, config);
  /** @type {string[]} */
  const lines = [`${REPORT_HEADING_PREFIX}${total} 项`, ...body.filter((line) => line !== "")];
  lines.push(REPORT_CLOSING_LINE);
  return lines.join("\n");
}

/**
 * 子会话刚卡住时的系统通知（extension-host.md §18.1 H8）。宿主会在标题前再加插件名；
 * 这里按宿主对插件入参的上限截断标题与正文，超长的通知会被宿主直接拒绝。
 *
 * 与「阻塞」通知的区别：这是**首次发现就发**，不等 `blockedAfterMinutes` 阈值——
 * 子会话卡在第一个写操作时用户往往就在旁边，干等一个阈值没有意义（设计文档 §5.1）。
 * 阈值只决定任务何时在统计上变成 `blocked`，不决定何时提示。
 * @param {Task} task 在等的任务
 * @param {string} typeLabel 分类的显示名
 * @returns {{title: string, body: string}}
 */
export function buildAttentionNotification(task, typeLabel) {
  return {
    title: clipText(`任务等你处理：${task.id} ${task.title}`, NOTIFICATION_TITLE_MAX_CHARS),
    body: clipText(
      `「${task.title}」（${typeLabel}）的子会话在等待审批或回答提问。` +
        "点此打开任务看板，进入该子会话批准后任务会自动继续。",
      NOTIFICATION_BODY_MAX_CHARS,
    ),
  };
}

/**
 * 一个任务阻塞（等待超过阈值）时的系统通知。措辞比 buildAttentionNotification 重，
 * 因为它意味着「已经等了一段时间，可能没人管」。
 * @param {Task} task 阻塞的任务
 * @param {string} typeLabel 分类的显示名
 * @returns {{title: string, body: string}}
 */
export function buildBlockedNotification(task, typeLabel) {
  return {
    title: clipText(`任务阻塞：${task.id} ${task.title}`, NOTIFICATION_TITLE_MAX_CHARS),
    body: clipText(
      `「${task.title}」（${typeLabel}）的子会话在等待审批或回答提问，任务已阻塞，不会自己继续。` +
        "请打开任务看板进入该子会话处理；处理后任务会自动继续。",
      NOTIFICATION_BODY_MAX_CHARS,
    ),
  };
}
