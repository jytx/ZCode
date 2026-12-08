// 调度器：定时扫描与面板改看板共用的串行队列，看板与配置的落盘，以及调度状态。
//
// 为什么要有这条队列（设计文档 13.4）：看板只有一个写者（扩展进程），而触发它的入口有两个——
// 扩展自己的定时器、面板的写工具。两边各自改看板会出现「扫描正在读的同时面板改了看板」这类竞态，
// 面板上一轮看到的任务状态与落盘的对不上。所以两条路径都排进同一条 Promise 链：一步没做完，下一步不开始。
//
// 每一步都兜住异常：一步失败只记入 lastError 与日志，后面的步骤照常进行（设计文档 13.4，
// 也是第 9 节第 7 条「单轮扫描的每一步都兜住异常，失败只记日志」）。
//
// 落盘策略：看板或配置每次变化后立刻写盘（原子写，见 core/store.mjs），并回调 onChange 通知页面。
// 没有变化就不写、也不通知——避免每轮扫描都产生一次无意义的写盘。
//
// 单轮扫描的顺序与每一步做什么在同目录的 scan.mjs；本文件只管队列、状态、落盘与定时器。
//
// 可变状态只在本文件的闭包里（设计文档 13.2）：看板的每次变更都来自 core 与 flows 的纯函数，
// 返回新对象，本文件只负责把它们串起来。

import { writeBoard, writeConfig } from "../core/store.mjs";
import { describeError } from "./shared.mjs";
// 导入时改名：本文件里有一个同名的局部函数（负责把读到的值赋给闭包状态），
// 直接用同名导入会被函数声明提升遮蔽，变成无限递归。
import { loadFromDisk as readPersisted } from "./scheduler/persist.mjs";
import { newlyFailedReason, runScanRound } from "./scheduler/scan.mjs";
import { updateBoard } from "./scheduler/update.mjs";

/** @typedef {import("../core/types.mjs").Board} Board */
/** @typedef {import("../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./sessionApi.mjs").HostContext} HostContext */
// 调度器的类型（SchedulerState、Mutation、Scheduler）定义在同目录的 types.mjs，这里只是别名。
/** @typedef {import("./scheduler/types.mjs").SchedulerState} SchedulerState */
/** @typedef {import("./scheduler/types.mjs").Mutation} Mutation */
/** @typedef {import("./scheduler/types.mjs").Scheduler} Scheduler */

/** 一分钟的毫秒数：扫描间隔的配置单位是分钟。 */
const MINUTE_MS = 60_000;

/**
 * 建一个调度器。
 * @param {HostContext} ctx 宿主上下文
 * @param {{board: Board, config: BoardConfig}} initial 初始的看板与配置（start 之前页面就能读到它们）
 * @param {(board: Board, config: BoardConfig) => void} onChange 看板或配置变化后的回调
 * @returns {Scheduler}
 */
export function createScheduler(ctx, initial, onChange) {
  const dataPath = ctx.extension.dataPath;
  let board = initial.board;
  let config = initial.config;
  // 脏标记：看板或配置与磁盘上的一致时为 false，写盘成功后才清掉（写失败会重试）。
  let boardDirty = false;
  let configDirty = false;

  /** @type {SchedulerState} */
  const state = { lastScanAt: null, nextScanAt: null, running: false, lastError: "", scanCount: 0 };

  /** 串行队列的尾巴。每一步都挂在这条链的后面，前一步没做完，下一步不开始。 @type {Promise<unknown>} */
  let queue = Promise.resolve();

  /** 扫描定时器；停用时清掉。 @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  /** 停用之后不再排新的扫描。 */
  let stopped = false;

  /**
   * 记一条错误：写进 lastError（页面显示「最近一次错误」）并记一条日志。
   * @param {string} message 给用户看的说明
   * @returns {void}
   */
  function recordError(message) {
    state.lastError = message;
    ctx.log.warn(`[task-board] ${message}`);
  }

  /**
   * 把脏的看板与配置写盘，并通知调用方。写盘失败时脏标记保留，下一次再试。
   * @returns {Promise<void>}
   */
  async function flush() {
    const changed = boardDirty || configDirty;
    if (boardDirty) {
      await writeBoard(dataPath, board);
      boardDirty = false;
    }
    if (configDirty) {
      await writeConfig(dataPath, config);
      configDirty = false;
    }
    if (changed) onChange(board, config);
  }

  /**
   * 把一步排进队列。队列不会因为某一步失败而断掉：失败的错误抛给那一步的调用方（它要据此告诉用户），
   * 队列继续接下一项。
   * @template T
   * @param {() => Promise<T>} step 这一步要做的事
   * @returns {Promise<T>}
   */
  function enqueue(step) {
    const next = queue.then(async () => {
      try {
        return await step();
      } catch (error) {
        recordError(describeError(error));
        throw error;
      }
    });
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * 看板变了：标脏、写盘并通知调用方。
   * @param {Board} next 变更之后的看板
   * @returns {Promise<void>}
   */
  async function commit(next) {
    if (next !== board) {
      board = next;
      boardDirty = true;
    }
    await flush();
  }

  /**
   * 跑一轮扫描：合入 → 对账 → 认领 → 汇报（每一步的细节在同目录的 scan.mjs）。
   * @returns {Promise<void>}
   */
  async function runScan() {
    const now = Date.now();
    state.running = true;
    // 这一轮开始前就已经失败的任务：它们的原因不算这一轮的新问题。
    const failedBefore = new Set(
      board.tasks.filter((task) => task.status === "failed").map((task) => task.id),
    );
    // 本轮是否有步骤自己报过错（写盘失败、宿主断开等）。步骤出错比单个任务失败更该占着顶栏，
    // 所以下面提任务原因时要先看它。
    let stepErrored = false;
    try {
      await runScanRound({
        ctx,
        board,
        config,
        now,
        recordError: (message) => {
          stepErrored = true;
          recordError(message);
        },
        commit,
      });
    } finally {
      state.running = false;
      state.lastScanAt = now;
      state.scanCount += 1;
      // 步骤本身没有抛错，但任务失败了（宿主没授权时会话读不到，在途任务被判失败）：
      // 把任务上的失败原因提到调度状态里，面板顶部的提示条才会说清「最近一次错误」。
      //
      // 这里不能守着「仅当 lastError 为空」：手动操作（如「立即认领」失败）也会写 lastError，
      // 那条消息会一直占着顶栏，之后每轮扫描里新失败的任务就再也进不了「最近一次错误」。
      // 有新的失败任务就覆盖；没有就留着上一条（它仍然是最近一次出错的原因）。
      if (!stepErrored) {
        const reason = newlyFailedReason(board, failedBefore);
        if (reason !== null) state.lastError = reason;
      }
    }
  }

  /**
   * 从磁盘读回看板与配置：扩展重启后按它对账（设计文档第 3 节「调度状态」）。
   * 读失败（权限、路径被占）时保留当前的值并记下原因——把它当成空看板会把还在的数据覆盖掉。
   * @returns {Promise<void>}
   */
  async function loadFromDisk() {
    const loaded = await readPersisted(dataPath, recordError);
    if (loaded.board !== null) {
      board = loaded.board;
      boardDirty = false;
    }
    if (loaded.config !== null) {
      config = loaded.config;
      configDirty = false;
    }
  }

  /**
   * 按当前配置的间隔排下一次扫描。
   * @returns {void}
   */
  function scheduleNext() {
    if (stopped) return;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const intervalMs = Math.max(1, config.scanIntervalMinutes) * MINUTE_MS;
    state.nextScanAt = Date.now() + intervalMs;
    timer = setTimeout(() => {
      timer = null;
      void enqueue(runScan).then(scheduleNext, scheduleNext);
    }, intervalMs);
    // 不让定时器拖住进程：扩展进程的存活由宿主维持（它与宿主之间有常驻的通道），
    // 定时器只是「到点提醒一下」，不该成为进程活着的理由。
    timer.unref();
  }

  /**
   * 启动：读盘、立即扫一轮、再按间隔排定后续扫描。
   *
   * 三件事放进同一个队列步骤：它们必须连着做，中间不留空档——别的时候（面板改看板、用户点「立即扫描」）
   * 插到读盘与第一轮扫描之间，会看到一个还没读到盘的状态。
   * @returns {Promise<void>}
   */
  async function start() {
    stopped = false;
    await enqueue(async () => {
      await loadFromDisk();
      await runScan();
      scheduleNext();
    });
  }

  /**
   * 停用：清掉定时器，不再排新的扫描。
   * @returns {void}
   */
  function stop() {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    state.nextScanAt = null;
  }

  /**
   * 排一轮扫描。与正在进行的扫描互斥：它排在队列的末尾，轮次之间不会交叉。
   * @returns {Promise<void>}
   */
  function scanNow() {
    return enqueue(runScan);
  }

  /**
   * 面板改看板的唯一入口。实现与说明在同目录的 update.mjs，这里只把闭包状态包成它要的容器。
   * @param {Mutation} mutate 改看板的函数：拿到当前的看板与配置，返回改完之后的新看板与新配置
   * @returns {Promise<void>}
   */
  function update(mutate) {
    return updateBoard(
      {
        board: () => board,
        setBoard: (next) => {
          board = next;
          boardDirty = true;
        },
        config: () => config,
        setConfig: (next) => {
          config = next;
          configDirty = true;
        },
        flush,
        enqueue,
        // 配置变了重排下一次扫描：scheduleNext 内部会看 stopped，所以它同时充当 reschedule。
        reschedule: scheduleNext,
        recordError,
      },
      mutate,
    );
  }

  /**
   * 等队列排空。停用时用：扩展进程换代时可能正在写盘，让它写完，别留下写了一半的文件。
   * @returns {Promise<void>}
   */
  function waitIdle() {
    return queue.then(
      () => undefined,
      () => undefined,
    );
  }

  return {
    getBoard: () => board,
    getConfig: () => config,
    getState: () => ({ ...state }),
    start,
    stop,
    // 配置变化后重排：scheduleNext 内部会看 stopped，所以它同时充当 reschedule。
    reschedule: scheduleNext,
    scanNow,
    update,
    waitIdle,
  };
}
