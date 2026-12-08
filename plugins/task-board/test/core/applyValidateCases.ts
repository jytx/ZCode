// apply.mjs 的用例（一）：发布与修改输入的校验函数。
//
// 校验函数会抛错，是给 MCP server 在写入 inbox 之前拦一道用的（设计文档 13.6）；合入规则见 applyCases.ts。
// 期望的错误说明都手写，逐字比对：它们是给模型和用户看的，措辞变了也算行为变了。
import { describe, expect, it } from "vitest";
import { validateBriefInput, validateTaskInput, validateTaskPatch } from "../../core/apply.mjs";
import { defaultConfig } from "../../core/config.mjs";
import { taskInput } from "../helpers/boardFixtures.js";

/** 校验时用的分类表：默认的六个。 */
const TASK_TYPES = defaultConfig().taskTypes;

describe("apply · 输入校验", () => {
  it("validateTaskInput：合法输入原样返回；缺省的详细说明、验收标准为空串，缺省的优先级取 medium", () => {
    const input = {
      ...taskInput("T-0a1b2c3", { title: "  修复登录  " }),
      details: null,
      priority: null,
    };
    expect(validateTaskInput(input, TASK_TYPES)).toEqual({
      id: "T-0a1b2c3",
      type: "feature",
      title: "修复登录",
      details: "",
      acceptance: "",
      priority: "medium",
    });
  });

  it("validateTaskInput：id 格式、分类、标题、优先级、字段类型不合法时抛出中文说明", () => {
    const base = taskInput("T-0a1b2c3", {});
    const idRule = "任务 id 必须形如 T-1a2b3c4（发布时用 newTaskId 生成），收到的是";
    const available = "可用分类：feature、bug、discussion、optimization、docs、research";
    const cases: readonly (readonly [unknown, string])[] = [
      [{ ...base, id: "T-12" }, `${idRule} "T-12"`],
      [{ ...base, id: undefined }, `${idRule} undefined`],
      [{ ...base, type: "urgent" }, `任务 T-0a1b2c3 分类「urgent」不存在，${available}`],
      [{ ...base, type: 7 }, `任务 T-0a1b2c3 分类「7」不存在，${available}`],
      [{ ...base, title: "   " }, '任务 T-0a1b2c3 标题不能为空，收到的是 "   "'],
      [
        { ...base, priority: "urgent" },
        '任务 T-0a1b2c3 优先级必须是 high、medium、low 之一，收到的是 "urgent"',
      ],
      [{ ...base, details: 5 }, "任务 T-0a1b2c3 详细说明必须是字符串，收到的是 5"],
      [null, `${idRule} undefined`],
    ];
    for (const [input, message] of cases) {
      expect(() => validateTaskInput(input, TASK_TYPES), message).toThrow(message);
    }
  });

  it("validateTaskPatch：只接受可改字段，值必须合法，文本去掉首尾空白", () => {
    const patch = {
      title: " 新标题 ",
      details: "",
      acceptance: "标准",
      priority: "low",
      type: "bug",
    };
    expect(validateTaskPatch(patch, TASK_TYPES)).toEqual({
      title: "新标题",
      details: "",
      acceptance: "标准",
      priority: "low",
      type: "bug",
    });
    const available = "可用分类：feature、bug、discussion、optimization、docs、research";
    const cases: readonly (readonly [unknown, string])[] = [
      [{ status: "done" }, '不允许修改的字段："status"'],
      [{ parentSessionId: "sess_x" }, '不允许修改的字段："parentSessionId"'],
      [{ priority: "urgent" }, '优先级必须是 high、medium、low 之一，收到的是 "urgent"'],
      [{ title: "" }, "标题不能为空"],
      [{ type: "nope" }, `分类「nope」不存在，${available}`],
      [{ details: null }, "详细说明必须是字符串，收到的是 null"],
      ["x", '要修改的字段必须是对象，收到的是 "x"'],
    ];
    for (const [input, message] of cases) {
      expect(() => validateTaskPatch(input, TASK_TYPES), message).toThrow(message);
    }
  });

  it("validateBriefInput：两段都非空，去掉首尾空白", () => {
    expect(validateBriefInput({ premise: " 大前提 ", conclusions: " 结论 " })).toEqual({
      premise: "大前提",
      conclusions: "结论",
    });
    expect(() => validateBriefInput({ premise: " ", conclusions: "结论" })).toThrow(
      'brief 的大前提（premise）不能为空，收到的是 " "',
    );
    expect(() => validateBriefInput({ premise: "大前提" })).toThrow(
      "brief 的方案结论（conclusions）不能为空，收到的是 undefined",
    );
    expect(() => validateBriefInput(null)).toThrow(
      "brief 的大前提（premise）不能为空，收到的是 undefined",
    );
  });
});
