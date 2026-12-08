// apply.mjs 的用例（二）后半：取消合入的规则（设计文档 13.3），以及记录本身的判形。
//
// 为什么拆出来：先前对整个插件跑 oxfmt，长行被拆成多行，原 applyCases.ts 涨过 300 行门禁，
// 按主题拆成两个文件——发布与修改两种「记录里带任务内容」的用例留在 applyCases.ts，
// 这里放取消与判形：两者都看重「看板原样返回、拒绝原因写进 error」。
// 合入函数不抛错，拒绝用返回值表达；输入的校验函数见 applyValidateCases.ts。
import { describe, expect, it } from "vitest";
import { applyInboxRecord } from "../../core/apply.mjs";
import { defaultConfig } from "../../core/config.mjs";
import type { Board } from "../../core/types.mjs";
import {
  PARENT_SESSION_ID,
  cancelRecord,
  cancelRecordWithIds,
  makeBoard,
  makeTask,
  taskWith,
} from "../helpers/boardFixtures.js";

/** 合入时用的配置：默认配置，分类是默认的六个。 */
const CONFIG = defaultConfig();

/** 合入时用的「现在」。 */
const NOW = 500;

/** 合入一条记录，返回错误说明；被合入了就用例失败。 */
function errorOf(board: Board, record: unknown): string {
  const result = applyInboxRecord(board, record, CONFIG, NOW);
  if (result.error === null)
    throw new Error(`预期这条记录被拒绝，实际被合入：${JSON.stringify(record)}`);
  return result.error;
}

describe("apply · cancel", () => {
  it("只取消 todo 的任务；其余逐条列出原因，能取消的照常取消，入参不变", () => {
    const board = makeBoard([
      makeTask("T-0000001"),
      taskWith("T-0000002", { status: "running" }),
      taskWith("T-0000003", { status: "done" }),
      makeTask("T-0000004"),
    ]);
    const record = cancelRecord(PARENT_SESSION_ID, [
      "T-0000002",
      "T-0000001",
      "T-0000009",
      "T-0000003",
      "T-0000004",
    ]);
    const result = applyInboxRecord(board, record, CONFIG, NOW);
    const canceled = (id: string) =>
      taskWith(id, { status: "canceled", doneAt: NOW, updatedAt: NOW });
    expect(result).toEqual({
      board: makeBoard([
        canceled("T-0000001"),
        taskWith("T-0000002", { status: "running" }),
        taskWith("T-0000003", { status: "done" }),
        canceled("T-0000004"),
      ]),
      error:
        "未能取消：T-0000002（执行中，不能取消）；T-0000009（不存在）；T-0000003（已完成，不能取消）",
    });
    expect(board.tasks[0].status).toBe("todo");
  });

  it("全部可取消时 error 为 null；同一个 id 写两遍只算一次", () => {
    const record = cancelRecord(PARENT_SESSION_ID, ["T-0000001", "T-0000001"]);
    const result = applyInboxRecord(makeBoard([makeTask("T-0000001")]), record, CONFIG, NOW);
    expect(result).toEqual({
      board: makeBoard([
        taskWith("T-0000001", { status: "canceled", doneAt: NOW, updatedAt: NOW }),
      ]),
      error: null,
    });
  });

  it("全部取消不了时看板原样返回；taskIds 缺失、为空或含非字符串", () => {
    const board = makeBoard([makeTask("T-0000001")]);
    const result = applyInboxRecord(
      board,
      cancelRecord(PARENT_SESSION_ID, ["T-0000002"]),
      CONFIG,
      NOW,
    );
    expect(result).toEqual({ board, error: "未能取消：T-0000002（不存在）" });
    expect(errorOf(board, cancelRecordWithIds(undefined))).toBe(
      "取消记录的 taskIds 必须是非空数组，收到的是 undefined",
    );
    expect(errorOf(board, cancelRecordWithIds([]))).toBe(
      "取消记录的 taskIds 必须是非空数组，收到的是 数组（0 项）",
    );
    expect(errorOf(board, cancelRecordWithIds([42]))).toBe("未能取消：42（不是任务 id）");
  });
});

describe("apply · 记录本身的判形", () => {
  it("不是格式完整的记录：看板原样返回并说明原因", () => {
    const board = makeBoard([makeTask("T-0000001")]);
    const base = { v: 1, fromSessionId: PARENT_SESSION_ID, at: 1, payload: {} };
    const bad: readonly unknown[] = [
      null,
      "x",
      {},
      { ...base, v: 2, kind: "publish" },
      { ...base, kind: "delete" },
      { v: 1, kind: "update", at: 1, payload: {} },
      { ...base, kind: "cancel", payload: null },
      { ...base, kind: "cancel", at: -1 },
    ];
    for (const record of bad) {
      expect(applyInboxRecord(board, record, CONFIG, NOW), JSON.stringify(record)).toEqual({
        board,
        error: "不是一条格式完整的 inbox 记录（需要 v: 1、kind、fromSessionId、at 与 payload）",
      });
    }
  });
});
