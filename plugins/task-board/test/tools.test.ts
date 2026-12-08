// 视图工具的测试入口（设计文档 13.1 的 tools.test.ts）。
//
// 用例按「读与改看板」「触发流程」拆在 tools/ 子目录，这里只负责导入它们来注册用例。
// 原因与 core.test.ts 相同：test/ 根目录的文件数已到上限（README），而十五条工具要覆盖的分支
// 一个文件装不下 300 行。子目录里的文件名不带 .test.，vitest 只从本文件进入它们（否则同一条用例会跑两遍）；
// 类型检查也经本文件的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。

import "./tools/boardCases.js";
import "./tools/actionCases.js";
