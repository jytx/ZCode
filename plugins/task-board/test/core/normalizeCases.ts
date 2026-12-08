// normalize.mjs 的用例：读盘内容（视为不可信）怎样被归一化成类型完整的看板。
//
// 两条原则各有一组用例：丢了身份的任务整条丢弃；其余字段的非法值回默认。
import { describe, expect, it } from "vitest";
import { emptyBoard } from "../../core/model.mjs";
import {
  normalizeBoard,
  normalizeBrief,
  normalizeHostSessionRef,
  normalizeParentInfo,
  normalizeTask,
} from "../../core/normalize.mjs";
import {
  PARENT_SESSION_ID,
  makeBrief,
  makeParentInfo,
  makeTask,
  taskWith,
} from "../helpers/boardFixtures.js";

describe("normalize · normalizeTask", () => {
  it("合法任务原样通过", () => {
    const task = taskWith("T-0000001", {
      title: "修复登录",
      status: "running",
      priority: "high",
      assigneeSessionId: "sess_child_1",
      claimedAt: 5,
      inheritedBrief: makeBrief("大前提", "结论"),
      refine: { sessionId: "sess_refine", startedAt: 6, sawRunning: true },
      details: "说明",
      detailsSource: "refined",
    });
    expect(normalizeTask(task)).toEqual(task);
  });

  it("缺 id / 主任务 / 标题，或状态、优先级非法：整条丢弃", () => {
    const base = makeTask("T-0000001");
    const bad: readonly unknown[] = [
      null,
      "task",
      42,
      [],
      {},
      { ...base, id: undefined },
      { ...base, id: "" },
      { ...base, parentSessionId: undefined },
      { ...base, parentSessionId: "" },
      { ...base, title: undefined },
      { ...base, title: "   " },
      { ...base, status: "paused" },
      { ...base, status: undefined },
      { ...base, priority: "urgent" },
      { ...base, priority: null },
    ];
    for (const raw of bad) expect(normalizeTask(raw), JSON.stringify(raw)).toBeNull();
  });

  it("其余字段非法时回默认；标题去掉首尾空白", () => {
    const messy = {
      ...makeTask("T-0000001"),
      title: "  修复登录  ",
      type: 7,
      details: 9,
      detailsSource: "unknown",
      acceptance: null,
      assigneeSessionId: "",
      inheritedBrief: "不是对象",
      resultSummary: false,
      docsReported: "yes",
      claimedAt: "5",
      receiptAt: Number.NaN,
      blockedNotified: 1,
      claimFailures: -1,
      refine: { sessionId: "sess_refine" },
      createdAt: "不是时间",
    };
    // 回默认：makeTask 的字段值，加上被修整的 title、类型不对的 type（回空串）与 receiptAt（回 null）。
    expect(normalizeTask(messy)).toEqual(
      taskWith("T-0000001", { title: "修复登录", type: "", receiptAt: null }),
    );
  });

  it("detailsSource 非法时按有没有详细说明推导", () => {
    const withDetails = { ...makeTask("T-0000001"), details: "说明", detailsSource: "weird" };
    expect(normalizeTask(withDetails)?.detailsSource).toBe("publish");
    const known = { ...makeTask("T-0000001"), details: "说明", detailsSource: "refined" };
    expect(normalizeTask(known)?.detailsSource).toBe("refined");
  });
});

describe("normalize · normalizeBoard", () => {
  it("顶层不是对象或版本不认识：空看板", () => {
    const bad: readonly unknown[] = [
      null,
      "board",
      [],
      {},
      { version: 2, tasks: [] },
      { version: "1", tasks: [] },
    ];
    for (const raw of bad) expect(normalizeBoard(raw), JSON.stringify(raw)).toEqual(emptyBoard());
  });

  it("坏任务丢弃；briefs 与 parents 里坏条目丢弃；结构不对时回空", () => {
    const board = normalizeBoard({
      version: 1,
      tasks: [makeTask("T-0000001"), { ...makeTask("T-0000002"), status: "paused" }, "junk"],
      briefs: {
        [PARENT_SESSION_ID]: { premise: "大前提", conclusions: "结论" },
        bad: { premise: "缺结论" },
      },
      parents: { [PARENT_SESSION_ID]: { title: "主任务", missing: true } },
    });
    expect(board.tasks.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(board.briefs).toEqual({
      [PARENT_SESSION_ID]: { premise: "大前提", conclusions: "结论", updatedAt: 0 },
    });
    expect(board.parents[PARENT_SESSION_ID]).toEqual({
      title: "主任务",
      sessionRef: null,
      missing: true,
      unreachable: false,
      updatedAt: 0,
    });
    expect(normalizeBoard({ version: 1, tasks: "x", briefs: [], parents: null })).toEqual(
      emptyBoard(),
    );
  });

  it("跳过 __proto__ 这类键：不把它们当成一条数据，也不改到对象原型", () => {
    // JSON.parse 会把 "__proto__" 建成自有属性；按普通赋值重建字典的话，改的却是原型。
    const raw = JSON.parse(
      '{"version":1,"tasks":[],"briefs":{"__proto__":{"premise":"x","conclusions":"y"},' +
        '"constructor":{"premise":"x","conclusions":"y"},"prototype":{"premise":"x","conclusions":"y"}},' +
        '"parents":{"__proto__":{"title":"x"}}}',
    );
    const board = normalizeBoard(raw);
    expect(Object.keys(board.briefs)).toEqual([]);
    expect(Object.keys(board.parents)).toEqual([]);
    expect(Object.getPrototypeOf(board.briefs)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).premise).toBeUndefined();
  });
});

describe("normalize · brief、主任务信息与会话引用", () => {
  it("normalizeBrief：两段都是字符串才算；写入时刻缺省为 0", () => {
    expect(normalizeBrief({ premise: "大前提", conclusions: "结论" })).toEqual({
      premise: "大前提",
      conclusions: "结论",
      updatedAt: 0,
    });
    const bad: readonly unknown[] = [
      null,
      "brief",
      { premise: "只有一段" },
      { premise: 1, conclusions: "y" },
    ];
    for (const raw of bad) expect(normalizeBrief(raw)).toBeNull();
  });

  it("normalizeParentInfo：不是对象返回 null，字段非法回默认", () => {
    expect(normalizeParentInfo(null)).toBeNull();
    expect(normalizeParentInfo({ title: "主任务", missing: "yes", sessionRef: "x" })).toEqual({
      title: "主任务",
      sessionRef: null,
      missing: false,
      unreachable: false,
      updatedAt: 0,
    });
    expect(normalizeParentInfo(makeParentInfo("主任务"))).toEqual(makeParentInfo("主任务"));
  });

  it("normalizeHostSessionRef：缺 sessionId 整个丢弃；可选字段只在合法时保留", () => {
    expect(normalizeHostSessionRef({ sessionId: "sess_a" })).toEqual({
      sessionId: "sess_a",
      workspacePath: "",
    });
    const full = {
      kind: "app",
      sessionId: "sess_a",
      workspacePath: "/Users/me/project",
      workspaceIdentity: "id-1",
      sourceServerId: "server-1",
      project: { kind: "app", projectId: "proj-1", sourceServerId: "server-1" },
    };
    // kind 不属于本扩展保存的引用形状，归一化时丢掉。
    expect(normalizeHostSessionRef(full)).toEqual({
      sessionId: "sess_a",
      workspacePath: "/Users/me/project",
      workspaceIdentity: "id-1",
      sourceServerId: "server-1",
      project: { kind: "app", projectId: "proj-1", sourceServerId: "server-1" },
    });
    const brokenProject = {
      ...full,
      project: { kind: "cli", workspacePath: "/x" },
      workspaceIdentity: "",
    };
    expect(normalizeHostSessionRef(brokenProject)).toEqual({
      sessionId: "sess_a",
      workspacePath: "/Users/me/project",
      sourceServerId: "server-1",
    });
    const bad: readonly unknown[] = [
      null,
      "sess_a",
      {},
      { sessionId: "" },
      { workspacePath: "/x" },
    ];
    for (const raw of bad) expect(normalizeHostSessionRef(raw)).toBeNull();
  });
});
