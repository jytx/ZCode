// 看板配置：取值范围、默认值、读盘归一化、面板提交的增量校验。
//
// 配置的唯一 owner 是 <dataPath>/config.json（设计文档第 3 节）：面板可改，MCP server 只读（发布任务时
// 据它校验分类）。所以本文件同时服务三个入口，而范围与默认值只能有一份：
// - CONFIG_LIMITS / CONFIG_CHOICES / DEFAULT_TASK_TYPES：范围与默认值的唯一出处，校验与归一化都从这里取值；
// - normalizeConfig：读盘内容视为不可信，逐字段判形，非法值回默认；
// - validateConfigPatch：面板改配置时逐字段校验，不合法时给出「哪个字段、给了什么、合法范围」的中文说明。
//
// 默认值不在这里再写一遍：defaultConfig() 就是 normalizeConfig({})，回默认的路径只有一条。
// 设计依据见 discuss/task-board-plugin-design.md 第 5 节（已确认决策）、第 6 节（汇报档位）、13.3（取值范围）。

import {
  describeValue,
  isRecord,
  readBoolean,
  readChoice,
  readNumber,
  readString,
} from "./normalize.mjs";

// 类型定义在同目录的 config/types.mjs（纯类型文件，与 core/types.mjs 同一分工）；这里用 @typedef 别名
// 再导出，别处 import("./config.mjs").BoardConfig 的写法不变，拆文件对使用者透明。
// 拆出去的原因：core/ 根目录文件数已到上限 8 个，而类型定义不产生运行时代码，单独放最干净。
/** @typedef {import("./config/types.mjs").TaskType} TaskType */
/** @typedef {import("./config/types.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./config/types.mjs").NumberLimit} NumberLimit */
/** @typedef {import("./config/types.mjs").ConfigLimits} ConfigLimits */
/** @typedef {import("./config/types.mjs").ConfigChoices} ConfigChoices */
/** @typedef {import("./config/types.mjs").NumberFieldKey} NumberFieldKey */
/** @typedef {import("./config/types.mjs").ChoiceFieldKey} ChoiceFieldKey */

/** 数值字段的取值范围（设计文档 13.3）。 */
export const CONFIG_LIMITS = /** @satisfies {ConfigLimits} */ ({
  scanIntervalMinutes: { min: 1, max: 60, default: 2 },
  maxConcurrent: { min: 1, max: 8, default: 3 },
  blockedAfterMinutes: { min: 1, max: 120, default: 10 },
  resultClipChars: { min: 40, max: 600, default: 120 },
  taskTypeCount: { min: 1, max: 30 },
});

/**
 * 枚举字段的取值与默认值（设计文档第 6 节、13.3）。
 *
 * 这里没有「子会话权限模式」：宿主只允许给插件自己项目里的会话指定权限模式
 * （capabilityGateway.ts 的 sessions.createSession），而本插件的子会话建在主任务所在的用户项目下，
 * 带上 mode 每次建会话都会被宿主拒绝（forbidden）。设置里留一个改不动的选项只会误导用户，所以这一项已经移除；
 * 子会话用宿主的缺省权限模式（build：改文件前先问用户）。
 */
export const CONFIG_CHOICES = /** @satisfies {ConfigChoices} */ ({
  reportDetail: { choices: ["minimal", "brief", "full"], default: "brief" },
  reportMode: { choices: ["all", "attention_only", "silent"], default: "all" },
});

/** 默认的六个分类（设计文档第 7 节）。 */
export const DEFAULT_TASK_TYPES = /** @type {TaskType[]} */ ([
  { key: "feature", label: "需求" },
  { key: "bug", label: "缺陷" },
  { key: "discussion", label: "讨论" },
  { key: "optimization", label: "优化" },
  { key: "docs", label: "文档" },
  { key: "research", label: "调研" },
]);

/** 错误说明里字段的中文名：按字段名查，新增字段时在这里加一行。 */
const FIELD_LABELS = /** @satisfies {Record<keyof BoardConfig, string>} */ ({
  scanIntervalMinutes: "扫描间隔（分钟）",
  maxConcurrent: "最大并发数",
  blockedAfterMinutes: "阻塞判定阈值（分钟）",
  claimReceipt: "认领回执",
  reportDetail: "汇报详细程度",
  reportMode: "汇报触发方式",
  resultClipChars: "结果截断字数",
  taskTypes: "分类表",
});

/**
 * 默认配置。每次返回新对象，调用方改动它不会污染常量。
 * @returns {BoardConfig}
 */
export function defaultConfig() {
  return normalizeConfig({});
}

/**
 * 把一个数值夹进合法范围：非有限数回默认值，小数截断（这些都是「分钟、个数、字数」，没有小数的意义），
 * 越界的夹到端点而不是回默认——旧版本的上限更大时，读盘不应把用户设过的值整个丢掉。
 * @param {unknown} value 读到的值
 * @param {NumberLimit} limit
 * @returns {number}
 */
function clampNumber(value, limit) {
  const number = readNumber(value);
  if (number === null) return limit.default;
  return Math.min(Math.max(Math.trunc(number), limit.min), limit.max);
}

/**
 * 归一化分类表：不是数组、或过滤后一项不剩，都回默认分类；重复的 key 只留第一个；超过上限的截掉。
 * @param {unknown} raw
 * @returns {TaskType[]}
 */
function normalizeTaskTypes(raw) {
  if (!Array.isArray(raw)) return copyTaskTypes(DEFAULT_TASK_TYPES);
  /** @type {TaskType[]} */
  const types = [];
  for (const item of /** @type {unknown[]} */ (raw)) {
    const type = normalizeTaskType(item);
    if (type !== null && !types.some((existing) => existing.key === type.key)) types.push(type);
    if (types.length >= CONFIG_LIMITS.taskTypeCount.max) break;
  }
  return types.length === 0 ? copyTaskTypes(DEFAULT_TASK_TYPES) : types;
}

/**
 * 读一个分类：key 与 label 去掉首尾空白后都非空才算。
 * @param {unknown} raw
 * @returns {TaskType | null}
 */
function normalizeTaskType(raw) {
  if (!isRecord(raw)) return null;
  const key = readString(raw.key)?.trim() ?? "";
  const label = readString(raw.label)?.trim() ?? "";
  return key === "" || label === "" ? null : { key, label };
}

/**
 * 复制一份分类表（数组与每一项都是新的）。
 * @param {TaskType[]} types
 * @returns {TaskType[]}
 */
function copyTaskTypes(types) {
  return types.map(({ key, label }) => ({ key, label }));
}

/**
 * 读盘内容的归一化：不是对象就当空配置；逐字段判形，非法值回默认。
 * @param {unknown} raw
 * @returns {BoardConfig}
 */
export function normalizeConfig(raw) {
  const record = isRecord(raw) ? raw : {};
  return {
    scanIntervalMinutes: clampNumber(record.scanIntervalMinutes, CONFIG_LIMITS.scanIntervalMinutes),
    maxConcurrent: clampNumber(record.maxConcurrent, CONFIG_LIMITS.maxConcurrent),
    blockedAfterMinutes: clampNumber(record.blockedAfterMinutes, CONFIG_LIMITS.blockedAfterMinutes),
    claimReceipt: readBoolean(record.claimReceipt) ?? true,
    reportDetail:
      readChoice(record.reportDetail, CONFIG_CHOICES.reportDetail.choices) ??
      CONFIG_CHOICES.reportDetail.default,
    reportMode:
      readChoice(record.reportMode, CONFIG_CHOICES.reportMode.choices) ??
      CONFIG_CHOICES.reportMode.default,
    resultClipChars: clampNumber(record.resultClipChars, CONFIG_LIMITS.resultClipChars),
    taskTypes: normalizeTaskTypes(record.taskTypes),
  };
}

/**
 * 校验面板提交的配置增量。每个出现的字段都必须合法（不夹、不回默认——面板填错了要让它看见，而不是悄悄改掉）；
 * 没出现的字段保持 current 里的值。
 * @param {unknown} patch 要修改的字段
 * @param {BoardConfig} current 当前配置
 * @returns {{ok: true, config: BoardConfig} | {ok: false, error: string}} config 是合并后的完整新配置
 */
export function validateConfigPatch(patch, current) {
  if (!isRecord(patch)) {
    return { ok: false, error: `配置必须是对象，收到的是 ${describeValue(patch)}` };
  }
  for (const [key, value] of Object.entries(patch)) {
    const error = checkField(key, value);
    if (error !== null) return { ok: false, error };
  }
  return { ok: true, config: normalizeConfig({ ...current, ...patch }) };
}

/**
 * 校验增量里的一个字段。
 * @param {string} key 字段名
 * @param {unknown} value 字段值
 * @returns {string | null} 不合法时的中文说明
 */
function checkField(key, value) {
  switch (key) {
    case "scanIntervalMinutes":
    case "maxConcurrent":
    case "blockedAfterMinutes":
    case "resultClipChars":
      return checkNumber(key, value);
    case "claimReceipt":
      return typeof value === "boolean" ? null : failure("claimReceipt", "必须是开或关", value);
    case "reportDetail":
    case "reportMode":
      return checkChoice(key, value);
    case "taskTypes":
      return checkTaskTypes(value);
    default:
      return `不认识的配置项：${JSON.stringify(key)}`;
  }
}

/**
 * 拼一句给用户看的错误说明：字段的中文名与字段名、合法范围、实际收到的值。
 * @param {keyof BoardConfig} key
 * @param {string} rule 合法范围的说明
 * @param {unknown} value 实际收到的值
 * @returns {string}
 */
function failure(key, rule, value) {
  return `${FIELD_LABELS[key]}[${key}] ${rule}，收到的是 ${describeValue(value)}`;
}

/**
 * 数值字段必须是范围内的整数。
 * @param {NumberFieldKey} key
 * @param {unknown} value
 * @returns {string | null}
 */
function checkNumber(key, value) {
  const limit = CONFIG_LIMITS[key];
  const valid =
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= limit.min &&
    value <= limit.max;
  return valid ? null : failure(key, `必须是 ${limit.min} 到 ${limit.max} 之间的整数`, value);
}

/**
 * 枚举字段必须在取值集合里。
 * @param {ChoiceFieldKey} key
 * @param {unknown} value
 * @returns {string | null}
 */
function checkChoice(key, value) {
  const { choices } = CONFIG_CHOICES[key];
  return choices.some((choice) => choice === value)
    ? null
    : failure(key, `必须是 ${choices.join("、")} 之一`, value);
}

/**
 * 分类表必须是 1 到上限项的数组，每项 key 与 label 非空，key 不重复。
 * @param {unknown} value
 * @returns {string | null}
 */
function checkTaskTypes(value) {
  if (!Array.isArray(value)) return failure("taskTypes", "必须是数组", value);
  const items = /** @type {unknown[]} */ (value);
  const { min, max } = CONFIG_LIMITS.taskTypeCount;
  if (items.length < min || items.length > max) {
    return failure("taskTypes", `必须有 ${min} 到 ${max} 项`, value);
  }
  /** @type {Set<string>} */
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    const type = normalizeTaskType(item);
    const position = `第 ${index + 1} 项`;
    if (type === null)
      return `${FIELD_LABELS.taskTypes}${position}的 key 与 label 都必须是非空字符串，收到的是 ${describeValue(item)}`;
    if (seen.has(type.key))
      return `${FIELD_LABELS.taskTypes}里 key「${type.key}」重复（第 ${index + 1} 项）`;
    seen.add(type.key);
  }
  return null;
}
