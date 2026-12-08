// list_tasks 与 get_task_reports 的用例：读 board.json 的内容、过滤条件、只读不写。
//
// 断言的依据是设计文档 13.6：读类工具直接读 board.json（只读），返回字段与工具表一致，
// 并在返回里注明「刚发布的任务最长一个扫描间隔后才出现在看板」。看板内容由扩展进程写，
// 这里用 test/helpers/boardFixtures.ts 的手写字面量夹具把它落成 board.json。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupState,
  listDataPaths,
  readDataFile,
  resetState,
  writeDataFile,
} from "../helpers.js";
import {
  CHILD_SESSION_ID,
  OTHER_PARENT_SESSION_ID,
  PARENT_SESSION_ID,
  taskWith,
} from "../helpers/boardFixtures.js";
import { dataEnv, readIds, writeBoardFile } from "./fixtures.js";
import { createServerScope } from "./rpcClient.js";

const scope = createServerScope();

beforeEach(resetState);
afterEach(async () => {
  await scope.close();
  await cleanupState();
});

/** 一条已完成的任务：有详细说明、有执行者、有结果与文档更新。 */
const DONE_TASK = taskWith("T-0000001", {
  type: "bug",
  title: "修复登录超时",
  details: "复现：空闲十分钟后再提交",
  status: "done",
  priority: "high",
  assigneeSessionId: CHILD_SESSION_ID,
  resultSummary: "已修复超时",
  docsNote: "docs/auth.md：补充令牌刷新",
  docsReported: true,
});

/** 一条失败的任务，属于另一个主任务。 */
const FAILED_TASK = taskWith("T-0000002", {
  type: "feature",
  title: "加离线模式",
  status: "failed",
  parentSessionId: OTHER_PARENT_SESSION_ID,
  lastError: "子会话始终没有回复",
});

/** 一条待认领的任务，还没有详细说明。 */
const TODO_TASK = taskWith("T-0000003", {
  type: "docs",
  title: "补充鉴权文档",
  status: "todo",
  priority: "low",
});

/** 三条任务在 list_tasks 返回里的样子（设计文档 13.6 的九个字段）。 */
const LIST_ITEMS = [
  {
    id: "T-0000001",
    type: "bug",
    title: "修复登录超时",
    status: "done",
    priority: "high",
    parentSessionId: PARENT_SESSION_ID,
    assigneeSessionId: CHILD_SESSION_ID,
    hasDetails: true,
    docsReported: true,
  },
  {
    id: "T-0000002",
    type: "feature",
    title: "加离线模式",
    status: "failed",
    priority: "medium",
    parentSessionId: OTHER_PARENT_SESSION_ID,
    assigneeSessionId: null,
    hasDetails: false,
    docsReported: false,
  },
  {
    id: "T-0000003",
    type: "docs",
    title: "补充鉴权文档",
    status: "todo",
    priority: "low",
    parentSessionId: PARENT_SESSION_ID,
    assigneeSessionId: null,
    hasDetails: false,
    docsReported: false,
  },
];

/** 已完成与失败的两条在 get_task_reports 返回里的样子（设计文档 13.6 的八个字段）。 */
const REPORTS = [
  {
    id: "T-0000001",
    title: "修复登录超时",
    status: "done",
    resultSummary: "已修复超时",
    docsNote: "docs/auth.md：补充令牌刷新",
    docsReported: true,
    assigneeSessionId: CHILD_SESSION_ID,
    lastError: "",
  },
  {
    id: "T-0000002",
    title: "加离线模式",
    status: "failed",
    resultSummary: "",
    docsNote: "",
    docsReported: false,
    assigneeSessionId: null,
    lastError: "子会话始终没有回复",
  },
];

/** 写入三条任务的看板并启动 server，返回进程句柄。 */
async function startWithBoard(): Promise<ReturnType<typeof scope.start>> {
  await writeBoardFile([DONE_TASK, FAILED_TASK, TODO_TASK]);
  return scope.start(dataEnv());
}

describe("list_tasks", () => {
  it("读到 board.json 的内容：每条任务九个索引字段，顺序同看板；note 说明要等一个扫描间隔", async () => {
    const server = await startWithBoard();
    const payload = await server.toolPayload("list_tasks", {}, undefined);
    expect(payload.tasks).toEqual(LIST_ITEMS);
    expect(payload.note).toEqual(expect.stringContaining("扫描间隔"));
  });

  it("按 status、type 过滤；两个都给时取交集", async () => {
    const server = await startWithBoard();
    const byStatus = await server.toolPayload(
      "list_tasks",
      { status: ["todo", "failed"] },
      undefined,
    );
    expect(readIds(byStatus.tasks)).toEqual(["T-0000002", "T-0000003"]);
    const byType = await server.toolPayload("list_tasks", { type: ["bug"] }, undefined);
    expect(readIds(byType.tasks)).toEqual(["T-0000001"]);
    const both = await server.toolPayload(
      "list_tasks",
      { status: ["todo"], type: ["bug"] },
      undefined,
    );
    expect(both.tasks).toEqual([]);
    // 显式的 null 等于没给：模型常把可选参数写成 null。
    const nullFilter = await server.toolPayload(
      "list_tasks",
      { status: null, type: null },
      undefined,
    );
    expect(readIds(nullFilter.tasks)).toEqual(["T-0000001", "T-0000002", "T-0000003"]);
  });

  it("board.json 还不存在、内容损坏、或版本不认识：都当作空看板", async () => {
    const server = scope.start(dataEnv());
    expect((await server.toolPayload("list_tasks", {}, undefined)).tasks).toEqual([]);
    await writeDataFile("board.json", "{ 不是 JSON");
    expect((await server.toolPayload("list_tasks", {}, undefined)).tasks).toEqual([]);
    await writeDataFile("board.json", JSON.stringify({ version: 99, tasks: [DONE_TASK] }));
    expect((await server.toolPayload("list_tasks", {}, undefined)).tasks).toEqual([]);
  });

  it("status 不是合法状态、空数组、或带不认识的参数：返回错误，说明里列出合法取值", async () => {
    const server = await startWithBoard();
    const badArgs: readonly unknown[] = [
      { status: ["complete"] },
      { status: [] },
      { type: "bug" },
      { status: ["done"], parentSessionId: PARENT_SESSION_ID },
    ];
    for (const args of badArgs) {
      const text = await server.toolFailure("list_tasks", args, undefined);
      expect(text, JSON.stringify(args)).toContain("list_tasks");
    }
    const unknownStatus = await server.toolFailure(
      "list_tasks",
      { status: ["complete"] },
      undefined,
    );
    expect(unknownStatus).toContain('"complete"');
    expect(unknownStatus).toContain("todo、claiming、running、blocked、done、failed、canceled");
  });

  it("只读：调用之后数据目录里仍然只有 board.json", async () => {
    const server = await startWithBoard();
    const before = await readDataFile("board.json");
    await server.toolPayload("list_tasks", {}, undefined);
    await server.toolPayload("get_task_reports", { taskIds: ["T-0000001"] }, undefined);
    expect(await readDataFile("board.json")).toBe(before);
    expect(await listDataPaths()).toEqual(["board.json"]);
  });
});

describe("get_task_reports", () => {
  it("按 taskIds 取详情：结果、文档更新、执行者、失败原因；note 说明要等一个扫描间隔", async () => {
    const server = await startWithBoard();
    const payload = await server.toolPayload(
      "get_task_reports",
      { taskIds: ["T-0000001", "T-0000002"] },
      undefined,
    );
    expect(payload.reports).toEqual(REPORTS);
    expect(payload.note).toEqual(expect.stringContaining("扫描间隔"));
  });

  it("按 status 取；taskIds 与 status 同时给时取交集；还不存在的 id 不出现在结果里", async () => {
    const server = await startWithBoard();
    const finished = await server.toolPayload(
      "get_task_reports",
      { status: ["done", "failed"] },
      undefined,
    );
    expect(readIds(finished.reports)).toEqual(["T-0000001", "T-0000002"]);
    const both = await server.toolPayload(
      "get_task_reports",
      { taskIds: ["T-0000001", "T-0000003"], status: ["todo"] },
      undefined,
    );
    expect(readIds(both.reports)).toEqual(["T-0000003"]);
    const missing = await server.toolPayload(
      "get_task_reports",
      { taskIds: ["T-9999999"] },
      undefined,
    );
    expect(missing.reports).toEqual([]);
  });

  it("taskIds 与 status 都不给：返回错误；taskIds 里有不合法的 id、空数组：返回错误", async () => {
    const server = await startWithBoard();
    const badArgs: readonly unknown[] = [
      {},
      { taskIds: [] },
      { taskIds: ["T-1"] },
      { taskIds: [1] },
      { taskIds: null, status: null },
    ];
    for (const args of badArgs) {
      const text = await server.toolFailure("get_task_reports", args, undefined);
      expect(text, JSON.stringify(args)).toContain("get_task_reports");
    }
    const none = await server.toolFailure("get_task_reports", {}, undefined);
    expect(none).toContain("至少要给一个");
    const malformed = await server.toolFailure("get_task_reports", { taskIds: ["T-1"] }, undefined);
    expect(malformed).toContain('"T-1"');
  });
});
