// 汇报 · 触发方式的用例：silent 与 attention_only 档位发什么、claimReceipt 关闭后认领回执怎么处理。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notifyRound } from "../../../extension/flows/notify.mjs";
import {
  PARENT_SESSION_ID,
  cleanupState,
  createContext,
  resetState,
  sessionCallInputs,
} from "../../helpers.js";
import {
  FULL_COLON,
  NO_EVENTS,
  NOW,
  boardWithParent,
  claimedTask,
  configWith,
  doneTask,
  taskOf,
} from "../support.js";
import { fourTasks, sentLines, sentPrompts } from "./support.js";

describe("汇报 · 触发方式", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("silent：不自动发，也不打送达标记，看板原样返回", async () => {
    const board = boardWithParent(fourTasks(), {});
    const result = await notifyRound(
      createContext(),
      board,
      NO_EVENTS,
      configWith({ reportMode: "silent" }),
      NOW,
    );
    expect(sessionCallInputs("sendToSession")).toEqual([]);
    expect(result).toBe(board);
  });

  it("attention_only：只有认领与完成时不发，它们仍然算未送达", async () => {
    const board = boardWithParent(
      [claimedTask("T-0000004"), doneTask("T-0000001", PARENT_SESSION_ID)],
      {},
    );
    const result = await notifyRound(
      createContext(),
      board,
      NO_EVENTS,
      configWith({ reportMode: "attention_only" }),
      NOW,
    );
    expect(sessionCallInputs("sendToSession")).toEqual([]);
    expect(result).toBe(board);
  });

  it("attention_only：有失败或阻塞时发，消息里只有失败与阻塞", async () => {
    const result = await notifyRound(
      createContext(),
      boardWithParent(fourTasks(), {}),
      NO_EVENTS,
      configWith({ reportMode: "attention_only" }),
      NOW,
    );
    const lines = sentLines();
    expect(lines[0]).toBe("[任务看板] 进度同步 2 项");
    expect(lines).toContain(`失败 1${FULL_COLON}`);
    expect(lines).toContain(`阻塞 1${FULL_COLON}`);
    expect(lines.join("\n")).not.toContain("已认领");
    expect(lines.join("\n")).not.toContain("已完成");
    expect(taskOf(result, "T-0000002")).toMatchObject({ reportedAt: NOW });
    expect(taskOf(result, "T-0000003")).toMatchObject({ blockedNotified: true });
    expect(taskOf(result, "T-0000001").reportedAt).toBeNull();
    expect(taskOf(result, "T-0000004").receiptAt).toBeNull();
  });

  it("claimReceipt 关闭：不发认领回执，也不打回执标记；别的内容照发", async () => {
    const board = boardWithParent(
      [claimedTask("T-0000004"), doneTask("T-0000001", PARENT_SESSION_ID)],
      {},
    );
    const result = await notifyRound(
      createContext(),
      board,
      NO_EVENTS,
      configWith({ claimReceipt: false }),
      NOW,
    );
    expect(sentPrompts()[0]).not.toContain("已认领");
    expect(taskOf(result, "T-0000004").receiptAt).toBeNull();
    expect(taskOf(result, "T-0000001")).toMatchObject({ reportedAt: NOW });
  });

  it("claimReceipt 关闭、只有认领时什么都不发", async () => {
    const board = boardWithParent([claimedTask("T-0000004")], {});
    const result = await notifyRound(
      createContext(),
      board,
      NO_EVENTS,
      configWith({ claimReceipt: false }),
      NOW,
    );
    expect(sessionCallInputs("sendToSession")).toEqual([]);
    expect(result).toBe(board);
  });
});
