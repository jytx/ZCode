// 认领 · prompt 背景的用例：有 brief 用 brief，没有 brief 摘录主任务的回复，两者皆无时写明无可摘录。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimTasks } from "../../../extension/flows/claim.mjs";
import {
  assistantTexts,
  cleanupState,
  createContext,
  resetState,
  sessionCallInputs,
  state,
  taskWith,
} from "../../helpers.js";
import { NOW, PARENT, configWith, createInput, registerParent, taskOf } from "../support.js";
import { commit, readyBoard } from "./support.js";

describe("认领 · prompt 的背景", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("有 brief 时背景是 brief，不去读主任务的回复", async () => {
    registerParent(PARENT, "主任务标题");
    const briefs = {
      [PARENT]: { premise: "大前提的文字", conclusions: "方案结论的文字", updatedAt: NOW },
    };
    await claimTasks(
      createContext(),
      readyBoard([taskWith("T-0000001", {})], briefs),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(createInput(0).prompt).toContain("大前提的文字");
    expect(sessionCallInputs("readSession")).toEqual([]);
  });

  it("没有 brief 时背景取主任务最近的助手回复（注明是自动摘录），任务上不固化 brief", async () => {
    registerParent(PARENT, "主任务标题");
    state.messagesBySession[PARENT] = assistantTexts("较早的回复", "主任务的最后一条回复");
    const result = await claimTasks(
      createContext(),
      readyBoard([taskWith("T-0000001", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(createInput(0).prompt).toContain("自动摘录");
    expect(createInput(0).prompt).toContain("主任务的最后一条回复");
    expect(taskOf(result.board, "T-0000001").inheritedBrief).toBeNull();
  });

  it("没有 brief、主任务也读不到回复时照样认领，prompt 写明没有可摘录的回复", async () => {
    const result = await claimTasks(
      createContext(),
      readyBoard([taskWith("T-0000001", {})], {}),
      configWith({}),
      NOW,
      null,
      commit,
    );
    expect(createInput(0).prompt).toContain("主任务最近没有可摘录的回复");
    expect(result.claimed).toHaveLength(1);
  });
});
