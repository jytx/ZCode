// readRecentAssistantTexts 的用例：怎样从只能向后翻的 messages 视图里取到真正的「最近几条助手回复」。
//
// 两条主线：读全了就取末尾几条（单页、多页、条数不够）；没读全就返回空数组并记 warn（中途抛错、回执形状不对、
// 翻满上限）。没读全时不能给「读到的一半」：半截数据的末尾几条不是真正的最近回复。

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecentAssistantTexts } from "../../extension/sessionApi.mjs";
import {
  appSessionRef,
  assistantTexts,
  createContext,
  hostError,
  logArgs,
  resetState,
  sessionCallInputs,
  state,
} from "../helpers.js";
import type {
  AppSessionRef,
  HostMessage,
  MockHostContext,
  ReadSessionInput,
  ReadSessionResult,
} from "../helpers.js";
import { message, mixedMessages, recordCall, teardownAndCheckHostInputs } from "./caseUtils.js";

/** 被读的会话。 */
const SESSION_ID = "sess_child_1";

/** 每页的条数，也是协议上限（common.ts 的 paginationShape）。 */
const PAGE_LIMIT = 200;

/** 翻页上限（extension/sessionApi.mjs 的 MAX_MESSAGE_PAGES）。 */
const MAX_PAGES = 50;

/**
 * 登记一个会话的消息（按时间先后）。
 * @param messages 消息列表
 */
function seedMessages(messages: readonly HostMessage[]): void {
  state.messagesBySession[SESSION_ID] = [...messages];
}

/** 只读 messages 视图首页的入参。 */
function firstPageInput(): Record<string, unknown> {
  return { sessionId: SESSION_ID, view: "messages", limit: PAGE_LIMIT };
}

/** warn 日志的条数：没读全时记且只记一条，读全了不记。 */
function warnCount(): number {
  return logArgs("warn").length;
}

/**
 * 让 mock 的 readSession 的下一次调用返回给定的一页，并照 mock 的做法记下入参。
 * mock 默认给出的页永远是合规的；「某一页的回执坏了」只能在这里造。
 * @param ctx mock 上下文
 * @param page 这一次调用返回的值（可以是不合规的）
 */
function answerReadOnceWith(ctx: MockHostContext, page: unknown): void {
  ctx.sessions.readSession.mockImplementationOnce(
    async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
      recordCall("readSession", input);
      return page as ReadSessionResult<AppSessionRef>;
    },
  );
}

/**
 * 让 mock 的 readSession 的下一次调用抛出给定的错误，并照 mock 的做法记下入参。
 * @param ctx mock 上下文
 * @param error 这一次调用抛出的错误
 */
function failReadOnce(ctx: MockHostContext, error: Error): void {
  ctx.sessions.readSession.mockImplementationOnce(
    async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
      recordCall("readSession", input);
      throw error;
    },
  );
}

/**
 * mixedMessages 里连续若干条助手回复的正文：从「消息 start」起，每条加 3（助手回复每 3 条一条）。
 * @param start 第一条的序号
 * @param count 条数
 * @returns 正文列表，按时间先后
 */
function assistantTextsFrom(start: number, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `消息 ${start + 3 * index}`);
}

describe("sessionApi · readRecentAssistantTexts · 读全了", () => {
  beforeEach(resetState);
  afterEach(teardownAndCheckHostInputs);

  it("单页：只留助手回复、去掉空正文，按时间先后取末尾几条，正文原样返回", async () => {
    seedMessages([
      message("m1", "user", "修复登录"),
      message("m2", "assistant", "先看代码"),
      message("m3", "system", "系统提示"),
      message("m4", "assistant", ""),
      message("m5", "assistant", "  \n "),
      message("m6", "tool", "{}"),
      message("m7", "assistant", "改好了"),
      message("m8", "user", "谢谢"),
      message("m9", "assistant", " ### 执行结果\n已修复 "),
    ]);
    expect(await readRecentAssistantTexts(createContext(), SESSION_ID, 2)).toEqual([
      "改好了",
      " ### 执行结果\n已修复 ",
    ]);
    // 要的条数多于非空助手回复的条数：空串与纯空白都不算回复，所以只有 3 条，而不是 5 条。
    expect(await readRecentAssistantTexts(createContext(), SESSION_ID, 5)).toEqual([
      "先看代码",
      "改好了",
      " ### 执行结果\n已修复 ",
    ]);
    // 每次都只读首页：不带 cursor，limit 用协议上限。
    expect(sessionCallInputs("readSession")).toEqual([firstPageInput(), firstPageInput()]);
    expect(warnCount()).toBe(0);
  });

  it("助手回复不够要的条数时全部给出；一条都没有时返回空数组，这不算读失败", async () => {
    const ctx = createContext();
    seedMessages([message("m1", "assistant", "唯一一条"), message("m2", "user", "嗯")]);
    expect(await readRecentAssistantTexts(ctx, SESSION_ID, 3)).toEqual(["唯一一条"]);
    seedMessages([message("m1", "user", "只有用户消息")]);
    expect(await readRecentAssistantTexts(ctx, SESSION_ID, 3)).toEqual([]);
    expect(warnCount()).toBe(0);
  });

  it("坏掉的单条消息只跳过它自己，不影响同一页里其余的助手回复", async () => {
    const broken: readonly unknown[] = [
      null,
      "不是对象",
      { id: "m3", text: "没有 role" },
      { id: "m4", role: "assistant" },
      { id: "m5", role: "assistant", text: 42 },
      { id: "m6", role: "assistant", text: null },
    ];
    state.messagesBySession[SESSION_ID] = [
      message("m1", "assistant", "第一条"),
      message("m2", "assistant", "第二条"),
      ...broken,
      message("m7", "assistant", "最后一条"),
    ] as HostMessage[];
    expect(await readRecentAssistantTexts(createContext(), SESSION_ID, 5)).toEqual([
      "第一条",
      "第二条",
      "最后一条",
    ]);
    expect(warnCount()).toBe(0);
  });

  it("多页：翻到最后一页，取的是整段对话里真正的最后几条；游标依次取自上一页的 nextCursor", async () => {
    // 450 条消息：200 + 200 + 50，共三页；每 3 条里第 1 条是助手回复，最后三条助手回复是序号 441、444、447。
    seedMessages(mixedMessages(450));
    expect(await readRecentAssistantTexts(createContext(), SESSION_ID, 3)).toEqual([
      "消息 441",
      "消息 444",
      "消息 447",
    ]);
    expect(sessionCallInputs("readSession")).toEqual([
      firstPageInput(),
      { ...firstPageInput(), cursor: "200" },
      { ...firstPageInput(), cursor: "400" },
    ]);
    expect(warnCount()).toBe(0);
  });

  it("多页：要的条数跨了页边界时，两页拼起来再取末尾几条，顺序不变", async () => {
    // 300 条消息分两页，共 100 条助手回复（消息 0、3、…、297）。最近 40 条从「消息 180」起：
    // 后 33 条在第二页，前 7 条在第一页的末尾。
    seedMessages(mixedMessages(300));
    expect(await readRecentAssistantTexts(createContext(), SESSION_ID, 40)).toEqual(
      assistantTextsFrom(180, 40),
    );
  });
});

describe("sessionApi · readRecentAssistantTexts · 没读全", () => {
  beforeEach(resetState);
  afterEach(teardownAndCheckHostInputs);

  it("条数不是正整数时不调宿主，返回空数组（0 不能被当成「全部」）", async () => {
    const ctx = createContext();
    seedMessages(assistantTexts("一", "二"));
    for (const count of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await readRecentAssistantTexts(ctx, SESSION_ID, count)).toEqual([]);
    }
    expect(sessionCallInputs("readSession")).toEqual([]);
  });

  it("翻到一半宿主抛错：返回 null（没读全）而不是读到的一半，并记一条 warn", async () => {
    // 第一页是合规的（含 67 条助手回复），第二页抛错。
    // 若实现给了「读到的一半」，会得到第一页末尾的两条；正确的结果是 null（这一轮没读到）。
    seedMessages(mixedMessages(450));
    const ctx = createContext();
    answerReadOnceWith(ctx, {
      view: "messages",
      session: appSessionRef(SESSION_ID, null),
      messages: mixedMessages(PAGE_LIMIT),
      nextCursor: "200",
    });
    failReadOnce(ctx, hostError("unavailable", "session not found"));
    expect(await readRecentAssistantTexts(ctx, SESSION_ID, 2)).toBeNull();
    expect(sessionCallInputs("readSession")).toEqual([
      firstPageInput(),
      { ...firstPageInput(), cursor: "200" },
    ]);
    expect(warnCount()).toBe(1);
    expect(logArgs("warn")[0]?.[0]).toContain("没读全");
  });

  it("某一页的回执形状不对：返回 null 并记一条 warn", async () => {
    const badPages: readonly unknown[] = [
      null,
      { view: "summary", summary: {} },
      { view: "messages", messages: "不是数组" },
      { view: "messages", messages: assistantTexts("一", "二"), nextCursor: "" },
      { view: "messages", messages: assistantTexts("一", "二"), nextCursor: 200 },
    ];
    for (const page of badPages) {
      // 每轮一个新的状态：会话调用与日志都从零开始，warn 的条数才能单独数。
      await resetState();
      const ctx = createContext();
      answerReadOnceWith(ctx, page);
      expect(await readRecentAssistantTexts(ctx, SESSION_ID, 2), JSON.stringify(page)).toBeNull();
      expect(warnCount(), JSON.stringify(page)).toBe(1);
    }
  });

  it("翻满上限仍没到最后一页：返回 null 并记 warn，不把中间的几条当成最近的", async () => {
    // 上限是 50 页 × 200 条；一万零一条消息翻满上限后还剩一条没读。
    seedMessages(
      Array.from({ length: MAX_PAGES * PAGE_LIMIT + 1 }, (_, index) =>
        message(`m${index}`, "assistant", `消息 ${index}`),
      ),
    );
    expect(await readRecentAssistantTexts(createContext(), SESSION_ID, 2)).toBeNull();
    expect(sessionCallInputs("readSession")).toHaveLength(MAX_PAGES);
    expect(warnCount()).toBe(1);
  });
});
