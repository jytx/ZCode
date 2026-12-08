// 视图工具 · 读看板与改看板的那几条：激活装配、getBoard、getTexts、saveConfig、saveBrief、
// addTask、updateTask、cancelTasks、reopenTasks。
//
// 每个用例都从同一份夹具开始（test/tools/support.ts）：一条执行中的任务、一条待认领的、一条已完成的。
// 初始扫描在激活后自己跑一轮（设计文档 13.4 的 start），它与用例的动作排在同一条队列上，
// 所以一次工具调用结束后，看板上的状态是确定的。

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deactivate } from "../../extension/index.mjs";
import { cleanupState, resetState, state } from "../helpers.js";
import type { BoardConfig } from "../../core/config.mjs";
import {
  DONE_TASK,
  PARENT,
  RUNNING_TASK,
  TODO_TASK,
  activateExtension,
  blockedTask,
  callTool,
  defaultBoard,
  seedSessions,
  settle,
  taskOf,
  toolsOf,
  writeBoardFile,
  writeConfigFile,
} from "./support.js";

/** 工具表里全部工具名（按字母序）：少一个、多一个，这里就过不了。 */
const TOOL_NAMES = [
  "addTask",
  "cancelTasks",
  "claimNow",
  "getBoard",
  "getTexts",
  "openSession",
  "refineTask",
  "reopenTasks",
  "requestGrant",
  "resendReport",
  "retryParent",
  "saveBrief",
  "saveConfig",
  "scanNow",
  "updateTask",
];

beforeEach(async () => {
  await resetState();
  await writeBoardFile(defaultBoard([]));
  await writeConfigFile();
  seedSessions();
});

afterEach(async () => {
  await deactivate();
  await cleanupState();
});

describe("视图工具 · 激活与读", () => {
  it("激活：注册看板与设置两个视图，两个视图共用同一份工具表", async () => {
    const { tools } = await activateExtension();
    expect(Object.keys(tools).sort()).toEqual(TOOL_NAMES);
    expect(toolsOf("settings")).toBe(tools);
  });

  it("激活：导航条目的角标是阻塞任务数；没有阻塞任务时用 null 清除", async () => {
    const { ctx } = await activateExtension();
    expect(ctx.slots.update).toHaveBeenCalledWith("open-board", { badge: null }, "app");
  });

  it("激活：看板上已经有阻塞任务时，角标写它的条数", async () => {
    await writeBoardFile(defaultBoard([blockedTask()]));
    const { ctx } = await activateExtension();
    expect(ctx.slots.update).toHaveBeenCalledWith("open-board", { badge: 1 }, "app");
  });

  it("getBoard：给出配置、任务、brief、主任务信息、调度状态、焦点会话、分类显示名与取值范围", async () => {
    state.visibleSessions = [
      {
        sessionId: "sess_focus",
        workspace: { workspacePath: "/Users/me/project" },
        isDraft: false,
        focused: true,
      },
      {
        sessionId: "sess_draft",
        workspace: { workspacePath: "/Users/me/project" },
        isDraft: true,
        focused: true,
      },
    ];
    const { tools } = await activateExtension();
    await settle(tools);
    const board = await callTool(tools, "getBoard", {});
    expect(board.locale).toBe("zh-CN");
    const config = board.config as BoardConfig;
    expect(config.scanIntervalMinutes).toBe(2);
    expect(config.maxConcurrent).toBe(1);
    expect(board.briefs).toEqual({});
    expect(Object.keys(board.parents as Record<string, unknown>)).toEqual([PARENT]);
    expect((board.tasks as unknown[]).length).toBe(3);
    // 焦点会话：focused 且不是草稿的那一个；标题在看板上找（不在就看板上没有）。
    expect(board.focusSession).toEqual({ sessionId: "sess_focus", title: "" });
    expect(board.typeLabels).toMatchObject({ feature: "需求", bug: "缺陷" });
    expect(board.limits).toMatchObject({ scanIntervalMinutes: { min: 1, max: 60, default: 2 } });
    const scheduler = board.scheduler as Record<string, unknown>;
    expect(typeof scheduler.lastScanAt).toBe("number");
    expect(typeof scheduler.nextScanAt).toBe("number");
    expect(scheduler.running).toBe(false);
    expect(scheduler.lastError).toBe("");
    expect(typeof scheduler.scanCount).toBe("number");
  });

  it("getTexts：按视图给文案（公共部分与视图自己的部分合并）；不认识的视图按看板处理", async () => {
    const { tools } = await activateExtension();
    const board = await callTool(tools, "getTexts", { view: "board" });
    expect(board.locale).toBe("zh-CN");
    const boardTexts = board.texts as Record<string, string>;
    expect(boardTexts.title).toBe("任务看板");
    expect(boardTexts.loading).toBe("加载中…");
    const settings = await callTool(tools, "getTexts", { view: "settings" });
    expect((settings.texts as Record<string, string>).title).toBe("看板设置");
    const fallback = await callTool(tools, "getTexts", { view: "不认识的视图" });
    expect((fallback.texts as Record<string, string>).title).toBe("任务看板");
  });
});

describe("视图工具 · 改看板", () => {
  it("saveConfig：合法的增量生效并写盘；不合法的值给出中文错误，配置保持原样", async () => {
    const { tools } = await activateExtension();
    const ok = await callTool(tools, "saveConfig", { patch: { scanIntervalMinutes: 5 } });
    expect(ok.ok).toBe(true);
    expect((ok.config as BoardConfig).scanIntervalMinutes).toBe(5);
    const board = await callTool(tools, "getBoard", {});
    expect((board.config as BoardConfig).scanIntervalMinutes).toBe(5);
    await expect(
      callTool(tools, "saveConfig", { patch: { scanIntervalMinutes: 0 } }),
    ).rejects.toThrow(/扫描间隔/);
    const after = await callTool(tools, "getBoard", {});
    expect((after.config as BoardConfig).scanIntervalMinutes).toBe(5);
  });

  it("saveBrief：写入主任务的 brief（子任务只继承大前提与方案结论这两条）", async () => {
    const { tools } = await activateExtension();
    const ok = await callTool(tools, "saveBrief", {
      parentSessionId: PARENT,
      premise: "大前提",
      conclusions: "方案结论",
    });
    expect(ok.ok).toBe(true);
    const board = await callTool(tools, "getBoard", {});
    expect(board.briefs).toEqual({
      [PARENT]: { premise: "大前提", conclusions: "方案结论", updatedAt: expect.any(Number) },
    });
  });

  it("saveBrief：缺字段时给出中文错误，看板不变", async () => {
    const { tools } = await activateExtension();
    await expect(callTool(tools, "saveBrief", { parentSessionId: PARENT })).rejects.toThrow(
      /大前提/,
    );
    const board = await callTool(tools, "getBoard", {});
    expect(board.briefs).toEqual({});
  });

  it("addTask：新增一条待认领的任务并返回它", async () => {
    const { tools } = await activateExtension();
    const ok = await callTool(tools, "addTask", {
      parentSessionId: PARENT,
      type: "bug",
      title: "补充刷新令牌的测试",
      details: "复现：令牌过期后再请求",
      acceptance: "不再 401",
      priority: "high",
    });
    expect(ok.ok).toBe(true);
    const task = ok.task as { id: string; status: string; title: string; priority: string };
    expect(task.id).toMatch(/^T-[0-9a-z]{7}$/);
    expect(task.status).toBe("todo");
    expect(task.title).toBe("补充刷新令牌的测试");
    expect(task.priority).toBe("high");
    const board = await callTool(tools, "getBoard", {});
    expect((board.tasks as unknown[]).length).toBe(4);
  });

  it("addTask：分类不存在时给出中文错误，不加任务", async () => {
    const { tools } = await activateExtension();
    await expect(
      callTool(tools, "addTask", { parentSessionId: PARENT, type: "不存在", title: "标题" }),
    ).rejects.toThrow(/分类/);
    const board = await callTool(tools, "getBoard", {});
    expect((board.tasks as unknown[]).length).toBe(3);
  });

  it("addTask：缺标题或主任务时给出中文错误", async () => {
    const { tools } = await activateExtension();
    await expect(
      callTool(tools, "addTask", { parentSessionId: PARENT, type: "bug" }),
    ).rejects.toThrow(/标题/);
    await expect(callTool(tools, "addTask", { type: "bug", title: "标题" })).rejects.toThrow(
      /主任务/,
    );
  });

  it("updateTask：改字段并返回改完的任务", async () => {
    const { tools } = await activateExtension();
    const ok = await callTool(tools, "updateTask", {
      taskId: TODO_TASK,
      patch: { details: "新的详细说明", acceptance: "新的验收标准" },
    });
    expect(ok.ok).toBe(true);
    const task = ok.task as { details: string; acceptance: string; detailsSource: string };
    expect(task.details).toBe("新的详细说明");
    expect(task.acceptance).toBe("新的验收标准");
    expect(task.detailsSource).toBe("manual");
  });

  it("updateTask：任务不存在时给出中文错误", async () => {
    const { tools } = await activateExtension();
    await expect(
      callTool(tools, "updateTask", { taskId: "T-9999999", patch: { details: "说明" } }),
    ).rejects.toThrow(/不存在/);
  });

  it("updateTask：没有要修改的字段时给出中文错误", async () => {
    const { tools } = await activateExtension();
    await expect(callTool(tools, "updateTask", { taskId: TODO_TASK, patch: {} })).rejects.toThrow(
      /没有要修改的字段/,
    );
  });

  it("updateTask：执行中的任务只能改优先级，改别的字段给出中文错误", async () => {
    const { tools } = await activateExtension();
    await expect(
      callTool(tools, "updateTask", { taskId: RUNNING_TASK, patch: { details: "说明" } }),
    ).rejects.toThrow(/只能改优先级/);
    const ok = await callTool(tools, "updateTask", {
      taskId: RUNNING_TASK,
      patch: { priority: "high" },
    });
    expect(ok.ok).toBe(true);
  });

  it("cancelTasks：取消待认领的任务；状态不允许或任务不存在时给出中文错误且不改看板", async () => {
    const { tools } = await activateExtension();
    const ok = await callTool(tools, "cancelTasks", { taskIds: [TODO_TASK] });
    expect(ok.ok).toBe(true);
    expect(ok.changed).toBe(1);
    const board = await callTool(tools, "getBoard", {});
    expect(taskOf(board, TODO_TASK).status).toBe("canceled");
    await expect(callTool(tools, "cancelTasks", { taskIds: [RUNNING_TASK] })).rejects.toThrow(
      /不能取消/,
    );
    await expect(callTool(tools, "cancelTasks", { taskIds: ["T-9999999"] })).rejects.toThrow(
      /不存在/,
    );
    const after = await callTool(tools, "getBoard", {});
    expect(taskOf(after, RUNNING_TASK).status).toBe("running");
  });

  it("reopenTasks：重新打开已结束的任务；执行中的任务不能重新打开", async () => {
    const { tools } = await activateExtension();
    const ok = await callTool(tools, "reopenTasks", { taskIds: [DONE_TASK] });
    expect(ok.ok).toBe(true);
    expect(ok.changed).toBe(1);
    const board = await callTool(tools, "getBoard", {});
    expect(taskOf(board, DONE_TASK).status).toBe("todo");
    await expect(callTool(tools, "reopenTasks", { taskIds: [RUNNING_TASK] })).rejects.toThrow(
      /不能重新打开/,
    );
  });

  it("scanNow：跑一轮扫描并给出调度状态（扫描次数加一）", async () => {
    const { tools } = await activateExtension();
    await settle(tools);
    const before = await callTool(tools, "scanNow", {});
    const scheduler = before.scheduler as Record<string, unknown>;
    expect(before.ok).toBe(true);
    expect(typeof scheduler.scanCount).toBe("number");
    expect(scheduler.running).toBe(false);
    const after = await callTool(tools, "scanNow", {});
    expect((after.scheduler as Record<string, unknown>).scanCount).toBe(
      (scheduler.scanCount as number) + 1,
    );
  });
});
