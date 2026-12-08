// readSessionSnapshot 的用例：宿主 summary 视图的回执怎样变成会话快照，什么情况下判为读不到。
//
// 三组：正常状态原样读出；不认识的状态归为 unknown；宿主说目标不在了（forbidden）时返回 null，
// 回执形状判形不过时抛出去（形状不合不是「会话不在了」的结论，这一轮不能据此推进任务）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionSnapshot } from "../../extension/sessionApi.mjs";
import {
  DEFAULT_PROJECT,
  DEFAULT_WORKSPACE_PATH,
  appSessionRef,
  createContext,
  hostError,
  resetState,
  sessionCallInputs,
  state,
  summaryView,
} from "../helpers.js";
import type { SessionStatus, SummaryView } from "../helpers.js";
import { teardownAndCheckHostInputs } from "./caseUtils.js";

/** 被读的会话。 */
const SESSION_ID = "sess_child_1";

/** 它的会话引用：带项目归属。 */
const REF = appSessionRef(SESSION_ID, DEFAULT_PROJECT);

/**
 * 往 mock 里登记一份 summary 视图的返回值；可以是坏数据，用来模拟宿主回了不合规的东西。
 * @param raw 返回值
 */
function setRawSummary(raw: unknown): void {
  state.sessionStates[SESSION_ID] = raw as SummaryView;
}

describe("sessionApi · readSessionSnapshot", () => {
  beforeEach(resetState);
  afterEach(teardownAndCheckHostInputs);

  it("宿主给的状态原样读出，并带回标题与含项目归属的会话引用", async () => {
    const ctx = createContext();
    const statuses = [
      "idle",
      "running",
      "needs_attention",
    ] as const satisfies readonly SessionStatus[];
    for (const status of statuses) {
      state.sessionStates[SESSION_ID] = summaryView(REF, status, "T-3 修复登录");
      expect(await readSessionSnapshot(ctx, SESSION_ID)).toEqual({
        status,
        title: "T-3 修复登录",
        sessionRef: {
          sessionId: SESSION_ID,
          workspacePath: DEFAULT_WORKSPACE_PATH,
          project: DEFAULT_PROJECT,
        },
      });
    }
    // 只按会话 id 读摘要：不传完整引用，也不带分页参数。
    expect(sessionCallInputs("readSession")).toEqual(
      statuses.map(() => ({ sessionId: SESSION_ID, view: "summary" })),
    );
  });

  it("状态不认识时归为 unknown：宿主自己给的 unknown、不在约定里的值、非字符串", async () => {
    const ctx = createContext();
    for (const status of ["unknown", "paused", 42, null] as const) {
      setRawSummary({
        view: "summary",
        summary: { session: REF, title: "子任务", status, availableActions: [] },
      });
      expect(await readSessionSnapshot(ctx, SESSION_ID), String(status)).toMatchObject({
        status: "unknown",
      });
    }
  });

  it("宿主说这个目标不在了（forbidden）时返回 null：这是结论，调用方据此推进任务", async () => {
    // 没登记过的会话，mock 的 readSession 抛 forbidden，与宿主对读不到的目标一致。
    expect(await readSessionSnapshot(createContext(), SESSION_ID)).toBeNull();
  });

  it("暂时读不到（宿主断开、授权被撤销、换代）时把错误抛出去：调用方这一轮不动任务", async () => {
    const ctx = createContext();
    for (const code of ["not-granted", "unavailable", "cancelled", "host-unavailable"]) {
      ctx.sessions.readSession.mockImplementationOnce(async () => {
        throw hostError(code, "读不到");
      });
      await expect(readSessionSnapshot(ctx, SESSION_ID), code).rejects.toMatchObject({ code });
    }
  });

  it("回执判形不过时抛出去，不猜一个快照出来：形状不合不是「会话不在了」的结论", async () => {
    const ctx = createContext();
    const good = { session: REF, title: "子任务", status: "idle", availableActions: [] };
    const bad: readonly unknown[] = [
      null,
      {},
      { view: "messages", messages: [] },
      { view: "summary" },
      { view: "summary", summary: "子任务" },
      { view: "summary", summary: { session: REF, status: "idle", availableActions: [] } },
      { view: "summary", summary: { title: "子任务", status: "idle", availableActions: [] } },
      {
        view: "summary",
        summary: { session: REF, title: 42, status: "idle", availableActions: [] },
      },
      { view: "summary", summary: { ...good, session: { workspacePath: DEFAULT_WORKSPACE_PATH } } },
      { view: "summary", summary: { ...good, session: appSessionRef("", null) } },
      // 引用指向别的会话：数据错乱，宁可当作读不到，也不能把别的会话的项目记到这个会话头上。
      {
        view: "summary",
        summary: { ...good, session: appSessionRef("sess_other_1", DEFAULT_PROJECT) },
      },
    ];
    for (const raw of bad) {
      setRawSummary(raw);
      // 形状不对只说明这一轮的回复没法用，不能当成「会话被删除」——那会把在途任务判成终态失败。
      await expect(readSessionSnapshot(ctx, SESSION_ID), JSON.stringify(raw)).rejects.toThrow(
        /形状不对/,
      );
    }
  });
});
