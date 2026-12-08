// 发布与修改输入的校验：validateTaskInput / validateTaskPatch / validateBriefInput。
//
// 这些函数服务于两个入口，规则只能是同一份：
// - MCP server 在写入 inbox 之前先校验（设计文档 13.6：不合法直接返回工具错误，让模型立刻看到）；
// - 扩展进程合入 inbox 时再校验一遍，因为 inbox 文件本身也不可信。
//
// 约定：不合法就抛 Error，信息是给模型和用户看的中文说明，说清是哪个任务、哪个字段、收到了什么。
// 与 normalize.mjs 的分工：那边是读盘数据的回默认（尽量保留），这边是写入输入的把关（不合格就拒）。
//
// 从 apply.mjs 拆出来是因为单文件 300 行的上限：合入规则在同目录的 records.mjs。
// 对外的入口仍是 core/apply.mjs，别的模块只从那里导入。

import { TASK_ID_PATTERN } from "../model.mjs";
import { PRIORITIES, describeValue, isRecord, readChoice, readString } from "../normalize.mjs";

/** @typedef {import("../types.mjs").Priority} Priority */
/** @typedef {import("../config.mjs").TaskType} TaskType */
/** @typedef {import("../inbox.mjs").TaskInput} TaskInput */
/** @typedef {import("../inbox.mjs").BriefInput} BriefInput */
/** @typedef {import("../inbox.mjs").TaskPatch} TaskPatch */

/** 可修改的任务字段与其中文名；不在表里的键不允许通过 update 修改。 */
const PATCH_FIELDS = /** @satisfies {Record<keyof TaskPatch, string>} */ ({
  title: "标题",
  details: "详细说明",
  acceptance: "验收标准",
  priority: "优先级",
  type: "分类",
});

/**
 * 一次校验的结果：成功带值，失败带说明。
 * @template T
 * @typedef {{ok: true, value: T} | {ok: false, error: string}} Attempt
 */

/**
 * 执行一个会抛错的校验，把结果收成「成功带值 / 失败带说明」。
 * records.mjs 的合入函数靠它做到自己不抛错：拒绝一律用返回值表达。
 * @template T
 * @param {() => T} validate
 * @returns {Attempt<T>}
 */
export function attempt(validate) {
  try {
    return { ok: true, value: validate() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 校验一条发布输入，不合法时抛错。调用方先用 newTaskId 生成 id 放进 input.id。
 * 分类必须在当前分类表里，标题非空；details / acceptance 缺省当作空串，priority 缺省取 medium——
 * 缺省不是错误（面板手动添加的任务可以不带它们），但给了不合法的值就是错误。
 * @param {unknown} input
 * @param {TaskType[]} taskTypes 当前分类表
 * @returns {TaskInput}
 * @throws {Error} 中文说明
 */
export function validateTaskInput(input, taskTypes) {
  const record = isRecord(input) ? input : {};
  const id = readString(record.id);
  if (id === null || !TASK_ID_PATTERN.test(id)) {
    throw new Error(
      `任务 id 必须形如 T-1a2b3c4（发布时用 newTaskId 生成），收到的是 ${describeValue(record.id)}`,
    );
  }
  return prefixed(`任务 ${id} `, () => ({
    id,
    type: requireType(record.type, taskTypes),
    title: requireTitle(record.title),
    details: optionalText(record.details, "details"),
    acceptance: optionalText(record.acceptance, "acceptance"),
    priority: isGiven(record.priority) ? requirePriority(record.priority) : "medium",
  }));
}

/**
 * 校验一份要修改的字段，不合法时抛错：只接受 TaskPatch 里的键，每个值都必须合法（这里没有「缺省」）。
 * MCP server 的 update_task 写入 inbox 前用它，合入时也用它。
 * @param {unknown} patch
 * @param {TaskType[]} taskTypes 当前分类表
 * @returns {TaskPatch}
 * @throws {Error} 中文说明
 */
export function validateTaskPatch(patch, taskTypes) {
  if (!isRecord(patch)) {
    throw new Error(`要修改的字段必须是对象，收到的是 ${describeValue(patch)}`);
  }
  /** @type {TaskPatch} */
  const fields = {};
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "title":
        fields.title = requireTitle(value);
        break;
      case "details":
        fields.details = requireText(value, "details");
        break;
      case "acceptance":
        fields.acceptance = requireText(value, "acceptance");
        break;
      case "priority":
        fields.priority = requirePriority(value);
        break;
      case "type":
        fields.type = requireType(value, taskTypes);
        break;
      default:
        // 不认识的键直接拒绝而不是忽略：调用方以为改了（比如想改 status），悄悄忽略比报错更糟。
        throw new Error(`不允许修改的字段：${JSON.stringify(key)}`);
    }
  }
  return fields;
}

/**
 * 校验一份 brief，不合法时抛错：两段内容都不能为空（设计文档 13.6）。
 * @param {unknown} raw
 * @returns {BriefInput}
 * @throws {Error} 中文说明
 */
export function validateBriefInput(raw) {
  const record = isRecord(raw) ? raw : {};
  const premise = requireBriefPart(record.premise, "premise", "大前提");
  const conclusions = requireBriefPart(record.conclusions, "conclusions", "方案结论");
  return { premise, conclusions };
}

/**
 * brief 的一段内容：去掉首尾空白后不能为空。
 * @param {unknown} value
 * @param {"premise"|"conclusions"} field 字段名
 * @param {string} label 字段的中文名
 * @returns {string}
 */
function requireBriefPart(value, field, label) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") {
    throw new Error(`brief 的${label}（${field}）不能为空，收到的是 ${describeValue(value)}`);
  }
  return text;
}

/**
 * 执行一段会抛错的取值，失败时给错误说明加上前缀（通常是「任务 T-xxx 」）再抛出。
 * @template T
 * @param {string} prefix
 * @param {() => T} pick
 * @returns {T}
 */
function prefixed(prefix, pick) {
  const checked = attempt(pick);
  if (!checked.ok) throw new Error(`${prefix}${checked.error}`);
  return checked.value;
}

/**
 * 字段有没有给出：undefined 与 null 都当作没给（模型常把可选字段写成 null）。
 * @param {unknown} value
 * @returns {boolean}
 */
function isGiven(value) {
  return value !== undefined && value !== null;
}

/**
 * 可选的文本字段（发布输入里的详细说明、验收标准）：没给就是空串，给了就必须是字符串。
 * @param {unknown} value
 * @param {"details"|"acceptance"} field
 * @returns {string}
 */
function optionalText(value, field) {
  return isGiven(value) ? requireText(value, field) : "";
}

/**
 * 标题：去掉首尾空白后不能为空。
 * @param {unknown} value
 * @returns {string}
 */
function requireTitle(value) {
  const title = typeof value === "string" ? value.trim() : "";
  if (title === "") throw new Error(`标题不能为空，收到的是 ${describeValue(value)}`);
  return title;
}

/**
 * 文本字段（详细说明、验收标准）：必须是字符串；空串表示没有，是合法值。
 * @param {unknown} value
 * @param {"details"|"acceptance"} field
 * @returns {string}
 */
function requireText(value, field) {
  if (typeof value !== "string") {
    throw new Error(`${PATCH_FIELDS[field]}必须是字符串，收到的是 ${describeValue(value)}`);
  }
  return value.trim();
}

/**
 * 优先级：必须是三档之一。
 * @param {unknown} value
 * @returns {Priority}
 */
function requirePriority(value) {
  const priority = readChoice(value, PRIORITIES);
  if (priority === null) {
    throw new Error(`优先级必须是 ${PRIORITIES.join("、")} 之一，收到的是 ${describeValue(value)}`);
  }
  return priority;
}

/**
 * 分类：必须在当前分类表里。
 * @param {unknown} value
 * @param {TaskType[]} taskTypes
 * @returns {string}
 */
function requireType(value, taskTypes) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!taskTypes.some((type) => type.key === key)) {
    const available = taskTypes.map((type) => type.key).join("、");
    // 分类 key 本身就是短字符串，放进「」即可；不是字符串时才用 describeValue 说明它的样子。
    const shown = typeof value === "string" ? value : describeValue(value);
    throw new Error(`分类「${shown}」不存在，可用分类：${available}`);
  }
  return key;
}
