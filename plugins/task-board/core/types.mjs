// 任务看板的类型定义：只有 JSDoc 类型与对应的枚举常量，没有别的运行时代码。
//
// MCP server（每会话一个进程）与扩展进程都会引用这里。各模块用 import("./types.mjs").Task 的方式取类型，
// 不要在别的文件里重复声明同名类型——同一种数据只能有一个定义。
//
// 设计依据见 discuss/task-board-plugin-design.md 第 3 节（数据归属）、第 7 节（任务模型）、第 8 节（状态机）。

/**
 * 任务状态。
 * - todo：待认领；
 * - claiming：正在创建子会话，是扩展进程崩溃后用来恢复的中间态（设计文档第 4 节第 5 条）；
 * - running：子会话执行中；
 * - blocked：子会话在等待审批或回答提问，且已超过阈值；
 * - done / failed / canceled：终态。
 * @typedef {"todo"|"claiming"|"running"|"blocked"|"done"|"failed"|"canceled"} TaskStatus
 */

/** 任务状态的全集，按状态的先后排列；归一化数据时用它判断取值是否合法。 */
export const TASK_STATUSES = /** @type {TaskStatus[]} */ ([
  "todo",
  "claiming",
  "running",
  "blocked",
  "done",
  "failed",
  "canceled",
]);

/** @typedef {"high"|"medium"|"low"} Priority */

/**
 * 主任务的轻量继承内容（设计文档 5.1）：子任务只拿这两条，不带完整对话历史。
 * @typedef {object} Brief
 * @property {string} premise 大前提：项目背景、目标、约束
 * @property {string} conclusions 方案结论：最终决定的做法
 * @property {number} updatedAt 最近一次写入的时刻（毫秒时间戳）
 */

/**
 * 进行中的「完善说明」（设计文档 5.2）：扩写会话跑完后由对账流程收回。
 * @typedef {object} RefineJob
 * @property {string} sessionId 扩写会话的 id
 * @property {number} startedAt 发起时刻（毫秒时间戳）
 * @property {boolean} sawRunning 是否观察到过扩写会话在运行
 */

/**
 * 看板上的一条任务。
 * @typedef {object} Task
 * @property {string} id 形如 T-1a2b3c4，发布时由 newTaskId（model.mjs）生成；面板手动添加的任务同样用它
 * @property {string} type 分类 key（见 BoardConfig.taskTypes）
 * @property {string} title 一句话标题
 * @property {string} details 详细说明；空串表示还没有
 * @property {"none"|"publish"|"manual"|"refined"} detailsSource 详细说明的来源
 * @property {string} acceptance 验收标准
 * @property {Priority} priority
 * @property {string} parentSessionId 发布它的主任务
 * @property {TaskStatus} status
 * @property {string|null} assigneeSessionId 执行它的子会话；未认领时为 null
 * @property {Brief|null} inheritedBrief 认领时固化的 brief 快照
 * @property {string} resultSummary 子任务最后一条回复里的「执行结果」
 * @property {string} docsNote 子任务最后一条回复里的「文档更新」
 * @property {boolean} docsReported 子任务是否报告了文档更新
 * @property {number|null} claimedAt 认领成功时刻
 * @property {number|null} doneAt 进入终态的时刻
 * @property {number|null} receiptAt 认领回执送达主任务的时刻
 * @property {number|null} reportedAt 完成（或失败）的汇报送达主任务的时刻
 * @property {number|null} blockedSince 首次观察到子会话在等待处理的时刻
 * @property {boolean} blockedNotified 本次阻塞是否已通知
 * @property {boolean} sawRunning 是否观察到过子会话在运行（完成判定的前提）
 * @property {number} claimFailures 连续认领失败次数
 * @property {number} attemptEpoch 这条任务的尝试轮次：重新打开、汇报投递确定失败时加一。
 *   它进两处幂等键（建子会话与汇报的 requestId）——「新一轮尝试」必须用新的身份，
 *   否则宿主会把它当成上一轮的重复命令：重新打开后拿回同一个旧子会话，同一份汇报也永远送不出去。
 * @property {string} lastError 最近一次失败的说明
 * @property {RefineJob|null} refine 进行中的完善说明
 * @property {number} createdAt 创建时刻
 * @property {number} updatedAt 最近一次变更时刻
 */

/**
 * 宿主的会话引用（extension-host.md §17.6 的 session 引用）。建子会话时从主任务的引用里取 project。
 * @typedef {object} HostSessionRef
 * @property {string} sessionId
 * @property {string} workspacePath
 * @property {string} [workspaceIdentity]
 * @property {string} [sourceServerId]
 * @property {{kind: "app", projectId: string, sourceServerId?: string}} [project]
 */

/**
 * 主任务信息：任务首次出现时从宿主读一次，之后复用。
 * @typedef {object} ParentInfo
 * @property {string} title 主任务标题
 * @property {HostSessionRef|null} sessionRef 主任务的会话引用；读不到时为 null
 * @property {boolean} missing 主任务已被删除或不可读
 * @property {boolean} unreachable 汇报无法送达（如主任务被删除），不再自动重试
 * @property {number} updatedAt 最近一次刷新时刻
 */

/**
 * 看板文件的完整形状。唯一事实源，只有扩展进程写（设计文档第 4 节第 2 条）。
 * @typedef {object} Board
 * @property {number} version 存储版本；读到不认识的版本时当空看板
 * @property {Task[]} tasks
 * @property {Record<string, Brief>} briefs 主任务 sessionId → 该主任务的 brief
 * @property {Record<string, ParentInfo>} parents 主任务 sessionId → 主任务信息
 */

/** 看板文件的存储版本。结构不兼容时递增。 */
export const BOARD_VERSION = 1;
