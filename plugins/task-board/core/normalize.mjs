// 看板数据的归一化：把读盘内容（视为不可信）变成类型完整的 Board。
//
// board.json 与 config.json 只有扩展进程写，但读的一方仍不能信任它们：文件可能被手改、被旧版本写过、
// 在磁盘上损坏，甚至被别的程序写入。所以每次读盘都过一遍这里，出来的对象才敢直接当 Board 用。
//
// 原则：逐字段判形；非法值回默认，只有丢了身份的任务（没有 id、主任务、标题，或状态、优先级非法）
// 才整条丢弃——留下一条状态不认识的任务，调度器每一步都要防它，不如不留下。
//
// 本文件只做判形与回默认，不做业务校验（那是 apply.mjs 的事），也不做 IO。
// 设计依据见 discuss/task-board-plugin-design.md 第 3 节（数据归属）、第 7 节（任务模型）。

import { emptyBoard } from "./model.mjs";
import { BOARD_VERSION, TASK_STATUSES } from "./types.mjs";

/** @typedef {import("./types.mjs").Task} Task */
/** @typedef {import("./types.mjs").TaskStatus} TaskStatus */
/** @typedef {import("./types.mjs").Priority} Priority */
/** @typedef {import("./types.mjs").Brief} Brief */
/** @typedef {import("./types.mjs").RefineJob} RefineJob */
/** @typedef {import("./types.mjs").HostSessionRef} HostSessionRef */
/** @typedef {import("./types.mjs").ParentInfo} ParentInfo */
/** @typedef {import("./types.mjs").Board} Board */

/** 优先级的全集。apply.mjs 校验发布输入时也用它。 */
export const PRIORITIES = /** @type {Priority[]} */ (["high", "medium", "low"]);

/** 详细说明来源的全集。 */
const DETAILS_SOURCES = /** @type {Task["detailsSource"][]} */ ([
  "none",
  "publish",
  "manual",
  "refined",
]);

/**
 * 当对象当作字典用时不能出现的键：对普通对象执行 `obj["__proto__"] = x` 改的是原型而不是一个条目，
 * `obj["constructor"]` 读到的是继承来的函数。主任务 id 的真实形态是 `sess_…`，不会与它们撞名，
 * 所以从读盘内容重建字典时直接跳过这三个键。
 */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * 值是不是一个普通对象（可以按字段读取）；数组、null、日期等都不算。
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读一个字符串字段：不是字符串时返回 null，由调用方决定回什么默认值。
 * @param {unknown} value
 * @returns {string | null}
 */
export function readString(value) {
  return typeof value === "string" ? value : null;
}

/**
 * 读一个数值字段：不是有限数（NaN、Infinity、非数字）时返回 null。
 * @param {unknown} value
 * @returns {number | null}
 */
export function readNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 读一个布尔字段：不是布尔时返回 null。
 * @param {unknown} value
 * @returns {boolean | null}
 */
export function readBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

/**
 * 值在给定的取值集合里就原样返回，否则 null。用于状态、优先级这类枚举字段。
 * @template T
 * @param {unknown} value
 * @param {readonly T[]} choices
 * @returns {T | null}
 */
export function readChoice(value, choices) {
  return choices.find((choice) => choice === value) ?? null;
}

/**
 * 错误说明里展示一个收到的值：字符串加引号并截断，数组与对象只说形状。
 * 值来自模型或面板，可能很长，不能原样塞进一句提示里。
 * @param {unknown} value
 * @returns {string}
 */
export function describeValue(value) {
  if (typeof value === "string") {
    return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);
  }
  if (Array.isArray(value)) return `数组（${value.length} 项）`;
  if (value !== null && typeof value === "object") return "对象";
  return String(value);
}

/**
 * 读主任务会话的引用（宿主 session-control 的会话引用里，本扩展用得到的字段）。
 * 身份字段 sessionId 缺失就整个引用丢弃；其余字段非法时省略，调用方据「有没有 project」判断能不能建子会话。
 * @param {unknown} raw
 * @returns {HostSessionRef | null}
 */
export function normalizeHostSessionRef(raw) {
  if (!isRecord(raw)) return null;
  const sessionId = readString(raw.sessionId);
  if (sessionId === null || sessionId === "") return null;
  const identity = readString(raw.workspaceIdentity);
  const sourceServerId = readString(raw.sourceServerId);
  const project = normalizeProjectRef(raw.project);
  return {
    sessionId,
    workspacePath: readString(raw.workspacePath) ?? "",
    ...(identity !== null && identity !== "" ? { workspaceIdentity: identity } : {}),
    ...(sourceServerId !== null && sourceServerId !== "" ? { sourceServerId } : {}),
    ...(project === null ? {} : { project }),
  };
}

/**
 * 读引用里的项目归属：建子会话时要原样传回宿主，所以只在它完全合法时保留。
 * @param {unknown} raw
 * @returns {NonNullable<HostSessionRef["project"]> | null}
 */
function normalizeProjectRef(raw) {
  if (!isRecord(raw) || raw.kind !== "app") return null;
  const projectId = readString(raw.projectId);
  if (projectId === null || projectId === "") return null;
  const sourceServerId = readString(raw.sourceServerId);
  return {
    kind: "app",
    projectId,
    ...(sourceServerId !== null && sourceServerId !== "" ? { sourceServerId } : {}),
  };
}

/**
 * 读一个 brief：两段内容都是字符串才算；空串保留（面板可能先建后填）。
 * @param {unknown} raw
 * @returns {Brief | null}
 */
export function normalizeBrief(raw) {
  if (!isRecord(raw)) return null;
  const premise = readString(raw.premise);
  const conclusions = readString(raw.conclusions);
  if (premise === null || conclusions === null) return null;
  return { premise, conclusions, updatedAt: readNumber(raw.updatedAt) ?? 0 };
}

/**
 * 读一条任务。缺 id、主任务、标题，或状态、优先级不在合法取值里，返回 null（整条丢弃）；
 * 其余字段的非法值回默认。
 * @param {unknown} raw
 * @returns {Task | null}
 */
export function normalizeTask(raw) {
  if (!isRecord(raw)) return null;
  const id = readString(raw.id);
  const parentSessionId = readString(raw.parentSessionId);
  const title = readString(raw.title)?.trim() ?? "";
  const status = readChoice(raw.status, TASK_STATUSES);
  const priority = readChoice(raw.priority, PRIORITIES);
  if (id === null || id === "" || parentSessionId === null || parentSessionId === "") return null;
  if (title === "" || status === null || priority === null) return null;
  const details = readString(raw.details) ?? "";
  return {
    id,
    parentSessionId,
    type: readString(raw.type) ?? "",
    title,
    details,
    detailsSource:
      readChoice(raw.detailsSource, DETAILS_SOURCES) ?? (details === "" ? "none" : "publish"),
    acceptance: readString(raw.acceptance) ?? "",
    priority,
    status,
    assigneeSessionId: readNonEmptyString(raw.assigneeSessionId),
    inheritedBrief: normalizeBrief(raw.inheritedBrief),
    resultSummary: readString(raw.resultSummary) ?? "",
    docsNote: readString(raw.docsNote) ?? "",
    docsReported: readBoolean(raw.docsReported) ?? false,
    claimedAt: readNumber(raw.claimedAt),
    doneAt: readNumber(raw.doneAt),
    receiptAt: readNumber(raw.receiptAt),
    reportedAt: readNumber(raw.reportedAt),
    blockedSince: readNumber(raw.blockedSince),
    blockedNotified: readBoolean(raw.blockedNotified) ?? false,
    sawRunning: readBoolean(raw.sawRunning) ?? false,
    claimFailures: readCount(raw.claimFailures) ?? 0,
    attemptEpoch: readCount(raw.attemptEpoch) ?? 0,
    lastError: readString(raw.lastError) ?? "",
    refine: normalizeRefineJob(raw.refine),
    createdAt: readNumber(raw.createdAt) ?? 0,
    updatedAt: readNumber(raw.updatedAt) ?? 0,
  };
}

/**
 * 读一个「非空字符串或 null」的字段（如执行者会话 id）：空串与非法值都当作没有。
 * @param {unknown} value
 * @returns {string | null}
 */
function readNonEmptyString(value) {
  const text = readString(value);
  return text === null || text === "" ? null : text;
}

/**
 * 读一个非负整数字段（如认领失败次数）。
 * @param {unknown} value
 * @returns {number | null}
 */
function readCount(value) {
  const count = readNumber(value);
  return count !== null && Number.isInteger(count) && count >= 0 ? count : null;
}

/**
 * 读一个进行中的「完善说明」：扩写会话 id 与发起时刻缺一不可，否则当作没有进行中的扩写。
 * @param {unknown} raw
 * @returns {RefineJob | null}
 */
function normalizeRefineJob(raw) {
  if (!isRecord(raw)) return null;
  const sessionId = readNonEmptyString(raw.sessionId);
  const startedAt = readNumber(raw.startedAt);
  if (sessionId === null || startedAt === null) return null;
  return { sessionId, startedAt, sawRunning: readBoolean(raw.sawRunning) ?? false };
}

/**
 * 读主任务信息。
 * @param {unknown} raw
 * @returns {ParentInfo | null}
 */
export function normalizeParentInfo(raw) {
  if (!isRecord(raw)) return null;
  return {
    title: readString(raw.title) ?? "",
    sessionRef: normalizeHostSessionRef(raw.sessionRef),
    missing: readBoolean(raw.missing) ?? false,
    unreachable: readBoolean(raw.unreachable) ?? false,
    updatedAt: readNumber(raw.updatedAt) ?? 0,
  };
}

/**
 * 重建一个「主任务 id → 内容」的字典：值非法的条目丢掉，危险键跳过。
 * @template T
 * @param {unknown} raw
 * @param {(value: unknown) => T | null} normalizeValue
 * @returns {Record<string, T>}
 */
function normalizeMapped(raw, normalizeValue) {
  if (!isRecord(raw)) return {};
  /** @type {[string, T][]} */
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (key === "" || UNSAFE_KEYS.has(key)) continue;
    const normalized = normalizeValue(value);
    if (normalized !== null) entries.push([key, normalized]);
  }
  return Object.fromEntries(entries);
}

/**
 * 读整份看板。顶层不是对象或版本不认识时返回空看板（设计文档 13.3：版本不认识 → emptyBoard）。
 * @param {unknown} raw
 * @returns {Board}
 */
export function normalizeBoard(raw) {
  if (!isRecord(raw) || raw.version !== BOARD_VERSION) return emptyBoard();
  const items = Array.isArray(raw.tasks) ? /** @type {unknown[]} */ (raw.tasks) : [];
  /** @type {Task[]} */
  const tasks = [];
  for (const item of items) {
    const task = normalizeTask(item);
    if (task !== null) tasks.push(task);
  }
  return {
    version: BOARD_VERSION,
    tasks,
    briefs: normalizeMapped(raw.briefs, normalizeBrief),
    parents: normalizeMapped(raw.parents, normalizeParentInfo),
  };
}
