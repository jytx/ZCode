// MCP 工具的清单：tools/list 返回的名称、描述与入参 schema（设计文档 13.6）。
//
// 描述是写给模型看的。模型对「看板会替它干活」的全部认识都来自这里，所以每个工具的描述都要说清三件事：
// 任务发布后由看板自动派子任务执行并汇报；brief 写什么（大前提与方案结论，不贴整段对话）；
// 结果详情用 get_task_reports 按需拉取，不要让主任务把整段结果再复述一遍（设计文档第 6 节：主任务只收索引，不收内容）。
//
// 这里只有静态声明，没有任何执行路径：入参的判形读取与工具的执行都在 toolArgs.mjs、toolReads.mjs、toolWrites.mjs。
// 改工具的名称、参数或返回时，这几个文件要一起改。
// 设计依据见 discuss/task-board-plugin-design.md 第 6 节（主任务上下文治理）、13.6（MCP 工具）。

import { TASK_STATUSES } from "../core/types.mjs";

/**
 * 入参 schema 里的一个节点。只用得到 JSON Schema 的一小部分，所以按实际用到的字段写死，
 * 而不是放宽成「任意 JSON」：写错一个键名（比如把 items 写成 item）在类型检查时就暴露。
 * @typedef {object} SchemaNode
 * @property {string} type 节点类型：object、array、string
 * @property {string} [description] 给模型看的字段说明
 * @property {string[]} [enum] 只能取这些值
 * @property {SchemaNode} [items] type 为 array 时的元素定义
 * @property {Record<string, SchemaNode>} [properties] type 为 object 时的子属性
 * @property {string[]} [required] 必填的子属性
 */

/**
 * 一个工具在 tools/list 里的定义。
 * @typedef {object} ToolDef
 * @property {string} name 工具名
 * @property {string} description 给模型看的说明
 * @property {SchemaNode & {type: "object"}} inputSchema 入参的 schema；入参总是一个对象
 */

/** 五个工具（设计文档 13.6）。 */
export const TOOL_DEFS = /** @type {ToolDef[]} */ ([
  {
    name: "publish_tasks",
    description: [
      "把一批任务发布到任务看板。看板会定时扫描，为待开始的任务各派一个子任务去执行，并把认领回执和完成汇报发回当前会话；",
      "发布后不需要自己执行，也不要在对话里复述子任务的结果。",
      "",
      "brief 是子任务能拿到的全部上下文（它们看不到这段对话）：",
      "- premise：大前提，项目背景、目标、约束；",
      "- conclusions：方案结论，最终决定怎么做。",
      "两段都写成结论性的几句话，不要贴整段对话、代码或工具输出。brief 必填，传入会覆盖当前会话之前的 brief。",
      "",
      "tasks 每一项：",
      "- type：分类 key，默认有 feature（需求）、bug（缺陷）、discussion（讨论）、optimization（优化）、docs（文档）、research（调研），以看板设置为准；",
      "- title：一句话说清要做什么；",
      "- details（可选）：详细说明；",
      "- acceptance（可选）：验收标准；",
      "- priority（可选）：high / medium / low，缺省 medium。",
      "一批任务全部合法才会发布；有不合法的会整体报错并说明原因，修正后重新调用。",
      "返回每条任务的 id。刚发布的任务最长一个扫描间隔后才出现在看板上。",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        brief: {
          type: "object",
          description: "子任务继承的上下文：大前提与方案结论，都是结论性的几句话，不是整段对话",
          properties: {
            premise: { type: "string", description: "大前提：项目背景、目标、约束" },
            conclusions: { type: "string", description: "方案结论：最终决定的做法" },
          },
          required: ["premise", "conclusions"],
        },
        tasks: {
          type: "array",
          description: "要发布的任务；一批任务全部合法才会发布",
          items: {
            type: "object",
            properties: {
              type: { type: "string", description: "分类 key，以看板设置为准" },
              title: { type: "string", description: "一句话说清要做什么" },
              details: { type: "string", description: "详细说明（可选）" },
              acceptance: { type: "string", description: "验收标准（可选）" },
              priority: {
                type: "string",
                enum: ["high", "medium", "low"],
                description: "优先级（可选），缺省 medium",
              },
            },
            required: ["type", "title"],
          },
        },
      },
      required: ["brief", "tasks"],
    },
  },
  {
    name: "list_tasks",
    description: [
      "列出看板上的任务（包括其他会话发布的），用来拿回全貌：每条任务的 id、分类、标题、状态、优先级、发布它的会话和执行它的子任务会话。",
      "可按 status、type 过滤，不给就不限。",
      "状态取值：todo 待认领、claiming 正在认领、running 执行中、blocked 阻塞中（子任务在等审批或回答提问）、",
      "done 已完成、failed 已失败、canceled 已取消。",
      "刚发布的任务最长一个扫描间隔后才出现在看板上。",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "array",
          items: { type: "string", enum: [...TASK_STATUSES] },
          description: "只看这些状态（可选）",
        },
        type: { type: "array", items: { type: "string" }, description: "只看这些分类 key（可选）" },
      },
    },
  },
  {
    name: "get_task_reports",
    description: [
      "按需拉取任务的执行详情：子任务最后一条回复里的执行结果、文档更新，失败时的原因，以及执行它的子任务会话。",
      "taskIds 与 status 至少给一个；两个都给时取交集。通常用 status 取 done、failed，或只查关心的几个任务。",
      "完成汇报里只有一句话摘要。需要详情时调用本工具读取，不要凭记忆复述或推测结果。",
      "刚完成的任务最长一个扫描间隔后才写入结果。",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        taskIds: { type: "array", items: { type: "string" }, description: "任务 id 列表（可选）" },
        status: {
          type: "array",
          items: { type: "string", enum: [...TASK_STATUSES] },
          description: "只看这些状态（可选）",
        },
      },
    },
  },
  {
    name: "update_task",
    description: [
      "修改一条任务：可改 title、details、acceptance、priority、type（分类 key）。",
      "taskId 用 publish_tasks 或 list_tasks 返回的任务 id；其余参数就是要改的字段，至少给一个。",
      "变更稍后生效：请求先进入看板的收件箱，下一轮扫描才合入。执行中或正在认领的任务只能改 priority。",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "要修改的任务 id" },
        title: { type: "string", description: "新标题" },
        details: { type: "string", description: "新的详细说明；空串表示清除" },
        acceptance: { type: "string", description: "新的验收标准；空串表示清除" },
        priority: { type: "string", enum: ["high", "medium", "low"], description: "新的优先级" },
        type: { type: "string", description: "新的分类 key，以看板设置为准" },
      },
      required: ["taskId"],
    },
  },
  {
    name: "cancel_tasks",
    description: [
      "取消若干条还没开始（todo）的任务。",
      "变更稍后生效：请求先进入看板的收件箱，下一轮扫描才合入；已经在执行、已结束或已取消的任务不会被取消。",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        taskIds: { type: "array", items: { type: "string" }, description: "要取消的任务 id" },
      },
      required: ["taskIds"],
    },
  },
]);
