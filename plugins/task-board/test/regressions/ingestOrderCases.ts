// 回归：合入 inbox 与落盘的顺序（评审发现 1，高）。
//
// 修复前：ingestInbox 先删 inbox 文件，再补全主任务信息；看板要到扫描那一步才写盘。
// 扩展进程在「文件已删、看板未写盘」之间退出，这批任务就永远丢了——文件没了，看板上也没有。
// 修复后：ingestInbox 只把处理过的文件名交回去，调用方在看板落盘之后才删文件。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeInboxRecord } from "../../core/inbox.mjs";
import { readBoard, writeBoard } from "../../core/store.mjs";
import { runScanRound } from "../../extension/scheduler/scan.mjs";
import type { Board } from "../../core/types.mjs";
import {
  PARENT_SESSION_ID,
  boardWith,
  cleanupState,
  createContext,
  publishRecord,
  readDataDir,
  resetState,
  state,
  taskInput,
  taskWith,
} from "../helpers.js";
import { NOW, configWith } from "../flows/support.js";

/** 一条待认领的任务与它的主任务。 */
function boardWithTask(): Board {
  return boardWith([taskWith("T-0000001", {})], {
    parents: {
      [PARENT_SESSION_ID]: {
        title: "主任务标题",
        sessionRef: null,
        missing: false,
        unreachable: false,
        updatedAt: NOW,
      },
    },
  });
}

/** 往 inbox 写一条发布记录。 */
async function writePublishRecord(): Promise<void> {
  await writeInboxRecord(
    state.dataPath,
    publishRecord(PARENT_SESSION_ID, [taskInput("T-0000001", {})], null),
  );
}

/** 一轮扫描的上下文：落盘由用例决定（成功、失败都试）。 */
function scanContext(board: Board, commit: (next: Board) => Promise<void>) {
  return {
    ctx: createContext(),
    board,
    config: configWith({}),
    now: NOW,
    recordError: () => {},
    commit,
  };
}

describe("回归 · 合入 inbox 与落盘的顺序", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("看板落盘失败时 inbox 文件留着：任务没有丢，下一轮还能读到", async () => {
    await writePublishRecord();
    // 落盘失败（磁盘满、权限被占）：扩展进程在这一步之后退出，任务必须还在。
    await runScanRound(
      scanContext(boardWithTask(), async () => {
        throw new Error("写盘失败");
      }),
    );
    expect(await readDataDir("inbox")).toHaveLength(1);
    expect((await readBoard(state.dataPath)).tasks).toEqual([]);
  });

  it("看板落盘成功后才删 inbox 文件：看板上已经有任务，目录也空了", async () => {
    await writePublishRecord();
    await runScanRound(
      scanContext(boardWithTask(), async (next) => {
        await writeBoard(state.dataPath, next);
      }),
    );
    const disk = await readBoard(state.dataPath);
    expect(disk.tasks.map((task) => task.id)).toEqual(["T-0000001"]);
    expect(await readDataDir("inbox")).toEqual([]);
  });
});
