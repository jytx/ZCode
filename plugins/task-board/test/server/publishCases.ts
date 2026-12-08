// publish_tasks 的用例：成功落盘的内容、主任务归属、各类校验失败时不写文件。
//
// 断言的依据是设计文档 13.6：写入 inbox 之前先校验（分类是否存在、必填字段、brief 非空），不合法直接返回工具错误；
// 主任务归属取自 tools/call 的 _meta.session_id，取不到时再试 _meta["com.zcode/request-context"].session_id。
// inbox 记录的形状见 core/inbox.mjs 的 InboxRecord。_meta 的形状照 CLI 的 mcpRequestMeta 造（见 fixtures.ts）。
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupState, listDataPaths, resetState, writeDataFile } from "../helpers.js";
import { OTHER_PARENT_SESSION_ID, PARENT_SESSION_ID } from "../helpers/boardFixtures.js";
import {
  contextOnlyMeta,
  dataEnv,
  hostMeta,
  NO_DATA_ENV,
  readIds,
  readInboxRecords,
} from "./fixtures.js";
import { createServerScope } from "./rpcClient.js";
import { isRecord } from "./rpcShapes.js";

const scope = createServerScope();

beforeEach(resetState);
afterEach(async () => {
  await scope.close();
  await cleanupState();
});

/** 任务 id 的格式（core/model.mjs 的 newTaskId）。 */
const ID_PATTERN = /^T-[0-9a-z]{7}$/;

/** 一份合法的 brief。 */
const BRIEF = { premise: "项目背景、目标与约束", conclusions: "最终决定的做法" };

/** 一条只给必填字段的任务。 */
const BUG_TASK = { type: "bug", title: "修复登录超时" };

/** 一份合法的发布入参：两条任务。第一条带全字段，并夹带了模型不该给的 id、status、parentSessionId；
 * 第二条把可选字段写成 null，看它们是否被当作没给。 */
const FULL_PUBLISH = {
  brief: { premise: "  项目背景、目标与约束 ", conclusions: " 最终决定的做法 " },
  tasks: [
    {
      type: "bug",
      title: " 修复登录超时 ",
      details: "复现：空闲十分钟后再提交",
      acceptance: "不再超时",
      priority: "high",
      id: "T-injected",
      status: "done",
      parentSessionId: "sess_fake",
    },
    { type: "docs", title: "补充鉴权文档", priority: null, details: null },
  ],
};

/** 记录里两条任务应有的样子：裁掉首尾空白、缺省值补齐、多余字段丢掉。 */
const EXPECTED_TASKS = [
  {
    id: expect.stringMatching(ID_PATTERN),
    type: "bug",
    title: "修复登录超时",
    details: "复现：空闲十分钟后再提交",
    acceptance: "不再超时",
    priority: "high",
  },
  {
    id: expect.stringMatching(ID_PATTERN),
    type: "docs",
    title: "补充鉴权文档",
    details: "",
    acceptance: "",
    priority: "medium",
  },
];

describe("publish_tasks", () => {
  it("成功：返回每条任务的 id、标题、分类；inbox 里落一条发布记录，fromSessionId 等于 _meta 里的 session_id", async () => {
    const server = scope.start(dataEnv());
    const payload = await server.toolPayload(
      "publish_tasks",
      FULL_PUBLISH,
      hostMeta(PARENT_SESSION_ID),
    );
    expect(payload.published).toEqual([
      { id: expect.stringMatching(ID_PATTERN), title: "修复登录超时", type: "bug" },
      { id: expect.stringMatching(ID_PATTERN), title: "补充鉴权文档", type: "docs" },
    ]);
    expect(payload.note).toEqual(expect.stringContaining("扫描间隔"));

    const records = await readInboxRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual({
      v: 1,
      kind: "publish",
      fromSessionId: PARENT_SESSION_ID,
      at: expect.any(Number),
      payload: {
        tasks: EXPECTED_TASKS,
        brief: { premise: "项目背景、目标与约束", conclusions: "最终决定的做法" },
      },
    });
    // 返回给主任务的 id 就是记录里的 id：主任务之后靠它们查询与变更任务。
    const recordPayload = records[0]?.payload;
    if (!isRecord(recordPayload)) throw new Error("发布记录的 payload 不是对象");
    expect(readIds(payload.published)).toEqual(readIds(recordPayload.tasks));
  });

  it("分类不存在：返回错误并列出可用分类，不写任何文件", async () => {
    const server = scope.start(dataEnv());
    const text = await server.toolFailure(
      "publish_tasks",
      { brief: BRIEF, tasks: [{ type: "improvement", title: "改进重试逻辑" }] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(text).toContain("publish_tasks");
    expect(text).toContain("第 1 个任务");
    expect(text).toContain("分类「improvement」不存在");
    expect(text).toContain("可用分类：feature、bug、discussion、optimization、docs、research");
    // 模型没有传过任务 id，错误说明里不该冒出一个 id 来。
    expect(text).not.toContain("T-0000000");
    expect(await listDataPaths()).toEqual([]);
  });

  it("分类表以 config.json 为准：面板增删分类后，发布按新的分类表校验", async () => {
    const types = [
      { key: "bug", label: "缺陷" },
      { key: "security", label: "安全" },
    ];
    await writeDataFile("config.json", JSON.stringify({ taskTypes: types }));
    const server = scope.start(dataEnv());
    const rejected = await server.toolFailure(
      "publish_tasks",
      { brief: BRIEF, tasks: [{ type: "feature", title: "新功能" }] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(rejected).toContain("可用分类：bug、security");
    const payload = await server.toolPayload(
      "publish_tasks",
      { brief: BRIEF, tasks: [{ type: "security", title: "修复越权" }] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(payload.published).toEqual([
      { id: expect.stringMatching(ID_PATTERN), title: "修复越权", type: "security" },
    ]);
  });

  it("一批里有一条不合法：整批都不发布，错误指明是第几条、哪里不对", async () => {
    const server = scope.start(dataEnv());
    const badTasks: readonly unknown[] = [
      [BUG_TASK, { type: "bug", title: "   " }],
      [{ type: "bug", title: "加缓存", priority: "urgent" }],
    ];
    for (const tasks of badTasks) {
      const text = await server.toolFailure(
        "publish_tasks",
        { brief: BRIEF, tasks },
        hostMeta(PARENT_SESSION_ID),
      );
      expect(text, JSON.stringify(tasks)).toContain("publish_tasks");
      expect(text, JSON.stringify(tasks)).toMatch(/标题不能为空|优先级必须是/);
    }
    expect(await listDataPaths()).toEqual([]);
  });

  it("brief 两段都不能为空，缺失或不是对象也不行：返回错误，不写文件", async () => {
    const server = scope.start(dataEnv());
    const badBriefs: readonly unknown[] = [
      { premise: "", conclusions: "做法" },
      { premise: "背景" },
      null,
      "只有一段话",
    ];
    for (const brief of badBriefs) {
      const text = await server.toolFailure(
        "publish_tasks",
        { brief, tasks: [BUG_TASK] },
        hostMeta(PARENT_SESSION_ID),
      );
      expect(text, JSON.stringify(brief)).toContain("publish_tasks");
      expect(text, JSON.stringify(brief)).toContain("brief");
    }
    const missing = await server.toolFailure(
      "publish_tasks",
      { tasks: [BUG_TASK] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(missing).toContain("brief");
    expect(await listDataPaths()).toEqual([]);
  });

  it("tasks 不是非空数组、或有一项不是对象：返回错误", async () => {
    const server = scope.start(dataEnv());
    const badTasks: readonly unknown[] = [[], "bug", [BUG_TASK, null]];
    for (const tasks of badTasks) {
      const text = await server.toolFailure(
        "publish_tasks",
        { brief: BRIEF, tasks },
        hostMeta(PARENT_SESSION_ID),
      );
      expect(text, JSON.stringify(tasks)).toContain("publish_tasks");
    }
    expect(await listDataPaths()).toEqual([]);
  });

  it("缺 _meta、session_id 为空白、_meta 不是对象：都拒绝发布并说明原因，不写文件", async () => {
    const server = scope.start(dataEnv());
    const args = { brief: BRIEF, tasks: [BUG_TASK] };
    const badMetas: readonly unknown[] = [
      undefined,
      { session_id: "   " },
      { "com.zcode/request-context": "不是对象" },
      { "com.zcode/request-context": { session_id: "" } },
      "sess_not_an_object",
    ];
    for (const meta of badMetas) {
      const text = await server.toolFailure("publish_tasks", args, meta);
      expect(text, JSON.stringify(meta)).toContain("无法识别发起调用的会话");
      expect(text, JSON.stringify(meta)).toContain("session_id");
      expect(text, JSON.stringify(meta)).toContain("不能用参数指定");
    }
    expect(await listDataPaths()).toEqual([]);
  });

  it("_meta 只在命名空间下带 session_id 时用它；两处都有时以扁平的为准", async () => {
    const server = scope.start(dataEnv());
    const args = { brief: BRIEF, tasks: [BUG_TASK] };
    await server.toolPayload("publish_tasks", args, contextOnlyMeta(OTHER_PARENT_SESSION_ID));
    await server.toolPayload("publish_tasks", args, {
      session_id: PARENT_SESSION_ID,
      "com.zcode/request-context": { session_id: "sess_wrong" },
    });
    const records = await readInboxRecords();
    expect(records).toHaveLength(2);
    expect(records.every((record) => record.kind === "publish")).toBe(true);
    expect(records.map((record) => record.fromSessionId)).toEqual(
      expect.arrayContaining([OTHER_PARENT_SESSION_ID, PARENT_SESSION_ID]),
    );
    expect(records.map((record) => record.fromSessionId)).not.toContain("sess_wrong");
  });

  it("没有注入 ZCODE_PLUGIN_DATA：返回中文错误，不写文件", async () => {
    const server = scope.start(NO_DATA_ENV);
    const text = await server.toolFailure(
      "publish_tasks",
      { brief: BRIEF, tasks: [BUG_TASK] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(text).toContain("ZCODE_PLUGIN_DATA");
    expect(await server.toolFailure("list_tasks", {}, undefined)).toContain("ZCODE_PLUGIN_DATA");
    expect(await listDataPaths()).toEqual([]);
  });

  it("ZCODE_PLUGIN_DATA 不是绝对路径：拒绝，也不在当前目录下建任何东西", async () => {
    // 进程的工作目录是系统临时目录（见 rpcClient.ts），所以这里查的也是系统临时目录。
    const probe = `task-board-relative-probe-${String(process.pid)}`;
    const server = scope.start({ ZCODE_PLUGIN_DATA: probe });
    const text = await server.toolFailure(
      "publish_tasks",
      { brief: BRIEF, tasks: [BUG_TASK] },
      hostMeta(PARENT_SESSION_ID),
    );
    expect(text).toContain("ZCODE_PLUGIN_DATA");
    expect(existsSync(join(tmpdir(), probe))).toBe(false);
  });
});
