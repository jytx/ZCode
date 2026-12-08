// 对账用例共用的看板读取小工具与「正在完善说明」的任务夹具。
//
// 放在 track/ 子目录：test/flows/ 根目录的文件数已到上限（README），而这些小工具被多个用例文件用到。
// 文件名不带 .test.，vitest 只从 flows.test.ts 经 flows/trackCases.ts 进入本文件（否则同一条用例会跑两遍）；
// 类型检查同样经那条导入链覆盖到本文件。
import { expect } from "vitest";
import { taskWith } from "../../helpers.js";
import type { Board, RefineJob, Task } from "../../../core/types.mjs";
import { CHILD, MINUTE, NOW } from "../support.js";

/** 子任务最后一条回复的常见写法：两个小节各一段。 */
export const FINAL_REPLY =
  "先说了几句\n### 执行结果\n已补令牌刷新一节\n### 文档更新\n- docs/auth.md：补充一节";

/** 取看板上的那条任务（多数用例的看板里只有一条）。 */
export function only(board: Board): Task {
  const [task, ...others] = board.tasks;
  expect(others).toEqual([]);
  if (task === undefined) throw new Error("看板上没有任务");
  return task;
}

/** 造一条正在完善说明的任务，任务本身待认领。 */
export function refining(patch: Partial<RefineJob>): Task {
  return taskWith("T-0000001", {
    refine: { sessionId: CHILD, startedAt: NOW - 30 * MINUTE, sawRunning: true, ...patch },
  });
}
