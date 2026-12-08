// 测试辅助的自检：mock 的回执、摘要与入参的形状，交给宿主真实的 schema 校验。
//
// 为什么拆成两个文件：先前对整个插件跑 oxfmt，长行被拆成多行，本文件涨过 300 行门禁。
// 「mock 的行为」的用例拆去 mockContractCases.ts——那个文件不带 .test. 后缀，vitest 不会单独收集它，
// 只从本文件进入（否则同一条用例会跑两遍）；工程门禁（仓库根 vitest 配置）的 include 是登记表，
// 只登记本文件，那个文件经本文件的导入被带上。本文件留 fixtures 用例与文件末尾的编译期断言。
//
// 为什么需要：后面所有阶段都用 helpers 的 mock。mock 的形状若与宿主不一致，那些测试测的只是插件与一份错误的假宿主的配合。
// 返回值的类型（helpers/hostShapes.ts）直接取宿主导出的类型，能挡住字段名与类型的漂移；但 schema 里的约束类型表达不了
// （created 必须带 session、admission 与 delivery 不能自相矛盾、identifier 不能带首尾空白），所以运行时再跑一遍 schema。
// 入参类型是照宿主 schema 手写的，文件末尾用编译期断言核对它与宿主 ctx 上的形状互相可赋。
//
// 契约用相对路径导入，不用 "#session-control/contract/…" 子路径：后者只有本插件的 vitest 配置配了别名，
// 仓库根的工程门禁配置没有那个别名，用相对路径才能把本文件登记进 scripts/engineering-test-files.json，
// 让 pnpm test:engineering 与 verify:pre-push 也跑到它（设计文档 13.8）。
import { describe, it } from "vitest";
import { z } from "zod";
import * as appContract from "../../../../packages/session-control/src/contract/app.js";
import * as commonContract from "../../../../packages/session-control/src/contract/common.js";
import * as resultsContract from "../../../../packages/session-control/src/contract/results.js";
import {
  appSessionRef,
  appliedResult,
  createdResult,
  rejectedCreateResult,
  rejectedSendResult,
  sentResult,
  summaryView,
} from "../helpers.js";
import type {
  CreateSessionInput,
  OpenSessionInput,
  ReadSessionInput,
  RenameSessionInput,
  SendToSessionInput,
  SessionStatus,
  SetSessionArchivedInput,
} from "../helpers.js";
// mock 的行为用例在 mockContractCases.ts：这条导入即注册那些用例；REF 与 passes 两边共用，从那里取。
import { REF, passes } from "./mockContractCases.js";

describe("测试辅助 · fixtures 造的数据通过宿主 schema", () => {
  it("会话引用、摘要视图与各种回执", () => {
    passes(commonContract.appSessionRefSchema, REF);
    passes(commonContract.appSessionRefSchema, appSessionRef("sess_child_1", null));
    const statuses = [
      "unknown",
      "idle",
      "running",
      "needs_attention",
    ] as const satisfies readonly SessionStatus[];
    for (const status of statuses) {
      const view = summaryView(REF, status, "标题");
      passes(resultsContract.sessionSummarySchema, view.summary);
      passes(resultsContract.readSessionResultSchema, view);
    }
    passes(resultsContract.createSessionResultSchema, createdResult(REF));
    passes(resultsContract.createSessionResultSchema, rejectedCreateResult("项目不可用"));
    passes(resultsContract.sendToSessionResultSchema, sentResult(REF, "start_now"));
    passes(resultsContract.sendToSessionResultSchema, sentResult(REF, "queued"));
    passes(resultsContract.sendToSessionResultSchema, rejectedSendResult(REF, "目标不可写"));
    passes(commonContract.mutationResultSchema, appliedResult("req-1"));
  });
});

// ---------------------------------------------------------------------------
// 编译期断言：helpers 手写的入参类型与宿主 ctx 上的入参形状一致。
// ctx 上的形状 = 端口 schema 的输入，其中带请求身份的动作 requestId 可选（扩展进程会补），createSession 的 project 也可选。
//
// 必须同时比较「互相可赋」与「键集合相同」：TS 的结构兼容对可选字段是宽松的——少一个可选字段、多一个可选字段
// 都照样可赋，只比较可赋性的话把 limit 改名成 pageSize 也发现不了（实测）。MustBeTrue 让不一致直接变成编译错误；
// 只写成 `type X = …` 的话不一致时不过是 X = false，照样编译通过。
// ---------------------------------------------------------------------------

type Extends<A, B> = A extends B ? true : false;
type BothWays<A, B> =
  Extends<A, B> extends true ? (Extends<B, A> extends true ? true : false) : false;
type SameKeys<A, B> = BothWays<keyof A, keyof B>;
type SameShape<A, B> = BothWays<A, B> extends true ? SameKeys<A, B> : false;
type MustBeTrue<T extends true> = T;
type PortInput<S extends z.ZodType> = z.input<S>;
type WithOptionalRequest<S extends z.ZodType> = Omit<PortInput<S>, "requestId"> & {
  requestId?: string;
};
type HostCreateInput = Omit<
  PortInput<typeof appContract.appCreateSessionInputSchema>,
  "requestId" | "project"
> & {
  requestId?: string;
  project?: { kind: "app"; projectId: string; sourceServerId?: string };
};

export type CreateSessionInputMatchesHost = MustBeTrue<
  SameShape<CreateSessionInput, HostCreateInput>
>;
export type SendToSessionInputMatchesHost = MustBeTrue<
  SameShape<SendToSessionInput, WithOptionalRequest<typeof appContract.appSendToSessionInputSchema>>
>;
export type ReadSessionInputMatchesHost = MustBeTrue<
  SameShape<ReadSessionInput, PortInput<typeof appContract.appReadSessionInputSchema>>
>;
export type RenameSessionInputMatchesHost = MustBeTrue<
  SameShape<RenameSessionInput, WithOptionalRequest<typeof appContract.appRenameSessionInputSchema>>
>;
export type SetSessionArchivedInputMatchesHost = MustBeTrue<
  SameShape<
    SetSessionArchivedInput,
    WithOptionalRequest<typeof appContract.appSetSessionArchivedInputSchema>
  >
>;
export type OpenSessionInputMatchesHost = MustBeTrue<
  SameShape<OpenSessionInput, PortInput<typeof appContract.appOpenSessionInputSchema>>
>;
