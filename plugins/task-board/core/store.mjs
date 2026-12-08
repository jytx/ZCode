// 落盘：board.json 与 config.json 的读写，以及 core 内共用的落盘能力（原子写、读 JSON）。
//
// 两个文件都在插件数据目录下，含义见设计文档第 3 节：
// - board.json 是任务事实的唯一来源，只有扩展进程写；MCP server 的读类工具经 readBoard 只读。
// - config.json 是配置，面板经扩展进程改，MCP server 只读。
//
// 读盘内容一律视为不可信：能读出来就交给 normalize 判形。回空看板 / 默认配置的只有三种情况——文件不存在、
// 内容损坏（不是 JSON、是空文件）、版本不认识，都是「确认没有可用数据」。其他读取错误（权限、路径被占）
// 原样抛出：把它们也当成「没有文件」的话，下一轮写盘会把其实还在、只是读不到的看板整个覆盖掉。
// 注意版本不认识的看板文件也在这三种里（设计文档 13.3 的决定）：它被当成空看板，下一次写盘就会覆盖它，
// 所以结构不兼容的升级不会保留旧任务，需要保留的话得在递增 BOARD_VERSION 之前另行安排。
//
// 写入都是「写临时文件再改名」：MCP server 进程随时可能在读 board.json，rename 在同一文件系统上是原子的，
// 读的一方不会读到写了一半的内容。
//
// 与落盘有关的三样共用能力放在本文件并导出，inbox.mjs 复用它们而不另写一份（core/ 的文件数已到上限 8 个）：
// writeFileAtomically（原子写）、readJsonFile（读 JSON，区分不存在 / 读不了 / 损坏）、isMissingError。

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { normalizeConfig } from "./config.mjs";
import { normalizeBoard } from "./normalize.mjs";

/** @typedef {import("./types.mjs").Board} Board */
/** @typedef {import("./config.mjs").BoardConfig} BoardConfig */

/** 看板文件名（相对插件数据目录）。 */
const BOARD_FILE = "board.json";

/** 配置文件名（相对插件数据目录）。 */
const CONFIG_FILE = "config.json";

/**
 * 错误是不是「文件或目录不存在」。
 * @param {unknown} error
 * @returns {boolean}
 */
export function isMissingError(error) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/**
 * 原子写：先写同目录下的临时文件，再改名覆盖目标。两步之间崩溃时目标文件保持原样（旧内容，或原本就不存在），
 * 只会留下一个 .tmp 文件（不清理：文件名带随机后缀，不影响后续写入，也不被 inbox 的读取认出来）。
 * @param {string} filePath 目标文件路径
 * @param {string} contents 要写入的文本
 * @returns {Promise<void>}
 */
export async function writeFileAtomically(filePath, contents) {
  const temporary = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(temporary, contents, "utf8");
  await rename(temporary, filePath);
}

/**
 * 读一个 JSON 文件：文件不存在返回 null，内容不是 JSON 也返回 null（当作损坏）；其他读取错误抛出。
 * inbox.mjs 读记录文件也用它，所以「不存在 / 读不了 / 损坏」三者的区分只有这一份。
 * @param {string} path 文件路径
 * @returns {Promise<unknown>}
 * @throws {Error} 文件存在但读不了
 */
export async function readJsonFile(path) {
  /** @type {string} */
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingError(error)) return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 写一个 JSON 文件（带两空格缩进，方便直接打开看）。
 * @param {string} path 文件路径
 * @param {Board | BoardConfig} value 看板或配置
 * @returns {Promise<void>}
 */
async function writeJsonFile(path, value) {
  await writeFileAtomically(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * 读看板。文件不存在、损坏或版本不认识时返回空看板（设计文档 13.3）。
 * @param {string} dataPath 插件数据目录
 * @returns {Promise<Board>}
 * @throws {Error} 文件存在但读不了（权限、路径不是普通文件等）
 */
export async function readBoard(dataPath) {
  return normalizeBoard(await readJsonFile(join(dataPath, BOARD_FILE)));
}

/**
 * 写看板（原子写）。
 * @param {string} dataPath 插件数据目录
 * @param {Board} board 看板
 * @returns {Promise<void>}
 */
export async function writeBoard(dataPath, board) {
  await writeJsonFile(join(dataPath, BOARD_FILE), board);
}

/**
 * 读配置。文件不存在或损坏时返回默认配置。
 * @param {string} dataPath 插件数据目录
 * @returns {Promise<BoardConfig>}
 * @throws {Error} 文件存在但读不了（权限、路径不是普通文件等）
 */
export async function readConfig(dataPath) {
  return normalizeConfig(await readJsonFile(join(dataPath, CONFIG_FILE)));
}

/**
 * 写配置（原子写）。
 * @param {string} dataPath 插件数据目录
 * @param {BoardConfig} config 配置
 * @returns {Promise<void>}
 */
export async function writeConfig(dataPath, config) {
  await writeJsonFile(join(dataPath, CONFIG_FILE), config);
}
