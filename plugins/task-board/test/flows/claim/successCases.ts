// 认领 · 认领成功的用例：看板字段怎么落、子会话建在哪里、prompt 里带什么、调用是否保持纯粹。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimTasks } from "../../../extension/flows/claim.mjs";
import {
  boardWith,
  cleanupState,
  createContext,
  resetState,
  sessionCallInputs,
  taskWith,
} from "../../helpers.js";
import type { ParentInfo } from "../../../core/types.mjs";
import {
  CREATE_SESSION_SCHEMA,
  NOW,
  PARENT,
  configWith,
  createInput,
  expectHostAccepts,
  parentReady,
  taskOf,
} from "../support.js";
import { commit, readyBoard } from "./support.js";

describe("认领 · 认领成功", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("置为执行中，写执行者与当时的 brief，清掉运行标记与失败次数；子会话改名为「任务 id 空格 标题」", async () => {
    const task = taskWith("T-0000001", {
      title: "修复登录超时",
      claimFailures: 2,
      sawRunning: true,
    });
    const briefs = { [PARENT]: { premise: "大前提", conclusions: "方案结论", updatedAt: NOW } };
    const result = await claimTasks(
      createContext(),
      readyBoard([task], briefs),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(result.failed).toEqual([]);
    expect(result.claimed.map((claimed) => claimed.id)).toEqual(["T-0000001"]);
    expect(taskOf(result.board, "T-0000001")).toMatchObject({
      status: "running",
      assigneeSessionId: "sess_child_1",
      inheritedBrief: { premise: "大前提", conclusions: "方案结论" },
      sawRunning: false,
      claimFailures: 0,
      claimedAt: NOW,
    });
    expect(sessionCallInputs("renameSession")[0]).toMatchObject({
      sessionId: "sess_child_1",
      title: "T-0000001 修复登录超时",
    });
  });

  it("子会话建在主任务所在的项目下，带请求身份；入参不带权限模式，通过宿主的 schema", async () => {
    await claimTasks(
      createContext(),
      readyBoard([taskWith("T-0000001", { title: "修复登录超时" })], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(createInput(0)).toMatchObject({
      project: { kind: "app", projectId: "proj-1" },
      requestId: "task-board:claim:T-0000001:0:1",
    });
    // 宿主只允许给插件自己项目里的会话指定权限模式，带上就建不成（capabilityGateway）。
    expect("mode" in createInput(0)).toBe(false);
    expect(createInput(0).prompt).toContain("修复登录超时");
    expectHostAccepts(CREATE_SESSION_SCHEMA, sessionCallInputs("createSession"), "认领时建子会话");
  });

  it("主任务引用里带 sourceServerId 时原样带给宿主", async () => {
    const parent: ParentInfo = {
      ...parentReady(PARENT, "主任务标题"),
      sessionRef: {
        sessionId: PARENT,
        workspacePath: "/Users/me/project",
        project: { kind: "app", projectId: "proj-1", sourceServerId: "server-1" },
      },
    };
    await claimTasks(
      createContext(),
      boardWith([taskWith("T-0000001", {})], { parents: { [PARENT]: parent } }),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(createInput(0).project).toEqual({
      kind: "app",
      projectId: "proj-1",
      sourceServerId: "server-1",
    });
    expectHostAccepts(
      CREATE_SESSION_SCHEMA,
      sessionCallInputs("createSession"),
      "带来源服务器的子会话",
    );
  });

  it("调用前后看板与配置不变", async () => {
    const board = readyBoard([taskWith("T-0000001", {})], {});
    const before = structuredClone(board);
    const config = configWith({});
    await claimTasks(createContext(), board, config, NOW, null, commit);
    expect(board).toEqual(before);
    expect(config).toEqual(configWith({}));
  });
});
