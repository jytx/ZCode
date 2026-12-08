// inbox.mjs 的用例：记录文件的写入、读取、坏文件改名与删除。每个用例一个临时数据目录。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  INBOX_DIR,
  parseInboxRecord,
  readInboxRecords,
  removeInboxFiles,
  writeInboxRecord,
} from "../../core/inbox.mjs";
import type { InboxRecord } from "../../core/inbox.mjs";
import {
  cleanupState,
  listDataPaths,
  readDataDir,
  readDataFile,
  resetState,
  state,
  writeDataFile,
} from "../helpers.js";
import { PARENT_SESSION_ID, publishRecord, taskInput } from "../helpers/boardFixtures.js";

/** 记录文件名：<13 位毫秒时间戳>-<16 位十六进制>.json。 */
const NAME_PATTERN = /^\d{13}-[0-9a-f]{16}\.json$/;

/** 造一条最简单的合法记录（取消一个不存在的任务），只关心它的写入时刻。 */
const recordAt = (at: number): InboxRecord => ({
  v: 1,
  kind: "cancel",
  fromSessionId: PARENT_SESSION_ID,
  at,
  payload: { taskIds: ["T-0000001"] },
});

describe("inbox", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("writeInboxRecord：文件名是 <at>-<16 位十六进制>.json，内容是记录的 JSON，返回文件名", async () => {
    const name = await writeInboxRecord(state.dataPath, recordAt(1734000000000));
    expect(name).toMatch(NAME_PATTERN);
    expect(name.startsWith("1734000000000-")).toBe(true);
    expect(JSON.parse(await readDataFile(`${INBOX_DIR}/${name}`))).toEqual(recordAt(1734000000000));
  });

  it("同一毫秒内并发写入 60 条：文件名互不冲突，全部能读回", async () => {
    const names = await Promise.all(
      Array.from({ length: 60 }, () => writeInboxRecord(state.dataPath, recordAt(1734000000000))),
    );
    expect(new Set(names).size).toBe(60);
    const { records, files } = await readInboxRecords(state.dataPath);
    expect(records).toHaveLength(60);
    expect([...files].sort()).toEqual([...names].sort());
  });

  it("writeInboxRecord：记录不合格式时抛错，不落盘", async () => {
    const base = recordAt(1);
    const bad: readonly unknown[] = [
      null,
      {},
      { ...base, v: 2 },
      { ...base, kind: "delete" },
      { ...base, fromSessionId: "" },
      { ...base, at: -1 },
      { ...base, at: 1.5 },
      { ...base, payload: null },
    ];
    for (const record of bad) {
      await expect(
        writeInboxRecord(state.dataPath, record as InboxRecord),
        JSON.stringify(record),
      ).rejects.toThrow(TypeError);
    }
    expect(await listDataPaths()).toEqual([]);
  });

  it("readInboxRecords：目录不存在返回空；按文件名升序读出，records 与 files 下标对应", async () => {
    expect(await readInboxRecords(state.dataPath)).toEqual({ records: [], files: [] });
    await writeInboxRecord(state.dataPath, recordAt(1734000000002));
    await writeInboxRecord(state.dataPath, recordAt(1734000000001));
    const { records, files } = await readInboxRecords(state.dataPath);
    expect(records.map((record) => record.at)).toEqual([1734000000001, 1734000000002]);
    for (const [index, file] of files.entries()) {
      expect(file.slice(0, 13)).toBe(String(records[index].at));
      expect(JSON.parse(await readDataFile(`${INBOX_DIR}/${file}`))).toEqual(records[index]);
    }
  });

  it("readInboxRecords：解析不了的文件改名加 .invalid 后跳过，前后的正常记录照常读出，原内容保留", async () => {
    const broken = "1734000000000-aaaaaaaaaaaaaaaa.json";
    const topLevel = "1734000000002-bbbbbbbbbbbbbbbb.json";
    const noHeader = "1734000000003-cccccccccccccccc.json";
    await writeDataFile(`${INBOX_DIR}/${broken}`, "{ 不是 JSON");
    const first = await writeInboxRecord(state.dataPath, recordAt(1734000000001));
    await writeDataFile(`${INBOX_DIR}/${topLevel}`, "[1, 2]");
    // JSON 合法、顶层也是对象，但缺 fromSessionId：同样算解析不了。
    await writeDataFile(`${INBOX_DIR}/${noHeader}`, '{"v":1,"kind":"publish","at":1,"payload":{}}');
    const last = await writeInboxRecord(state.dataPath, recordAt(1734000000004));
    const { records, files } = await readInboxRecords(state.dataPath);
    expect(records.map((record) => record.at)).toEqual([1734000000001, 1734000000004]);
    expect(files).toEqual([first, last]);
    expect(await readDataDir(INBOX_DIR)).toEqual(
      [first, last, `${broken}.invalid`, `${topLevel}.invalid`, `${noHeader}.invalid`].sort(),
    );
    expect(await readDataFile(`${INBOX_DIR}/${broken}.invalid`)).toBe("{ 不是 JSON");
    // 再读一次：已经改名过的不会被重复处理，结果不变。
    expect((await readInboxRecords(state.dataPath)).files).toEqual([first, last]);
  });

  it("readInboxRecords：不读 .tmp 与 .invalid 结尾的残留文件，也不把子目录当文件", async () => {
    const kept = await writeInboxRecord(state.dataPath, recordAt(1734000000001));
    await writeDataFile(`${INBOX_DIR}/1734000000000-aaaaaaaaaaaaaaaa.json.tmp`, "{}");
    await writeDataFile(`${INBOX_DIR}/1734000000002-bbbbbbbbbbbbbbbb.json.invalid`, "{}");
    await writeDataFile(`${INBOX_DIR}/1734000000003-dddddddddddddddd.json/notes.txt`, "{}");
    expect((await readInboxRecords(state.dataPath)).files).toEqual([kept]);
  });

  it("removeInboxFiles：删除指定文件；已不存在不算错；带路径的文件名抛错且不删任何文件", async () => {
    const first = await writeInboxRecord(state.dataPath, recordAt(1734000000001));
    const second = await writeInboxRecord(state.dataPath, recordAt(1734000000002));
    await removeInboxFiles(state.dataPath, [first, "1734000000000-0000000000000000.json"]);
    expect(await readDataDir(INBOX_DIR)).toEqual([second]);
    await expect(removeInboxFiles(state.dataPath, [`../${second}`])).rejects.toThrow(
      "inbox 文件名不合法",
    );
    expect(await readDataDir(INBOX_DIR)).toEqual([second]);
    // 传空列表、或在目录不存在时调用：都不报错。
    await removeInboxFiles(state.dataPath, []);
    await removeInboxFiles(`${state.dataPath}/not-exist`, []);
  });

  it("parseInboxRecord：只保证结构完整，payload 内部留给合入时判形", () => {
    const record = publishRecord(PARENT_SESSION_ID, [taskInput("T-0a1b2c3", { title: "" })], null);
    expect(parseInboxRecord(record)).toEqual(record);
    expect(parseInboxRecord({ ...record, payload: "不是对象" })).toBeNull();
    expect(parseInboxRecord(null)).toBeNull();
  });
});
