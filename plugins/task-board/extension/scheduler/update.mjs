// 面板改看板的唯一入口（设计文档 13.4）：从 scheduler.mjs 拆出来。
//
// 为什么单独一个文件：这是与「定时扫描」并行的第二条写路径，职责独立（一个由面板触发、一个由定时器触发），
// 而 scheduler.mjs 已经贴近单文件 300 行上限。拆开后调度器本体只剩队列、状态、落盘与定时器。
//
// 两条路径共用的只有那条串行队列：改动在这里发生，与正在进行的扫描不会交叉
// （否则面板上一轮看到的状态与落盘的对不上）。

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./types.mjs").Mutation} Mutation */

/**
 * 看板与配置的可变容器：本模块只经由它读写，不直接碰调度器的闭包变量。
 * @typedef {object} BoardBox
 * @property {() => Board} board 当前看板
 * @property {(next: Board) => void} setBoard 换看板并标记该写盘了
 * @property {() => BoardConfig} config 当前配置
 * @property {(next: BoardConfig) => void} setConfig 换配置并标记该写盘了
 * @property {() => Promise<void>} flush 写盘并通知页面
 * @property {<T>(step: () => Promise<T>) => Promise<T>} enqueue 把一步排进串行队列（失败不影响后续步骤）
 * @property {() => void} reschedule 配置变化后按新间隔重排下一次扫描
 * @property {(message: string) => void} recordError 记一条「最近一次错误」
 */

/**
 * 面板改看板：改动在队列上发生，改完立刻写盘并通知调用方。
 *
 * mutate 拿到第三个参数 commit：它可以在这一步中间把看板落盘（认领时先把「认领中」写盘，
 * 扩展进程在建会话途中退出时才恢复得回来）。
 * mutate 返回的 error 记进「最近一次错误」并写一条日志（面板顶栏显示它），而这一步的看板改动照样保留——
 * 认领失败时任务已经退回「待认领」，不能因为报错又停在「认领中」。
 * @param {BoardBox} box 看板与配置的容器
 * @param {Mutation} mutate 改看板的函数：拿到当前的看板与配置，返回改完之后的新看板与新配置
 * @returns {Promise<void>}
 */
export async function updateBoard(box, mutate) {
  await box.enqueue(async () => {
    const result = await mutate(box.board(), box.config(), async (/** @type {Board} */ next) => {
      box.setBoard(next);
      await box.flush();
    });
    const configChanged = result.config !== box.config();
    if (result.board !== box.board()) box.setBoard(result.board);
    if (configChanged) box.setConfig(result.config);
    await box.flush();
    // 扫描间隔变了就重排：下一次扫描按新间隔走。
    if (configChanged) box.reschedule();
    if (typeof result.error === "string" && result.error !== "") box.recordError(result.error);
  });
}
