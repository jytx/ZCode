// update_task 与 cancel_tasks 的用例：写入 inbox 的记录内容、「稍后生效」的返回、校验失败时不写文件。
//
// 断言的依据是设计文档 13.6：两个工具都写 inbox（不写 board.json），返回 queued 为 true 并带一句「稍后生效」的说明；
// 写入 inbox 之前先校验。它们不预判「任务是否存在、是否在执行」——那是合入时按看板状态判断的规则
// （这里读到的看板可能落后一个扫描间隔），所以用例不写 board.json 也应当能成功入队。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupState, listDataPaths, readDataFile, resetState } from "../helpers.js";
import { PARENT_SESSION_ID, taskWith } from "../helpers/boardFixtures.js";
import { dataEnv, hostMeta, readInboxRecords, writeBoardFile } from "./fixtures.js";
import { createServerScope } from "./rpcClient.js";

const scope = createServerScope();

beforeEach(resetState);
afterEach(async () => {
  await scope.close();
  await cleanupState();
});

/** 待认领与执行中各一条任务的看板，用来验证变更不会动 board.json。 */
const BOARD_TASKS = [
  taskWith("T-0000001", { type: "bug", title: "修复登录超时" }),
  taskWith("T-0000002", { type: "docs", title: "补充文档", status: "running" }),
];

describe("update_task", () => {
  it("写入一条修改记录：payload 是任务 id 与要改的字段，fromSessionId 是 _meta 里的 session_id；返回 queued 与「稍后生效」", async () => {
    const server = scope.start(dataEnv());
    const args = {
      taskId: "T-0000001",
      title: "新的标题",
      details: "",
      acceptance: "登录后 30 分钟内不掉线",
      priority: "low",
      type: "docs",
    };
    const payload = await server.toolPayload("update_task", args, hostMeta(PARENT_SESSION_ID));
    expect(payload).toEqual({ queued: true, note: expect.stringContaining("稍后生效") });
    expect(await readInboxRecords()).toEqual([
      {
        v: 1,
        kind: "update",
        fromSessionId: PARENT_SESSION_ID,
        at: expect.any(Number),
        payload: {
          taskId: "T-0000001",
          patch: {
            title: "新的标题",
            details: "",
            acceptance: "登录后 30 分钟内不掉线",
            priority: "low",
            type: "docs",
          },
        },
      },
    ]);
  });

  it("值为 null 的字段当作没给；只改优先级时 patch 里就只有优先级", async () => {
    const server = scope.start(dataEnv());
    const payload = await server.toolPayload(
      "update_task",
      { taskId: " T-0000002 ", priority: "high", title: null, details: null },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(payload.queued).toBe(true);
    const records = await readInboxRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.payload).toEqual({ taskId: "T-0000002", patch: { priority: "high" } });
  });

  it("分类不存在、不认识的字段、没有要改的字段、taskId 格式不对：返回错误，不写文件", async () => {
    const server = scope.start(dataEnv());
    const badArgs: readonly unknown[] = [
      { taskId: "T-0000001", type: "improvement" },
      { taskId: "T-0000001", status: "done" },
      { taskId: "T-0000001" },
      { taskId: "T-0000001", title: null },
      { taskId: "T-1", title: "新的标题" },
      { taskId: 1, title: "新的标题" },
      { title: "没有 taskId" },
    ];
    for (const args of badArgs) {
      const text = await server.toolFailure("update_task", args, hostMeta(PARENT_SESSION_ID));
      expect(text, JSON.stringify(args)).toContain("update_task");
    }
    expect(
      await server.toolFailure(
        "update_task",
        { taskId: "T-0000001", type: "improvement" },
        hostMeta(PARENT_SESSION_ID),
      ),
    ).toContain("可用分类");
    expect(
      await server.toolFailure(
        "update_task",
        { taskId: "T-0000001", status: "done" },
        hostMeta(PARENT_SESSION_ID),
      ),
    ).toContain("不认识的参数");
    expect(await listDataPaths()).toEqual([]);
  });

  it("缺 _meta：拒绝并说明原因，不写文件", async () => {
    const server = scope.start(dataEnv());
    const text = await server.toolFailure(
      "update_task",
      { taskId: "T-0000001", priority: "low" },
      undefined,
    );
    expect(text).toContain("无法识别发起调用的会话");
    expect(await listDataPaths()).toEqual([]);
  });
});

describe("cancel_tasks", () => {
  it("写入一条取消记录：payload 是任务 id 列表，fromSessionId 是 _meta 里的 session_id；返回 queued 与「稍后生效」", async () => {
    const server = scope.start(dataEnv());
    const payload = await server.toolPayload(
      "cancel_tasks",
      { taskIds: ["T-0000001", "T-0000003"] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(payload).toEqual({ queued: true, note: expect.stringContaining("稍后生效") });
    expect(await readInboxRecords()).toEqual([
      {
        v: 1,
        kind: "cancel",
        fromSessionId: PARENT_SESSION_ID,
        at: expect.any(Number),
        payload: { taskIds: ["T-0000001", "T-0000003"] },
      },
    ]);
  });

  it("taskIds 缺失、空数组、有不是任务 id 的项：返回错误，不写文件", async () => {
    const server = scope.start(dataEnv());
    const badArgs: readonly unknown[] = [
      {},
      { taskIds: [] },
      { taskIds: "T-0000001" },
      { taskIds: ["T-0000001", "nope"] },
      { taskIds: [7] },
    ];
    for (const args of badArgs) {
      const text = await server.toolFailure("cancel_tasks", args, hostMeta(PARENT_SESSION_ID));
      expect(text, JSON.stringify(args)).toContain("cancel_tasks");
    }
    const malformed = await server.toolFailure(
      "cancel_tasks",
      { taskIds: ["T-0000001", "nope"] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(malformed).toContain('"nope"');
    expect(await listDataPaths()).toEqual([]);
  });

  it("缺 _meta：拒绝并说明原因，不写文件", async () => {
    const server = scope.start(dataEnv());
    const text = await server.toolFailure("cancel_tasks", { taskIds: ["T-0000001"] }, undefined);
    expect(text).toContain("无法识别发起调用的会话");
    expect(await listDataPaths()).toEqual([]);
  });
});

describe("变更工具与看板文件", () => {
  it("只写 inbox：看板上已有任务时发起修改与取消，board.json 一个字节都不变", async () => {
    await writeBoardFile(BOARD_TASKS);
    const before = await readDataFile("board.json");
    const server = scope.start(dataEnv());
    await server.toolPayload(
      "update_task",
      { taskId: "T-0000001", title: "新的标题" },
      hostMeta(PARENT_SESSION_ID),
    );
    await server.toolPayload(
      "cancel_tasks",
      { taskIds: ["T-0000001"] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(await readDataFile("board.json")).toBe(before);
    // 数据目录里除看板文件外，只多了 inbox 下的两条记录。
    const paths = await listDataPaths();
    expect(paths.filter((path) => !path.startsWith("inbox/"))).toEqual(["board.json"]);
    expect(paths.filter((path) => path.startsWith("inbox/"))).toHaveLength(2);
    const records = await readInboxRecords();
    expect(records.map((record) => record.kind).sort()).toEqual(["cancel", "update"]);
  });
});
