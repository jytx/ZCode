// 从磁盘读回看板与配置：扩展进程每次启动（换代、重新加载、App 重启）后按它对账。
//
// 从 scheduler.mjs 拆出来：读盘的两种失败要分开处理——文件不存在、损坏、版本不认识时
// core/store.mjs 给默认值，这是「确认没有可用数据」；文件存在但读不了（权限、路径被占）时它抛错，
// 这时调用方必须保留自己手上那份，否则下一轮写盘会把其实还在、只是读不到的看板整个盖掉。
// 设计依据见 discuss/task-board-plugin-design.md 第 3 节「调度状态」与 13.4。

import { readBoard, readConfig } from "../../core/store.mjs";

/** @typedef {import("../../core/types.mjs").Board} Board */
/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */

/**
 * 读盘的结果。null 表示这一项读不动，调用方要保留自己手上那份，不要用默认值覆盖。
 * @typedef {object} LoadResult
 * @property {Board | null} board
 * @property {BoardConfig | null} config
 */

/**
 * 分别读看板与配置，互不影响：一个读坏不影响另一个。
 * 两者都不把读不了的错误抛给调用方——原因由 recordError 呈现给用户。
 * @param {string} dataPath 插件数据目录
 * @param {(message: string) => void} recordError 记一条错误（面板顶栏「最近一次错误」）
 * @returns {Promise<LoadResult>}
 */
export async function loadFromDisk(dataPath, recordError) {
  /** @type {Board | null} */
  let board = null;
  /** @type {BoardConfig | null} */
  let config = null;
  try {
    board = await readBoard(dataPath);
  } catch (error) {
    recordError(`读取看板失败：${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    config = await readConfig(dataPath);
  } catch (error) {
    recordError(`读取配置失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return { board, config };
}
