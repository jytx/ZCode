// 对账的用例（track.mjs 的 trackBoard）：在途任务按子会话的状态推进，完善说明收回结果。
// 每个子会话的状态用 setSessionStatus 登记在 mock 里，最后一条回复放在 messagesBySession。
//
// 用例按主题拆在 track/ 子目录，这里只负责导入它们来注册用例。原因与 core.test.ts 相同：flows/ 根目录的文件数已到上限
// （README），而对账要覆盖的分支一个文件装不下 300 行。子目录里的文件名不带 .test.，vitest 只从 flows.test.ts 进入它们
// （否则同一条用例会跑两遍）；类型检查也经 flows.test.ts 的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。

import "./track/activeCases.js";
import "./track/refineCases.js";
