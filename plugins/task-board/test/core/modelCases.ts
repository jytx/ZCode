// model.mjs 与 reply.mjs 的用例：看板与任务的纯函数、回复文本的解析与裁剪。
//
// 这两个文件是「已有、直接用」的，用例如实钉住它们现在的行为；本阶段新增的只有 newTaskId 与「看板不再有 seq」。
import { describe, expect, it } from "vitest";
import {
  TASK_ID_PATTERN,
  appendTasks,
  createTask,
  emptyBoard,
  findTask,
  isActiveTask,
  newTaskId,
  patchTask,
  reopenTask,
  setBrief,
  setParentInfo,
  sortForClaim,
} from "../../core/model.mjs";
import { clipText, parseFinalReply } from "../../core/reply.mjs";
import type { Task, TaskStatus } from "../../core/types.mjs";
import {
  PARENT_SESSION_ID,
  makeBoard,
  makeParentInfo,
  makeTask,
  taskInput,
  taskWith,
} from "../helpers/boardFixtures.js";

/** 这些任务放进一个空看板后，认领顺序上的 id 列表。 */
const claimOrder = (tasks: readonly Task[]): string[] =>
  sortForClaim(makeBoard(tasks)).map((task) => task.id);

describe("model · newTaskId", () => {
  it("返回 T- 加 7 位 base36 小写；随机数取 0 得到全 0", () => {
    expect(newTaskId(() => 0)).toBe("T-0000000");
    expect(newTaskId(() => 0.5)).toBe("T-i000000");
  });

  it("随机数贴近 1、甚至越界到 1 时仍是 7 位，不会多出一位", () => {
    expect(newTaskId(() => 1 - Number.EPSILON / 2)).toBe("T-zzzzzzz");
    // 契约约定 random 返回 [0, 1)；这里传入 1 是为了证明位数不依赖调用方守约。
    expect(newTaskId(() => 1)).toBe("T-zzzzzzz");
  });

  it("不同的随机数得到符合格式、互不相同的 id", () => {
    const ids = Array.from({ length: 2000 }, (_, index) =>
      newTaskId(() => (index * 0.6180339887498949) % 1),
    );
    expect(ids.every((id) => TASK_ID_PATTERN.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("model · 看板与任务", () => {
  it("emptyBoard：版本号加三个空集合，没有 seq（任务 id 不再由看板发号）", () => {
    expect(emptyBoard()).toEqual({ version: 1, tasks: [], briefs: {}, parents: {} });
    expect("seq" in emptyBoard()).toBe(false);
  });

  it("createTask：新任务待认领，带发布方与内容；详细说明的有无决定它的来源", () => {
    const bare = createTask("T-0000001", PARENT_SESSION_ID, taskInput("T-0000001", {}), 42);
    expect(bare).toMatchObject({
      id: "T-0000001",
      parentSessionId: PARENT_SESSION_ID,
      type: "feature",
      title: "修复登录超时",
      status: "todo",
      assigneeSessionId: null,
      detailsSource: "none",
      createdAt: 42,
      updatedAt: 42,
    });
    const withDetails = createTask(
      "T-0000002",
      PARENT_SESSION_ID,
      taskInput("T-0000002", { details: "说明" }),
      42,
    );
    expect(withDetails.detailsSource).toBe("publish");
  });

  it("patchTask：返回新看板，只动目标任务并刷新 updatedAt；入参不变；任务不存在时原样返回", () => {
    const board = makeBoard([makeTask("T-0000001"), makeTask("T-0000002")]);
    const snapshot = JSON.stringify(board);
    const next = patchTask(board, "T-0000001", { status: "running" }, 99);
    expect(next).not.toBe(board);
    expect(JSON.stringify(board)).toBe(snapshot);
    expect(next.tasks[0]).toMatchObject({ status: "running", updatedAt: 99 });
    expect(next.tasks[1]).toBe(board.tasks[1]);
    expect(patchTask(board, "T-0000999", { status: "running" }, 99)).toBe(board);
  });

  it("reopenTask：回到待认领并清掉执行痕迹，保留内容与分类；入参不变", () => {
    const done = taskWith("T-0000001", {
      status: "done",
      title: "修复登录",
      type: "bug",
      priority: "high",
      details: "说明",
      detailsSource: "publish",
      assigneeSessionId: "sess_child_1",
      inheritedBrief: { premise: "大前提", conclusions: "结论", updatedAt: 1 },
      resultSummary: "已修",
      docsNote: "docs/a.md",
      docsReported: true,
      claimedAt: 1,
      doneAt: 2,
      reportedAt: 3,
      sawRunning: true,
      claimFailures: 2,
      lastError: "x",
    });
    const reopened = findTask(reopenTask(makeBoard([done]), "T-0000001", 50), "T-0000001");
    expect(reopened).toMatchObject({
      status: "todo",
      title: "修复登录",
      type: "bug",
      priority: "high",
      details: "说明",
      detailsSource: "publish",
      assigneeSessionId: null,
      inheritedBrief: null,
      resultSummary: "",
      docsNote: "",
      docsReported: false,
      claimedAt: null,
      doneAt: null,
      reportedAt: null,
      sawRunning: false,
      claimFailures: 0,
      lastError: "",
      updatedAt: 50,
    });
    expect(done.status).toBe("done");
  });

  it("sortForClaim：优先级高的先，同级按创建时间；非待认领的与完善说明中的不参与", () => {
    expect(
      claimOrder([
        taskWith("T-0000003", { priority: "low", createdAt: 1 }),
        taskWith("T-0000001", { priority: "high", createdAt: 9 }),
        taskWith("T-0000002", { priority: "high", createdAt: 5 }),
        taskWith("T-0000004", { status: "running" }),
        taskWith("T-0000005", {
          priority: "high",
          refine: { sessionId: "sess_refine", startedAt: 1, sawRunning: false },
        }),
      ]),
    ).toEqual(["T-0000002", "T-0000001", "T-0000003"]);
  });

  it("isActiveTask：claiming / running / blocked 占并发名额，其余不占", () => {
    const statuses: readonly TaskStatus[] = [
      "todo",
      "claiming",
      "running",
      "blocked",
      "done",
      "failed",
      "canceled",
    ];
    const active = statuses.filter((status) => isActiveTask(taskWith("T-0000001", { status })));
    expect(active).toEqual(["claiming", "running", "blocked"]);
  });

  it("setBrief / setParentInfo / appendTasks / findTask：都返回新看板，不改入参", () => {
    const board = makeBoard([makeTask("T-0000001")]);
    const withBrief = setBrief(
      board,
      PARENT_SESSION_ID,
      { premise: "大前提", conclusions: "结论" },
      7,
    );
    expect(withBrief.briefs[PARENT_SESSION_ID]).toEqual({
      premise: "大前提",
      conclusions: "结论",
      updatedAt: 7,
    });
    const withParent = setParentInfo(withBrief, PARENT_SESSION_ID, makeParentInfo("主任务"));
    expect(withParent.parents[PARENT_SESSION_ID]?.title).toBe("主任务");
    expect(appendTasks(board, [makeTask("T-0000002")]).tasks).toHaveLength(2);
    expect(board).toEqual(makeBoard([makeTask("T-0000001")]));
    expect(findTask(board, "T-0000001")?.id).toBe("T-0000001");
    expect(findTask(board, "T-0000999")).toBeNull();
  });
});

describe("reply · clipText", () => {
  it.each([
    ["  改了\n\t两处  ", 100, "改了 两处"],
    ["把 `getToken` 抽出来", 100, "把 getToken 抽出来"],
    ["前\n```ts\nconst a = 1;\n```\n后", 100, "前 后"],
    ["一二三四五", 3, "一二…"],
    ["一二三", 3, "一二三"],
    ["abc", 1, "…"],
    ["   ", 10, ""],
  ] as const)("%j 截到 %i 字 → %j", (text, maxChars, expected) => {
    expect(clipText(text, maxChars)).toBe(expected);
  });
});

describe("reply · parseFinalReply", () => {
  it("设计文档 5.4 的标准格式：两个 Markdown 标题小节", () => {
    expect(
      parseFinalReply("### 执行结果\n做了 A。\n\n### 文档更新\n- docs/a.md：补了一节"),
    ).toEqual({
      result: "做了 A。",
      docsNote: "- docs/a.md：补了一节",
      docsReported: true,
    });
  });

  it("只有执行结果小节：没有报告文档", () => {
    expect(parseFinalReply("### 执行结果\n做了 A。")).toEqual({
      result: "做了 A。",
      docsNote: "",
      docsReported: false,
    });
  });

  it.each([
    ["####文档更新", "- x"],
    ["**文档同步**", "- x"],
    ["**文档变更**：", "- x"],
    ["  ## 文档  ", "- x"],
  ] as const)("文档小节的别种写法 %j 也被认出来", (heading, line) => {
    expect(parseFinalReply(`做了 A。\n${heading}\n${line}`)).toEqual({
      result: "做了 A。",
      docsNote: line,
      docsReported: true,
    });
  });

  it.each(["#### 完成情况", "**结果**", "## 执行结果："] as const)(
    "执行结果小节的别种写法 %j",
    (heading) => {
      expect(parseFinalReply(`${heading}\n做了 A。\n### 文档更新\n- x`)).toEqual({
        result: "做了 A。",
        docsNote: "- x",
        docsReported: true,
      });
    },
  );

  it("整篇没有小节标题：全文算执行结果，没有报告文档", () => {
    expect(parseFinalReply("直接写了结论。")).toEqual({
      result: "直接写了结论。",
      docsNote: "",
      docsReported: false,
    });
  });

  it("小节标题之前的内容也算执行结果", () => {
    expect(parseFinalReply("先说两句。\n### 执行结果\n做了 A。\n### 文档\n- x")).toEqual({
      result: "先说两句。\n做了 A。",
      docsNote: "- x",
      docsReported: true,
    });
  });

  it("不是小节标题的行不切分：井号后带正文、不认识的标题、没有 # 或 ** 前缀的行", () => {
    // 标题必须以 1–6 个 # 或 ** 开头并独占一行；「结果：」「文档更新：」这种无前缀的写法按正文处理。
    for (const text of [
      "### 执行结果 做了 A",
      "结果：做了 A",
      "文档更新：- x",
      "做了 A\n### 遗留问题\n- y",
    ]) {
      expect(parseFinalReply(text), text).toEqual({
        result: text,
        docsNote: "",
        docsReported: false,
      });
    }
  });
});
