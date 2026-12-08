// getBoard 顶层字段的判形与装配。
//
// 任务、brief、主任务信息的判形在 normalize.mjs；这里管其余部分——配置、取值范围、调度器状态、焦点会话、
// 分类显示名——并把它们装配成 BoardSnapshot。从快照算出「该显示什么、能做什么」的纯函数（筛选、分段计数、
// 分组排序、可用操作）在 projection.mjs：只算一次、不碰 DOM，看板页的三个脚本都从那里取，渲染里就不散落业务规则。
// StatusFilter 的定义留在本文件：board-core.mjs 从这里 import 它——页面脚本没有模块系统，类型按文件分工。

"use strict";

/** @typedef {import("./shared.mjs").TaskView} TaskView */
/** @typedef {import("./shared.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./shared.mjs").ConfigLimits} ConfigLimits */
/** @typedef {import("./shared.mjs").SchedulerView} SchedulerView */
/** @typedef {import("./shared.mjs").FocusSession} FocusSession */
/** @typedef {import("./shared.mjs").LimitView} LimitView */
/** @typedef {import("./shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("../../../core/config.mjs").TaskType} TaskType */

/** 筛选栏的状态分段（「进行中」含认领中的瞬态）与「全部」。 @typedef {"todo" | "running" | "blocked" | "done" | "failed" | "canceled" | "all"} StatusFilter */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} SnapshotApi
 * @property {(raw: unknown) => BoardSnapshot | null} normalizeSnapshot
 */

/** 判形阶段结束时的交接对象；投影成员由 projection.mjs 补上。 @typedef {import("./render.mjs").RenderBase & SnapshotApi} SnapshotNormalizeBase */

/** 判形与投影合起来提供的交接对象，后续脚本按它读取挂载点。 @typedef {SnapshotNormalizeBase & import("./projection.mjs").ProjectionApi} SnapshotBase */

(() => {
  const base = /** @type {import("./render.mjs").RenderBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const {
    isRecord,
    readString,
    readNumber,
    readBoolean,
    readChoice,
    CHOICES,
    normalizeBrief,
    normalizeTask,
    normalizeParent,
    normalizeMapped,
  } = base;

  /** CONFIG_LIMITS 的键；limits 里只认这五个。 */
  const LIMIT_KEYS = /** @type {(keyof ConfigLimits)[]} */ ([
    "scanIntervalMinutes",
    "maxConcurrent",
    "blockedAfterMinutes",
    "resultClipChars",
    "taskTypeCount",
  ]);
  /**
   * 配置字段的回退值，与 core/config.mjs 的默认值相同。只在 getBoard 返回的 config 缺字段、且 limits 里也没有
   * 默认值时用到（正常情况下扩展进程总返回完整的 config 与 limits）——放在页面里是为了数据不完整时页面也不崩。
   * @type {Omit<BoardConfig, "taskTypes">}
   */
  const FALLBACK_CONFIG = {
    scanIntervalMinutes: 2,
    maxConcurrent: 3,
    blockedAfterMinutes: 10,
    resultClipChars: 120,
    claimReceipt: true,
    reportDetail: "brief",
    reportMode: "all",
  };

  // ---------------------------------------------------------------- 判形
  /** 读一个数值配置项的范围。三个数各自判形，缺失为 null。 @param {unknown} raw @returns {LimitView} */
  function normalizeLimit(raw) {
    const record = isRecord(raw) ? raw : {};
    return {
      min: readNumber(record.min),
      max: readNumber(record.max),
      default: readNumber(record.default),
    };
  }

  /**
   * 读全部范围（getBoard 返回的 limits，形状同 core/config.mjs 的 CONFIG_LIMITS，设计文档 13.5）。只认已知的五个键。
   * @param {unknown} raw
   * @returns {BoardSnapshot["limits"]}
   */
  function normalizeLimits(raw) {
    /** @type {BoardSnapshot["limits"]} */
    const limits = {};
    if (isRecord(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        const known = readChoice(key, LIMIT_KEYS);
        if (known !== null) limits[known] = normalizeLimit(value);
      }
    }
    return limits;
  }

  /**
   * 读分类表：key 与 label 去掉首尾空白后都非空才算，重复的 key 只留第一个。
   * @param {unknown} raw
   * @returns {TaskType[]}
   */
  function normalizeTaskTypes(raw) {
    /** @type {TaskType[]} */
    const types = [];
    for (const item of Array.isArray(raw) ? /** @type {unknown[]} */ (raw) : []) {
      if (!isRecord(item)) continue;
      const key = readString(item.key)?.trim() ?? "";
      const label = readString(item.label)?.trim() ?? "";
      if (key !== "" && label !== "" && !types.some((type) => type.key === key))
        types.push({ key, label });
    }
    return types;
  }

  /**
   * 读配置。数值字段非法时回默认值：先取 limits 里的默认值，再退到页面内置的回退值。
   * @param {unknown} raw
   * @param {BoardSnapshot["limits"]} limits 已判形的范围
   * @returns {BoardConfig}
   */
  function normalizeConfig(raw, limits) {
    const record = isRecord(raw) ? raw : {};
    /** @param {"scanIntervalMinutes" | "maxConcurrent" | "blockedAfterMinutes" | "resultClipChars"} key */
    const numeric = (key) =>
      readNumber(record[key]) ?? limits[key]?.default ?? FALLBACK_CONFIG[key];
    return {
      scanIntervalMinutes: numeric("scanIntervalMinutes"),
      maxConcurrent: numeric("maxConcurrent"),
      blockedAfterMinutes: numeric("blockedAfterMinutes"),
      resultClipChars: numeric("resultClipChars"),
      claimReceipt: readBoolean(record.claimReceipt) ?? FALLBACK_CONFIG.claimReceipt,
      reportDetail:
        readChoice(record.reportDetail, CHOICES.reportDetail) ?? FALLBACK_CONFIG.reportDetail,
      reportMode: readChoice(record.reportMode, CHOICES.reportMode) ?? FALLBACK_CONFIG.reportMode,
      taskTypes: normalizeTaskTypes(record.taskTypes),
    };
  }

  /** 读调度器状态；缺字段的回默认。 @param {unknown} raw @returns {SchedulerView} */
  function normalizeScheduler(raw) {
    const record = isRecord(raw) ? raw : {};
    return {
      lastScanAt: readNumber(record.lastScanAt),
      nextScanAt: readNumber(record.nextScanAt),
      running: readBoolean(record.running) ?? false,
      lastError: readString(record.lastError) ?? "",
      scanCount: readNumber(record.scanCount) ?? 0,
    };
  }

  /** 读当前焦点会话：sessionId 非空才算有，否则当作没有。 @param {unknown} raw @returns {FocusSession | null} */
  function normalizeFocusSession(raw) {
    if (!isRecord(raw)) return null;
    const sessionId = readString(raw.sessionId)?.trim() ?? "";
    return sessionId === "" ? null : { sessionId, title: readString(raw.title) ?? "" };
  }

  /**
   * 读整份 getBoard 的返回。顶层不是对象时返回 null，页面按「读取失败」处理。
   * @param {unknown} raw
   * @returns {BoardSnapshot | null}
   */
  function normalizeSnapshot(raw) {
    if (!isRecord(raw)) return null;
    const limits = normalizeLimits(raw.limits);
    /** @type {BoardSnapshot["tasks"]} */
    const tasks = [];
    for (const item of Array.isArray(raw.tasks) ? /** @type {unknown[]} */ (raw.tasks) : []) {
      const task = normalizeTask(item);
      if (task !== null) tasks.push(task);
    }
    return {
      locale: readString(raw.locale) ?? "",
      config: normalizeConfig(raw.config, limits),
      tasks,
      briefs: normalizeMapped(raw.briefs, normalizeBrief),
      parents: normalizeMapped(raw.parents, normalizeParent),
      scheduler: normalizeScheduler(raw.scheduler),
      focusSession: normalizeFocusSession(raw.focusSession),
      typeLabels: normalizeMapped(raw.typeLabels, (value) => readString(value) ?? ""),
      limits,
    };
  }

  /** @type {SnapshotApi} */
  const extra = { normalizeSnapshot };
  Object.assign(base, extra);
})();
