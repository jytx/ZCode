// sessionApi 用例的公共辅助：宿主 schema 校验、造消息、改写 mock 时的调用记录。
//
// 为什么要有「用例之后统一校验入参」：设计文档 13.8 要求把 mock 收到的入参交给宿主真实的 schema 校验，防止入参形状写错。
// 逐个用例里各写一遍，漏掉一个也不会有人发现；放在 afterEach 里统一做，新增用例自动被覆盖，漏写不了。
// 校验用的 schema 直接取宿主契约（#session-control/contract/app），不是手写的第二份。
// 这里用相对路径指到契约源码：子路径导入只有本插件的 vitest.config.ts 配了别名，仓库根的工程门禁配置没有；
// 用相对路径，本文件在两种配置下都能跑，也就能登记进 scripts/engineering-test-files.json。

import type { z } from "zod";
import { expect } from "vitest";
import {
  appCreateSessionInputSchema,
  appOpenSessionInputSchema,
  appReadSessionInputSchema,
  appRenameSessionInputSchema,
  appSendToSessionInputSchema,
  appSetSessionArchivedInputSchema,
} from "../../../../packages/session-control/src/contract/app.js";
import { cleanupState, state } from "../helpers.js";
import type { HostMessage, HostMessageRole, SessionMethodName } from "../helpers.js";

/** 会话能力名 → 宿主端口里对应的入参 schema。六个方法都要列全：少一个这里编译不过。 */
const INPUT_SCHEMAS: Readonly<Record<SessionMethodName, z.ZodType>> = {
  readSession: appReadSessionInputSchema,
  createSession: appCreateSessionInputSchema,
  sendToSession: appSendToSessionInputSchema,
  renameSession: appRenameSessionInputSchema,
  setSessionArchived: appSetSessionArchivedInputSchema,
  openSession: appOpenSessionInputSchema,
};

/**
 * 本用例里 mock 收到的每一次会话能力入参，都必须通过宿主真实的入参 schema。
 * 任何一个不通过都让用例失败，报错里带上方法名与入参。
 */
export function expectHostInputsPassHostSchema(): void {
  for (const call of state.sessionCalls) {
    const parsed = INPUT_SCHEMAS[call.name].safeParse(call.input);
    const detail = `${call.name} 的入参没有通过宿主 schema：${JSON.stringify(call.input)}`;
    expect(parsed.success, detail).toBe(true);
  }
}

/**
 * 每个用例之后的收尾：清掉临时数据目录，再校验本用例里 mock 收到的全部入参。
 * 先清理再校验：校验失败时目录也已经清掉，不会留在系统临时目录里。
 * @returns Promise
 */
export async function teardownAndCheckHostInputs(): Promise<void> {
  await cleanupState();
  expectHostInputsPassHostSchema();
}

/**
 * 造一条会话消息（正文投影 v1 只有 id、role、text，common.ts 的 messageSchema）。
 * @param id 消息 id
 * @param role 角色
 * @param text 正文
 * @returns 消息
 */
export function message(id: string, role: HostMessageRole, text: string): HostMessage {
  return { id, role, text };
}

/**
 * 造若干条连续编号的消息，每 3 条里第 1 条是助手回复，其余是用户消息。
 * 每条的正文都是「消息 <序号>」，所以某条是不是助手回复、正文是什么，都能直接从序号算出来，不依赖被测代码。
 * @param total 消息总条数
 * @returns 消息列表（按时间先后）
 */
export function mixedMessages(total: number): HostMessage[] {
  return Array.from({ length: total }, (_, index): HostMessage => {
    const role: HostMessageRole = index % 3 === 0 ? "assistant" : "user";
    return message(`m${index}`, role, `消息 ${index}`);
  });
}

/**
 * 把一次调用记进 mock 的调用记录。直接改写 vi.fn 的实现（mockImplementationOnce 等）会绕过 mock 自己的记录，
 * 那样 afterEach 的入参校验就看不到这次调用了；改写实现的用例在新的实现里调它，记录才完整。
 * @param name 方法名
 * @param input 收到的入参
 */
export function recordCall(name: SessionMethodName, input: unknown): void {
  state.sessionCalls.push({ name, input });
}
