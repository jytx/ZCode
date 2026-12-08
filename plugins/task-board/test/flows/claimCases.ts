// 认领的用例（claim.mjs 的 claimTasks）：认领中断的恢复、并发名额、串行认领、成功与失败的落点、立即认领。
// mock 的 createSession 默认每调一次建一个新会话（sess_child_1、sess_child_2……）。
//
// 用例按主题拆在 claim/ 子目录，这里只负责导入它们来注册用例。原因与 core.test.ts 相同：flows/ 根目录的文件数已到上限
// （README），而认领要覆盖的分支一个文件装不下 300 行。子目录里的文件名不带 .test.，vitest 只从 flows.test.ts 进入它们
// （否则同一条用例会跑两遍）；类型检查也经 flows.test.ts 的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。

import "./claim/quotaCases.js";
import "./claim/successCases.js";
import "./claim/promptCases.js";
import "./claim/failureCases.js";
import "./claim/parentInfoCases.js";
import "./claim/immediateCases.js";
