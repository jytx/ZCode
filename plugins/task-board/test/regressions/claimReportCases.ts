// 回归：本轮修复的三条（装配后总检查暴露 1 条，评审遗留 2 条）。
//
// 1. 读盘与局部函数同名：scheduler.mjs 里有一个叫 loadFromDisk 的局部函数，导入 persist.mjs 的
//    同名函数时被函数声明提升遮蔽，start 的第一步变成无限递归。整条队列挂在 RangeError 上，
//    之后的扫描与面板写入全部失效，而 lastError 之外看不出异常——装配后的总检查抓到它。
//    修复：导入时改名（readPersisted）。这里锁住「激活并扫一轮后调度状态是正常的」：递归时
//    nextScanAt 会是 null、lastError 是 RangeError。
// 2. 「跳过」被当成「认领失败」上报：手动认领时主任务信息这一轮没读到，任务上什么原因都没写，
//    runs.mjs 却把「没认成」当「认领失败」，还会把上一轮留在任务上的陈旧 lastError 当成本轮原因报出，
//    连「最近一次错误」也被它占住。修复：claimTasks 报出 skipped，跳过时给「稍后会再试」的提示，不读 lastError。
// 3. lastError 被一条手动错误占住：scheduler 守着「仅当 lastError 为空」才提任务失败原因，
//    而手动认领失败也会写 lastError，于是此后每轮扫描里新失败的任务再也进不了面板顶栏。
//    修复：有新失败就覆盖；步骤自己报过错（写盘失败、宿主断开）时优先保留步骤错误。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_CLAIM_FAILURES } from "../../extension/flows/claim.mjs";
import { activateExtension, callTool, settle } from "../tools/support.js";
import {
  cleanupState,
  rejectedCreateResult,
  resetState,
  returns,
  sessionCallInputs,
  state,
} from "../helpers.js";
import { PARENT, registerParent } from "../flows/support.js";
import type { SummaryView, ViewTool } from "../helpers.js";

/**
 * 取看板上的主任务信息表：getBoard 会把它原样交给页面，这里从工具返回里取。
 * @param tools 视图工具表
 * @returns 主任务会话 id → 信息
 */
async function parentsOf(tools: Record<string, ViewTool>): Promise<Record<string, unknown>> {
  const board = await callTool(tools, "getBoard", {});
  return (board.parents ?? {}) as Record<string, unknown>;
}

/** 加一条任务并扫一轮，返回它的 id（id 由看板生成，是随机的，不能写死）。 */
async function addTaskAndSettle(
  tools: Record<string, ViewTool>,
  title: string,
): Promise<{ id: string; board: Record<string, unknown> }> {
  const added = await callTool(tools, "addTask", {
    parentSessionId: PARENT,
    type: "feature",
    title,
  });
  await settle(tools);
  const board = await callTool(tools, "getBoard", {});
  const task = (added.task ?? null) as { id: string } | null;
  return { id: task?.id ?? "", board };
}

/** 取面板上的调度状态。 */
function schedulerOf(board: Record<string, unknown>): Record<string, unknown> {
  return board.scheduler as Record<string, unknown>;
}

describe("回归 · 装配后的调度状态", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("激活并扫一轮之后：扫描完成、下一次扫描时间已排定、没有残留错误", async () => {
    const { tools } = await activateExtension();
    await settle(tools);
    const board = (await callTool(tools, "getBoard", {})) as Record<string, unknown>;
    const scheduler = schedulerOf(board);
    expect(typeof scheduler.lastScanAt).toBe("number");
    expect(typeof scheduler.nextScanAt).toBe("number");
    expect(scheduler.running).toBe(false);
    expect(scheduler.lastError).toBe("");
    expect(Number(scheduler.scanCount)).toBeGreaterThanOrEqual(1);
  });
});

describe("回归 · 立即认领要先补读主任务信息", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("扫描那轮没补上主任务信息：点认领时当场补读并认领成功，不报「稍后会再试」", async () => {
    const { tools } = await activateExtension();
    // 主任务的会话读回来一个判形不过的值：这是「这一轮读不到」，不是「目标不在了」。
    // 修复前直接拿这份缺了主任务信息的看板去认领，只能报「稍后会再试」——用户点了按钮却什么也没发生。
    state.sessionStates[PARENT] = null as unknown as SummaryView;
    const added = await callTool(tools, "addTask", {
      parentSessionId: PARENT,
      type: "feature",
      title: "修复登录超时",
    });
    const id = (added.task as { id: string } | null)?.id ?? "";
    await settle(tools);
    // 这一轮扫描没补上主任务信息（读会话判形失败），任务仍是待认领。
    expect(Object.keys(await parentsOf(tools))).toEqual([]);
    // 恢复读会话，然后点「立即认领」：它应当当场补读再认领。
    registerParent(PARENT, "主任务标题");
    const result = (await callTool(tools, "claimNow", { taskId: id })) as { claimed: number };
    expect(result.claimed).toBe(1);
    const board = (await callTool(tools, "getBoard", {})) as Record<string, unknown>;
    const task = (board.tasks as { id: string; status: string }[]).find((item) => item.id === id);
    expect(task?.status).toBe("running");
    expect(sessionCallInputs("createSession")).toHaveLength(1);
    // 补读成功的主任务信息也落到了看板上：后续扫描不必再读它。
    expect(Object.keys(await parentsOf(tools))).toEqual([PARENT]);
  });
});

describe("回归 · 跳过与失败要分开", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("主任务信息读不到时立即认领：提示稍后会再试，不报陈旧原因，也没有真的去建会话", async () => {
    const { tools } = await activateExtension();
    // 主任务的会话读回来一个判形不过的值：这是「这一轮读不到」，不是「目标不在了」。
    // 修复前两种都归成 missing，任务的认领会被判失败，本轮要的「跳过」就复现不出来。
    // mock 对登记过的值原样返回，所以登记一个 null 就是「回执形状不对」。
    state.sessionStates[PARENT] = null as unknown as SummaryView;
    const { id } = await addTaskAndSettle(tools, "修复登录超时");
    // 给一个「上一次的旧原因」：修复前它会被当成本轮原因报出来，还会写进「最近一次错误」。
    state.createSessionOutcome = returns(rejectedCreateResult("上一次的旧原因"));
    await expect(callTool(tools, "claimNow", { taskId: id })).rejects.toThrow(/稍后会再试/);
    const board = await callTool(tools, "getBoard", {});
    expect(String(schedulerOf(board).lastError)).not.toContain("上一次的旧原因");
    // 主任务信息没读到就不会去建会话：建了也建不出来（不知道建在哪个项目下）。
    expect(sessionCallInputs("createSession")).toEqual([]);
  });
});

describe("回归 · 认领失败的原因", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("宿主明确拒绝时立即认领：把任务上的失败原因报给用户", async () => {
    const { tools } = await activateExtension();
    registerParent(PARENT, "主任务标题");
    // 先让建会话被拒：加任务后那一轮扫描就会认领它，失败一次（claimFailures 记 1）。
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    const { id } = await addTaskAndSettle(tools, "修复登录超时");
    // 手动再认领一次：第二次被拒，原因照旧报给用户。
    await expect(callTool(tools, "claimNow", { taskId: id })).rejects.toThrow(/项目不可用/);
    const board = (await callTool(tools, "getBoard", {})) as Record<string, unknown>;
    const task = (board.tasks as { id: string; status: string; claimFailures: number }[]).find(
      (item) => item.id === id,
    );
    expect(task).toMatchObject({ status: "todo", claimFailures: 2 });
  });

  it("连续拒绝满上限后判失败，并进入「最近一次错误」", async () => {
    const { tools } = await activateExtension();
    registerParent(PARENT, "主任务标题");
    state.createSessionOutcome = returns(rejectedCreateResult("项目不可用"));
    // 加任务那一轮算第 1 次被拒，再手动认领到第 MAX_CLAIM_FAILURES 次。
    const { id } = await addTaskAndSettle(tools, "修复登录超时");
    for (let attempt = 2; attempt <= MAX_CLAIM_FAILURES; attempt += 1) {
      await callTool(tools, "claimNow", { taskId: id }).catch(() => undefined);
    }
    const board = (await callTool(tools, "getBoard", {})) as Record<string, unknown>;
    const task = (board.tasks as { id: string; status: string; claimFailures: number }[]).find(
      (item) => item.id === id,
    );
    expect(task).toMatchObject({ status: "failed", claimFailures: MAX_CLAIM_FAILURES });
    expect(String(schedulerOf(board).lastError)).toContain("项目不可用");
  });
});
