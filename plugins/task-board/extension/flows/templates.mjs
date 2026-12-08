// 业务流程的文案模板之一：两种子会话的 prompt（认领时的执行者、完善说明的扩写会话）。全部是纯函数。
//
// 为什么集中在这里：这些文字是扩展与模型之间的接口。执行者按 prompt 里的「回复格式」收尾，track.mjs 才能用
// reply.mjs 的 parseFinalReply 切出执行结果与文档更新；扩写会话的整条回复会被原样存为任务的详细说明。
// 文字散在各流程里就没法一眼核对这两头对不对得上。
// 汇报与系统通知的文案在同目录的 report.mjs（两个 prompt 加上汇报，一个文件放不下 300 行），本文件末尾转出，
// 所以契约入口（设计文档 13.4）仍然是本文件。
// 两种子会话的 prompt 都是纯函数，本身不做 IO；唯一的导入是共用的文本小工具（singleLine）。
// 纯函数的约定不变：会话 id、brief、任务都由调用方给足，这里不读宿主也不读盘（设计文档 13.2）。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.1（轻量继承）、5.2（完善说明）、5.4（回复格式）。

import { singleLine } from "../shared.mjs";

/** @typedef {import("./report.mjs").ReportGroups} ReportGroups */
/** @typedef {import("./report.mjs").ReportTaskInput} ReportTaskInput */

/** @typedef {import("../../core/types.mjs").Task} Task */
/** @typedef {import("../../core/types.mjs").Priority} Priority */
/** @typedef {import("../../core/types.mjs").Brief} Brief */

/**
 * 一轮扫描里发生的事件。认领来自 claim.mjs，其余几类来自 track.mjs;notify.mjs 按它记日志。
 * 里面的任务是变更之后的任务对象（带结果、错误说明等字段）。
 *
 * `attention` 是可选的：它只对「本轮刚发现子会话在等处理」有意义，手动补发与多数测试不关心它，
 * 不传时按「没有这类事件」处理。这样加一个新的事件种类不必让每个调用方都跟着补一个空数组。
 * @typedef {object} RoundEvents
 * @property {Task[]} claimed 本轮认领成功的任务
 * @property {Task[]} done 本轮判定完成的任务
 * @property {Task[]} failed 本轮判定失败的任务
 * @property {Task[]} blocked 本轮判定阻塞的任务（等待超过阈值）
 * @property {Task[]} [attention] 本轮刚发现子会话在等处理的任务（首次见到就报，不等阈值）
 */

/**
 * buildClaimPrompt 与 buildRefinePrompt 共用的入参：同一个任务的两种子会话，背景部分完全一样。
 * @typedef {object} PromptInput
 * @property {string} typeLabel 分类的显示名
 * @property {string} parentTitle 所属主任务的标题
 * @property {Task} task 任务
 * @property {Brief | null} brief 主任务的 brief；没有时为 null，此时背景用 excerpt
 * @property {string} excerpt 主任务最近助手回复的摘录；有 brief 时为空串
 */

/** 优先级的中文显示名。 */
const PRIORITY_LABELS = /** @satisfies {Record<Priority, string>} */ ({
  high: "高",
  medium: "中",
  low: "低",
});

/**
 * prompt 的「背景」小节（设计文档 5.1）：有 brief 就给大前提与方案结论；没有 brief 时给自动摘录，并注明它只是片段。
 * @param {Brief | null} brief 主任务的 brief
 * @param {string} excerpt 主任务最近助手回复的摘录
 * @returns {string}
 */
function backgroundSection(brief, excerpt) {
  if (brief !== null) {
    return [
      "### 大前提",
      brief.premise.trim() === "" ? "（主任务没有填写）" : brief.premise.trim(),
      "",
      "### 方案结论",
      brief.conclusions.trim() === "" ? "（主任务没有填写）" : brief.conclusions.trim(),
    ].join("\n");
  }
  const body = excerpt.trim() === "" ? "（主任务最近没有可摘录的回复）" : excerpt.trim();
  return [
    "下面是从主任务对话里自动摘录的片段（主任务最近的助手回复），用来交代背景。它只是片段，不是完整上下文：" +
      "与下面的任务有出入时以任务为准；需要更多背景时，可用会话工具只读查看「所属主任务」，不要向它发送消息。",
    body,
  ].join("\n");
}

/**
 * prompt 的「任务」小节：两种子会话共用。detailsEmptyHint 是详细说明为空时写给这个会话听的那一句——
 * 执行者需要知道「按标题理解、可以去只读查看主任务」，扩写会话需要知道「这正是要你补全的部分」。
 * @param {PromptInput} input
 * @param {string} detailsEmptyHint 详细说明为空时的提示
 * @returns {string[]}
 */
function taskSection(input, detailsEmptyHint) {
  const { typeLabel, parentTitle, task } = input;
  // 链接文字里不能有方括号：主任务标题来自宿主，带着方括号会把这条 Markdown 链接拆散。
  const cleaned = singleLine(parentTitle).replace(/[[\]]/g, "").trim();
  return [
    "## 任务",
    `编号：${task.id}`,
    `分类：${typeLabel}`,
    `优先级：${PRIORITY_LABELS[task.priority]}`,
    `标题：${singleLine(task.title)}`,
    "详细说明：",
    task.details.trim() === "" ? detailsEmptyHint : task.details.trim(),
    // 主任务链接始终给出：详细说明再全，执行者也常常需要回主任务核对上下文（上面已写明只读查看、不要发消息）。
    `所属主任务：[${cleaned === "" ? "主任务" : cleaned}](zcode-session:${task.parentSessionId})`,
  ];
}

/**
 * 子任务的完整指令，依次六段：身份、背景、任务、验收标准、工作要求、回复格式。
 * @param {PromptInput} input
 * @returns {string}
 */
export function buildClaimPrompt(input) {
  const { task } = input;
  return [
    `你是任务看板派出的执行者，只负责下面这一个任务：它是主任务「${singleLine(input.parentTitle)}」拆出来的一项。` +
      "做完这一个就结束，不要接手别的任务，也不要替主任务做整体决策。",
    "",
    "## 背景",
    backgroundSection(input.brief, input.excerpt),
    "",
    ...taskSection(
      input,
      "暂无。请按标题理解这项任务；需要更多背景时，可用会话工具只读查看下面的「所属主任务」，不要向它发送消息或提问。",
    ),
    "",
    "## 验收标准",
    task.acceptance.trim() === ""
      ? "发布时没有给出验收标准。请按标题与详细说明自行确定什么算完成，并在「执行结果」里写明你是怎样验证的。"
      : task.acceptance.trim(),
    "",
    "## 工作要求",
    "1. 在当前项目目录内工作；开始前先阅读并遵守项目的 AGENTS.md（包括它引用的规则文件）。",
    "2. 不要停下来等用户回答：不要向用户提问，也不要等待确认。需要取舍时自行做出合理选择，并在「执行结果」里说明你的取舍。",
    "3. 无法推进时（缺少权限、依赖缺失、前提不成立等）不要硬做：把阻塞原因写清楚，然后结束。",
    "4. 任务完成的标准包含文档同步：行为有变化，就必须按项目的约定更新对应的文档；确实没有可更新的文档时，" +
      "要在「文档更新」里说明原因。",
    "5. 做完要自己验证：能运行就运行，能跑测试就跑测试，不要只凭推断宣称完成。",
    "",
    "## 回复格式",
    "你的最后一条回复必须包含「执行结果」与「文档更新」两个小节，小节标题原样使用（主任务按小节切分读取）。" +
      "每一项的写法与示例如下：",
    "",
    "### 执行结果",
    "<做了什么、结论如何、遗留事项>",
    "示例：补充了刷新令牌的 3 个测试，全部通过；遗留：旧用例的命名尚未统一。",
    "",
    "### 文档更新",
    "- <文档路径>：<更新内容>",
    "示例：",
    "- docs/auth.md：补充「令牌刷新」一节",
    "",
    `没有可更新的文档时，也要保留「文档更新」小节并写明原因，例如："- 无：本次只调整了测试，没有行为变化。"`,
  ].join("\n");
}

/**
 * 扩写会话的指令：只把任务写成可直接执行的详细说明，不执行、不改文件，只输出正文。
 * 它的整条回复会被 track.mjs 原样存为任务的 details，所以连前后缀都不许有。
 * @param {PromptInput} input
 * @returns {string}
 */
export function buildRefinePrompt(input) {
  return [
    `你是任务看板为「完善说明」派出的会话。你的唯一工作，是把下面这一个任务（来自主任务「${singleLine(input.parentTitle)}」）` +
      "写成一份可以直接执行的详细说明。你不执行这个任务。",
    "",
    "## 背景",
    backgroundSection(input.brief, input.excerpt),
    "",
    ...taskSection(input, "暂无。这正是需要你补全的部分。"),
    "",
    "## 你要写的内容",
    "详细说明要让另一个执行者不看主任务的对话也能动手，依次覆盖五个方面：",
    "1. 目标：做完之后应达到的状态。",
    "2. 范围：要改什么，明确不改什么。",
    "3. 涉及模块与文件的线索：可能要改哪些模块、目录或文件，从哪里入手。",
    "4. 验收标准：怎样判断做完了（任务已给出的验收标准要保留并细化）。",
    "5. 注意事项：容易出错的地方、必须遵守的项目约定。",
    "",
    "## 限制",
    "- 只写说明，不执行任务：不要修改任何文件，不要运行会改动东西的命令（构建、安装依赖、格式化、提交等）。",
    "- 需要了解代码时只做只读查看，例如阅读文件、搜索。",
    "- 不要向用户提问；信息不足的地方，写明你采用的假设。",
    "",
    "## 输出格式",
    "只输出详细说明的正文：不要加「好的」「以下是」之类的前后缀，不要复述上面的任务，也不要写成对话。" +
      "你的整条回复会被原样存为该任务的详细说明。",
  ].join("\n");
}

// 汇报与系统通知的文案在 report.mjs；在这里转出，调用方只从本文件取文案函数（设计文档 13.4 的入口）。
export {
  NOTIFICATION_BODY_MAX_CHARS,
  NOTIFICATION_TITLE_MAX_CHARS,
  buildAttentionNotification,
  buildBlockedNotification,
  buildRoundMessage,
} from "./report.mjs";
