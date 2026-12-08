// MCP server 的测试入口（设计文档 13.1 的 server.test.ts）。
//
// 用例按职责拆在 server/ 子目录，这里只负责导入它们来注册用例，原因与 core.test.ts 相同：test/ 根目录的文件数有上限，
// 而协议骨架、发布、查询、变更四组用例一个文件装不下 300 行。子目录里的文件名不带 .test.，vitest 只从本文件进入它们
// （否则同一条用例会跑两遍）；类型检查也经本文件的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。
//
// 每个用例都真实启动一个 server/index.mjs 进程（一个用例一个进程），经 stdin / stdout 跑 JSON-RPC（设计文档 13.8）；
// 不 mock 任何东西。各用例文件自己的 afterEach 先关进程、再清临时数据目录——顺序不能反：进程还在时清目录，
// 它可能又把 inbox 目录建出来。

import "./server/boardCases.js";
import "./server/changeCases.js";
import "./server/publishCases.js";
import "./server/rpcCases.js";
