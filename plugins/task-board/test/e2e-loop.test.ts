// 离线闭环（设计文档 13.8）：MCP 子进程发布任务 → 扩展扫描 → 认领 → 对账 → 汇报。
//
// 为什么是真起子进程：发布任务的那一侧是插件的 MCP server（每会话一个进程），它把请求写进 inbox；
// 扩展进程是另一个进程，从 inbox 合入看板。一条链上两段都是真的，才能证明两边的约定对得上
// （inbox 的记录格式、_meta.session_id 里的主任务归属、board.json 的落盘）。
//
// 扩展这一侧用 mock 的宿主上下文：认领会建子会话、汇报会发消息，都要有地方可断言。
// mock 收到的 createSession / sendToSession 入参交给宿主真实的 schema 校验（设计文档 13.8），
// 入参形状写错时用例不会通过。
//
// 用相对路径导入宿主契约而不是 "#session-control/contract/app"：前者在本插件的 vitest 配置与
// 仓库根的工程门禁配置下都能解析（根配置没有那个别名），所以本文件可以登记进
// scripts/engineering-test-files.json，由 pnpm test:engineering 跑到。

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appCreateSessionInputSchema } from "../../../packages/session-control/src/contract/app.js";
import { readBoard } from "../core/store.mjs";
import { activate, deactivate } from "../extension/index.mjs";
import {
  DEFAULT_PROJECT,
  appSessionRef,
  assistantTexts,
  cleanupState,
  createContext,
  readDataDir,
  resetState,
  sessionCallInputs,
  setSessionStatus,
  state,
  summaryView,
} from "./helpers.js";
import { dataEnv, hostMeta, readIds } from "./server/fixtures.js";
import { createServerScope } from "./server/rpcClient.js";
import { callTool, toolsOf } from "./tools/support.js";

/** 主任务会话 id：发布任务的一方。 */
const PARENT = "sess_parent_1";

/** 主任务的 brief：子任务只继承这两条（设计文档 5.1）。 */
const BRIEF = { premise: "项目背景、目标与约束", conclusions: "最终决定的做法" };

/** 发布的两条任务：优先级高的先认领（设计文档第 7 节）。 */
const TASKS = [
  {
    type: "bug",
    title: "修复登录超时",
    details: "复现：空闲十分钟后再提交",
    acceptance: "不再超时",
    priority: "high",
  },
  { type: "docs", title: "补充鉴权文档", priority: "medium" },
];

/** 子任务的最后一条回复：两个小节，扩展按小节切分（设计文档 5.4）。 */
const FINAL_REPLY = [
  "### 执行结果",
  "已补令牌刷新一节，全部通过。",
  "",
  "### 文档更新",
  "- docs/auth.md：补充「令牌刷新」一节",
].join("\n");

/** 执行结果小节的正文。 */
const RESULT_TEXT = "已补令牌刷新一节，全部通过。";

/** 文档更新小节的正文。 */
const DOCS_TEXT = "- docs/auth.md：补充「令牌刷新」一节";

const scope = createServerScope();

beforeEach(resetState);

afterEach(async () => {
  await scope.close();
  await deactivate();
  await cleanupState();
});

/**
 * 取一条入参里的 prompt。
 * @param input mock 收到的入参
 * @returns prompt 正文
 */
function promptOf(input: unknown): string {
  if (typeof input !== "object" || input === null) throw new Error("入参不是一个对象");
  const record = input as Record<string, unknown>;
  if (typeof record.prompt !== "string") throw new Error("入参里没有 prompt");
  return record.prompt;
}

describe("离线闭环", () => {
  it("发布 → 认领 → 完成 → 汇报：一条链上两段进程都对得上", async () => {
    // ① 主任务经 MCP server 发布两条任务（带 _meta.session_id，主任务归属就靠它）。
    const server = scope.start(dataEnv());
    const published = await server.toolPayload(
      "publish_tasks",
      { brief: BRIEF, tasks: TASKS },
      hostMeta(PARENT),
    );
    const ids = readIds(published.published);
    expect(ids).toHaveLength(2);

    // 主任务在 mock 里登记：子会话要建在它所在的项目下（设计文档第 2 节）。
    state.sessionStates[PARENT] = summaryView(
      appSessionRef(PARENT, DEFAULT_PROJECT),
      "idle",
      "主任务标题",
    );
    // 两个子会话先登记好（认领会建出它们，mock 自己不登记）：刚建出来时是空闲的。
    state.sessionStates["sess_child_1"] = summaryView(
      appSessionRef("sess_child_1", DEFAULT_PROJECT),
      "idle",
      "子任务一",
    );
    state.sessionStates["sess_child_2"] = summaryView(
      appSessionRef("sess_child_2", DEFAULT_PROJECT),
      "idle",
      "子任务二",
    );

    // ② 激活扩展（它会自己扫一轮），再显式扫一轮，让断言落在一个确定的时刻。
    const ctx = createContext();
    await activate(ctx);
    const tools = toolsOf("board");
    await callTool(tools, "scanNow", {});

    // inbox 被合入：文件删掉了，看板上有这两条任务。
    expect(await readDataDir("inbox")).toEqual([]);
    let board = await readBoard(state.dataPath);
    expect(board.tasks).toHaveLength(2);
    // 主任务信息被补全：标题与会话引用（带项目归属）。
    const parent = board.parents[PARENT];
    expect(parent.title).toBe("主任务标题");
    expect(parent.sessionRef?.project?.projectId).toBe(DEFAULT_PROJECT.projectId);

    // 按优先级创建子会话：入参通过宿主真实的 schema 校验，项目取主任务的项目。
    const created = sessionCallInputs("createSession");
    expect(created).toHaveLength(2);
    for (const input of created) {
      expect(appCreateSessionInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(
        true,
      );
    }
    expect(created[0]).toMatchObject({
      project: { kind: "app", projectId: DEFAULT_PROJECT.projectId },
    });
    // 入参不带权限模式：宿主只允许给插件自己项目里的会话指定模式（capabilityGateway）。
    expect(created[0]).not.toHaveProperty("mode");
    // 优先级高的先被认领。
    expect(promptOf(created[0])).toContain("修复登录超时");
    expect(promptOf(created[1])).toContain("补充鉴权文档");
    // 子任务拿到的是 brief 与任务，不是完整对话历史。
    expect(promptOf(created[0])).toContain("项目背景、目标与约束");

    // 任务进入执行中，回执送达（receiptAt 非空）。
    expect(board.tasks.map((task) => task.status)).toEqual(["running", "running"]);
    expect(board.tasks.every((task) => task.receiptAt !== null)).toBe(true);
    // 主任务收到一条含两个任务编号的认领回执。
    const receipts = sessionCallInputs("sendToSession");
    expect(receipts).toHaveLength(1);
    const receipt = promptOf(receipts[0]);
    expect(receipt).toContain(ids[0]);
    expect(receipt).toContain(ids[1]);

    // ③ 子会话跑起来，扫一轮：对账记住「见过它运行」（完成判定的前提，设计文档第 4 节第 4 条）。
    setSessionStatus("sess_child_1", "running");
    setSessionStatus("sess_child_2", "running");
    await callTool(tools, "scanNow", {});
    board = await readBoard(state.dataPath);
    expect(board.tasks.every((task) => task.sawRunning)).toBe(true);
    expect(board.tasks.every((task) => task.status === "running")).toBe(true);

    // ④ 子会话做完：回到空闲并给出最后一条回复，再扫一轮。
    setSessionStatus("sess_child_1", "idle");
    setSessionStatus("sess_child_2", "idle");
    state.messagesBySession["sess_child_1"] = assistantTexts("第一条做完了", FINAL_REPLY);
    state.messagesBySession["sess_child_2"] = assistantTexts("第二条做完了", FINAL_REPLY);
    await callTool(tools, "scanNow", {});
    board = await readBoard(state.dataPath);
    expect(board.tasks.map((task) => task.status)).toEqual(["done", "done"]);
    // 结果与文档按小节切分（设计文档 5.4）。
    expect(board.tasks.every((task) => task.resultSummary === RESULT_TEXT)).toBe(true);
    expect(board.tasks.every((task) => task.docsNote === DOCS_TEXT)).toBe(true);
    expect(board.tasks.every((task) => task.docsReported)).toBe(true);
    expect(board.tasks.every((task) => task.reportedAt !== null)).toBe(true);
    // 完成汇报：一个任务一行，结果一句话，文档只列路径（brief 档，设计文档第 6 节）。
    const report = promptOf(sessionCallInputs("sendToSession").at(-1));
    expect(report).toContain("[任务看板] 进度同步 2 项");
    expect(report).toContain(`${ids[0]} 修复登录超时 · 结果：${RESULT_TEXT} · 文档：docs/auth.md`);

    // ⑤ 全程落盘：重新读回来的看板与页面看到的快照一致。
    const snapshot = await callTool(tools, "getBoard", {});
    expect(board.tasks).toEqual(snapshot.tasks);

    // ⑥ 再扫一轮：不重复建会话，也不重复汇报。
    const createdBefore = sessionCallInputs("createSession").length;
    const sentBefore = sessionCallInputs("sendToSession").length;
    await callTool(tools, "scanNow", {});
    expect(sessionCallInputs("createSession").length).toBe(createdBefore);
    expect(sessionCallInputs("sendToSession").length).toBe(sentBefore);
  });
});
