// 看板内容的判形与派生查询：把 getBoard 返回里的任务、brief、主任务信息变成页面敢直接用的对象。
//
// getBoard 的返回来自扩展进程，但跨过了宿主桥，页面仍按不可信数据处理（设计文档 13.2）：逐字段判形，
// 非法值回默认；只有丢了身份的任务（没有 id、主任务、标题，或状态、优先级不合法）才整条丢弃——与
// core/normalize.mjs 读盘时的取舍一致。这里不能直接复用 core 的函数：页面脚本是内联进单个 HTML 的，没有模块系统。
// 页面只投影 TaskView / ParentView / BriefView（Task 等类型的子集，见 shared.mjs），所以这里也只判形这些字段。
// 前半部分是所有判形共用的基础读取，后面每个脚本都从这里取；后半部分是从看板内容派生的只读查询（分类显示名、
// 分类下的任务数、主任务候选），两个页面都要用。全部是纯函数，不改入参。

"use strict";

/** @typedef {import("./shared.mjs").TaskView} TaskView */
/** @typedef {import("./shared.mjs").ParentView} ParentView */
/** @typedef {import("./shared.mjs").BriefView} BriefView */
/** @typedef {import("./shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./shared.mjs").ParentOption} ParentOption */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} NormalizeApi
 * @property {(value: unknown) => value is Record<string, unknown>} isRecord
 * @property {(value: unknown) => string | null} readString
 * @property {(value: unknown) => number | null} readNumber
 * @property {(value: unknown) => boolean | null} readBoolean
 * @property {<T>(value: unknown, choices: readonly T[]) => T | null} readChoice
 * @property {(value: unknown) => string | null} readNonEmptyString
 * @property {(raw: unknown) => BriefView | null} normalizeBrief
 * @property {(raw: unknown) => TaskView | null} normalizeTask
 * @property {(raw: unknown) => ParentView} normalizeParent
 * @property {<T>(raw: unknown, normalizeValue: (value: unknown) => T | null) => Record<string, T>} normalizeMapped
 * @property {(error: unknown) => string} describeError
 * @property {(snapshot: BoardSnapshot) => Record<string, string>} typeLabelMap
 * @property {(snapshot: BoardSnapshot) => Record<string, number>} countTasksByType
 * @property {(snapshot: BoardSnapshot) => ParentOption[]} parentOptions
 * @property {(snapshot: BoardSnapshot, sessionId: string) => string} parentTitle
 */

/** shared.mjs 与本文件一起提供的交接对象。 @typedef {import("./shared.mjs").SharedApi & NormalizeApi} NormalizedApi */

(() => {
  const base = /** @type {import("./shared.mjs").SharedApi} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const { TASK_STATUSES, PRIORITIES } = base;

  /**
   * 当对象当作字典用时不能出现的键：普通对象上 __proto__ / constructor / prototype 读到的不是自己的条目。
   * 主任务 id 的真实形态是 sess_…，不会与它们撞名，从不可信数据重建字典时直接跳过。
   */
  const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  // ---------------------------------------------------------------- 基础读取
  /**
   * 值是不是一个普通对象（可以按字段读取）；数组、null 都不算。
   * @param {unknown} value
   * @returns {value is Record<string, unknown>}
   */
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  /** 读一个字符串字段：不是字符串时返回 null，由调用方决定回什么默认值。 @param {unknown} value @returns {string | null} */
  function readString(value) {
    return typeof value === "string" ? value : null;
  }

  /** 读一个数值字段：NaN、Infinity、非数字都返回 null。 @param {unknown} value @returns {number | null} */
  function readNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  /** 读一个布尔字段：不是布尔时返回 null。 @param {unknown} value @returns {boolean | null} */
  function readBoolean(value) {
    return typeof value === "boolean" ? value : null;
  }

  /**
   * 值在给定的取值集合里就原样返回，否则 null。用于状态、优先级这类枚举字段。
   * @template T
   * @param {unknown} value
   * @param {readonly T[]} choices
   * @returns {T | null}
   */
  function readChoice(value, choices) {
    return choices.find((choice) => choice === value) ?? null;
  }

  /** 读一个「非空字符串或 null」的字段：空串与非法值都当作没有。 @param {unknown} value @returns {string | null} */
  function readNonEmptyString(value) {
    const text = readString(value);
    return text === null || text === "" ? null : text;
  }

  /**
   * 错误的说明文字：工具抛出的中文说明、桥拒绝的原因都在 message 里。
   * @param {unknown} error
   * @returns {string}
   */
  function describeError(error) {
    return error instanceof Error ? error.message : String(error);
  }

  // ---------------------------------------------------------------- 判形
  /**
   * 读一个 brief：两段内容都是字符串才算；空串保留（面板可能先建后填）。
   * @param {unknown} raw
   * @returns {BriefView | null}
   */
  function normalizeBrief(raw) {
    if (!isRecord(raw)) return null;
    const premise = readString(raw.premise);
    const conclusions = readString(raw.conclusions);
    return premise === null || conclusions === null ? null : { premise, conclusions };
  }

  /**
   * 读一条任务。缺 id、主任务、标题，或状态、优先级不合法时返回 null（整条丢弃）；其余字段的非法值回默认。
   * @param {unknown} raw
   * @returns {TaskView | null}
   */
  function normalizeTask(raw) {
    if (!isRecord(raw)) return null;
    const id = readNonEmptyString(raw.id);
    const parentSessionId = readNonEmptyString(raw.parentSessionId);
    const title = readString(raw.title)?.trim() ?? "";
    const status = readChoice(raw.status, TASK_STATUSES);
    const priority = readChoice(raw.priority, PRIORITIES);
    if (
      id === null ||
      parentSessionId === null ||
      title === "" ||
      status === null ||
      priority === null
    )
      return null;
    // 页面只关心「有没有进行中的完善说明」：有扩写会话 id 才算有。
    /** @type {TaskView["refine"]} */
    let refine = null;
    if (isRecord(raw.refine)) {
      const sessionId = readNonEmptyString(raw.refine.sessionId);
      if (sessionId !== null) {
        refine = { sessionId, startedAt: readNumber(raw.refine.startedAt) ?? 0, sawRunning: false };
      }
    }
    return {
      id,
      parentSessionId,
      type: readString(raw.type) ?? "",
      title,
      details: readString(raw.details) ?? "",
      acceptance: readString(raw.acceptance) ?? "",
      priority,
      status,
      assigneeSessionId: readNonEmptyString(raw.assigneeSessionId),
      resultSummary: readString(raw.resultSummary) ?? "",
      docsNote: readString(raw.docsNote) ?? "",
      docsReported: readBoolean(raw.docsReported) ?? false,
      lastError: readString(raw.lastError) ?? "",
      refine,
      createdAt: readNumber(raw.createdAt) ?? 0,
      updatedAt: readNumber(raw.updatedAt) ?? 0,
    };
  }

  /**
   * 读主任务信息；缺字段的回默认。
   * @param {unknown} raw
   * @returns {ParentView}
   */
  function normalizeParent(raw) {
    const record = isRecord(raw) ? raw : {};
    return {
      title: readString(record.title) ?? "",
      missing: readBoolean(record.missing) ?? false,
      unreachable: readBoolean(record.unreachable) ?? false,
    };
  }

  /**
   * 重建一个「主任务 id → 内容」的字典：危险键跳过，normalizeValue 返回 null 的条目丢弃，其余逐个判形。
   * @template T
   * @param {unknown} raw
   * @param {(value: unknown) => T | null} normalizeValue
   * @returns {Record<string, T>}
   */
  function normalizeMapped(raw, normalizeValue) {
    /** @type {[string, T][]} */
    const entries = [];
    if (isRecord(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        if (key === "" || UNSAFE_KEYS.has(key)) continue;
        const normalized = normalizeValue(value);
        if (normalized !== null) entries.push([key, normalized]);
      }
    }
    return Object.fromEntries(entries);
  }

  // ---------------------------------------------------------------- 派生查询
  /**
   * 分类 key → 显示名。以配置里的分类表为准（它同时是「分类是否存在」的依据），工具给的 typeLabels 只用来补缺。
   * @param {BoardSnapshot} snapshot
   * @returns {Record<string, string>}
   */
  function typeLabelMap(snapshot) {
    /** @type {[string, string][]} */
    const entries = Object.entries(snapshot.typeLabels);
    for (const type of snapshot.config.taskTypes) entries.push([type.key, type.label]);
    return Object.fromEntries(entries);
  }

  /**
   * 每个分类下的任务数（含已完成等终态任务）：删除分类前的提示与拦截按它判断。
   * @param {BoardSnapshot} snapshot
   * @returns {Record<string, number>}
   */
  function countTasksByType(snapshot) {
    /** @type {Record<string, number>} */
    const counts = {};
    // 先 hasOwn 再取：分类 key 来自任务数据，撞上 constructor 这类键时直接取会读到继承来的成员。
    for (const task of snapshot.tasks) {
      counts[task.type] = (Object.hasOwn(counts, task.type) ? counts[task.type] : 0) + 1;
    }
    return counts;
  }

  /**
   * 主任务的标题；读不到时为空串。
   * 先判形再取字段：主任务 id 来自任务数据，撞上 prototype 这类键时按字段取会读到继承来的东西。
   * @param {BoardSnapshot} snapshot
   * @param {string} sessionId
   * @returns {string}
   */
  function parentTitle(snapshot, sessionId) {
    // 先 hasOwn 再取：主任务 id 来自任务数据，按它取可能取到原型链上的成员（id 是 __proto__ 时会取到 Object.prototype）。
    if (!Object.hasOwn(snapshot.parents, sessionId)) return "";
    const info = snapshot.parents[sessionId];
    return isRecord(info) ? (readString(info.title) ?? "") : "";
  }

  /**
   * 主任务候选：已有的主任务按最近有动静的任务排在前面，当前焦点会话不在其中时排在最前。
   * @param {BoardSnapshot} snapshot
   * @returns {ParentOption[]}
   */
  function parentOptions(snapshot) {
    /** 某个主任务名下最近一次任务变更的时刻；没有任务时为 0。 @param {string} sessionId */
    const lastActiveAt = (sessionId) =>
      snapshot.tasks.reduce(
        (latest, task) =>
          task.parentSessionId === sessionId ? Math.max(latest, task.updatedAt) : latest,
        0,
      );
    const existing = Object.keys(snapshot.parents).sort(
      (left, right) => lastActiveAt(right) - lastActiveAt(left) || left.localeCompare(right),
    );
    const focusId = snapshot.focusSession?.sessionId ?? null;
    /** @type {ParentOption[]} */
    const options = [];
    const focus = snapshot.focusSession;
    if (focus !== null && !existing.includes(focus.sessionId)) {
      options.push({ sessionId: focus.sessionId, title: focus.title, focused: true });
    }
    for (const sessionId of existing) {
      options.push({
        sessionId,
        title: parentTitle(snapshot, sessionId),
        focused: sessionId === focusId,
      });
    }
    return options;
  }

  /** @type {NormalizeApi} */
  const extra = {
    isRecord,
    readString,
    readNumber,
    readBoolean,
    readChoice,
    readNonEmptyString,
    normalizeBrief,
    normalizeTask,
    normalizeParent,
    normalizeMapped,
    describeError,
    typeLabelMap,
    countTasksByType,
    parentOptions,
    parentTitle,
  };
  Object.assign(base, extra);
})();
