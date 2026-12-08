// sessionApi 的测试入口（设计文档 13.1 的 sessionApi.test.ts）。
//
// 用例按被测函数拆在 sessionApi/ 子目录，这里只负责导入它们来注册用例。原因与 core.test.ts 相同：test/ 根目录的
// 文件数已到上限（README），要覆盖的六组行为一个文件装不下 300 行。子目录里的文件名不带 .test.，vitest 只从本文件
// 进入它们（否则同一条用例会跑两遍）；类型检查也经本文件的导入覆盖到它们（scripts/smoke-test.sh 只把 test/*.ts 交给 tsc）。
//
// 每个用例结束时，sessionApi/caseUtils.ts 都会把 mock 在本用例里收到的全部入参交给宿主真实的入参 schema 校验
// （设计文档 13.8）：发出去的入参形状写错，哪一个用例都不会通过。
//
// 本文件登记在 scripts/engineering-test-files.json 里（与 core.test.ts 相同）：校验要值导入宿主契约，
// caseUtils.ts 里用相对路径指到契约源码——子路径导入 "#session-control/contract/app" 只有本插件的
// vitest.config.ts 配了别名，仓库根的工程门禁配置没有，用它会让整个工程门禁失败（2026-11-27 实测）。
import type { HostContext } from "../extension/sessionApi.mjs";
import type { MockHostContext } from "./helpers.js";
import "./sessionApi/createCases.js";
import "./sessionApi/messagesCases.js";
import "./sessionApi/mutationCases.js";
import "./sessionApi/sendCases.js";
import "./sessionApi/snapshotCases.js";

// ---------------------------------------------------------------------------
// 编译期断言：sessionApi.mjs 用 JSDoc 声明的 HostContext，与 test/helpers/hostShapes.ts 里照宿主源码写的 TS 版
// 是同一个形状。TS 版是 mock 的类型，运行时的每个用例都经过它；两份形状若对不上，测出来的只是插件与一份假宿主的配合。
//
// 必须分开断言两件事，只写 `type X = …` 的话不一致时不过是 X = false，照样编译通过，所以用 MustBeTrue。
// ---------------------------------------------------------------------------

type Extends<A, B> = A extends B ? true : false;
type BothWays<A, B> =
  Extends<A, B> extends true ? (Extends<B, A> extends true ? true : false) : false;
type MustBeTrue<T extends true> = T;

/** mock 上下文能满足 HostContext：JSDoc 里某个成员的形状与宿主对不上（或多声明了成员），这里编译不过。 */
export type MockContextSatisfiesHostContext = MustBeTrue<
  MockHostContext extends HostContext ? true : false
>;

/** 两边的顶层成员集合相同：JSDoc 里少声明一个本扩展用到的成员，这里编译不过。 */
export type HostContextDeclaresSameMembers = MustBeTrue<
  BothWays<keyof HostContext, keyof MockHostContext>
>;
