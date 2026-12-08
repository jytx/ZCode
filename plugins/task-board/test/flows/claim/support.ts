// 认领用例共用的看板夹具、落盘替身与 mock 读取小工具。
//
// 放在 claim/ 子目录：test/flows/ 根目录的文件数已到上限（README），而这些夹具被多个用例文件用到。
// 文件名不带 .test.，vitest 只从 flows.test.ts 经 flows/claimCases.ts 进入本文件（否则同一条用例会跑两遍）；
// 类型检查同样经那条导入链覆盖到本文件。
import { boardWith, sessionCallInputs, state, taskWith } from "../../helpers.js";
import type { Board, Task } from "../../../core/types.mjs";
import { FULL_COLON, MINUTE, NOW, PARENT, createInput, parentReady } from "../support.js";

/** 一个主任务信息齐全的看板：briefs 由用例给。 */
export function readyBoard(tasks: readonly Task[], briefs: Board["briefs"]): Board {
  return boardWith(tasks, { parents: { [PARENT]: parentReady(PARENT, "主任务标题") }, briefs });
}

/** 一条在途任务：已认领，执行者是给定的会话。 */
export function busy(id: string, sessionId: string, status: "running" | "blocked"): Task {
  return taskWith(id, { status, assigneeSessionId: sessionId, claimedAt: NOW - MINUTE });
}

/** 落盘回调的替身：用例只关心看板的最终状态，落盘本身由扫描那一层测。 */
export const commit = async (): Promise<void> => {};

/** 除读会话之外的宿主调用序列，用来核对「建会话 → 改名」是不是一个做完再做下一个。 */
export function writeCallSequence(): string[] {
  return state.sessionCalls.filter((call) => call.name !== "readSession").map((call) => call.name);
}

/** 每条任务 prompt 里「标题」那一行，用来核对认领的先后。 */
export function claimedTitles(): (string | undefined)[] {
  return sessionCallInputs("createSession").map((_input, index) =>
    createInput(index)
      .prompt.split("\n")
      .find((line) => line.startsWith(`标题${FULL_COLON}`)),
  );
}
