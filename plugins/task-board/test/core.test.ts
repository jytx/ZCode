// core 的测试入口（设计文档 13.1 的 core.test.ts）。
//
// 用例按模块拆在 core/ 子目录，这里只负责导入它们来注册用例。原因：test/ 根目录的文件数已到上限（README），
// 而 core 要覆盖的六个模块一个文件装不下 300 行。子目录里的文件名不带 .test.，vitest 只从本文件进入它们
// （否则同一条用例会跑两遍）；类型检查也经本文件的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。
//
// 需要 IO 的用例（inbox、store）各自在文件里 resetState / cleanupState，每个用例一个临时数据目录。
// 需要值导入宿主契约的自检放在 test/helpers/mockContract.test.ts：登记进工程门禁的测试文件不能那样导入
// （根 vitest 配置里没有 #session-control/contract/ 的别名），本文件会被登记。

import "./core/applyCases.js";
import "./core/applyCancelCases.js";
import "./core/applyValidateCases.js";
import "./core/configCases.js";
import "./core/inboxCases.js";
import "./core/modelCases.js";
import "./core/normalizeCases.js";
import "./core/storeCases.js";
