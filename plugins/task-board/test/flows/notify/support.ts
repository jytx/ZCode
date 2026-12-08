// 汇报用例共用的 mock 读取小工具与「四类待发内容各一条」的任务夹具。
//
// 放在 notify/ 子目录：test/flows/ 根目录的文件数已到上限（README），而这些小工具被多个用例文件用到。
// 文件名不带 .test.，vitest 只从 flows.test.ts 经 flows/notifyCases.ts 进入本文件（否则同一条用例会跑两遍）；
// 类型检查同样经那条导入链覆盖到本文件。
import { PARENT_SESSION_ID } from "../../helpers.js";
import type { Task } from "../../../core/types.mjs";
import { blockedTask, claimedTask, doneTask, failedTask, sentInputs } from "../support.js";

/** mock 收到的最后一条汇报正文，按行拆开。 */
export function sentLines(): string[] {
  return sentInputs().at(-1)?.prompt.split("\n") ?? [];
}

/** mock 收到的每条汇报正文。 */
export function sentPrompts(): string[] {
  return sentInputs().map((input) => input.prompt);
}

/** 四类待发内容各一条的任务。 */
export function fourTasks(): Task[] {
  return [
    claimedTask("T-0000004"),
    doneTask("T-0000001", PARENT_SESSION_ID),
    failedTask("T-0000002"),
    blockedTask("T-0000003"),
  ];
}
