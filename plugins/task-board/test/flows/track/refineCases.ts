// 对账 · 完善说明的用例：扩写会话跑完回填详细说明并归档、还在跑只记运行标记、超时与读不到时清掉 refine。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trackBoard } from "../../../extension/flows/track.mjs";
import {
  assistantTexts,
  cleanupState,
  createContext,
  makeBoard,
  resetState,
  sessionCallInputs,
  setSessionStatus,
  state,
} from "../../helpers.js";
import { CHILD, MINUTE, NOW, configWith } from "../support.js";
import { only, refining } from "./support.js";

describe("对账 · 完善说明", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("扩写会话跑完：最后一条回填为详细说明，来源标成完善说明，清掉 refine，并归档扩写会话", async () => {
    setSessionStatus(CHILD, "idle");
    state.messagesBySession[CHILD] = assistantTexts("扩写后的详细说明");
    const board = makeBoard([refining({})]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "todo",
      details: "扩写后的详细说明",
      detailsSource: "refined",
      refine: null,
    });
    expect(sessionCallInputs("setSessionArchived")).toContainEqual(
      expect.objectContaining({ sessionId: CHILD, archived: true }),
    );
    expect(result.events).toEqual({ done: [], failed: [], blocked: [], attention: [] });
  });

  it("扩写会话还在跑：记下见过它运行", async () => {
    setSessionStatus(CHILD, "running");
    const board = makeBoard([refining({ sawRunning: false })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board).refine).toEqual({
      sessionId: CHILD,
      startedAt: NOW - 30 * MINUTE,
      sawRunning: true,
    });
    expect(sessionCallInputs("setSessionArchived")).toEqual([]);
  });

  it("扩写会话空闲、没见过它运行、还没超时：不动", async () => {
    setSessionStatus(CHILD, "idle");
    const task = refining({ sawRunning: false, startedAt: NOW - 5 * MINUTE });
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
  });

  it("扩写会话空闲、从没见过它运行、已超时：清掉 refine，lastError 写「完善说明的会话没有启动」，任务仍是待认领", async () => {
    setSessionStatus(CHILD, "idle");
    const board = makeBoard([refining({ sawRunning: false, startedAt: NOW - 11 * MINUTE })]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "todo",
      refine: null,
      lastError: "完善说明的会话没有启动",
    });
  });

  it("扩写会话读不到：清掉 refine 并写明原因", async () => {
    const board = makeBoard([refining({})]);
    const result = await trackBoard(createContext(), board, configWith({}), NOW);
    expect(only(result.board)).toMatchObject({
      status: "todo",
      refine: null,
      lastError: "完善说明的会话已被删除或不再可访问",
    });
  });

  it("见过它运行但还没有回复：这一轮不动，也不归档", async () => {
    setSessionStatus(CHILD, "idle");
    const task = refining({});
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
    expect(sessionCallInputs("setSessionArchived")).toEqual([]);
  });

  it("扩写会话卡在等待处理：不动", async () => {
    setSessionStatus(CHILD, "needs_attention");
    const task = refining({});
    const result = await trackBoard(createContext(), makeBoard([task]), configWith({}), NOW);
    expect(only(result.board)).toEqual(task);
  });
});
