// 子会话映射存储：记录「父会话 → 子会话」的派生关系。
//
// 为什么需要这份映射：扩展的会话读能力 listSessions 返回的摘要是 sessionSummarySchema，
// 字段只有 session / title / status / updatedAt / archived / pinned，**不含 parentSessionId**；
// 宿主也没有暴露「按父枚举子会话」的读接口。所以父子关系只能由扩展自己维护。
//
// 事实源：<dataPath>/child-sessions.json。每个扩展一份 dataPath（宿主按插件派生），
// 不写进任何宿主数据库——宿主文档 §17.4 的插件项目也是同一思路（目录即映射，不另建表）。
//
// 存储约定：
// - 原子写（临时文件 + rename），避免进程中断留下半截 JSON；
// - 读到的内容视为不可信（可能被手改或写坏），坏字段丢弃而不是让整个面板崩掉；
// - 同一个 childSessionId 重复记录时覆盖旧记录（幂等，重复 fork 不会产生两条）。
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 存储文件版本：结构不兼容时递增，读到高版本直接当空存储处理（宁可少列也不要崩）。 */
const STORE_VERSION = 1;

/** 存储文件名（放在扩展自己的 dataPath 下）。 */
const STORE_FILE = "child-sessions.json";

/**
 * 一条子会话记录。
 * @typedef {{childSessionId: string, title: string, createdAt: number}} ChildRecord
 */

/**
 * 存储文件的完整形状。
 * @typedef {{version: number, parents: Record<string, ChildRecord[]>}} StoreShape
 */

/**
 * 空存储：新建文件与读取失败时都用它，保证下游只面对一种形状。
 * @returns {StoreShape}
 */
export function emptyStore() {
  return { version: STORE_VERSION, parents: {} };
}

/**
 * 校验并归一读到的内容：只保留形状正确的字段，其余丢弃。
 * @param {unknown} raw 读到的原始 JSON
 * @returns {StoreShape}
 */
export function normalizeStore(raw) {
  if (typeof raw !== "object" || raw === null) return emptyStore();
  const parsed = /** @type {{version?: unknown, parents?: unknown}} */ (raw);
  if (parsed.version !== STORE_VERSION) return emptyStore();
  const parentsRaw = parsed.parents;
  if (typeof parentsRaw !== "object" || parentsRaw === null) return emptyStore();
  /** @type {Record<string, ChildRecord[]>} */
  const parents = {};
  for (const [parentSessionId, records] of Object.entries(parentsRaw)) {
    if (typeof parentSessionId !== "string" || parentSessionId === "") continue;
    if (!Array.isArray(records)) continue;
    /** @type {ChildRecord[]} */
    const kept = [];
    for (const record of records) {
      if (typeof record !== "object" || record === null) continue;
      const { childSessionId, title, createdAt } = /** @type {Record<string, unknown>} */ (record);
      if (typeof childSessionId !== "string" || childSessionId === "") continue;
      kept.push({
        childSessionId,
        title: typeof title === "string" ? title : "",
        createdAt: typeof createdAt === "number" && Number.isFinite(createdAt) ? createdAt : 0,
      });
    }
    parents[parentSessionId] = kept;
  }
  return { version: STORE_VERSION, parents };
}

/**
 * 读映射。文件不存在、内容非法时返回空存储——面板此时显示空列表，不报错。
 * @param {string} dataPath 扩展的数据目录
 * @returns {Promise<StoreShape>}
 */
export async function readStore(dataPath) {
  try {
    const raw = await readFile(join(dataPath, STORE_FILE), "utf8");
    return normalizeStore(JSON.parse(raw));
  } catch {
    return emptyStore();
  }
}

/**
 * 原子写映射：先写同目录临时文件再 rename。
 * rename 在同一文件系统内是原子操作，进程中途被杀不会留下半截 JSON。
 * @param {string} dataPath 扩展的数据目录
 * @param {StoreShape} store 要写入的内容
 * @returns {Promise<void>}
 */
export async function writeStore(dataPath, store) {
  await mkdir(dataPath, { recursive: true });
  const target = join(dataPath, STORE_FILE);
  const temporary = `${target}.tmp`;
  await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  await rename(temporary, target);
}

/**
 * 取某个父会话的子会话记录，按创建时间倒序（新的在前）。
 * @param {StoreShape} store 存储内容
 * @param {string} parentSessionId 父会话 id
 * @returns {ChildRecord[]}
 */
export function listChildren(store, parentSessionId) {
  const records = store.parents[parentSessionId] ?? [];
  return [...records].sort((left, right) => right.createdAt - left.createdAt);
}

/**
 * 记录一个子会话：同一 childSessionId 覆盖旧记录，父会话下最多保留 200 条（超出丢弃最旧的）。
 * @param {StoreShape} store 存储内容（原地修改）
 * @param {string} parentSessionId 父会话 id
 * @param {ChildRecord} child 子会话记录
 * @returns {StoreShape} 同一个 store，便于链式调用
 */
export function recordChild(store, parentSessionId, child) {
  const existing = listChildren(store, parentSessionId).filter(
    (record) => record.childSessionId !== child.childSessionId,
  );
  store.parents[parentSessionId] = [child, ...existing].slice(0, 200);
  return store;
}
