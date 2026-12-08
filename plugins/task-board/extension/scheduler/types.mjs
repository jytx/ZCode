// 调度器的类型定义：只有 JSDoc 类型，没有别的运行时代码（与 core/types.mjs、host/shapes.mjs 同一做法）。
//
// 为什么单独一个文件：调度器（extension/scheduler.mjs）已经接近单文件 300 行的上限（设计文档 13.2），
// 而类型定义是纯声明，拆出去既不占运行时代码，也让调度器本体只剩「队列、状态、落盘、定时器」四件事。
//
// 类型本体只有这一处：调度器、扫描与它们的调用方都从这里取，别处不重复声明同名类型。

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/**
 * 调度状态。页面每 5 秒读一次（设计文档 13.5），这里给的是最近一份。
 * @typedef {object} SchedulerState
 * @property {number | null} lastScanAt 最近一轮扫描开始的时刻；还没扫过时为 null
 * @property {number | null} nextScanAt 下一次扫描预计开始的时刻；没有排定时为 null
 * @property {boolean} running 当前是否有扫描在进行
 * @property {string} lastError 最近一次出错的说明；没有出过错时为空串
 * @property {number} scanCount 已经跑完的扫描轮数
 */

/**
 * 队列里的一步：拿到当前的看板与配置，返回改完之后的新看板与新配置。
 * commit 可以在这一步中间把看板落盘（认领时先把「认领中」写盘，崩溃才恢复得回来）。
 * error 是给调度器的一句话（可选）：记进「最近一次错误」并写一条日志——面板顶栏显示它。
 * 失败信息放在这里而不是直接抛错，是因为抛错会让这一步的看板改动整个作废
 * （认领失败时任务已经退回「待认领」，不能因为抛错又停在「认领中」）。
 * @typedef {(board: Board, config: BoardConfig, commit: (board: Board) => Promise<void>) => Promise<{board: Board, config: BoardConfig, error?: string | null}>} Mutation
 */

/**
 * 调度器。看板与配置的唯一持有者：面板的写工具经 update 改它，扫描经 scanNow 推进它。
 * @typedef {object} Scheduler
 * @property {() => Board} getBoard 当前看板
 * @property {() => BoardConfig} getConfig 当前配置
 * @property {() => SchedulerState} getState 当前调度状态
 * @property {() => Promise<void>} start 读盘、立即扫一轮、再按间隔排定后续扫描
 * @property {() => void} stop 清掉定时器
 * @property {() => void} reschedule 配置变化后按新间隔重排
 * @property {() => Promise<void>} scanNow 排一轮扫描（与正在进行的扫描互斥）
 * @property {(mutate: Mutation) => Promise<void>} update 面板改看板的唯一入口
 * @property {() => Promise<void>} waitIdle 等队列排空（停用时用：别让在途的一步写到一半）
 */

export {};
