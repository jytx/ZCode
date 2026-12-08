// 合入 inbox 与补全主任务信息的用例（ingest.mjs 的 ingestInbox）。需要真实的临时数据目录：inbox 是文件读写。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeInboxRecord } from "../../core/inbox.mjs";
import type { InboxRecord } from "../../core/inbox.mjs";
import { MISSING_PARENT_RECHECK_MS, ingestInbox } from "../../extension/flows/ingest.mjs";
import {
  DEFAULT_PROJECT,
  OTHER_PARENT_SESSION_ID,
  PARENT_SESSION_ID,
  appSessionRef,
  boardWith,
  cleanupState,
  createContext,
  logArgs,
  makeBoard,
  publishRecord,
  readDataDir,
  resetState,
  sessionCallInputs,
  state,
  summaryView,
  taskInput,
  taskWith,
  updateRecord,
  writeDataFile,
} from "../helpers.js";
import type { AppSessionRef, ReadSessionInput, ReadSessionResult } from "../helpers.js";
import type { ParentInfo } from "../../core/types.mjs";
import { MINUTE, NOW, PARENT, configWith, parentReady, registerParent } from "./support.js";

/** 往 inbox 写一条记录。 */
async function written(record: InboxRecord): Promise<void> {
  await writeInboxRecord(state.dataPath, record);
}

/** 直接往 inbox 放一条一定被拒绝的发布记录（tasks 是空数组）。文件名以 2 开头，排在正常记录（以 100 开头）之前。 */
async function writeRejectedPublish(): Promise<void> {
  await writeDataFile(
    "inbox/0000000000002-0000000000000001.json",
    JSON.stringify({
      v: 1,
      kind: "publish",
      fromSessionId: PARENT_SESSION_ID,
      at: 2,
      payload: { tasks: [], brief: null },
    }),
  );
}

/** 读不到的主任务信息（ingest 写入的形状）。 */
function missingParent(): ParentInfo {
  return { title: "", sessionRef: null, missing: true, unreachable: false, updatedAt: NOW };
}

/** 主任务的信息只按「标题 + 是否读得到」造：用例只关心要不要重新探测。 */
function info(title: string, missing: boolean): ParentInfo {
  return { title, sessionRef: null, missing, unreachable: false, updatedAt: NOW };
}

describe("合入 inbox", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("inbox 里没有记录：看板原样返回（同一个对象），两项计数都是 0", async () => {
    const board = makeBoard([]);
    const result = await ingestInbox(createContext(), board, configWith({}), NOW);
    expect(result).toEqual({ board, applied: 0, failed: 0, files: [] });
    expect(result.board).toBe(board);
  });

  it("发布记录合入看板：任务进来、brief 写入、计入 applied；文件名的交给调用方（删文件的时机在看板落盘之后）", async () => {
    await written(
      publishRecord(PARENT_SESSION_ID, [taskInput("T-0000001", {}), taskInput("T-0000002", {})], {
        premise: "大前提",
        conclusions: "方案结论",
      }),
    );
    registerParent(PARENT, "主任务标题");
    const result = await ingestInbox(createContext(), makeBoard([]), configWith({}), NOW);
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.board.tasks.map((task) => task.id)).toEqual(["T-0000001", "T-0000002"]);
    expect(result.board.briefs[PARENT_SESSION_ID]).toMatchObject({
      premise: "大前提",
      conclusions: "方案结论",
    });
    // 文件名交回去了，文件本身还在：看板还没落盘，删早了任务就丢了。
    expect(result.files).toHaveLength(1);
    expect(await readDataDir("inbox")).toEqual(result.files);
  });

  it("修改记录改变任务；调用前后入参不变", async () => {
    await written(
      updateRecord(PARENT_SESSION_ID, "T-0000001", { priority: "high", details: "新的详细说明" }),
    );
    const board = makeBoard([taskWith("T-0000001", {})]);
    const before = structuredClone(board);
    const config = configWith({});
    const result = await ingestInbox(createContext(), board, config, NOW);
    expect(result.board.tasks[0]).toMatchObject({
      priority: "high",
      details: "新的详细说明",
      detailsSource: "manual",
    });
    expect(board).toEqual(before);
    expect(config).toEqual(configWith({}));
  });

  it("被拒绝的记录计入 failed 并记一条 warn；文件名同样交回去（落盘后删掉，否则每轮都重复失败）；看板不变", async () => {
    await written(publishRecord(PARENT_SESSION_ID, [taskInput("T-0000001", {})], null));
    // 主任务信息已经齐全，这一轮就没有别的事要做，看板原样返回。
    const board = boardWith([taskWith("T-0000001", {})], {
      parents: { [PARENT]: parentReady(PARENT, "主任务标题") },
    });
    const result = await ingestInbox(createContext(), board, configWith({}), NOW);
    expect(result.applied).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.files).toHaveLength(1);
    expect(result.board).toBe(board);
    expect(logArgs("warn")).toHaveLength(1);
    expect(String(logArgs("warn")[0]?.[0])).toContain("重复");
    expect(await readDataDir("inbox")).toEqual(result.files);
  });

  it("一条记录被拒绝不影响后面的记录合入", async () => {
    await written(publishRecord(PARENT_SESSION_ID, [taskInput("T-0000001", {})], null));
    await writeRejectedPublish();
    registerParent(PARENT, "主任务标题");
    const result = await ingestInbox(createContext(), makeBoard([]), configWith({}), NOW);
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.board.tasks.map((task) => task.id)).toEqual(["T-0000001"]);
  });

  it("解析不了的文件改名加 .invalid 后留在原地：不计入 failed，也不删除", async () => {
    await written(publishRecord(PARENT_SESSION_ID, [taskInput("T-0000001", {})], null));
    await writeDataFile("inbox/0000000000001-abcdefabcdefabcdef.json", "这不是一条记录");
    registerParent(PARENT, "主任务标题");
    const result = await ingestInbox(createContext(), makeBoard([]), configWith({}), NOW);
    expect(result.applied).toBe(1);
    expect(result.failed).toBe(0);
    expect(logArgs("warn")).toHaveLength(0);
    // 解析不了的文件改名加 .invalid 后留在原地；能解析的那个交回去等落盘后删。
    expect(await readDataDir("inbox")).toEqual([
      "0000000000001-abcdefabcdefabcdef.json.invalid",
      ...result.files,
    ]);
  });
});

describe("补全主任务信息", () => {
  beforeEach(resetState);
  afterEach(cleanupState);

  it("看板上新出现的主任务：读到会话就写入标题与会话引用", async () => {
    registerParent(PARENT, "主任务标题");
    const result = await ingestInbox(
      createContext(),
      makeBoard([taskWith("T-0000001", {})]),
      configWith({}),
      NOW,
    );
    expect(result.board.parents[PARENT_SESSION_ID]).toEqual({
      title: "主任务标题",
      sessionRef: expect.objectContaining({ sessionId: PARENT_SESSION_ID }),
      missing: false,
      unreachable: false,
      updatedAt: NOW,
    });
    expect(sessionCallInputs("readSession")).toContainEqual({ sessionId: PARENT, view: "summary" });
  });

  it("读不到的主任务标成 missing，并记下刷新时刻", async () => {
    const result = await ingestInbox(
      createContext(),
      makeBoard([taskWith("T-0000001", {})]),
      configWith({}),
      NOW,
    );
    expect(result.board.parents[PARENT_SESSION_ID]).toEqual(missingParent());
  });

  it("已经是 missing、距上次刷新不足 10 分钟的不重复探测", async () => {
    const parents = { [PARENT_SESSION_ID]: { ...missingParent(), updatedAt: NOW - 9 * MINUTE } };
    const board = boardWith([taskWith("T-0000001", {})], { parents });
    const result = await ingestInbox(createContext(), board, configWith({}), NOW);
    expect(sessionCallInputs("readSession")).toEqual([]);
    expect(result.board.parents).toEqual(parents);
    expect(MISSING_PARENT_RECHECK_MS).toBe(10 * MINUTE);
  });

  it("missing 满 10 分钟后重新探测；主任务回来了就写入它的信息", async () => {
    registerParent(PARENT, "主任务标题");
    const parents = {
      [PARENT_SESSION_ID]: { ...missingParent(), updatedAt: NOW - MISSING_PARENT_RECHECK_MS },
    };
    const result = await ingestInbox(
      createContext(),
      boardWith([taskWith("T-0000001", {})], { parents }),
      configWith({}),
      NOW,
    );
    expect(result.board.parents[PARENT_SESSION_ID]).toMatchObject({
      title: "主任务标题",
      missing: false,
    });
  });

  it("已经有信息的主任务不再重读，标题变了也沿用", async () => {
    registerParent(PARENT, "改过的标题");
    const parents = { [PARENT_SESSION_ID]: info("原来的标题", false) };
    const result = await ingestInbox(
      createContext(),
      boardWith([taskWith("T-0000001", {})], { parents }),
      configWith({}),
      NOW,
    );
    expect(sessionCallInputs("readSession")).toEqual([]);
    expect(result.board.parents).toEqual(parents);
  });

  it("读会话时宿主出错（例如断开）：这一轮不补全那个主任务，也不中断这一轮，别的主任务照常补全", async () => {
    const ctx = createContext();
    ctx.sessions.readSession.mockImplementation(
      async (input: ReadSessionInput): Promise<ReadSessionResult<AppSessionRef>> => {
        if (input.sessionId === OTHER_PARENT_SESSION_ID)
          throw Object.assign(new Error("宿主断开"), { name: "ExtensionError" });
        return summaryView(appSessionRef(PARENT, DEFAULT_PROJECT), "idle", "主任务一");
      },
    );
    const result = await ingestInbox(
      ctx,
      boardWith(
        [
          taskWith("T-0000001", {}),
          taskWith("T-0000002", { parentSessionId: OTHER_PARENT_SESSION_ID }),
        ],
        {},
      ),
      configWith({}),
      NOW,
    );
    expect(result.board.parents[PARENT_SESSION_ID]).toMatchObject({
      title: "主任务一",
      missing: false,
    });
    // 读不到只是这一轮读不到：不能标成 missing（那会让它的任务被判「主任务读不到」）。
    expect(result.board.parents[OTHER_PARENT_SESSION_ID]).toBeUndefined();
  });

  it("多个主任务并发补全：都写入 parents，已有信息的那个不去读", async () => {
    registerParent(PARENT, "主任务一");
    registerParent(OTHER_PARENT_SESSION_ID, "主任务二");
    const board = boardWith(
      [
        taskWith("T-0000001", { parentSessionId: OTHER_PARENT_SESSION_ID }),
        taskWith("T-0000002", {}),
      ],
      { parents: { [PARENT_SESSION_ID]: info("主任务一", false) } },
    );
    const result = await ingestInbox(createContext(), board, configWith({}), NOW);
    expect(Object.keys(result.board.parents).sort()).toEqual(
      [OTHER_PARENT_SESSION_ID, PARENT_SESSION_ID].sort(),
    );
    expect(result.board.parents[OTHER_PARENT_SESSION_ID]).toMatchObject({
      title: "主任务二",
      missing: false,
    });
    expect(sessionCallInputs("readSession")).toEqual([
      { sessionId: OTHER_PARENT_SESSION_ID, view: "summary" },
    ]);
  });

  it("写有 brief 但还没有任务的主任务也补全", async () => {
    registerParent(OTHER_PARENT_SESSION_ID, "主任务二");
    const board = boardWith([taskWith("T-0000001", {})], {
      parents: { [PARENT_SESSION_ID]: info("主任务一", false) },
      briefs: {
        [OTHER_PARENT_SESSION_ID]: { premise: "大前提", conclusions: "方案结论", updatedAt: NOW },
      },
    });
    const result = await ingestInbox(createContext(), board, configWith({}), NOW);
    expect(result.board.parents[OTHER_PARENT_SESSION_ID]).toMatchObject({
      title: "主任务二",
      missing: false,
    });
  });
});
