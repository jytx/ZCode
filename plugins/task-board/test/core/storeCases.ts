// store.mjs 的用例：board.json / config.json 的读写、损坏与版本回退、原子写。每个用例一个临时数据目录。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig, validateConfigPatch } from "../../core/config.mjs";
import { emptyBoard } from "../../core/model.mjs";
import { readBoard, readConfig, writeBoard, writeConfig } from "../../core/store.mjs";
import {
  cleanupState,
  listDataPaths,
  readDataFile,
  resetState,
  state,
  writeDataFile,
} from "../helpers.js";
import {
  PARENT_SESSION_ID,
  boardWith,
  makeParentInfo,
  makeTask,
  taskWith,
} from "../helpers/boardFixtures.js";

/** 一条任务的全部字段都带上值的看板，用来验证读回后不丢字段。 */
const FULL_BOARD = boardWith(
  [
    taskWith("T-0000001", {
      status: "blocked",
      type: "bug",
      priority: "high",
      details: "说明",
      detailsSource: "refined",
      acceptance: "标准",
      assigneeSessionId: "sess_child_1",
      inheritedBrief: { premise: "大前提", conclusions: "结论", updatedAt: 3 },
      resultSummary: "结果",
      docsNote: "docs/a.md",
      docsReported: true,
      claimedAt: 4,
      receiptAt: 5,
      blockedSince: 6,
      blockedNotified: true,
      sawRunning: true,
      claimFailures: 1,
      lastError: "错误",
      createdAt: 1,
      updatedAt: 2,
    }),
  ],
  {
    briefs: { [PARENT_SESSION_ID]: { premise: "大前提", conclusions: "结论", updatedAt: 7 } },
    parents: {
      [PARENT_SESSION_ID]: { ...makeParentInfo("主任务"), missing: true, unreachable: true },
    },
  },
);

/** 造一个看板：一条任务，详细说明是 text（用来做出大小不同的两份看板）。 */
const boardWithDetails = (text: string) =>
  boardWith([taskWith("T-0000001", { details: text, detailsSource: "manual" })], {});

describe("store", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("readBoard：文件不存在、内容损坏、顶层不是对象、版本不认识 → 空看板", async () => {
    expect(await readBoard(state.dataPath)).toEqual(emptyBoard());
    for (const text of ["{ 坏掉的", "", "null", "[1, 2]", '{"version":2,"tasks":[]}', '"board"']) {
      await writeDataFile("board.json", text);
      expect(await readBoard(state.dataPath), text).toEqual(emptyBoard());
    }
  });

  it("writeBoard → readBoard：字段一个不丢；目录里只有 board.json，不留临时文件", async () => {
    await writeBoard(state.dataPath, FULL_BOARD);
    expect(await readBoard(state.dataPath)).toEqual(FULL_BOARD);
    expect(await listDataPaths()).toEqual(["board.json"]);
    await writeBoard(state.dataPath, emptyBoard());
    expect(await readBoard(state.dataPath)).toEqual(emptyBoard());
    expect(await listDataPaths()).toEqual(["board.json"]);
  });

  it("readBoard 会判形：文件里的坏任务与坏条目读回来被丢弃", async () => {
    const raw = {
      version: 1,
      tasks: [{ id: "T-0000001" }, makeTask("T-0000002")],
      briefs: { x: 1 },
      parents: {},
      extra: "多出来的键",
    };
    await writeDataFile("board.json", JSON.stringify(raw));
    expect(await readBoard(state.dataPath)).toEqual(boardWith([makeTask("T-0000002")], {}));
  });

  it("writeBoard 是原子写：写盘期间并发读，读到的要么是整份旧看板、要么是整份新看板", async () => {
    const size = 100_000;
    const detailsOf = [
      "旧".repeat(size),
      ...Array.from({ length: 20 }, (_, index) => String(index % 10).repeat(size)),
    ];
    await writeBoard(state.dataPath, boardWithDetails(detailsOf[0]));
    // 直写目标文件（先截断再写）会让并发的读者读到空文件或半截内容，归一化后成了空看板。
    const writes = Promise.all(
      detailsOf.slice(1).map((text) => writeBoard(state.dataPath, boardWithDetails(text))),
    );
    const reads = Promise.all(Array.from({ length: 60 }, () => readBoard(state.dataPath)));
    const [, boards] = await Promise.all([writes, reads]);
    for (const board of boards)
      expect(detailsOf).toContain(board.tasks[0]?.details ?? "（空看板）");
  });

  it("readConfig：不存在或损坏 → 默认配置；writeConfig 后读回的就是校验通过的新配置", async () => {
    expect(await readConfig(state.dataPath)).toEqual(defaultConfig());
    await writeDataFile("config.json", "not json");
    expect(await readConfig(state.dataPath)).toEqual(defaultConfig());
    const result = validateConfigPatch(
      {
        scanIntervalMinutes: 5,
        maxConcurrent: 1,
        taskTypes: [{ key: "bug", label: "缺陷" }],
      },
      defaultConfig(),
    );
    if (!result.ok) throw new Error(result.error);
    await writeConfig(state.dataPath, result.config);
    expect(await readConfig(state.dataPath)).toEqual(result.config);
    expect(await listDataPaths()).toEqual(["config.json"]);
    expect(await readDataFile("config.json")).toContain('"scanIntervalMinutes": 5');
  });

  it("数据目录还不存在时写入：先建目录再写", async () => {
    const nested = `${state.dataPath}/nested/deeper`;
    await writeBoard(nested, FULL_BOARD);
    expect(await readBoard(nested)).toEqual(FULL_BOARD);
    expect(await listDataPaths()).toEqual(["nested/deeper/board.json"]);
  });
});
