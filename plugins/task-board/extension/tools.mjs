// 视图工具表：看板与设置两个视图共用一份（设计文档 13.5）。
//
// 页面经 window.zcode.callTool 调这些工具，工具在扩展进程里执行（extension-host.md §8）。
// 宿主的视图工具不替插件校验入参，所以每个工具自己读入参、自己给出中文错误说明；
// 页面把说明原样显示给用户（ui/scripts/common/host.mjs 的 expectOk）。
//
// 工具表分三处实现，本文件只负责拼成宿主要的形状（描述、入参 schema、run），不承载业务规则：
// - tools/readers.mjs：只读的两条（getBoard、getTexts）；
// - tools/edits.mjs：改看板的六条（saveConfig、saveBrief、addTask、updateTask、cancelTasks、reopenTasks）；
// - tools/runs.mjs：触发流程的七条（refineTask、claimNow、resendReport、retryParent、scanNow、openSession、requestGrant）。
//
// 改看板的工具一律经 scheduler.update，不绕过队列直接改（设计文档 13.4）。

import {
  addTask,
  cancelTasks,
  reopenTasks,
  saveBrief,
  saveConfig,
  updateTask,
} from "./tools/edits.mjs";
import { getBoard, getTexts } from "./tools/readers.mjs";
import {
  claimNow,
  openSession,
  refineTask,
  requestGrant,
  resendReport,
  retryParent,
  scanNow,
} from "./tools/runs.mjs";

/** @typedef {import("./sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("./sessionApi.mjs").ViewTool} ViewTool */
/** @typedef {import("./scheduler.mjs").Scheduler} Scheduler */

/**
 * 造一个工具的入参 schema。宿主原样把它放进 tools/list，不替插件校验（extension-host.md §8）。
 * @param {Record<string, unknown>} properties 每个字段的说明
 * @param {string[]} [required] 必填字段
 * @returns {{type: "object"} & Record<string, unknown>}
 */
function schema(properties, required) {
  return {
    type: "object",
    properties,
    ...(required === undefined ? {} : { required }),
  };
}

/** 一组任务 id 的入参说明：两个工具共用。 */
const TASK_IDS_PROPERTIES = { taskIds: { type: "array", items: { type: "string" } } };

/**
 * 造两个视图共用的工具表。
 * @param {HostContext} ctx 宿主上下文
 * @param {Scheduler} scheduler 调度器：看板与配置的唯一持有者
 * @returns {Record<string, ViewTool>}
 */
export function createViewTools(ctx, scheduler) {
  return {
    getBoard: {
      description: "读取看板快照：任务、配置、调度状态、当前焦点会话与分类显示名",
      inputSchema: schema({}),
      run: async () => getBoard(ctx, scheduler),
    },
    getTexts: {
      description: "获取面板文案：按视图给中文或英文的一组文案",
      inputSchema: schema({ view: { type: "string" } }),
      run: async (input) => getTexts(ctx, input),
    },
    saveConfig: {
      description: "保存看板设置：扫描间隔、并发数、汇报档位、分类表等",
      inputSchema: schema({ patch: { type: "object" } }),
      run: async (input) => saveConfig(scheduler, input),
    },
    saveBrief: {
      description: "保存主任务的 brief：子任务只继承大前提与方案结论这两条",
      inputSchema: schema(
        {
          parentSessionId: { type: "string" },
          premise: { type: "string" },
          conclusions: { type: "string" },
        },
        ["parentSessionId", "premise", "conclusions"],
      ),
      run: async (input) => saveBrief(scheduler, input),
    },
    addTask: {
      description: "手动添加一条任务到看板",
      inputSchema: schema(
        {
          parentSessionId: { type: "string" },
          type: { type: "string" },
          title: { type: "string" },
          details: { type: "string" },
          acceptance: { type: "string" },
          priority: { type: "string" },
        },
        ["parentSessionId", "type", "title"],
      ),
      run: async (input) => addTask(scheduler, input),
    },
    updateTask: {
      description: "修改一条任务的标题、详细说明、验收标准、优先级或分类",
      inputSchema: schema({ taskId: { type: "string" }, patch: { type: "object" } }, [
        "taskId",
        "patch",
      ]),
      run: async (input) => updateTask(scheduler, input),
    },
    cancelTasks: {
      description: "取消一批待认领的任务",
      inputSchema: schema(TASK_IDS_PROPERTIES, ["taskIds"]),
      run: async (input) => cancelTasks(scheduler, input),
    },
    reopenTasks: {
      description: "把一批已结束或已取消的任务重新打开为待认领",
      inputSchema: schema(TASK_IDS_PROPERTIES, ["taskIds"]),
      run: async (input) => reopenTasks(scheduler, input),
    },
    refineTask: {
      description: "完善说明：派一个会话把任务写成可以直接执行的详细说明",
      inputSchema: schema({ taskId: { type: "string" } }, ["taskId"]),
      run: async (input) => refineTask(ctx, scheduler, input),
    },
    claimNow: {
      description: "立即认领：指定任务 id 时只认领它，不指定时按名额认领待认领的任务",
      inputSchema: schema({ taskId: { type: "string" } }),
      run: async (input) => claimNow(ctx, scheduler, input),
    },
    scanNow: {
      description: "立即扫描一轮：合入发布、对账、认领、汇报",
      inputSchema: schema({}),
      run: async () => scanNow(scheduler),
    },
    resendReport: {
      description: "重发汇报：把指定任务的完成汇报补发给它的主任务",
      inputSchema: schema(TASK_IDS_PROPERTIES, ["taskIds"]),
      run: async (input) => resendReport(ctx, scheduler, input),
    },
    retryParent: {
      description: "重试向某个主任务汇报：清掉失联标记并重新读它的会话信息",
      inputSchema: schema({ parentSessionId: { type: "string" } }, ["parentSessionId"]),
      run: async (input) => retryParent(ctx, scheduler, input),
    },
    openSession: {
      description: "在主窗口打开一个会话：主任务或执行者的子会话",
      inputSchema: schema({ sessionId: { type: "string" } }, ["sessionId"]),
      run: async (input) => openSession(ctx, input),
    },
    requestGrant: {
      description: "请宿主弹出授权对话框；返回结束时生效的权限档位",
      inputSchema: schema({}),
      run: async () => requestGrant(ctx),
    },
  };
}
