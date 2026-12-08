// inbox：MCP server 与扩展进程之间传递「发布 / 变更请求」的记录格式与文件读写。
//
// 为什么用文件而不是让 MCP server 直接写看板：插件 MCP server 默认每会话一个进程，多个进程同时改
// 同一个 JSON 会互相覆盖（设计文档第 4 节第 2 条）。所以看板只有一个写者（扩展进程），别的进程只往
// <dataPath>/inbox/ 下新增文件，扩展每轮扫描开头读出来合入，合入后删除对应文件（设计文档第 3 节）。
//
// 读写两头的约定：
// - 写入用「写临时文件再改名」：扩展进程可能在任何时刻读目录，rename 在同一文件系统上是原子的，
//   读的一方要么看到完整文件，要么看不到，不会读到写了一半的 JSON；
// - 文件名是 <写入时刻>-<16 位十六进制随机数>：同一毫秒内多个 MCP server 进程并发写入也不会撞名，
//   前缀的时刻让文件按写入先后排序，先发布的记录先被合入；
// - 读到解析不了的文件（不是 JSON、不是一条记录）不改内容也不删除，改名加 .invalid 后缀后跳过，
//   留着给人看，也不让一个坏文件挡住后面的记录。
//
// 记录里的 payload 在这里只保证「是一个对象」，字段是否合法由 apply.mjs 合入时逐项判形。

import { randomBytes } from "node:crypto";
import { mkdir, readdir, rename, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { isRecord, readChoice, readNumber, readString } from "./normalize.mjs";
import { isMissingError, readJsonFile, writeFileAtomically } from "./store.mjs";

/** @typedef {import("./types.mjs").Priority} Priority */

/**
 * 发布一条任务的输入。id 由发布方用 newTaskId 生成后传入，MCP server 因此能立刻把 id 返回给主任务。
 * @typedef {object} TaskInput
 * @property {string} id
 * @property {string} type 分类 key（BoardConfig.taskTypes 里的 key）
 * @property {string} title
 * @property {string} details 没有时为空串
 * @property {string} acceptance 验收标准；没有时为空串
 * @property {Priority} priority
 */

/**
 * 主任务的轻量继承内容（设计文档 5.1）。
 * @typedef {{premise: string, conclusions: string}} BriefInput
 */

/**
 * 修改任务时可改的字段；没出现的字段不动。
 * @typedef {object} TaskPatch
 * @property {string} [title]
 * @property {string} [details]
 * @property {string} [acceptance]
 * @property {Priority} [priority]
 * @property {string} [type]
 */

/**
 * 发布一批任务。brief 为 null 表示不动该主任务的 brief（面板手动添加的任务没有 brief）。
 * @typedef {object} PublishPayload
 * @property {TaskInput[]} tasks
 * @property {BriefInput | null} brief
 */

/**
 * 修改一条任务。
 * @typedef {object} UpdatePayload
 * @property {string} taskId
 * @property {TaskPatch} patch
 */

/**
 * 取消一批任务。
 * @typedef {{taskIds: string[]}} CancelPayload
 */

/**
 * inbox 文件里的一条记录。kind 与 payload 一一对应，合入时按 kind 分派后 payload 的类型随之确定。
 * @typedef {object} InboxRecordBase
 * @property {1} v 记录格式版本；读到别的版本按解析不了处理
 * @property {string} fromSessionId 发起请求的主任务会话
 * @property {number} at 写入时刻（毫秒时间戳）
 */

/**
 * @typedef {InboxRecordBase & {kind: "publish", payload: PublishPayload}
 *   | InboxRecordBase & {kind: "update", payload: UpdatePayload}
 *   | InboxRecordBase & {kind: "cancel", payload: CancelPayload}} InboxRecord
 */

/** inbox 目录名（相对插件数据目录）。 */
export const INBOX_DIR = "inbox";

/** 记录格式版本。结构不兼容时递增；旧扩展读到新版本会把文件当作解析不了而留在原地。 */
const INBOX_RECORD_VERSION = 1;

/** 记录种类的全集。 */
const INBOX_KINDS = /** @type {InboxRecord["kind"][]} */ (["publish", "update", "cancel"]);

/**
 * 读盘得到的记录：结构与 InboxRecord 相同，只是 payload 尚未逐字段判形（合入时由 apply.mjs 完成）。
 * @typedef {Omit<InboxRecord, "payload"> & {payload: Record<string, unknown>}} ParsedInboxRecord
 */

/**
 * 判断一条读出来的值是不是格式完整的 inbox 记录：版本、种类、主任务、写入时刻、payload 都在。
 * 写入前与读取后都用它，所以写进去的一定读得出来。
 * @param {unknown} raw
 * @returns {ParsedInboxRecord | null}
 */
export function parseInboxRecord(raw) {
  if (!isRecord(raw) || raw.v !== INBOX_RECORD_VERSION) return null;
  const kind = readChoice(raw.kind, INBOX_KINDS);
  const fromSessionId = readString(raw.fromSessionId);
  const at = readNumber(raw.at);
  if (kind === null || fromSessionId === null || fromSessionId === "") return null;
  if (at === null || !Number.isSafeInteger(at) || at < 0) return null;
  if (!isRecord(raw.payload)) return null;
  return { v: INBOX_RECORD_VERSION, kind, fromSessionId, at, payload: raw.payload };
}

/**
 * 写入一条记录，返回文件名（相对 inbox 目录，不含路径）。
 * 类型只管编译期：记录多半来自模型给的入参，所以写入前仍然判一次形，不合格的不落盘。
 * @param {string} dataPath 插件数据目录
 * @param {InboxRecord} record 记录内容
 * @returns {Promise<string>} 文件名，形如 1734000000000-0a1b2c3d4e5f6071.json
 * @throws {TypeError} record 不符合记录格式
 */
export async function writeInboxRecord(dataPath, record) {
  const parsed = parseInboxRecord(record);
  if (parsed === null) {
    throw new TypeError(
      "inbox 记录不符合格式：需要 v: 1、合法的 kind、fromSessionId、at 与 payload",
    );
  }
  const directory = join(dataPath, INBOX_DIR);
  // 8 字节密码学随机数 = 16 位十六进制。碰撞概率 2^-64，同一毫秒内的并发写入不会写到同一个文件。
  const name = `${parsed.at}-${randomBytes(8).toString("hex")}.json`;
  await mkdir(directory, { recursive: true });
  await writeFileAtomically(join(directory, name), JSON.stringify(parsed));
  return name;
}

/**
 * 读出 inbox 目录里的全部记录，按文件名升序（文件名以写入时刻开头，所以先写的先被合入）。
 * 目录不存在时返回空数组；读取错误（如权限）原样抛出，不当作「没有记录」——静默返回空会让发布出去的任务
 * 永远不被处理，把读不了的文件改名则会让一条合法的记录永远不再被读到。
 * @param {string} dataPath 插件数据目录
 * @returns {Promise<{records: ParsedInboxRecord[], files: string[]}>} 两个数组下标对应
 */
export async function readInboxRecords(dataPath) {
  const directory = join(dataPath, INBOX_DIR);
  /** @type {import("node:fs").Dirent[]} */
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissingError(error)) return { records: [], files: [] };
    throw error;
  }
  /** @type {ParsedInboxRecord[]} */
  const records = [];
  /** @type {string[]} */
  const files = [];
  // 只认 .json 结尾的普通文件：写了一半的 .tmp、已改名过的 .invalid、别的文件都不读。
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const path = join(directory, name);
    // 文件已不存在（被别的进程处理掉了）时 readJsonFile 返回 null，下面的改名也会因不存在而忽略。
    const record = parseInboxRecord(await readJsonFile(path));
    if (record !== null) {
      records.push(record);
      files.push(name);
      continue;
    }
    try {
      await rename(path, `${path}.invalid`);
    } catch (error) {
      // 改名失败（文件已被别的进程挪走、权限不足）不中断读取：文件原样留着，下一轮再试。
      if (!isMissingError(error)) throw error;
    }
  }
  return { records, files };
}

/**
 * 删除已经合入的记录文件。文件已经不在了（被上一轮删过）不算错误；只接受 inbox 目录下的文件名。
 * @param {string} dataPath 插件数据目录
 * @param {string[]} files readInboxRecords 返回的文件名
 * @returns {Promise<void>}
 * @throws {Error} files 里有带路径的条目，或删除失败
 */
export async function removeInboxFiles(dataPath, files) {
  const directory = join(dataPath, INBOX_DIR);
  for (const name of files) {
    // 这是 core 里唯一会删文件的函数：文件名只许是文件名，带路径就能删到 inbox 之外。
    if (name === "" || basename(name) !== name) throw new Error(`inbox 文件名不合法：${name}`);
    try {
      await unlink(join(directory, name));
    } catch (error) {
      if (!isMissingError(error)) throw error;
    }
  }
}
