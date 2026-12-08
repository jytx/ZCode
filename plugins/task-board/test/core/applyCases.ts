// apply.mjs 的用例（二）前半：发布与修改两种记录合入看板的规则（设计文档 13.3）。
//
// 为什么拆出来：先前对整个插件跑 oxfmt，长行被拆成多行，本文件涨过 300 行门禁，
// 按主题拆成两个文件——发布与修改留在这里，取消与记录判形见 applyCancelCases.ts。
// 合入函数不抛错，拒绝用返回值表达；输入的校验函数见 applyValidateCases.ts。
import { describe, expect, it } from "vitest";
import { applyInboxRecord } from "../../core/apply.mjs";
import { defaultConfig } from "../../core/config.mjs";
import type { Board } from "../../core/types.mjs";
import {
  OTHER_PARENT_SESSION_ID,
  PARENT_SESSION_ID,
  boardWith,
  makeBoard,
  makeBrief,
  makeTask,
  publishRecord,
  publishRecordWithPayload,
  taskInput,
  taskWith,
  updateRecord,
  updateRecordWithPatch,
} from "../helpers/boardFixtures.js";

/** 合入时用的配置：默认配置，分类是默认的六个。 */
const CONFIG = defaultConfig();

/** 合入时用的「现在」。 */
const NOW = 500;

/** 合入一条记录，返回错误说明；被合入了就用例失败。 */
function errorOf(board: Board, record: unknown): string {
  const result = applyInboxRecord(board, record, CONFIG, NOW);
  if (result.error === null)
    throw new Error(`预期这条记录被拒绝，实际被合入：${JSON.stringify(record)}`);
  return result.error;
}

/** 合入一条记录，返回新看板；被拒绝了就用例失败。 */
function boardOf(board: Board, record: unknown): Board {
  const result = applyInboxRecord(board, record, CONFIG, NOW);
  if (result.error !== null) throw new Error(`预期这条记录被合入，实际被拒绝：${result.error}`);
  return result.board;
}

describe("apply · publish", () => {
  it("整批合入：任务归到发起的主任务、待认领、时刻取 now；带 brief 则覆盖该主任务原有的 brief", () => {
    const record = publishRecord(
      OTHER_PARENT_SESSION_ID,
      [
        taskInput("T-0a1b2c3", {}),
        taskInput("T-0a1b2c4", { type: "bug", priority: "high", details: "说明" }),
      ],
      { premise: "新的大前提", conclusions: "新的结论" },
    );
    // 看板里已有一条属于另一个主任务的任务，以及发起方原有的旧 brief。
    const boardBefore = boardWith([makeTask("T-0000001")], {
      briefs: { [OTHER_PARENT_SESSION_ID]: makeBrief("旧的大前提", "旧的结论") },
    });
    const board = boardOf(boardBefore, record);
    expect(
      board.tasks.map((task) => [
        task.id,
        task.status,
        task.parentSessionId,
        task.createdAt,
        task.detailsSource,
      ]),
    ).toEqual([
      ["T-0000001", "todo", PARENT_SESSION_ID, 0, "none"],
      ["T-0a1b2c3", "todo", OTHER_PARENT_SESSION_ID, NOW, "none"],
      ["T-0a1b2c4", "todo", OTHER_PARENT_SESSION_ID, NOW, "publish"],
    ]);
    expect(board.briefs).toEqual({
      [OTHER_PARENT_SESSION_ID]: { premise: "新的大前提", conclusions: "新的结论", updatedAt: NOW },
    });
    // brief 为 null 时不动 briefs：该主任务原有的 brief 原样保留。
    const noBrief = publishRecord(OTHER_PARENT_SESSION_ID, [taskInput("T-0a1b2c5", {})], null);
    expect(boardOf(board, noBrief).briefs).toBe(board.briefs);
  });

  it("纯函数：入参的看板与记录都不变，原有任务保持同一引用", () => {
    const board = makeBoard([makeTask("T-0000001")]);
    const record = publishRecord(OTHER_PARENT_SESSION_ID, [taskInput("T-0a1b2c3", {})], null);
    const snapshot = JSON.stringify({ board, record });
    const next = boardOf(board, record);
    expect(JSON.stringify({ board, record })).toBe(snapshot);
    expect(next).not.toBe(board);
    expect(next.tasks[0]).toBe(board.tasks[0]);
    expect(next.briefs).toEqual({});
  });

  it("id 与看板里已有的任务重复（哪怕它已结束）：整条拒绝，说明与谁重复，brief 也不写入", () => {
    const board = makeBoard([taskWith("T-0a1b2c3", { status: "canceled" })]);
    const record = publishRecord(
      PARENT_SESSION_ID,
      [taskInput("T-0a1b2c4", {}), taskInput("T-0a1b2c3", {})],
      { premise: "大前提", conclusions: "结论" },
    );
    expect(errorOf(board, record)).toBe("任务 T-0a1b2c3 与看板里已有的任务重复");
    expect(board.tasks).toHaveLength(1);
    expect(board.briefs).toEqual({});
  });

  it("同一批里 id 重复：整条拒绝", () => {
    const record = publishRecord(
      PARENT_SESSION_ID,
      [taskInput("T-0a1b2c3", {}), taskInput("T-0a1b2c3", { title: "第二条" })],
      null,
    );
    expect(errorOf(makeBoard([]), record)).toBe("任务 T-0a1b2c3 与同一批里的另一个任务重复");
  });

  it("一条任务不合法、或 brief 不合法：整批拒绝，前面合法的任务也不进来", () => {
    const badTask = publishRecord(
      PARENT_SESSION_ID,
      [taskInput("T-0a1b2c3", {}), taskInput("T-0a1b2c4", { type: "nope" })],
      null,
    );
    expect(errorOf(makeBoard([]), badTask)).toBe(
      "任务 T-0a1b2c4 分类「nope」不存在，可用分类：feature、bug、discussion、optimization、docs、research",
    );
    const badBrief = publishRecord(PARENT_SESSION_ID, [taskInput("T-0a1b2c3", {})], {
      premise: "大前提",
      conclusions: " ",
    });
    expect(errorOf(makeBoard([]), badBrief)).toBe(
      'brief 的方案结论（conclusions）不能为空，收到的是 " "',
    );
  });

  it("tasks 缺失或为空：拒绝并说明", () => {
    expect(errorOf(makeBoard([]), publishRecordWithPayload({ brief: null }))).toBe(
      "发布记录的 tasks 必须是非空数组，收到的是 undefined",
    );
    expect(errorOf(makeBoard([]), publishRecordWithPayload({ tasks: [], brief: null }))).toBe(
      "发布记录的 tasks 必须是非空数组，收到的是 数组（0 项）",
    );
  });
});

describe("apply · update", () => {
  it.each(["todo", "blocked", "done", "failed", "canceled"] as const)(
    "%s 的任务可改全部字段；改了详细说明时来源标为手动",
    (status) => {
      const board = makeBoard([taskWith("T-0000001", { status, detailsSource: "refined" })]);
      const record = updateRecord(PARENT_SESSION_ID, "T-0000001", {
        title: "新标题",
        details: "新说明",
        acceptance: "新标准",
        priority: "high",
        type: "docs",
      });
      expect(boardOf(board, record).tasks[0]).toMatchObject({
        status,
        title: "新标题",
        details: "新说明",
        detailsSource: "manual",
        acceptance: "新标准",
        priority: "high",
        type: "docs",
        updatedAt: NOW,
      });
    },
  );

  it("把详细说明清空时来源回到 none；不改详细说明时不动它的来源", () => {
    const board = makeBoard([
      taskWith("T-0000001", { details: "说明", detailsSource: "refined", title: "原标题" }),
    ]);
    const cleared = boardOf(board, updateRecord(PARENT_SESSION_ID, "T-0000001", { details: " " }))
      .tasks[0];
    expect(cleared).toMatchObject({ details: "", detailsSource: "none" });
    const untouched = boardOf(
      board,
      updateRecord(PARENT_SESSION_ID, "T-0000001", { priority: "low" }),
    ).tasks[0];
    expect(untouched).toMatchObject({
      details: "说明",
      detailsSource: "refined",
      priority: "low",
      title: "原标题",
    });
  });

  it.each([
    ["claiming", "正在认领"],
    ["running", "执行中"],
  ] as const)("%s 的任务只能改优先级", (status, label) => {
    const board = makeBoard([
      taskWith("T-0000001", { status, title: "原标题", details: "原说明", priority: "low" }),
    ]);
    expect(
      boardOf(board, updateRecord(PARENT_SESSION_ID, "T-0000001", { priority: "high" })).tasks[0],
    ).toMatchObject({
      status,
      priority: "high",
      title: "原标题",
      details: "原说明",
    });
    const withTitle = updateRecord(PARENT_SESSION_ID, "T-0000001", {
      priority: "high",
      title: "新标题",
    });
    expect(errorOf(board, withTitle)).toBe(`任务 T-0000001 ${label}，只能改优先级，不能改：title`);
    const several = updateRecordWithPatch({ details: "新说明", type: "bug", acceptance: "标准" });
    expect(errorOf(board, several)).toBe(
      `任务 T-0000001 ${label}，只能改优先级，不能改：details、type、acceptance`,
    );
  });

  it("任务不存在、没有要改的字段、字段不允许改或值不合法：拒绝，看板不变", () => {
    const board = makeBoard([makeTask("T-0000001")]);
    expect(errorOf(board, updateRecord(PARENT_SESSION_ID, "T-0000999", { title: "x" }))).toBe(
      '要修改的任务不存在："T-0000999"',
    );
    expect(errorOf(board, updateRecord(PARENT_SESSION_ID, "T-0000001", {}))).toBe(
      "任务 T-0000001 没有要修改的字段",
    );
    expect(errorOf(board, updateRecordWithPatch("x"))).toBe(
      "任务 T-0000001 要修改的字段必须是对象",
    );
    expect(errorOf(board, updateRecordWithPatch({ status: "done" }))).toBe(
      '任务 T-0000001 不允许修改的字段："status"',
    );
    expect(errorOf(board, updateRecordWithPatch({ type: "nope", title: "" }))).toBe(
      "任务 T-0000001 分类「nope」不存在，可用分类：feature、bug、discussion、optimization、docs、research",
    );
    expect(board.tasks[0]).toEqual(makeTask("T-0000001"));
  });
});
