// 业务流程共用的小工具：主任务信息怎么查、分类与状态的显示名怎么取、主任务信息够不够建子会话、
// 子会话 prompt 的背景从哪里来、怎样安全地建子会话、错误怎么变成一行可读的文字，以及几段文本处理。
//
// 为什么放在 flows/ 外面（而不是 flows/ 里面）：这些事被 ingest / track / claim / notify / refine / delivery
// 共用，各写一遍会出现几份会漂移的规则；塞进 templates.mjs 又不合适——那里是不能有 IO 的纯函数，
// 而「取背景摘录」「建子会话」要调宿主。flows/ 的目录文件数已到上限（8 个），所以放在上一层。
// 本文件不对外提供契约接口：别的模块只按 13.4 用 flows 下的那几个文件。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.1（轻量继承）、13.4（主任务信息与子会话的创建）。

import { createChildSession, readRecentAssistantTexts } from "./sessionApi.mjs";

/** @typedef {import("./sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("./sessionApi.mjs").HostProjectRef} HostProjectRef */
/** @typedef {import("./sessionApi.mjs").CreateChildSessionInput} CreateChildSessionInput */
/** @typedef {import("./sessionApi.mjs").CreateChildSessionResult} CreateChildSessionResult */
/** @typedef {import("../core/types.mjs").Board} Board */
/** @typedef {import("../core/types.mjs").Task} Task */
/** @typedef {import("../core/types.mjs").TaskStatus} TaskStatus */
/** @typedef {import("../core/types.mjs").Brief} Brief */
/** @typedef {import("../core/types.mjs").ParentInfo} ParentInfo */
/** @typedef {import("../core/config.mjs").BoardConfig} BoardConfig */

/**
 * 任务状态的中文显示名：写进给用户看的错误说明里。
 * core/apply/records.mjs 里有一份同义的表但只供合入时使用、没有导出；本目录不改动 core，所以另写一份。
 * 两处若再增加状态，要一起改。
 */
const TASK_STATUS_LABELS = /** @satisfies {Record<TaskStatus, string>} */ ({
  todo: "待认领",
  claiming: "正在认领",
  running: "执行中",
  blocked: "阻塞中",
  done: "已完成",
  failed: "已失败",
  canceled: "已取消",
});

/** 没有 brief 时，附给子会话的主任务助手回复条数（设计文档 5.1：最近 3 条）。 */
const EXCERPT_ASSISTANT_COUNT = 3;

/**
 * 一行里像文件路径的片段：到空白或常见的中英文分隔标点为止。标点写成码位，免得全角半角写错。
 */
const PATH_TOKEN_PATTERN = /[^\s,;:()[\]\uFF0C\uFF1A\uFF1B\uFF08\uFF09\u300C\u300D\u300A\u300B]+/g;

// ---------------------------------------------------------------------------
// 看板与配置的取数
// ---------------------------------------------------------------------------

/**
 * 取某个主任务的信息；看板上还没有它的记录时返回 null。
 * 用 hasOwn 判断：主任务 id 来自任务数据，直接按下标读会在 id 恰好是 "toString" 这类键名时读到继承来的成员。
 * @param {Board} board 看板
 * @param {string} sessionId 主任务会话 id
 * @returns {ParentInfo | null}
 */
export function parentInfoOf(board, sessionId) {
  return Object.hasOwn(board.parents, sessionId) ? board.parents[sessionId] : null;
}

/**
 * 取某个主任务的 brief；没有时返回 null。同样用 hasOwn，原因同 parentInfoOf。
 * @param {Board} board 看板
 * @param {string} sessionId 主任务会话 id
 * @returns {Brief | null}
 */
export function briefOf(board, sessionId) {
  return Object.hasOwn(board.briefs, sessionId) ? board.briefs[sessionId] : null;
}

/**
 * 分类 key 对应的显示名；任务用了配置里已经删掉的分类时原样显示 key，不让一条任务因为改了分类表就显示成空白。
 * @param {BoardConfig} config 配置（分类表在这里）
 * @param {string} typeKey 任务的分类 key
 * @returns {string}
 */
export function typeLabelOf(config, typeKey) {
  return config.taskTypes.find((type) => type.key === typeKey)?.label ?? typeKey;
}

/**
 * 任务状态的中文显示名。
 * @param {TaskStatus} status 任务状态
 * @returns {string}
 */
export function statusLabelOf(status) {
  return TASK_STATUS_LABELS[status];
}

// ---------------------------------------------------------------------------
// 主任务信息够不够建子会话
// ---------------------------------------------------------------------------

/**
 * 主任务的信息够不够在建子会话时用：建子会话要把会话建在主任务所在的项目下（设计文档第 2 节），
 * 所以既要有主任务的会话引用，引用里又要带项目。不够时返回给用户看的原因，够时返回 null。
 * @param {ParentInfo | null} parent 主任务信息
 * @returns {string | null}
 */
export function parentProblem(parent) {
  if (parent === null) return "主任务信息缺失：还没有读到主任务的会话，无法确定子会话所在的项目";
  if (parent.sessionRef === null)
    return "主任务的会话读不到（已被删除或不可访问），无法确定子会话所在的项目";
  if (parent.sessionRef.project === undefined) {
    return "主任务的会话引用里没有项目信息，无法确定子会话所在的项目";
  }
  return null;
}

/**
 * 取主任务所在项目的引用。parentProblem 负责说明「为什么不够用」，这里负责在够用时把值拿出来，
 * 两处的判断条件必须一致。
 * @param {ParentInfo | null} parent 主任务信息
 * @returns {HostProjectRef | null}
 */
export function projectOf(parent) {
  if (parent === null || parent.sessionRef === null) return null;
  return parent.sessionRef.project ?? null;
}

// ---------------------------------------------------------------------------
// 子会话
// ---------------------------------------------------------------------------

/**
 * 子会话 prompt 的「背景」从哪里来（设计文档 5.1）：主任务有 brief 就用 brief，并把当时的 brief 返回给调用方固化到任务上；
 * 没有 brief（面板手动添加的任务）就取主任务最近的几条助手回复作为摘录。
 * @typedef {{brief: Brief | null, excerpt: string}} TaskContext
 */

/**
 * 为一个任务准备子会话 prompt 的背景。
 * brief 是看板里的对象，调用方把它固化到任务上时直接存这个引用：看板的每次变更都返回新对象，
 * 之后主任务更新 brief 不会改到已经固化出去的那一份。
 * @param {HostContext} ctx 宿主上下文
 * @param {Board} board 看板
 * @param {Task} task 要建子会话的任务
 * @returns {Promise<TaskContext>}
 */
export async function readTaskContext(ctx, board, task) {
  const brief = briefOf(board, task.parentSessionId);
  if (brief !== null) return { brief, excerpt: "" };
  return { brief: null, excerpt: (await readExcerpt(ctx, task.parentSessionId)).join("\n\n") };
}

/**
 * 读主任务最近的几条助手回复。读不到不该挡住认领——子任务拿不到摘录照样能按标题工作——
 * 所以失败只记一条日志并当作没有摘录（读不全时 sessionApi 给的是 null，同样按没有摘录处理）。
 * @param {HostContext} ctx 宿主上下文
 * @param {string} parentSessionId 主任务会话 id
 * @returns {Promise<string[]>} 回复正文，按时间先后
 */
async function readExcerpt(ctx, parentSessionId) {
  try {
    return (await readRecentAssistantTexts(ctx, parentSessionId, EXCERPT_ASSISTANT_COUNT)) ?? [];
  } catch (error) {
    ctx.log.warn(
      `[task-board] 读取主任务 ${parentSessionId} 的最近回复失败，本次不带背景摘录：${describeError(error)}`,
    );
    return [];
  }
}

/**
 * 建一个子会话，并且一定不抛错：调用方只需要处理「成功 / 失败」两种结果。
 * sessionApi 的约定是失败也返回结果而不是抛错；这里仍然兜一层，因为认领循环里一个任务出问题不该中断后面的任务。
 * 抛错一律按「结果不明」处理：宿主可能已经建出会话，重试要用同一个 requestId。
 * @param {HostContext} ctx 宿主上下文
 * @param {CreateChildSessionInput} input 建会话的入参
 * @returns {Promise<CreateChildSessionResult>}
 */
export async function createChildSafely(ctx, input) {
  try {
    return await createChildSession(ctx, input);
  } catch (error) {
    return { ok: false, reason: describeError(error), uncertain: true };
  }
}

// ---------------------------------------------------------------------------
// 文本处理
// ---------------------------------------------------------------------------

/**
 * 把一个抛出来的值变成一行可读的文字，写进日志与错误说明。
 * 宿主的 ExtensionError 跨进程后类实例会丢失，只剩 name、code、message 三个字段（extension-host.md §7.1），
 * 所以不依赖 instanceof Error，逐个字段读。
 * @param {unknown} error 抛出的值
 * @returns {string}
 */
export function describeError(error) {
  if (typeof error !== "object" || error === null) return String(error);
  const record = /** @type {Record<string, unknown>} */ (error);
  const parts = [record.name, record.code, record.message].filter(
    (part) => typeof part === "string" && part !== "",
  );
  return parts.length === 0 ? String(error) : parts.join(" | ");
}

/**
 * 把可能带换行的文本压成一行：标题来自模型与面板，带换行时会把 prompt 或汇报里的一个字段拆散。
 * @param {string} text 原文
 * @returns {string}
 */
export function singleLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * 把多行文本的每一行都缩进，汇报的 full 档用它保留执行结果的换行与列表；空行保持为空，不留一串空白。
 * @param {string} text 原文
 * @param {string} prefix 每行前面加的字符串
 * @returns {string}
 */
export function indentLines(text, prefix) {
  return text
    .split("\n")
    .map((line) => (line.trim() === "" ? "" : `${prefix}${line}`))
    .join("\n");
}

/**
 * 片段是不是文件路径：带目录分隔符，或以字母开头的扩展名结尾（如 auth.md）。
 * 「v2.0」这类以数字结尾的不算，免得把版本号当成文档。
 * @param {string} token 一行里的一个片段
 * @returns {boolean}
 */
function looksLikePath(token) {
  return token.includes("/") || /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(token);
}

/**
 * 从子任务报告的「文档更新」里取出文档路径（设计文档第 6 节：brief 档文档只列路径）。
 * 子任务的写法不固定，所以逐行找：去掉列表符号与行内代码的反引号后，收集像路径的片段，重复的只留一个。
 * @param {string} docsNote 子任务报告的文档更新
 * @returns {string[]} 按出现的先后
 */
export function extractDocPaths(docsNote) {
  /** @type {string[]} */
  const paths = [];
  for (const rawLine of docsNote.split("\n")) {
    const line = rawLine.replace(/^\s*(?:[-*+]|\d+[.\u3001)])\s+/, "").replace(/`([^`]+)`/g, "$1");
    for (const match of line.matchAll(PATH_TOKEN_PATTERN)) {
      const token = match[0];
      if (looksLikePath(token) && !paths.includes(token)) paths.push(token);
    }
  }
  return paths;
}
