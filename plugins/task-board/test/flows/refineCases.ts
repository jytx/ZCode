// 完善说明的用例（refine.mjs 的 startRefine）：什么情况下不发起、发起之后任务上留下什么。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startRefine } from "../../extension/flows/refine.mjs";
import {
  assistantTexts,
  boardWith,
  cleanupState,
  createContext,
  rejectedCreateResult,
  resetState,
  returns,
  sessionCallInputs,
  state,
  taskWith,
} from "../helpers.js";
import type { Board, ParentInfo, Task } from "../../core/types.mjs";
import {
  CHILD,
  CREATE_SESSION_SCHEMA,
  FULL_COLON,
  NOW,
  PARENT,
  boardWithParent,
  configWith,
  createInput,
  expectHostAccepts,
  parentReady,
  registerParent,
} from "./support.js";

/** 一个主任务信息齐全的看板。 */
function boardFor(tasks: readonly Task[]): Board {
  return boardWithParent(tasks, {});
}

/** 三种不够用的主任务信息。 */
const INSUFFICIENT_PARENTS: readonly [string, ParentInfo | undefined][] = [
  ["看板上还没有它", undefined],
  ["会话读不到", { ...parentReady(PARENT, "标题"), sessionRef: null, missing: true }],
  [
    "引用里没有项目",
    {
      ...parentReady(PARENT, "标题"),
      sessionRef: { sessionId: PARENT, workspacePath: "/Users/me/project" },
    },
  ],
];

describe("完善说明 · 不发起的情况", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("任务不存在：返回错误，不发起", async () => {
    const board = boardFor([taskWith("T-0000001", {})]);
    const result = await startRefine(createContext(), board, "T-0000009", configWith({}), NOW);
    expect(result).toEqual({ board, error: `任务不存在${FULL_COLON}T-0000009` });
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it.each(["claiming", "running", "blocked", "done", "failed", "canceled"] as const)(
    "任务不是待认领（%s）：返回错误并说明只有待认领的任务可以完善说明，不发起",
    async (status) => {
      const board = boardFor([taskWith("T-0000001", { status })]);
      const result = await startRefine(createContext(), board, "T-0000001", configWith({}), NOW);
      expect(result.board).toBe(board);
      expect(result.error).toContain("只有待认领的任务可以完善说明");
      expect(sessionCallInputs("createSession")).toEqual([]);
    },
  );

  it("已经有进行中的完善说明：返回错误，不发起", async () => {
    const board = boardFor([
      taskWith("T-0000001", { refine: { sessionId: CHILD, startedAt: NOW, sawRunning: false } }),
    ]);
    const result = await startRefine(createContext(), board, "T-0000001", configWith({}), NOW);
    expect(result.board).toBe(board);
    expect(result.error).toContain("正在进行中");
    expect(sessionCallInputs("createSession")).toEqual([]);
  });

  it.each(INSUFFICIENT_PARENTS)(
    "主任务信息不够用（%s）：返回错误并写明原因，不发起",
    async (_name, parent) => {
      const parents: Record<string, ParentInfo> = parent === undefined ? {} : { [PARENT]: parent };
      const board = boardWith([taskWith("T-0000001", {})], { parents });
      const result = await startRefine(createContext(), board, "T-0000001", configWith({}), NOW);
      expect(result.board).toBe(board);
      expect(result.error).toContain("无法发起完善说明");
      expect(sessionCallInputs("createSession")).toEqual([]);
    },
  );

  it("扩写会话建不出来：返回错误并带上宿主给的原因，看板不变", async () => {
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    const board = boardFor([taskWith("T-0000001", {})]);
    const result = await startRefine(createContext(), board, "T-0000001", configWith({}), NOW);
    expect(result.board).toBe(board);
    expect(result.error).toContain("项目不可用");
  });
});

describe("完善说明 · 发起", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("任务带上进行中的扩写（会话、发起时刻、未见过运行）；扩写会话改名为「任务 id 完善说明」", async () => {
    const result = await startRefine(
      createContext(),
      boardFor([taskWith("T-0000001", {})]),
      "T-0000001",
      configWith({}),
      NOW,
    );
    expect(result.error).toBeNull();
    expect(result.board.tasks[0]).toMatchObject({
      status: "todo",
      refine: { sessionId: "sess_child_1", startedAt: NOW, sawRunning: false },
    });
    expect(sessionCallInputs("renameSession")[0]).toMatchObject({
      sessionId: "sess_child_1",
      title: "T-0000001 完善说明",
    });
  });

  it("扩写会话建在主任务所在的项目下，带请求身份；入参不带权限模式，通过宿主的 schema", async () => {
    const board = boardFor([taskWith("T-0000001", { title: "修复登录超时" })]);
    const result = await startRefine(createContext(), board, "T-0000001", configWith({}), NOW);
    expect(createInput(0)).toMatchObject({
      project: { kind: "app", projectId: "proj-1" },
      requestId: `task-board:refine:T-0000001:${NOW}`,
    });
    // 宿主只允许给插件自己项目里的会话指定权限模式，带上就建不成（capabilityGateway）。
    expect("mode" in createInput(0)).toBe(false);
    expectHostAccepts(
      CREATE_SESSION_SCHEMA,
      sessionCallInputs("createSession"),
      "完善说明时建扩写会话",
    );
    expect(result.error).toBeNull();
  });

  it("prompt 是扩写指令而不是执行指令：不执行任务、不改文件，只输出正文", async () => {
    await startRefine(
      createContext(),
      boardFor([taskWith("T-0000001", { title: "修复登录超时" })]),
      "T-0000001",
      configWith({}),
      NOW,
    );
    const prompt = createInput(0).prompt;
    expect(prompt).toContain("修复登录超时");
    expect(prompt).toContain("不执行这个任务");
    expect(prompt).toContain("不要修改任何文件");
    expect(prompt).not.toContain("## 回复格式");
  });

  it("有 brief 时背景是 brief，不去读主任务的回复", async () => {
    const briefs = {
      [PARENT]: { premise: "大前提的文字", conclusions: "方案结论的文字", updatedAt: NOW },
    };
    await startRefine(
      createContext(),
      boardWithParent([taskWith("T-0000001", {})], { briefs }),
      "T-0000001",
      configWith({}),
      NOW,
    );
    expect(createInput(0).prompt).toContain("大前提的文字");
    expect(sessionCallInputs("readSession")).toEqual([]);
  });

  it("没有 brief 时背景是主任务最近的回复，并注明是自动摘录", async () => {
    registerParent(PARENT, "主任务标题");
    state.messagesBySession[PARENT] = assistantTexts("主任务的回复");
    await startRefine(
      createContext(),
      boardFor([taskWith("T-0000001", {})]),
      "T-0000001",
      configWith({}),
      NOW,
    );
    expect(createInput(0).prompt).toContain("主任务的回复");
    expect(createInput(0).prompt).toContain("自动摘录");
  });

  it("调用前后看板与配置不变", async () => {
    const board = boardFor([taskWith("T-0000001", {})]);
    const before = structuredClone(board);
    const config = configWith({});
    await startRefine(createContext(), board, "T-0000001", config, NOW);
    expect(board).toEqual(before);
    expect(config).toEqual(configWith({}));
  });
});
