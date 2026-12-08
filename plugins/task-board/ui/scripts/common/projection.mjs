// 看板快照的投影：从 BoardSnapshot 算出「该显示什么、能做什么」的纯函数——筛选、分段计数、分组排序、可用操作。
//
// 判形（getBoard 的返回 → BoardSnapshot）在 snapshot.mjs，本文件只用判好的快照：只算一次、不碰 DOM，
// 看板页的三个脚本与设置页都从这里取，渲染里就不散落业务规则。全部纯函数、不改入参。

"use strict";

/** @typedef {import("./shared.mjs").TaskView} TaskView */
/** @typedef {import("./shared.mjs").TaskStatus} TaskStatus */
/** @typedef {import("./shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./snapshot.mjs").StatusFilter} StatusFilter */

/** 一组任务：同一个主任务名下的任务，已排好序。 @typedef {{parentSessionId: string, tasks: TaskView[]}} TaskGroup */

/**
 * 一条任务在面板上可用的操作。refine 是三态：可发起 / 正在完善说明（refine 有值）/ 不显示。
 * @typedef {{refine: "available" | "running" | "none", edit: boolean, cancel: boolean,
 *   reopen: boolean, resend: boolean, claim: boolean}} TaskActions
 */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} ProjectionApi
 * @property {{key: StatusFilter, text: string, statuses: readonly TaskStatus[]}[]} SEGMENTS
 * @property {(snapshot: BoardSnapshot, status: StatusFilter, typeFilter: string) => TaskView[]} filterTasks
 * @property {(snapshot: BoardSnapshot, typeFilter: string) => Map<StatusFilter, number>} segmentCounts
 * @property {(tasks: TaskView[]) => TaskGroup[]} groupTasks
 * @property {(task: TaskView) => TaskActions} actionsFor
 */

/** snapshot.mjs 判形之后、本文件投影之前的交接对象。 @typedef {import("./snapshot.mjs").SnapshotNormalizeBase} ProjectionInput */

(() => {
  const base = /** @type {ProjectionInput} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const { TASK_STATUSES, PRIORITIES } = base;

  /**
   * 状态分段：筛选栏上七段的顺序、文案键与每段包含的任务状态。「进行中」包含认领中——它只是创建子会话
   * 瞬间的中间态，在用户看来就是进行中。
   * @type {ProjectionApi["SEGMENTS"]}
   */
  const SEGMENTS = [
    { key: "todo", text: "statusTodo", statuses: ["todo"] },
    { key: "running", text: "statusRunning", statuses: ["claiming", "running"] },
    { key: "blocked", text: "statusBlocked", statuses: ["blocked"] },
    { key: "done", text: "statusDone", statuses: ["done"] },
    { key: "failed", text: "statusFailed", statuses: ["failed"] },
    { key: "canceled", text: "statusCanceled", statuses: ["canceled"] },
    { key: "all", text: "filterAll", statuses: TASK_STATUSES },
  ];

  // ---------------------------------------------------------------- 投影
  /** 某个分段包含的任务状态；不是已知分段时按「全部」。 @param {StatusFilter} status @returns {readonly TaskStatus[]} */
  const statusesOf = (status) =>
    SEGMENTS.find((segment) => segment.key === status)?.statuses ?? TASK_STATUSES;

  /**
   * 按筛选条件挑出要显示的任务。分类筛选为空串表示全部分类。
   * @param {BoardSnapshot} snapshot
   * @param {StatusFilter} status
   * @param {string} typeFilter
   * @returns {TaskView[]}
   */
  function filterTasks(snapshot, status, typeFilter) {
    const statuses = statusesOf(status);
    return snapshot.tasks.filter(
      (task) => statuses.includes(task.status) && (typeFilter === "" || task.type === typeFilter),
    );
  }

  /**
   * 七个状态分段各自的计数。计数跟随分类筛选：用户想知道的是「当前分类下每种状态有几个」。
   * @param {BoardSnapshot} snapshot
   * @param {string} typeFilter
   * @returns {Map<StatusFilter, number>}
   */
  function segmentCounts(snapshot, typeFilter) {
    /** @type {Map<StatusFilter, number>} */
    const counts = new Map(SEGMENTS.map((segment) => [segment.key, 0]));
    for (const task of snapshot.tasks) {
      if (typeFilter !== "" && task.type !== typeFilter) continue;
      for (const segment of SEGMENTS) {
        if (segment.statuses.includes(task.status))
          counts.set(segment.key, (counts.get(segment.key) ?? 0) + 1);
      }
    }
    return counts;
  }

  /**
   * 按主任务分组并排序。主任务之间按最近有动静的任务在前；组内与认领顺序一致——优先级高的在前、同级按创建
   * 时间——用户看到的待认领顺序就是它们将被认领的顺序。
   * @param {TaskView[]} tasks
   * @returns {TaskGroup[]}
   */
  function groupTasks(tasks) {
    /** @type {Map<string, TaskGroup>} */
    const groups = new Map();
    const sorted = [...tasks].sort(
      (left, right) =>
        PRIORITIES.indexOf(left.priority) - PRIORITIES.indexOf(right.priority) ||
        left.createdAt - right.createdAt,
    );
    for (const task of sorted) {
      const group = groups.get(task.parentSessionId) ?? {
        parentSessionId: task.parentSessionId,
        tasks: [],
      };
      group.tasks.push(task);
      groups.set(task.parentSessionId, group);
    }
    /** 组内最近一次任务变更的时刻；没有任务时为 0。 @param {TaskGroup} group */
    const lastActive = (group) =>
      group.tasks.reduce((latest, task) => Math.max(latest, task.updatedAt), 0);
    return [...groups.values()].sort((left, right) => lastActive(right) - lastActive(left));
  }

  /**
   * 一条任务在面板上可用的操作。完善说明、取消、认领只对待认领，正在完善说明的任务不能再发起、也不参与
   * 认领（设计文档 5.2）；重新打开只对终态；重发汇报只对已完成、已失败；认领中、进行中的任务只允许改优先级
   * （13.3 的 update 规则），而面板不改优先级，所以不给编辑。
   * @param {TaskView} task
   * @returns {TaskActions}
   */
  function actionsFor(task) {
    const todo = task.status === "todo";
    const finished = task.status === "done" || task.status === "failed";
    return {
      refine: !todo ? "none" : task.refine === null ? "available" : "running",
      edit: task.status !== "claiming" && task.status !== "running",
      cancel: todo,
      reopen: finished || task.status === "canceled",
      resend: finished,
      claim: todo && task.refine === null,
    };
  }

  /** @type {ProjectionApi} */
  const extra = { SEGMENTS, filterTasks, segmentCounts, groupTasks, actionsFor };
  Object.assign(base, extra);
})();
