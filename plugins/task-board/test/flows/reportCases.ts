// 汇报与通知文案的用例：三档汇报（report.mjs 的 buildRoundMessage）与阻塞通知（buildBlockedNotification）。
//
// brief 档的一条完整消息与设计文档 5.3 的示例逐字比对（标点按码位写出）；其余用例只断言该档位区别于别的档位的地方。
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_BODY_MAX_CHARS,
  NOTIFICATION_TITLE_MAX_CHARS,
  buildBlockedNotification,
  buildRoundMessage,
} from "../../extension/flows/templates.mjs";
import type { ReportGroups, ReportTaskInput } from "../../extension/flows/templates.mjs";
import { taskWith } from "../helpers.js";
import type { Task } from "../../core/types.mjs";
import { CLOSING_LINE, FULL_COLON, configWith, expectPure } from "./support.js";

/** 完成的任务最后一条回复的「执行结果」「文档更新」在任务上的样子。 */
const DONE_TASK: Task = taskWith("T-0000001", {
  title: "补充鉴权文档",
  status: "done",
  resultSummary: "已补令牌刷新一节",
  docsNote: "- docs/auth.md：补充「令牌刷新」一节",
  docsReported: true,
  doneAt: 1,
});

/** 造汇报里的一条任务；patch 覆盖在 DONE_TASK 上。 */
function item(id: string, patch: Partial<Task>, sessionId: string | null): ReportTaskInput {
  const task = taskWith(id, { ...DONE_TASK, id, ...patch });
  return { typeLabel: "需求", parentTitle: "主任务标题", task, sessionId };
}

/** 造四个分组都是空的汇报入参。 */
function emptyGroups(): ReportGroups {
  return { claimed: [], done: [], failed: [], blocked: [] };
}

/** 四个分组各放一条任务的汇报入参。 */
function fullGroups(): ReportGroups {
  return {
    claimed: [
      item(
        "T-0000004",
        {
          title: "修复登录超时",
          status: "running",
          resultSummary: "",
          docsNote: "",
          docsReported: false,
        },
        "sess_child_1",
      ),
    ],
    done: [item("T-0000001", {}, "sess_child_1")],
    failed: [item("T-0000002", { status: "failed", lastError: "认领失败：项目不可用" }, null)],
    blocked: [item("T-0000003", { status: "blocked" }, "sess_child_2")],
  };
}

describe("汇报文案 · 开头与结尾", () => {
  it("第一行是总数，最后一句是固定的提示；空组不出段落", () => {
    const text = buildRoundMessage(
      { ...emptyGroups(), claimed: fullGroups().claimed, done: fullGroups().done },
      configWith({}),
    );
    const lines = text.split("\n");
    expect(lines[0]).toBe("[任务看板] 进度同步 2 项");
    expect(lines.at(-1)).toBe(CLOSING_LINE);
  });

  it("一个任务都没有时只有头尾两行", () => {
    expect(buildRoundMessage(emptyGroups(), configWith({})).split("\n")).toEqual([
      "[任务看板] 进度同步 0 项",
      CLOSING_LINE,
    ]);
  });

  it("总数是四个分组的任务数之和", () => {
    expect(buildRoundMessage(fullGroups(), configWith({})).split("\n")[0]).toBe(
      "[任务看板] 进度同步 4 项",
    );
  });

  it("同一入参调用前后 deeply equal", () => {
    const groups = fullGroups();
    const config = configWith({ reportDetail: "full" });
    return expectPure(() => buildRoundMessage(groups, config), groups, config);
  });
});

describe("汇报文案 · brief 档（默认）", () => {
  it("与设计文档 5.3 的示例逐字一致", () => {
    const claimed = fullGroups().claimed;
    const text = buildRoundMessage(
      {
        ...emptyGroups(),
        claimed: [...claimed, item("T-0000005", { title: "补充刷新令牌的测试" }, "sess_child_2")],
        done: fullGroups().done,
      },
      configWith({}),
    );
    expect(text.split("\n")).toEqual([
      "[任务看板] 进度同步 3 项",
      `已认领 2${FULL_COLON}`,
      "- T-0000004 修复登录超时 · 执行者 [子任务](zcode-session:sess_child_1)",
      "- T-0000005 补充刷新令牌的测试 · 执行者 [子任务](zcode-session:sess_child_2)",
      `已完成 1${FULL_COLON}`,
      `- T-0000001 补充鉴权文档 · 结果${FULL_COLON}已补令牌刷新一节 · 文档${FULL_COLON}docs/auth.md`,
      CLOSING_LINE,
    ]);
  });

  it("每个任务一行：结果一句话，文档只列路径", () => {
    const text = buildRoundMessage(
      {
        ...emptyGroups(),
        done: [
          item(
            "T-0000001",
            { docsNote: "- docs/auth.md：补充一节\n* README.md 更新了安装步骤" },
            null,
          ),
        ],
      },
      configWith({}),
    );
    const line = text.split("\n").find((row) => row.startsWith("- T-0000001")) ?? "";
    expect(line).toBe(
      `- T-0000001 补充鉴权文档 · 结果${FULL_COLON}已补令牌刷新一节 · 文档${FULL_COLON}docs/auth.md、README.md`,
    );
  });

  it("完成的任务没有报告文档更新时标注「未报告文档更新」", () => {
    const text = buildRoundMessage(
      { ...emptyGroups(), done: [item("T-0000001", { docsNote: "", docsReported: false }, null)] },
      configWith({}),
    );
    expect(text).toContain(`文档${FULL_COLON}未报告文档更新`);
  });

  it("结果一句话按 resultClipChars 截断", () => {
    const long = "甲".repeat(500);
    const text = buildRoundMessage(
      { ...emptyGroups(), done: [item("T-0000001", { resultSummary: long }, null)] },
      configWith({ resultClipChars: 40 }),
    );
    const line = text.split("\n").find((row) => row.startsWith("- T-0000001")) ?? "";
    const result = line.slice(line.indexOf(`结果${FULL_COLON}`) + 3, line.lastIndexOf(` · 文档`));
    expect(result).toHaveLength(40);
    expect(result.endsWith("…")).toBe(true);
  });

  it("失败与阻塞各有一段：失败写原因，阻塞写需要人工处理", () => {
    const text = buildRoundMessage(fullGroups(), configWith({}));
    const lines = text.split("\n");
    expect(lines).toContain(`失败 1${FULL_COLON}`);
    expect(lines).toContain(`- T-0000002 补充鉴权文档 · 原因${FULL_COLON}认领失败：项目不可用`);
    expect(lines).toContain(`阻塞 1${FULL_COLON}`);
    expect(lines.at(-2)).toContain("- T-0000003 补充鉴权文档 · 子会话在等待审批或回答提问");
  });
});

describe("汇报文案 · full 档", () => {
  it("带完整的执行结果与文档更新，保留子任务写的换行", () => {
    const text = buildRoundMessage(
      {
        ...emptyGroups(),
        done: [
          item(
            "T-0000001",
            {
              resultSummary: "做了两件事：\n- 补文档\n- 跑测试",
              docsNote: "- docs/auth.md：补充一节",
            },
            null,
          ),
        ],
      },
      configWith({ reportDetail: "full" }),
    );
    expect(text.split("\n")).toEqual([
      "[任务看板] 进度同步 1 项",
      `已完成 1${FULL_COLON}`,
      "- T-0000001 补充鉴权文档",
      `  结果${FULL_COLON}`,
      "    做了两件事：",
      "    - 补文档",
      "    - 跑测试",
      `  文档${FULL_COLON}`,
      "    - docs/auth.md：补充一节",
      CLOSING_LINE,
    ]);
  });

  it("没有报告文档更新时同样标注「未报告文档更新」", () => {
    const text = buildRoundMessage(
      { ...emptyGroups(), done: [item("T-0000001", { docsNote: "", docsReported: false }, null)] },
      configWith({ reportDetail: "full" }),
    );
    expect(text.split("\n")).toContain(`  文档${FULL_COLON}未报告文档更新`);
  });

  it("失败带完整的原因，不被截断", () => {
    const lastError = "乙".repeat(500);
    const text = buildRoundMessage(
      { ...emptyGroups(), failed: [item("T-0000002", { status: "failed", lastError }, null)] },
      configWith({ reportDetail: "full" }),
    );
    expect(text).toContain(`    ${lastError}`);
  });
});

describe("汇报文案 · minimal 档", () => {
  it("只列编号，分组之间用分号隔开，不出现标题", () => {
    const text = buildRoundMessage(fullGroups(), configWith({ reportDetail: "minimal" }));
    const lines = text.split("\n");
    expect(lines).toEqual([
      "[任务看板] 进度同步 4 项",
      `已认领 T-0000004${"\uFF1B"}已完成 T-0000001${"\uFF1B"}失败 T-0000002${"\uFF1B"}阻塞 T-0000003`,
      CLOSING_LINE,
    ]);
  });
});

describe("阻塞通知", () => {
  const TASK: Task = taskWith("T-0000003", { title: "修复并发崩溃", status: "blocked" });

  it("标题写任务编号与标题，正文说明在等待什么、该怎么处理", () => {
    const notice = buildBlockedNotification(TASK, "缺陷");
    expect(notice.title).toContain("T-0000003 修复并发崩溃");
    expect(notice.body).toContain("缺陷");
    expect(notice.body).toContain("等待审批或回答提问");
  });

  it("标题不超过 64 字，正文不超过 240 字，超长时截断", () => {
    const long = taskWith("T-0000003", { title: "丙".repeat(400), status: "blocked" });
    const notice = buildBlockedNotification(long, "缺陷");
    expect(notice.title.length).toBeLessThanOrEqual(NOTIFICATION_TITLE_MAX_CHARS);
    expect(notice.body.length).toBeLessThanOrEqual(NOTIFICATION_BODY_MAX_CHARS);
    expect(NOTIFICATION_TITLE_MAX_CHARS).toBe(64);
    expect(NOTIFICATION_BODY_MAX_CHARS).toBe(240);
    expect(notice.title.endsWith("…")).toBe(true);
    expect(notice.body.endsWith("…")).toBe(true);
  });

  it("同一入参调用前后 deeply equal", () => {
    return expectPure(() => buildBlockedNotification(TASK, "缺陷"), TASK, "缺陷");
  });
});
