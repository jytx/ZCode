// 业务流程（flows）的测试入口（设计文档 13.1 的 flows.test.ts）。
//
// 用例按模块拆在 flows/ 子目录，这里只负责导入它们来注册用例。原因与 core.test.ts 相同：test/ 根目录的文件数已到上限
// （README），而六个流程要覆盖的分支一个文件装不下 300 行。子目录里的文件名不带 .test.,vitest 只从本文件进入它们
// （否则同一条用例会跑两遍）；类型检查也经本文件的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。
//
// 用例经 flows/support.ts 值导入宿主契约：mock 收到的 createSession / sendToSession 入参
// 要交给宿主真实的 schema 校验（设计文档 13.8）。那里用相对路径指到契约源码，在本插件的 vitest 配置与
// 仓库根的工程门禁配置下都能解析，本文件因此可以登记进 scripts/engineering-test-files.json。

import "./flows/templatesCases.js";
import "./flows/reportCases.js";
import "./flows/ingestCases.js";
import "./flows/trackCases.js";
import "./flows/claimCases.js";
import "./flows/notifyCases.js";
import "./flows/refineCases.js";
